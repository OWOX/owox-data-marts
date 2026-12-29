import { getBrowserTimezone } from '../../data-marts/scheduled-triggers/utils/schedule-utils';
import { act, renderHook } from '@testing-library/react';
import { AxiosError } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { dataStorageApiService } from '../../data-storage/shared/api/data-storage-api.service';
import type { QuickSetupApi } from './api';
import { resumeStep } from './resume';
import { DataMartGoneError, SourceInvalidError, StorageNotReadyError, runStart } from './start';
import type { StartStep } from './start';
import { useQuickSetupState } from './state';
import type { QuickSetupGoal, QuickSetupState } from './types';

const KEY = 'owox.quick-setup.v1:p1:u1';
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? '{}') as QuickSetupState;
const http = (status: number) =>
  new AxiosError('x', 'E', undefined, undefined, { status } as never);

type Row = Record<string, unknown> & { id: string };

const DAILY = { cron: '0 9 * * *', timezone: 'Europe/Kyiv', enabled: true };

const connectorGoal: QuickSetupGoal = {
  sourceKind: 'connector',
  storageId: 'st1',
  destinationKinds: ['google-sheets', 'email', 'looker-studio'],
  recipients: ['me@x.com'],
  schedules: [DAILY],
};
const sqlGoal: QuickSetupGoal = {
  sourceKind: 'sql',
  storageId: 'st1',
  destinationKinds: ['google-sheets', 'slack', 'excel'],
  channelAddresses: { slack: 's@slack.com' },
  schedules: [DAILY],
};

function server(status: 'DRAFT' | 'PUBLISHED' = 'DRAFT') {
  const db = {
    dm: { id: 'dm1', title: 'Ads', status, storage: { id: 'st1' }, schema: null as unknown },
    destinations: [] as Row[],
    reports: [] as Row[],
    triggers: [] as Row[],
    spreadsheets: 0,
    runs: [] as string[],
    publishes: 0,
    log: [] as string[],
    startedAtAtPublish: undefined as number | undefined,
    completedBeforeEnd: [] as unknown[],
  };
  let seq = 0;
  const next = (p: string) => `${p}${String(++seq)}`;
  const find = (rows: Row[], id: string) => {
    const row = rows.find(r => r.id === id);
    if (!row) throw http(404);
    return { ...row };
  };
  const mutation = (name: string) => {
    db.log.push(name);
    db.completedBeforeEnd.push(stored().startCompletedAtMs);
  };
  const api = {
    getStorage: vi.fn(async () => ({})),
    getCredential: vi.fn(async () => ({})),
    getDestination: vi.fn(async (id: string) => find(db.destinations, id)),
    getReport: vi.fn(async (id: string) => find(db.reports, id)),
    getRuns: vi.fn(async () => ({ runs: [] })),
    getDataMart: vi.fn(async () => structuredClone(db.dm)),
    validateDefinition: vi.fn(async () => {
      mutation('validateDefinition');
      return { valid: true };
    }),
    publishDataMart: vi.fn(async () => {
      mutation('publish');
      db.startedAtAtPublish = stored().startedAtMs;
      db.publishes++;
      db.dm.status = 'PUBLISHED';
      return structuredClone(db.dm);
    }),
    createSchemaActualizeTrigger: vi.fn(async () => {
      mutation('schema');
      return { triggerId: 'sa1' };
    }),
    getSchemaActualizeTriggerStatus: vi.fn(async () => 'SUCCESS'),
    getSchemaActualizeTriggerResponse: vi.fn(async () => {
      db.dm.schema = { type: 'bigquery-data-mart-schema', fields: [{ name: 'a' }] };
      return { success: true };
    }),
    listDestinations: vi.fn(async () =>
      db.destinations.map(d => ({ ownerUsers: [{ userId: 'u1' }], ...d }))
    ),
    createDestination: vi.fn(async (body: Row) => {
      mutation(`destination:${String(body.type)}`);
      const d = { ...body, id: next('d') };
      db.destinations.push(d);
      return { ...d };
    }),
    createGoogleSheetDocument: vi.fn(async () => {
      mutation('spreadsheet');
      db.spreadsheets++;
      return { spreadsheetId: `ss${String(db.spreadsheets)}`, sheetId: 7 };
    }),
    listReports: vi.fn(async () => db.reports.map(r => ({ ...r }))),
    createReport: vi.fn(async (body: Row) => {
      const destination = find(db.destinations, body.dataDestinationId as string);
      mutation(`report:${String(destination.type)}`);
      const r = { ...body, id: next('r'), dataDestinationAccess: destination, lastRunAt: null };
      db.reports.push(r);
      return { ...r, lastRunAt: undefined };
    }),
    runReport: vi.fn(async (id: string) => {
      mutation('run');
      db.runs.push(id);
      const report = db.reports.find(r => r.id === id);
      if (report) report.lastRunAt = 'now';
    }),
    listTriggers: vi.fn(async () => db.triggers.map(t => ({ ...t }))),
    createTrigger: vi.fn(async (_dm: string, body: Row) => {
      mutation(`trigger:${String(body.type)}`);
      const t = { ...body, id: next('t') };
      db.triggers.push(t);
      return { ...t };
    }),
  };
  return { db, api, quickSetupApi: api as unknown as QuickSetupApi };
}

