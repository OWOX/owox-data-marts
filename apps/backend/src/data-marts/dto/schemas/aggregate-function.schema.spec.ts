import {
  AGGREGATE_FUNCTIONS,
  NUMERIC_ARGUMENT_FUNCTIONS,
  REPORT_AGGREGATE_FUNCTIONS,
  SLEEVE_ROUTED_FUNCTIONS,
  VALUE_SLEEVE_FUNCTIONS,
  doesArithmeticOnArgument,
  isPercentileFunction,
  sleeveShapeFor,
  type ReportAggregateFunction,
} from './aggregate-function.schema';

describe('SLEEVE_ROUTING', () => {
  it('routes exactly the functions that must read a joined column at the raw grain', () => {
    expect([...SLEEVE_ROUTED_FUNCTIONS].sort()).toEqual(
      [
        'AVG',
        'BOOL_AND',
        'BOOL_OR',
        'COUNT_DISTINCT',
        'MAX',
        'MIN',
        'P25',
        'P50',
        'P75',
        'P95',
        'STRING_AGG',
        'SUM',
      ].sort()
    );
  });

  it('gives COUNT_DISTINCT its own shape and every other routed function the value shape', () => {
    expect(sleeveShapeFor('COUNT_DISTINCT')).toBe('count-distinct');
    for (const fn of [
      'SUM',
      'AVG',
      'P25',
      'P50',
      'P75',
      'P95',
      'STRING_AGG',
      'MIN',
      'MAX',
      'BOOL_OR',
      'BOOL_AND',
    ] as ReportAggregateFunction[]) {
      expect(sleeveShapeFor(fn)).toBe('value');
    }
  });

  // MIN/MAX are routed for a different reason than SUM/AVG: repetition does not change them,
  // but reading the pre-join roll-up while SUM/AVG read raw rows measures one column at two
  // grains, and `MIN <= AVG <= MAX` stops holding.
  it('leaves every unrouted function without a shape', () => {
    for (const fn of ['COUNT', 'ANY_VALUE'] as ReportAggregateFunction[]) {
      expect(sleeveShapeFor(fn)).toBeNull();
      expect(SLEEVE_ROUTED_FUNCTIONS.has(fn)).toBe(false);
    }
  });

  it('keeps the derived sets consistent with the table', () => {
    for (const fn of REPORT_AGGREGATE_FUNCTIONS) {
      const shape = sleeveShapeFor(fn);
      expect(SLEEVE_ROUTED_FUNCTIONS.has(fn)).toBe(shape !== null);
      expect(VALUE_SLEEVE_FUNCTIONS.has(fn)).toBe(shape === 'value');
    }
  });

  it('covers every report function — no function can be silently unclassified', () => {
    for (const fn of REPORT_AGGREGATE_FUNCTIONS) {
      expect([null, 'count-distinct', 'value']).toContain(sleeveShapeFor(fn));
    }
  });
});

// Which functions read their argument as a number, and therefore get the analyst's
// declared type imposed on a Calculated Field's expression before the function is applied.
describe('DOES_ARITHMETIC_ON_ARGUMENT', () => {
  it('names exactly the six functions that do arithmetic on the value', () => {
    expect([...NUMERIC_ARGUMENT_FUNCTIONS].sort()).toEqual(
      ['AVG', 'P25', 'P50', 'P75', 'P95', 'SUM'].sort()
    );
  });

  // The `Record<ReportAggregateFunction, boolean>` type IS enforced on a PR — `e2e-api.yml` builds
  // the owox CLI, whose prebuild runs `nest build`, on any `apps/backend/**` change, and a missing
  // key fails it with TS2741. This assertion covers the run where that type is invisible instead:
  // jest transpiles through SWC without type checking, so under jest alone a missing entry reads `undefined`, is treated as
  // "does not do arithmetic", emits no cast, and every suite stays green — which is exactly what a
  // developer sees locally. The accessor throws at module load so that run is loud too.
  it('states an answer for every report function at RUNTIME, not only under tsc', () => {
    for (const fn of REPORT_AGGREGATE_FUNCTIONS) {
      expect(typeof doesArithmeticOnArgument(fn)).toBe('boolean');
    }
  });

  it('keeps the derived set consistent with the table', () => {
    for (const fn of REPORT_AGGREGATE_FUNCTIONS) {
      expect(NUMERIC_ARGUMENT_FUNCTIONS.has(fn)).toBe(doesArithmeticOnArgument(fn));
    }
  });
});

describe('function tuples', () => {
  it('lists BOOL_OR and BOOL_AND before the percentiles in both tuples', () => {
    expect([...AGGREGATE_FUNCTIONS]).toEqual([
      'STRING_AGG',
      'MAX',
      'MIN',
      'SUM',
      'AVG',
      'COUNT',
      'COUNT_DISTINCT',
      'ANY_VALUE',
      'BOOL_OR',
      'BOOL_AND',
    ]);
    expect(REPORT_AGGREGATE_FUNCTIONS.slice(-6)).toEqual([
      'BOOL_OR',
      'BOOL_AND',
      'P25',
      'P50',
      'P75',
      'P95',
    ]);
  });

  it('does not cast the argument of BOOL_OR and BOOL_AND', () => {
    expect(doesArithmeticOnArgument('BOOL_OR')).toBe(false);
    expect(doesArithmeticOnArgument('BOOL_AND')).toBe(false);
  });
});

describe('isPercentileFunction', () => {
  it('narrows exactly the percentiles, which the clause renderer spells per warehouse', () => {
    for (const fn of REPORT_AGGREGATE_FUNCTIONS) {
      expect(isPercentileFunction(fn)).toBe(['P25', 'P50', 'P75', 'P95'].includes(fn));
    }
  });
});
