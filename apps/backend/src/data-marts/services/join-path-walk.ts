import type { AvailableSourceDto, BlendedFieldDto } from '../dto/domain/blendable-schema.dto';
import { buildJoinedUniqueCountColumnName } from './blended-field-name';
import { throwTooManyWildcardColumnsError } from '../errors/too-many-wildcard-columns.error';
import {
  MAX_JOIN_PATH_CANDIDATES,
  throwTooManyJoinPathCandidatesError,
} from '../errors/too-many-join-paths.error';
import {
  BlendableSchemaScope,
  buildHop,
  childPath,
  Hop,
  HopState,
  JoinGraph,
  traversableRelationships,
} from './join-path-hop';

export interface ResolvedHop {
  readonly hop: Hop;
  readonly order: readonly number[];
}

export function countJoinPaths(graph: JoinGraph, root: HopState, limit: number): number {
  let count = 0;
  const visit = (state: Pick<HopState, 'dataMartId' | 'branchDmIds'>): void => {
    for (const rel of traversableRelationships(graph, state)) {
      if (++count > limit) return;
      const dataMartId = rel.targetDataMart.id;
      visit({ dataMartId, branchDmIds: new Set([...state.branchDmIds, dataMartId]) });
      if (count > limit) return;
    }
  };
  visit(root);
  return count;
}

/** The joined names `columns=**` reads: visible, not calculated, of included and accessible paths. */
export function collectWildcardColumns(
  graph: JoinGraph,
  root: HopState,
  isAccessible: (dataMartId: string) => boolean,
  cap: number
): string[] {
  const names: string[] = [];
  let visited = 0;
  const visit = (state: HopState): void => {
    for (const rel of traversableRelationships(graph, state)) {
      // Excluded paths give no names, so only the path count bounds a walk through them.
      if (++visited > cap) throwTooManyWildcardColumnsError(cap);
      // Access is inherited: nothing below an inaccessible Data Mart is readable.
      if (!isAccessible(rel.targetDataMart.id)) continue;
      const hop = buildHop(graph, state, rel);
      if (hop.source.isIncluded) {
        for (const field of hop.fields) {
          // A wildcard skips calculated fields; an explicit name still works.
          if (!field.isHidden && !field.isCalculated) names.push(field.name);
        }
        if (names.length > cap) throwTooManyWildcardColumnsError(cap);
      }
      visit(hop.next);
    }
  };
  visit(root);
  return names;
}

// Keeps every candidate, so an ambiguous name gets all its paths and the full walk's error.
export function resolveScope(
  graph: JoinGraph,
  root: HopState,
  scope: BlendableSchemaScope
): ResolvedHop[] {
  const names = new Set(scope.columnNames);
  const aliasPaths = new Set(scope.aliasPaths);
  let built = 0;
  const visit = (
    state: HopState,
    order: readonly number[],
    columnNames: readonly string[],
    paths: readonly string[]
  ): ResolvedHop[] =>
    traversableRelationships(graph, state).flatMap((rel, index) => {
      const path = childPath(state.path, rel.targetAlias);
      // A name of this path or of a path under it starts with `<path dots→_>_`.
      const namePrefix = `${path.replace(/\./g, '_')}_`;
      const childNames = columnNames.filter(name => name.startsWith(namePrefix));
      const childPaths = paths.filter(p => p === path || p.startsWith(`${path}.`));
      if (childNames.length === 0 && childPaths.length === 0) return [];

      // An alias with `_` lets one name match many paths: `a_a__f` is `a_a` and `a.a`.
      if (++built > MAX_JOIN_PATH_CANDIDATES) throwTooManyJoinPathCandidatesError();
      const hop = buildHop(graph, state, rel);
      const resolved: ResolvedHop = { hop, order: [...order, index] };
      const below = visit(hop.next, resolved.order, childNames, childPaths);
      const matches =
        aliasPaths.has(path) ||
        names.has(buildJoinedUniqueCountColumnName(path)) ||
        hop.fields.some(field => names.has(field.name)) ||
        hop.hiddenNames.some(name => names.has(name));
      return matches || below.length > 0 ? [resolved, ...below] : [];
    });
  return visit(root, [], scope.columnNames, scope.aliasPaths);
}

