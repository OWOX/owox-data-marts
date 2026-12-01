import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { GetRelationshipGraphCommand } from '../dto/domain/get-relationship-graph.command';
import {
  RelationshipGraphDto,
  RelationshipGraphNodeDto,
} from '../dto/domain/relationship-graph.dto';
import { DataMartRelationship } from '../entities/data-mart-relationship.entity';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import {
  JOIN_PATH_LIMIT,
  MAX_JOIN_PATHS,
  throwTooManyJoinPathsError,
} from '../errors/too-many-join-paths.error';
import { RelationshipMapper } from '../mappers/relationship.mapper';
import { AccessDecisionService, Action, EntityType } from '../services/access-decision';
import { DataMartRelationshipService } from '../services/data-mart-relationship.service';
import { DataMartService } from '../services/data-mart.service';
import { UserProjectionsFetcherService } from '../services/user-projections-fetcher.service';

interface CollectedNode {
  relationship: DataMartRelationship;
  aliasPath: string;
  depth: number;
  isCycleStub: boolean;
  isBlocked: boolean;
}

interface WalkContext {
  bySource: ReadonlyMap<string, DataMartRelationship[]>;
  out: CollectedNode[];
}

interface WalkFrame {
  dmId: string;
  aliasPath: string;
  depth: number;
  ancestors: ReadonlySet<string>;
  parentBlocked: boolean;
}

@Injectable()
export class GetDataMartRelationshipGraphService {
  constructor(
    private readonly relationshipService: DataMartRelationshipService,
    private readonly dataMartService: DataMartService,
    private readonly mapper: RelationshipMapper,
    private readonly userProjectionsFetcherService: UserProjectionsFetcherService,
    private readonly accessDecisionService: AccessDecisionService,
    @Optional() @Inject(JOIN_PATH_LIMIT) private readonly joinPathLimit: number = MAX_JOIN_PATHS
  ) {}

  async run(command: GetRelationshipGraphCommand): Promise<RelationshipGraphDto> {
    if (!command.userId) {
      throw new UnauthorizedException('Authenticated user is required');
    }

    const rootDataMart = await this.dataMartService.getByIdAndProjectId(
      command.rootDataMartId,
      command.projectId
    );

    // Before the walk, so that a caller without access gets 403 and not a walk error.
    const canSeeRoot = await this.accessDecisionService.canAccess(
      command.userId,
      command.roles,
      EntityType.DATA_MART,
      rootDataMart.id,
      Action.SEE,
      command.projectId
    );
    if (!canSeeRoot) {
      throw new ForbiddenException('You do not have access to this DataMart');
    }

    const allStorageRelationships = await this.relationshipService.findByStorageId(
      rootDataMart.storage.id,
      command.projectId
    );

    const bySource = new Map<string, DataMartRelationship[]>();
    for (const rel of allStorageRelationships) {
      const list = bySource.get(rel.sourceDataMart.id);
      if (list) list.push(rel);
      else bySource.set(rel.sourceDataMart.id, [rel]);
    }

    const rootFrame: WalkFrame = {
      dmId: rootDataMart.id,
      aliasPath: '',
      depth: 1,
      ancestors: new Set([rootDataMart.id]),
      parentBlocked: rootDataMart.status === DataMartStatus.DRAFT,
    };
    const collected: CollectedNode[] = [];
    const isFull = this.walk({ bySource, out: collected }, rootFrame);
    if (!isFull && !command.lazy) throwTooManyJoinPathsError();

    const graph: RelationshipGraphDto = { rootDataMartId: rootDataMart.id, nodes: [] };
    if (command.lazy) graph.joinPathMode = isFull ? 'full' : 'lazy';
    if (isFull && !command.path) {
      graph.nodes = await this.present(command, rootDataMart.id, [], collected);
      return graph;
    }

    // A path gives one level in both modes, so a wrong path is 404 whatever the graph size.
    const { chain, frame } = this.resolvePath(bySource, rootFrame, command.path);
    const level = (bySource.get(frame.dmId) ?? []).map(rel => this.toNode(frame, rel));
    graph.nodes = await this.present(command, rootDataMart.id, chain, level, bySource);
    return graph;
  }

