/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { SyncRetriever } from './SyncRetriever.js';
import { Paginator } from './Paginator.js';
import { RecordSelector } from './RecordSelector.js';
import { getPath } from './pathUtils.js';
import { runChildSlices } from './partitionChild.js';

/**
 * Retrieves a "substream" node. The parent slice-producer (inline in
 * partitionRouter) is fetched to produce distinct non-null key values; the child
 * request then runs once per key (see runChildSlices). The parent is NOT a
 * separate node, so the orchestrator and pruneToNode are unaffected.
 */
export class SubstreamRetriever {
  constructor({
    requester,
    partitionRouter,
    childRequestSpec,
    childRecordSelector,
    childPagination = null,
    maxPages,
    maxRows = Infinity,
    maxSlices = Infinity,
    context = null,
  }) {
    this.requester = requester;
    this.partitionRouter = partitionRouter;
    this.childRequestSpec = childRequestSpec;
    this.childRecordSelector = childRecordSelector;
    this.childPagination = childPagination;
    this.maxPages = maxPages;
    this.maxRows = maxRows;
    this.maxSlices = maxSlices;
    this.context = context;
  }

  async run(scope, options = {}) {
    const parent = this.partitionRouter.parent;
    const sliceProducer = new SyncRetriever({
      requester: this.requester,
      recordSelector: new RecordSelector({ recordPath: parent.recordPath || [] }),
      requestSpec: parent.request,
      paginator: new Paginator(parent.pagination || { type: 'none' }),
      maxPages: this.maxPages,
      maxRows: Infinity,
      context: this.context,
    });
    const parentRecords = await sliceProducer.run(scope);

    const keyPath = String(parent.key).split('.');
    const seen = new Set();
    const sliceValues = [];
    for (const record of parentRecords) {
      const value = getPath(record, keyPath);
      // An empty value gives a slice whose rows have an empty key in transformations.add.
      if (value === undefined || value === null || value === '' || seen.has(value)) continue;
      if (typeof value === 'object') {
        throw new Error(
          `SubstreamRetriever: partitionRouter.parent.key "${keyPath.join('.')}" names an object in a parent record, not a value. Point it at a string or number field of the record.`
        );
      }
      seen.add(value);
      sliceValues.push(value);
      if (sliceValues.length >= this.maxSlices) break;
    }

    const startAt = (await options.onSliceList?.(sliceValues)) ?? 0;
    return runChildSlices(
      {
        requester: this.requester,
        sliceValues,
        partitionField: this.partitionRouter.partitionField,
        childRequestSpec: this.childRequestSpec,
        childRecordSelector: this.childRecordSelector,
        childPagination: this.childPagination,
        maxPages: this.maxPages,
        maxRows: this.maxRows,
        context: this.context,
      },
      scope,
      { startAt, onSlice: options.onSlice }
    );
  }
}
