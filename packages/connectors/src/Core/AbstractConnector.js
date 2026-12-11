/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

// packages/connectors/src/Core/AbstractConnector.js
import { ControlEvent } from './Events/ControlEvent.js';
import { StateEvent } from './Events/StateEvent.js';
import {
  RUN_CONFIG_TYPE,
  CONTROL_ACTION,
  DATE_STRATEGY,
  LOG_LEVEL,
  MAX_MANUAL_BACKFILL_DAYS,
} from '../Constants/CommonConstants.js';

// Marks an error raised by the destination storage, which ends the run instead of failing
// one account.
const STORAGE_FAILURE = Symbol('storageFailure');

// How many times an account fails outright with the same error before it sits out the rest
// of a day-by-day window.
const FAILURES_TO_SIT_OUT = 3;

function asStorageFailure(error) {
  const failure = error instanceof Error ? error : new Error(String(error));
  failure[STORAGE_FAILURE] = true;
  return failure;
}

export class AbstractConnector {
  constructor(context, source, StorageClass) {
    if (!context) throw new Error('context is required');
    if (!source) throw new Error('source is required');
    if (!StorageClass) throw new Error('StorageClass is required');

    this.context = context;
    this.source = source;
    this.StorageClass = StorageClass;
  }

  /**
   * Creates a Storage instance for a specific node (each node = own table/schema).
   *
   * NOTE: Storage instances are not explicitly disposed. Subclasses must manage
   * their own resources (e.g. release connections after init/saveData). A
   * future refactor could introduce an optional `dispose()` hook called after
   * each node's processing completes.
   */
  getStorageForNode(nodeName, nodeSchema, nodeFields = null) {
    const uniqueKeys = this.getUniqueKeysForNode(nodeName, nodeSchema);
    this._wireNodeConfig(nodeName, nodeSchema, nodeFields, uniqueKeys);
    // The storage reads the table name from the context; this argument is the description
    // a new table gets, and main gave it the node's description and documentation link.
    const description =
      [nodeSchema.description, nodeSchema.documentation].filter(Boolean).join(' ') || null;
    return new this.StorageClass(this.context, uniqueKeys, nodeSchema.fields || [], description);
  }

  /**
   * The columns storage must MERGE a node on.
   *
   * Static `schema.uniqueKeys` is only the DEFAULT. A node's identity can
   * depend on configuration, and when it does the static list is simply wrong:
   * TikTok's `ad_insights` declares ['ad_id', 'stat_time_day', 'advertiser_id'],
   * but a report requested at DataLevel=AUCTION_CAMPAIGN/ADGROUP/ADVERTISER
   * returns rows that have no ad_id at all -- campaign_id (or nothing) is what
   * identifies a row there.
   *
   * main built the storage from `source.getUniqueKeysForNode(...)` for exactly
   * this reason (TikTokAds/Connector.js `getStorageByNode`). Centralising the
   * per-connector files here dropped that call, so every non-AUCTION_AD TikTok
   * data mart started failing on its first record with
   * "'ad_id' value is required for Unique Key" (AbstractStorage
   * .getUniqueKeyByRecordFields) -- or, when the user did select ad_id, wrote a
   * null-filled key that collapsed every distinct row of a day into one.
   *
   * The hook is optional and duck-typed rather than an AbstractSource default,
   * so a source only pays for it when its keys really are config-dependent; a
   * source that declares nothing (all of them but TikTokAds today) keeps the
   * static list. An empty/absent result also falls back, so a source that
   * special-cases only some of its nodes does not have to re-implement the
   * default for the rest.
   *
   * @param {string} nodeName
   * @param {object} nodeSchema
   * @returns {string[]}
   */
  getUniqueKeysForNode(nodeName, nodeSchema) {
    if (typeof this.source.getUniqueKeysForNode === 'function') {
      const declared = this.source.getUniqueKeysForNode(nodeName);
      if (Array.isArray(declared) && declared.length) return declared;
    }
    return (nodeSchema && nodeSchema.uniqueKeys) || [];
  }

  /**
   * Points every context parameter that storage reads per node at ONE node.
   *
   * Both parameters below are global to the context but per-node in meaning, and
   * the loops interleave nodes against a single context, so whichever node is
   * about to fetch or write has to re-claim them first.
   *
   * @param {string} nodeName
   * @param {object} nodeSchema
   * @param {string[]|null} nodeFields - fields selected for this node, or null
   *   when the caller has already written the field list itself
   * @param {string[]} uniqueKeys - resolved merge keys for this node
   * @returns {string} the resolved destination name
   * @private
   */
  _wireNodeConfig(nodeName, nodeSchema, nodeFields, uniqueKeys) {
    const destinationName = this._wireDestinationName(nodeName, nodeSchema);
    this._wireSelectedFields(nodeName, nodeFields, uniqueKeys);
    return destinationName;
  }

  /**
   * Points the context's DestinationTableName parameter at a node.
   *
   * Storages read the destination table from that parameter (default "Data"),
   * so it has to hold the resolved per-node name before the storage is
   * constructed. It is ALSO read during fetchData -- DeclarativeSource tags its
   * `rows_extracted` analytics with it -- which is why this is separable from
   * storage construction: the day-by-day loop interleaves several nodes against
   * one context, so whichever node is about to fetch must re-claim it first.
   *
   * @param {string} nodeName
   * @param {object} nodeSchema
   * @returns {string} the resolved destination name
   * @private
   */
  _wireDestinationName(nodeName, nodeSchema) {
    const destinationName = this.source.getDestinationName(nodeName, nodeSchema);
    this.context.storageConfig.DestinationTableName = { value: destinationName };
    return destinationName;
  }

  /**
   * Points the context's Fields parameter at a node: this node's fields, plus
   * its unique keys force-included.
   *
   * Storage derives its CREATE TABLE column list from Fields via
   * AbstractStorage.getSelectedFields(), which STRIPS the "<node> " prefix --
   * so an untouched Fields makes every node's table the union of every selected
   * node's columns. main rewrote it per node for that reason
   * (CriteoAds/Connector.js `_buildStorageConfig`); centralising the
   * per-connector files here kept the DestinationTableName rewrite and dropped
   * this one, which breaks two ways:
   *
   *  - with two Criteo nodes selected, each node's table is created holding the
   *    sibling node's columns;
   *  - a unique key the user never selected -- one the source injects after the
   *    fetch, like Criteo's `day` on placements/placement_categories -- is
   *    absent from the column list while still being named in
   *    `PRIMARY KEY (...)` (GoogleBigQueryStorage.createTableIfItDoesntExist
   *    always emits every uniqueKeyColumn there), so the very first
   *    CREATE TABLE against a fresh destination is invalid SQL.
   *
   * Force-including the keys is what main did too, and it is what keeps the
   * PRIMARY KEY and the column list in agreement.
   *
   * `nodeFields === null` means "the caller owns Fields" and is left alone:
   * processFullRefreshNode discovers the real columns from the fetched data and
   * writes them here itself, and re-pointing Fields at the (empty, or stale)
   * configured selection would undo that.
   *
   * @param {string} nodeName
   * @param {string[]|null} nodeFields
   * @param {string[]} uniqueKeys
   * @private
   */
  _wireSelectedFields(nodeName, nodeFields, uniqueKeys) {
    if (!Array.isArray(nodeFields)) return;

    const scopedFields = [...nodeFields];
    for (const key of uniqueKeys || []) {
      if (!scopedFields.includes(key)) scopedFields.push(key);
    }

    const value = scopedFields.map(field => `${nodeName} ${field}`).join(', ');
    const fieldsParam = this.context.getParameter('Fields');
    if (fieldsParam) {
      fieldsParam.value = value;
    } else {
      this.context.storageConfig.Fields = { value };
    }
  }

