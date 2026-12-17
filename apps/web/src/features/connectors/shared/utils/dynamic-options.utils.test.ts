import { describe, expect, it } from 'vitest';
import {
  areDynamicOptionDependenciesReady,
  findListOption,
  getDynamicOptionsDependencyKey,
  hasDynamicOptions,
  isMultipleField,
  listNouns,
  listWaitsForCredential,
  sameListValue,
  splitListValue,
} from './dynamic-options.utils';

describe('dynamic options utils', () => {
  it('detects the DYNAMIC_OPTIONS attribute', () => {
    expect(hasDynamicOptions({ name: 'SheetName', attributes: ['DYNAMIC_OPTIONS'] })).toBe(true);
    expect(hasDynamicOptions({ name: 'SheetName', attributes: ['ADVANCED'] })).toBe(false);
    expect(hasDynamicOptions({ name: 'SheetName' })).toBe(false);
  });

  it('is ready only when every dependency carries a value', () => {
    const dependsOn = ['AuthType', 'SpreadsheetId'];

    expect(areDynamicOptionDependenciesReady({}, dependsOn)).toBe(false);
    expect(areDynamicOptionDependenciesReady({ SpreadsheetId: 'sheet-1' }, dependsOn)).toBe(false);
    expect(
      areDynamicOptionDependenciesReady(
        { AuthType: { oauth2: {} }, SpreadsheetId: 'sheet-1' },
        dependsOn
      )
    ).toBe(false);
    expect(
      areDynamicOptionDependenciesReady(
        { AuthType: { oauth2: { _source_credential_id: 'cred-1' } }, SpreadsheetId: '   ' },
        dependsOn
      )
    ).toBe(false);
    expect(
      areDynamicOptionDependenciesReady(
        { AuthType: { oauth2: { _source_credential_id: 'cred-1' } }, SpreadsheetId: 'sheet-1' },
        dependsOn
      )
    ).toBe(true);
    expect(
      areDynamicOptionDependenciesReady(
        {
          AuthType: { service_account: { ServiceAccountKey: '**********' } },
          SpreadsheetId: 'https://docs.google.com/spreadsheets/d/sheet-1/edit',
        },
        dependsOn
      )
    ).toBe(true);
  });

  it('treats a field without dependencies as always ready', () => {
    expect(areDynamicOptionDependenciesReady({}, undefined)).toBe(true);
    expect(areDynamicOptionDependenciesReady({}, [])).toBe(true);
  });

  it('changes the dependency key only when a dependency changes', () => {
    const dependsOn = ['SpreadsheetId'];
    const base = getDynamicOptionsDependencyKey({ SpreadsheetId: 'a', HeaderRow: 1 }, dependsOn);

    expect(getDynamicOptionsDependencyKey({ SpreadsheetId: 'a', HeaderRow: 5 }, dependsOn)).toBe(
      base
    );
    expect(
      getDynamicOptionsDependencyKey({ SpreadsheetId: 'b', HeaderRow: 1 }, dependsOn)
    ).not.toBe(base);
  });

  it('detects the MULTIPLE attribute', () => {
    expect(isMultipleField({ name: 'Ids', attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'] })).toBe(
      true
    );
    expect(isMultipleField({ name: 'SheetName', attributes: ['DYNAMIC_OPTIONS'] })).toBe(false);
  });

  it('waits for a picked Credential when the rules ask for one', () => {
    const rules = { needsCredential: true };

    expect(areDynamicOptionDependenciesReady({}, undefined, rules)).toBe(false);
    expect(areDynamicOptionDependenciesReady({ _credential_id: 'cred-1' }, undefined, rules)).toBe(
      true
    );
    expect(areDynamicOptionDependenciesReady({}, undefined, { needsCredential: false })).toBe(true);
  });

  it('waits only for the required dependencies', () => {
    const dependsOn = ['Region', 'Filter'];
    const rules = { required: ['Region'] };

    expect(areDynamicOptionDependenciesReady({ Filter: 'x' }, dependsOn, rules)).toBe(false);
    expect(areDynamicOptionDependenciesReady({ Region: 'eu' }, dependsOn, rules)).toBe(true);
  });

  it('waits for a Credential when the form shows one, and on an old key only a bundled single list loads', () => {
    const shown = { showsCredential: true, onOldKey: false, isCustom: false, multiple: false };

    expect(listWaitsForCredential(shown)).toBe(true);
    expect(listWaitsForCredential({ ...shown, showsCredential: false })).toBe(false);
    expect(listWaitsForCredential({ ...shown, onOldKey: true })).toBe(false);
    expect(listWaitsForCredential({ ...shown, onOldKey: true, multiple: true })).toBe(true);
    expect(listWaitsForCredential({ ...shown, onOldKey: true, isCustom: true })).toBe(true);
  });

  it('changes the dependency key with any dependency and with the version', () => {
    const dependsOn = ['Region', 'Filter'];
    const base = getDynamicOptionsDependencyKey({ Region: 'eu' }, dependsOn, 2);

    expect(getDynamicOptionsDependencyKey({ Region: 'eu', Filter: 'x' }, dependsOn, 2)).not.toBe(
      base
    );
    expect(getDynamicOptionsDependencyKey({ Region: 'eu' }, dependsOn, 3)).not.toBe(base);
    expect(getDynamicOptionsDependencyKey({ Region: 'eu', Other: 1 }, dependsOn, 2)).toBe(base);
  });

  it('compares a stored value with a list value by the field parse rule', () => {
    expect(sameListValue('123-456-7890', '1234567890', { strip: '-' })).toBe(true);
    expect(sameListValue('1234567890', '123-456-7890', { strip: '-' })).toBe(true);
    const linkedIn = { prefix: 'urn:li:sponsoredAccount:' };
    expect(sameListValue('urn:li:sponsoredAccount:5', '5', linkedIn)).toBe(true);
    expect(sameListValue('5', 'urn:li:sponsoredAccount:5', linkedIn)).toBe(true);
    expect(sameListValue('urn:li:sponsoredAccount:5', '6', linkedIn)).toBe(false);
    // Facebook has no rule, so act_5 is another value.
    expect(sameListValue('act_5', '5')).toBe(false);
    expect(sameListValue('5', '5')).toBe(true);
  });

  it('finds the option of a stored value by the parse rule', () => {
    const options = [
      { value: '1234567890', label: 'Main' },
      { value: '42', label: 'Other' },
    ];

    expect(findListOption(options, '123-456-7890', { strip: '-' })?.label).toBe('Main');
    expect(findListOption(options, '123-456-7890')).toBeUndefined();
  });

  it('splits a list value on commas and semicolons, as the connectors do', () => {
    expect(splitListValue('1, 2,,3 ')).toEqual(['1', '2', '3']);
    expect(splitListValue('1,1')).toEqual(['1']);
    expect(splitListValue('a;b')).toEqual(['a', 'b']);
    expect(splitListValue('1, 2;3')).toEqual(['1', '2', '3']);
    expect(splitListValue('')).toEqual([]);
  });

  it('keeps the value of a field that is not MULTIPLE as one value', () => {
    expect(splitListValue('Sales, EU; 2', false)).toEqual(['Sales, EU; 2']);
    expect(splitListValue(' 1 ', false)).toEqual(['1']);
    expect(splitListValue(' ', false)).toEqual([]);
  });

  it('names the values of a list by field, and a custom connector always by option', () => {
    expect(listNouns({ name: 'AccountIDs' }, false)).toEqual({ one: 'account', many: 'accounts' });
    expect(listNouns({ name: 'AccountURNs' }, false).one).toBe('account');
    expect(listNouns({ name: 'AdvertiserIDs' }, false).one).toBe('advertiser');
    expect(listNouns({ name: 'CustomerId' }, false).one).toBe('customer');
    expect(listNouns({ name: 'OrganizationURNs' }, false).one).toBe('organization');
    expect(listNouns({ name: 'SpreadsheetId' }, false).many).toBe('spreadsheets');
    expect(listNouns({ name: 'SheetName' }, false).many).toBe('sheets');
    expect(listNouns({ name: 'AccountIDs' }, true)).toEqual({ one: 'option', many: 'options' });
    expect(listNouns({ name: 'Region', title: 'Region' }, false).many).toBe('regions');
  });
});
