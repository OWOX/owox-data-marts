/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { runChildSlices } from './partitionChild.js';
import { resolveValueList } from './valueList.js';

/**
 * Retrieves a "list" partition node: slice values come from a static list
 * (literal `values` or a comma-string `valuesFromParameter`); the child request
 * runs once per distinct value with scope.stream_slice[partitionField]. No parent
 * fetch; the orchestrator and pruneToNode are unaffected (same as substream).
 */
export class ListPartitionRetriever {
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
    onRecords = null,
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
    this.onRecords = onRecords;
    // True when the page or slice cap, not the end of the data, ended the last run().
    this.stoppedAtLimit = false;
  }

  async run(scope, options = {}) {
    this.stoppedAtLimit = false;
    const resolved = resolveValueList(this.partitionRouter, scope);
    const seen = new Set();
    const sliceValues = [];
    for (const value of resolved) {
      if (seen.has(value)) continue;
      if (sliceValues.length >= this.maxSlices) {
        this.stoppedAtLimit = true;
        break;
      }
      seen.add(value);
      sliceValues.push(value);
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
        onLimit: () => (this.stoppedAtLimit = true),
        onRecords: this.onRecords,
      },
      scope,
      { startAt, onSlice: options.onSlice }
    );
  }
}
