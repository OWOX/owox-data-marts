import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { trackEvent } from '../../../../../utils';
import { ConnectorEditForm } from './ConnectorEditForm';
import { DataStorageType } from '../../../../data-storage';
import { DataMartContext } from '../../../../data-marts/edit/model/context/context';
import { DataMartStatus } from '../../../../data-marts/shared/enums';
import type { useConnectorTargetConflict } from '../../../shared/model/hooks/useConnectorTargetConflict';
import { scheduledTriggerService } from '../../../../data-marts/scheduled-triggers/services';
import { ScheduledTriggerType } from '../../../../data-marts/scheduled-triggers/enums';

interface RecordedProps {
  initialConfiguration?: Record<string, unknown>;
  onConfigurationChange?: (configuration: Record<string, unknown>, automatic?: boolean) => void;
  onListValueCounts?: (counts: Record<string, unknown>) => void;
}

interface RecordedFieldsProps {
  selectedFields: string[];
  onFieldToggle: (fieldName: string, isChecked: boolean) => void;
}

interface RecordedNavigationProps {
  currentStep: number;
  totalSteps: number;
  canGoNext: boolean;
  canRunAfterSave?: boolean;
  runIsMainAction?: boolean;
  onNext: () => void;
  onFinish: (runAfterSave: boolean) => void;
}

const { conflictHook, connectorHook, recorded, recordedFields, recordedNavigation, toastError } =
  vi.hoisted(() => ({
    conflictHook: {
      current: { conflict: null, isPending: false } as ReturnType<
        typeof useConnectorTargetConflict
      >,
    },
    connectorHook: { current: {} as Record<string, unknown> },
    recorded: [] as RecordedProps[],
    recordedFields: [] as RecordedFieldsProps[],
    recordedNavigation: [] as RecordedNavigationProps[],
    toastError: vi.fn(),
  }));

vi.mock('../../../../data-marts/scheduled-triggers/services', () => ({
  scheduledTriggerService: { getScheduledTriggers: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../../../../../utils', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../utils')>()),
  trackEvent: vi.fn(),
}));

vi.mock('react-hot-toast', () => ({
  toast: { error: toastError },
}));

vi.mock('./steps', () => ({
  ConnectorSelectionStep: () => null,
  NodesSelectionStep: () => null,
  FieldsSelectionStep: (props: RecordedFieldsProps) => {
    recordedFields.push(props);
    return null;
  },
  TargetSetupStep: () => null,
  ConfigurationStep: (props: RecordedProps) => {
    recorded.push(props);
    return null;
  },
}));

vi.mock('./components', () => ({
  Stepper: () => null,
  StepNavigation: (props: RecordedNavigationProps) => {
    recordedNavigation.push(props);
    return null;
  },
  StepperHeroBlock: () => null,
  OpenIssueLink: () => null,
}));

// The form resolves project-scoped routes (custom-connector deep links), so it needs
// both a router and an auth context to read the project id from.
vi.mock('../../../../idp', () => ({
  useAuth: () => ({
    status: 'authenticated',
    user: { id: 'user-1', projectId: 'project-1', roles: ['editor'] },
  }),
}));

vi.mock('../../../../../app/permissions', () => ({
  usePermissions: () => ({ canEdit: true }),
}));

vi.mock('../../../shared/model/hooks/useConnectorTargetConflict', () => ({
  useConnectorTargetConflict: () => conflictHook.current,
}));

vi.mock('../../../shared/model/hooks/useConnector', () => ({
  useConnector: () => connectorHook.current,
}));

const createGoogleAdsConnectorHook = () => ({
  connectors: [
    {
      name: 'GoogleAds',
      displayName: 'Google Ads',
      description: '',
      logoBase64: null,
      docUrl: null,
    },
  ],
  connectorSpecification: [{ name: 'CustomerId', requiredType: 'string', required: true }],
  connectorFields: null,
  loading: false,
  loadingSpecification: false,
  loadingFields: false,
  error: null,
  fetchAvailableConnectors: vi.fn(),
  fetchConnectorSpecification: vi.fn(),
  fetchConnectorFields: vi.fn(),
  previewConnectorFields: vi.fn(),
});

