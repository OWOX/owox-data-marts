jest.mock('../services/mcp-data-catalog-summary.service', () => ({
  McpDataCatalogSummaryService: jest.fn(),
}));

jest.mock('../services/data-mart-relationship.service', () => ({
  DataMartRelationshipService: jest.fn(),
}));

import { DataMartStatus } from '../enums/data-mart-status.enum';
import { RoleScope } from '../enums/role-scope.enum';
import type { ContextAccessService } from '../services/context/context-access.service';
import type { DataMartRelationshipService } from '../services/data-mart-relationship.service';
import type { McpDataCatalogSummaryService } from '../services/mcp-data-catalog-summary.service';
import { SummarizeMcpDataCatalogCommand } from '../dto/domain/summarize-mcp-data-catalog.command';
import { SummarizeMcpDataCatalogService } from './summarize-mcp-data-catalog.service';

describe('SummarizeMcpDataCatalogService', () => {
  const makeItem = (
    id: string,
    overrides: Partial<{
      title: string;
      status: DataMartStatus;
      description: string | null;
      modifiedAt: Date;
      reportsCount: number;
      triggersCount: number;
    }> = {}
  ) => ({
    id,
    title: overrides.title ?? id,
    status: overrides.status ?? DataMartStatus.PUBLISHED,
    modifiedAt: overrides.modifiedAt ?? new Date('2026-06-01T00:00:00.000Z'),
    description: overrides.description ?? `${id} description`,
    triggersCount: overrides.triggersCount ?? 0,
    reportsCount: overrides.reportsCount ?? 0,
  });

  const makeRelationship = (
    id: string,
    sourceId: string,
    targetId: string,
    joinConditions = [{ sourceFieldName: 'id', targetFieldName: 'id' }]
  ) => ({
    id,
    sourceDataMartId: sourceId,
    targetDataMartId: targetId,
    joinConditions,
  });

  const createService = (
    items: ReturnType<typeof makeItem>[],
    relationships: ReturnType<typeof makeRelationship>[]
  ) => {
    const catalogSummaryService = {
      findPublishedVisibleDataMarts: jest.fn().mockResolvedValue(items),
    } as unknown as jest.Mocked<McpDataCatalogSummaryService>;
    const relationshipService = {
      findGraphEdgesByProjectIdAndSourceDataMartIds: jest.fn().mockResolvedValue(relationships),
    } as unknown as jest.Mocked<DataMartRelationshipService>;
    const contextAccessService = {
      getRoleScope: jest.fn().mockResolvedValue(RoleScope.SELECTED_CONTEXTS),
    } as unknown as jest.Mocked<ContextAccessService>;

    return {
      service: new SummarizeMcpDataCatalogService(
        catalogSummaryService,
        relationshipService,
        contextAccessService
      ),
      catalogSummaryService,
      relationshipService,
      contextAccessService,
    };
  };

  it('returns published visible data marts ranked by connectivity, usage, and recent update', async () => {
    const longDescription = `${'A'.repeat(320)} trailing`;
    const items = [
      makeItem('dm_a', {
        title: 'A',
        description: longDescription,
        reportsCount: 1,
        triggersCount: 1,
        modifiedAt: new Date('2026-06-01T00:00:00.000Z'),
      }),
      makeItem('dm_b', {
        title: 'B',
        reportsCount: 10,
        triggersCount: 0,
        modifiedAt: new Date('2026-07-01T00:00:00.000Z'),
      }),
      makeItem('dm_c', {
        title: 'C',
        reportsCount: 0,
        triggersCount: 0,
        modifiedAt: new Date('2026-07-02T00:00:00.000Z'),
      }),
    ];
    const relationships = [
      makeRelationship('rel-a-b', 'dm_a', 'dm_b'),
      makeRelationship('rel-b-c', 'dm_b', 'dm_c'),
      makeRelationship('rel-a-c', 'dm_a', 'dm_c'),
      makeRelationship('rel-c-a-cycle', 'dm_c', 'dm_a'),
      makeRelationship('rel-no-join', 'dm_b', 'dm_a', []),
      makeRelationship('rel-hidden-target', 'dm_a', 'dm_hidden'),
    ];
    const { service, catalogSummaryService, relationshipService, contextAccessService } =
      createService(items, relationships);

    const result = await service.run(
      new SummarizeMcpDataCatalogCommand('project-1', 'user-1', ['viewer'])
    );

    expect(contextAccessService.getRoleScope).toHaveBeenCalledWith('user-1', 'project-1');
    expect(catalogSummaryService.findPublishedVisibleDataMarts).toHaveBeenCalledWith({
      projectId: 'project-1',
      userId: 'user-1',
      roles: ['viewer'],
      roleScope: RoleScope.SELECTED_CONTEXTS,
    });
    expect(relationshipService.findGraphEdgesByProjectIdAndSourceDataMartIds).toHaveBeenCalledWith(
      'project-1',
      ['dm_a', 'dm_b', 'dm_c']
    );
    expect(result).toEqual({
      projectId: 'project-1',
      dataMartCount: 3,
      topDataMartsByConnectivity: [
        {
          id: 'dm_a',
          title: 'A',
          description: `${'A'.repeat(300)}...`,
          relationshipCount: 3,
          reportsCount: 1,
          triggersCount: 1,
          updatedAt: '2026-06-01T00:00:00.000Z',
        },
        {
          id: 'dm_b',
          title: 'B',
          description: 'dm_b description',
          relationshipCount: 2,
          reportsCount: 10,
          triggersCount: 0,
          updatedAt: '2026-07-01T00:00:00.000Z',
        },
        {
          id: 'dm_c',
          title: 'C',
          description: 'dm_c description',
          relationshipCount: 2,
          reportsCount: 0,
          triggersCount: 0,
          updatedAt: '2026-07-02T00:00:00.000Z',
        },
      ],
    });
  });

  const countRelationships = async (size: number, edges: Array<[number, number]>) => {
    const items = Array.from({ length: size }, (_, index) => makeItem(`dm_${index}`));
    const relationships = edges.map(([source, target], index) =>
      makeRelationship(`rel_${index}`, `dm_${source}`, `dm_${target}`)
    );
    const { service } = createService(items, relationships);
    const result = await service.run(
      new SummarizeMcpDataCatalogCommand('project-1', 'user-1', ['viewer'])
    );
    return new Map(
      result.topDataMartsByConnectivity.map(item => [item.id, item.relationshipCount])
    );
  };

  it('counts the relationships on every path that visits no data mart twice', async () => {
    const countOnPaths = (root: number, edges: Array<[number, number]>) => {
      const counted = new Set<number>();
      const walk = (path: number[]) =>
        edges.forEach(([source, target], index) => {
          if (source !== path.at(-1) || path.includes(target)) return;
          counted.add(index);
          walk([...path, target]);
        });
      walk([root]);
      return counted.size;
    };
    let seed = 1;
    const random = (max: number) => (seed = (seed * 48271) % 2147483647) % max;

    for (let round = 0; round < 500; round++) {
      const size = 2 + random(5);
      const edges = Array.from({ length: random(size * 3) }, (): [number, number] => [
        random(size),
        random(size),
      ]);
      const counts = await countRelationships(size, edges);
      for (let root = 0; root < size; root++) {
        expect({ edges, root, count: counts.get(`dm_${root}`) }).toEqual({
          edges,
          root,
          count: countOnPaths(root, edges),
        });
      }
    }
  });

  it('lets other work run while it counts for a long time', async () => {
    // Each look at the clock is 6 ms later than the one before.
    let now = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => (now += 6));
    let turns = 0;
    let counting = true;
    const tick = () => {
      turns += 1;
      if (counting) setImmediate(tick);
    };
    setImmediate(tick);

    try {
      await countRelationships(50, [[0, 1]]);
    } finally {
      counting = false;
      clock.mockRestore();
    }

    expect(turns).toBeGreaterThanOrEqual(10);
    expect(turns).toBeLessThan(50);
  });

  it('counts the relationships of a large project with many paths in a short time', async () => {
    const size = 400;
    const edges = Array.from({ length: size }, (_, source) =>
      [1, 2, 3].map((step): [number, number] => [source, source + step])
    )
      .flat()
      .filter(([, target]) => target < size);

    const started = Date.now();
    const counts = await countRelationships(size, edges);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(counts.get('dm_0')).toBe(edges.length);
  });
});
