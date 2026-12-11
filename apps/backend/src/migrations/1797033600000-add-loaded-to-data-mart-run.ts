import { MigrationInterface, QueryRunner, TableColumn } from 'typeorm';
import { getTable } from './migration-utils';

export class AddLoadedToDataMartRun1797033600000 implements MigrationInterface {
  public readonly name = 'AddLoadedToDataMartRun1797033600000';

  private readonly TABLE = 'data_mart_run';
  private readonly COLUMN = new TableColumn({
    name: 'loaded',
    type: 'boolean',
    default: false,
    isNullable: false,
  });

  public async up(queryRunner: QueryRunner): Promise<void> {
    const table = await getTable(queryRunner, this.TABLE);
    const exists = table.columns.some(c => c.name === this.COLUMN.name);
    if (!exists) {
      await queryRunner.addColumn(table, this.COLUMN);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const table = await getTable(queryRunner, this.TABLE);
    const exists = table.columns.some(c => c.name === this.COLUMN.name);
    if (exists) {
      await queryRunner.dropColumn(table, this.COLUMN.name);
    }
  }
}