  /**
   * Main entry point. Orchestrates the full import process.
   *
   * Loop nesting (restored from main, see main's FacebookMarketing/Connector.js
   * `startImportProcessOfTimeSeriesData`): non-time-series nodes run first, node
   * by node with the accounts inside; time-series nodes then run
   * DAY (outer) -> ACCOUNT -> NODE (inner). The nesting is load-bearing, not
   * cosmetic: the incremental checkpoint is emitted from the day loop, so a day
   * can only be checkpointed once EVERY account has finished it. Nesting the
   * accounts outside the days (which this engine used to do) let account 1
   * stream StateEvent all the way to today before account 2 was attempted at
   * all -- the backend persists those immediately, so account 2's failure on its
   * first day silently dropped the rest of its window: the run had already moved
   * the cursor past days that were never requested for it.
   *
   * Every account is attempted. An account-scoped permission failure (`isWarning`)
   * is skipped, and the cursor still advances; any other failure holds the cursor
   * back and fails the run once everything else has loaded, and on a day-by-day
   * window an account that keeps failing the same way sits out the days after. See
   * _recordAccountFailure and
   * _reportAccountOutcomes, which also fails a run where every account was skipped --
   * a total skip means nothing was imported at all.
   *
   * Hooks invoked: parseFields, getAccounts, getDateStrategy, getDestinationName,
   * fetchData, onAccountComplete, onAccountError, onImportComplete.
   *
   * Events emitted: ControlEvent (started, completed|failed), StateEvent (per
   * completed day/window, for both run types -- see _emitCursor -- and once at
   * the end with the short link cache when the run resolved new links).
   */
  async run() {
    this.context.emit(new ControlEvent(CONTROL_ACTION.STARTED));
    this._rowsByNode = new Map();

    try {
      this.context.validate();
      this._processRunConfig();

      if (!this.source.fieldsSchema || typeof this.source.fieldsSchema !== 'object') {
        throw new Error(
          `Source ${this.source.constructor?.name || 'unknown'} must declare fieldsSchema`
        );
      }

      const selectedFields = this.source.parseFields(this.context);
      const accounts = this._resolveAccounts();
      const state = this._createRunState(accounts);
      const { plainNodes, timeSeriesNodes } = this._planNodes(selectedFields);

      // Non-time-series nodes first, exactly as main's FacebookMarketing and
      // TikTokAds ordered them: catalog snapshots are cheap and their failure
      // should surface before a multi-day window is spent on it.
      for (const node of plainNodes) {
        if (node.schema.isFullRefresh) {
          await this.processFullRefreshNode(node.name, node.fields, node.schema, accounts, state);
        } else {
          await this.processCatalogNode(node.name, node.fields, node.schema, accounts, state);
        }
      }

      await this._processTimeSeriesNodes(timeSeriesNodes, accounts, state);

      for (const account of accounts) {
        if (!state.issues.has(this._accountKey(account))) {
          this.source.onAccountComplete(account);
        }
      }

      this._reportAccountOutcomes(state);
      this._reportEmptyNodes([...plainNodes, ...timeSeriesNodes]);

      this.source.onImportComplete(this.context);
      this.context.emit(new ControlEvent(CONTROL_ACTION.COMPLETED));
    } catch (error) {
      // A CONTROL `failed` event is translated host-side into an ERROR-severity
      // message: logged at error level and pushed into liveErrors. The rethrow
      // below reaches connector-runner's top-level catch, which reports the SAME
      // error through RunFailureReport -- and that is the single place
      // `isWarning` is meant to be acted on, yielding a WARNING-severity message
      // for a flagged error.
      //
      // Emitting the CONTROL event unconditionally therefore reported every
      // flagged failure TWICE, at two different severities, with nothing
      // de-duplicating them. Since the ERROR copy arrived first, it paged
      // someone before the warning classification could take effect -- defeating
      // the entire purpose of `isWarning` ("this failed, but do not page
      // anyone"), including for _reportAccountOutcomes' own flagged
      // "all accounts were skipped" error a few lines above.
      //
      // Suppressing it for flagged errors does NOT weaken the run outcome: the
      // run never reported COMPLETED, so the host still records it as failed,
      // and the WARNING envelope keeps the terminal-status fallback from
      // firing. Only the paging severity changes, which is exactly what the
      // flag is for. An unflagged error is unchanged.
      if (error?.isWarning !== true) {
        this.context.emit(new ControlEvent(CONTROL_ACTION.FAILED, { error: error.message }));
      }
      throw error;
    } finally {
      // A failed run still answered the links it resolved before it stopped
      this._flushShortLinksState();
    }
  }

  /**
   * Splits the selected fields into the two orderings run() needs. Full-refresh
   * and catalog nodes share an ordering (node outer, accounts inner); time-series
   * nodes are handed to _processTimeSeriesNodes, which nests them under the day
   * loop.
   *
   * A selected node the source does not have fails the run before anything is
   * imported, as main did: it is left over from a renamed or removed node, and
   * skipping it made the run succeed with nothing imported.
   *
   * @param {object} selectedFields nodeName -> field names, from source.parseFields
   * @returns {{plainNodes: object[], timeSeriesNodes: object[]}}
   * @private
   */
  _planNodes(selectedFields) {
    const plainNodes = [];
    const timeSeriesNodes = [];

    for (const [name, fields] of Object.entries(selectedFields)) {
      const schema = this.source.fieldsSchema[name];
      if (!schema) {
        throw new Error(`Unknown node '${name}'. Please update the Fields configuration`);
      }
      const node = { name, fields, schema };
      // isFullRefresh wins over isTimeSeries: a snapshot replacement has no
      // per-day semantics to preserve.
      if (!schema.isFullRefresh && schema.isTimeSeries) timeSeriesNodes.push(node);
      else plainNodes.push(node);
    }

    return { plainNodes, timeSeriesNodes };
  }

  /**
   * Per-run bookkeeping shared by every pass.
   *
   * `issues` is main's skippedAccounts Map: it keys the errors by account so a
   * partial failure is reported per account instead of collapsing into whichever
   * error happened to come last. It holds both kinds of failure, skips (an
   * account-scoped 401/403) and outright ones, and _reportAccountOutcomes tells
   * them apart.
   * `succeeded` and `cursorHalted` are what keep the incremental checkpoint
   * honest; see _advanceCursor.
   *
   * @param {Array} accounts every account this run was asked to import
   * @private
   */
  _createRunState(accounts) {
    return {
      // A source without accounts runs one pass with a null account; its messages must not name one.
      accountless: accounts.every(account => account === null || account === undefined),
      attemptedCount: new Set(accounts.map(account => this._accountKey(account))).size,
      issues: new Map(),
      succeeded: new Set(),
      cursorHalted: false,
      // Hard (non-`isWarning`) account failures in the CURRENT pass only; reset by
      // _beginPass. It is what decides whether the cursor may claim this date -- see
      // _advanceCursor for why a hard failure withholds it and a permission skip does not.
      passHardFailures: 0,
    };
  }

  /**
   * Opens a pass (one date for day-by-day, the whole window for range).
   *
   * Only the hard-failure counter is per-pass. `issues` and `succeeded` accumulate for the
   * whole run because _reportAccountOutcomes judges the run, not a date; the cursor judges
   * one date, and an account that failed on Monday and recovered on Tuesday must not hold
   * Tuesday back.
   *
   * @param {object} state run state from _createRunState
   * @private
   */
  _beginPass(state) {
    state.passHardFailures = 0;
  }

  /**
   * Resolves the accounts to iterate, telling "no account concept" apart from
   * "accounts exist but none resolved".
   *
   * `getAccounts(...) || [null]` conflated the two: `[]` is truthy, so the
   * fallback never fired for it. `AccountIDs = ","` parses to `[]` (see
   * AccountResolver, and every hand-written getAccounts -- they all
   * .filter(Boolean) the blanks away), the account loop body never ran, and the
   * run emitted ControlEvent(COMPLETED) having imported nothing.
   *
   * - null/undefined: the source has no account concept at all (the
   *   AbstractSource.getAccounts default). One pass with a null account.
   * - []: the source HAS accounts and resolved none of them. That is a
   *   configuration error, and there is no window of data it could still
   *   deliver, so it fails the run.
   *
   * @returns {Array} the accounts to iterate, never empty
   * @throws {Error} when the source resolved an empty account list
   * @private
   */
  _resolveAccounts() {
    const accounts = this.source.getAccounts(this.context);
    if (accounts === null || accounts === undefined) return [null];
    if (accounts.length > 0) return accounts;

    const error = new Error(
      'The account list resolved to zero accounts, so nothing would be imported. The account ' +
        'parameter (AccountIDs / CustomerId / AdAccountId, depending on the source) is set but ' +
        'holds no usable id -- a value such as "," or " ; " parses to an empty list. Fix that ' +
        'parameter and re-run.'
    );
    // Unlike the date errors raised inside the account loop (see
    // _requireParsedDate), flagging this one is safe AND correct: it is thrown
    // before the loop starts, so _recordAccountFailure can never see it and
    // mistake it for an account-scoped 401/403. It is customer-actionable, so
    // RunFailureReport keeps the readable message instead of a stack.
    error.isWarning = true;
    throw error;
  }

