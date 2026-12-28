import { describe, it, expect } from 'vitest';
import {
  resolveFieldGovernance,
  resolveColumnAllowedAggregations,
  supportedAggregationsForType,
  effectiveAggregationType,
  sameAggregationCategory,
  pickAutoAggregation,
} from './aggregation-governance';
import {
  isNumberType,
  isStringType,
} from '../../edit/components/ReportColumnPicker/output-controls-operators';

describe('resolveFieldGovernance — type-derived defaults (on-by-default subset)', () => {
  it('number types are metrics with [SUM, AVG, MIN, MAX]', () => {
    for (const t of ['INTEGER', 'INT', 'BIGINT', 'FLOAT', 'NUMERIC', 'DECIMAL', 'DOUBLE']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('metric');
      expect(allowedAggregations).toEqual(['SUM', 'AVG', 'MIN', 'MAX']);
    }
  });

  it('string types are dimensions with [COUNT, COUNT_DISTINCT, STRING_AGG, ANY_VALUE]', () => {
    for (const t of ['STRING', 'VARCHAR', 'TEXT', 'CHAR', 'BPCHAR']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('dimension');
      expect(allowedAggregations).toEqual(['COUNT', 'COUNT_DISTINCT', 'STRING_AGG', 'ANY_VALUE']);
    }
  });

  it('date/timestamp types are dimensions with [MIN, MAX]', () => {
    for (const t of ['DATE', 'DATETIME', 'TIMESTAMP', 'TIMESTAMP_NTZ', 'TIMESTAMPTZ']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('dimension');
      expect(allowedAggregations).toEqual(['MIN', 'MAX']);
    }
  });

  it('time-of-day types are dimensions with [MIN, MAX]', () => {
    for (const t of ['TIME', 'TIME WITH TIME ZONE', 'TIMETZ']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('dimension');
      expect(allowedAggregations).toEqual(['MIN', 'MAX']);
    }
  });

  it('boolean types are dimensions with COUNT/COUNT_DISTINCT only', () => {
    for (const t of ['BOOLEAN', 'BOOL']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('dimension');
      expect(allowedAggregations).toEqual(['COUNT', 'COUNT_DISTINCT']);
    }
  });

  it('unknown/complex types fall back to dimension with COUNT only (no COUNT_DISTINCT)', () => {
    // Non-groupable types: COUNT_DISTINCT fails at run time / is rejected by the backend
    // validator, so it is not offered — only COUNT.
    for (const t of ['ARRAY', 'STRUCT', 'JSON', 'GEOGRAPHY']) {
      const { role, allowedAggregations } = resolveFieldGovernance(t);
      expect(role).toBe('dimension');
      expect(allowedAggregations).toEqual(['COUNT']);
    }
  });
});

describe('resolveFieldGovernance — explicit overrides win', () => {
  it('an explicit role overrides the type-derived default', () => {
    const { role } = resolveFieldGovernance('INTEGER', { aggregationRole: 'dimension' });
    expect(role).toBe('dimension');
  });

  it('an explicit allowedAggregations list overrides the type-derived default', () => {
    const { allowedAggregations } = resolveFieldGovernance('INTEGER', {
      allowedAggregations: ['SUM'],
    });
    expect(allowedAggregations).toEqual(['SUM']);
  });

  it('an explicit EMPTY allowedAggregations array is an override (field cannot be aggregated)', () => {
    const { allowedAggregations } = resolveFieldGovernance('INTEGER', {
      allowedAggregations: [],
    });
    expect(allowedAggregations).toEqual([]);
  });

  it('returns a fresh array — callers cannot mutate the shared default', () => {
    const a = resolveFieldGovernance('INTEGER').allowedAggregations;
    a.push('STRING_AGG');
    const b = resolveFieldGovernance('INTEGER').allowedAggregations;
    expect(b).not.toContain('STRING_AGG');
  });

  // An override may only NARROW within the type's supported set — it can never authorize a
  // function the type cannot run, mirroring the backend governance resolver.
  it('intersects an override with the type supported set — STRING_AGG on a numeric field is dropped', () => {
    expect(
      resolveFieldGovernance('INTEGER', { allowedAggregations: ['STRING_AGG'] }).allowedAggregations
    ).toEqual([]);
    expect(
      resolveFieldGovernance('NUMERIC', { allowedAggregations: ['SUM', 'P50', 'STRING_AGG'] })
        .allowedAggregations
    ).toEqual(['SUM', 'P50']);
  });

  it('drops a SUM override on a non-numeric field', () => {
    expect(
      resolveFieldGovernance('STRING', { allowedAggregations: ['SUM', 'COUNT'] })
        .allowedAggregations
    ).toEqual(['COUNT']);
  });

  it('keeps an explicit empty override as "none allowed"', () => {
    expect(
      resolveFieldGovernance('INTEGER', { allowedAggregations: [] }).allowedAggregations
    ).toEqual([]);
  });
});

