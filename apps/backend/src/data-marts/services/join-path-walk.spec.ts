jest.mock('./blended-field-name', () => {
  const actual = jest.requireActual('./blended-field-name');
  return {
    ...actual,
    buildBlendedFieldUnifiedName: jest.fn(actual.buildBlendedFieldUnifiedName),
  };
});

import { buildBlendedFieldUnifiedName } from './blended-field-name';
import {
  collectWildcardColumns,
  countJoinPaths,
  joinPathChildren,
  resolveScope,
  searchJoinPathPage,
} from './join-path-walk';
import type { JoinPathCursor, JoinPathMatch } from './join-path-walk';
import { buildHop, buildJoinGraph, rootHopState, traversableRelationships } from './join-path-hop';
import type { BlendableSchemaScope, HopState, JoinGraph } from './join-path-hop';
import type { BlendableSchemaDto } from '../dto/domain/blendable-schema.dto';
import { implicitAllBlendedColumnNames } from './http-data/http-data-column-sets.util';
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

  it('throws TOO_MANY_JOIN_PATH_CANDIDATES when one name matches too many paths', () => {
    const aliases = (count: number) => 'a_'.repeat(count).slice(0, -1);
    const { relationships } = makeCompleteGraph(12, 1);
    for (const rel of relationships) {
      Object.assign(rel, { targetAlias: aliases(Number(rel.targetDataMart.id.slice(3))) });
    }
    // 112,639 paths match the prefix of this name.
    const scope = { columnNames: [`${aliases(30)}__f0`], aliasPaths: [] };

    const started = Date.now();
    let error: unknown;
    try {
      resolveScope(graphOf(relationships), root, scope);
    } catch (caught) {
      error = caught;
    }

    expect(Date.now() - started).toBeLessThan(2000);
    expect(error).toBeInstanceOf(BusinessViolationException);
    expect(error).toMatchObject({
      code: 'TOO_MANY_JOIN_PATH_CANDIDATES',
      errorDetails: { maxJoinPathCandidates: 20000 },
    });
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

  it('builds field DTOs only for the fields that match', () => {
    jest.mocked(buildBlendedFieldUnifiedName).mockClear();

    const { matches } = searchJoinPathPage(graph, root, 'zz', START, Infinity, Infinity);
    expect(matches).toEqual([]);
    expect(buildBlendedFieldUnifiedName).not.toHaveBeenCalled();

    const [m1] = searchJoinPathPage(graph, root, 'f1', START, 1, Infinity).matches;
    expect(m1.fields.map(field => field.name)).toEqual(['m1__f1']);
    expect(buildBlendedFieldUnifiedName).toHaveBeenCalledTimes(1);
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
    // A field matches on its own name, not on the joined name that starts with the path.
    [
      'm1',
      [
        ['m1', []],
        ['m1.m2', []],
        ['m2.m1', []],
      ],
    ],
    ['m1_m2', []],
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

describe('collectWildcardColumns', () => {
  const root = rootHopState('dm-0', []);
  const errorOf = (run: () => unknown): BusinessViolationException => {
    try {
      run();
    } catch (error) {
      return error as BusinessViolationException;
    }
    throw new Error('expected an error');
  };

  // m1 excluded, dm-3 inaccessible, and dm-2 with a hidden, a calculated and a nested field.
  const fixture = () => {
    const { dataMarts, relationships } = makeCompleteGraph(4, 2);
    (dataMarts[2].schema as { fields: object[] }).fields.push(
      { name: 'secret', type: 'STRING', isHiddenForReporting: true },
      { name: 'roi', type: 'FLOAT', calculated: { formula: 'SUM({{f1}})', level: 'metric' } },
      { name: 'meta', type: 'RECORD', fields: [{ name: 'channel', type: 'STRING' }] }
    );
    const graph = buildJoinGraph(
      relationships,
      {
        sources: [
          { path: 'm1', isExcluded: true },
          { path: 'm2', fields: { f1: { isHidden: true } } },
        ],
      } as never,
      DataStorageType.GOOGLE_BIGQUERY,
      false
    );
    return { graph, isAccessible: (id: string) => id !== 'dm-3' };
  };

  // The full walk with the reporting access of `applyReportingAccess`.
  const fullSchemaOf = (graph: JoinGraph, isAccessible: (id: string) => boolean) => {
    const schema = { blendedFields: [], availableSources: [] } as unknown as BlendableSchemaDto;
    const visit = (state: HopState, parentAccessible: boolean): void => {
      for (const rel of traversableRelationships(graph, state)) {
        const hop = buildHop(graph, state, rel);
        hop.source.isAccessibleForReporting =
          parentAccessible && isAccessible(rel.targetDataMart.id);
        schema.availableSources.push(hop.source);
        schema.blendedFields.push(...hop.fields);
        visit(hop.next, hop.source.isAccessibleForReporting);
      }
    };
    visit(root, true);
    return schema;
  };

  it("equals today's ** set in order", () => {
    const { graph, isAccessible } = fixture();
    const expected = implicitAllBlendedColumnNames(fullSchemaOf(graph, isAccessible));

    expect(expected.length).toBeGreaterThan(0);
    expect(collectWildcardColumns(graph, root, isAccessible, 10000)).toEqual(expected);
  });

  it('gives an excluded and an inaccessible path nothing, but reads below an excluded one', () => {
    const { graph, isAccessible } = fixture();

    const names = collectWildcardColumns(graph, root, isAccessible, 10000);

    expect(names.filter(name => name.startsWith('m1__'))).toEqual([]);
    expect(names.filter(name => /(^|_)m3_/.test(name))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(['m1_m2__f0', 'm1_m2__f1']));
  });

  // Every field hidden: no path gives a column.
  const hiddenGraph = (n: number) => {
    const { dataMarts, relationships } = makeCompleteGraph(n, 3);
    for (const dataMart of dataMarts) {
      for (const field of (dataMart.schema as { fields: object[] }).fields) {
        Object.assign(field, { isHiddenForReporting: true });
      }
    }
    return graphOf(relationships);
  };

  it.each([
    // 4 paths, 20 columns.
    ['columns', graphOf(makeCompleteGraph(3, 5).relationships), 20],
    // 15 paths, no columns.
    ['visited paths', hiddenGraph(4), 15],
  ])('throws only above the cap on %s', (_, graph, count) => {
    expect(() => collectWildcardColumns(graph, root, () => true, count)).not.toThrow();
    expect(errorOf(() => collectWildcardColumns(graph, root, () => true, count - 1))).toMatchObject(
      {
        code: 'TOO_MANY_WILDCARD_COLUMNS',
        errorDetails: { maxWildcardColumns: count - 1 },
      }
    );
  });

  it('throws TOO_MANY_WILDCARD_COLUMNS early on a huge graph', () => {
    const graph = graphOf(makeCompleteGraph(12, 3).relationships);

    const started = Date.now();
    const error = errorOf(() => collectWildcardColumns(graph, root, () => true, 10000));

    expect(Date.now() - started).toBeLessThan(2000);
    expect(error).toBeInstanceOf(BusinessViolationException);
    expect(error.code).toBe('TOO_MANY_WILDCARD_COLUMNS');
  });

  it('stops on visited paths on a huge graph that gives no column', () => {
    const graph = hiddenGraph(12);

    const started = Date.now();
    const error = errorOf(() => collectWildcardColumns(graph, root, () => true, 10000));

    expect(Date.now() - started).toBeLessThan(2000);
    expect(error.code).toBe('TOO_MANY_WILDCARD_COLUMNS');
  });
});
