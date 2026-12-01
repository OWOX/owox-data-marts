jest.mock('../services/user-projections-fetcher.service', () => ({
  UserProjectionsFetcherService: jest.fn(),
}));
jest.mock('../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { GetDataMartRelationshipGraphService } from './get-data-mart-relationship-graph.service';
import { GetRelationshipGraphCommand } from '../dto/domain/get-relationship-graph.command';
import { DataMartStatus } from '../enums/data-mart-status.enum';
import { Action, EntityType } from '../services/access-decision';
import { makeCompleteGraph } from '../services/__fixtures__/join-graph-fixtures';

interface RelFixture {
  id: string;
  sourceId: string;
  targetId: string;
  targetAlias: string;
  joinConditions?: Array<{ sourceFieldName: string; targetFieldName: string }>;
  targetStatus?: DataMartStatus;
}

function makeRelEntity(f: RelFixture) {
  return {
    id: f.id,
    sourceDataMart: { id: f.sourceId, title: `DM ${f.sourceId}`, status: DataMartStatus.PUBLISHED },
    targetDataMart: {
      id: f.targetId,
      title: `DM ${f.targetId}`,
      status: f.targetStatus ?? DataMartStatus.PUBLISHED,
    },
    targetAlias: f.targetAlias,
    joinConditions: f.joinConditions ?? [{ sourceFieldName: 'id', targetFieldName: 'id' }],
    createdById: 'user-creator',
  };
}

function build(opts: {
  relationships: RelFixture[];
  rootId?: string;
  rootStatus?: DataMartStatus;
  accessMap?: Map<string, boolean>;
  joinPathLimit?: number;
}) {
  const rootId = opts.rootId ?? 'dm-root';
  const entities = opts.relationships.map(makeRelEntity);
  const involvedIds = new Set<string>([rootId]);
  for (const e of entities) {
    involvedIds.add(e.sourceDataMart.id);
    involvedIds.add(e.targetDataMart.id);
  }
  const accessMap =
    opts.accessMap ?? new Map<string, boolean>([...involvedIds].map(id => [id, true]));

  const relationshipService = {
    findByStorageId: jest.fn().mockResolvedValue(entities),
  };
  const dataMartService = {
    getByIdAndProjectId: jest.fn().mockResolvedValue({
      id: rootId,
      status: opts.rootStatus ?? DataMartStatus.PUBLISHED,
      storage: { id: 'storage-1' },
    }),
  };
  const toDomainDto = (entity: ReturnType<typeof makeRelEntity>) => ({
    id: entity.id,
    sourceDataMart: {
      id: entity.sourceDataMart.id,
      userHasAccess: accessMap.get(entity.sourceDataMart.id) ?? false,
    },
    targetDataMart: {
      id: entity.targetDataMart.id,
      userHasAccess: accessMap.get(entity.targetDataMart.id) ?? false,
    },
    targetAlias: entity.targetAlias,
  });
  const mapper = {
    toDomainDtoList: jest
      .fn()
      .mockImplementation((entities: ReturnType<typeof makeRelEntity>[]) =>
        entities.map(toDomainDto)
      ),
  };
  const userProjectionsFetcherService = {
    fetchRelevantUserProjections: jest.fn().mockResolvedValue({ getByUserId: () => null }),
  };
  const accessDecisionService = {
    canAccess: jest
      .fn()
      .mockImplementation((_u, _r, _t, id: string) => Promise.resolve(accessMap.get(id) ?? false)),
    canAccessMany: jest.fn().mockResolvedValue(accessMap),
  };

  const service = new GetDataMartRelationshipGraphService(
    relationshipService as never,
    dataMartService as never,
    mapper as never,
    userProjectionsFetcherService as never,
    accessDecisionService as never,
    opts.joinPathLimit
  );

  return {
    service,
    dataMartService,
    relationshipService,
    accessDecisionService,
    userProjectionsFetcherService,
    mapper,
    rootId,
  };
}

const command = (rootId = 'dm-root') =>
  new GetRelationshipGraphCommand(rootId, 'proj-1', 'user-1', ['viewer']);

const lazyCommand = (path = '', rootId = 'dm-root', omitInaccessible = false) =>
  new GetRelationshipGraphCommand(
    rootId,
    'proj-1',
    'user-1',
    ['viewer'],
    omitInaccessible,
    true,
    path
  );

// Every Data Mart joins every other one: 8 Data Marts give far more than 5000 graph nodes.
const completeGraph = (): RelFixture[] =>
  makeCompleteGraph(8, 1).relationships.map(r => ({
    id: r.id,
    sourceId: r.sourceDataMart.id,
    targetId: r.targetDataMart.id,
    targetAlias: r.targetAlias,
  }));

// One branch of each kind: a draft target, an unconfigured join with a cycle back to the root.
const mixedGraph = (): RelFixture[] => [
  {
    id: 'rel-draft',
    sourceId: 'dm-root',
    targetId: 'dm-draft',
    targetAlias: 'draft',
    targetStatus: DataMartStatus.DRAFT,
  },
  { id: 'rel-draft-leaf', sourceId: 'dm-draft', targetId: 'dm-leaf', targetAlias: 'leaf' },
  { id: 'rel-a', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a', joinConditions: [] },
  { id: 'rel-a-back', sourceId: 'dm-a', targetId: 'dm-root', targetAlias: 'back' },
  { id: 'rel-a-leaf', sourceId: 'dm-a', targetId: 'dm-leaf', targetAlias: 'leaf' },
];

const chain = (): RelFixture[] => [
  { id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a' },
  { id: 'rel-2', sourceId: 'dm-a', targetId: 'dm-b', targetAlias: 'b' },
  { id: 'rel-3', sourceId: 'dm-b', targetId: 'dm-c', targetAlias: 'c' },
];

describe('GetDataMartRelationshipGraphService', () => {
  beforeEach(() => jest.clearAllMocks());

  it('can omit inaccessible nodes and every descendant while preserving the HTTP default graph', async () => {
    const { service } = build({
      relationships: [
        { id: 'hidden-edge', sourceId: 'dm-root', targetId: 'hidden', targetAlias: 'private' },
        { id: 'child-edge', sourceId: 'hidden', targetId: 'visible-child', targetAlias: 'child' },
        {
          id: 'descendant-edge',
          sourceId: 'visible-child',
          targetId: 'visible-grandchild',
          targetAlias: 'grandchild',
        },
        {
          id: 'public-edge',
          sourceId: 'dm-root',
          targetId: 'visible-child',
          targetAlias: 'public',
        },
      ],
      accessMap: new Map([
        ['dm-root', true],
        ['hidden', false],
        ['visible-child', true],
        ['visible-grandchild', true],
      ]),
    });
    const publicGraph = await service.run(
      new GetRelationshipGraphCommand('dm-root', 'proj-1', 'user-1', ['viewer'], true)
    );
    expect(publicGraph.nodes.map(node => node.aliasPath)).toEqual(['public', 'public.grandchild']);
    const httpGraph = await service.run(command());
    expect(httpGraph.nodes.map(node => node.aliasPath)).toContain('private.child.grandchild');
  });

  it('throws UnauthorizedException when userId is empty', async () => {
    const { service } = build({ relationships: [] });

    await expect(
      service.run(new GetRelationshipGraphCommand('dm-root', 'proj-1', '', []))
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws ForbiddenException when user lacks SEE on the root data mart', async () => {
    const accessMap = new Map<string, boolean>([['dm-root', false]]);
    const { service, accessDecisionService } = build({
      relationships: [],
      accessMap,
    });

    await expect(service.run(command())).rejects.toThrow(ForbiddenException);
    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      EntityType.DATA_MART,
      'dm-root',
      Action.SEE,
      'proj-1'
    );
    expect(accessDecisionService.canAccessMany).not.toHaveBeenCalled();
  });

  it('throws ForbiddenException, not the join path limit, for an inaccessible root above the limit', async () => {
    const { service, relationshipService } = build({
      relationships: completeGraph(),
      rootId: 'dm-0',
      accessMap: new Map([['dm-0', false]]),
    });

    await expect(service.run(command('dm-0'))).rejects.toThrow(ForbiddenException);
    expect(relationshipService.findByStorageId).not.toHaveBeenCalled();
  });

  it('returns an empty node list when the root has no relationships', async () => {
    const { service } = build({ relationships: [] });

    const result = await service.run(command());

    expect(result.rootDataMartId).toBe('dm-root');
    expect(result.nodes).toEqual([]);
  });

  it('returns direct (depth=1) children with aliasPath set to the relationship alias', async () => {
    const { service } = build({
      relationships: [
        { id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'orders' },
        { id: 'rel-2', sourceId: 'dm-root', targetId: 'dm-b', targetAlias: 'products' },
      ],
    });

    const result = await service.run(command());

    expect(result.nodes).toHaveLength(2);
    expect(result.nodes[0]).toMatchObject({
      aliasPath: 'orders',
      depth: 1,
      isCycleStub: false,
      isBlocked: false,
    });
    expect(result.nodes[1]).toMatchObject({ aliasPath: 'products', depth: 1 });
  });

  it('expands transitive children with dot-joined aliasPath and incremented depth', async () => {
    const { service } = build({
      relationships: [
        { id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'orders' },
        { id: 'rel-2', sourceId: 'dm-a', targetId: 'dm-b', targetAlias: 'line_items' },
        { id: 'rel-3', sourceId: 'dm-b', targetId: 'dm-c', targetAlias: 'product' },
      ],
    });

    const result = await service.run(command());

    expect(result.nodes.map(n => `${n.aliasPath}@${n.depth}`)).toEqual([
      'orders@1',
      'orders.line_items@2',
      'orders.line_items.product@3',
    ]);
  });

  it('emits a cycle stub when traversal returns to an ancestor and does not recurse below', async () => {
    const { service } = build({
      relationships: [
        { id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a' },
        { id: 'rel-2', sourceId: 'dm-a', targetId: 'dm-root', targetAlias: 'back' },
        { id: 'rel-3', sourceId: 'dm-root', targetId: 'dm-z', targetAlias: 'z' },
      ],
    });

    const result = await service.run(command());

    const stub = result.nodes.find(n => n.aliasPath === 'a.back');
    expect(stub?.isCycleStub).toBe(true);
    expect(result.nodes.some(n => n.aliasPath.startsWith('a.back.'))).toBe(false);
  });

  it('cascades isBlocked from a DRAFT ancestor down the subtree', async () => {
    const { service } = build({
      relationships: [
        {
          id: 'rel-1',
          sourceId: 'dm-root',
          targetId: 'dm-draft',
          targetAlias: 'draft',
          targetStatus: DataMartStatus.DRAFT,
        },
        { id: 'rel-2', sourceId: 'dm-draft', targetId: 'dm-leaf', targetAlias: 'leaf' },
      ],
    });

    const result = await service.run(command());

    const draftNode = result.nodes.find(n => n.aliasPath === 'draft');
    const leafNode = result.nodes.find(n => n.aliasPath === 'draft.leaf');
    expect(draftNode?.isBlocked).toBe(false);
    expect(leafNode?.isBlocked).toBe(true);
  });

  it('cascades isBlocked from an unconfigured join (empty joinConditions)', async () => {
    const { service } = build({
      relationships: [
        {
          id: 'rel-1',
          sourceId: 'dm-root',
          targetId: 'dm-a',
          targetAlias: 'a',
          joinConditions: [],
        },
        { id: 'rel-2', sourceId: 'dm-a', targetId: 'dm-leaf', targetAlias: 'leaf' },
      ],
    });

    const result = await service.run(command());

    expect(result.nodes.find(n => n.aliasPath === 'a')?.isBlocked).toBe(false);
    expect(result.nodes.find(n => n.aliasPath === 'a.leaf')?.isBlocked).toBe(true);
  });

  it('still returns nodes when the user lacks SEE on a target — userHasAccess is reflected per node', async () => {
    const accessMap = new Map<string, boolean>([
      ['dm-root', true],
      ['dm-a', false],
    ]);
    const { service } = build({
      relationships: [{ id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a' }],
      accessMap,
    });

    const result = await service.run(command());

    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].relationship.targetDataMart.userHasAccess).toBe(false);
  });

  it('cascades isBlocked from a DRAFT root onto its direct children', async () => {
    const { service } = build({
      relationships: [{ id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a' }],
      rootStatus: DataMartStatus.DRAFT,
    });

    const result = await service.run(command());

    expect(result.nodes[0].isBlocked).toBe(true);
  });

  it('queries access for the union of root, all sources and all targets in the graph', async () => {
    const { service, accessDecisionService } = build({
      relationships: [
        { id: 'rel-1', sourceId: 'dm-root', targetId: 'dm-a', targetAlias: 'a' },
        { id: 'rel-2', sourceId: 'dm-a', targetId: 'dm-b', targetAlias: 'b' },
      ],
    });

    await service.run(command());

    const idsArg = accessDecisionService.canAccessMany.mock.calls[0][3] as string[];
    expect(new Set(idsArg)).toEqual(new Set(['dm-root', 'dm-a', 'dm-b']));
  });

  it('rejects a graph above the join path limit instead of walking every path', async () => {
    const { service, accessDecisionService } = build({
      relationships: completeGraph(),
      rootId: 'dm-0',
    });

    await expect(service.run(command('dm-0'))).rejects.toMatchObject({
      code: 'TOO_MANY_JOIN_PATHS',
    });
    expect(accessDecisionService.canAccessMany).not.toHaveBeenCalled();
  });

  it('applies an injected join path limit', async () => {
    const { service } = build({ relationships: chain(), joinPathLimit: 2 });

    await expect(service.run(command())).rejects.toMatchObject({ code: 'TOO_MANY_JOIN_PATHS' });
  });

  describe('lazy', () => {
    it('returns the root level of a graph above the limit', async () => {
      const { service } = build({ relationships: completeGraph(), rootId: 'dm-0' });

      const result = await service.run(lazyCommand('', 'dm-0'));

      expect(result.joinPathMode).toBe('lazy');
      expect(result.nodes).toHaveLength(7);
      for (const node of result.nodes) {
        expect(node).toMatchObject({ depth: 1, isCycleStub: false, hasChildren: true });
      }
    });

    it('returns the level below a path, with a cycle stub back to the root', async () => {
      const { service } = build({ relationships: completeGraph(), rootId: 'dm-0' });

      const result = await service.run(lazyCommand('m1', 'dm-0'));

      expect(result.nodes).toHaveLength(7);
      expect(result.nodes.every(node => node.depth === 2)).toBe(true);
      expect(
        result.nodes.find(node => node.relationship.targetDataMart.id === 'dm-0')
      ).toMatchObject({ aliasPath: 'm1.m0', isCycleStub: true, hasChildren: false });
    });

    it('returns the full graph plus joinPathMode full at or below the limit', async () => {
      for (const relationships of [mixedGraph(), chain()]) {
        const { service } = build({ relationships });

        const full = await service.run(command());
        const lazy = await service.run(lazyCommand());

        expect(lazy).toEqual({ ...full, joinPathMode: 'full' });
      }
    });

    it('returns the level below a path at or below the limit like in lazy mode', async () => {
      const full = build({ relationships: mixedGraph() }).service;
      const lazy = build({ relationships: mixedGraph(), joinPathLimit: 1 }).service;

      for (const path of ['draft', 'a']) {
        const level = await lazy.run(lazyCommand(path));
        const { joinPathMode, ...fullLevel } = await full.run(lazyCommand(path));

        expect(joinPathMode).toBe('full');
        expect(fullLevel.nodes.length).toBeGreaterThan(0);
        expect({ ...fullLevel, joinPathMode: 'lazy' }).toEqual(level);
        expect(
          await full.run(
            new GetRelationshipGraphCommand('dm-root', 'proj-1', 'user-1', [], false, false, path)
          )
        ).toEqual(fullLevel);
      }
    });

    it('rejects an unknown path at or below the limit', async () => {
      const { service } = build({ relationships: chain() });

      await expect(service.run(lazyCommand('zz'))).rejects.toThrow(
        new NotFoundException('Join path not found')
      );
      await expect(service.run(lazyCommand('a.zz'))).rejects.toThrow(NotFoundException);
    });

    it('gives each level the same flags as the full walk', async () => {
      const full = await build({ relationships: mixedGraph() }).service.run(command());
      const { service } = build({ relationships: mixedGraph(), joinPathLimit: 1 });

      for (const path of ['', 'draft', 'a']) {
        const level = await service.run(lazyCommand(path));
        const depth = path ? path.split('.').length + 1 : 1;
        const expected = full.nodes.filter(
          node => node.depth === depth && node.aliasPath.startsWith(path ? `${path}.` : '')
        );
        expect(level.joinPathMode).toBe('lazy');
        expect(level.nodes.map(({ hasChildren: _, ...node }) => node)).toEqual(expected);
      }
    });

    it('sets hasChildren only when the target has relationships', async () => {
      const { service } = build({ relationships: chain(), joinPathLimit: 2 });

      const level = await service.run(lazyCommand('a.b'));

      expect(level.nodes).toEqual([
        expect.objectContaining({ aliasPath: 'a.b.c', depth: 3, hasChildren: false }),
      ]);
    });

    it('sets hasChildren false when every child is hidden from the caller', async () => {
      const accessMap = new Map([
        ['dm-root', true],
        ['dm-a', true],
        ['dm-b', false],
        ['dm-c', true],
        ['dm-x', true],
      ]);
      const { service, accessDecisionService } = build({
        relationships: [
          ...chain(),
          { id: 'rel-x', sourceId: 'dm-root', targetId: 'dm-x', targetAlias: 'x' },
          { id: 'rel-x-a', sourceId: 'dm-x', targetId: 'dm-a', targetAlias: 'a' },
        ],
        joinPathLimit: 2,
        accessMap,
      });
      accessDecisionService.canAccessMany.mockImplementation(
        async (_u: string, _r: string[], _t: string, ids: string[]) =>
          new Map(ids.map(id => [id, accessMap.get(id) ?? false]))
      );
      const flags = async (omitInaccessible: boolean) =>
        (await service.run(lazyCommand('', 'dm-root', omitInaccessible))).nodes.map(node => [
          node.aliasPath,
          node.hasChildren,
        ]);

      expect(await flags(true)).toEqual([
        ['a', false],
        ['x', true],
      ]);
      expect(await flags(false)).toEqual([
        ['a', true],
        ['x', true],
      ]);
    });

    it('reads access and user projections only for the requested level', async () => {
      const { service, accessDecisionService, userProjectionsFetcherService } = build({
        relationships: chain(),
        joinPathLimit: 2,
      });

      await service.run(lazyCommand('a'));

      const ids = accessDecisionService.canAccessMany.mock.calls[0][3] as string[];
      expect(new Set(ids)).toEqual(new Set(['dm-root', 'dm-a', 'dm-b']));
      const fetched = userProjectionsFetcherService.fetchRelevantUserProjections.mock
        .calls[0][0] as Array<{ id: string }>;
      expect(fetched.map(rel => rel.id)).toEqual(['rel-2']);
    });

    // A path through a hidden node answers like an unknown one, so it does not reveal the alias.
    it('hides an inaccessible node and treats a path through it as unknown when asked to omit it', async () => {
      const { service } = build({
        relationships: [
          ...chain(),
          { id: 'rel-x', sourceId: 'dm-root', targetId: 'dm-x', targetAlias: 'x' },
        ],
        joinPathLimit: 2,
        accessMap: new Map([
          ['dm-root', true],
          ['dm-a', false],
          ['dm-b', true],
          ['dm-c', true],
          ['dm-x', true],
        ]),
      });

      const root = await service.run(lazyCommand('', 'dm-root', true));
      expect(root.nodes.map(node => node.aliasPath)).toEqual(['x']);
      await expect(service.run(lazyCommand('a', 'dm-root', true))).rejects.toThrow(
        new NotFoundException('Join path not found')
      );
      await expect(service.run(lazyCommand('a.b', 'dm-root', true))).rejects.toThrow(
        new NotFoundException('Join path not found')
      );
      expect((await service.run(lazyCommand('a'))).nodes.map(node => node.aliasPath)).toEqual([
        'a.b',
      ]);
    });

    it('rejects an unknown path or a path through a cycle stub', async () => {
      const { service } = build({ relationships: completeGraph(), rootId: 'dm-0' });

      await expect(service.run(lazyCommand('m9', 'dm-0'))).rejects.toThrow(NotFoundException);
      await expect(service.run(lazyCommand('m1.m0', 'dm-0'))).rejects.toThrow(NotFoundException);
    });
  });
});
