import { countJoinPaths, resolveScope } from './join-path-walk';
import { buildJoinGraph, JoinGraph, rootHopState } from './join-path-hop';
import { BlendableSchemaScope } from './blendable-schema.service';
import { makeCompleteGraph } from './__fixtures__/join-graph-fixtures';
import { DataMart } from '../entities/data-mart.entity';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

const graphOf = (relationships: DataMartRelationship[]) =>
  buildJoinGraph(relationships, { sources: [] }, DataStorageType.GOOGLE_BIGQUERY, false);

describe('countJoinPaths', () => {
  it('countJoinPaths counts every simple path', () => {
    const { relationships } = makeCompleteGraph(7, 1);

    expect(countJoinPaths(graphOf(relationships), rootHopState('dm-0', []), 5000)).toBe(1956);
  });

  it('countJoinPaths stops above the limit', () => {
    const { relationships } = makeCompleteGraph(8, 1);

    expect(countJoinPaths(graphOf(relationships), rootHopState('dm-0', []), 5000)).toBe(5001);
  });

  it('countJoinPaths throws for a deleted target like the full walk', () => {
    const { dataMarts, relationships } = makeCompleteGraph(2, 1);
    const broken = {
      id: 'rel-broken',
      targetAlias: 'gone',
      joinConditions: [{ sourceFieldName: 'f0', targetFieldName: 'f0' }],
      sourceDataMart: dataMarts[1] as DataMart,
      targetDataMart: undefined,
    } as unknown as DataMartRelationship;
    const graph = graphOf([...relationships, broken]);
    const root = rootHopState('dm-0', []);

    expect(() => countJoinPaths(graph, root, 5000)).toThrow(BusinessViolationException);
    expect(() => countJoinPaths(graph, root, 5000)).toThrow(/relationship.+rel-broken.+deleted/i);
  });
});

describe('resolveScope', () => {
  const graph = graphOf(makeCompleteGraph(12, 3).relationships);
  const root = rootHopState('dm-0', []);
  const resolve = (scope: Partial<BlendableSchemaScope>, on: JoinGraph = graph) =>
    resolveScope(on, root, { columnNames: [], aliasPaths: [], ...scope }).map(({ hop, order }) => [
      hop.source.aliasPath,
      order,
    ]);

  it('returns the path of a name and its ancestors with their order', () => {
    expect(resolve({ columnNames: ['m1_m2_m3__f1'] })).toEqual([
      ['m1', [0]],
      ['m1.m2', [0, 0]],
      ['m1.m2.m3', [0, 0, 0]],
    ]);
  });

  it('keeps the depth-first order of the full walk', () => {
    expect(resolve({ columnNames: ['m2__f0', 'm1_m3__f0'] })).toEqual([
      ['m1', [0]],
      ['m1.m3', [0, 1]],
      ['m2', [1]],
    ]);
  });

  it('resolves an alias path segment by segment', () => {
    expect(resolve({ aliasPaths: ['m3.m1'] })).toEqual([
      ['m3', [2]],
      ['m3.m1', [2, 0]],
    ]);
  });

  it('resolves a joined Unique Count name to its source', () => {
    expect(resolve({ columnNames: ['m1_m2__unique_count'] })).toEqual([
      ['m1', [0]],
      ['m1.m2', [0, 0]],
    ]);
  });

  it('resolves an unknown segment to nothing', () => {
    expect(resolve({ columnNames: ['zz__f0', 'm1_m1__f0'], aliasPaths: ['m1.zz'] })).toEqual([]);
  });

  it('expands only the paths that a scoped name can reach', () => {
    const expanded: string[] = [];
    const counting: JoinGraph = {
      ...graph,
      relationshipsBySource: {
        get: (id: string) => {
          expanded.push(id);
          return graph.relationshipsBySource.get(id);
        },
      } as JoinGraph['relationshipsBySource'],
    };

    resolve({ columnNames: ['m1_m2_m3__f1'] }, counting);

    expect(expanded).toEqual(['dm-0', 'dm-1', 'dm-2', 'dm-3']);
  });
});
