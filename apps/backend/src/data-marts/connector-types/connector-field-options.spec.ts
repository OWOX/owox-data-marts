import { ConnectorFieldOptions, normalizeFieldOptionsResult } from './connector-field-options';

describe('ConnectorFieldOptions', () => {
  it('keeps string fills', () => {
    const parsed = ConnectorFieldOptions.parse([
      { value: '1', label: 'One', fills: { LoginCustomerId: '9' } },
    ]);
    expect(parsed[0].fills).toEqual({ LoginCustomerId: '9' });
  });

  it('refuses a non-string fills value', () => {
    expect(() =>
      ConnectorFieldOptions.parse([{ value: '1', label: 'One', fills: { LoginCustomerId: 9 } }])
    ).toThrow();
  });

  it('parses an option without fills', () => {
    const parsed = ConnectorFieldOptions.parse([{ value: '1', label: 'One' }]);
    expect(parsed[0]).not.toHaveProperty('fills');
  });
});

describe('normalizeFieldOptionsResult', () => {
  const options = [{ value: 'a', label: 'A' }];

  it('wraps a plain array as not truncated', () => {
    expect(normalizeFieldOptionsResult(options)).toEqual({ options, truncated: false });
  });

  it('reads an object result and drops the dropped count', () => {
    expect(normalizeFieldOptionsResult({ options, truncated: true, dropped: 3 })).toEqual({
      options,
      truncated: true,
    });
  });

  it('treats a missing truncated flag as false', () => {
    expect(normalizeFieldOptionsResult({ options })).toEqual({ options, truncated: false });
  });

  it('refuses an invalid option', () => {
    expect(() => normalizeFieldOptionsResult([{ value: 1 }])).toThrow();
  });
});