  /**
   * The identity a run counts an account by.
   *
   * Derived in one place because two call sites must agree: the key
   * _recordAccountFailure stores issues under, and the distinct attempted count
   * _reportAccountOutcomes compares that against. They used to disagree (Map
   * size vs raw array length), so `AccountIDs = "act_1, act_1"` with an expired
   * token gave two array entries but one Map entry -- the "everything was
   * skipped" check never fired and a run that imported nothing reported
   * success.
   *
   * @param {object|null} account
   * @returns {string} the account's identity
   * @private
   */
  _accountKey(account) {
    return account?.id ?? String(account);
  }

  /**
   * Runs one unit of work for one account, isolating its failure from the rest.
   *
   * @param {object} state run state from _createRunState
   * @param {object|null} account the account this unit belongs to
   * @param {Function} work async thunk performing the fetch + write
   * @param {string} subject what the unit imports -- a node name, or the day for day-by-day
   * @returns {Promise<boolean>} true when the unit completed
   * @private
   */
  async _runForAccount(state, account, work, subject) {
    try {
      await work();
      state.succeeded.add(this._accountKey(account));
      return true;
    } catch (error) {
      this.source.onAccountError(account, error);
      // The storage is shared by every account and day, so a failure there is not this
      // account's: the next write would fail the same way, and BigQuery would resubmit the
      // rows it kept buffered. main ended the run at the first one.
      if (error?.[STORAGE_FAILURE]) throw error;
      // No log here. This ran BEFORE _recordAccountFailure classified the error, so a
      // skipped account was reported twice at two severities -- ERROR here and WARN
      // there -- and the ERROR arrived first, paging someone for a failure the engine
      // had already decided not to page for. _recordAccountFailure now owns the whole
      // report and emits exactly one line at the severity classification chose.
      this._recordAccountFailure(state, account, error, subject);
      return false;
    }
  }

  /**
   * Records a failed account. The import ALWAYS moves on to the next account;
   * what the classification decides is severity and whether the cursor may claim
   * this date.
   *
   * main (and this file until now) rethrew anything not flagged `isWarning`, so
   * the first hard failure cost every remaining account its import. That is the
   * behaviour being replaced: one account the API is unhappy with must not stop
   * the other nine from loading.
   *
   * - SKIPPED (`isWarning`, set by AbstractSource for 401/403): reported at WARN,
   *   and the cursor STILL ADVANCES. This token cannot reach this account and no
   *   amount of retrying changes that, so withholding the date would make every
   *   later run re-import an ever-growing window until it times out -- turning
   *   one account's gap into total data loss. main advanced past skipped accounts
   *   for the same reason (FacebookMarketing #1519). The gap is surfaced by
   *   _reportAccountOutcomes and recovered with a manual backfill.
   * - EVERYTHING ELSE (an exhausted transient error, a 500):
   *   reported at ERROR, and the cursor is WITHHELD for this pass. These are the
   *   failures that plausibly succeed on the next attempt, so the date must stay
   *   re-readable; without that, dropping the rethrow would silently lose that
   *   account's day forever -- the same class of loss the E1 regression test
   *   guards against, reached by a different route.
   *
   * There is no account-count special case: a one-account run whose only account
   * failed falls through to the "nothing was imported" check in
   * _reportAccountOutcomes, exactly as main's _throwIfAllAccountsSkipped did.
   *
   * `isWarning` is compared strictly (main used a truthy check). A stale or
   * hand-set non-boolean must not buy an account a skip; RunFailureReport reads
   * the flag the same way.
   *
   * @param {object} state run state from _createRunState
   * @param {object|null} account the account that failed
   * @param {Error} error the failure to classify
   * @param {string} [subject] what was being imported, named in the report as main did
   * @private
   */
  _recordAccountFailure(state, account, error, subject) {
    const accountId = this._accountKey(account);
    const isSkip = error?.isWarning === true;

    if (!isSkip) state.passHardFailures += 1;

    let entry = state.issues.get(accountId);
    if (!entry) {
      entry = { errors: [], reported: new Set(), subjects: new Set() };
      state.issues.set(accountId, entry);
    }
    entry.errors.push(error);
    if (subject) entry.subjects.add(subject);

    // Severity follows the classification, and the failure is reported here exactly once --
    // by the classifier, not by the caller before it. Reporting it earlier meant a skipped
    // account was announced twice, at ERROR and then at WARN, with the ERROR arriving first
    // and paging someone for a failure the engine had already decided not to page for.
    // A skip stays quiet on purpose: "this failed, but do not page anyone".
    //
    // Naming the account matters more than it looks: nothing else does. The error itself
    // knows only what went wrong, never on whose behalf.
    const level = isSkip ? LOG_LEVEL.WARN : LOG_LEVEL.ERROR;

    // Deduplicated per (account, message) for the life of the run. The day-by-day loop
    // re-attempts every account on every date, so one revoked token across a 30-day window
    // wrote the same line 30 times and buried whatever else the run had to say. A DIFFERENT
    // message from the same account still gets through -- that is new information.
    if (entry.reported.has(error.message)) return;
    entry.reported.add(error.message);

    const what =
      account === null || account === undefined
        ? isSkip
          ? 'Skipped'
          : 'Import failed'
        : `${isSkip ? 'Skipped account' : 'Error processing account'} ${accountId}`;
    const line = `${what}: ${error.message}`;
    this.context.log(
      level,
      subject ? `Importing ${subject}: ${line[0].toLowerCase()}${line.slice(1)}` : line
    );
  }

  /**
   * Whether the account has failed outright (not merely been skipped) with the same error
   * FAILURES_TO_SIT_OUT times in this run.
   *
   * @param {object} state run state from _createRunState
   * @param {object|null} account
   * @returns {boolean}
   * @private
   */
  _keepsFailing(state, account) {
    const hard = (state.issues.get(this._accountKey(account))?.errors ?? []).filter(
      error => error?.isWarning !== true
    );
    const last = hard[hard.length - 1];
    if (!last) return false;
    return hard.filter(error => error.message === last.message).length >= FAILURES_TO_SIT_OUT;
  }

  /**
   * Persists the checkpoint for a completed day or window.
   *
   * The checkpoint is a high-water mark over a CONTIGUOUS completed prefix, so
   * once a day is withheld every later day is withheld too -- emitting day N+1
   * after skipping day N would strand day N exactly as if it had been
   * checkpointed. `cursorHalted` is therefore sticky for the whole run and is
   * also honoured by later nodes, which share the one LastRequestedDate.
   *
   * @param {object} state run state from _createRunState
   * @param {number} completedBy how many accounts finished the pass
   * @param {string} date the day (or window end) just completed
   * @private
   */
  _advanceCursor(state, completedBy, date) {
    // Nothing at all was written for this pass, so moving past it would lose it
    // outright. main guarded exactly this with _throwIfAllAccountsSkipped(),
    // called immediately before updateLastRequstedDate().
    //
    // A hard failure on ANY account withholds the date too, and that guard is what
    // makes it safe to carry on past such a failure instead of aborting the run.
    // Under main's rule (advance whenever someone finished) the accounts that DID
    // complete would carry the cursor past a date the failed one never read, and it
    // would never be read again -- silent loss, and precisely what the E1 regression
    // test was written for. A permission skip is deliberately NOT counted: that
    // account is not coming back this run or the next, so holding the date would
    // stall the cursor forever instead of for one attempt.
    if (completedBy === 0 || state.passHardFailures > 0) state.cursorHalted = true;

    this._emitCursor(state, date);
  }

  /**
   * Emits the checkpoint itself, once its caller has decided the date is safe.
   *
   * Split out of _advanceCursor because a RANGE node's window is claimed by
   * _processTimeSeriesNodes at the END of the run rather than by the pass that
   * completed it, and by then there is no "how many accounts finished this
   * pass" left to weigh -- only the sticky halt flag.
   *
   * Emitted for BOTH run types. A backfill's dates must still never reach the
   * live incremental cursor, but that is decided by the host, which routes an
   * incremental run's date to the cursor and a backfill's to the run row so an
   * interrupted backfill resumes from its last completed day instead of
   * restarting the period. Gating the emit here withheld the day from that
   * router too, leaving a backfill with nothing to resume from.
   *
   * @param {object} state run state from _createRunState
   * @param {string} date the day (or window end) being claimed
   * @private
   */
  _emitCursor(state, date) {
    if (state.cursorHalted) return;
    // The next run starts at the cursor, so it may not pass a lagging node's last day.
    const claimed = state.cursorCap && date > state.cursorCap ? state.cursorCap : date;
    if (claimed !== date && claimed === state.lastClaimed) return;
    state.lastClaimed = claimed;
    this.context.emit(new StateEvent({ lastRequestedDate: claimed }));
  }

