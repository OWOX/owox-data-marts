import { describe, expect, it } from 'vitest';
import {
  connectorSetupProperties,
  changedListFields,
  countListValues,
} from './connector-setup-analytics';
import type { ConnectorListItem } from './types/connector';

const custom = {
  name: 'Acme',
  displayName: 'Acme',
  description: '',
  logoBase64: null,
  docUrl: null,
  isCustom: true,
  id: 'c1',
  version: 5,
} as ConnectorListItem;

describe('connectorSetupProperties', () => {
  // The connector's own `version` is its active version; the Data Mart may be pinned elsewhere.
  it('names the version the Data Mart is saved with', () => {
    expect(connectorSetupProperties(custom, 3)).toEqual({
      isCustom: true,
      connectorId: 'c1',
      connectorVersion: 3,
      versionPinned: true,
      details: JSON.stringify({
        isCustom: true,
        connectorId: 'c1',
        connectorVersion: 3,
        versionPinned: true,
      }),
    });
  });

  it('names the active version for a Data Mart that follows it', () => {
    expect(connectorSetupProperties(custom, undefined)).toMatchObject({
      isCustom: true,
      connectorId: 'c1',
      connectorVersion: 5,
      versionPinned: false,
    });
  });

  // GTM keeps the last value pushed for a key a push leaves out.
  it('sends explicit nulls for a bundled connector', () => {
    expect(connectorSetupProperties({ ...custom, isCustom: false }, undefined)).toMatchObject({
      isCustom: false,
      connectorId: null,
      connectorVersion: null,
      versionPinned: null,
    });
  });
});

describe('countListValues', () => {
  const options = [{ value: '123' }, { value: '456' }];

  it('sorts values into picked, typed and auto', () => {
    expect(countListValues('123,456,999', options, undefined, '456', true)).toEqual({
      picked: 1,
      typed: 1,
      auto: 1,
    });
  });

  it('matches options by the field parse rule', () => {
    expect(countListValues('1-2-3', options, { strip: '-' }, undefined, true)).toEqual({
      picked: 1,
      typed: 0,
      auto: 0,
    });
  });

  it('counts the value of a field that is not MULTIPLE as one value', () => {
    const named = [{ value: 'Sales, EU' }];
    expect(countListValues('Sales, EU', named, undefined, undefined, false)).toEqual({
      picked: 1,
      typed: 0,
      auto: 0,
    });
    expect(countListValues('Sales, EU', named, undefined, 'Sales, EU', false).auto).toBe(1);
  });

  it('counts nothing for an empty value', () => {
    expect(countListValues(undefined, options, undefined, undefined, true)).toEqual({
      picked: 0,
      typed: 0,
      auto: 0,
    });
  });
});

describe('changedListFields', () => {
  const multiple = [{ name: 'Ids', multiple: true }];
  const changed = (current: string, opened: string, fields = multiple) =>
    changedListFields(fields, { Ids: current }, { Ids: opened });

  it.each([
    ['1;2', '1,2'],
    ['2,1', '1,2'],
    ['1, 2 ', '1,2'],
  ])('does not count %s against %s as a change of a MULTIPLE field', (current, opened) => {
    expect(changed(current, opened)).toEqual([]);
  });

  it('counts an added, removed or first value as a change', () => {
    expect(changed('1,2,3', '1,2')).toEqual(['Ids']);
    expect(changed('1', '1,2')).toEqual(['Ids']);
    expect(changed('1', '')).toEqual(['Ids']);
  });

  it('compares a single field as trimmed text', () => {
    const single = [{ name: 'Ids', multiple: false }];
    expect(changed(' 1 ', '1', single)).toEqual([]);
    expect(changed('2', '1', single)).toEqual(['Ids']);
  });
});
