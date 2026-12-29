import { SnowflakeAuthMethod } from '../enums/snowflake-auth-method.enum';
import { SnowflakeDataMartSchemaProvider } from './snowflake-data-mart-schema.provider';

describe('SnowflakeDataMartSchemaProvider connector table', () => {
  const provide = async (fullyQualifiedName: string) => {
    const adapter = {
      executeQuery: jest.fn().mockResolvedValue({
        rows: [{ column_name: 'ID', data_type: 'NUMBER' }],
      }),
      destroy: jest.fn().mockResolvedValue(undefined),
    };
    const provider = new SnowflakeDataMartSchemaProvider(
      { create: () => adapter } as never,
      {} as never
    );
    const schema = await provider.provide(
      {
        connector: {
          source: { name: 'X', configuration: [{}], node: 'n', fields: ['source_field'] },
          storage: { fullyQualifiedName },
        },
      } as never,
      { account: 'a', warehouse: 'w' } as never,
      { authMethod: SnowflakeAuthMethod.PASSWORD, username: 'u', password: 'p' } as never
    );
    return { adapter, names: schema.fields.map(field => field.name) };
  };

  it.each(['db.analytics.orders', 'db."analytics"."orders"', '"DB"."PUBLIC"."my-table"'])(
    'reads the columns of the table %s',
    async name => {
      const { adapter, names } = await provide(name);

      expect(names).toEqual(['ID']);
      expect(adapter.executeQuery).toHaveBeenCalledTimes(2);
    }
  );

  it.each([
    'analytics.orders',
    "db.a'b.orders",
    'db.analytics.orders JOIN other',
    'db."a\'b"."orders"',
    'db.analytics."a\\"',
  ])('takes the fields of the connector and sends no query for the name %s', async name => {
    const { adapter, names } = await provide(name);

    expect(names).toEqual(['source_field']);
    expect(adapter.executeQuery).not.toHaveBeenCalled();
  });
});
