import { DataMartDefinitionType } from '../../../enums/data-mart-definition-type.enum';
import { parseDefinitionOfType, sqlDefinitionOf } from './data-mart-definition.guards';

describe('parseDefinitionOfType', () => {
  const connector = {
    connector: {
      source: {
        name: 'src',
        configuration: [{ _id: 'c-1', _credential_id: 'cred', custom: { a: 1 } }],
        node: 'n',
        fields: ['f'],
      },
      storage: { fullyQualifiedName: 'd.t' },
    },
  };

  it.each([
    ['SQL', { sqlQuery: 'SELECT 1' }],
    ['TABLE', { fullyQualifiedName: 'p.d.t' }],
    ['VIEW', { fullyQualifiedName: 'p.d.v' }],
    ['TABLE_PATTERN', { pattern: 'p.d.t_*' }],
    ['CONNECTOR', connector],
  ])('accepts a %s definition unchanged', (type, definition) => {
    expect(parseDefinitionOfType(type as DataMartDefinitionType, definition).data).toEqual(
      definition
    );
  });

  it.each(['TABLE', 'VIEW', 'TABLE_PATTERN', 'CONNECTOR'])('refuses SQL sent as %s', type => {
    expect(
      parseDefinitionOfType(type as DataMartDefinitionType, { sqlQuery: 'SELECT 1' }).success
    ).toBe(false);
  });

  it('drops the fields of another type', () => {
    expect(
      parseDefinitionOfType(DataMartDefinitionType.TABLE, {
        fullyQualifiedName: 'p.d.t',
        sqlQuery: 'SELECT 1',
      }).data
    ).toEqual({ fullyQualifiedName: 'p.d.t' });
  });

  it.each([null, undefined, 'SELECT 1', [], {}])('refuses %p', value => {
    expect(parseDefinitionOfType(DataMartDefinitionType.SQL, value).success).toBe(false);
  });
});

describe('sqlDefinitionOf', () => {
  const definition = { sqlQuery: 'SELECT 1' };

  it('returns the definition of a SQL Data Mart', () => {
    expect(sqlDefinitionOf({ definitionType: DataMartDefinitionType.SQL, definition })).toBe(
      definition
    );
  });

  it.each([DataMartDefinitionType.TABLE, DataMartDefinitionType.VIEW, null, undefined])(
    'returns nothing for the type %p',
    definitionType => {
      expect(sqlDefinitionOf({ definitionType, definition })).toBeUndefined();
    }
  );
});