describe('resolveColumnAllowedAggregations', () => {
  it('native field (no postJoinAggregations) uses type-derived defaults', () => {
    const result = resolveColumnAllowedAggregations({ type: 'INTEGER' });
    expect(result).toEqual(['SUM', 'AVG', 'MIN', 'MAX']);
  });

  it('native field with explicit allowedAggregations uses the override (not postJoinAggregations)', () => {
    const result = resolveColumnAllowedAggregations({
      type: 'INTEGER',
      allowedAggregations: ['SUM', 'AVG'],
    });
    expect(result).toEqual(['SUM', 'AVG']);
  });

  it('joined field with postJoinAggregations uses postJoinAggregations, ignoring type defaults', () => {
    // STRING default is COUNT/COUNT_DISTINCT — but postJoinAggregations restricts to COUNT only
    const result = resolveColumnAllowedAggregations({
      type: 'STRING',
      postJoinAggregations: ['COUNT'],
    });
    expect(result).toEqual(['COUNT']);
  });

  it('joined field with postJoinAggregations restricts INTEGER field to COUNT only', () => {
    // INTEGER default is SUM/AVG/MIN/MAX — postJoinAggregations overrides this
    const result = resolveColumnAllowedAggregations({
      type: 'INTEGER',
      postJoinAggregations: ['COUNT'],
    });
    expect(result).toEqual(['COUNT']);
  });

  it('joined field with empty postJoinAggregations yields empty allowed set', () => {
    const result = resolveColumnAllowedAggregations({ type: 'INTEGER', postJoinAggregations: [] });
    expect(result).toEqual([]);
  });

  it('joined field with postJoinAggregations ignores explicit allowedAggregations', () => {
    // postJoinAggregations takes precedence over type-level allowedAggregations for joined fields
    const result = resolveColumnAllowedAggregations({
      type: 'INTEGER',
      allowedAggregations: ['SUM', 'AVG'],
      postJoinAggregations: ['COUNT'],
    });
    expect(result).toEqual(['COUNT']);
  });

  it('returns a fresh array for postJoinAggregations — callers cannot mutate the input', () => {
    const a = resolveColumnAllowedAggregations({
      type: 'STRING',
      postJoinAggregations: ['COUNT'],
    });
    a.push('STRING_AGG');
    const b = resolveColumnAllowedAggregations({
      type: 'STRING',
      postJoinAggregations: ['COUNT'],
    });
    expect(b).not.toContain('STRING_AGG');
    expect(b).toEqual(['COUNT']);
  });
});

describe('supportedAggregationsForType — the full menu a field type permits', () => {
  it('number supports SUM/AVG/MIN/MAX/ANY_VALUE + percentiles (no COUNT/COUNT_DISTINCT/STRING_AGG)', () => {
    expect(supportedAggregationsForType('INTEGER')).toEqual([
      'SUM',
      'AVG',
      'MIN',
      'MAX',
      'ANY_VALUE',
      'P25',
      'P50',
      'P75',
      'P95',
    ]);
  });

  it('date and string support MIN/MAX/ANY_VALUE/COUNT/COUNT_DISTINCT/STRING_AGG (no SUM/percentiles)', () => {
    const expected = ['MIN', 'MAX', 'ANY_VALUE', 'COUNT', 'COUNT_DISTINCT', 'STRING_AGG'];
    expect(supportedAggregationsForType('DATE')).toEqual(expected);
    expect(supportedAggregationsForType('STRING')).toEqual(expected);
    for (const t of ['DATE', 'STRING']) {
      expect(supportedAggregationsForType(t)).not.toContain('P50');
      expect(supportedAggregationsForType(t)).not.toContain('SUM');
    }
  });

  it('boolean supports COUNT/COUNT_DISTINCT/ANY_VALUE/BOOL_OR/BOOL_AND, defaults stay COUNT/COUNT_DISTINCT', () => {
    expect(supportedAggregationsForType('BOOLEAN')).toEqual([
      'COUNT',
      'COUNT_DISTINCT',
      'ANY_VALUE',
      'BOOL_OR',
      'BOOL_AND',
    ]);
    expect(resolveFieldGovernance('BOOLEAN').allowedAggregations).toEqual([
      'COUNT',
      'COUNT_DISTINCT',
    ]);
    expect(supportedAggregationsForType('INTEGER')).not.toContain('BOOL_OR');
  });

  it('BOOL_OR / BOOL_AND keep the raw type', () => {
    expect(effectiveAggregationType('BOOLEAN', 'BOOL_OR')).toBe('BOOLEAN');
    expect(effectiveAggregationType('BOOLEAN', 'BOOL_AND')).toBe('BOOLEAN');
  });

  // `other` (non-groupable) excludes COUNT_DISTINCT — only COUNT/ANY_VALUE.
  it('unknown / other supports COUNT/ANY_VALUE only', () => {
    expect(supportedAggregationsForType('JSON')).toEqual(['COUNT', 'ANY_VALUE']);
  });

  it('every default is a subset of the supported set', () => {
    for (const t of ['INTEGER', 'STRING', 'DATE', 'TIME', 'BOOLEAN', 'JSON']) {
      const supported = new Set(supportedAggregationsForType(t));
      for (const fn of resolveFieldGovernance(t).allowedAggregations) {
        expect(supported.has(fn)).toBe(true);
      }
    }
  });
});