  /**
   * The last day a node is asked for: the run's end, or `endLagDays` before today for an API
   * that reports only completed days, whichever is earlier.
   * @private
   */
  _nodeWindowEnd(node, dateRange) {
    const lag = this.source.getEndLagDays?.(node.name) ?? 0;
    if (!lag) return dateRange.endDate;
    const today = this._parseDate(this._formatDate(new Date()));
    const lagged = this._formatDate(new Date(today - lag * 86400000));
    return lagged < dateRange.endDate ? lagged : dateRange.endDate;
  }

  /**
   * Notes where `endLagDays` stopped a manual backfill short of its EndDate. The run completes
   * either way, and nothing else on it names the days it left out.
   * @private
   */
  _logLagCut(node, dateRange, end) {
    if (this.context.runConfig?.type !== RUN_CONFIG_TYPE.MANUAL_BACKFILL) return;
    if (end >= dateRange.endDate) return;
    this.context.log(
      LOG_LEVEL.INFO,
      `Node "${node.name}" stops at ${end}, not at the EndDate ${dateRange.endDate}: ` +
        `endLagDays ends its window that many days before today`
    );
  }

  /**
   * Notes a node that has nothing to ask for this run because its lag ends its window
   * before the run's first day.
   * @private
   */
  _logLaggedOut(node, dateRange, end) {
    this.context.log(
      LOG_LEVEL.INFO,
      `Node "${node.name}" asks for nothing this run: endLagDays ends its window on ${end}, ` +
        `before the run's first day ${dateRange.startDate}`
    );
  }

  /**
   * Lists each account's latest error; for a source without accounts, just the error.
   *
   * @param {object} state run state from _createRunState
   * @param {Array} entries [accountKey, {errors}] pairs from state.issues
   * @returns {string}
   * @private
   */
  _describeAccountErrors(state, entries) {
    return entries
      .map(([accountId, entry]) => {
        const last = entry.errors[entry.errors.length - 1];
        const message = last ? last.message : 'unknown error';
        return state.accountless ? message : `${accountId}: ${message}`;
      })
      .join('; ');
  }

  /**
   * Ends the run at a day on which every account was turned away for permissions.
   *
   * That points to a global cause, such as a token that expired mid-run, so main stopped
   * the run at that date rather than reporting success; the days before it stay
   * checkpointed. With nothing imported yet, the run fails the way it would at the end.
   *
   * @param {object} state run state from _createRunState
   * @param {string} date the day every account was skipped on
   * @throws {Error} always; flagged as a warning unless an account failed outright earlier
   * @private
   */
  _stopAtSkippedDay(state, date) {
    if (state.succeeded.size === 0) this._reportAccountOutcomes(state);

    const errors = this._describeAccountErrors(state, [...state.issues.entries()]);
    // An account that failed outright on an earlier day still pages, as it would at the end of
    // the run, and is named: its last error is this day's refusal, which hid the failure.
    const failures = [...state.issues.entries()].flatMap(([accountId, entry]) => {
      const failure = entry.errors.filter(e => e?.isWarning !== true).pop();
      if (!failure) return [];
      return [state.accountless ? failure.message : `${accountId}: ${failure.message}`];
    });
    const error = new Error(
      (state.accountless
        ? `Access was refused on ${date}, so the import stopped there: ${errors}`
        : `All ${state.attemptedCount} accounts were skipped on ${date}, so the import stopped ` +
          `there. This points to a global failure, such as an expired access token, rather ` +
          `than individual accounts being inaccessible. Errors: ${errors}`) +
        (failures.length ? `. Earlier failures: ${failures.join('; ')}` : '')
    );
    error.isWarning = failures.length === 0;
    throw error;
  }

  /**
   * Reports how the accounts fared, once every account has been attempted.
   *
   * Two outcomes, checked in this order (the port of main's
   * _throwIfAllAccountsSkipped, plus its caller's trailing warning):
   *
   * - no account imported anything: when every account was skipped for
   *   permissions, that is not a set of individual accounts losing access on the
   *   same day, it points to a global cause such as an expired access token. When
   *   any of them failed outright, the run fails with that failure instead -- the
   *   error itself for a single account or a source without accounts, as main's
   *   fail-fast did. Reporting success there would hide a total outage behind a
   *   run that imported nothing.
   * - some accounts skipped, others imported: completes, but as a warning --
   *   otherwise the only trace would be a log line and the run would report
   *   plain success while that account's data is missing. A failed account still
   *   fails the run, so the window is requested again.
   *
   * Attempted accounts are counted DISTINCT (see _accountKey). Comparing
   * against the raw array length let a repeated id -- `AccountIDs = "act_1,
   * act_1"`, a copy-paste every multi-account source accepts -- make a
   * fully-failed run look partial.
   *
   * @param {object} state run state from _createRunState
   * @throws {Error} when nothing was imported at all
   * @private
   */
  _reportAccountOutcomes(state) {
    if (state.issues.size === 0) return;

    const describe = entries => this._describeAccountErrors(state, entries);

    // Every account failure lands here now instead of aborting the run at the first hard
    // one, so this is where the run's verdict is decided -- and the two kinds are kept
    // apart all the way through. A skip is reported AS a skip and never folded into the
    // failure text: the customer has to be able to tell "this account is locked out" from
    // "this account broke", because the fixes are different.
    const entries = [...state.issues.entries()];
    const failed = entries.filter(([, entry]) =>
      entry.errors.some(error => error?.isWarning !== true)
    );
    const skipped = entries.filter(([, entry]) =>
      entry.errors.every(error => error?.isWarning === true)
    );

    if (state.succeeded.size === 0) {
      if (failed.length && state.attemptedCount === 1) {
        throw failed[0][1].errors.filter(error => error?.isWarning !== true).pop();
      }
      let message;
      if (failed.length) {
        message = `None of the ${state.attemptedCount} accounts imported any data. Errors: ${describe(entries)}`;
      } else if (state.accountless) {
        message = `Nothing was imported because access was refused: ${describe(entries)}`;
      } else {
        const subjects = new Set(entries.flatMap(([, entry]) => [...entry.subjects]));
        const where = subjects.size === 1 ? ` while importing ${[...subjects][0]}` : '';
        message =
          `All ${state.attemptedCount} accounts were skipped${where}, so nothing was imported. This points ` +
          `to a global failure, such as an expired access token, rather than individual accounts ` +
          `being inaccessible. Errors: ${describe(entries)}`;
      }
      const error = new Error(message);
      // Flagged ONLY when every account was turned away for permissions -- something the
      // customer can act on, and RunFailureReport then keeps the readable message instead
      // of a stack. A run whose accounts died on 500s is not that: it must page.
      error.isWarning = failed.length === 0;
      throw error;
    }

    // Deliberately AFTER the all-failed throw: this line means "some accounts imported,
    // these did not". Emitting it for a run where nothing imported reported a partial
    // skip for a total failure -- the D2 regression.
    if (skipped.length) {
      this.context.log(
        LOG_LEVEL.WARN,
        state.accountless
          ? `Part of the import was skipped and its data is missing: ${describe(skipped)}`
          : `${skipped.length} out of ${state.attemptedCount} accounts were skipped and their ` +
              `data is missing. Skipped accounts: ${skipped.map(([id]) => id).join(', ')}`
      );
    }

    if (failed.length) {
      // Some accounts imported and at least one failed hard. Everything that COULD load
      // has loaded by now -- this runs after the last account of the last date -- so
      // failing here costs no data and is the only honest verdict: reporting `completed`
      // would tell the scheduler the window is done when part of it was never read.
      // Unflagged, so it pages; the cursor was already withheld for those passes.
      throw new Error(
        state.accountless
          ? `Part of the import failed, so this window is incomplete and will be requested ` +
              `again. Errors: ${describe(failed)}`
          : `${failed.length} out of ${state.attemptedCount} accounts did not import, so this ` +
              `window is incomplete and will be requested again. Errors: ${describe(failed)}`
      );
    }
  }


  // --- node passes ---

