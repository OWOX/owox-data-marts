import { describe, expect, it } from 'vitest';
import type { ConnectorFieldOptionsState } from '../../../../shared/model/hooks/useConnectorFieldOptions';
import {
  applyFillIns,
  fillInHints,
  forgetFillIn,
  mixedFills,
  type FillInList,
  type FillIns,
} from './connector-fill-ins';

const state = (
  options: ConnectorFieldOptionsState['options'],
  extra: Partial<ConnectorFieldOptionsState> = {}
): ConnectorFieldOptionsState => ({
  status: 'loaded',
  options,
  truncated: false,
  error: null,
  errorKind: null,
  loadedKey: 'k1',
  reload: () => undefined,
  ...extra,
});

const one = [{ value: '111', label: 'Shop EU' }];
const two = [...one, { value: '222', label: 'Shop US' }];

const list = (extra: Partial<FillInList> = {}): FillInList => ({
  name: 'CustomerId',
  required: true,
  multiple: true,
  noun: 'customer',
  key: 'k1',
  state: state(one),
  ...extra,
});

describe('applyFillIns', () => {
  it('fills in the one option of a required empty field, with a hint', () => {
    const result = applyFillIns({ CustomerId: '' }, {}, [list()]);

    expect(result.configuration).toEqual({ CustomerId: '111' });
    expect(result.fillIns).toEqual({
      CustomerId: { key: 'k1', value: '111', hint: 'Only customer available.' },
    });
    expect(fillInHints(result.configuration, result.fillIns)).toEqual({
      CustomerId: 'Only customer available.',
    });
  });

  it('does not fill in an optional field or a list of more options', () => {
    const configuration = {};
    for (const field of [list({ required: false }), list({ state: state(two) })]) {
      expect(applyFillIns(configuration, {}, [field]).configuration).toBe(configuration);
    }
  });

  it('never replaces a typed or saved value', () => {
    const configuration = { CustomerId: '999' };

    const result = applyFillIns(configuration, {}, [list()]);

    expect(result.configuration).toBe(configuration);
    expect(fillInHints(result.configuration, result.fillIns)).toEqual({});
  });

  it('fills in only from a loaded list of the current dependency key', () => {
    const configuration = {};
    for (const listState of [
      // The hook keeps the old options while a new list loads.
      state(one, { status: 'loading' }),
      state(one, { loadedKey: 'k0' }),
      state([], { status: 'error', loadedKey: null }),
      undefined,
    ]) {
      const result = applyFillIns(configuration, {}, [list({ state: listState })]);
      expect(result.configuration).toBe(configuration);
      expect(result.fillIns).toEqual({});
    }
  });

  it('returns the same objects when nothing changes', () => {
    const filled = applyFillIns({}, {}, [list()]);

    const again = applyFillIns(filled.configuration, filled.fillIns, [list()]);

    expect(again.configuration).toBe(filled.configuration);
    expect(again.fillIns).toBe(filled.fillIns);
  });

  it('fills in once per list, so a value the member clears stays empty', () => {
    const filled = applyFillIns({}, {}, [list()]);
    const fillIns = forgetFillIn(filled.fillIns, 'CustomerId');

    const result = applyFillIns({ CustomerId: '' }, fillIns, [list()]);

    expect(result.configuration).toEqual({ CustomerId: '' });
    expect(fillInHints(result.configuration, result.fillIns)).toEqual({});
  });

  it('clears the fill-in of a field when its dependency key changes', () => {
    const filled = applyFillIns({ Region: 'eu' }, {}, [list()]);

    // The old list is still shown while the new one loads.
    const result = applyFillIns(filled.configuration, filled.fillIns, [list({ key: 'k2' })]);

    expect(result.configuration).toEqual({ Region: 'eu' });
    expect(result.fillIns).toEqual({});
  });

  it('fills in again from the list of the new dependency key', () => {
    const filled = applyFillIns({}, {}, [list()]);
    const cleared = applyFillIns(filled.configuration, filled.fillIns, [list({ key: 'k2' })]);

    const result = applyFillIns(cleared.configuration, cleared.fillIns, [
      list({ key: 'k2', state: state([{ value: '333', label: 'Shop UK' }], { loadedKey: 'k2' }) }),
    ]);

    expect(result.configuration).toEqual({ CustomerId: '333' });
  });

  it('keeps a value the member changed when the dependency key changes', () => {
    const filled = applyFillIns({}, {}, [list()]);
    const fillIns = forgetFillIn(filled.fillIns, 'CustomerId');

    const result = applyFillIns({ CustomerId: '111' }, fillIns, [list({ key: 'k2' })]);

    expect(result.configuration).toEqual({ CustomerId: '111' });
  });

  it('leaves the fill-ins of other fields alone', () => {
    const fillIns: FillIns = {
      Project: { key: 'p1', value: 'p', hint: 'Only project available.' },
    };

    const result = applyFillIns({ Project: 'p' }, fillIns, [list({ key: 'k2' })]);

    expect(result.fillIns.Project).toBe(fillIns.Project);
    expect(fillInHints(result.configuration, result.fillIns)).toEqual({
      Project: 'Only project available.',
    });
  });
});