const totals = (db: ReturnType<typeof server>['db']) => ({
  destinations: db.destinations.map(d => d.type).sort(),
  reports: db.reports.map(r => (r.dataDestinationAccess as Row).type).sort(),
  triggers: db.triggers.map(t => t.type).sort(),
  spreadsheets: db.spreadsheets,
  runs: db.runs.length,
  publishes: db.publishes,
});

function setup(goal: QuickSetupGoal, extra: Partial<QuickSetupState> = {}) {
  localStorage.setItem(
    KEY,
    JSON.stringify({
      goal,
      handoffs: {},
      startPressedAtMs: 1,
      ...extra,
      ids: {
        dataMartId: 'dm1',
        credentialIds: { google: 'cred-g' },
        destinationIds: {},
        reportIds: {},
        triggerIds: [],
        ...extra.ids,
      },
    })
  );
  return renderHook(() => useQuickSetupState('p1', 'u1'));
}

type Hook = ReturnType<typeof setup>;

const start = (hook: Hook, api: QuickSetupApi, onStep: (s: StartStep) => void = () => undefined) =>
  act(() => runStart({ api, store: hook.result.current, onStep }));

const settle = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
  } catch {
    // the run under test failed on purpose
  }
};

const validateAccess = vi.spyOn(dataStorageApiService, 'validateAccess');
const SETTING_UP = { valid: false, code: 'OWOX_STORAGE_SETTING_UP' } as never;