const createGoogleSheetsConnectorHook = () => {
  const previewFields = [
    {
      name: 'sheet',
      uniqueKeys: ['_owox_row_number'],
      defaultFields: ['_owox_row_number', 'Campaign', 'Spend'],
      fields: [
        { name: '_owox_row_number', type: 'NUMBER' },
        { name: 'Campaign', type: 'STRING' },
        { name: 'Spend', type: 'NUMBER' },
      ],
    },
  ];

  const hook = {
    connectors: [
      {
        name: 'GoogleSheets',
        displayName: 'Google Sheets',
        description: '',
        logoBase64: null,
        docUrl: null,
      },
    ],
    connectorSpecification: [],
    connectorFields: null as typeof previewFields | null,
    loading: false,
    loadingSpecification: false,
    loadingFields: false,
    error: null,
    fetchAvailableConnectors: vi.fn(),
    fetchConnectorSpecification: vi.fn(),
    fetchConnectorFields: vi.fn(),
    previewConnectorFields: vi.fn().mockImplementation(async () => {
      hook.connectorFields = previewFields;
      return previewFields;
    }),
  };

  return hook;
};

function renderForm() {
  return render(
    <MemoryRouter>
      <ConnectorEditForm
        onSubmit={vi.fn()}
        dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
        configurationOnly
      />
    </MemoryRouter>
  );
}

const lastProps = () => recorded[recorded.length - 1];

