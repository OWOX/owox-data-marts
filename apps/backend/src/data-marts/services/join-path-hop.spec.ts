import { buildHop, buildJoinGraph, rootHopState, traversableRelationships } from './join-path-hop';
import { makeCompleteGraph } from './__fixtures__/join-graph-fixtures';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

const mart = (id: string, status = DataMartStatus.PUBLISHED): DataMart =>
  ({
    id,
    title: id,
    status,
    schema: { type: 'bigquery-data-mart-schema', fields: [{ name: 'id', type: 'STRING' }] },
  }) as unknown as DataMart;

const main = mart('dm-main');

const relationship = (
  id: string,
  target: DataMart | undefined,
  overrides: Partial<DataMartRelationship> = {}
): DataMartRelationship =>
  ({
    id,
    targetAlias: id,
    joinConditions: [{ sourceFieldName: 'id', targetFieldName: 'id' }],
    sourceDataMart: main,
    targetDataMart: target,
    ...overrides,
  }) as DataMartRelationship;

const graphOf = (relationships: DataMartRelationship[], includeDraftTargets = false) =>
  buildJoinGraph(
    relationships,
    { sources: [] },
    DataStorageType.GOOGLE_BIGQUERY,
    includeDraftTargets
  );

describe('join-path-hop', () => {
  it('traversableRelationships skips unconfigured, draft and repeated targets in order', () => {
    const unconfigured = relationship('unconfigured', mart('dm-a'), { joinConditions: [] });
    const draft = relationship('draft', mart('dm-b', DataMartStatus.DRAFT));
    const repeated = relationship('repeated', main);
    const normal = relationship('normal', mart('dm-c'));
    const relationships = [unconfigured, draft, repeated, normal];
    const root = rootHopState(main.id, []);

    expect(traversableRelationships(graphOf(relationships), root)).toEqual([normal]);
    expect(traversableRelationships(graphOf(relationships, true), root)).toEqual([draft, normal]);
  });

  it('traversableRelationships throws for a deleted target', () => {
    const graph = graphOf([relationship('deleted', undefined)]);
    const root = rootHopState(main.id, []);

    expect(() => traversableRelationships(graph, root)).toThrow(BusinessViolationException);
    expect(() => traversableRelationships(graph, root)).toThrow(
      'targets a data mart that has been deleted'
    );
  });

  it('buildHop gives the child state', () => {
    const customers = {
      ...mart('dm-customers'),
      schema: {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'id', type: 'STRING' },
          { name: 'secret', type: 'STRING', isHiddenForReporting: true },
        ],
      },
    } as unknown as DataMart;
    const rel = relationship('rel-customers', customers, { targetAlias: 'customers' });
    const graph = buildJoinGraph(
      [rel],
      { sources: [{ path: 'customers', alias: 'Customers', fields: { id: { isHidden: true } } }] },
      DataStorageType.GOOGLE_BIGQUERY,
      false
    );
    const parent = rootHopState(main.id, ['id']);
    const hop = buildHop(graph, parent, rel);

    expect(hop.source.depth).toBe(1);
    expect(hop.next.path).toBe('customers');
    expect(hop.next.depth).toBe(2);
    expect(hop.next.dataMartId).toBe(customers.id);
    expect(hop.next.branchDmIds.has(customers.id)).toBe(true);
    expect([...parent.branchDmIds]).toEqual([main.id]);
    expect(hop.hiddenNames).toEqual(['customers__secret', 'customers__id']);
  });

  it('buildHop builds field DTOs only for the fields keepField keeps', () => {
    const graph = buildJoinGraph(
      makeCompleteGraph(2, 4).relationships,
      { sources: [{ path: 'm1', fields: { f2: { alias: 'Revenue', isHidden: true } } }] },
      DataStorageType.GOOGLE_BIGQUERY,
      false
    );
    const root = rootHopState('dm-0', ['f0']);
    const [rel] = traversableRelationships(graph, root);
    const full = buildHop(graph, root, rel);
    const asked: string[][] = [];

    const kept = buildHop(graph, root, rel, (name, alias) => {
      asked.push([name, alias]);
      return name === 'f1' || alias === 'Revenue';
    });

    expect(asked).toEqual([
      ['f0', ''],
      ['f1', ''],
      ['f2', 'Revenue'],
      ['f3', ''],
    ]);
    expect(kept).toEqual({
      ...full,
      fields: full.fields.filter(f => f.originalFieldName === 'f1' || f.originalFieldName === 'f2'),
    });
    expect(kept.hiddenNames).toEqual(['m1__f2']);
  });

  it('buildHop keeps a BOOL_OR override on a BOOLEAN field and defaults it on any other type', () => {
    const target = {
      ...mart('dm-flags'),
      schema: {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'id', type: 'STRING' },
          { name: 'flag', type: 'BOOLEAN' },
          { name: 'label', type: 'STRING' },
          { name: 'amount', type: 'INTEGER' },
        ],
      },
    } as unknown as DataMart;
    const rel = relationship('rel-flags', target, { targetAlias: 'flags' });
    const graph = buildJoinGraph(
      [rel],
      {
        sources: [
          {
            path: 'flags',
            alias: 'Flags',
            fields: {
              flag: { aggregateFunction: 'BOOL_OR' },
              label: { aggregateFunction: 'BOOL_AND' },
              amount: { aggregateFunction: 'BOOL_OR' },
            },
          },
        ],
      },
      DataStorageType.GOOGLE_BIGQUERY,
      false
    );
    const hop = buildHop(graph, rootHopState(main.id, ['id']), rel);
    const dedup = Object.fromEntries(
      hop.fields.map(f => [f.originalFieldName, f.aggregateFunction])
    );

    expect(dedup).toMatchObject({ flag: 'BOOL_OR', label: 'STRING_AGG', amount: 'SUM' });
  });

  it('buildHop gives a joined calculated field its level, and a metric its declared type and no aggregation', () => {
    const target = {
      ...mart('dm-stats'),
      schema: {
        type: 'bigquery-data-mart-schema',
        fields: [
          { name: 'id', type: 'STRING' },
          { name: 'amount', type: 'FLOAT' },
          {
            name: 'label',
            type: 'STRING',
            calculated: { formula: 'UPPER({{ref field="id"}})', level: 'column' },
          },
          // The stored level is a cache: the formula aggregates, so the field is a metric.
          {
            name: 'total',
            type: 'FLOAT',
            calculated: { formula: 'SUM({{ref field="amount"}})', level: 'column' },
          },
        ],
      },
    } as unknown as DataMart;
    const rel = relationship('rel-stats', target, { targetAlias: 'stats' });
    const override = { aggregateFunction: 'COUNT_DISTINCT', postJoinAggregations: ['SUM'] };
    const graph = buildJoinGraph(
      [rel],
      { sources: [{ path: 'stats', fields: { label: override, total: override } }] } as never,
      DataStorageType.GOOGLE_BIGQUERY,
      false
    );
    const fields = Object.fromEntries(
      buildHop(graph, rootHopState(main.id, ['id']), rel).fields.map(f => [f.originalFieldName, f])
    );

    expect(fields.amount.calculated).toBeUndefined();
    expect(fields.label).toMatchObject({
      isCalculated: true,
      calculated: { level: 'column' },
      aggregateFunction: 'COUNT_DISTINCT',
      type: 'INTEGER',
      postJoinAggregations: ['SUM'],
    });
    expect(fields.label.calculated).toEqual({ level: 'column' });
    expect(fields.total).toMatchObject({
      isCalculated: true,
      calculated: { level: 'metric', rollupAggregations: [] },
      sourceFieldType: 'FLOAT',
      type: 'FLOAT',
      aggregateFunction: 'SUM',
      postJoinAggregations: [],
    });
  });

  it('makeCompleteGraph(4, 2) gives 12 relationships', () => {
    expect(makeCompleteGraph(4, 2).relationships).toHaveLength(12);
  });
});
