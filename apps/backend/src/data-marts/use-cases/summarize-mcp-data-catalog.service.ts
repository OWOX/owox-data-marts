import { setImmediate } from 'node:timers/promises';
import { Injectable } from '@nestjs/common';
import { DataMartRelationshipGraphEdgeDto } from '../dto/domain/data-mart-relationship-graph-edge.dto';
import { McpDataCatalogSummaryCandidateDto } from '../dto/domain/mcp-data-catalog-summary-candidate.dto';
import {
  McpDataCatalogSummaryDto,
  McpDataCatalogSummaryItemDto,
} from '../dto/domain/mcp-data-catalog-summary.dto';
import { SummarizeMcpDataCatalogCommand } from '../dto/domain/summarize-mcp-data-catalog.command';
import { RoleScope } from '../enums/role-scope.enum';
import { ContextAccessService } from '../services/context/context-access.service';
import { DataMartRelationshipService } from '../services/data-mart-relationship.service';
import { McpDataCatalogSummaryService } from '../services/mcp-data-catalog-summary.service';

const MAX_SUMMARY_DESCRIPTION_LENGTH = 300;
const MAX_SUMMARY_DATA_MARTS = 10;
const MAX_TURN_MS = 10;

/** Relationships between the published Data Marts, as positions in the list of those Data Marts. */
interface RelationshipGraph {
  targetsBySource: number[][];
  sourcesByTarget: number[][];
}

@Injectable()
export class SummarizeMcpDataCatalogService {
  constructor(
    private readonly catalogSummaryService: McpDataCatalogSummaryService,
    private readonly relationshipService: DataMartRelationshipService,
    private readonly contextAccessService: ContextAccessService
  ) {}

  async run(command: SummarizeMcpDataCatalogCommand): Promise<McpDataCatalogSummaryDto> {
    const roleScope = await this.getRoleScope(command);
    const publishedDataMarts = await this.catalogSummaryService.findPublishedVisibleDataMarts({
      projectId: command.projectId,
      userId: command.userId,
      roles: command.roles,
      roleScope,
    });
    const publishedIds = publishedDataMarts.map(item => item.id);
    const relationships =
      publishedIds.length === 0
        ? []
        : await this.relationshipService.findGraphEdgesByProjectIdAndSourceDataMartIds(
            command.projectId,
            publishedIds
          );

    const graph = this.toRelationshipGraph(relationships, publishedIds);
    const summaries: McpDataCatalogSummaryItemDto[] = [];
    let turnStarted = Date.now();
    for (const [index, item] of publishedDataMarts.entries()) {
      summaries.push(this.toSummaryItem(item, this.countReachableRelationships(index, graph)));
      // Each count reads the relationships again, so let other requests run in between.
      if (Date.now() - turnStarted > MAX_TURN_MS) {
        await setImmediate();
        turnStarted = Date.now();
      }
    }

    return {
      projectId: command.projectId,
      dataMartCount: publishedDataMarts.length,
      topDataMartsByConnectivity: summaries
        .sort((a, b) => this.compareSummaryItems(a, b))
        .slice(0, MAX_SUMMARY_DATA_MARTS),
    };
  }

  private async getRoleScope(command: SummarizeMcpDataCatalogCommand): Promise<RoleScope> {
    if (command.roles.includes('admin')) return RoleScope.ENTIRE_PROJECT;
    return this.contextAccessService.getRoleScope(command.userId, command.projectId);
  }

  private toRelationshipGraph(
    relationships: DataMartRelationshipGraphEdgeDto[],
    publishedIds: string[]
  ): RelationshipGraph {
    const indexById = new Map(publishedIds.map((id, index) => [id, index]));
    const targetsBySource: number[][] = publishedIds.map(() => []);
    const sourcesByTarget: number[][] = publishedIds.map(() => []);
    for (const relationship of relationships) {
      const source = indexById.get(relationship.sourceDataMartId);
      const target = indexById.get(relationship.targetDataMartId);
      if (source === undefined || target === undefined) continue;
      if (!relationship.joinConditions || relationship.joinConditions.length === 0) continue;
      targetsBySource[source].push(target);
      sourcesByTarget[target].push(source);
    }
    return { targetsBySource, sourcesByTarget };
  }

  /**
   * Counts the relationships that a path from the root can use without a second visit to a Data
   * Mart: the root must reach the source of the relationship on a path that avoids its target.
   *
   * There can be far more paths than relationships, so this does not walk the paths. It uses the
   * semidominators of Lengauer and Tarjan: `lowest(source)` is the first Data Mart in depth-first
   * order that has a way to the source around the target.
   */
  private countReachableRelationships(root: number, graph: RelationshipGraph): number {
    const orderOf: number[] = new Array(graph.targetsBySource.length).fill(-1);
    const visited: number[] = [];
    const parents: number[] = [];
    const pending: Array<[index: number, parent: number]> = [[root, -1]];
    while (pending.length > 0) {
      const [index, parent] = pending.pop()!;
      if (orderOf[index] !== -1) continue;
      const order = visited.push(index) - 1;
      orderOf[index] = order;
      parents.push(parent);
      for (const target of graph.targetsBySource[index]) {
        if (orderOf[target] === -1) pending.push([target, order]);
      }
    }

    const lowestOrder = visited.map((_, order) => order);
    const linkedTo: number[] = new Array(visited.length).fill(-1);
    const compressed: number[] = [];
    const lowest = (order: number): number => {
      let current = order;
      while (linkedTo[current] !== -1 && linkedTo[linkedTo[current]] !== -1) {
        compressed.push(current);
        current = linkedTo[current];
      }
      while (compressed.length > 0) {
        const next = compressed.pop()!;
        lowestOrder[next] = Math.min(lowestOrder[next], lowestOrder[linkedTo[next]]);
        linkedTo[next] = linkedTo[current];
      }
      return lowestOrder[order];
    };

    let count = 0;
    for (let target = visited.length - 1; target > 0; target--) {
      let lowestOfTarget = target;
      for (const sourceIndex of graph.sourcesByTarget[visited[target]]) {
        if (orderOf[sourceIndex] === -1) continue;
        const lowestOfSource = lowest(orderOf[sourceIndex]);
        if (lowestOfSource < target) count++;
        lowestOfTarget = Math.min(lowestOfTarget, lowestOfSource);
      }
      lowestOrder[target] = lowestOfTarget;
      linkedTo[target] = parents[target];
    }
    return count;
  }

  private toSummaryItem(
    item: McpDataCatalogSummaryCandidateDto,
    relationshipCount: number
  ): McpDataCatalogSummaryItemDto {
    return {
      id: item.id,
      title: item.title,
      description: this.truncateDescription(item.description ?? ''),
      relationshipCount,
      reportsCount: item.reportsCount,
      triggersCount: item.triggersCount,
      updatedAt: item.modifiedAt.toISOString(),
    };
  }

  private truncateDescription(description: string): string {
    const normalized = description.trim().replace(/\s+/g, ' ');
    if (normalized.length <= MAX_SUMMARY_DESCRIPTION_LENGTH) return normalized;
    return `${normalized.slice(0, MAX_SUMMARY_DESCRIPTION_LENGTH)}...`;
  }

  private compareSummaryItems(
    left: McpDataCatalogSummaryItemDto,
    right: McpDataCatalogSummaryItemDto
  ): number {
    return (
      right.relationshipCount - left.relationshipCount ||
      right.reportsCount + right.triggersCount - (left.reportsCount + left.triggersCount) ||
      Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
    );
  }
}
