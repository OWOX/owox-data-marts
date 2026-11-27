import type { BlendableSchemaScope } from './blendable-schema.service';
import { buildJoinedUniqueCountColumnName } from './blended-field-name';
import {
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

// Keeps every candidate, so an ambiguous name gets all its paths and the full walk's error.
export function resolveScope(
  graph: JoinGraph,
  root: HopState,
  scope: BlendableSchemaScope
): ResolvedHop[] {
  const names = new Set(scope.columnNames);
  const aliasPaths = new Set(scope.aliasPaths);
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