/** The hops along `path` and one level below it; undefined for an unknown segment. */
export function joinPathChildren(
  graph: JoinGraph,
  root: HopState,
  path: string
): { chain: Hop[]; children: Hop[] } | undefined {
  const chain: Hop[] = [];
  let state = root;
  for (const segment of path === '' ? [] : path.split('.')) {
    const rel = traversableRelationships(graph, state).find(r => r.targetAlias === segment);
    if (!rel) return undefined;
    const hop = buildHop(graph, state, rel);
    chain.push(hop);
    state = hop.next;
  }
  return {
    chain,
    children: traversableRelationships(graph, state).map(rel => buildHop(graph, state, rel)),
  };
}

export interface JoinPathCursor {
  readonly depth: number;
  /** The `order` of the last visited path: the page starts right after it. */
  readonly after: readonly number[];
  /** A path at `depth` visited so far has children, so the next depth has paths. */
  readonly deeper: boolean;
}

export interface JoinPathMatch {
  /** The hops from the main Data Mart down to the match, the match last. */
  readonly chain: readonly Hop[];
  readonly fields: BlendedFieldDto[];
}

/** The search rule: a source matches on its title, default alias or path, a field on its own name or alias. */
export function joinPathSearchMatcher(query: string) {
  const needle = query.trim().toLowerCase();
  const contains = (value: string | undefined) => value?.toLowerCase().includes(needle) === true;
  return {
    source: (source: Pick<AvailableSourceDto, 'title' | 'defaultAlias' | 'aliasPath'>) =>
      [source.title, source.defaultAlias, source.aliasPath].some(contains),
    field: (originalFieldName: string, alias: string) =>
      contains(originalFieldName) || contains(alias),
  };
}

const noFields = () => false;

// Iterative deepening: shallow paths first, memory bounded by the depth.
export function searchJoinPathPage(
  graph: JoinGraph,
  root: HopState,
  query: string,
  cursor: JoinPathCursor,
  limit: number,
  budget: number
): { matches: JoinPathMatch[]; next: JoinPathCursor | null } {
  const matcher = joinPathSearchMatcher(query);
  const matches: JoinPathMatch[] = [];
  let visited = 0;
  for (let { depth, after, deeper } = cursor; ; depth++, after = [], deeper = false) {
    let last = after;
    const walk = (
      state: HopState,
      chain: readonly Hop[],
      order: readonly number[],
      onPath: boolean
    ): boolean => {
      const relationships = traversableRelationships(graph, state);
      for (let i = onPath ? after[order.length] : 0; i < relationships.length; i++) {
        // Paging progresses only while the budget exceeds the path depth (at most the Data Mart count of one storage).
        if (matches.length >= limit || visited >= budget) return true;
        visited++;
        const hopOrder = [...order, i];
        // A hop above `depth` only passes through, so it needs no field DTOs.
        const hop = buildHop(
          graph,
          state,
          relationships[i],
          hopOrder.length < depth ? noFields : matcher.field
        );
        const hopChain = [...chain, hop];
        last = hopOrder;
        // `after` and its ancestors were visited on an earlier page.
        const resumed = onPath && i === after[order.length];
        if (hopOrder.length < depth) {
          if (walk(hop.next, hopChain, hopOrder, resumed && hopOrder.length < after.length)) {
            return true;
          }
          continue;
        }
        if (resumed) continue;
        deeper ||= traversableRelationships(graph, hop.next).length > 0;
        if (hop.fields.length > 0 || matcher.source(hop.source)) {
          matches.push({ chain: hopChain, fields: hop.fields });
        }
      }
      return false;
    };
    if (walk(root, [], [], after.length > 0)) {
      return { matches, next: { depth, after: last, deeper } };
    }
    if (!deeper) return { matches, next: null };
  }
}