describe('runStart', () => {
  beforeEach(() => {
    localStorage.clear();
    validateAccess.mockReset();
    validateAccess.mockResolvedValue({ valid: true } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates nothing for an AI assistant but publishes the Data Mart', async () => {
    const { db, api, quickSetupApi } = server();
    const hook = setup({ ...sqlGoal, destinationKinds: ['claude', 'chatgpt'] });

    const result = await start(hook, quickSetupApi);

    expect(result).toEqual({ failedKinds: [] });
    expect(api.createDestination).not.toHaveBeenCalled();
    expect(api.listDestinations).not.toHaveBeenCalled();
    expect(api.createReport).not.toHaveBeenCalled();
    expect(api.createTrigger).not.toHaveBeenCalled();
    expect(api.runReport).not.toHaveBeenCalled();
    expect(db.publishes).toBe(1);
    expect(stored().ids.destinationIds).toEqual({});
  });

  it('runs every step in order for existing data', async () => {
    const { db, quickSetupApi } = server();
    const hook = setup({
      ...sqlGoal,
      destinationKinds: ['google-sheets', 'slack', 'looker-studio'],
    });
    const steps: StartStep[] = [];

    const result = await start(hook, quickSetupApi, s => steps.push(s));

    expect(result).toEqual({ failedKinds: [] });
    expect(steps).toEqual([
      'revalidate',
      'storage',
      'publish',
      'schema',
      'destinations',
      'spreadsheets',
      'reports',
      'looker',
      'triggers',
      'first-run',
    ]);
    expect(db.log).toEqual([
      'validateDefinition',
      'publish',
      'schema',
      'destination:GOOGLE_SHEETS',
      'destination:SLACK',
      'destination:LOOKER_STUDIO',
      'spreadsheet',
      'report:GOOGLE_SHEETS',
      'report:SLACK',
      'report:LOOKER_STUDIO',
      'trigger:REPORT_RUN',
      'trigger:REPORT_RUN',
      'run',
      'run',
    ]);
    expect(db.startedAtAtPublish).toEqual(expect.any(Number));
    expect(db.completedBeforeEnd.every(v => v === undefined)).toBe(true);
    expect(stored().startCompletedAtMs).toEqual(expect.any(Number));
    expect(stored().ids.spreadsheet).toEqual({ spreadsheetId: 'ss1', sheetId: 7 });
    expect(Object.keys(stored().ids.reportIds).sort()).toEqual([
      'google-sheets',
      'looker-studio',
      'slack',
    ]);
    expect(stored().ids.triggerIds).toHaveLength(2);
  });

  it('never sends unconfirmed Email to the other recipients of the only Email destination', async () => {
    const { db, quickSetupApi } = server();
    db.destinations.push({
      id: 'dT',
      type: 'EMAIL',
      ownerUsers: [{ userId: 'u1' }],
      credentials: { type: 'email-credentials', to: ['team@x.com', 'me@x.com'] },
    } as never);
    localStorage.setItem(
      KEY,
      JSON.stringify({
        goal: { ...connectorGoal, destinationKinds: ['email'], recipients: undefined },
        handoffs: {},
        startPressedAtMs: 1,
        ids: {
          dataMartId: 'dm1',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
      })
    );
    const hook = renderHook(() => useQuickSetupState('p1', 'u1', 'me@x.com'));

    await start(hook, quickSetupApi);

    expect(stored().ids.destinationIds.email).not.toBe('dT');
    const email = db.destinations.find(d => d.id === stored().ids.destinationIds.email);
    expect(email?.credentials).toMatchObject({ to: ['me@x.com'] });
  });

  it('sends Email to the user when the setup has no recipients of its own', async () => {
    const { db, quickSetupApi } = server();
    localStorage.setItem(
      KEY,
      JSON.stringify({
        goal: { ...connectorGoal, destinationKinds: ['email'], recipients: undefined },
        handoffs: {},
        startPressedAtMs: 1,
        ids: {
          dataMartId: 'dm1',
          credentialIds: {},
          destinationIds: {},
          reportIds: {},
          triggerIds: [],
        },
      })
    );
    const hook = renderHook(() => useQuickSetupState('p1', 'u1', 'me@x.com'));

    await start(hook, quickSetupApi);

    expect(db.destinations).toEqual([
      expect.objectContaining({
        type: 'EMAIL',
        credentials: expect.objectContaining({ to: ['me@x.com'] }),
      }),
    ]);
    expect(stored().goal?.recipients).toBeUndefined();
  });

  it('leaves the Excel destination to the add-in and creates no report', async () => {
    const { db, api, quickSetupApi } = server();
    const hook = setup({ ...sqlGoal, destinationKinds: ['excel'] });

    await start(hook, quickSetupApi);

    expect(api.listDestinations).not.toHaveBeenCalled();
    expect(totals(db)).toMatchObject({ destinations: [], reports: [], triggers: [] });
    expect(stored().failedKinds).toEqual([]);
  });

  it('does not reuse a destination the user neither owns nor got shared', async () => {
    const { db, api, quickSetupApi } = server();
    db.destinations.push({ id: 'dL', type: 'LOOKER_STUDIO', ownerUsers: [{ userId: 'u2' }] });
    const hook = setup({ ...connectorGoal, destinationKinds: ['looker-studio'] });

    await start(hook, quickSetupApi);

    expect(api.createDestination).toHaveBeenCalledTimes(1);
    expect(stored().ids.destinationIds['looker-studio']).not.toBe('dL');
  });

  it('stores the sharing flags of a created spreadsheet without sending them in the report', async () => {
    const { api, quickSetupApi } = server();
    api.createGoogleSheetDocument.mockResolvedValueOnce({
      spreadsheetId: 'ss1',
      sheetId: 7,
      placedInRoot: true,
      sharedWithRequester: false,
    } as never);
    const hook = setup({ ...sqlGoal, destinationKinds: ['google-sheets'] });

    await start(hook, quickSetupApi);

    expect(stored().ids.spreadsheet).toEqual({
      spreadsheetId: 'ss1',
      sheetId: 7,
      placedInRoot: true,
      sharedWithRequester: false,
    });
    expect(api.createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss1', sheetId: 7 },
      })
    );
  });

  type Crash = 'before' | 'after';
  const crashes: [string, keyof ReturnType<typeof server>['api'], Crash, QuickSetupGoal][] = [
    ...(['connector', 'sql'] as const).flatMap(kind => {
      const goal = kind === 'connector' ? connectorGoal : sqlGoal;
      return [
        [kind, 'validateDefinition', 'before', goal],
        [kind, 'getDataMart', 'before', goal],
        [kind, 'listReports', 'before', goal],
        [kind, 'publishDataMart', 'before', goal],
        [kind, 'publishDataMart', 'after', goal],
        [kind, 'listDestinations', 'before', goal],
        [kind, 'createDestination', 'before', goal],
        [kind, 'createGoogleSheetDocument', 'before', goal],
        [kind, 'createReport', 'before', goal],
        [kind, 'createReport', 'after', goal],
        [kind, 'listTriggers', 'before', goal],
        [kind, 'createTrigger', 'before', goal],
        [kind, 'createTrigger', 'after', goal],
      ] as [string, keyof ReturnType<typeof server>['api'], Crash, QuickSetupGoal][];
    }),
    ['sql', 'createSchemaActualizeTrigger', 'before', sqlGoal],
    ['sql', 'getSchemaActualizeTriggerStatus', 'before', sqlGoal],
    ['sql', 'getReport', 'before', sqlGoal],
    ['sql', 'runReport', 'before', sqlGoal],
    ['sql', 'runReport', 'after', sqlGoal],
  ];

  it.each(crashes)(
    '%s: %s failing %s its call resumes without creating anything twice',
    async (_, method, when, goal) => {
      const clean = server();
      await start(setup(goal), clean.quickSetupApi);
      localStorage.clear();

      const { db, api, quickSetupApi } = server();
      const hook = setup(goal);
      const fn = api[method] as Mock<(...a: unknown[]) => Promise<unknown>>;
      const real = fn.getMockImplementation() as (...a: unknown[]) => Promise<unknown>;
      fn.mockImplementationOnce(async (...args: unknown[]) => {
        if (when === 'after') await real(...args);
        throw new Error('tab closed');
      });

      await settle(start(hook, quickSetupApi));
      await start(hook, quickSetupApi);

      expect(totals(db)).toEqual(totals(clean.db));
      expect(stored().failedKinds).toEqual([]);
      expect(stored().startCompletedAtMs).toEqual(expect.any(Number));
    }
  );

  it('resumes after a crash between the spreadsheet and its report with the stored sheet', async () => {
    const { api, quickSetupApi } = server('PUBLISHED');
    const hook = setup({ ...connectorGoal, destinationKinds: ['google-sheets'] });
    api.createReport.mockRejectedValueOnce(new Error('tab closed'));

    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: ['google-sheets'] });
    expect(stored().ids.spreadsheet).toEqual({ spreadsheetId: 'ss1', sheetId: 7 });
    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: [] });

    expect(api.createGoogleSheetDocument).toHaveBeenCalledTimes(1);
    expect(api.createReport).toHaveBeenLastCalledWith(
      expect.objectContaining({
        destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'ss1', sheetId: 7 },
      })
    );
  });

  it('adopts a recovered setup with empty ids and existing reports', async () => {
    const { db, api, quickSetupApi } = server('PUBLISHED');
    db.destinations.push(
      { id: 'dS', type: 'GOOGLE_SHEETS' },
      { id: 'dE', type: 'EMAIL' },
      { id: 'dL', type: 'LOOKER_STUDIO' }
    );
    db.reports.push(
      {
        id: 'rS',
        dataDestinationAccess: db.destinations[0],
        destinationConfig: { type: 'google-sheets-config', spreadsheetId: 'x', sheetId: 3 },
      },
      {
        id: 'rE',
        dataDestinationAccess: db.destinations[1],
        destinationConfig: { type: 'email-config' },
      },
      {
        id: 'rL',
        dataDestinationAccess: db.destinations[2],
        destinationConfig: { type: 'looker-studio-config' },
      }
    );
    const hook = setup(
      { ...connectorGoal, schedules: undefined },
      { ids: { credentialIds: {} } as never }
    );

    await start(hook, quickSetupApi);

    expect(api.createDestination).not.toHaveBeenCalled();
    expect(api.createGoogleSheetDocument).not.toHaveBeenCalled();
    expect(api.createReport).not.toHaveBeenCalled();
    expect(stored().ids).toMatchObject({
      destinationIds: { 'google-sheets': 'dS', email: 'dE', 'looker-studio': 'dL' },
      reportIds: { 'google-sheets': 'rS', email: 'rE', 'looker-studio': 'rL' },
      spreadsheet: { spreadsheetId: 'x', sheetId: 3 },
    });
  });

  it('adopts a report another browser created after the run began', async () => {
    const { db, api, quickSetupApi } = server('PUBLISHED');
    const email = {
      id: 'dE',
      type: 'EMAIL',
      credentials: { type: 'email-credentials', to: ['me@x.com'] },
    };
    db.destinations.push(email);
    api.listDestinations.mockImplementationOnce(async () => {
      db.reports.push({ id: 'rX', dataDestinationAccess: email, destinationConfig: {} });
      return db.destinations.map(d => ({ ownerUsers: [{ userId: 'u1' }], ...d }));
    });
    const hook = setup({ ...connectorGoal, destinationKinds: ['email'] });

    await start(hook, quickSetupApi);

    expect(api.createReport).not.toHaveBeenCalled();
    expect(stored().ids.reportIds.email).toBe('rX');
  });

  it('reuses existing project destinations per the rule', async () => {
    const { db, api, quickSetupApi } = server();
    db.destinations.push(
      { id: 'dE', type: 'EMAIL', credentials: { type: 'email-credentials', to: ['me@x.com'] } },
      { id: 'dL', type: 'LOOKER_STUDIO' },
      {
        id: 'dS',
        type: 'GOOGLE_SHEETS',
        reusableCredential: { state: 'ready', definitionId: 'google-oauth' },
      }
    );
    const hook = setup(connectorGoal, { ids: { credentialIds: {} } as never });

    await start(hook, quickSetupApi);

    expect(api.createDestination).not.toHaveBeenCalled();
    expect(stored().ids.destinationIds).toEqual({
      'google-sheets': 'dS',
      email: 'dE',
      'looker-studio': 'dL',
    });
  });

  it('creates destinations from the goal', async () => {
    const { api, quickSetupApi } = server();
    const hook = setup(
      {
        ...connectorGoal,
        destinationKinds: ['google-sheets', 'email', 'slack', 'ms-teams', 'google-chat'],
        channelAddresses: { slack: 's@x.com', 'ms-teams': 't@x.com' },
        googleChatMode: 'webhook',
      },
      { ids: { credentialIds: { google: 'cred-g', 'google-chat': 'cred-c' } } as never }
    );

    await start(hook, quickSetupApi);

    const bodies = api.createDestination.mock.calls.map(([body]) => body);
    expect(bodies).toEqual([
      expect.objectContaining({ type: 'GOOGLE_SHEETS', reusableCredentialId: 'cred-g' }),
      expect.objectContaining({
        type: 'EMAIL',
        credentials: { type: 'email-credentials', to: ['me@x.com'] },
      }),
      expect.objectContaining({
        type: 'SLACK',
        credentials: { type: 'email-credentials', to: ['s@x.com'] },
      }),
      expect.objectContaining({
        type: 'MS_TEAMS',
        credentials: { type: 'email-credentials', to: ['t@x.com'] },
      }),
      expect.objectContaining({ type: 'GOOGLE_CHAT', reusableCredentialId: 'cred-c' }),
    ]);
  });

  it('recreates a destination and a report whose stored ids are gone', async () => {
    const { db, api, quickSetupApi } = server('PUBLISHED');
    const hook = setup(
      { ...connectorGoal, destinationKinds: ['email'] },
      { ids: { destinationIds: { email: 'gone' }, reportIds: { email: 'goneR' } } as never }
    );

    await start(hook, quickSetupApi);

    expect(api.createDestination).toHaveBeenCalledTimes(1);
    expect(api.createReport).toHaveBeenCalledTimes(1);
    expect(stored().ids.destinationIds.email).toBe(db.destinations[0].id);
    expect(stored().ids.reportIds.email).toBe(db.reports[0].id);
  });

  it('clears the Data Mart scope and creates nothing when the Data Mart is gone', async () => {
    const { api, quickSetupApi } = server();
    api.getDataMart.mockRejectedValue(http(404));
    const hook = setup(connectorGoal);

    await expect(start(hook, quickSetupApi)).rejects.toBeInstanceOf(DataMartGoneError);

    expect(stored().ids.dataMartId).toBeUndefined();
    expect(stored().startPressedAtMs).toBeUndefined();
    expect(stored().goal).toEqual(connectorGoal);
    expect(api.publishDataMart).not.toHaveBeenCalled();
    expect(api.createDestination).not.toHaveBeenCalled();
  });

  it('throws SourceInvalidError for a draft whose definition fails before publishing', async () => {
    const { api, quickSetupApi } = server();
    api.validateDefinition.mockResolvedValue({ valid: false, errorMessage: 'No table' } as never);
    const hook = setup(connectorGoal);

    await expect(start(hook, quickSetupApi)).rejects.toBeInstanceOf(SourceInvalidError);

    expect(api.publishDataMart).not.toHaveBeenCalled();
    expect(validateAccess).not.toHaveBeenCalled();
  });

  it('skips publish when already published and backfills startedAtMs', async () => {
    const { api, quickSetupApi } = server('PUBLISHED');
    const hook = setup(connectorGoal);

    await start(hook, quickSetupApi);

    expect(api.validateDefinition).not.toHaveBeenCalled();
    expect(api.publishDataMart).not.toHaveBeenCalled();
    expect(stored().startedAtMs).toEqual(expect.any(Number));
  });

  it('keeps an existing startedAtMs on a published Data Mart', async () => {
    const { quickSetupApi } = server('PUBLISHED');
    const hook = setup(connectorGoal, { startedAtMs: 42 });

    await start(hook, quickSetupApi);

    expect(stored().startedAtMs).toBe(42);
  });

  it('stops when publish fails and leaves startCompletedAtMs unset', async () => {
    const { api, quickSetupApi } = server();
    api.publishDataMart.mockRejectedValue(new Error('boom'));
    const hook = setup(connectorGoal);

    await expect(start(hook, quickSetupApi)).rejects.toThrow('boom');

    expect(api.listDestinations).not.toHaveBeenCalled();
    expect(api.createDestination).not.toHaveBeenCalled();
    expect(api.createTrigger).not.toHaveBeenCalled();
    expect(stored().startCompletedAtMs).toBeUndefined();
  });

  it('sends the flag only for connector push reports', async () => {
    const connector = server();
    await start(
      setup({
        ...connectorGoal,
        destinationKinds: ['google-sheets', 'email', 'looker-studio', 'excel'],
      }),
      connector.quickSetupApi
    );
    const flags = connector.api.createReport.mock.calls.map(([body]) => [
      (body.destinationConfig as Row).type,
      body.runAfterConnectorRun,
    ]);
    expect(flags).toEqual([
      ['google-sheets-config', true],
      ['email-config', true],
      ['looker-studio-config', undefined],
    ]);

    localStorage.clear();
    const sql = server();
    await start(
      setup({ ...sqlGoal, destinationKinds: ['google-sheets', 'slack'] }),
      sql.quickSetupApi
    );
    expect(sql.api.createReport.mock.calls.map(([body]) => body.runAfterConnectorRun)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it('names the spreadsheet and the report after the Data Mart', async () => {
    const { db, api, quickSetupApi } = server();
    db.dm.title = 'Facebook Ads · Insights by campaign';
    await start(setup({ ...connectorGoal, destinationKinds: ['google-sheets'] }), quickSetupApi);

    expect(api.createGoogleSheetDocument).toHaveBeenCalledWith(expect.any(String), {
      title: 'Facebook Ads · Insights by campaign',
    });
    expect(api.createReport).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Report: Facebook Ads · Insights by campaign' })
    );
  });

  it('creates email-like reports with the default subject, message and condition ALWAYS', async () => {
    const { api, quickSetupApi } = server();
    await start(setup({ ...connectorGoal, destinationKinds: ['email'] }), quickSetupApi);

    expect(api.createReport).toHaveBeenCalledWith(
      expect.objectContaining({
        dataMartId: 'dm1',
        title: 'Report: Ads',
        destinationConfig: {
          type: 'email-config',
          reportCondition: 'ALWAYS',
          subject: 'Report: Ads',
          templateSource: { type: 'CUSTOM_MESSAGE', config: { messageTemplate: '{{table}}' } },
        },
      })
    );
  });

  it('runs existing-data reports only when lastRunAt is null', async () => {
    const { db, api, quickSetupApi } = server('PUBLISHED');
    db.dm.schema = { fields: [{ name: 'a' }] };
    db.destinations.push({ id: 'dS', type: 'SLACK' });
    db.reports.push({
      id: 'rS',
      dataDestinationAccess: db.destinations[0],
      destinationConfig: { type: 'email-config' },
      lastRunAt: 'yesterday',
    });
    const hook = setup({
      ...sqlGoal,
      destinationKinds: ['slack', 'email'],
      recipients: ['me@x.com'],
    });

    await start(hook, quickSetupApi);

    expect(db.runs).toEqual([stored().ids.reportIds.email]);
    expect(api.getReport).toHaveBeenCalledWith('rS');
  });

  it('keeps a CONNECTOR_RUN trigger an adopted draft already has', async () => {
    const { db, api, quickSetupApi } = server();
    db.triggers.push({
      id: 'tX',
      type: 'CONNECTOR_RUN',
      cronExpression: '0 7 * * *',
      timeZone: 'UTC',
    });
    const hook = setup({ ...connectorGoal, schedules: undefined });

    await start(hook, quickSetupApi);

    expect(api.createTrigger).not.toHaveBeenCalled();
    expect(db.triggers).toHaveLength(1);
  });

  it('keeps the own schedule of a report recovery adopted', async () => {
    const { db, api, quickSetupApi } = server('PUBLISHED');
    db.destinations.push({ id: 'dE', type: 'EMAIL' });
    db.reports.push({
      id: 'rE',
      dataDestinationAccess: db.destinations[0],
      destinationConfig: { type: 'email-config' },
      lastRunAt: 'then',
    });
    db.triggers.push({
      id: 'tX',
      type: 'REPORT_RUN',
      cronExpression: '0 8 * * 1',
      timeZone: 'UTC',
      triggerConfig: { type: 'scheduled-report-run-config', reportId: 'rE' },
    });
    const hook = setup(
      { ...sqlGoal, destinationKinds: ['email'], schedules: undefined },
      { ids: { credentialIds: {} } as never }
    );

    await start(hook, quickSetupApi);

    expect(stored().ids.reportIds.email).toBe('rE');
    expect(api.createTrigger).not.toHaveBeenCalled();
    expect(db.triggers).toHaveLength(1);
  });

  it('creates one CONNECTOR_RUN trigger per schedule and no REPORT_RUN for a connector', async () => {
    const { db, api, quickSetupApi } = server();
    const weekly = { cron: '0 6 * * 1', timezone: 'UTC', enabled: false };
    const hook = setup({ ...connectorGoal, schedules: [DAILY, weekly] });

    await start(hook, quickSetupApi);

    expect(db.triggers.map(t => t.type)).toEqual(['CONNECTOR_RUN', 'CONNECTOR_RUN']);
    expect(api.createTrigger.mock.calls).toEqual([
      [
        'dm1',
        {
          type: 'CONNECTOR_RUN',
          cronExpression: '0 9 * * *',
          timeZone: 'Europe/Kyiv',
          isActive: true,
          triggerConfig: null,
        },
      ],
      [
        'dm1',
        {
          type: 'CONNECTOR_RUN',
          cronExpression: '0 6 * * 1',
          timeZone: 'UTC',
          isActive: false,
          triggerConfig: null,
        },
      ],
    ]);
    expect(stored().ids.triggerIds).toEqual(db.triggers.map(t => t.id));
  });

  it('does not duplicate connector schedules on a resume', async () => {
    const { db, api, quickSetupApi } = server();
    const weekly = { cron: '0 6 * * 1', timezone: 'UTC', enabled: true };
    const hook = setup({ ...connectorGoal, schedules: [DAILY, weekly] });
    const real = api.createTrigger.getMockImplementation() as (dm: string, b: Row) => Promise<Row>;
    api.createTrigger.mockImplementationOnce(real).mockRejectedValueOnce(new Error('cron'));

    await expect(start(hook, quickSetupApi)).rejects.toThrow('cron');
    expect(db.triggers).toHaveLength(1);

    vi.clearAllMocks();
    await start(hook, quickSetupApi);

    expect(api.createTrigger).toHaveBeenCalledTimes(1);
    expect(api.createTrigger).toHaveBeenCalledWith(
      'dm1',
      expect.objectContaining({ cronExpression: '0 6 * * 1', timeZone: 'UTC' })
    );
    expect(db.triggers).toHaveLength(2);
  });

  it('creates the default daily schedule in the browser time zone when none was chosen', async () => {
    const { api, quickSetupApi } = server();

    await start(setup({ ...connectorGoal, schedules: undefined }), quickSetupApi);

    expect(api.createTrigger).toHaveBeenCalledTimes(1);
    expect(api.createTrigger).toHaveBeenCalledWith(
      'dm1',
      expect.objectContaining({
        type: 'CONNECTOR_RUN',
        cronExpression: '0 9 * * *',
        timeZone: getBrowserTimezone(),
        isActive: true,
      })
    );
  });

  it('creates one REPORT_RUN trigger per push report and schedule for existing data', async () => {
    const { db, api, quickSetupApi } = server();
    const ny = { cron: '0 18 * * *', timezone: 'America/New_York', enabled: true };
    const hook = setup({ ...sqlGoal, schedules: [DAILY, ny] });

    await start(hook, quickSetupApi);

    const reportIds = [stored().ids.reportIds['google-sheets'], stored().ids.reportIds.slack];
    expect(api.createTrigger.mock.calls.map(([, body]) => body)).toEqual(
      reportIds.flatMap(reportId =>
        [DAILY, ny].map(s => ({
          type: 'REPORT_RUN',
          cronExpression: s.cron,
          timeZone: s.timezone,
          isActive: true,
          triggerConfig: { type: 'scheduled-report-run-config', reportId },
        }))
      )
    );
    expect(db.triggers).toHaveLength(4);

    vi.clearAllMocks();
    await start(hook, quickSetupApi);

    expect(api.createTrigger).not.toHaveBeenCalled();
  });

  it.each([
    ['an empty schedule list', { ...connectorGoal, schedules: [] }],
    [
      'existing data without a push destination',
      { ...sqlGoal, destinationKinds: ['looker-studio', 'excel'] },
    ],
  ] as [string, QuickSetupGoal][])('creates no triggers for %s', async (_, goal) => {
    const { api, quickSetupApi } = server();

    await start(setup(goal), quickSetupApi);

    expect(api.createTrigger).not.toHaveBeenCalled();
    expect(stored().startCompletedAtMs).toEqual(expect.any(Number));
  });

  it('finishes the rest when one destination fails, then a retry creates only that one', async () => {
    const { db, api, quickSetupApi } = server();
    const real = api.createDestination.getMockImplementation() as (b: Row) => Promise<Row>;
    api.createDestination
      .mockImplementationOnce(real)
      .mockRejectedValueOnce(new Error('bad address'));
    const hook = setup({
      ...sqlGoal,
      destinationKinds: ['google-sheets', 'email'],
      recipients: ['me@x.com'],
    });

    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: ['email'] });
    expect(stored().failedKinds).toEqual(['email']);
    expect(stored().failedReasons).toEqual({ email: 'bad address' });
    expect(stored().startCompletedAtMs).toEqual(expect.any(Number));
    expect(totals(db)).toMatchObject({
      destinations: ['GOOGLE_SHEETS'],
      reports: ['GOOGLE_SHEETS'],
      triggers: ['REPORT_RUN'],
    });

    vi.clearAllMocks();
    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: [] });

    expect(api.createDestination).toHaveBeenCalledTimes(1);
    expect(api.createDestination).toHaveBeenCalledWith(expect.objectContaining({ type: 'EMAIL' }));
    expect(api.createReport).toHaveBeenCalledTimes(1);
    expect(api.createGoogleSheetDocument).not.toHaveBeenCalled();
    expect(api.createSchemaActualizeTrigger).not.toHaveBeenCalled();
    expect(stored().failedKinds).toEqual([]);
  });

  it('fails Slack when its REPORT_RUN trigger fails, then a retry creates only the trigger and its first run', async () => {
    const { db, api, quickSetupApi } = server();
    const real = api.createTrigger.getMockImplementation() as (dm: string, b: Row) => Promise<Row>;
    api.createTrigger.mockImplementationOnce(real).mockRejectedValueOnce(new Error('cron'));
    const hook = setup(sqlGoal);

    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: ['slack'] });
    expect(totals(db)).toMatchObject({ triggers: ['REPORT_RUN'], runs: 1 });

    vi.clearAllMocks();
    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: [] });

    expect(api.createTrigger).toHaveBeenCalledTimes(1);
    expect(api.createDestination).not.toHaveBeenCalled();
    expect(api.createReport).not.toHaveBeenCalled();
    expect(api.createGoogleSheetDocument).not.toHaveBeenCalled();
    expect(api.runReport).toHaveBeenCalledTimes(1);
    expect(api.runReport).toHaveBeenCalledWith(stored().ids.reportIds.slack);
    expect(totals(db)).toMatchObject({ triggers: ['REPORT_RUN', 'REPORT_RUN'], runs: 2 });
  });

  it('fails the Google Sheets chain when there is no Google sign-in to create it with', async () => {
    const { api, quickSetupApi } = server();
    const hook = setup(
      { ...connectorGoal, destinationKinds: ['google-sheets', 'email'] },
      { ids: { credentialIds: {} } as never }
    );

    expect(await start(hook, quickSetupApi)).toEqual({ failedKinds: ['google-sheets'] });
    expect(api.createGoogleSheetDocument).not.toHaveBeenCalled();
    expect(api.createReport).toHaveBeenCalledTimes(1);
  });

  describe('storage', () => {
    it('keeps waiting while the storage sets up for 5 minutes, then publishes', async () => {
      vi.useFakeTimers();
      validateAccess.mockResolvedValue(SETTING_UP);
      const { api, quickSetupApi } = server();
      const hook = setup(connectorGoal);
      const onStep = vi.fn();

      let run!: Promise<unknown>;
      await act(async () => {
        run = runStart({ api: quickSetupApi, store: hook.result.current, onStep });
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });
      expect(onStep).toHaveBeenLastCalledWith('storage');
      expect(validateAccess.mock.calls.length).toBeGreaterThan(10);
      expect(api.publishDataMart).not.toHaveBeenCalled();

      validateAccess.mockResolvedValue({ valid: true } as never);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
        await run;
      });
      expect(api.publishDataMart).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['reauth_required', { valid: false, code: 'OAUTH_REAUTH_REQUIRED' }],
      ['unconfigured', { valid: false, code: 'UNCONFIGURED' }],
      ['invalid', { valid: false, errorMessage: 'Access denied' }],
    ])('stops on %s and a retry asks again and duplicates nothing', async (status, response) => {
      const { db, api, quickSetupApi } = server();
      validateAccess.mockResolvedValueOnce(response as never);
      const hook = setup(connectorGoal);

      await expect(start(hook, quickSetupApi)).rejects.toMatchObject({ status });
      expect(api.publishDataMart).not.toHaveBeenCalled();
      expect(stored().startCompletedAtMs).toBeUndefined();

      await start(hook, quickSetupApi);
      expect(validateAccess).toHaveBeenCalledTimes(2);
      expect(totals(db)).toMatchObject({ publishes: 1, triggers: ['CONNECTOR_RUN'] });
    });

    it('stops with Retry when the storage check request fails', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { quickSetupApi } = server();
      validateAccess.mockRejectedValueOnce(new Error('network'));
      const hook = setup(connectorGoal);

      await expect(start(hook, quickSetupApi)).rejects.toBeInstanceOf(StorageNotReadyError);
      error.mockRestore();
    });

    it('resumes by itself after the tab closed during the storage wait', async () => {
      vi.useFakeTimers();
      validateAccess.mockResolvedValue(SETTING_UP);
      const { db, api, quickSetupApi } = server();
      let closed = false;
      const closedTab = Object.fromEntries(
        Object.entries(api).map(([name, fn]) => [
          name,
          (...args: unknown[]) =>
            closed
              ? Promise.reject(new Error('tab closed'))
              : (fn as (...a: unknown[]) => unknown)(...args),
        ])
      ) as unknown as QuickSetupApi;
      const first = setup(connectorGoal);
      let abandoned!: Promise<unknown>;
      await act(async () => {
        abandoned = settle(
          runStart({ api: closedTab, store: first.result.current, onStep: () => undefined })
        );
        await vi.advanceTimersByTimeAsync(30_000);
      });
      closed = true;
      first.unmount();

      expect(resumeStep(stored(), { runs: [], reports: [] })).toBe('start');

      validateAccess.mockResolvedValue({ valid: true } as never);
      const reopened = renderHook(() => useQuickSetupState('p1', 'u1'));
      await start(reopened, quickSetupApi);
      await abandoned;

      expect(totals(db)).toMatchObject({
        destinations: ['EMAIL', 'GOOGLE_SHEETS', 'LOOKER_STUDIO'],
        reports: ['EMAIL', 'GOOGLE_SHEETS', 'LOOKER_STUDIO'],
        triggers: ['CONNECTOR_RUN'],
        publishes: 1,
      });
      expect(stored().startCompletedAtMs).toEqual(expect.any(Number));
    });
  });
});