  /**
   * Lazily builds (and memoizes) the storage for a node, re-claiming the
   * per-node context parameters each time so an interleaved node cannot leave
   * them pointing elsewhere. One storage per node matches main, which memoized
   * them in `this.storages[nodeName]`.
   *
   * The re-claim covers Fields as well as DestinationTableName: the storage is
   * memoized but its init() is not, so node B's deferred table creation would
   * otherwise read whichever node's field list was written last.
   *
   * storage.init() is NOT called here: that is what actually creates the
   * destination table (DuckDB/BigQuery/...), so it stays deferred until a
   * write is actually wanted (matches main, where `data.length ||
   * CreateEmptyTables` gated the whole write, table creation included).
   *
   * @private
   */
  _nodeWriter(writers, node) {
    let writer = writers.get(node.name);
    if (!writer) {
      let storage;
      try {
        storage = this.getStorageForNode(node.name, node.schema, node.fields);
      } catch (error) {
        throw asStorageFailure(error);
      }
      writer = {
        nodeName: node.name,
        storage,
        uniqueKeys: this.getUniqueKeysForNode(node.name, node.schema),
        initialized: false,
      };
      writers.set(node.name, writer);
    } else {
      this._wireNodeConfig(node.name, node.schema, node.fields, writer.uniqueKeys);
    }
    return writer;
  }

  /**
   * Writes one batch through a node's storage, gated on data presence /
   * CreateEmptyTables.
   *
   * saveData is called unconditionally WITHIN the gate (even with 0 rows) so
   * that storages which defer table creation into saveData() itself --
   * AwsRedshiftStorage / AwsAthenaStorage, see their saveData() empty-batch
   * branches -- get a chance to create the table. init() alone does not create
   * the table for those two.
   *
   * @private
   */
  async _writeBatch(writer, data, fields) {
    const createEmptyTables = this.context.getParameter('CreateEmptyTables')?.value;
    if (!((data && data.length > 0) || createEmptyTables)) return;
    const rows = await this.resolveShortLinks(writer.nodeName, data || [], fields);
    try {
      if (!writer.initialized) {
        await writer.storage.init();
        writer.initialized = true;
      }
      await writer.storage.saveData(this._addMissingFields(rows, fields));
    } catch (error) {
      throw asStorageFailure(error);
    }
    this._countRows(writer.nodeName, rows.length);
  }

  /**
   * Resolves short links for the fields a schema node declares under `shortLinks`, writing
   * the address each short link service points to next to the original. No-op when the node
   * has no spec, Process Short Links is off, or no spec has its field (and its `_parsed`
   * target) selected.
   *
   * The helpers are bare globals of Core/Utils/ShortLinksUtils.js, a script in the bundle's
   * scope; nothing here touches them for a node without a spec.
   *
   * @param {string} nodeName - schema node name
   * @param {object[]} data - fetched records
   * @param {string[]} fields - field names selected for the node
   * @returns {Promise<object[]>} records with resolved links, or the same array
   */
  async resolveShortLinks(nodeName, data, fields) {
    const specs = this.source?.fieldsSchema?.[nodeName]?.shortLinks;
    if (!Array.isArray(specs) || specs.length === 0 || !data.length) return data;
    if (this.context.getParameter('ProcessShortLinks')?.value === false) return data;

    const selected = new Set(fields || []);
    // An object spec only needs its field; a sibling `_parsed` target also needs the source field
    const activeSpecs = specs.filter(
      spec => selected.has(spec.field) && (spec.urlKey || selected.has(spec.target))
    );
    if (activeSpecs.length === 0) return data;

    const cache = this._shortLinksCache();
    // Only allowlisted domains resolve: the built-in public shorteners in ShortLinksUtils
    // plus the deployment's CONNECTOR_SHORT_LINK_DOMAINS. Data Mart configuration never
    // extends the list.
    return resolveShortLinkFields(data, activeSpecs, {
      allowedHosts: getShortLinkDomainsFromEnv(),
      resolvedLinksCache: cache.resolved,
      failedLinks: cache.failed,
    });
  }

  /**
   * The run's short link cache, seeded on first use from the resolutions earlier runs of this
   * Data Mart persisted (`runConfig.state.shortLinks`), so a link is requested once, not once
   * per run.
   * @private
   */
  _shortLinksCache() {
    if (!this._shortLinks) {
      const persisted = loadShortLinksState(this.context.runConfig?.state?.shortLinks);
      this._shortLinks = {
        persisted,
        resolved: new Map(Array.from(persisted, ([original, { url }]) => [original, url])),
        // A failed request stays cached for this run only, so the next run retries it
        failed: new Set(),
      };
    }
    return this._shortLinks;
  }

  /**
   * Persists the short links this run answered, once, at the end of the run. The cache only
   * saves requests and does not change the imported data, so a failure here is logged and
   * never fails the run.
   * @private
   */
  _flushShortLinksState() {
    const cache = this._shortLinks;
    if (!cache) return;
    // Every answered request is kept, including URLs that did not redirect; a failed one never is
    const answered = Array.from(cache.resolved).filter(([original]) => !cache.failed.has(original));
    if (!answered.some(([original]) => !cache.persisted.has(original))) return;

    try {
      const now = Date.now();
      const entries = new Map(
        answered.map(([original, url]) => [
          original,
          { url, at: cache.persisted.get(original)?.at ?? now },
        ])
      );
      this.context.updateState({ shortLinks: buildShortLinksState(entries, now) });
    } catch (error) {
      this.context.log(LOG_LEVEL.INFO, `Failed to persist short link cache: ${error.message}`);
    }
  }

  /**
   * Normalizes the `accounts` argument of the public process*Node methods so
   * they stay callable with a single account (as GoogleSheets' unit test does).
   * @private
   */
  _asAccountList(accounts) {
    return Array.isArray(accounts) ? accounts : [accounts];
  }

  async processCatalogNode(nodeName, fields, schema, accounts, state) {
    const accountList = this._asAccountList(accounts);
    const runState = state || this._createRunState(accountList);
    const writers = new Map();
    const node = { name: nodeName, fields, schema };

    for (const account of accountList) {
      await this._runForAccount(runState, account, async () => {
        const writer = this._nodeWriter(writers, node);
        const data = await this.source.fetchData({
          nodeName,
          fields,
          accountId: account?.id ?? null,
          startDate: null,
          endDate: null,
          // A source that fetches a catalog in batches writes each one as it arrives, as
          // main's Microsoft Ads and Facebook did: a large catalog does not fit in memory,
          // and a page that fails must not cost the pages before it.
          onBatch: batch => this._writeBatch(writer, batch, fields),
          batch: writer.storage.constructor.RESUME_BATCH,
          destinationParameters: writer.storage.constructor.DESTINATION_PARAMETERS,
        });
        await this._writeBatch(writer, data, fields);
      }, nodeName);
    }
    // Catalog nodes are full snapshots; no incremental state to persist.
  }

  /**
   * Time-series nodes, grouped by the date strategy their source declares.
   *
   * The day-by-day nodes are processed together under ONE day loop rather than
   * one loop each. With a loop per node, node A could finish every day for
   * every account and checkpoint the cursor at today before node B was started
   * -- reintroducing, one level down, the very race the account nesting used to
   * cause. main nested the nodes innermost for the same reason.
   *
   * The RANGE nodes, which run first, are held to the same rule: they do NOT
   * checkpoint their own window. The invariant is that the persisted cursor
   * never exceeds the last day EVERY time-series node in the run completed, and
   * a range node emitting its window end (today, for an INCREMENTAL run) before
   * the day loop had even started broke it -- the backend persists a StateEvent
   * immediately and unconditionally, so a day-by-day sibling that then failed
   * for every account could not take it back. `state.cursorHalted` only
   * suppresses LATER emissions; it cannot retract a persisted one.
   *
   * @private
   */
  async _processTimeSeriesNodes(nodes, accounts, state) {
    if (!nodes.length) return;

    const lagging = nodes.filter(
      node =>
        this.source.getDateStrategy(node.name) !== DATE_STRATEGY.NONE &&
        (this.source.getEndLagDays?.(node.name) ?? 0) > 0
    );
    const dateRange = lagging.length ? this.getDateRange() : null;
    if (dateRange) {
      state.cursorCap = lagging
        .map(node => this._nodeWindowEnd(node, dateRange))
        .reduce((earliest, date) => (date < earliest ? date : earliest));
    }

    const dayByDayNodes = [];
    const windowEndDates = [];
    for (const node of nodes) {
      const strategy = this.source.getDateStrategy(node.name);
      if (strategy === DATE_STRATEGY.RANGE) {
        const completedThrough = await this._processWindowNode(node, accounts, state);
        if (completedThrough) windowEndDates.push(completedThrough);
      } else if (strategy === DATE_STRATEGY.NONE) {
        await this._processUndatedNode(node, accounts, state);
      } else {
        dayByDayNodes.push(node);
      }
    }

    await this._processDayByDayNodes(dayByDayNodes, accounts, state);

    // A completed range node covers every day of the window at once, so when a
    // day-by-day node also ran, its per-day checkpoints already say everything
    // the range nodes could -- and they are the ones that have to gate the
    // cursor, being the slower pass. Their per-day emission is deliberately
    // kept rather than collapsed into one at the end: it is what makes a long
    // run resumable if the pod dies midway.
    //
    // Only a run with range nodes and NO day-by-day node has nothing left to
    // emit, and an incremental connector built that way would never progress.
    // It claims the window here instead, at the EARLIEST end date any range
    // node reached, and only if no pass has halted the cursor.
    if (dayByDayNodes.length || !windowEndDates.length) return;
    this._emitCursor(
      state,
      windowEndDates.reduce((earliest, date) => (date < earliest ? date : earliest))
    );
  }

