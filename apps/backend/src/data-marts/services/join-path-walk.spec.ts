import {
  countJoinPaths,
  joinPathChildren,
  resolveScope,
  searchJoinPathPage,
} from './join-path-walk';
import type { JoinPathCursor, JoinPathMatch } from './join-path-walk';
import { buildJoinGraph, rootHopState } from './join-path-hop';
import type { BlendableSchemaScope, JoinGraph } from './join-path-hop';
import { makeCompleteGraph } from './__fixtures__/join-graph-fixtures';
import type { DataMart } from '../entities/data-mart.entity';
import type { DataMartRelationship } from '../entities/data-mart-relationship.entity';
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

describe('joinPathChildren', () => {
  const graph = graphOf(makeCompleteGraph(4, 1).relationships);
  const root = rootHopState('dm-0', []);
  const pathsOf = (path: string) => {
    const level = joinPathChildren(graph, root, path);
    return (
      level && {
        chain: level.chain.map(hop => hop.source.aliasPath),
        children: level.children.map(hop => hop.source.aliasPath),
      }
    );
  };

  it('returns the hops along a path and one level below it', () => {
    expect(pathsOf('')).toEqual({ chain: [], children: ['m1', 'm2', 'm3'] });
    expect(pathsOf('m2.m1')).toEqual({ chain: ['m2', 'm2.m1'], children: ['m2.m1.m3'] });
  });

  it('returns nothing for a path that does not resolve', () => {
    for (const path of ['zz', 'm1.m1', 'm1..m2', 'm1.']) {
      expect(joinPathChildren(graph, root, path)).toBeUndefined();
    }
  });
});

describe('searchJoinPathPage', () => {
  const graph = graphOf(makeCompleteGraph(5, 2).relationships);
  const root = rootHopState('dm-0', []);
  const START: JoinPathCursor = { depth: 1, after: [], deeper: false };
  const pathOf = (match: JoinPathMatch) => match.chain[match.chain.length - 1].source.aliasPath;

  it('finds every match in one page, shallow paths first', () => {
    const { matches, next } = searchJoinPathPage(graph, root, 'f1', START, Infinity, Infinity);
    const depths = matches.map(match => match.chain.length);

    expect(matches).toHaveLength(64);
    expect(new Set(matches.map(pathOf)).size).toBe(64);
    expect(depths).toEqual([...depths].sort((a, b) => a - b));
    expect(next).toBeNull();
  });

  it.each([
    [1, Infinity],
    [1000, 5],
    [3, 7],
  ])('pages of limit %s and budget %s give every match once, in order', (limit, budget) => {
    const paths: string[] = [];
    let cursor: JoinPathCursor | null = START;
    while (cursor) {
      const page = searchJoinPathPage(graph, root, 'f1', cursor, limit, budget);
      expect(page.matches.length).toBeLessThanOrEqual(limit);
      paths.push(...page.matches.map(pathOf));
      cursor = page.next;
    }

    expect(paths).toEqual(
      searchJoinPathPage(graph, root, 'f1', START, Infinity, Infinity).matches.map(pathOf)
    );
  });

  it('stops at the budget with a cursor at the last visited path', () => {
    const page = searchJoinPathPage(graph, root, 'zz', START, Infinity, 6);

    expect(page).toEqual({ matches: [], next: { depth: 2, after: [0, 0], deeper: true } });
  });

  it.each([
    ['ORD', [['m1', []]]],
    ['REVEN', [['m2', ['f1']]]],
    [
      'mart 2',
      [
        ['m2', []],
        ['m1.m2', []],
      ],
    ],
    ['m1_m2', [['m1.m2', ['f0', 'f1', 'meta.channel']]]],
    ['.m1', [['m2.m1', []]]],
    [
      'a.ch',
      [
        ['m2', ['meta.channel']],
        ['m1.m2', ['meta.channel']],
      ],
    ],
  ])(
    'matches %s on source title, alias and path, and on field names and alias',
    (query, expected) => {
      const { dataMarts, relationships } = makeCompleteGraph(3, 2);
      (dataMarts[2].schema as { fields: object[] }).fields.push({
        name: 'meta',
        type: 'RECORD',
        fields: [{ name: 'channel', type: 'STRING' }],
      });
      const configured = buildJoinGraph(
        relationships,
        {
          sources: [
            { path: 'm1', alias: 'Orders' },
            { path: 'm2', fields: { f1: { alias: 'Revenue' } } },
          ],
        } as never,
        DataStorageType.GOOGLE_BIGQUERY,
        false
      );

      const { matches } = searchJoinPathPage(configured, root, query, START, Infinity, Infinity);

      expect(
        matches.map(match => [pathOf(match), match.fields.map(field => field.originalFieldName)])
      ).toEqual(expected);
    }
  );
});
