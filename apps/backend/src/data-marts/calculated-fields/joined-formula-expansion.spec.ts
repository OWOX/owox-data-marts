import type { DataMartSchemaField } from '../data-storage-types/data-mart-schema.type';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';
import { DataStorageType } from '../data-storage-types/enums/data-storage-type.enum';
import type { CalculatedFieldPlan } from '../data-storage-types/utils/sql-clause-renderer';
import type { JoinedFieldState } from './calculated-field.utils';
import {
  expandJoinedCalculatedField,
  expandOwnFormula,
  type ExpandedFormula,
  type JoinedFormulaTree,
} from './joined-formula-expansion';

const AGG = (name: string) =>
  ['SUM', 'AVG', 'COUNT', 'MIN', 'MAX', 'STRING_AGG'].includes(name.toUpperCase());
const own = (field: string) => `{{ref field="${field}"}}`;
const at = (path: string, field: string) => `{{ref path="${path}" field="${field}"}}`;

const col = (name: string, extra: Partial<DataMartSchemaField> = {}): DataMartSchemaField =>
  ({
    name,
    type: 'STRING',
    status: DataMartSchemaFieldStatus.CONNECTED,
    ...extra,
  }) as unknown as DataMartSchemaField;

const calc = (
  name: string,
  formula: string,
  level: 'metric' | 'column' = 'metric',
  extra: Partial<DataMartSchemaField> = {}
): DataMartSchemaField =>
  ({
    name,
    type: 'FLOAT',
    status: DataMartSchemaFieldStatus.CONNECTED,
    calculated: { formula, level },
    ...extra,
  }) as unknown as DataMartSchemaField;

/** A's tree: each path's raw fields, with the index states a blendable schema would publish. */
function treeOf(
  sources: Record<string, { fields: DataMartSchemaField[]; isAccessible?: boolean }>,
  storageType = DataStorageType.SNOWFLAKE
): JoinedFormulaTree {
  const stateOf = (field: DataMartSchemaField): JoinedFieldState =>
    field.isHiddenForReporting ? 'hidden' : field.calculated?.level === 'metric' ? 'metric' : 'ok';
  return {
    index: new Map(
      Object.entries(sources).map(([path, source]) => [
        path,
        {
          isAccessible: source.isAccessible ?? true,
          fields: new Map(source.fields.map(field => [field.name, stateOf(field)])),
          reasons: new Map(),
        },
      ])
    ),
    rawFieldsByPath: new Map(Object.entries(sources).map(([path, s]) => [path, s.fields])),
    isAggregateFunction: AGG,
    storageType,
  };
}

function metricOf(path: string, field: string, tree: JoinedFormulaTree): ExpandedFormula {
  const result = expandJoinedCalculatedField(path, field, tree);
  if (result.kind !== 'metric') throw new Error(`expected a metric, got ${JSON.stringify(result)}`);
  return result.expanded;
}

function reasonOf(path: string, field: string, tree: JoinedFormulaTree): string {
  const result = expandJoinedCalculatedField(path, field, tree);
  if (result.kind !== 'unavailable') throw new Error(`expected unavailable, got ${result.kind}`);
  return result.reason;
}

const ownPlan = (outputName: string, formula: string, dependencies?: CalculatedFieldPlan[]) =>
  ({ outputName, formula, type: 'FLOAT', level: 'metric', dependencies }) as CalculatedFieldPlan;