  /**
   * DATE_STRATEGY.RANGE: one request per account covering the whole window.
   *
   * A range node either completes the window or it does not, so it reports the
   * window end back to _processTimeSeriesNodes rather than checkpointing it
   * itself -- see the note there on why claiming it inline lost a sibling
   * node's whole window.
   *
   * @returns {Promise<string|null>} the window end this node completed, or null
   *   when no account completed it (or the node had no window at all)
   * @private
   */
  async _processWindowNode(node, accounts, state) {
    const dateRange = this.getDateRange();
    if (!dateRange) {
      this.context.log(LOG_LEVEL.WARN, `Could not determine date range for node "${node.name}"`);
      return null;
    }
    const endDate = this._nodeWindowEnd(node, dateRange);
    if (endDate < dateRange.startDate) {
      this._logLaggedOut(node, dateRange, endDate);
      return null;
    }
    this._logLagCut(node, dateRange, endDate);

    const writers = new Map();
    let completedBy = 0;
    this._beginPass(state);

    for (const account of accounts) {
      const done = await this._runForAccount(state, account, async () => {
        const writer = this._nodeWriter(writers, node);
        const data = await this.source.fetchData({
          nodeName: node.name,
          fields: node.fields,
          accountId: account?.id ?? null,
          startDate: dateRange.startDate,
          endDate,
          // The window is still claimed only at the end of the pass, not per batch.
          onBatch: batch => this._writeBatch(writer, batch, node.fields),
          batch: writer.storage.constructor.RESUME_BATCH,
          destinationParameters: writer.storage.constructor.DESTINATION_PARAMETERS,
        });
        await this._writeBatch(writer, data, node.fields);
      }, node.name);
      if (done) completedBy += 1;
    }

    // The same guard _advanceCursor applies to a day, for the same two reasons: a
    // pass no account completed is a pass whose data moving past it would lose, and
    // a hard failure on any account leaves that account's window unread. The halt is
    // sticky for the rest of the run.
    if (completedBy === 0 || state.passHardFailures > 0) {
      state.cursorHalted = true;
      return null;
    }
    return endDate;
  }

  /**
   * DATE_STRATEGY.NONE: the node carries no date window at all, so there is
   * exactly ONE request to make per account.
   *
   * This used to fall through to the day-by-day loop, which asked for the same
   * dateless request once per day of the window -- DeclarativeSource returns
   * NONE whenever a manifest node omits `incremental.strategy`, and
   * _withDateWindow returns the spec unchanged for NONE, so nothing whatsoever
   * differed between those requests. A builder-authored manifest with
   * `isTimeSeries: true` and no `incremental` block therefore issued 45-75
   * identical requests on its first run and wrote that many duplicate batches.
   *
   * No checkpoint is emitted: a node that never reads the cursor must not move
   * it, and moving it here would also defeat a sibling day-by-day node that is
   * deliberately holding it back.
   *
   * @private
   */
  async _processUndatedNode(node, accounts, state) {
    await this.processCatalogNode(node.name, node.fields, node.schema, accounts, state);
  }

  /**
   * DATE_STRATEGY.DAY_BY_DAY (the default), nested exactly as main did it:
   * day (outer) -> account -> node (inner), with the checkpoint emitted at the
   * bottom of the day loop.
   * @private
   */
  async _processDayByDayNodes(nodes, accounts, state) {
    if (!nodes.length) return;

    const dateRange = this.getDateRange();
    if (!dateRange) {
      this.context.log(
        LOG_LEVEL.WARN,
        `Could not determine date range for node "${nodes[0].name}"`
      );
      return;
    }

    const writers = new Map();
    const endDates = new Map(nodes.map(node => [node, this._nodeWindowEnd(node, dateRange)]));
    for (const [node, end] of endDates) {
      if (end < dateRange.startDate) this._logLaggedOut(node, dateRange, end);
      else this._logLagCut(node, dateRange, end);
    }
    const lastDay = [...endDates.values()].reduce((latest, date) => (date > latest ? date : latest));

    for (const date of this._iterateDates(dateRange.startDate, lastDay)) {
      const formattedDate = this._formatDate(date);
      const dayNodes = nodes.filter(node => endDates.get(node) >= formattedDate);
      let completedBy = 0;
      this._beginPass(state);

      for (const account of accounts) {
        // An account failing outright has halted the cursor for the whole run, so nothing it
        // reads from here on can be checkpointed. One failure may be passing, and the days
        // after still load; the same one again and again is not, and asking every day spent
        // the full retry budget each time. Such an account sits out, counted as failing this
        // day too, and the run fails over it at the end and asks for the window again.
        if (this._keepsFailing(state, account)) {
          state.passHardFailures += 1;
          continue;
        }
        // One try/catch around the whole node loop, as main had it: a failing account
        // loses node 3 for this day only -- the other accounts are unaffected. Whether this
        // date is then checkpointed is _advanceCursor's call, and it turns on the KIND of
        // failure, not on there having been one.
        const done = await this._runForAccount(state, account, async () => {
          for (const node of dayNodes) {
            const writer = this._nodeWriter(writers, node);
            const data = await this.source.fetchData({
              nodeName: node.name,
              fields: node.fields,
              accountId: account?.id ?? null,
              startDate: formattedDate,
              endDate: formattedDate,
            });
            await this._writeBatch(writer, data, node.fields);
          }
        }, formattedDate);
        if (done) completedBy += 1;
      }

      if (completedBy === 0 && state.passHardFailures === 0 && accounts.length > 0) {
        this._stopAtSkippedDay(state, formattedDate);
      }
      this._advanceCursor(state, completedBy, formattedDate);
    }
  }

  /**
   * Kept for callers that drive a single time-series node directly; run() goes
   * through _processTimeSeriesNodes so that every day-by-day node shares one
   * day loop.
   */
  async processTimeSeriesNode(nodeName, fields, schema, accounts, state) {
    const accountList = this._asAccountList(accounts);
    await this._processTimeSeriesNodes(
      [{ name: nodeName, fields, schema }],
      accountList,
      state || this._createRunState(accountList)
    );
  }