describe('ConnectorEditForm configuration echo', () => {
  beforeEach(() => {
    connectorHook.current = createGoogleAdsConnectorHook();
    conflictHook.current = { conflict: null, isPending: false };
    recorded.length = 0;
    recordedFields.length = 0;
    recordedNavigation.length = 0;
    toastError.mockReset();
  });

  // ConfigurationStep tells its own echo apart from a genuine outside change by
  // comparing references (its `lastEchoedConfigRef`). Cloning the configuration here
  // would silently reintroduce the dropped-character bug, so pin the contract.
  it('passes the reported configuration object back by reference', () => {
    renderForm();

    const onConfigurationChange = lastProps().onConfigurationChange;
    expect(onConfigurationChange).toBeTypeOf('function');

    const reported = { CustomerId: 'ABC' };
    act(() => {
      onConfigurationChange?.(reported);
    });

    expect(
      lastProps().initialConfiguration,
      'initialConfiguration must be the very object reported by ConfigurationStep. A clone ' +
        "here (equal contents, new reference) breaks that step's echo guard and drops " +
        'typed characters.'
    ).toBe(reported);
  });

  it('keeps passing the same reference across repeated reports', () => {
    renderForm();

    const first = { CustomerId: 'A' };
    act(() => {
      lastProps().onConfigurationChange?.(first);
    });
    expect(lastProps().initialConfiguration).toBe(first);

    const second = { CustomerId: 'AB' };
    act(() => {
      lastProps().onConfigurationChange?.(second);
    });
    expect(lastProps().initialConfiguration).toBe(second);
  });

  it('keeps Next enabled after deselecting a Google Sheets column', async () => {
    connectorHook.current = createGoogleSheetsConnectorHook();
    renderForm();

    await act(async () => {
      recordedNavigation.at(-1)?.onNext();
    });

    await waitFor(() => {
      expect(recordedNavigation.at(-1)?.canGoNext).toBe(true);
      expect(recordedFields.at(-1)?.selectedFields).toContain('Spend');
    });

    act(() => {
      recordedFields.at(-1)?.onFieldToggle('Spend', false);
    });

    expect(recordedFields.at(-1)?.selectedFields).not.toContain('Spend');
    expect(recordedNavigation.at(-1)?.canGoNext).toBe(true);
  });

  it('is not made dirty by a Credential picked for the user', () => {
    const onDirtyChange = vi.fn();
    render(
      <MemoryRouter>
        <ConnectorEditForm
          onSubmit={vi.fn()}
          dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
          configurationOnly
          onDirtyChange={onDirtyChange}
        />
      </MemoryRouter>
    );

    act(() => {
      lastProps().onConfigurationChange?.({ _credential_id: 'ads-sa' }, true);
    });
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);

    act(() => {
      lastProps().onConfigurationChange?.({ _credential_id: 'ads-sa', CustomerId: '1' });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('is not made dirty by a value the form fills in, and the next member edit makes it dirty', () => {
    const onDirtyChange = vi.fn();
    render(
      <MemoryRouter>
        <ConnectorEditForm
          onSubmit={vi.fn()}
          dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
          configurationOnly
          onDirtyChange={onDirtyChange}
        />
      </MemoryRouter>
    );

    const filledIn = { CustomerId: '111' };
    act(() => {
      lastProps().onConfigurationChange?.(filledIn, true);
    });
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
    // The form still keeps the value, so a save sends it.
    expect(lastProps().initialConfiguration).toBe(filledIn);

    act(() => {
      lastProps().onConfigurationChange?.({ CustomerId: '111', Region: 'eu' });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  });

  it('previews the columns of a configuration with the Data Mart it belongs to', async () => {
    const hook = createGoogleSheetsConnectorHook();
    connectorHook.current = hook;
    render(
      <MemoryRouter>
        <DataMartContext.Provider
          value={{ dataMart: { id: 'dm-1', status: { code: DataMartStatus.PUBLISHED } } } as never}
        >
          <ConnectorEditForm
            onSubmit={vi.fn()}
            dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
            configurationOnly
          />
        </DataMartContext.Provider>
      </MemoryRouter>
    );
    const configuration = {
      _id: 'cfg-1',
      _credential_id: 'sheets-oauth',
      SpreadsheetId: 'sheet-1',
    };
    act(() => {
      lastProps().onConfigurationChange?.(configuration);
    });

    await act(async () => {
      recordedNavigation.at(-1)?.onNext();
    });

    expect(hook.previewConnectorFields).toHaveBeenCalledWith('GoogleSheets', configuration, 'dm-1');
  });

  it('shows Google Sheets preview server errors in the configuration wizard', async () => {
    const hook = createGoogleSheetsConnectorHook();
    hook.previewConnectorFields.mockRejectedValue({
      response: {
        status: 502,
        data: { message: 'Connector provider is temporarily unavailable' },
      },
    });
    connectorHook.current = hook;
    renderForm();
    renderForm();

    await act(async () => {
      recordedNavigation.at(-1)?.onNext();
    });

    expect(toastError).toHaveBeenCalledWith('Connector provider is temporarily unavailable');
  });

  describe('Save & Run', () => {
    const renderInDataMart = (
      config: Record<string, string>,
      onSubmit = vi.fn(),
      hasActiveRuns = false,
      status = DataMartStatus.PUBLISHED,
      configurationOnly = false,
      hideRunAfterSave?: boolean
    ) => {
      render(
        <MemoryRouter>
          <DataMartContext.Provider
            value={
              {
                dataMart: {
                  id: 'dm-1',
                  status: { code: status },
                  storage: { type: DataStorageType.GOOGLE_BIGQUERY, config },
                },
                hasActiveRuns,
              } as never
            }
          >
            <ConnectorEditForm
              onSubmit={onSubmit}
              dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
              configurationOnly={configurationOnly}
              hideRunAfterSave={hideRunAfterSave}
            />
          </DataMartContext.Provider>
        </MemoryRouter>
      );
      return onSubmit;
    };

    it('is offered when the Data Mart has a configured Storage', () => {
      renderInDataMart({ projectId: 'project', location: 'US' });

      expect(recordedNavigation.at(-1)?.canRunAfterSave).toBe(true);
    });

    it.each([
      [DataMartStatus.DRAFT, true],
      [DataMartStatus.PUBLISHED, false],
    ])('makes Save & Run the main action only for a %s Data Mart', (status, runIsMainAction) => {
      renderInDataMart({ projectId: 'project', location: 'US' }, vi.fn(), false, status);

      expect(recordedNavigation.at(-1)?.runIsMainAction).toBe(runIsMainAction);
    });

    it.each([
      ['never, while the conflict lookup is pending', { conflict: null, isPending: true }, false],
      [
        'never, when another Data Mart uses the table',
        { conflict: { conflict: true, dataMart: null }, isPending: false },
        false,
      ],
      [
        'when the lookup found no conflict',
        { conflict: { conflict: false, dataMart: null }, isPending: false },
        true,
      ],
    ])('Save & Run is offered %s', (_name, answer, offered) => {
      conflictHook.current = answer;
      renderInDataMart({ projectId: 'project', location: 'US' });

      expect(recordedNavigation.at(-1)?.canRunAfterSave).toBe(offered);
    });

    it.each([
      [undefined, true],
      [true, false],
    ])(
      'is offered on the last step of a draft with hideRunAfterSave=%s: %s',
      (hideRunAfterSave, offered) => {
        renderInDataMart(
          { projectId: 'project', location: 'US' },
          vi.fn(),
          false,
          DataMartStatus.DRAFT,
          true,
          hideRunAfterSave
        );

        const navigation = recordedNavigation.at(-1);
        expect(navigation?.currentStep).toBe(navigation?.totalSteps);
        expect(navigation?.canRunAfterSave).toBe(offered);
      }
    );

    it('loads no connector run schedules and submits none with hideRunAfterSave', async () => {
      vi.mocked(scheduledTriggerService.getScheduledTriggers).mockClear();
      const onSubmit = renderInDataMart(
        { projectId: 'project', location: 'US' },
        vi.fn(),
        false,
        DataMartStatus.DRAFT,
        true,
        true
      );
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        recordedNavigation.at(-1)?.onFinish(false);
      });

      expect(scheduledTriggerService.getScheduledTriggers).not.toHaveBeenCalled();
      expect(onSubmit).toHaveBeenLastCalledWith(expect.anything(), false, undefined);
    });

    it('is not offered when the Storage is not configured', () => {
      renderInDataMart({ projectId: '', location: '' });

      expect(recordedNavigation.at(-1)?.canRunAfterSave).toBe(false);
    });

    it('is not offered while a run is active', () => {
      renderInDataMart({ projectId: 'project', location: 'US' }, vi.fn(), true);

      expect(recordedNavigation.at(-1)?.canRunAfterSave).toBe(false);
    });

    it('is not offered outside a Data Mart', () => {
      renderForm();

      expect(recordedNavigation.at(-1)?.canRunAfterSave).toBe(false);
    });

    it.each([true, false])('passes runAfterSave=%s on to the caller', runAfterSave => {
      // Only the configuration-only sheet submits from its first step.
      const onSubmit = renderInDataMart(
        { projectId: 'project', location: 'US' },
        vi.fn(),
        false,
        DataMartStatus.PUBLISHED,
        true
      );

      act(() => {
        recordedNavigation.at(-1)?.onFinish(runAfterSave);
      });

      expect(onSubmit).toHaveBeenCalledWith(expect.anything(), runAfterSave, undefined);
    });

    it('passes the loaded connector run schedules on, so the save edits them', async () => {
      vi.mocked(scheduledTriggerService.getScheduledTriggers).mockResolvedValueOnce([
        {
          id: 't-1',
          type: ScheduledTriggerType.CONNECTOR_RUN,
          cronExpression: '0 9 * * 1-5',
          timeZone: 'UTC',
          isActive: true,
        },
      ] as never);
      const onSubmit = renderInDataMart(
        { projectId: 'project', location: 'US' },
        vi.fn(),
        false,
        DataMartStatus.PUBLISHED,
        true
      );
      const item = expect.objectContaining({ id: 't-1', cron: '0 9 * * 1-5' });

      await waitFor(() => {
        act(() => {
          recordedNavigation.at(-1)?.onFinish(false);
        });
        expect(onSubmit).toHaveBeenLastCalledWith(expect.anything(), false, {
          initial: [item],
          items: [item],
        });
      });
    });

    it('adds no schedule when an existing connector is edited', async () => {
      vi.mocked(scheduledTriggerService.getScheduledTriggers).mockResolvedValueOnce([]);
      const onSubmit = renderInDataMart(
        { projectId: 'project', location: 'US' },
        vi.fn(),
        false,
        DataMartStatus.PUBLISHED,
        true
      );

      await waitFor(() => {
        act(() => {
          recordedNavigation.at(-1)?.onFinish(false);
        });
        expect(onSubmit).toHaveBeenLastCalledWith(expect.anything(), false, {
          initial: [],
          items: [],
        });
      });
    });

    it('passes no schedules when the existing ones failed to load', async () => {
      vi.mocked(scheduledTriggerService.getScheduledTriggers).mockRejectedValueOnce(
        new Error('offline')
      );
      const onSubmit = renderInDataMart(
        { projectId: 'project', location: 'US' },
        vi.fn(),
        false,
        DataMartStatus.PUBLISHED,
        true
      );
      await act(async () => {
        await Promise.resolve();
      });

      act(() => {
        recordedNavigation.at(-1)?.onFinish(false);
      });

      expect(onSubmit).toHaveBeenLastCalledWith(expect.anything(), false, undefined);
    });
  });

  describe('connector_field_options_set', () => {
    const counts = { picked: 2, typed: 1, auto: 0 };
    const saved = (opened: Record<string, string>) => ({
      source: { name: 'GoogleAds', configuration: [opened], node: '', fields: [] },
      storage: { fullyQualifiedName: '' },
    });
    const renderEditing = (opened: Record<string, string>) =>
      render(
        <MemoryRouter>
          <ConnectorEditForm
            onSubmit={vi.fn()}
            dataStorageType={DataStorageType.GOOGLE_BIGQUERY}
            configurationOnly
            existingConnector={saved(opened) as never}
          />
        </MemoryRouter>
      );
    const eventsOf = () =>
      vi.mocked(trackEvent).mock.calls.filter(([e]) => e.event === 'connector_field_options_set');

    beforeEach(() => vi.mocked(trackEvent).mockClear());

    it('fires once per changed list field on Save, counts only', async () => {
      renderEditing({ CustomerId: '1', Other: 'x' });
      await waitFor(() => {
        expect(lastProps().onListValueCounts).toBeTypeOf('function');
      });
      act(() => {
        lastProps().onListValueCounts?.({ CustomerId: counts, Other: counts });
        lastProps().onConfigurationChange?.({ CustomerId: '1,2,3', Other: 'x' });
      });

      act(() => recordedNavigation.at(-1)?.onFinish(false));

      expect(eventsOf()).toHaveLength(1);
      expect(JSON.parse(eventsOf()[0][0].details!)).toEqual({
        connector: 'GoogleAds',
        field: 'CustomerId',
        custom: false,
        ...counts,
      });
    });

    it('does not fire for an unchanged field or on Next', async () => {
      renderEditing({ CustomerId: '1' });
      await waitFor(() => {
        expect(lastProps().onListValueCounts).toBeTypeOf('function');
      });
      act(() => {
        lastProps().onListValueCounts?.({ CustomerId: counts });
        lastProps().onConfigurationChange?.({ CustomerId: '1,2' });
      });

      act(() => recordedNavigation.at(-1)?.onNext());
      expect(eventsOf()).toHaveLength(0);

      act(() => {
        lastProps().onConfigurationChange?.({ CustomerId: '1' });
      });
      act(() => recordedNavigation.at(-1)?.onFinish(false));
      expect(eventsOf()).toHaveLength(0);
    });
  });
});