describe('effectiveAggregationType — mirrors backend computeEffectiveType CATEGORY semantics', () => {
  it('returns the raw type unchanged when no dedup function is set', () => {
    expect(effectiveAggregationType('STRING', undefined)).toBe('STRING');
  });

  it('COUNT / COUNT_DISTINCT widen to an integer type regardless of raw type', () => {
    expect(effectiveAggregationType('STRING', 'COUNT')).toBe('INTEGER');
    expect(effectiveAggregationType('STRING', 'COUNT_DISTINCT')).toBe('INTEGER');
    expect(effectiveAggregationType('DATE', 'COUNT_DISTINCT')).toBe('INTEGER');
  });

  it('STRING_AGG widens to a string type', () => {
    expect(effectiveAggregationType('DATE', 'STRING_AGG')).toBe('STRING');
    expect(effectiveAggregationType('INTEGER', 'STRING_AGG')).toBe('STRING');
  });

  it('AVG and percentiles widen to a float type', () => {
    for (const fn of ['AVG', 'P25', 'P50', 'P75', 'P95'] as const) {
      expect(effectiveAggregationType('INTEGER', fn)).toBe('FLOAT');
    }
  });

  it('SUM / MIN / MAX / ANY_VALUE preserve the raw type', () => {
    for (const fn of ['SUM', 'MIN', 'MAX', 'ANY_VALUE'] as const) {
      expect(effectiveAggregationType('INTEGER', fn)).toBe('INTEGER');
      expect(effectiveAggregationType('STRING', fn)).toBe('STRING');
    }
  });

  it('the returned type strings are recognized by the web numeric/string type helpers', () => {
    expect(isNumberType(effectiveAggregationType('STRING', 'COUNT_DISTINCT'))).toBe(true);
    expect(isNumberType(effectiveAggregationType('INTEGER', 'AVG'))).toBe(true);
    expect(isStringType(effectiveAggregationType('DATE', 'STRING_AGG'))).toBe(true);
  });

  it('an effective INTEGER type offers arithmetic aggregations (the #6733 scenario)', () => {
    const effective = effectiveAggregationType('STRING', 'COUNT_DISTINCT');
    expect(supportedAggregationsForType(effective)).toEqual(
      expect.arrayContaining(['SUM', 'AVG', 'MIN', 'MAX'])
    );
  });
});

describe('sameAggregationCategory — whether two effective types share an aggregation category', () => {
  it('is true for two effective types in the same category (INTEGER and FLOAT are both numeric)', () => {
    expect(sameAggregationCategory('INTEGER', 'FLOAT')).toBe(true);
  });

  it('is false across categories (numeric vs string)', () => {
    expect(sameAggregationCategory('INTEGER', 'STRING')).toBe(false);
  });

  it('treats date and time as distinct categories', () => {
    expect(sameAggregationCategory('DATE', 'TIME')).toBe(false);
  });

  it('is true for two string types', () => {
    expect(sameAggregationCategory('STRING', 'VARCHAR')).toBe(true);
  });
});

describe('pickAutoAggregation', () => {
  it('prefers SUM for a numeric field', () => {
    expect(pickAutoAggregation('FLOAT', ['AVG', 'MAX', 'SUM'])).toBe('SUM');
  });

  it('falls to the next priority when SUM is not allowed', () => {
    expect(pickAutoAggregation('FLOAT', ['MAX', 'AVG'])).toBe('AVG');
  });

  it('returns undefined when the analyst allowed nothing', () => {
    expect(pickAutoAggregation('FLOAT', [])).toBeUndefined();
  });

  it('returns undefined for a category that is never auto-aggregated', () => {
    expect(pickAutoAggregation('BOOL', ['COUNT', 'COUNT_DISTINCT'])).toBeUndefined();
  });

  it('ignores an allowed function outside the priority list', () => {
    expect(pickAutoAggregation('INTEGER', ['P50'])).toBeUndefined();
  });
});