describe('expandJoinedCalculatedField', () => {
  it('rewrites an own reference to path "b" and a joined reference to path "b.c"', () => {
    const tree = treeOf({
      b: { fields: [col('id'), calc('m', `COUNT(${own('id')}) + COUNT(${at('c', 'y')})`)] },
      'b.c': { fields: [col('y')] },
    });

    expect(metricOf('b', 'm', tree).formula).toBe(
      `COUNT(${at('b', 'id')}) + COUNT(${at('b.c', 'y')})`
    );
  });

  it("inlines B's own metric and C's metric in parentheses, each with its origin range", () => {
    const tree = treeOf({
      b: {
        fields: [
          col('id'),
          calc('own_m', `COUNT(${own('id')})`),
          calc('m', `${own('own_m')} / ${at('c', 'c_m')}`),
        ],
      },
      'b.c': { fields: [col('v'), calc('c_m', `SUM(${own('v')})`)] },
    });

    const expanded = metricOf('b', 'm', tree);

    const bText = `COUNT(${at('b', 'id')})`;
    const cText = `SUM(${at('b.c', 'v')})`;
    expect(expanded.formula).toBe(`(${bText}) / (${cText})`);
    const cStart = expanded.formula.indexOf(cText);
    expect(expanded.origins).toEqual([
      { start: 0, end: expanded.formula.length, path: 'b' },
      { start: 1, end: 1 + bText.length, path: 'b' },
      { start: cStart, end: cStart + cText.length, path: 'b.c' },
    ]);
  });

  it('keeps a row-level reference as a reference and plans it in rowFieldsByPath', () => {
    const isActive = `CASE WHEN ${own('activated_at')} IS NOT NULL THEN 1 ELSE 0 END`;
    const tree = treeOf({
      b: {
        fields: [
          col('activated_at'),
          calc('is_active', isActive, 'column'),
          calc('m', `SUM(${own('is_active')})`),
        ],
      },
    });

    const expanded = metricOf('b', 'm', tree);

    expect(expanded.formula).toBe(`SUM(${at('b', 'is_active')})`);
    expect(expanded.rowFieldsByPath.get('b')).toEqual([
      { outputName: 'is_active', type: 'FLOAT', formula: isActive, level: 'column' },
    ]);
  });

  it('lists the raw columns and read paths of a hidden B column and a C column', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('secret', { isHiddenForReporting: true }),
          calc('m', `COUNT(${own('secret')}) + MAX(${at('c', 'y')})`),
        ],
      },
      'b.c': { fields: [col('y')] },
    });

    const expanded = metricOf('b', 'm', tree);

    expect(expanded.readsPaths).toEqual(['b', 'b.c']);
    expect(expanded.rawColumnsByPath).toEqual(
      new Map([
        ['b', ['secret']],
        ['b.c', ['y']],
      ])
    );
  });

  it('allows a column of B that is hidden from reporting', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('secret', { isHiddenForReporting: true }),
          calc('m', `COUNT(${own('secret')})`),
        ],
      },
    });

    expect(expandJoinedCalculatedField('b', 'm', tree).kind).toBe('metric');
  });

  it('inlines a calculated field of B that is hidden from reporting', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('v'),
          calc('hidden_m', `SUM(${own('v')})`, 'metric', { isHiddenForReporting: true }),
          calc('m', `${own('hidden_m')} * 2`),
        ],
      },
    });

    expect(metricOf('b', 'm', tree).formula).toBe(`(SUM(${at('b', 'v')})) * 2`);
  });

  it('plans a row-level field as a column with its dependencies and raw columns', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('a'),
          col('z'),
          calc('base', `${own('a')} + 1`, 'column'),
          calc('row', `${own('base')} * ${own('z')}`, 'column'),
        ],
      },
    });

    expect(expandJoinedCalculatedField('b', 'row', tree)).toEqual({
      kind: 'column',
      plan: {
        outputName: 'row',
        type: 'FLOAT',
        formula: `${own('base')} * ${own('z')}`,
        level: 'column',
        dependencies: [
          { outputName: 'base', type: 'FLOAT', formula: `${own('a')} + 1`, level: 'column' },
        ],
      },
      rawColumns: ['z', 'a'],
    });
  });

  it('gives the parse reason for an unparseable row-level field', () => {
    const tree = treeOf({
      b: { fields: [col('a'), calc('row', '{{ref field="a"} + 1', 'column')] },
    });

    expect(reasonOf('b', 'row', tree)).toBe('`b.row` reads a formula that cannot be parsed.');
  });

  it('gives the parse reason for an unparseable row-level dependency', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('a'),
          calc('base', '{{ref field="a"} + 1', 'column'),
          calc('row', `${own('base')} * 2`, 'column'),
        ],
      },
    });

    expect(reasonOf('b', 'row', tree)).toBe('`b.row` reads a formula that cannot be parsed.');
  });

  describe('reasons', () => {
    it('names a path that is not in the tree', () => {
      const tree = treeOf({ b: { fields: [calc('m', `COUNT(${at('d', 'x')})`)] } });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` reads `b.d`, a join path that this report cannot use.'
      );
    });

    it('names an inaccessible source', () => {
      const tree = treeOf({
        b: { fields: [calc('m', `COUNT(${at('c', 'y')})`)] },
        'b.c': { fields: [col('y')], isAccessible: false },
      });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` reads `b.c`, a joined Data Mart that you cannot use in reports.'
      );
    });

    // A joined Data Mart's formula can name fields the user cannot see, so only the label is named.
    it('names an unknown field only by the asked field', () => {
      const tree = treeOf({ b: { fields: [calc('m', `COUNT(${own('score')})`)] } });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` reads a field that does not exist.');
    });

    it('names an unknown field of a row-level field only by the asked field', () => {
      const tree = treeOf({ b: { fields: [calc('row', `${own('score')} + 1`, 'column')] } });

      expect(reasonOf('b', 'row', tree)).toBe('`b.row` reads a field that does not exist.');
    });

    it("names an unknown field that A's own formula wrote", () => {
      const tree = treeOf({ b: { fields: [col('x'), calc('rate', `COUNT(${own('x')})`)] } });

      expect(
        expandOwnFormula(ownPlan('ctr', `${at('b', 'rate')} + SUM(${at('b', 'gone')})`), [], tree)
      ).toEqual({ kind: 'unavailable', reason: '`ctr` reads `b.gone`, which does not exist.' });
    });

    it("refuses A's reference to an unavailable field", () => {
      const tree = treeOf({
        b: { fields: [calc('bad', `COUNT(${at('c', 'y')})`)] },
        'b.c': { fields: [col('y')], isAccessible: false },
      });

      expect(expandOwnFormula(ownPlan('ctr', `${at('b', 'bad')} * 2`), [], tree)).toEqual({
        kind: 'unavailable',
        reason: '`ctr` reads `b.c`, a joined Data Mart that you cannot use in reports.',
      });
    });

    it('refuses a hidden column of a Data Mart one join further down', () => {
      const tree = treeOf({
        b: { fields: [calc('m', `COUNT(${at('c', 'secret')})`)] },
        'b.c': { fields: [col('secret', { isHiddenForReporting: true })] },
      });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` reads a field that this report cannot use.');
    });

    it('refuses a hidden calculated field of a Data Mart one join further down', () => {
      const tree = treeOf({
        b: { fields: [calc('m', `${at('c', 'c_m')} * 2`)] },
        'b.c': {
          fields: [
            col('v'),
            calc('c_m', `SUM(${own('v')})`, 'metric', { isHiddenForReporting: true }),
          ],
        },
      });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` reads a field that this report cannot use.');
    });

    it('names a mixed owner', () => {
      const tree = treeOf({
        b: { fields: [col('id'), calc('m', `COUNT(${own('id')} + ${at('c', 'y')})`)] },
        'b.c': { fields: [col('y')] },
      });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` mixes two joined Data Marts in one aggregation.'
      );
    });

    it('names a reference outside an aggregation', () => {
      const tree = treeOf({
        b: { fields: [col('id'), col('x'), calc('m', `${own('x')} + COUNT(${own('id')})`)] },
      });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` reads a field outside an aggregation.');
    });

    it('names an aggregation with two arguments', () => {
      const tree = treeOf({
        b: { fields: [col('name'), calc('m', `STRING_AGG(${own('name')}, '|')`)] },
      });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` gives STRING_AGG more than one argument. ' +
          'An aggregation over a joined Data Mart takes one argument.'
      );
    });

    it('names SUM(DISTINCT x)', () => {
      const tree = treeOf({ b: { fields: [col('x'), calc('m', `SUM(DISTINCT ${own('x')})`)] } });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` uses SUM(DISTINCT ...). ' +
          'Over a joined Data Mart, only COUNT(DISTINCT ...) is possible.'
      );
    });

    // C made `x` a metric after B saved SUM over it, so the expansion is SUM((AVG(...))).
    it('names an aggregation over a field of C that became a metric', () => {
      const tree = treeOf({
        b: { fields: [col('id'), calc('m', `SUM(${at('c', 'x')})`)] },
        'b.c': { fields: [col('y'), calc('x', `AVG(${own('y')})`)] },
      });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` puts AVG inside another aggregation.');
    });

    it('names an aggregation over a field of B that became a metric', () => {
      const tree = treeOf({
        b: { fields: [col('y'), calc('x', `AVG(${own('y')})`), calc('m', `SUM(${own('x')})`)] },
      });

      expect(reasonOf('b', 'm', tree)).toBe('`b.m` puts AVG inside another aggregation.');
    });

    it('names a unique_count reference', () => {
      const tree = treeOf({ b: { fields: [calc('m', `SUM(${own('unique_count')})`)] } });

      expect(reasonOf('b', 'm', tree)).toBe(
        '`b.m` reads `b.unique_count`, a Unique Count measure that a formula cannot read.'
      );
    });
  });

  // Inlined into the main report, `main.x` or `b_raw.x` would read a table of that query.
  describe('a column without a field reference', () => {
    const NO_REF = 'reads a column without a field reference.';

    it.each([
      ['main', `SUM(${own('id')} + main.amount)`],
      ['_kept_groups', `SUM(${own('id')} + "_kept_groups".amount)`],
      ['a joined CTE in another case', `SUM(${own('id')} + B_RAW.amount)`],
      ['a sleeve CTE', `SUM(${own('id')} + sleeve_b_id.amount)`],
      ['a name that is no CTE of the query', `SUM(${own('id')} + other.amount)`],
    ])('makes a metric unavailable when it qualifies a column with %s', (_, formula) => {
      const tree = treeOf({ b: { fields: [col('id'), calc('m', formula)] } });

      expect(reasonOf('b', 'm', tree)).toBe(`\`b.m\` ${NO_REF}`);
    });

    // Rendered over `main`, a bare name reads the main Data Mart's column of that name.
    it.each([
      ['inside an aggregation', `SUM(CASE WHEN status = 'active' THEN ${own('spend')} END)`],
      ['outside an aggregation', `SUM(${own('spend')}) / status`],
      [
        'as a quoted name in another case',
        `SUM(CASE WHEN \`Status\` = 'a' THEN ${own('spend')} END)`,
      ],
      ['as a struct', `SUM(CASE WHEN status.code = 'a' THEN ${own('spend')} END)`],
      // In `[…]` and `{…}`, a name after `:` is a value: a slice bound or a struct field.
      ['as a slice end', `MAX(${own('spend')}[1:status])`],
      ['as a slice step', `MAX(${own('spend')}[::status])`],
      ['as a struct literal value', `MAX(({'k': status}).k)`],
    ])('makes a metric unavailable when it names its own column %s', (_, formula) => {
      const tree = treeOf({ b: { fields: [col('status'), col('spend'), calc('m', formula)] } });

      expect(reasonOf('b', 'm', tree)).toBe(`\`b.m\` ${NO_REF}`);
    });

    it("names A's field when A reads such a metric", () => {
      const tree = treeOf({
        b: { fields: [col('status'), col('spend'), calc('m', `SUM(${own('spend')}) / status`)] },
      });

      expect(expandOwnFormula(ownPlan('ctr', `${at('b', 'm')} * 2`), [], tree)).toEqual({
        kind: 'unavailable',
        reason: `\`ctr\` ${NO_REF}`,
      });
    });

    it('makes a row-level field unavailable when it qualifies a column with a raw CTE', () => {
      const tree = treeOf({
        b: { fields: [col('id'), calc('row', `${own('id')} + b_raw.x`, 'column')] },
      });

      expect(reasonOf('b', 'row', tree)).toBe(`\`b.row\` ${NO_REF}`);
    });

    // A row-level field computes in `<path>_raw`, over its own Data Mart's table.
    it.each([
      ['a bare own column', `UPPER(status)`],
      ['an own struct column', `UPPER(status.code)`],
      ['a path into a semi-structured value', `${own('payload')}:utm.source::string`],
    ])('keeps a row-level field available with %s', (_, formula) => {
      const tree = treeOf({
        b: { fields: [col('status'), col('payload'), calc('row', formula, 'column')] },
      });

      expect(expandJoinedCalculatedField('b', 'row', tree).kind).toBe('column');
    });

    it.each([
      ['a qualified function', `SAFE.DIVIDE(SUM(${own('id')}), 2)`],
      ['a string', `SUM(${own('id')}) || 'main.amount'`],
      ['a comment', `SUM(${own('id')}) -- main.amount`],
      ['a call named as a column', `COUNT(${own('id')})`],
      ['a date part named as a column', `MAX(EXTRACT(day FROM ${own('ts')}))`],
      ['an interval unit named as a column', `MAX(DATE_ADD(${own('ts')}, INTERVAL 1 day))`],
      ['a type named as a column', `MAX(CAST(${own('ts')} AS date))`],
      ['a type after :: named as a column', `COUNT(DISTINCT ${own('ts')}::date)`],
      [
        'a typed literal named as a column',
        `COUNT(CASE WHEN ${own('ts')} > date '2024-01-01' THEN ${own('id')} END)`,
      ],
      [
        'a nested path into a semi-structured value',
        `COUNT(DISTINCT ${own('payload')}:customer.id)`,
      ],
      [
        'a path key named as a column',
        `COUNT(CASE WHEN ${own('payload')}:status = 'a' THEN ${own('id')} END)`,
      ],
    ])('keeps a metric available with %s', (_, formula) => {
      const tree = treeOf({
        b: {
          fields: [
            ...['id', 'ts', 'count', 'day', 'date', 'payload', 'status'].map(name => col(name)),
            calc('m', formula),
          ],
        },
        safe: { fields: [col('x')] },
      });

      expect(expandJoinedCalculatedField('b', 'm', tree).kind).toBe('metric');
    });

    // There a double-quoted text is a string, not a name.
    it.each([DataStorageType.GOOGLE_BIGQUERY, DataStorageType.DATABRICKS])(
      'keeps a metric with a double-quoted string available on %s',
      storageType => {
        const formula = `COUNT(CASE WHEN ${own('kind')} = "click" AND ${own('ts')} > DATE "2024-01-01" THEN ${own('kind')} END)`;
        const fields = ['kind', 'ts', 'click', 'date'].map(name => col(name));
        const tree = treeOf({ b: { fields: [...fields, calc('m', formula)] } }, storageType);

        expect(expandJoinedCalculatedField('b', 'm', tree).kind).toBe('metric');
      }
    );

    it('makes a metric unavailable when it names its own column in double quotes on Snowflake', () => {
      const formula = `COUNT(CASE WHEN ${own('kind')} = "click" THEN ${own('kind')} END)`;
      const tree = treeOf({ b: { fields: [col('kind'), col('click'), calc('m', formula)] } });

      expect(reasonOf('b', 'm', tree)).toBe(`\`b.m\` ${NO_REF}`);
    });

    it("does not check the main Data Mart's own text", () => {
      const tree = treeOf({ b: { fields: [col('x'), calc('rate', `COUNT(${own('x')})`)] } });

      expect(
        expandOwnFormula(ownPlan('ctr', `${at('b', 'rate')} + SUM(main.amount)`), [], tree)
      ).toMatchObject({ readsPaths: ['b'] });
    });
  });

  describe('guards', () => {
    it('names only the asked field for an own cycle', () => {
      const tree = treeOf({
        b: {
          fields: [
            col('id'),
            calc('x', `${own('z')} + COUNT(${own('id')})`),
            calc('z', `${own('x')} * 2`),
          ],
        },
      });

      expect(reasonOf('b', 'x', tree)).toBe('`b.x` reads a formula that refers to itself.');
    });

    it('names only the asked field for a doubling chain', () => {
      const fields = [col('id'), calc('a0', `COUNT(${own('id')})`)];
      for (let i = 1; i <= 20; i++) {
        fields.push(calc(`a${i}`, `${own(`a${i - 1}`)} + ${own(`a${i - 1}`)}`));
      }
      const tree = treeOf({ b: { fields } });

      expect(reasonOf('b', 'a20', tree)).toBe('`b.a20` reads a formula that is too large.');
    });

    it('names only the asked field for a row-level cycle', () => {
      const tree = treeOf({
        b: {
          fields: [
            col('a'),
            calc('x', `${own('y')} + ${own('a')}`, 'column'),
            calc('y', `${own('x')} * 2`, 'column'),
          ],
        },
      });

      expect(reasonOf('b', 'x', tree)).toBe('`b.x` reads a formula that refers to itself.');
    });

    it('names only the asked field for a row-level doubling chain', () => {
      const fields = [col('id'), calc('a0', `${own('id')} + 1`, 'column')];
      for (let i = 1; i <= 20; i++) {
        fields.push(calc(`a${i}`, `${own(`a${i - 1}`)} + ${own(`a${i - 1}`)}`, 'column'));
      }
      const tree = treeOf({ b: { fields } });

      expect(reasonOf('b', 'a20', tree)).toBe('`b.a20` reads a formula that is too large.');
    });

    it("names only A's field for a row-level cycle that A's formula reads", () => {
      const tree = treeOf({
        b: {
          fields: [calc('x', `${own('y')} + 1`, 'column'), calc('y', `${own('x')} * 2`, 'column')],
        },
      });

      expect(expandOwnFormula(ownPlan('ctr', `SUM(${at('b', 'x')})`), [], tree)).toEqual({
        kind: 'unavailable',
        reason: '`ctr` reads a formula that refers to itself.',
      });
    });

    it('does not read b.total that reads b.c.total as a cycle', () => {
      const tree = treeOf({
        b: { fields: [calc('total', `${at('c', 'total')} * 2`)] },
        'b.c': { fields: [col('v'), calc('total', `SUM(${own('v')})`)] },
      });

      expect(metricOf('b', 'total', tree).formula).toBe(`(SUM(${at('b.c', 'v')})) * 2`);
    });
  });

  it('does not inline, read or refuse a reference inside a comment', () => {
    const formula = `COUNT(${own('id')}) /* ${own('m')} ${at('zzz', 'q')} */`;
    const tree = treeOf({ b: { fields: [col('id'), calc('m', formula)] } });

    const expanded = metricOf('b', 'm', tree);

    expect(expanded.formula).toBe(
      `COUNT(${at('b', 'id')}) /* ${at('b', 'm')} ${at('b.zzz', 'q')} */`
    );
    expect(expanded.readsPaths).toEqual(['b']);
    expect(expanded.origins).toEqual([{ start: 0, end: expanded.formula.length, path: 'b' }]);
  });

  it('closes an inlined formula that ends in a line comment with a newline before ")"', () => {
    const tree = treeOf({
      b: {
        fields: [
          col('x'),
          calc('m2', `COUNT(${own('x')}) -- note`),
          calc('m1', `${own('m2')} * 100`),
        ],
      },
    });

    expect(metricOf('b', 'm1', tree).formula).toBe(`(COUNT(${at('b', 'x')}) -- note\n) * 100`);
  });
});