describe('applyFillIns: fills of picked options', () => {
  const customers = [
    { value: '111', label: 'Shop EU (manager: 900)', fills: { LoginCustomerId: '900' } },
    { value: '222', label: 'Shop US (manager: 901)', fills: { LoginCustomerId: '901' } },
    { value: '333', label: 'Shop UK' },
  ];
  const ads = (extra: Partial<FillInList> = {}) =>
    list({ state: state(customers), parse: { strip: '-' }, ...extra });
  const pick = (from: ReturnType<typeof applyFillIns>, CustomerId: string) =>
    applyFillIns({ ...from.configuration, CustomerId }, from.fillIns, [ads()]);

  it('fills in an empty target from the picked option, without a hint', () => {
    const result = applyFillIns({ CustomerId: '111-' }, {}, [ads()]);

    expect(result.configuration).toEqual({ CustomerId: '111-', LoginCustomerId: '900' });
    expect(fillInHints(result.configuration, result.fillIns)).toEqual({});
  });

  it('never replaces a typed target', () => {
    const configuration = { CustomerId: '111', LoginCustomerId: '777' };

    expect(applyFillIns(configuration, {}, [ads()]).configuration).toBe(configuration);
  });

  it('follows the first picked value, and keeps the same object while it stays', () => {
    const filled = applyFillIns({ CustomerId: '111' }, {}, [ads()]);

    const configuration = { ...filled.configuration, CustomerId: '111,222' };
    const added = applyFillIns(configuration, filled.fillIns, [ads()]);
    expect(added.configuration).toBe(configuration);
    expect(added.configuration.LoginCustomerId).toBe('900');

    expect(pick(added, '222').configuration).toEqual({
      CustomerId: '222',
      LoginCustomerId: '901',
    });
  });

  it('clears a filled target when the picked values no longer carry it', () => {
    const filled = applyFillIns({ CustomerId: '111' }, {}, [ads()]);
    expect(filled.configuration.LoginCustomerId).toBe('900');

    expect(pick(filled, '333').configuration).toEqual({ CustomerId: '333' });
    expect(pick(filled, '').configuration).toEqual({ CustomerId: '' });
  });

  it('keeps a target the member changed', () => {
    const filled = applyFillIns({ CustomerId: '111' }, {}, [ads()]);
    const fillIns = forgetFillIn(filled.fillIns, 'LoginCustomerId');

    const result = applyFillIns({ CustomerId: '333', LoginCustomerId: '900' }, fillIns, [ads()]);

    expect(result.configuration).toEqual({ CustomerId: '333', LoginCustomerId: '900' });
  });

  it('clears a target the form filled on a dependency change, and the old list fills nothing', () => {
    const filled = applyFillIns({ CustomerId: '111' }, {}, [ads()]);
    expect(filled.configuration.LoginCustomerId).toBe('900');

    // The old list is still shown while the list of the new Credential loads.
    const result = applyFillIns(filled.configuration, filled.fillIns, [ads({ key: 'k2' })]);
    expect(result.configuration).toEqual({ CustomerId: '111' });

    const failed = state([], { status: 'error', error: 'Failed', loadedKey: null });
    expect(
      applyFillIns(filled.configuration, filled.fillIns, [ads({ key: 'k2', state: failed })])
        .configuration
    ).toEqual({ CustomerId: '111' });
  });

  it('keeps an adopted saved target on a dependency change until the list of the new key loads', () => {
    const opened = applyFillIns({ CustomerId: '111', LoginCustomerId: '900' }, {}, [ads()]);

    // The old list is still shown while the list of the new Credential loads.
    const old = ads({ key: 'k2' });
    const waiting = applyFillIns(opened.configuration, opened.fillIns, [old]);
    expect(waiting.configuration).toEqual({ CustomerId: '111', LoginCustomerId: '900' });
    const repicked = { ...waiting.configuration, CustomerId: '222' };
    expect(applyFillIns(repicked, waiting.fillIns, [old]).configuration).toBe(repicked);

    const loaded = (options: typeof customers) =>
      applyFillIns(waiting.configuration, waiting.fillIns, [
        ads({ key: 'k2', state: state(options, { loadedKey: 'k2' }) }),
      ]).configuration;
    expect(loaded(customers)).toEqual({ CustomerId: '111', LoginCustomerId: '900' });
    const direct = customers.map(({ value, label }) => ({ value, label }));
    expect(loaded(direct)).toEqual({ CustomerId: '111' });
  });

  it('keeps a saved target after a Credential change when the new list fails', () => {
    const opened = applyFillIns({ CustomerId: '111', LoginCustomerId: '900' }, {}, [ads()]);
    const failed = state([], { status: 'error', error: 'Failed', loadedKey: null });

    const result = applyFillIns(opened.configuration, opened.fillIns, [
      ads({ key: 'k2', state: failed }),
    ]);

    expect(result.configuration).toEqual({ CustomerId: '111', LoginCustomerId: '900' });
  });

  it('fills from the whole value of a field that is not MULTIPLE', () => {
    const named = [{ value: 'Sales, EU', label: 'Sales, EU', fills: { LoginCustomerId: '900' } }];

    const result = applyFillIns({ CustomerId: 'Sales, EU' }, {}, [
      ads({ multiple: false, state: state(named) }),
    ]);

    expect(result.configuration).toEqual({ CustomerId: 'Sales, EU', LoginCustomerId: '900' });
  });

  it('takes a saved target that holds the value of the picks, so it follows the picks', () => {
    const saved = { CustomerId: '111', LoginCustomerId: '900' };
    const opened = applyFillIns(saved, {}, [ads()]);
    expect(opened.configuration).toBe(saved);

    expect(pick(opened, '222').configuration).toEqual({
      CustomerId: '222',
      LoginCustomerId: '901',
    });
    expect(pick(opened, '333').configuration).toEqual({ CustomerId: '333' });
  });

  it('never changes a saved target that differs from the value of the picks', () => {
    const opened = applyFillIns({ CustomerId: '111', LoginCustomerId: '777' }, {}, [ads()]);

    for (const picked of ['222', '333', '']) {
      expect(pick(opened, picked).configuration.LoginCustomerId).toBe('777');
    }
  });

  it('takes a saved target that matches by its own parse rule, then follows and clears', () => {
    const managers = [
      { value: '111', label: 'Shop EU', fills: { LoginCustomerId: '9000000000' } },
      { value: '222', label: 'Shop US', fills: { LoginCustomerId: '9010000000' } },
      { value: '333', label: 'Shop UK' },
    ];
    const lists = [ads({ state: state(managers) })];
    const parses = { LoginCustomerId: { strip: '-' } };
    const reopen = (LoginCustomerId: string) =>
      applyFillIns({ CustomerId: '111', LoginCustomerId }, {}, lists, parses);
    const pickFrom = (from: ReturnType<typeof applyFillIns>, CustomerId: string) =>
      applyFillIns({ ...from.configuration, CustomerId }, from.fillIns, lists, parses).configuration
        .LoginCustomerId;

    const opened = reopen('900-000-0000');
    expect(opened.configuration.LoginCustomerId).toBe('900-000-0000');
    expect(pickFrom(opened, '222')).toBe('9010000000');
    expect(pickFrom(opened, '333')).toBeUndefined();

    const differs = reopen('900-000-0001');
    for (const picked of ['222', '333', '']) {
      expect(pickFrom(differs, picked)).toBe('900-000-0001');
    }
  });

  it('lets a saved Microsoft customer follow the first picked account', () => {
    const accounts = [
      { value: '1', label: 'Alpha (customer: 10)', fills: { CustomerID: '10' } },
      { value: '3', label: 'Gamma (customer: 20)', fills: { CustomerID: '20' } },
    ];
    const microsoft = list({ name: 'AccountIDs', state: state(accounts) });
    const opened = applyFillIns({ AccountIDs: '1', CustomerID: '10' }, {}, [microsoft]);

    const result = applyFillIns({ ...opened.configuration, AccountIDs: '3,1' }, opened.fillIns, [
      microsoft,
    ]);

    expect(result.configuration).toEqual({ AccountIDs: '3,1', CustomerID: '20' });
  });

  it('keeps an adopted target while a pick is not in the list', () => {
    const opened = applyFillIns({ CustomerId: '111,444', LoginCustomerId: '900' }, {}, [ads()]);

    // 444 is not in the list, so it may need the saved manager.
    expect(pick(opened, '444').configuration).toEqual({
      CustomerId: '444',
      LoginCustomerId: '900',
    });
    // Once every pick is listed and none fills the target, it is cleared as before.
    expect(pick(opened, '333').configuration).toEqual({ CustomerId: '333' });
  });

  it('clears an adopted target on a cut list once every pick is listed', () => {
    const cut = ads({ state: state(customers, { truncated: true }) });
    const opened = applyFillIns({ CustomerId: '111', LoginCustomerId: '900' }, {}, [cut]);

    const result = applyFillIns({ ...opened.configuration, CustomerId: '333' }, opened.fillIns, [
      cut,
    ]);

    // 333 is listed with no manager, so the cut does not hide what it fills.
    expect(result.configuration).toEqual({ CustomerId: '333' });
  });

  it('keeps an adopted target when the list of a new Credential does not hold the pick', () => {
    const opened = applyFillIns({ CustomerId: '111', LoginCustomerId: '900' }, {}, [ads()]);
    const others = customers.filter(({ value }) => value !== '111');

    const result = applyFillIns(opened.configuration, opened.fillIns, [
      ads({ key: 'k2', state: state(others, { loadedKey: 'k2' }) }),
    ]);

    expect(result.configuration).toEqual({ CustomerId: '111', LoginCustomerId: '900' });
  });

  it('keeps a filled target while the list reloads for the same key', () => {
    const filled = applyFillIns({ CustomerId: '111' }, {}, [ads()]);

    const result = applyFillIns(filled.configuration, filled.fillIns, [
      ads({ state: state(customers, { status: 'loading' }) }),
    ]);

    expect(result.configuration).toBe(filled.configuration);
    expect(result.fillIns).toBe(filled.fillIns);
  });
});

