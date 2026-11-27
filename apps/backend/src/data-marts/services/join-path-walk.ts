import { HopState, JoinGraph, traversableRelationships } from './join-path-hop';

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