  /**
   * `chain` holds the nodes above `nodes`, so a hidden chain node makes the path unknown.
   * With `bySource`, `nodes` is one level and each node gets `hasChildren`.
   */
  private async present(
    command: GetRelationshipGraphCommand,
    rootDataMartId: string,
    chain: CollectedNode[],
    nodes: CollectedNode[],
    bySource?: ReadonlyMap<string, DataMartRelationship[]>
  ): Promise<RelationshipGraphNodeDto[]> {
    const all = [...chain, ...nodes];
    const childrenOf = (node: CollectedNode) =>
      node.isCycleStub ? [] : (bySource?.get(node.relationship.targetDataMart.id) ?? []);
    const involvedDataMartIds = new Set<string>([rootDataMartId]);
    for (const node of all) {
      involvedDataMartIds.add(node.relationship.sourceDataMart.id);
      if (!node.isCycleStub) {
        involvedDataMartIds.add(node.relationship.targetDataMart.id);
      }
    }
    // A child is hidden when its target is: its source is the visible node's target.
    if (command.omitInaccessible) {
      for (const child of nodes.flatMap(childrenOf)) {
        involvedDataMartIds.add(child.targetDataMart.id);
      }
    }

    const [accessByDataMartId, userProjectionsList] = await Promise.all([
      this.accessDecisionService.canAccessMany(
        command.userId,
        command.roles,
        EntityType.DATA_MART,
        Array.from(involvedDataMartIds),
        Action.SEE,
        command.projectId
      ),
      this.userProjectionsFetcherService.fetchRelevantUserProjections(
        nodes.map(n => n.relationship)
      ),
    ]);

    const hiddenPaths = command.omitInaccessible
      ? all
          .filter(
            node =>
              !accessByDataMartId.get(node.relationship.sourceDataMart.id) ||
              !accessByDataMartId.get(node.relationship.targetDataMart.id)
          )
          .map(node => node.aliasPath)
      : [];
    // Answers like an unknown path, so a hidden alias is not revealed.
    if (chain.some(node => hiddenPaths.includes(node.aliasPath))) {
      throw new NotFoundException('Join path not found');
    }
    const visible = nodes.filter(
      node =>
        !hiddenPaths.some(path => node.aliasPath === path || node.aliasPath.startsWith(`${path}.`))
    );
    return this.mapper
      .toDomainDtoList(
        visible.map(n => n.relationship),
        userProjectionsList,
        accessByDataMartId
      )
      .map((relationship, i) => {
        const node: RelationshipGraphNodeDto = { ...visible[i], relationship };
        if (bySource) {
          node.hasChildren = childrenOf(visible[i]).some(
            child => !command.omitInaccessible || accessByDataMartId.get(child.targetDataMart.id)
          );
        }
        return node;
      });
  }

  /** Returns false as soon as it has collected more nodes than the join path limit. */
  private walk(ctx: WalkContext, frame: WalkFrame): boolean {
    for (const rel of ctx.bySource.get(frame.dmId) ?? []) {
      const node = this.toNode(frame, rel);
      ctx.out.push(node);
      if (ctx.out.length > this.joinPathLimit) return false;
      if (!node.isCycleStub && !this.walk(ctx, this.childFrame(frame, node))) return false;
    }
    return true;
  }

  private resolvePath(
    bySource: ReadonlyMap<string, DataMartRelationship[]>,
    rootFrame: WalkFrame,
    path: string
  ): { chain: CollectedNode[]; frame: WalkFrame } {
    const chain: CollectedNode[] = [];
    let frame = rootFrame;
    for (const segment of path ? path.split('.') : []) {
      const rel = bySource.get(frame.dmId)?.find(r => r.targetAlias === segment);
      const node = rel && this.toNode(frame, rel);
      if (!node || node.isCycleStub) throw new NotFoundException('Join path not found');
      chain.push(node);
      frame = this.childFrame(frame, node);
    }
    return { chain, frame };
  }

  private toNode(frame: WalkFrame, rel: DataMartRelationship): CollectedNode {
    return {
      relationship: rel,
      aliasPath: frame.aliasPath ? `${frame.aliasPath}.${rel.targetAlias}` : rel.targetAlias,
      depth: frame.depth,
      isCycleStub: frame.ancestors.has(rel.targetDataMart.id),
      isBlocked: frame.parentBlocked,
    };
  }

  private childFrame(frame: WalkFrame, node: CollectedNode): WalkFrame {
    const { joinConditions, targetDataMart } = node.relationship;
    const isJoinNotConfigured = !joinConditions || joinConditions.length === 0;
    return {
      dmId: targetDataMart.id,
      aliasPath: node.aliasPath,
      depth: frame.depth + 1,
      ancestors: new Set([...frame.ancestors, targetDataMart.id]),
      parentBlocked:
        frame.parentBlocked ||
        targetDataMart.status === DataMartStatus.DRAFT ||
        isJoinNotConfigured,
    };
  }
}