describe('expandOwnFormula', () => {
  const tree = treeOf({
    b: {
      fields: [col('x'), col('amount'), calc('rate', `COUNT(${own('x')}) * 1.0`)],
    },
  });

  it('inlines a joined metric with its path as the origin', () => {
    const result = expandOwnFormula(ownPlan('ctr', `${at('b', 'rate')} * 100`), [], tree);

    const inner = `COUNT(${at('b', 'x')}) * 1.0`;
    expect(result).toMatchObject({
      formula: `(${inner}) * 100`,
      origins: [{ start: 1, end: 1 + inner.length, path: 'b' }],
      readsPaths: ['b'],
    });
  });

  it('inlines an own metric dependency that reads a joined field, with origin ""', () => {
    const ownFields = [calc('dep', `SUM(${at('b', 'amount')})`)];
    const dependencies = [
      { outputName: 'dep', type: 'FLOAT', formula: `SUM(${at('b', 'amount')})`, level: 'metric' },
    ] as CalculatedFieldPlan[];

    const result = expandOwnFormula(
      ownPlan('half', `${own('dep')} / 2`, dependencies),
      ownFields,
      tree
    );

    expect(result).toMatchObject({
      formula: `(SUM(${at('b', 'amount')})) / 2`,
      origins: [],
      readsPaths: ['b'],
      dependencies: undefined,
    });
  });

  // The report's access check refuses it, as it refuses the dependency selected alone.
  it("reads, and does not refuse, a source that A's own text reads and the user cannot use", () => {
    const denied = treeOf({ b: { fields: [col('amount')], isAccessible: false } });
    const ownFields = [calc('dep', `SUM(${at('b', 'amount')})`)];

    const result = expandOwnFormula(ownPlan('half', `${own('dep')} / 2`), ownFields, denied);

    expect(result).toMatchObject({
      readsPaths: ['b'],
      rawColumnsByPath: new Map([['b', ['amount']]]),
    });
  });

  it('leaves an own dependency with no joined reads in dependencies', () => {
    const ownFields = [col('cost'), calc('plain', `SUM(${own('cost')})`)];
    const dependencies = [
      { outputName: 'plain', type: 'FLOAT', formula: `SUM(${own('cost')})`, level: 'metric' },
    ] as CalculatedFieldPlan[];

    const result = expandOwnFormula(
      ownPlan('mix', `${own('plain')} + ${at('b', 'rate')}`, dependencies),
      ownFields,
      tree
    );

    expect(result).toMatchObject({
      formula: `${own('plain')} + (COUNT(${at('b', 'x')}) * 1.0)`,
      dependencies,
    });
  });
});
