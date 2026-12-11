import { MigrationInterface, QueryRunner, Table } from 'typeorm';
import { softDropTable } from './migration-utils';

const DEFINITION_TABLE = 'mcp_dashboard_definition';

export class CreateMcpDashboardDefinitionTable1796860800000 implements MigrationInterface {
  public readonly name = 'CreateMcpDashboardDefinitionTable1796860800000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable(DEFINITION_TABLE)) return;
    const configType = queryRunner.connection.options.type === 'mysql' ? 'mediumtext' : 'text';

    await queryRunner.createTable(
      new Table({
        name: DEFINITION_TABLE,
        columns: [
          { name: 'id', type: 'varchar', length: '64', isPrimary: true },
          { name: 'projectId', type: 'varchar', length: '255' },
          { name: 'createdById', type: 'varchar', length: '255' },
          { name: 'config', type: configType },
          { name: 'createdAt', type: 'datetime' },
          { name: 'lastUsedAt', type: 'datetime' },
        ],
        indices: [
          { name: 'idx_mcp_dashboard_definition_last_used', columnNames: ['lastUsedAt'] },
          {
            name: 'idx_mcp_dashboard_definition_author',
            columnNames: ['projectId', 'createdById', 'lastUsedAt'],
          },
        ],
      })
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const table = await queryRunner.getTable(DEFINITION_TABLE);
    if (!table) return;
    for (const index of [...table.indices]) await queryRunner.dropIndex(table, index);
    await softDropTable(queryRunner, DEFINITION_TABLE);
  }
}