  /**
   * Full-refresh node: the source's snapshot replaces the destination table
   * outright, so a row or column that disappeared upstream also disappears
   * downstream. A catalog node cannot express this — its MERGE only ever adds
   * and updates, never removes.
   *
   * The snapshot is accumulated across ALL accounts and written ONCE. Calling
   * replaceData per account made every account truncate and rewrite the table,
   * so with an `accounts` block only the last account's rows survived.
   *
   * Fields come from the fetched data rather than from configuration, because
   * a full-refresh source is one whose schema lives in the data (a
   * spreadsheet's header row). The discovered list is written back into the
   * context so storage sees it via getSelectedFields(), and emitted so the
   * host's stored selection stops drifting from the real table.
   *
   * @param {string} nodeName
   * @param {string[]} nodeFields - fields selected in config, if any
   * @param {object} schema - the node's fieldsSchema entry
   * @param {Array|object|null} accounts - accounts to snapshot (or a single one)
   * @param {object} [state] - run state from _createRunState
   */
  async processFullRefreshNode(nodeName, nodeFields, schema, accounts, state) {
    const accountList = this._asAccountList(accounts);
    const runState = state || this._createRunState(accountList);
    // Collected per account and flattened once. `rows.push(...data)` would pass
    // every row as a separate argument and blow the engine's argument limit
    // (RangeError) on a large snapshot -- and a full-refresh source is exactly
    // the kind that returns one: Google Sheets hands back a whole sheet. The
    // single-account case, which is every full-refresh source today, keeps the
    // fetched array as-is instead of copying it.
    const batches = [];
    // Accounts that contributed no batch because they were skipped, keyed the
    // same way _reportAccountOutcomes counts them so a repeated id cannot make
    // one missing account look like two.
    const missing = new Set();

    for (const account of accountList) {
      const done = await this._runForAccount(runState, account, async () => {
        const data = await this.source.fetchData({
          nodeName,
          fields: nodeFields,
          accountId: account?.id ?? null,
          startDate: null,
          endDate: null,
        });
        if (data && data.length) batches.push(data);
      }, nodeName);
      if (!done) missing.add(this._accountKey(account));
    }

    // A partial snapshot cannot express "replace". The write below truncates
    // and swaps the whole destination table (GoogleBigQueryStorage.replaceData
    // stages then publishes over the live table, with no empty-snapshot guard
    // of its own), so publishing without a skipped account's rows DELETES what
    // that account imported on earlier runs -- and no later run can put them
    // back, because the next snapshot is built from upstream, not from the
    // table. With every account skipped the snapshot is empty, and
    // CreateEmptyTables defaults to TRUE for declarative manifests, so the
    // rows.length guard below does not catch that case either: an expired token
    // replaced the live table with zero rows.
    //
    // _runForAccount swallows an `isWarning` failure so the OTHER accounts can
    // still import, which is right for an additive node and wrong for this one.
    // main had no such window at all: startImportProcess called fetchData()
    // with no try/catch, so any error aborted before the destructive write and
    // failed the run. Failing here keeps that parity -- merely skipping the
    // write would leave a run that imported nothing reporting COMPLETED.
    //
    // Flagging the error is safe for the same reason _resolveAccounts' is: it
    // is thrown outside _runForAccount, so _recordAccountFailure can never see
    // it and mistake it for an account-scoped 401/403.
    if (missing.size) {
      const keys = [...missing];
      const errorsOf = key => runState.issues.get(key)?.errors ?? [];
      const lastError = key => errorsOf(key)[errorsOf(key).length - 1];
      // With a single account, or none to speak of (Google Sheets), its own error says what
      // went wrong, with its stack; wrapping it only hid the cause.
      if (runState.attemptedCount === 1 && lastError(keys[0])) throw lastError(keys[0]);

      const error = new Error(
        `Node "${nodeName}" replaces its whole destination table on every run, but ` +
          `${missing.size} of ${runState.attemptedCount} accounts could not be read, so this ` +
          `snapshot is missing their rows. Publishing it would delete the data those accounts ` +
          `imported earlier, so the run is failed instead and the table is left untouched. ` +
          `Errors: ${keys.map(key => `${key}: ${lastError(key)?.message ?? 'unknown error'}`).join('; ')}`
      );
      // A warning only when every missing account was turned away for permissions, the
      // same rule _reportAccountOutcomes applies: an account that died on a 500 must page.
      error.isWarning = keys.every(key => errorsOf(key).every(e => e?.isWarning === true));
      throw error;
    }

    const rows = batches.length === 1 ? batches[0] : batches.flat();

    // Re-read the schema: fetchData() is what discovers the real columns, so
    // the entry handed to us above can still be the placeholder. A source that did
    // replace it (Google Sheets reads its columns from the header row), or a run given
    // no field list, takes every column it has; a node whose fields are declared keeps
    // the selection its user made.
    const discoveredSchema = this.source.fieldsSchema[nodeName] || schema;
    const fields =
      discoveredSchema !== schema || !nodeFields?.length
        ? Object.keys(discoveredSchema.fields || {})
        : [];

    if (fields.length) {
      const fieldsParam = this.context.getParameter('Fields');
      const value = fields.map(field => `${nodeName} ${field}`).join(', ');
      if (fieldsParam) {
        fieldsParam.value = value;
      } else {
        this.context.storageConfig.Fields = { value };
      }
      this.context.updateFields(fields);
    }

    this.context.log(
      LOG_LEVEL.INFO,
      rows.length
        ? `${rows.length} rows were fetched for node "${nodeName}"`
        : `No data rows were fetched for node "${nodeName}"`
    );

    // Publishing an EMPTY snapshot is how rows deleted upstream disappear
    // downstream, so it stays the default -- main's GoogleSheetsConnector called
    // replaceData(data) unconditionally and GoogleSheets/Source.js declares no
    // CreateEmptyTables parameter at all. An operator who explicitly turned
    // empty tables off is honoured, though; a truncate is the one write that
    // cannot be undone by the next run.
    const createEmptyTables = this.context.getParameter('CreateEmptyTables')?.value;
    if (rows.length === 0 && createEmptyTables === false) return;

    // Built after the field write-back: getStorageForNode() resolves the
    // destination and the storage reads the selected fields from the context.
    // No node fields are passed on purpose -- Fields already holds this node's
    // list, the discovered one written above or its user's selection, and
    // handing over the configured selection would make _wireSelectedFields
    // overwrite a discovered list with a stale (often empty) one.
    const storage = this.getStorageForNode(nodeName, discoveredSchema);
    const snapshot = this._oneRowPerKey(rows, discoveredSchema.uniqueKeys || []);
    if (snapshot.length < rows.length) {
      this.context.log(
        LOG_LEVEL.INFO,
        `${rows.length - snapshot.length} rows of node "${nodeName}" repeated the unique key of ` +
          `another row; the table keeps the last one read for each key.`
      );
    }
    await storage.replaceData(snapshot);
    this._countRows(nodeName, snapshot.length);
  }

  /** @private */
  _countRows(nodeName, count) {
    if (!this._rowsByNode) return;
    this._rowsByNode.set(nodeName, (this._rowsByNode.get(nodeName) ?? 0) + count);
  }

  /**
   * Reports 0 rows written for every node that loaded nothing in a completed run. The
   * storages report only the rows they write, so without this Run History showed such a run
   * as a plain success with no count at all.
   *
   * @param {object[]} nodes the run's planned nodes
   * @private
   */
  _reportEmptyNodes(nodes) {
    for (const node of nodes) {
      if (this._rowsByNode?.get(node.name) > 0) continue;
      this.context.emitAnalytics('rows_written', 0, {
        node: this.source.getDestinationName(node.name, node.schema),
      });
    }
  }

  /**
   * One row per unique key, the last one read: what a MERGE keeps. The storages dedupe
   * their write buffers the same way, and Snowflake and Databricks then compare the staging
   * table's row count with the rows they were given, so a snapshot repeating a key failed
   * every run with a row count mismatch.
   *
   * @param {object[]} rows the snapshot as read
   * @param {string[]} uniqueKeys the node's unique key fields
   * @returns {object[]} the rows, or a new array with the repeated keys merged
   * @private
   */
  _oneRowPerKey(rows, uniqueKeys) {
    if (!uniqueKeys.length || rows.length < 2) return rows;
    const byKey = new Map();
    for (const row of rows) {
      byKey.set(JSON.stringify(uniqueKeys.map(key => row[key] ?? null)), row);
    }
    return byKey.size === rows.length ? rows : [...byKey.values()];
  }

  /**
   * Ensures every selected field is present as a key on each record, restoring
   * main's `addMissingFieldsToData` (see AbstractConnector.js on main,
   * `addMissingFieldsToData`, called from every bundled connector right before
   * `storage.saveData()`). Some APIs omit a field entirely from a given record;
   * without this, the field vanishes as a key instead of surfacing as an
   * explicit null -- which several bundled connectors' row-mapping helpers
   * (e.g. `if (field in record)` style lookups in LinkedInAds, MicrosoftAds'
   * Helper.filterByFields, TikTokAds' castFields) rely on to emit the column
   * at all.
   *
   * @param {object[]} data - fetched records
   * @param {string[]} selectedFields - field names selected for this node
   * @returns {object[]} the same array, with missing selected fields null-filled in place
   */
  _addMissingFields(data, selectedFields) {
    if (!data || !data.length || !selectedFields || !selectedFields.length) {
      return data;
    }
    for (const record of data) {
      for (const field of selectedFields) {
        if (!(field in record)) record[field] = null;
      }
    }
    return data;
  }

  // --- Date range logic (preserved from original AbstractConnector) ---

  getDateRange() {
    if (this.context.runConfig.type === RUN_CONFIG_TYPE.MANUAL_BACKFILL) {
      return this._getManualBackfillDateRange();
    }
    return this._getIncrementalDateRange();
  }

