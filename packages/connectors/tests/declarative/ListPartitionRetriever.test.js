import assert from 'node:assert';
import { describe, it } from 'node:test';
import { ListPartitionRetriever } from '../../src/Core/Declarative/ListPartitionRetriever.js';
import { RecordSelector } from '../../src/Core/Declarative/RecordSelector.js';
import { sliceOf } from '../../src/Core/Declarative/recordSlices.js';

const childRequestSpec = { method: 'GET', path: '/stats/{{ stream_slice.country }}' };
const childRecordSelector = new RecordSelector({ recordPath: ['rows'] });

function mockRequester(calls) {
  return {
    async send(requestSpec, scope) {
      calls.push({ slice: scope.stream_slice ? { ...scope.stream_slice } : null });
      return { rows: [{ who: scope.stream_slice.country }] };
    },
  };
}

describe('ListPartitionRetriever', () => {
  it('runs the child once per literal value with stream_slice set', async () => {
    const calls = [];
    const pr = { type: 'list', values: ['US', 'UK'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: mockRequester(calls),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(out, [{ who: 'US' }, { who: 'UK' }]);
    assert.deepStrictEqual(
      calls.map(c => c.slice.country),
      ['US', 'UK']
    );
  });

  it('resolves values from a comma-string parameter', async () => {
    const calls = [];
    const pr = { type: 'list', valuesFromParameter: 'Countries', partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: mockRequester(calls),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: { Countries: 'US, DE' } });
    assert.deepStrictEqual(
      out.map(x => x.who),
      ['US', 'DE']
    );
  });

  it('dedupes values and caps at maxSlices', async () => {
    const calls = [];
    const pr = { type: 'list', values: ['A', 'A', 'B', 'C'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: mockRequester(calls),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
      maxSlices: 2,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(
      out.map(x => x.who),
      ['A', 'B']
    );
  });

  it('returns [] for an empty list', async () => {
    const calls = [];
    const pr = { type: 'list', valuesFromParameter: 'Missing', partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: mockRequester(calls),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    assert.deepStrictEqual(await r.run({ parameters: {} }), []);
    assert.strictEqual(calls.length, 0);
  });
});

// M5, second site: runChildSlices concatenated each slice's records with
// `all.push(...records)`, which blows V8's spread-argument limit (~125k) once a
// single slice returns a bulk page (csv/jsonl decode a whole file into one array).
describe('runChildSlices accumulates large slices without spreading', () => {
  const BULK = 200000;

  function bulkRequester() {
    return {
      async send(requestSpec, scope) {
        const tag = scope.stream_slice.country;
        return { rows: Array.from({ length: BULK }, (_, i) => ({ i, tag })) };
      },
    };
  }

  it('accumulates two bulk slices past the spread-argument limit', async () => {
    const pr = { type: 'list', values: ['US', 'UK'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: bulkRequester(),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: {} });
    assert.strictEqual(out.length, BULK * 2);
    assert.strictEqual(out[0].tag, 'US');
    assert.strictEqual(out[BULK * 2 - 1].tag, 'UK');
  });

  it('still caps a bulk slice at exactly maxRows', async () => {
    const pr = { type: 'list', values: ['US', 'UK'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: bulkRequester(),
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
      maxRows: 5,
    });
    const out = await r.run({ parameters: {} });
    assert.strictEqual(out.length, 5);
    assert.ok(
      out.every(x => x.tag === 'US'),
      'the cap must be reached inside the first slice'
    );
  });

  it('caps at exactly maxRows across a slice boundary', async () => {
    const calls = [];
    const pr = { type: 'list', values: ['US', 'UK', 'DE'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: {
        async send(requestSpec, scope) {
          const tag = scope.stream_slice.country;
          calls.push(tag);
          return {
            rows: [
              { tag, n: 1 },
              { tag, n: 2 },
            ],
          };
        },
      },
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
      maxRows: 3,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(
      out.map(x => `${x.tag}${x.n}`),
      ['US1', 'US2', 'UK1']
    );
    assert.deepStrictEqual(calls, ['US', 'UK']); // the third slice is never requested
  });
});

describe('ListPartitionRetriever children and the page budget', () => {
  let page = 0;
  const endless = {
    async send() {
      page += 1;
      return { rows: [{ x: 1 }], cursor: `always-${page}` };
    },
  };
  const router = { type: 'list', values: ['US'], partitionField: 'country' };
  const childPagination = { type: 'cursor', cursorPath: ['cursor'], cursorParam: 'c' };

  it('fails a child whose pagination never ends when the run set no cap', async () => {
    const r = new ListPartitionRetriever({
      requester: endless,
      partitionRouter: router,
      childRequestSpec,
      childRecordSelector,
      childPagination,
    });

    await assert.rejects(r.run({ parameters: {} }), /did not end after 10000 pages/);
  });

  it('reports each child page to the run, as an unpartitioned node does', async () => {
    const traces = [];
    const r = new ListPartitionRetriever({
      requester: endless,
      partitionRouter: router,
      childRequestSpec,
      childRecordSelector,
      childPagination,
      maxPages: 2,
      context: { emit: event => traces.push(event), log() {} },
    });

    await r.run({ parameters: {} });

    assert.strictEqual(traces.length, 2);
  });

  it('links each record to the slice of its child request', async () => {
    const pr = { type: 'list', values: ['US', 'UK'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: {
        async send(spec, scope) {
          return { rows: [{ who: scope.stream_slice.country }, { who: 'x' }] };
        },
      },
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(out.map(sliceOf), [
      { country: 'US' },
      { country: 'US' },
      { country: 'UK' },
      { country: 'UK' },
    ]);
    assert.deepStrictEqual(Object.keys(out[0]), ['who']);
  });

  it('links an array record to the slice of its child request', async () => {
    const pr = { type: 'list', values: ['US'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: {
        async send() {
          return { rows: [[1, 2]] };
        },
      },
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(out, [[1, 2]]);
    assert.deepStrictEqual(sliceOf(out[0]), { country: 'US' });
  });

  it('a child that returns strings runs without error and gets no slice', async () => {
    const pr = { type: 'list', values: ['US'], partitionField: 'country' };
    const r = new ListPartitionRetriever({
      requester: {
        async send() {
          return { rows: ['x', 5, null] };
        },
      },
      partitionRouter: pr,
      childRequestSpec,
      childRecordSelector,
    });
    const out = await r.run({ parameters: {} });
    assert.deepStrictEqual(out, ['x', 5, null]);
    assert.deepStrictEqual(out.map(sliceOf), [undefined, undefined, undefined]);
  });

  describe('per-slice mode', () => {
    const pr = { type: 'list', values: ['A', 'A', 'B', 'C'], partitionField: 'country' };
    const make = (calls, extra = {}) =>
      new ListPartitionRetriever({
        requester: {
          async send(_spec, scope) {
            calls.push(scope.stream_slice.country);
            // fresh rows per call: a shared body would alias records across slices
            return {
              rows: [{ who: scope.stream_slice.country }, { who: scope.stream_slice.country }],
            };
          },
        },
        partitionRouter: pr,
        childRequestSpec,
        childRecordSelector,
        ...extra,
      });

    it('hands each slice to onSlice in order and returns []', async () => {
      const calls = [];
      const got = [];
      const out = await make(calls).run(
        { parameters: {} },
        { onSlice: async (records, i) => got.push([i, records.map(r => r.who)]) }
      );
      assert.deepStrictEqual(out, []);
      assert.deepStrictEqual(got, [
        [0, ['A', 'A']],
        [1, ['B', 'B']],
        [2, ['C', 'C']],
      ]);
    });

    it('passes deduped values to onSliceList and skips slices before startAt', async () => {
      const calls = [];
      let listed;
      const got = [];
      await make(calls).run(
        { parameters: {} },
        {
          onSliceList: v => ((listed = v), 2),
          onSlice: async (_r, i) => got.push(i),
        }
      );
      assert.deepStrictEqual(listed, ['A', 'B', 'C']);
      assert.deepStrictEqual(calls, ['C']);
      assert.deepStrictEqual(got, [2]);
    });

    it('stops between slices at maxRows', async () => {
      const calls = [];
      const got = [];
      await make(calls, { maxRows: 3 }).run(
        { parameters: {} },
        { onSlice: async (_r, i) => got.push(i) }
      );
      assert.deepStrictEqual(got, [0, 1]);
    });

    it('stops on an onSlice rejection and rethrows it', async () => {
      const calls = [];
      await assert.rejects(
        make(calls).run(
          { parameters: {} },
          {
            onSlice: async (_r, i) => {
              if (i === 1) throw new Error('boom');
            },
          }
        ),
        /boom/
      );
      assert.deepStrictEqual(calls, ['A', 'B']);
    });

    it('is unchanged without options', async () => {
      const out = await make([]).run({ parameters: {} });
      assert.strictEqual(out.length, 6);
    });
  });
});
