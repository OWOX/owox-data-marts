import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { CreateMcpDashboardDefinitionTable1796860800000 } from './1796860800000-create-mcp-dashboard-definition-table';

describe('CreateMcpDashboardDefinitionTable migration', () => {
  let dataSource: DataSource;

  beforeEach(async () => {
    dataSource = new DataSource({
      type: 'better-sqlite3',
      database: ':memory:',
      entities: [],
      synchronize: false,
    });
    await dataSource.initialize();
  });

  afterEach(async () => dataSource.destroy());

  it('creates the table and is safe to run twice', async () => {
    const runner = dataSource.createQueryRunner();
    const migration = new CreateMcpDashboardDefinitionTable1796860800000();

    await migration.up(runner);
    await migration.up(runner);

    const definition = await runner.getTable('mcp_dashboard_definition');
    expect(definition?.columns.map(column => column.name).sort()).toEqual(
      ['id', 'projectId', 'createdById', 'config', 'createdAt', 'lastUsedAt'].sort()
    );
    expect(definition?.primaryColumns.map(column => column.name)).toEqual(['id']);
    expect(definition?.indices.map(index => index.name).sort()).toEqual([
      'idx_mcp_dashboard_definition_author',
      'idx_mcp_dashboard_definition_last_used',
    ]);
  });

  it('down keeps the table as a backup', async () => {
    const runner = dataSource.createQueryRunner();
    const migration = new CreateMcpDashboardDefinitionTable1796860800000();
    await migration.up(runner);

    await migration.down(runner);

    expect(await runner.hasTable('mcp_dashboard_definition')).toBe(false);
    expect(await runner.hasTable('mcp_dashboard_definition_backup')).toBe(true);
  });

  it('runs up again after down', async () => {
    const runner = dataSource.createQueryRunner();
    const migration = new CreateMcpDashboardDefinitionTable1796860800000();
    await migration.up(runner);
    await migration.down(runner);

    await migration.up(runner);

    const definition = await runner.getTable('mcp_dashboard_definition');
    expect(definition?.indices).toHaveLength(2);
  });
});