describe('mixedFills', () => {
  const accounts = [
    { value: '1', label: 'Alpha (customer: 10)', fills: { CustomerID: '10' } },
    { value: '2', label: 'Beta (customer: 10)', fills: { CustomerID: '10' } },
    { value: '3', label: 'Gamma (customer: 20)', fills: { CustomerID: '20' } },
  ];
  const microsoft = (extra: Partial<FillInList> = {}) =>
    list({ name: 'AccountIDs', state: state(accounts), ...extra });

  it('names the target that the picked options fill with different values', () => {
    expect(mixedFills({ AccountIDs: '1,3' }, [microsoft()])).toEqual({ AccountIDs: 'CustomerID' });
  });

  it('is empty for options of one value, and for a list of an old dependency key', () => {
    expect(mixedFills({ AccountIDs: '1,2' }, [microsoft()])).toEqual({});
    expect(mixedFills({ AccountIDs: '1,3' }, [microsoft({ key: 'k2' })])).toEqual({});
  });

  it('counts a picked option without the fill as another value when a pick fills the target', () => {
    const customers = [
      { value: '111', label: 'Shop EU (manager: 900)', fills: { LoginCustomerId: '900' } },
      { value: '333', label: 'Shop UK' },
    ];
    const ads = list({ state: state(customers) });

    expect(mixedFills({ CustomerId: '333,111' }, [ads])).toEqual({ CustomerId: 'LoginCustomerId' });
    expect(mixedFills({ CustomerId: '333' }, [ads])).toEqual({});
    // A value the list does not hold may fill the target or not, so it does not count.
    expect(mixedFills({ CustomerId: '111,999' }, [ads])).toEqual({});
  });
});

describe('forgetFillIn', () => {
  it('drops the value and the hint once the member changes the field', () => {
    const filled = applyFillIns({}, {}, [list()]);

    const fillIns = forgetFillIn(filled.fillIns, 'CustomerId');

    expect(fillIns).toEqual({ CustomerId: { key: 'k1' } });
    expect(fillInHints({ CustomerId: '111' }, fillIns)).toEqual({});
  });

  it('returns the same object for a field the form did not fill in', () => {
    const fillIns: FillIns = { CustomerId: { key: 'k1' } };

    expect(forgetFillIn(fillIns, 'CustomerId')).toBe(fillIns);
    expect(forgetFillIn(fillIns, 'Region')).toBe(fillIns);
  });
});

describe('fillInHints', () => {
  it('shows a hint only while the field holds the value the form wrote', () => {
    const filled = applyFillIns({}, {}, [list()]);

    expect(fillInHints({ CustomerId: '222' }, filled.fillIns)).toEqual({});
  });
});