  _getManualBackfillDateRange() {
    const data = this.context.runConfig.data || [];
    let startDate = null;
    let endDate = null;

    for (const item of data) {
      if (item.configField === 'StartDate') startDate = item.value;
      if (item.configField === 'EndDate') endDate = item.value;
    }

    // main parity (AbstractConnector._getManualBackfillDateRange): a missing
    // StartDate must fail loudly. The redesigned engine returned null here,
    // which the caller (processTimeSeriesNode) treated as "nothing to do" --
    // logging a WARN and silently skipping the node, so the run still emitted
    // ControlEvent(COMPLETED) with 0 rows written instead of surfacing the
    // misconfiguration.
    if (!startDate) {
      throw new Error('StartDate is required for manual backfill');
    }
    if (!endDate) endDate = this._formatDate(new Date());

    // An unreadable date must fail here, loudly. POST /data-marts/:id/run
    // forwards runConfig.data values unchecked (its DTO only validates that
    // `data` is an object) and AbstractContext.validate() runs BEFORE
    // _processRunConfig() applies them, so a value of any shape reaches this
    // method. When _parseDate returned NaN for it, every comparison below was
    // false (NaN compares false against everything), so nothing was rejected --
    // and _iterateDates then ran `for (let t = NaN; t <= NaN; ...)`, i.e. zero
    // days. The run reported COMPLETED having fetched nothing.
    const startMs = this._requireParsedDate('StartDate', startDate);
    let endMs = this._requireParsedDate('EndDate', endDate);
    const today = this._formatDate(new Date());
    const todayMs = this._parseDate(today);

    // Validate that EndDate is not earlier than StartDate.
    if (endMs < startMs) {
      throw new Error(`EndDate (${endDate}) cannot be earlier than StartDate (${startDate})`);
    }

    // Validate that StartDate is not in the future.
    if (startMs > todayMs) {
      throw new Error(`StartDate (${startDate}) cannot be in the future`);
    }

    // EndDate in the future is clamped to today, not an error. Logged at INFO
    // (as main's config.logMessage did): the clamp is the DESIGNED handling --
    // the run request DTO was deliberately loosened to accept a future EndDate
    // precisely because the engine clamps it. At WARN the backend would list it
    // among the run's warnings, flagging a complete, correct backfill for doing
    // exactly what it was designed to do.
    if (endMs > todayMs) {
      this.context.log(LOG_LEVEL.INFO, `EndDate (${endDate}) is in the future, adjusting to today`);
      endMs = todayMs;
    }

    // Cap the window, last line of defence. The backend splits a longer backfill into
    // segments of at most this many days and sends one per attempt, so this is the
    // invariant it guarantees; it catches any path that does not go through the backend,
    // because the cost of missing it is not a slow run but a wedged one: a day-by-day node issues one request
    // per account per day, so an accidental multi-year range holds a concurrency slot for
    // hours before anything notices.
    const daysToFetch =
      Math.floor((endMs - startMs) / (1000 * 60 * 60 * 24)) + 1;
    if (daysToFetch > MAX_MANUAL_BACKFILL_DAYS) {
      throw new Error(
        `Manual backfill is limited to ${MAX_MANUAL_BACKFILL_DAYS} days per run (requested ${daysToFetch} days)`
      );
    }

    // Normalize back to YYYY-MM-DD rather than echoing the accepted input: the
    // RANGE strategy hands these straight to source.fetchData(), which injects
    // them into the upstream request (DeclarativeSource._withDateWindow puts
    // them in the query string / request body), so an ISO-8601 timestamp the
    // engine tolerated must not reach the API verbatim.
    return {
      startDate: this._formatDate(new Date(startMs)),
      endDate: this._formatDate(new Date(endMs)),
    };
  }

  _getIncrementalDateRange() {
    const startDate = this._getIncrementalStartDate();
    const endDate = this._formatDate(new Date());
    return { startDate, endDate };
  }

  _getIncrementalStartDate() {
    const lastRequested = this.context.getParameter('LastRequestedDate');
    if (lastRequested && lastRequested.value) {
      return this._applyLookbackWindow(lastRequested.value);
    }
    // Default: 1st of previous month (UTC to avoid local-tz off-by-one)
    const now = new Date();
    const firstOfLastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    return this._formatDate(firstOfLastMonth);
  }

  _applyLookbackWindow(dateStr) {
    const lookback = this.context.getParameter('ReimportLookbackWindow');
    const days = lookback ? Number(lookback.value) || 0 : 0;
    const dateMs = this._parseDate(dateStr);
    const adjusted = new Date(dateMs - days * 86400000);
    return this._formatDate(adjusted);
  }

  /**
   * Apply MANUAL_BACKFILL overrides to context parameters.
   * Side effect: mutates `param.value` on context parameters listed in runConfig.data.
   */
  _processRunConfig() {
    if (this.context.runConfig.type === RUN_CONFIG_TYPE.MANUAL_BACKFILL) {
      for (const item of this.context.runConfig.data || []) {
        const param = this.context.getParameter(item.configField);
        if (param) {
          param.value = item.value;
        }
      }
    }
  }

  /**
   * Yields every day in [startDate, endDate] as a UTC-midnight Date.
   *
   * The bounds are guarded rather than trusted: a NaN bound makes `t <= endMs`
   * false on the very first check, so the loop yields nothing at all and the
   * caller sees an empty range instead of an error -- the run then completes
   * having imported none of the requested days. Guarding here as well as in
   * _getManualBackfillDateRange keeps that impossible for every caller,
   * including the incremental path.
   */
  *_iterateDates(startDateStr, endDateStr) {
    const startMs = this._requireParsedDate('start date', startDateStr);
    const endMs = this._requireParsedDate('end date', endDateStr);
    for (let t = startMs; t <= endMs; t += 86400000) {
      yield new Date(t);
    }
  }

  /**
   * Parses a date, failing loudly when it cannot be read.
   *
   * The thrown error is deliberately NOT flagged `isWarning`. That flag is
   * overloaded: _recordAccountFailure reads it as "an account-scoped 401/403,
   * safe to skip and carry on with the other accounts". A misconfigured window
   * must fail the run instead of quietly skipping accounts -- which, with more
   * than one account, would land on the partial-skip path that completes the
   * run. (_resolveAccounts' error is flagged, and safely so, because it is
   * thrown before the account loop begins.)
   *
   * @param {string} label the field or bound the value came from
   * @param {*} value the configured value
   * @returns {number} milliseconds since epoch, at UTC midnight
   * @throws {Error} naming the field and the offending value
   * @private
   */
  _requireParsedDate(label, value) {
    const ms = this._parseDate(value);
    if (Number.isNaN(ms)) {
      throw new Error(
        `${label} (${String(value)}) is not a valid date. Use YYYY-MM-DD (e.g. 2024-01-15) or an ` +
          `ISO-8601 timestamp (e.g. 2024-01-15T00:00:00.000Z).`
      );
    }
    return ms;
  }

  /**
   * Parses a date value to UTC midnight (avoids DST/local-tz off-by-one).
   *
   * Accepts YYYY-MM-DD, an ISO-8601 timestamp, a Date and a numeric epoch;
   * anything else returns NaN for the caller to reject. main tolerated the
   * timestamp form because _processRunConfig coerced a `requiredType === 'date'`
   * value with `new Date(value)` before it got here; this engine dropped that
   * step, and the old `dateStr.split('-').map(Number)` read
   * '2024-01-15T00:00:00.000Z' as [2024, 1, NaN] -> NaN.
   *
   * Everything is pinned to UTC midnight, including a Date/epoch input: the
   * day-by-day loop steps in whole days from the start bound, so a bound at
   * 23:00 would drop the last day of the window off the end of the range.
   *
   * @param {string|Date|number} value
   * @returns {number} milliseconds since epoch, or NaN when unreadable
   */
  _parseDate(value) {
    if (value instanceof Date) {
      const ms = value.getTime();
      if (Number.isNaN(ms)) return NaN;
      return Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
    }

    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return NaN;
      const asDate = new Date(value);
      return Date.UTC(asDate.getUTCFullYear(), asDate.getUTCMonth(), asDate.getUTCDate());
    }

    if (typeof value !== 'string') return NaN;

    // The calendar date is read component-wise from the YYYY-MM-DD prefix and
    // any time part is ignored, for two reasons. It pins the value to UTC
    // midnight, so a local timezone cannot drift it by a day. And it takes the
    // date the customer wrote literally: shifting '2024-01-15T23:00:00-05:00'
    // into UTC would silently backfill the 16th instead of the 15th.
    //
    // 1-2 digit month/day components stay accepted because the old split('-')
    // accepted them and a stored config must not start failing. Out-of-range
    // components (e.g. '2024-13-45') keep rolling over via Date.UTC, which is
    // also what the old implementation did -- that is parity, not this fix's
    // business. A 1-3 digit year is NOT accepted: Date.UTC would map it into
    // 19xx, so such a config was requesting the wrong century's data already,
    // and failing loudly beats importing nothing.
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[Tt ].*)?$/.exec(value.trim());
    if (!match) return NaN;
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  }

  _formatDate(date) {
    return date.toISOString().split('T')[0];
  }
}
