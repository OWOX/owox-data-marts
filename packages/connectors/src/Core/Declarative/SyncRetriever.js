/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { TraceEvent } from '../Events/TraceEvent.js';
import { unwrapOpaque } from './opaqueValue.js';
import { redactUrl } from '../AbstractSource.js';
import { LOG_LEVEL } from '../../Constants/CommonConstants.js';

/** The page budget of a run that set none: a guard against pagination that never ends. */
const DEFAULT_MAX_PAGES = 10000;

/**
 * Synchronous retriever: sends requests through the Requester and extracts
 * records via the RecordSelector. With a Paginator it loops over pages,
 * accumulating records, until the paginator returns null or maxPages is hit.
 * Without a paginator (or 'none'), it fetches exactly one page.
 */
export class SyncRetriever {
  /**
   * @param {object} deps
   * @param {import('./Requester.js').Requester} deps.requester
   * @param {import('./RecordSelector.js').RecordSelector} deps.recordSelector
   * @param {object} deps.requestSpec - the node's request definition
   * @param {import('./Paginator.js').Paginator} [deps.paginator]
   * @param {number} [deps.maxPages] - the run's own page cap (a live test sets 1). Without
   *   one, pagination still going after DEFAULT_MAX_PAGES pages fails the node.
   * @param {number} [deps.maxRows] - optional row cap for live test runs; default Infinity
   * @param {(records: object[]) => boolean} [deps.onRecords] - called with each page's records; true stops the read
   * @param {import('../AbstractContext.js').AbstractContext} [deps.context] - run context; when provided, emits an `http_response` TRACE per page
   */
  constructor({
    requester,
    recordSelector,
    requestSpec,
    paginator = null,
    maxPages,
    maxRows = Infinity,
    context = null,
    onRecords = null,
  }) {
    this.requester = requester;
    this.recordSelector = recordSelector;
    this.requestSpec = requestSpec;
    this.paginator = paginator;
    this.maxPages = maxPages ?? DEFAULT_MAX_PAGES;
    // A cap the run set is where it chose to stop. The default is not: reaching it means the
    // pagination did not end, and what was read is not the whole node. Returning it anyway let
    // a full refresh replace the table with the truncated snapshot.
    this.pageCapIsChosen = maxPages !== undefined;
    this.maxRows = maxRows;
    this.context = context;
    // True when a cap the run set, not the end of the data, ended the last run().
    this.stoppedAtLimit = false;
    // The caller asked to stop: `onRecords(records)` returned true. Not a limit.
    this.onRecords = onRecords;
    this.stoppedByCaller = false;
  }

  /**
   * @param {object} scope - template scope
   * @returns {Promise<object[]>} raw extracted records (pre-cast), all pages, capped at maxRows
   */
  async run(scope) {
    let request = this.requestSpec;
    // Collected per page and flattened once, never `all.push(...records)`:
    // spreading passes every record as a separate argument and blows V8's
    // argument limit (~125k) with "RangeError: Maximum call stack size
    // exceeded". A single page can be an entire file — `responseFormat`
    // 'csv'/'jsonl' decode a body of up to 64 MiB (decoders.js) into one flat
    // array, ~670k records at 100 bytes/row — so this is reachable, not
    // theoretical. Same idiom, and the same reason, as
    // AbstractConnector.processFullRefreshNode.
    const batches = [];
    let total = 0;
    let pages = 0;
    const wantHeaders = !!this.paginator?.needsHeaders?.();

    // maxPages is the iteration budget for every paginator type alike (page/
    // offset/cursor) — a cursor that never goes absent still stops here, so
    // no cursor-specific cap is needed (see Paginator.js's iteration-budget note).
    // The check lives INSIDE the loop (the iteration count is unchanged) so that
    // exhausting the budget can be told apart from the paginator ending the run
    // naturally — otherwise the two are indistinguishable in the return value and
    // a truncated node reports success while the cursor advances past unread data.
    while (request && total < this.maxRows) {
      if (pages >= this.maxPages) {
        if (!this.pageCapIsChosen) {
          throw new Error(
            `Pagination did not end after ${this.maxPages} pages of (${this._redactedTarget(request)}), ` +
              `so the rest of the node was not imported. Check that the node's pagination stops ` +
              `on the last page.`
          );
        }
        this._reportPageBudgetExhausted(request);
        this.stoppedAtLimit = true;
        break;
      }
      let body;
      let headers;
      if (wantHeaders) {
        ({ body, headers } = await this.requester.send(request, scope, { withHeaders: true }));
      } else {
        body = await this.requester.send(request, scope);
      }
      const records = this.recordSelector.extract(body);
      if (this.context && records.length > 0) {
        this.context.emit(new TraceEvent('http_response', { records: records.length }));
      }
      if (this.onRecords?.(records)) {
        if (records.length > 0) batches.push(records);
        this.stoppedByCaller = true;
        break;
      }
      const remaining = this.maxRows - total;
      if (records.length > remaining) {
        // remaining is >= 1 here (the loop condition guarantees total < maxRows),
        // so this slice is never empty.
        batches.push(records.slice(0, remaining));
        total += remaining;
        this.stoppedAtLimit = true;
        break;
      }
      if (records.length > 0) {
        batches.push(records);
        total += records.length;
      }
      pages += 1;
      request = this.paginator
        ? this.paginator.next({ response: body, headers, request, recordCount: records.length })
        : null;
    }

    // One batch is returned as-is rather than copied; zero batches flat() to [].
    return batches.length === 1 ? batches[0] : batches.flat();
  }

  /**
   * Reports that the run's own page cap, not the paginator, ended the loop.
   *
   * Without this the loop just exited and returned what it had: no log, no error,
   * indistinguishable from "the paginator said stop". The node reported success
   * and the cursor advanced over pages that were never fetched.
   *
   * INFO, not WARN: maxPages is also the normal stop for a live test run —
   * connector-test.service.ts caps it at 1 by default — so at WARN every builder
   * test of a paginated node would carry a warning.
   *
   * The target is REDACTED (see redactUrl) for the same reason as
   * Requester._reportIgnored: this is a persisted, viewer-readable run log, and
   * `pendingRequest` is the NEXT page — i.e. the link the upstream returned,
   * which echoes back whatever the caller sent, including an
   * `authentication.inject.into: "query"` credential. That makes this the most
   * exposed of the two sites, not the least: maxPages is 1 for a builder live
   * test, so every test run of a link-paginated node reaches this line.
   */
  _reportPageBudgetExhausted(pendingRequest) {
    if (!this.context?.log) return;
    const target = this._redactedTarget(pendingRequest);
    this.context.log(
      LOG_LEVEL.INFO,
      `Stopped after the maximum of ${this.maxPages} page(s) for (${target}) while the paginator ` +
        `still had a next page: any remaining records were NOT imported.`
    );
  }

  /** The next page for a message, as redactUrl names it, the base's origin when it names none. */
  _redactedTarget(pendingRequest) {
    // Paginator marks the next page opaque; redactUrl needs the string inside.
    const raw = unwrapOpaque(pendingRequest?.url) || unwrapOpaque(pendingRequest?.path) || '';
    const baseUrl = this.requester?.baseUrl;
    return raw ? redactUrl(raw, this.context) || redactUrl(baseUrl, this.context) : '';
  }
}
