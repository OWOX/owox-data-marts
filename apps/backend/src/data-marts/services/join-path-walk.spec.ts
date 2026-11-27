import { countJoinPaths } from './join-path-walk';
import { buildJoinGraph, rootHopState } from './join-path-hop';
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
