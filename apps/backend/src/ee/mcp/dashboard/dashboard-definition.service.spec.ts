import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import {
  DashboardDefinitionService,
  DashboardNotFoundError,
  DEFINITION_RETENTION_MS,
  MAX_DEFINITION_CHARACTERS,
  MAX_DEFINITIONS_PER_AUTHOR,
} from './dashboard-definition.service';
import { McpDashboardDefinition } from './entities/mcp-dashboard-definition.entity';

const DAY_MS = 24 * 60 * 60 * 1000;
const actor = { projectId: 'orders', userId: 'user' };
const config = {
  version: 1,
  title: 'Orders',
  project: { id: 'orders', title: 'Shop' },
  queries: { orders: { data_mart_id: 'sales', input: { fields: ['amount'] } } },
  metrics: {},
  pages: [{ title: 'Overview', components: [{ type: 'notes', items: ['Orders'] }] }],
};
const origin = new PublicOriginService(
  new ConfigService({ PUBLIC_ORIGIN: 'https://owox.example/app/' })
);

describe('DashboardDefinitionService', () => {
  let dataSource: DataSource;
  let service: DashboardDefinitionService;

  const rows = () => dataSource.getRepository(McpDashboardDefinition);
  const lastUsedAt = async (id: string): Promise<number> =>
    (await rows().findOneByOrFail({ id })).lastUsedAt.getTime();

  beforeEach(async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    jest.setSystemTime(new Date('2026-12-09T10:00:00.000Z'));
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [McpDashboardDefinition],
      synchronize: true,
    });
    await dataSource.initialize();
    service = new DashboardDefinitionService(rows(), origin);
  });

  afterEach(async () => {
    await dataSource.destroy();
    jest.useRealTimers();
  });

  it('stores a definition and loads it by id', async () => {
    const registered = await service.register(config, actor);
    const loaded = await service.load(registered.id, actor);
    expect(registered.id).toMatch(/^[a-f0-9]{64}$/);
    expect(loaded).toEqual(registered);
    expect(loaded.config.title).toBe('Orders');
  });

  it('reads the ask_claude key of a definition that OWOX 0.48.0 stored', async () => {
    const { id } = await service.register(config, actor);
    await rows().update({ id }, { config: JSON.stringify({ ...config, ask_claude: false }) });
    expect((await service.load(id, actor)).config).toEqual({ ...config, ask_agent: false });
  });

  it('gives the same id and keeps one row for the same config from the same author', async () => {
    const first = await service.register(config, actor);
    const savedAt = Date.now();
    jest.setSystemTime(savedAt + 60_000);
    const second = await service.register(config, actor);
    expect(second.id).toBe(first.id);
    expect(await rows().count()).toBe(1);
    const row = await rows().findOneByOrFail({ id: first.id });
    expect(row.createdAt.getTime()).toBe(savedAt);
    expect(row.lastUsedAt.getTime()).toBe(savedAt + 60_000);
  });

  it('gives a changed config a new id and keeps the earlier definition', async () => {
    const first = await service.register(config, actor);
    const second = await service.register({ ...config, title: 'Orders 2' }, actor);
    expect(second.id).not.toBe(first.id);
    expect((await service.load(first.id, actor)).config.title).toBe('Orders');
    expect((await service.load(second.id, actor)).config.title).toBe('Orders 2');
    expect(await rows().count()).toBe(2);
  });

  it('hides a definition from another user and another project', async () => {
    const { id } = await service.register(config, actor);
    await expect(service.load(id, { ...actor, userId: 'colleague' })).rejects.toBeInstanceOf(
      DashboardNotFoundError
    );
    await expect(service.load(id, { ...actor, projectId: 'other' })).rejects.toThrow(
      'OWOX has no dashboard with this dashboard_id for this user. Only the author can use a stored dashboard. OWOX keeps a definition for 30 days after its last use. Send the config again.'
    );
  });

  it('gives another user and another project their own id for the same config', async () => {
    const own = await service.register(config, actor);
    const colleague = await service.register(config, { ...actor, userId: 'colleague' });
    const otherProject = await service.register(
      { ...config, project: { id: 'other', title: 'Shop' } },
      { ...actor, projectId: 'other' }
    );
    expect(new Set([own.id, colleague.id, otherProject.id]).size).toBe(3);
    expect(await rows().count()).toBe(3);
    expect((await service.load(own.id, actor)).id).toBe(own.id);
  });

  it('refreshes lastUsedAt on every load', async () => {
    const { id } = await service.register(config, actor);
    const savedAt = Date.now();

    jest.setSystemTime(savedAt + 60_000);
    await service.load(id, actor);
    expect(await lastUsedAt(id)).toBe(savedAt + 60_000);

    jest.setSystemTime(savedAt + 120_000);
    await service.load(id, actor);
    expect(await lastUsedAt(id)).toBe(savedAt + 120_000);
  });

  it('removes only definitions unused for 30 days', async () => {
    const stale = await service.register(config, actor);
    jest.setSystemTime(Date.now() + DEFINITION_RETENTION_MS - DAY_MS);
    const recent = await service.register({ ...config, title: 'Orders 2' }, actor);
    jest.setSystemTime(Date.now() + DAY_MS + 1);

    await service.removeExpired();

    await expect(service.load(stale.id, actor)).rejects.toBeInstanceOf(DashboardNotFoundError);
    expect((await service.load(recent.id, actor)).id).toBe(recent.id);
  });

  it('keeps a definition that was loaded within 30 days', async () => {
    const { id } = await service.register(config, actor);
    jest.setSystemTime(Date.now() + DEFINITION_RETENTION_MS - DAY_MS);
    await service.load(id, actor);
    jest.setSystemTime(Date.now() + DEFINITION_RETENTION_MS - DAY_MS);

    await service.removeExpired();

    expect((await service.load(id, actor)).id).toBe(id);
  });

  it('treats a definition unused for 30 days as absent before the cleanup runs', async () => {
    const { id } = await service.register(config, actor);
    jest.setSystemTime(Date.now() + DEFINITION_RETENTION_MS + 1);

    await expect(service.load(id, actor)).rejects.toBeInstanceOf(DashboardNotFoundError);
    expect((await service.register(config, actor)).id).toBe(id);
    expect((await service.load(id, actor)).id).toBe(id);
  });

  it('rejects a definition over the size limit', async () => {
    const items = Array.from({ length: 60 }, () => 'x'.repeat(4000));
    const large = {
      ...config,
      pages: [{ title: 'Overview', components: [{ type: 'notes', items }] }],
    };

    await expect(service.register(large, actor)).rejects.toThrow(
      `The limit is ${MAX_DEFINITION_CHARACTERS} characters.`
    );
    expect(await rows().count()).toBe(0);
  });

  it('keeps only the definitions that an author used last', async () => {
    const ids: string[] = [];
    for (let index = 0; index <= MAX_DEFINITIONS_PER_AUTHOR; index++) {
      jest.setSystemTime(Date.now() + 1000);
      ids.push((await service.register({ ...config, title: `Orders ${index}` }, actor)).id);
    }
    const colleague = await service.register(config, { ...actor, userId: 'colleague' });

    expect(await rows().countBy({ createdById: actor.userId })).toBe(MAX_DEFINITIONS_PER_AUTHOR);
    await expect(service.load(ids[0], actor)).rejects.toBeInstanceOf(DashboardNotFoundError);
    expect((await service.load(ids[1], actor)).id).toBe(ids[1]);
    expect((await service.load(ids.at(-1)!, actor)).id).toBe(ids.at(-1));
    expect((await service.load(colleague.id, { ...actor, userId: 'colleague' })).id).toBe(
      colleague.id
    );
  });

  it('shares definitions between two service instances on one database', async () => {
    const { id } = await service.register(config, actor);
    const other = new DashboardDefinitionService(rows(), origin);
    expect((await other.load(id, actor)).id).toBe(id);
  });
});
