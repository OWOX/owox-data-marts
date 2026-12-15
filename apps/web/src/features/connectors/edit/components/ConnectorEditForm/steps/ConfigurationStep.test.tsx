import { useCallback, useContext, useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { AxiosError, type AxiosResponse } from 'axios';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigurationStep } from './ConfigurationStep';
import type { ConnectorSpecificationResponseApiDto } from '../../../../shared/api';
import { ConnectorApiService, RequiredType } from '../../../../shared/api';
import type { ConnectorListItem } from '../../../../shared/model/types/connector';
import {
  ConnectPickedSpreadsheetContext,
  credentialsService,
  type CredentialConfigSheetProps,
} from '../../../../../credentials';
import type { CredentialInlineCreateProps } from '../../../../../credentials/components/CredentialInlineCreate';
import { DataMartContext } from '../../../../../data-marts/edit/model/context/context';
import { dataMartService } from '../../../../../data-marts/shared/services/data-mart.service';
import type { DataMartResponseDto } from '../../../../../data-marts/shared/types/api';
import { trackEvent } from '../../../../../../utils';

vi.mock('../../../../../../utils', () => ({ trackEvent: vi.fn() }));

const toastMock = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('react-hot-toast', () => ({ default: toastMock, toast: toastMock }));

const oauthMocks = vi.hoisted(() => ({
  exchangeCredentials: vi.fn(),
  checkStatus: vi.fn(),
  getSettings: vi.fn(),
}));

vi.mock('../../../../shared/model/hooks/useOAuth', () => ({
  useOAuth: () => oauthMocks,
}));

const picker = vi.hoisted(() => ({ openPicker: vi.fn() }));
vi.mock('../../../../../google-oauth', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../google-oauth')>()),
  preloadGoogleSheetsPicker: vi.fn(),
  useGoogleSheetsPicker: () => picker,
}));

const credentialsState = vi.hoisted(() => ({
  credentials: [] as unknown[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));
const definitionsState = vi.hoisted(() => ({
  definitions: [] as unknown[],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}));
vi.mock('../../../../../credentials/useCredentials', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../credentials/useCredentials')>()),
  useCredentials: () => credentialsState,
  useCredentialDefinitions: () => definitionsState,
}));

const sheet = vi.hoisted(() => ({
  props: null as null | CredentialConfigSheetProps,
  // What a Source Connect inside the sheet hands its picked spreadsheet to.
  pickSpreadsheet: null as null | ((credentialId: string, spreadsheetId: string) => void),
}));
vi.mock('../../../../../credentials/components/CredentialOpenLink', () => ({
  CredentialOpenLink: () => null,
}));

vi.mock('../../../../../credentials/components/CredentialConfigSheet', () => ({
  CredentialConfigSheet: (props: CredentialConfigSheetProps) => {
    sheet.props = props;
    sheet.pickSpreadsheet = useContext(ConnectPickedSpreadsheetContext);
    return null;
  },
}));

// The block has its own spec; here it only hands over what it created.
const inline = vi.hoisted(() => ({
  props: null as null | CredentialInlineCreateProps,
  pickSpreadsheet: null as null | ((credentialId: string, spreadsheetId: string) => void),
}));
vi.mock('../../../../../credentials/components/CredentialInlineCreate', () => ({
  CredentialInlineCreate: (props: CredentialInlineCreateProps) => {
    inline.props = props;
    inline.pickSpreadsheet = useContext(ConnectPickedSpreadsheetContext);
    return <div data-testid='inlineCreate' />;
  },
}));

const builderApi = vi.hoisted(() => ({
  credentialRequirement: vi.fn(),
  fittingCredentials: vi.fn(),
}));
vi.mock('../../../../../connector-builder/shared/api/connector-builder-api.service', () => ({
  ConnectorBuilderApiService: class {
    credentialRequirement = builderApi.credentialRequirement;
    fittingCredentials = builderApi.fittingCredentials;
  },
}));

const definitions = [
  { id: 'source:GoogleAds:oauth2', displayName: 'Google Ads', connectors: ['GoogleAds'] },
  {
    id: 'source:GoogleAds:service_account',
    displayName: 'Google Ads service account',
    connectors: ['GoogleAds'],
  },
  {
    id: 'source:FacebookMarketing:oauth2',
    displayName: 'Facebook Ads',
    connectors: ['FacebookMarketing'],
  },
  { id: 'github', displayName: 'GitHub', connectors: ['GitHub'] },
  {
    id: 'source:GoogleSheets:oauth2',
    displayName: 'Sheets Source Google account',
    connectors: ['GoogleSheets'],
  },
  {
    id: 'google-service-account',
    displayName: 'Google Service Account',
    connectors: ['GoogleSheets'],
  },
  {
    id: 'custom-connector',
    displayName: 'Custom connector',
    connectors: [],
    auth: { type: 'custom-connector' },
  },
];

function credential(id: string, definitionId: string, title = id) {
  return {
    id,
    title,
    definition: definitions.find(definition => definition.id === definitionId),
    enabled: true,
    canUse: true,
    identity: null,
  };
}

/** Renders inside the Data Mart the configuration belongs to, as the Data Setup page does. */
function inDataMart(ui: ReactNode, sourceCredentials: unknown[] = []) {
  return (
    <MemoryRouter>
      <DataMartContext.Provider value={{ dataMart: { id: 'dm-1', sourceCredentials } } as never}>
        {ui}
      </DataMartContext.Provider>
    </MemoryRouter>
  );
}

async function openCredentialOptions() {
  fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
  return (await within(document.body).findAllByRole('option')).map(option => option.textContent);
}

async function selectCredential(title: string) {
  // An open popover hides the rest of the page until it closes.
  fireEvent.click(await screen.findByRole('combobox', { name: 'Credential' }));
  // An option also names the provider after the title.
  fireEvent.click(
    await within(document.body).findByRole('option', { name: new RegExp(`^${title}`) })
  );
}

/** A Data Mart of the same connector, as GET /data-marts/by-connector lists it. */
function sourceDataMart(
  configuration: Record<string, unknown>,
  { id = 'dm-2', title = 'Ads EU', connectorName = 'GoogleAds' } = {}
) {
  return {
    id,
    title,
    definition: { connector: { source: { name: connectorName, configuration: [configuration] } } },
  } as unknown as DataMartResponseDto;
}

/** Opens "Reuse from another Data Mart" and picks a Data Mart; the member's Credentials come from `list`. */
async function reuseFrom(
  dataMarts: DataMartResponseDto[],
  {
    title = 'Ads EU',
    list = () =>
      Promise.resolve({ credentials: credentialsState.credentials as never, unavailable: [] }),
  }: { title?: string; list?: () => ReturnType<typeof credentialsService.list> } = {}
) {
  vi.spyOn(dataMartService, 'getDataMartsByConnectorName').mockResolvedValue(dataMarts);
  vi.spyOn(credentialsService, 'list').mockImplementation(list);
  // Found, not got: a combobox that just closed keeps the page hidden for a moment.
  fireEvent.pointerDown(await screen.findByRole('button', { name: /Reuse from another Data/ }), {
    button: 0,
    ctrlKey: false,
  });
  fireEvent.click(await within(document.body).findByRole('menuitem', { name: title }));
}

beforeEach(() => {
  credentialsState.credentials = [];
  definitionsState.definitions = definitions;
  sheet.props = null;
  sheet.pickSpreadsheet = null;
  inline.props = null;
  inline.pickSpreadsheet = null;
  builderApi.credentialRequirement.mockReset();
  builderApi.fittingCredentials.mockReset();
});

const connector = {
  name: 'GoogleAds',
  displayName: 'Google Ads',
  description: '',
  logoBase64: null,
  docUrl: null,
};

const spec: ConnectorSpecificationResponseApiDto[] = [
  {
    name: 'CustomerId',
    title: 'Customer ID',
    requiredType: RequiredType.STRING,
    required: true,
  },
  {
    // Not AuthType: a Credential replaces that one, and these tests type into the nested field.
    name: 'Mode',
    title: 'Mode',
    requiredType: RequiredType.OBJECT,
    required: true,
    oneOf: [
      {
        label: 'Service Account',
        value: 'service_account',
        requiredType: RequiredType.OBJECT,
        items: {
          ServiceAccountKey: {
            name: 'ServiceAccountKey',
            title: 'Service Account Key',
            requiredType: RequiredType.STRING,
            required: true,
            attributes: ['SECRET'],
          },
        },
      },
    ],
  },
];

/**
 * Mimics ConnectorEditForm: stores the reported configuration by reference and
 * hands that same object straight back as `initialConfiguration`.
 */
function Harness() {
  const [configuration, setConfiguration] = useState<Record<string, unknown>>({});
  return (
    <ConfigurationStep
      connector={connector}
      connectorSpecification={spec}
      initialConfiguration={configuration}
      onConfigurationChange={setConfiguration}
    />
  );
}

/** What the API method returns for a complete list. */
const listed = (options: { value: string; label: string; fills?: Record<string, string> }[]) => ({
  options,
  truncated: false,
});

/** Types one character the way a browser does: append to the current DOM value. */
function typeChar(input: HTMLInputElement, char: string) {
  fireEvent.change(input, { target: { value: input.value + char } });
}

describe('ConfigurationStep', () => {
  // The two typing tests below are smoke coverage for controlled-input wiring, not
  // regression cover for the parent/child echo race. Verified by reverting the echo
  // guard in ConfigurationStep: they still pass. `fireEvent` wraps every event in
  // `act()`, which flushes effects to completion between keystrokes, so the prop can
  // never be staler than local state and the race cannot occur here. The echo contract
  // is pinned by reference in ConnectorEditForm.test.tsx instead.
  it('keeps every typed character in a top-level field', () => {
    render(<Harness />);
    const input = screen.getByLabelText<HTMLInputElement>(/Customer ID/i);

    for (const char of 'ABCDEFGH') {
      typeChar(input, char);
    }

    expect(input.value).toBe('ABCDEFGH');
  });

  it('keeps every typed character in a nested oneOf secret field', () => {
    render(<Harness />);
    const input = screen.getByLabelText<HTMLInputElement>(/Service Account Key/i);

    for (const char of 'ABCDEFGH') {
      typeChar(input, char);
    }

    expect(input.value).toBe('ABCDEFGH');
  });

  // Real regression cover: verified to fail when `isSecret` is made value-derived again.
  // `isSecret` must come from the spec alone. Deriving it from the value flipped it on
  // the first keystroke, which swapped ConfigurationStringField for
  // ConfigurationSecretField, remounted the input and dropped focus.
  it('renders a nested secret field as the same element across the first keystroke', () => {
    render(<Harness />);
    const before = screen.getByLabelText<HTMLInputElement>(/Service Account Key/i);
    before.focus();
    expect(document.activeElement).toBe(before);

    typeChar(before, 'A');

    const after = screen.getByLabelText(/Service Account Key/i);
    expect(after).toBe(before);
    expect(document.activeElement).toBe(before);
  });
});

const googleSheetsConnector = {
  name: 'GoogleSheets',
  displayName: 'Google Sheets',
  description: '',
  logoBase64: null,
  docUrl: null,
};

const connectorSpecification = [
  {
    name: 'SheetName',
    title: 'Sheet Name',
    requiredType: RequiredType.STRING,
    required: true,
  },
];

function ConfigurationHarness() {
  const [configuration, setConfiguration] = useState<Record<string, unknown>>({});

  return (
    <MemoryRouter>
      <button
        type='button'
        onClick={() => {
          setConfiguration({ SheetName: 'External Sheet' });
        }}
      >
        Apply external configuration
      </button>
      <ConfigurationStep
        connector={googleSheetsConnector}
        connectorSpecification={connectorSpecification}
        initialConfiguration={configuration}
        onConfigurationChange={setConfiguration}
      />
    </MemoryRouter>
  );
}

describe('ConfigurationStep state synchronization', () => {
  it('still applies genuine external configuration changes', () => {
    render(<ConfigurationHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Apply external configuration' }));

    expect(screen.getByRole('textbox', { name: 'Sheet Name *' })).toHaveValue('External Sheet');
  });

  it('does not emit initial configuration back as a user edit', () => {
    const onConfigurationChange = vi.fn();

    render(
      <MemoryRouter>
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={connectorSpecification}
          initialConfiguration={{ SheetName: 'Existing Sheet' }}
          onConfigurationChange={onConfigurationChange}
        />
      </MemoryRouter>
    );

    expect(screen.getByRole('textbox', { name: 'Sheet Name *' })).toHaveValue('Existing Sheet');
    expect(onConfigurationChange).not.toHaveBeenCalled();
  });
});

describe('ConfigurationStep Google Sheets OAuth fields', () => {
  const spreadsheetUrl = 'https://docs.google.com/spreadsheets/d/sheet-1/edit';
  const oauthSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'AuthType',
      title: 'Auth Type',
      requiredType: RequiredType.OBJECT,
      required: true,
      oneOf: [
        {
          label: 'OAuth2',
          value: 'oauth2',
          requiredType: RequiredType.OBJECT,
          attributes: ['OAUTH_FLOW'],
          items: {
            RefreshToken: {
              name: 'RefreshToken',
              title: 'Refresh Token',
              requiredType: RequiredType.STRING,
              required: true,
            },
          },
        },
      ],
    },
    {
      name: 'SpreadsheetId',
      title: 'Spreadsheet ID or URL',
      requiredType: RequiredType.STRING,
      required: true,
    },
  ];

  it('shows a configuration still on its old OAuth key read-only, with its spreadsheet', async () => {
    oauthMocks.getSettings.mockResolvedValue({
      isEnabled: true,
      vars: {
        ClientId: 'client-id',
        RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
        PickerApiKey: 'picker-key',
        ProjectNumber: '123456789',
      },
    });
    oauthMocks.checkStatus.mockResolvedValue({
      valid: true,
      user: { id: 'user-1', name: 'analyst@example.com', email: 'analyst@example.com' },
    });

    render(
      inDataMart(
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={oauthSpecification}
          initialConfiguration={{
            _id: 'cfg-1',
            AuthType: { oauth2: { _source_credential_id: 'credential-1' } },
            SpreadsheetId: spreadsheetUrl,
          }}
          isEditingExisting
        />
      )
    );

    expect(await screen.findByRole('link', { name: spreadsheetUrl })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change spreadsheet' })).toBeDisabled();
    expect(screen.getByText('Uses its own key until you select a Credential')).toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).not.toBeInTheDocument();
  });
});

describe('ConfigurationStep dynamic field options', () => {
  const dynamicSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'SpreadsheetId',
      title: 'Spreadsheet ID or URL',
      requiredType: RequiredType.STRING,
      required: true,
    },
    {
      name: 'SheetName',
      title: 'Sheet Name',
      requiredType: RequiredType.STRING,
      required: true,
      attributes: ['DYNAMIC_OPTIONS'],
      optionsDependsOn: ['SpreadsheetId'],
    },
  ];
  const sheets = [
    { value: 'Summary', label: 'Summary' },
    { value: 'Data', label: 'Data' },
  ];

  function DynamicHarness({
    initial,
    onChange,
  }: {
    initial: Record<string, unknown>;
    onChange: (configuration: Record<string, unknown>) => void;
  }) {
    const [configuration, setConfiguration] = useState<Record<string, unknown>>(initial);
    return (
      <ConfigurationStep
        connector={googleSheetsConnector}
        connectorSpecification={dynamicSpecification}
        initialConfiguration={configuration}
        onConfigurationChange={next => {
          setConfiguration(next);
          onChange(next);
        }}
      />
    );
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads the sheet tabs once the spreadsheet is known', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(listed(sheets));
    const onChange = vi.fn();

    render(
      <MemoryRouter>
        <DynamicHarness initial={{}} onChange={onChange} />
      </MemoryRouter>
    );

    // The label names the combobox, required marker included, like any other field.
    const combobox = await screen.findByRole('combobox', { name: 'Sheet Name *' });
    expect(combobox).toBeDisabled();
    expect(combobox).toHaveTextContent('Complete the settings above to load sheets');
    expect(previewSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: 'Spreadsheet ID or URL *' }), {
      target: { value: 'sheet-1' },
    });

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Sheet Name *' })).toBeEnabled();
    });
    expect(previewSpy).toHaveBeenCalledWith(
      'GoogleSheets',
      'SheetName',
      expect.objectContaining({ SpreadsheetId: 'sheet-1' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      undefined,
      undefined
    );
  });

  it('keeps a stored sheet name visible while the tabs load and once it is confirmed', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      listed(sheets)
    );
    const onChange = vi.fn();

    render(
      <MemoryRouter>
        <DynamicHarness
          initial={{ SpreadsheetId: 'sheet-1', SheetName: 'Data' }}
          onChange={onChange}
        />
      </MemoryRouter>
    );

    // Still loading: the value must not be replaced by a placeholder.
    const combobox = await screen.findByRole('combobox', { name: 'Sheet Name *' });
    expect(combobox).toHaveTextContent('Data');

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Sheet Name *' })).toBeEnabled();
    });
    expect(screen.getByRole('combobox', { name: 'Sheet Name *' })).toHaveTextContent('Data');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // Opening a valid configuration is not an edit.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('flags a sheet name that no longer exists instead of clearing it', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      listed(sheets)
    );
    const onChange = vi.fn();

    render(
      <MemoryRouter>
        <DynamicHarness
          initial={{ SpreadsheetId: 'sheet-1', SheetName: 'Old tab' }}
          onChange={onChange}
        />
      </MemoryRouter>
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '"Old tab" was not found among the available sheets'
    );
    expect(screen.getByRole('combobox', { name: 'Sheet Name *' })).toHaveTextContent('Old tab');
    expect(screen.getByRole('combobox', { name: 'Sheet Name *' })).toHaveAttribute(
      'aria-invalid',
      'true'
    );
    // The user did not change anything, so the form must not become dirty.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('falls back to a text input when the tabs cannot be loaded', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockRejectedValue(
      new Error('Google Sheets access denied')
    );
    const onChange = vi.fn();

    render(
      <MemoryRouter>
        <DynamicHarness initial={{ SpreadsheetId: 'sheet-1' }} onChange={onChange} />
      </MemoryRouter>
    );

    expect(await screen.findByRole('textbox', { name: 'Sheet Name *' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Google Sheets access denied');

    fireEvent.change(screen.getByRole('textbox', { name: 'Sheet Name *' }), {
      target: { value: 'Typed tab' },
    });
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ SheetName: 'Typed tab' }));
    });
  });
});

describe('ConfigurationStep Google Sheets Credential', () => {
  const freshSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'AuthType',
      title: 'Auth Type',
      requiredType: RequiredType.OBJECT,
      required: true,
      oneOf: [
        {
          label: 'OAuth2',
          value: 'oauth2',
          requiredType: RequiredType.OBJECT,
          attributes: ['OAUTH_FLOW'],
          items: {
            RefreshToken: {
              name: 'RefreshToken',
              title: 'Refresh Token',
              requiredType: RequiredType.STRING,
              required: true,
            },
          },
        },
        {
          label: 'Service Account',
          value: 'service_account',
          requiredType: RequiredType.OBJECT,
          items: {
            ServiceAccountKey: {
              name: 'ServiceAccountKey',
              title: 'Service Account Key',
              requiredType: RequiredType.STRING,
              required: true,
              attributes: ['SECRET'],
            },
          },
        },
      ],
    },
    {
      name: 'SpreadsheetId',
      title: 'Spreadsheet ID or URL',
      requiredType: RequiredType.STRING,
      required: true,
      attributes: ['DYNAMIC_OPTIONS'],
      optionsDependsOn: ['AuthType'],
    },
  ];

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    oauthMocks.getSettings.mockResolvedValue({
      isEnabled: true,
      vars: {
        ClientId: 'client-id',
        RedirectUri: 'https://app.example.com/oauth/google-sheets/callback',
        PickerApiKey: 'picker-key',
        ProjectNumber: '123456789',
      },
    });
    oauthMocks.checkStatus.mockResolvedValue({
      valid: true,
      user: { id: 'user-2', name: 'owner@example.com', email: 'owner@example.com' },
    });
    credentialsState.credentials = [
      credential('sheets-oauth', 'source:GoogleSheets:oauth2', 'Marketing sheets'),
      credential('sheets-sa', 'google-service-account', 'Reporting robot'),
    ];
  });

  function renderNewSheets(onConfigurationChange = vi.fn()) {
    function Harness() {
      const [configuration, setConfiguration] = useState<Record<string, unknown>>({});
      return (
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={configuration}
          onConfigurationChange={next => {
            setConfiguration(next);
            onConfigurationChange(next);
          }}
        />
      );
    }
    render(inDataMart(<Harness />));
    return onConfigurationChange;
  }

  it('asks for a Credential before the spreadsheet, with no sign-in of its own', async () => {
    const onConfigurationChange = renderNewSheets();

    expect(await screen.findByRole('combobox', { name: 'Credential' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with Google' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).not.toBeInTheDocument();
    // Seeded defaults are not reported as a user change; the first real edit is.
    expect(onConfigurationChange).not.toHaveBeenCalled();

    await selectCredential('Reporting robot');

    expect(
      await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).toBeInTheDocument();
    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      AuthType: { service_account: {} },
      _credential_id: 'sheets-sa',
    });
  });

  it('a Sheets Source Google account Credential lists the spreadsheets it can open', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(
        listed([
          { value: 'sheet-1', label: 'Goals' },
          { value: 'sheet-2', label: 'Budget' },
        ])
      );
    const onConfigurationChange = renderNewSheets();

    await selectCredential('Marketing sheets');

    const combobox = await screen.findByRole('combobox', { name: 'Spreadsheet ID or URL *' });
    await waitFor(() => {
      expect(combobox).toBeEnabled();
    });
    expect(previewSpy).toHaveBeenCalledWith(
      'GoogleSheets',
      'SpreadsheetId',
      expect.objectContaining({ _credential_id: 'sheets-oauth' }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      'dm-1',
      undefined
    );
    expect(screen.queryByRole('button', { name: 'Choose spreadsheet' })).not.toBeInTheDocument();

    fireEvent.click(combobox);
    fireEvent.click(await within(document.body).findByRole('option', { name: 'Goals' }));

    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      AuthType: { oauth2: {} },
      _credential_id: 'sheets-oauth',
      SpreadsheetId: 'sheet-1',
    });
  });

  it('offers a text input when the spreadsheet list cannot be loaded', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockRejectedValue(
      new Error('Google Drive API has not been used')
    );
    renderNewSheets();

    await selectCredential('Marketing sheets');

    expect(
      await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).toBeInTheDocument();
  });

  it("shows a 403 from the API as the prefix and the source's message only", async () => {
    const denied =
      'Google denied access to the spreadsheet list. Reconnect the Credential and try again.';
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 403'), {
        isAxiosError: true,
        response: { status: 403, data: { statusCode: 403, message: denied, error: 'Forbidden' } },
      })
    );
    renderNewSheets();

    await selectCredential('Marketing sheets');

    expect((await screen.findByRole('alert')).textContent).toBe(
      `Could not load the list of spreadsheets. ${denied}`
    );
    expect(screen.getByRole('textbox', { name: 'Spreadsheet ID or URL *' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('names the table after the spreadsheet Picker added even when the list cannot reload', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockRejectedValue(new Error('Network down'));
    credentialsState.credentials = [
      {
        ...credential('sheets-oauth', 'source:GoogleSheets:oauth2', 'Marketing sheets'),
        publicMetadata: {
          fields: {},
          connection: {
            account: { id: 'g-1', name: 'Owner', email: 'owner@example.com' },
            expiresAt: null,
          },
        },
      },
    ];
    const pickedUrl = 'https://docs.google.com/spreadsheets/d/picked/edit';
    picker.openPicker.mockImplementation(
      async (options: { onPicked: (spreadsheet: object) => void }) => {
        options.onPicked({ id: 'picked', name: 'Budget 2026', url: pickedUrl });
      }
    );
    const onOptionLabelChange = vi.fn();
    function Harness() {
      const [configuration, setConfiguration] = useState<Record<string, unknown>>({});
      return (
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={configuration}
          onConfigurationChange={setConfiguration}
          onOptionLabelChange={onOptionLabelChange}
        />
      );
    }
    render(inDataMart(<Harness />));

    await selectCredential('Marketing sheets');
    const addButton = await screen.findByRole('button', { name: '+ Add spreadsheet' });
    onOptionLabelChange.mockClear();
    const loadsBefore = previewSpy.mock.calls.length;
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(previewSpy.mock.calls.length).toBeGreaterThan(loadsBefore);
    });

    const input = await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' });
    await waitFor(() => {
      expect(input).toHaveValue(pickedUrl);
    });
    expect(picker.openPicker).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'client-id', hintEmail: 'owner@example.com' })
    );
    await waitFor(() => {
      expect(onOptionLabelChange).toHaveBeenLastCalledWith('SpreadsheetId', 'Budget 2026');
    });
    expect(onOptionLabelChange).not.toHaveBeenCalledWith('SpreadsheetId', undefined);

    // The reload after the action renders the input anew.
    fireEvent.change(await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' }), {
      target: { value: 'typed-id' },
    });
    expect(onOptionLabelChange).toHaveBeenLastCalledWith('SpreadsheetId', undefined);
  });

  it('forgets the listed spreadsheet name when a service-account Credential replaces the list', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      listed([{ value: 'budget-id', label: 'Budget 2026' }])
    );
    const onOptionLabelChange = vi.fn();
    function Harness() {
      const [configuration, setConfiguration] = useState<Record<string, unknown>>({});
      return (
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={configuration}
          onConfigurationChange={setConfiguration}
          onOptionLabelChange={onOptionLabelChange}
        />
      );
    }
    render(inDataMart(<Harness />));

    await selectCredential('Marketing sheets');
    const combobox = await screen.findByRole('combobox', { name: 'Spreadsheet ID or URL *' });
    await waitFor(() => {
      expect(combobox).toBeEnabled();
    });
    fireEvent.click(combobox);
    fireEvent.click(await within(document.body).findByRole('option', { name: 'Budget 2026' }));
    await waitFor(() => {
      expect(onOptionLabelChange).toHaveBeenLastCalledWith('SpreadsheetId', 'Budget 2026');
    });

    await selectCredential('Reporting robot');
    fireEvent.change(await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' }), {
      target: { value: 'https://docs.google.com/spreadsheets/d/other/edit' },
    });

    await waitFor(() => {
      expect(onOptionLabelChange).toHaveBeenLastCalledWith('SpreadsheetId', undefined);
    });
  });

  it('a service account keeps the plain spreadsheet input and loads no list', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(listed([]));
    renderNewSheets();

    await selectCredential('Reporting robot');

    expect(
      await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).toBeInTheDocument();
    expect(previewSpy).not.toHaveBeenCalledWith(
      'GoogleSheets',
      'SpreadsheetId',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      undefined
    );
  });

  it('an old-key service account screen stays a plain input against the dynamic spec', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(listed([{ value: 'sheet-1', label: 'Goals' }]));
    render(
      inDataMart(
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={{
            _id: 'cfg-1',
            AuthType: { service_account: { _source_credential_id: 'old-sa' } },
            SpreadsheetId: 'sheet-1',
          }}
          isEditingExisting
        />
      )
    );

    expect(
      await screen.findByRole('textbox', { name: 'Spreadsheet ID or URL *' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Spreadsheet ID or URL *' })
    ).not.toBeInTheDocument();
    expect(previewSpy).not.toHaveBeenCalled();
  });

  it('loads the tabs of a saved configuration with its Data Mart and bound Credential', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(listed([{ value: 'Data', label: 'Data' }]));

    render(
      inDataMart(
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={[
            ...freshSpecification,
            {
              name: 'SheetName',
              title: 'Sheet Name',
              requiredType: RequiredType.STRING,
              required: true,
              attributes: ['DYNAMIC_OPTIONS'],
              optionsDependsOn: ['AuthType', 'SpreadsheetId'],
            },
          ]}
          initialConfiguration={{
            _id: 'cfg-1',
            _credential_id: 'sheets-oauth',
            AuthType: { oauth2: {} },
            SpreadsheetId: 'sheet-1',
          }}
          isEditingExisting
        />
      )
    );

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith(
        'GoogleSheets',
        'SheetName',
        expect.objectContaining({ _id: 'cfg-1', _credential_id: 'sheets-oauth' }),
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
        'dm-1',
        undefined
      );
    });
    previewSpy.mockRestore();
  });

  it('a configuration on its old key keeps its spreadsheet when it takes a Credential', async () => {
    const onConfigurationChange = vi.fn();
    render(
      inDataMart(
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={{
            _id: 'cfg-1',
            AuthType: { oauth2: { _source_credential_id: 'old-oauth' } },
            SpreadsheetId: 'https://docs.google.com/spreadsheets/d/old/edit',
          }}
          onConfigurationChange={onConfigurationChange}
          isEditingExisting
        />
      )
    );

    await selectCredential('Marketing sheets');

    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      _id: 'cfg-1',
      AuthType: { oauth2: {} },
      _credential_id: 'sheets-oauth',
      SpreadsheetId: 'https://docs.google.com/spreadsheets/d/old/edit',
    });
  });

  it('a Credential connected from the form keeps the spreadsheet its Connect picked', async () => {
    const spreadsheetUrl = 'https://docs.google.com/spreadsheets/d/picked/edit';
    const onConfigurationChange = renderNewSheets();

    fireEvent.click(await screen.findByRole('combobox', { name: 'Credential' }));
    fireEvent.click(
      await within(document.body).findByRole('option', { name: '+ Create new Credential' })
    );
    act(() => {
      sheet.pickSpreadsheet?.('sheets-new', spreadsheetUrl);
      sheet.props?.onCreated?.(
        credential('sheets-new', 'source:GoogleSheets:oauth2', 'New sheets') as never
      );
    });

    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      AuthType: { oauth2: {} },
      _credential_id: 'sheets-new',
      SpreadsheetId: spreadsheetUrl,
    });
  });

  it('a Credential connected in the create block keeps the spreadsheet its Connect picked', async () => {
    const spreadsheetUrl = 'https://docs.google.com/spreadsheets/d/picked/edit';
    credentialsState.credentials = [];
    const onConfigurationChange = renderNewSheets();

    await screen.findByTestId('inlineCreate');
    act(() => {
      inline.pickSpreadsheet?.('sheets-new', spreadsheetUrl);
      inline.props?.onCreated(
        credential('sheets-new', 'source:GoogleSheets:oauth2', 'New sheets') as never
      );
    });

    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      AuthType: { oauth2: {} },
      _credential_id: 'sheets-new',
      SpreadsheetId: spreadsheetUrl,
    });
  });

  it('a member who cannot see the Credential still gets the spreadsheet list', async () => {
    vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
      listed([{ value: 'sheet-1', label: 'Goals' }])
    );
    render(
      inDataMart(
        <ConfigurationStep
          connector={googleSheetsConnector}
          connectorSpecification={freshSpecification}
          initialConfiguration={{
            _id: 'cfg-1',
            _credential_id: 'sheets-private',
            AuthType: { oauth2: {} },
            SpreadsheetId: 'sheet-1',
          }}
          isEditingExisting
        />,
        [{ configId: 'cfg-1', summary: { access: 'restricted', state: 'ready' } }]
      )
    );

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Spreadsheet ID or URL *' })).toHaveTextContent(
        'Goals'
      );
    });
  });

  it('a reused spreadsheet comes only with the Credential that can open it', async () => {
    toastMock.mockClear();
    credentialsState.credentials = [
      credential('sheets-oauth', 'source:GoogleSheets:oauth2', 'Marketing sheets'),
      credential('sheets-sa', 'google-service-account', 'Reporting robot'),
      { ...credential('sheets-private', 'source:GoogleSheets:oauth2', 'Colleague'), canUse: false },
    ];
    const onConfigurationChange = renderNewSheets();
    await selectCredential('Reporting robot');
    const sheetsMart = (title: string, credentialId: string) =>
      sourceDataMart(
        {
          AuthType: { oauth2: {} },
          SpreadsheetId: `${title}-sheet`,
          _credential_id: credentialId,
        },
        { id: title, title, connectorName: 'GoogleSheets' }
      );

    // The colleague's Credential stays theirs, so their spreadsheet does not come beside ours.
    await reuseFrom([sheetsMart('Colleague plan', 'sheets-private')], { title: 'Colleague plan' });
    await waitFor(() => {
      expect(toastMock).toHaveBeenCalled();
    });
    expect(onConfigurationChange).toHaveBeenLastCalledWith({
      AuthType: { service_account: {} },
      _credential_id: 'sheets-sa',
    });

    await reuseFrom([sheetsMart('Team plan', 'sheets-oauth')], { title: 'Team plan' });
    await waitFor(() => {
      expect(onConfigurationChange).toHaveBeenLastCalledWith({
        AuthType: { oauth2: {} },
        _credential_id: 'sheets-oauth',
        SpreadsheetId: 'Team plan-sheet',
      });
    });
  });
});

describe('ConfigurationStep seeding of an existing configuration', () => {
  const seededSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'Mode',
      title: 'Mode',
      requiredType: RequiredType.OBJECT,
      required: true,
      oneOf: [
        {
          label: 'Service Account',
          value: 'service_account',
          requiredType: RequiredType.OBJECT,
          items: {
            ServiceAccountKey: {
              name: 'ServiceAccountKey',
              title: 'Service Account Key',
              requiredType: RequiredType.STRING,
              required: true,
            },
          },
        },
      ],
    },
    {
      name: 'SheetName',
      title: 'Sheet Name',
      requiredType: RequiredType.STRING,
      required: true,
    },
    {
      name: 'HeaderRow',
      title: 'Header Row',
      requiredType: RequiredType.NUMBER,
      required: true,
      default: 1,
    },
  ];

  it('applies spec defaults and the oneOf seed to a non-empty configuration too', async () => {
    const onValidationChange = vi.fn();

    render(
      <MemoryRouter>
        <ConfigurationStep
          connector={connector}
          connectorSpecification={seededSpecification}
          initialConfiguration={{ SheetName: 'Existing Sheet' }}
          onValidationChange={onValidationChange}
        />
      </MemoryRouter>
    );

    expect(await screen.findByRole('spinbutton', { name: 'Header Row *' })).toHaveValue(1);
    expect(screen.getByRole('textbox', { name: 'Sheet Name *' })).toHaveValue('Existing Sheet');
    expect(screen.getByRole('textbox', { name: 'Service Account Key *' })).toBeInTheDocument();
  });
});

// Re-picking a version in Edit config re-seeds the saved configuration against the new
// specification. A secret that version added was masked as well, so it looked stored and Save
// was enabled; the mask was dropped on save, and every run failed on the empty value.
describe('ConfigurationStep editing a saved configuration against a newer specification', () => {
  const newerSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'Token',
      title: 'Token',
      requiredType: RequiredType.STRING,
      required: true,
      attributes: ['SECRET'],
    },
    {
      name: 'NewKey',
      title: 'New Key',
      requiredType: RequiredType.STRING,
      required: true,
      attributes: ['SECRET'],
    },
  ];

  it('masks only the secrets the old key has, and a key it lacks asks for a Credential', async () => {
    credentialsState.credentials = [
      credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads account'),
    ];
    const onValidationChange = vi.fn();

    render(
      inDataMart(
        <ConfigurationStep
          connector={connector}
          connectorSpecification={newerSpecification}
          initialConfiguration={{ _id: 'cfg-1', _secrets_id: 'secret-1', Token: '**********' }}
          isEditingExisting
          onValidationChange={onValidationChange}
        />
      )
    );

    // The new secret is an empty input; only the stored one has an Edit button. Both read-only.
    const newKey = await screen.findByRole('textbox', { name: 'New Key *' });
    expect(newKey).toHaveValue('');
    expect(newKey).toBeDisabled();
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    await waitFor(() => {
      expect(onValidationChange).toHaveBeenLastCalledWith(false);
    });

    await selectCredential('Ads account');
    await waitFor(() => {
      expect(onValidationChange).toHaveBeenLastCalledWith(true);
    });
  });
});

describe('ConfigurationStep Credential', () => {
  const adsSpecification: ConnectorSpecificationResponseApiDto[] = [
    {
      name: 'CustomerId',
      title: 'Customer ID',
      requiredType: RequiredType.STRING,
      required: true,
    },
    {
      name: 'AuthType',
      title: 'Auth Type',
      requiredType: RequiredType.OBJECT,
      required: true,
      oneOf: [
        {
          label: 'OAuth2',
          value: 'oauth2',
          requiredType: RequiredType.OBJECT,
          attributes: ['OAUTH_FLOW'],
          items: {
            RefreshToken: {
              name: 'RefreshToken',
              title: 'Refresh Token',
              requiredType: RequiredType.STRING,
              required: true,
              attributes: ['SECRET'],
            },
          },
        },
        {
          label: 'Service Account',
          value: 'service_account',
          requiredType: RequiredType.OBJECT,
          items: {
            ServiceAccountKey: {
              name: 'ServiceAccountKey',
              title: 'Service Account Key',
              requiredType: RequiredType.STRING,
              required: true,
              attributes: ['SECRET'],
            },
          },
        },
      ],
    },
  ];

  function Harness({
    initial = {},
    onChange = vi.fn(),
    connectorItem = connector,
    specification = adsSpecification,
    ...props
  }: Partial<Parameters<typeof ConfigurationStep>[0]> & {
    initial?: Record<string, unknown>;
    onChange?: (configuration: Record<string, unknown>, automatic?: boolean) => void;
    connectorItem?: ConnectorListItem;
    specification?: ConnectorSpecificationResponseApiDto[];
  }) {
    const [configuration, setConfiguration] = useState<Record<string, unknown>>(initial);
    return (
      <ConfigurationStep
        connector={connectorItem}
        connectorSpecification={specification}
        initialConfiguration={configuration}
        onConfigurationChange={(...reported) => {
          setConfiguration(reported[0]);
          onChange(...reported);
        }}
        {...props}
      />
    );
  }

  it('a connector with key fields shows a Credential field instead of its auth fields', () => {
    render(inDataMart(<Harness />));

    // No Credential fits yet, so the field is the create block.
    expect(screen.getByRole('group', { name: 'Credential' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Customer ID *' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Service Account' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Service Account Key/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Refresh Token/)).not.toBeInTheDocument();
  });

  it("offers only Credentials of the connector's definitions", async () => {
    credentialsState.credentials = [
      credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads account'),
      credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
      credential('fb', 'source:FacebookMarketing:oauth2', 'Facebook page'),
    ];
    render(inDataMart(<Harness />));

    expect(await openCredentialOptions()).toEqual([
      expect.stringContaining('Ads account'),
      expect.stringContaining('Ads robot'),
      '+ Create new Credential',
    ]);
  });

  describe('custom connector', () => {
    const customConnector: ConnectorListItem = {
      name: 'MyApi',
      displayName: 'My API',
      description: '',
      logoBase64: null,
      docUrl: null,
      isCustom: true,
      id: 'cdef-1',
      version: 2,
    };
    const customSpecification: ConnectorSpecificationResponseApiDto[] = [
      { name: 'Mode', title: 'Mode', requiredType: RequiredType.STRING, required: true },
      { name: 'ClientId', title: 'Client ID', requiredType: RequiredType.STRING, required: true },
      {
        name: 'Token',
        title: 'API Token',
        requiredType: RequiredType.STRING,
        required: true,
        attributes: ['SECRET'],
      },
      { name: 'Account', title: 'Account', requiredType: RequiredType.STRING, required: true },
    ];
    // The server's own manifest parse: every key parameter, and what the selected branch needs.
    const requirementFor = (query: { selection?: string }) =>
      Promise.resolve({
        hosts: ['api.example.com', 'auth.example.com'],
        keyParameters: ['ClientId', 'Token'],
        selectionParameter: 'Mode',
        fieldList:
          query.selection === 'oauth'
            ? [
                { key: 'ClientId', label: 'Client ID', secret: false, required: true },
                { key: 'Token', label: 'API Token', secret: true, required: false },
              ]
            : [],
      });

    it('a custom connector offers only fitting Credentials', async () => {
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([
        { id: 'cc-fit', title: 'Fits', hosts: ['api.example.com'], fieldKeys: ['ClientId'] },
      ]);
      credentialsState.credentials = [
        credential('cc-fit', 'custom-connector', 'Fitting key'),
        credential('cc-other', 'custom-connector', 'Other API key'),
        credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads account'),
      ];

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
            pinnedVersion={3}
          />
        )
      );

      await screen.findByRole('combobox', { name: 'Credential' });
      expect(builderApi.fittingCredentials).toHaveBeenCalledWith({
        connectorName: 'MyApi',
        version: 3,
        selection: 'oauth',
      });
      expect(screen.queryByRole('textbox', { name: 'Client ID *' })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'API Token *' })).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Account *' })).toBeInTheDocument();
      expect(await openCredentialOptions()).toEqual([
        expect.stringContaining('Fitting key'),
        '+ Create new Credential',
      ]);
    });

    it('the create block of a custom connector is prefilled from the backend requirement', async () => {
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
            pinnedVersion={3}
          />
        )
      );

      await screen.findByTestId('inlineCreate');
      expect(builderApi.credentialRequirement).toHaveBeenCalledWith({
        connectorName: 'MyApi',
        version: 3,
        selection: 'oauth',
      });
      expect(inline.props?.allowedDefinitionIds).toEqual(['custom-connector']);
      expect(inline.props?.customConnectorPrefill).toEqual({
        hosts: ['api.example.com', 'auth.example.com'],
        fieldList: [
          { key: 'ClientId', label: 'Client ID', secret: false, required: true },
          { key: 'Token', label: 'API Token', secret: true, required: false },
        ],
      });
    });

    it.each([
      ['an edited configuration', { _id: 'cfg-1', Mode: 'oauth', Account: 'acc-1' }],
      ['a new configuration', { Mode: 'oauth', Account: 'acc-1' }],
    ])('keeps a Credential created from the field (%s)', async (_label, initial) => {
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([]);
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={initial}
            pinnedVersion={3}
            onChange={onChange}
          />
        )
      );
      await screen.findByTestId('inlineCreate');
      act(() => {
        inline.props?.onCreated(credential('cc-new', 'custom-connector', 'New key') as never);
      });
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 100));
      });
      expect(onChange.mock.lastCall?.[0]).toHaveProperty('_credential_id', 'cc-new');
    });

    it('a hidden key parameter with a default is never sent beside a Credential', async () => {
      const hiddenScope: ConnectorSpecificationResponseApiDto = {
        name: 'Scope',
        title: 'Scope',
        requiredType: RequiredType.STRING,
        required: false,
        default: 'read',
        attributes: ['HIDE_IN_CONFIG_FORM'],
      };
      builderApi.credentialRequirement.mockImplementation((query: { selection?: string }) =>
        requirementFor(query).then(requirement => ({
          ...requirement,
          keyParameters: [...requirement.keyParameters, 'Scope'],
        }))
      );
      builderApi.fittingCredentials.mockResolvedValue([
        { id: 'cc-fit', title: 'Fits', hosts: ['api.example.com'], fieldKeys: ['ClientId'] },
      ]);
      credentialsState.credentials = [credential('cc-fit', 'custom-connector', 'Fitting key')];
      const onChange = vi.fn();

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={[...customSpecification, hiddenScope]}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
            onChange={onChange}
          />
        )
      );

      await screen.findByRole('combobox', { name: 'Credential' });
      await openCredentialOptions();
      fireEvent.click(within(document.body).getByRole('option', { name: /Fitting key/ }));

      await waitFor(() => {
        expect(onChange.mock.lastCall?.[0]).toHaveProperty('_credential_id', 'cc-fit');
      });
      for (const [config] of onChange.mock.calls) expect(config).not.toHaveProperty('Scope');
    });

    it('keeps a hidden key default on the typed path and drops it beside a Credential', async () => {
      const hiddenScope: ConnectorSpecificationResponseApiDto = {
        name: 'Scope',
        title: 'Scope',
        requiredType: RequiredType.STRING,
        required: false,
        default: 'read',
        attributes: ['HIDE_IN_CONFIG_FORM'],
      };
      builderApi.credentialRequirement.mockImplementation((query: { selection?: string }) =>
        requirementFor(query).then(requirement => ({
          ...requirement,
          keyParameters: [...requirement.keyParameters, 'Scope'],
        }))
      );
      builderApi.fittingCredentials.mockResolvedValue([]);
      credentialsState.credentials = [credential('cc-fit', 'custom-connector', 'Fitting key')];

      const typed = vi.fn();
      const first = render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={[...customSpecification, hiddenScope]}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
            onChange={typed}
          />
        )
      );
      fireEvent.change(await screen.findByRole('textbox', { name: 'Account *' }), {
        target: { value: 'acc-1' },
      });
      await waitFor(() => {
        expect(typed.mock.lastCall?.[0]).toHaveProperty('Scope', 'read');
      });
      first.unmount();

      const bound = vi.fn();
      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={[...customSpecification, hiddenScope]}
            initial={{ _id: 'cfg-1', Mode: 'oauth', _credential_id: 'cc-fit' }}
            onChange={bound}
          />
        )
      );
      fireEvent.change(await screen.findByRole('textbox', { name: 'Account *' }), {
        target: { value: 'acc-2' },
      });
      await waitFor(() => {
        expect(bound.mock.lastCall?.[0]).toHaveProperty('Account', 'acc-2');
      });
      for (const [config] of bound.mock.calls) expect(config).not.toHaveProperty('Scope');
    });

    it('switching the version of a bound custom configuration drops a parameter the new version keys', async () => {
      builderApi.credentialRequirement.mockImplementation((query: { version?: number }) =>
        requirementFor({}).then(requirement => ({
          ...requirement,
          keyParameters:
            query.version === 4
              ? [...requirement.keyParameters, 'Account']
              : requirement.keyParameters,
        }))
      );
      builderApi.fittingCredentials.mockResolvedValue([
        { id: 'cc-fit', title: 'Fits', hosts: ['api.example.com'], fieldKeys: ['ClientId'] },
      ]);
      credentialsState.credentials = [credential('cc-fit', 'custom-connector', 'Fitting key')];
      const onChange = vi.fn();
      function Versions() {
        const [version, setVersion] = useState(3);
        return (
          <>
            <button
              onClick={() => {
                setVersion(4);
              }}
            >
              switch
            </button>
            <Harness
              connectorItem={customConnector}
              specification={customSpecification}
              initial={{ _id: 'cfg-1', Mode: 'oauth', Account: 'acc-1', _credential_id: 'cc-fit' }}
              pinnedVersion={version}
              onChange={onChange}
            />
          </>
        );
      }

      render(inDataMart(<Versions />));
      await screen.findByRole('textbox', { name: 'Account *' });
      fireEvent.click(screen.getByRole('button', { name: 'switch' }));

      await waitFor(() => {
        expect(onChange.mock.lastCall?.[0]).not.toHaveProperty('Account');
      });
      expect(onChange.mock.lastCall?.[0]).toHaveProperty('_credential_id', 'cc-fit');
    });

    describe('a branch change the picked Credential does not fit', () => {
      const fitOnlyOauth = (query: { selection?: string }) =>
        Promise.resolve(
          query.selection === 'oauth'
            ? [{ id: 'cc-fit', title: 'Fits', hosts: ['api.example.com'], fieldKeys: ['ClientId'] }]
            : []
        );

      it('a branch change that the picked Credential does not fit clears it', async () => {
        builderApi.credentialRequirement.mockImplementation(requirementFor);
        builderApi.fittingCredentials.mockImplementation(fitOnlyOauth);
        credentialsState.credentials = [credential('cc-fit', 'custom-connector', 'Fitting key')];
        const onChange = vi.fn();
        const onValidationChange = vi.fn();

        render(
          inDataMart(
            <Harness
              connectorItem={customConnector}
              specification={customSpecification}
              initial={{ _id: 'cfg-1', Mode: 'oauth', Account: 'acc-1' }}
              onChange={onChange}
              onValidationChange={onValidationChange}
            />
          )
        );
        await screen.findByRole('combobox', { name: 'Credential' });
        await openCredentialOptions();
        fireEvent.click(within(document.body).getByRole('option', { name: /Fitting key/ }));
        await waitFor(() => {
          expect(onValidationChange).toHaveBeenLastCalledWith(true);
        });

        fireEvent.change(await screen.findByRole('textbox', { name: 'Mode *' }), {
          target: { value: 'basic' },
        });

        await waitFor(() => {
          expect(onChange.mock.lastCall?.[0]).not.toHaveProperty('_credential_id');
        });
        await waitFor(() => {
          expect(onValidationChange).toHaveBeenLastCalledWith(false);
        });
      });

      it('keeps the Credential a saved configuration was bound to', async () => {
        builderApi.credentialRequirement.mockImplementation(requirementFor);
        builderApi.fittingCredentials.mockImplementation(fitOnlyOauth);
        credentialsState.credentials = [credential('cc-fit', 'custom-connector', 'Fitting key')];
        const onChange = vi.fn();

        render(
          inDataMart(
            <Harness
              connectorItem={customConnector}
              specification={customSpecification}
              initial={{ _id: 'cfg-1', Mode: 'oauth', Account: 'acc-1', _credential_id: 'cc-fit' }}
              onChange={onChange}
            />
          )
        );
        await screen.findByRole('combobox', { name: 'Credential' });
        fireEvent.change(screen.getByRole('textbox', { name: 'Mode *' }), {
          target: { value: 'basic' },
        });
        await waitFor(() => {
          expect(builderApi.fittingCredentials).toHaveBeenCalledWith(
            expect.objectContaining({ selection: 'basic' })
          );
        });
        await screen.findByRole('combobox', { name: 'Credential' });

        for (const [config] of onChange.mock.calls)
          expect(config).toHaveProperty('_credential_id', 'cc-fit');
      });
    });

    it('asks for the requirement again when the selection changes', async () => {
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
          />
        )
      );

      await screen.findByRole('group', { name: 'Credential' });
      fireEvent.change(screen.getByRole('textbox', { name: 'Mode *' }), {
        target: { value: 'basic' },
      });
      await waitFor(() => {
        expect(builderApi.credentialRequirement).toHaveBeenCalledWith(
          expect.objectContaining({ selection: 'basic' })
        );
      });
    });

    it('asks for the requirement once when the manifest has no selection parameter', async () => {
      builderApi.credentialRequirement.mockResolvedValue({
        hosts: ['api.example.com'],
        keyParameters: ['ClientId', 'Token'],
        fieldList: [],
      });
      builderApi.fittingCredentials.mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Account: 'acc-1' }}
          />
        )
      );

      await screen.findByRole('group', { name: 'Credential' });
      expect(builderApi.credentialRequirement).toHaveBeenCalledTimes(1);
    });

    it('guesses no key field when the requirement fails, and offers to try again', async () => {
      builderApi.credentialRequirement
        .mockRejectedValueOnce(new Error('offline'))
        .mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([]);
      const onValidationChange = vi.fn();

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth', Account: 'acc-1' }}
            onValidationChange={onValidationChange}
          />
        )
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Could not load Credentials.');
      expect(screen.queryByRole('textbox', { name: 'API Token *' })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'Client ID *' })).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Credential' })).not.toBeInTheDocument();
      expect(onValidationChange).not.toHaveBeenCalledWith(true);

      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('group', { name: 'Credential' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Account *' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox', { name: 'API Token *' })).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    const refused = (status: number, message: string) =>
      new AxiosError(`Request failed with status code ${status}`, undefined, undefined, undefined, {
        status,
        data: { message },
      } as AxiosResponse);

    it('shows why the server refused the requirement, and offers to try again', async () => {
      builderApi.credentialRequirement
        .mockRejectedValueOnce(refused(404, "Custom connector 'MyApi' not found"))
        .mockImplementation(requirementFor);
      builderApi.fittingCredentials.mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
          />
        )
      );

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText('Could not load Credentials.')).toBeInTheDocument();
      expect(within(alert).getByText("Custom connector 'MyApi' not found")).toBeInTheDocument();

      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('group', { name: 'Credential' })).toBeInTheDocument();
    });

    it('shows why the server refused the fitting Credentials, and offers to try again', async () => {
      const reason =
        'Invalid manifest: ManifestParser: node "items" uniqueKeys names "iid", which is not one of its fields';
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials
        .mockRejectedValueOnce(refused(400, reason))
        .mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
          />
        )
      );

      const alert = await screen.findByRole('alert');
      expect(within(alert).getByText('Could not load Credentials.')).toBeInTheDocument();
      expect(within(alert).getByText(reason)).toBeInTheDocument();

      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('group', { name: 'Credential' })).toBeInTheDocument();
      expect(builderApi.fittingCredentials).toHaveBeenCalledTimes(2);
    });

    it('offers to try again when the fitting Credentials fail to load', async () => {
      builderApi.credentialRequirement.mockImplementation(requirementFor);
      builderApi.fittingCredentials
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue([]);

      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
          />
        )
      );

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Could not load Credentials.');
      expect(screen.queryByRole('group', { name: 'Credential' })).not.toBeInTheDocument();

      fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));

      expect(await screen.findByRole('group', { name: 'Credential' })).toBeInTheDocument();
      expect(builderApi.fittingCredentials).toHaveBeenCalledTimes(2);
    });
  });

  it('+ Create new Credential opens the form with the provider preset and selects it on save', async () => {
    const githubConnector = { ...connector, name: 'GitHub', displayName: 'GitHub' };
    const githubSpecification: ConnectorSpecificationResponseApiDto[] = [
      {
        name: 'AccessToken',
        title: 'Access Token',
        requiredType: RequiredType.STRING,
        required: true,
        attributes: ['SECRET'],
      },
      {
        name: 'Repository',
        title: 'Repository',
        requiredType: RequiredType.STRING,
        required: true,
      },
    ];
    credentialsState.credentials = [
      credential('repo-1', 'github', 'Repo token'),
      credential('repo-2', 'github', 'Org token'),
    ];
    const onChange = vi.fn();
    render(
      inDataMart(
        <Harness
          connectorItem={githubConnector}
          specification={githubSpecification}
          initial={{ Repository: 'owox/data-marts' }}
          onChange={onChange}
        />
      )
    );

    expect(screen.queryByRole('textbox', { name: 'Access Token *' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Credential' }));
    fireEvent.click(
      await within(document.body).findByRole('option', { name: '+ Create new Credential' })
    );

    expect(sheet.props?.initialDefinitionId).toBe('github');
    expect(sheet.props?.allowedDefinitionIds).toEqual(['github']);
    act(() => {
      sheet.props?.onCreated?.(credential('cred-new', 'github', 'Repo token') as never);
    });

    expect(onChange).toHaveBeenLastCalledWith({
      Repository: 'owox/data-marts',
      _credential_id: 'cred-new',
    });
  });

  it('with exactly one fitting Credential a new configuration selects it', async () => {
    credentialsState.credentials = [
      credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
      credential('fb', 'source:FacebookMarketing:oauth2', 'Facebook page'),
    ];
    const onChange = vi.fn();
    render(inDataMart(<Harness initial={{ CustomerId: '123' }} onChange={onChange} />));

    // Reported as picked for the user, so it alone does not make the form dirty.
    await waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith(
        { CustomerId: '123', AuthType: { service_account: {} }, _credential_id: 'ads-sa' },
        true
      );
    });
    expect(screen.getByRole('combobox', { name: 'Credential' })).toHaveTextContent('Ads robot');
  });

  it('a configuration still on its old key shows it and keeps it until a Credential is selected', async () => {
    credentialsState.credentials = [
      credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
    ];
    const onChange = vi.fn();
    const onValidationChange = vi.fn();
    render(
      inDataMart(
        <Harness
          initial={{
            _id: 'cfg-1',
            _secrets_id: 'secret-1',
            CustomerId: '123',
            AuthType: { service_account: { ServiceAccountKey: '**********' } },
          }}
          onChange={onChange}
          onValidationChange={onValidationChange}
          isEditingExisting
        />
      )
    );

    expect(screen.getByText('Uses its own key until you select a Credential')).toBeInTheDocument();
    expect(screen.getByLabelText(/Service Account Key/)).toBeDisabled();
    await waitFor(() => {
      expect(onValidationChange).toHaveBeenLastCalledWith(true);
    });
    // An existing configuration is never switched to a Credential on its own.
    expect(onChange).not.toHaveBeenCalled();

    await selectCredential('Ads robot');

    expect(onChange).toHaveBeenLastCalledWith({
      _id: 'cfg-1',
      CustomerId: '123',
      AuthType: { service_account: {} },
      _credential_id: 'ads-sa',
    });
    expect(
      screen.queryByText('Uses its own key until you select a Credential')
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Service Account Key/)).not.toBeInTheDocument();
  });

  it('keeps the bound Credential of a saved configuration and shows its state', () => {
    render(
      inDataMart(
        <Harness
          initial={{ _id: 'cfg-1', _credential_id: 'ads-gone', AuthType: { oauth2: {} } }}
          isEditingExisting
        />,
        [
          {
            configId: 'cfg-1',
            summary: {
              access: 'visible',
              id: 'ads-gone',
              title: 'Disabled ads key',
              definitionId: 'source:GoogleAds:oauth2',
              providerName: 'Google Ads',
              identity: null,
              state: 'disabled',
            },
          },
        ]
      )
    );

    expect(screen.getByRole('combobox', { name: 'Credential' })).toHaveTextContent(
      'Disabled ads key'
    );
    expect(screen.getByText('Credential disabled')).toBeInTheDocument();
  });

  describe('Reuse from another Data Mart', () => {
    const customConnector: ConnectorListItem = {
      name: 'MyApi',
      displayName: 'My API',
      description: '',
      logoBase64: null,
      docUrl: null,
      isCustom: true,
      id: 'cdef-1',
      version: 2,
    };
    const customSpecification: ConnectorSpecificationResponseApiDto[] = [
      { name: 'Mode', title: 'Mode', requiredType: RequiredType.STRING, required: true },
      { name: 'ClientId', title: 'Client ID', requiredType: RequiredType.STRING, required: true },
      { name: 'Account', title: 'Account', requiredType: RequiredType.STRING, required: true },
    ];

    beforeEach(() => {
      toastMock.mockClear();
      vi.mocked(trackEvent).mockClear();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('takes the settings and the Credential of the selected Data Mart', async () => {
      credentialsState.credentials = [
        credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
        credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads sign-in'),
      ];
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            initial={{ _id: 'cfg-1', CustomerId: '123', AuthType: { service_account: {} } }}
            onChange={onChange}
            isEditingExisting
          />
        )
      );

      await reuseFrom([
        sourceDataMart({
          _id: 'cfg-src',
          CustomerId: '999',
          AuthType: { oauth2: {} },
          _credential_id: 'ads-oauth',
        }),
      ]);

      // Its own id stays: the copy fills this configuration, it does not take the other one's place.
      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith({
          _id: 'cfg-1',
          CustomerId: '999',
          AuthType: { oauth2: {} },
          _credential_id: 'ads-oauth',
        });
      });
      expect(dataMartService.getDataMartsByConnectorName).toHaveBeenCalledWith('GoogleAds');
      expect(screen.getByRole('combobox', { name: 'Credential' })).toHaveTextContent('Ads sign-in');
      expect(toastMock).not.toHaveBeenCalled();
      expect(trackEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'configuration_reused', label: 'with-credential' })
      );
    });

    it('on an old key takes the Credential variant only, and drops the old key', async () => {
      credentialsState.credentials = [
        credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
        credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads sign-in'),
      ];
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            initial={{
              _id: 'cfg-1',
              _secrets_id: 'secret-1',
              CustomerId: '123',
              AuthType: { service_account: { ServiceAccountKey: '**********' } },
            }}
            onChange={onChange}
            isEditingExisting
          />
        )
      );

      await reuseFrom([
        sourceDataMart({
          CustomerId: '999',
          // A stored item can still hold values in its variant; the server refuses any beside a Credential.
          AuthType: { oauth2: { ClientId: 'public-id' }, service_account: {} },
          _credential_id: 'ads-oauth',
        }),
      ]);

      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith({
          _id: 'cfg-1',
          CustomerId: '999',
          AuthType: { oauth2: {} },
          _credential_id: 'ads-oauth',
        });
      });
    });

    it.each([
      {
        name: 'the member cannot use it',
        credentials: () => [
          { ...credential('ads-oauth', 'source:GoogleAds:oauth2'), canUse: false },
        ],
        message: 'Its Credential is not available to you: select a Credential.',
      },
      {
        name: 'it is disabled',
        credentials: () => [
          { ...credential('ads-oauth', 'source:GoogleAds:oauth2'), enabled: false },
        ],
        message: 'Its Credential is not available to you: select a Credential.',
      },
      {
        name: 'the member does not have it',
        credentials: () => [],
        message: 'Its Credential is not available to you: select a Credential.',
      },
      {
        name: 'the Credentials cannot be loaded',
        credentials: null,
        message: 'Your Credentials could not be loaded: select a Credential.',
      },
    ])('takes only the settings when $name', async ({ credentials, message }) => {
      credentialsState.credentials = [
        credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
      ];
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            initial={{ _id: 'cfg-1', AuthType: { service_account: {} }, _credential_id: 'ads-sa' }}
            onChange={onChange}
            isEditingExisting
          />
        )
      );

      await reuseFrom(
        [
          sourceDataMart({
            _id: 'cfg-src',
            CustomerId: '999',
            AuthType: { oauth2: {} },
            _credential_id: 'ads-oauth',
          }),
        ],
        {
          list: credentials
            ? () => Promise.resolve({ credentials: credentials() as never, unavailable: [] })
            : () => Promise.reject(new Error('offline')),
        }
      );

      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(`Copied the settings of Ads EU. ${message}`);
      });
      // The copy's toast says what failed; the generic error toast stays off for this read.
      expect(credentialsService.list).toHaveBeenCalledWith({ skipErrorToast: true });
      expect(onChange).toHaveBeenLastCalledWith({
        _id: 'cfg-1',
        CustomerId: '999',
        AuthType: { service_account: {} },
        _credential_id: 'ads-sa',
      });
      expect(trackEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'configuration_reused', label: 'without-credential' })
      );
    });

    it('from a Data Mart with no Credential takes the shown settings it can read', async () => {
      const onChange = vi.fn();
      render(
        inDataMart(<Harness initial={{ _id: 'cfg-1', CustomerId: '123' }} onChange={onChange} />)
      );

      await reuseFrom([
        sourceDataMart({
          _secrets_id: 'secret-9',
          CustomerId: '**********',
          AuthType: { oauth2: { RefreshToken: '**********' } },
          Legacy: 'not in the specification',
        }),
      ]);

      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(
          'Copied the settings of Ads EU. It has no Credential yet: select a Credential.'
        );
      });
      expect(credentialsService.list).not.toHaveBeenCalled();
      // Nothing it could read was copied: the masked value and the unshown field stay out.
      expect(onChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ _id: 'cfg-1', CustomerId: '123' })
      );
      const last = onChange.mock.lastCall?.[0] as Record<string, unknown>;
      expect(last).not.toHaveProperty('Legacy');
      expect(last).not.toHaveProperty('_secrets_id');
    });

    it('a custom connector takes the Credential only when it fits this version, and never a key value', async () => {
      builderApi.credentialRequirement.mockResolvedValue({
        hosts: ['api.example.com'],
        keyParameters: ['ClientId'],
        selectionParameter: 'Mode',
        fieldList: [],
      });
      builderApi.fittingCredentials.mockResolvedValue([
        {
          id: 'cc-fit',
          title: 'Fits',
          hosts: ['api.example.com'],
          fieldKeys: ['ClientId'],
          refusal: null,
        },
        {
          id: 'cc-unfit',
          title: 'Unfit',
          hosts: ['other.example.com'],
          fieldKeys: [],
          refusal: { reason: 'unfit', message: 'Hosts differ' },
        },
      ]);
      credentialsState.credentials = [
        credential('cc-fit', 'custom-connector', 'Fitting key'),
        credential('cc-unfit', 'custom-connector', 'Other key'),
      ];
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={customSpecification}
            initial={{ _id: 'cfg-1', Mode: 'oauth' }}
            pinnedVersion={3}
            onChange={onChange}
          />
        )
      );
      await screen.findByRole('combobox', { name: 'Credential' });

      // A parameter the source's version kept plain is a key here.
      await reuseFrom([
        sourceDataMart(
          { Mode: 'oauth', ClientId: 'plain-in-v1', Account: 'acc-9', _credential_id: 'cc-fit' },
          { connectorName: 'MyApi' }
        ),
      ]);

      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith({
          _id: 'cfg-1',
          Mode: 'oauth',
          Account: 'acc-9',
          _credential_id: 'cc-fit',
        });
      });
      expect(builderApi.fittingCredentials).toHaveBeenLastCalledWith({
        connectorName: 'MyApi',
        version: 3,
        selection: 'oauth',
      });

      await reuseFrom(
        [
          sourceDataMart(
            { Mode: 'oauth', Account: 'acc-7', _credential_id: 'cc-unfit' },
            { title: 'Other API', connectorName: 'MyApi' }
          ),
        ],
        { title: 'Other API' }
      );

      await waitFor(() => {
        expect(toastMock).toHaveBeenCalledWith(
          'Copied the settings of Other API. Its Credential does not fit this connector version: select a Credential.'
        );
        // onChange comes from an effect after the toast, so it is waited for too.
        expect(onChange).toHaveBeenLastCalledWith({
          _id: 'cfg-1',
          Mode: 'oauth',
          Account: 'acc-7',
          _credential_id: 'cc-fit',
        });
      });
    });

    it('applies only the latest copy when an earlier one is still reading the Credentials', async () => {
      credentialsState.credentials = [
        credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
        credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads sign-in'),
      ];
      let release: () => void = () => undefined;
      const slowList = () =>
        new Promise<Awaited<ReturnType<typeof credentialsService.list>>>(resolve => {
          release = () => {
            resolve({ credentials: credentialsState.credentials as never, unavailable: [] });
          };
        });
      const onChange = vi.fn();
      render(
        inDataMart(<Harness initial={{ _id: 'cfg-1', CustomerId: '123' }} onChange={onChange} />)
      );
      const dataMarts = [
        sourceDataMart({
          CustomerId: '111',
          AuthType: { oauth2: {} },
          _credential_id: 'ads-oauth',
        }),
        sourceDataMart({ CustomerId: '222' }, { id: 'dm-3', title: 'Ads US' }),
      ];

      await reuseFrom(dataMarts, { list: slowList });
      await reuseFrom(dataMarts, { title: 'Ads US', list: slowList });
      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ CustomerId: '222' }));
      });
      await act(async () => {
        release();
        await Promise.resolve();
      });

      expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ CustomerId: '222' }));
      expect(onChange).not.toHaveBeenCalledWith(expect.objectContaining({ CustomerId: '111' }));
    });

    it('reads the cached Credentials again when the reused one is newer than them', async () => {
      // The cache predates a Credential shared with the member after the page loaded.
      credentialsState.credentials = [
        credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
      ];
      credentialsState.refetch.mockClear();
      const onChange = vi.fn();
      render(
        inDataMart(
          <Harness
            initial={{ _id: 'cfg-1', AuthType: { service_account: {} } }}
            onChange={onChange}
            isEditingExisting
          />
        )
      );

      await reuseFrom(
        [
          sourceDataMart({
            CustomerId: '999',
            AuthType: { oauth2: {} },
            _credential_id: 'ads-oauth',
          }),
        ],
        {
          list: () =>
            Promise.resolve({
              credentials: [
                ...credentialsState.credentials,
                credential('ads-oauth', 'source:GoogleAds:oauth2', 'Shared sign-in'),
              ] as never,
              unavailable: [],
            }),
        }
      );

      await waitFor(() => {
        expect(onChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ _credential_id: 'ads-oauth' })
        );
      });
      expect(credentialsState.refetch).toHaveBeenCalledTimes(1);
    });

    it('says the list could not be loaded instead of saying no Data Mart exists', async () => {
      render(inDataMart(<Harness />));

      vi.spyOn(dataMartService, 'getDataMartsByConnectorName').mockRejectedValue(new Error('500'));
      fireEvent.pointerDown(
        await screen.findByRole('button', { name: /Reuse from another Data/ }),
        {
          button: 0,
          ctrlKey: false,
        }
      );

      expect(await within(document.body).findByRole('alert')).toHaveTextContent(
        'Could not load Data Marts'
      );
      expect(within(document.body).queryByText('No matching Data Marts')).not.toBeInTheDocument();
    });

    it('does not offer the Data Mart being edited', async () => {
      render(inDataMart(<Harness />));

      vi.spyOn(dataMartService, 'getDataMartsByConnectorName').mockResolvedValue([
        sourceDataMart({ CustomerId: '1' }, { id: 'dm-1', title: 'This one' }),
      ]);
      fireEvent.pointerDown(screen.getByRole('button', { name: /Reuse from another Data/ }), {
        button: 0,
        ctrlKey: false,
      });

      expect(await within(document.body).findByText('No matching Data Marts')).toBeInTheDocument();
      expect(within(document.body).getByText(/that you can open/)).toBeInTheDocument();
    });
  });
});

describe('ConfigurationStep lists', () => {
  const authType: ConnectorSpecificationResponseApiDto = {
    name: 'AuthType',
    title: 'Auth Type',
    requiredType: RequiredType.OBJECT,
    required: true,
    oneOf: [
      {
        label: 'OAuth2',
        value: 'oauth2',
        requiredType: RequiredType.OBJECT,
        attributes: ['OAUTH_FLOW'],
        items: {
          RefreshToken: {
            name: 'RefreshToken',
            title: 'Refresh Token',
            requiredType: RequiredType.STRING,
            required: true,
            attributes: ['SECRET'],
          },
        },
      },
      {
        label: 'Service Account',
        value: 'service_account',
        requiredType: RequiredType.OBJECT,
        items: {
          ServiceAccountKey: {
            name: 'ServiceAccountKey',
            title: 'Service Account Key',
            requiredType: RequiredType.STRING,
            required: true,
            attributes: ['SECRET'],
          },
        },
      },
    ],
  };
  const customerId: ConnectorSpecificationResponseApiDto = {
    name: 'CustomerId',
    title: 'Customer ID',
    requiredType: RequiredType.STRING,
    required: true,
  };
  const customerList: ConnectorSpecificationResponseApiDto = {
    ...customerId,
    attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'],
  };
  const list = (name: string, extra: Partial<ConnectorSpecificationResponseApiDto> = {}) => ({
    name,
    title: name,
    requiredType: RequiredType.STRING,
    required: true,
    attributes: ['DYNAMIC_OPTIONS'],
    ...extra,
  });
  const customConnector: ConnectorListItem = {
    name: 'MyApi',
    displayName: 'My API',
    description: '',
    logoBase64: null,
    docUrl: null,
    isCustom: true,
    id: 'cdef-1',
    version: 2,
  };
  const customers = listed([{ value: '111', label: 'Shop EU' }]);

  function Harness({
    initial = {},
    connectorItem = connector,
    specification,
    ...props
  }: Partial<Parameters<typeof ConfigurationStep>[0]> & {
    initial?: Record<string, unknown>;
    connectorItem?: ConnectorListItem;
    specification: ConnectorSpecificationResponseApiDto[];
  }) {
    const [configuration, setConfiguration] = useState<Record<string, unknown>>(initial);
    return (
      <ConfigurationStep
        connector={connectorItem}
        connectorSpecification={specification}
        initialConfiguration={configuration}
        onConfigurationChange={setConfiguration}
        {...props}
      />
    );
  }

  /** Lets the debounce of every list pass. */
  const settle = () =>
    act(async () => {
      await new Promise(resolve => setTimeout(resolve, 500));
    });

  const expectBefore = (first: Element, second: Element) => {
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Credential first', () => {
    it('puts the Credential field before the first field', () => {
      render(inDataMart(<Harness specification={[customerId, authType]} />));

      expectBefore(
        screen.getByRole('group', { name: 'Credential' }),
        screen.getByRole('textbox', { name: 'Customer ID *' })
      );
    });

    it('puts the Credential field first also when the first key field is in Advanced Settings', () => {
      render(
        inDataMart(
          <Harness
            specification={[
              customerId,
              {
                name: 'ApiKey',
                title: 'API Key',
                requiredType: RequiredType.STRING,
                attributes: ['SECRET', 'ADVANCED'],
              },
            ]}
          />
        )
      );

      expectBefore(
        screen.getByRole('group', { name: 'Credential' }),
        screen.getByRole('textbox', { name: 'Customer ID *' })
      );
    });

    it('shows no Credential field for a connector without key fields', () => {
      render(inDataMart(<Harness specification={[customerId]} />));

      expect(screen.getByRole('textbox', { name: 'Customer ID *' })).toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Credential' })).not.toBeInTheDocument();
      expect(screen.queryByRole('combobox', { name: 'Credential' })).not.toBeInTheDocument();
    });
  });

  it('a list waits for a Credential when the form shows a Credential field', async () => {
    credentialsState.credentials = [
      credential('ads-oauth', 'source:GoogleAds:oauth2', 'Ads account'),
      credential('ads-sa', 'source:GoogleAds:service_account', 'Ads robot'),
    ];
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(customers);
    render(inDataMart(<Harness specification={[customerList, authType]} />));

    await settle();
    expect(previewSpy).not.toHaveBeenCalled();

    await selectCredential('Ads account');
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledWith(
        'GoogleAds',
        'CustomerId',
        expect.objectContaining({ _credential_id: 'ads-oauth' }),
        expect.anything(),
        'dm-1',
        undefined
      );
    });
  });

  it('a list of a connector without a Credential field does not wait for one', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(customers);
    render(inDataMart(<Harness specification={[customerList]} />));

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('on an old inline key', () => {
    it('a MULTIPLE list waits for a Credential', async () => {
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValue(customers);
      render(
        inDataMart(
          <Harness
            specification={[customerList, authType]}
            initial={{
              _id: 'cfg-1',
              _secrets_id: 'secret-1',
              CustomerId: '111',
              AuthType: { service_account: { ServiceAccountKey: '**********' } },
            }}
            isEditingExisting
          />
        )
      );

      expect(
        await screen.findByText('Uses its own key until you select a Credential')
      ).toBeInTheDocument();
      await settle();
      expect(previewSpy).not.toHaveBeenCalled();
    });

    it('Google Sheets keeps its tab list', async () => {
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValue(listed([{ value: 'Data', label: 'Data' }]));
      render(
        inDataMart(
          <Harness
            connectorItem={googleSheetsConnector}
            specification={[
              authType,
              list('SpreadsheetId', { optionsDependsOn: ['AuthType'] }),
              list('SheetName', { optionsDependsOn: ['AuthType', 'SpreadsheetId'] }),
            ]}
            initial={{
              _id: 'cfg-1',
              AuthType: { service_account: { ServiceAccountKey: '**********' } },
              SpreadsheetId: 'sheet-1',
            }}
            isEditingExisting
          />
        )
      );

      await waitFor(() => {
        expect(previewSpy).toHaveBeenCalledWith(
          'GoogleSheets',
          'SheetName',
          expect.objectContaining({ SpreadsheetId: 'sheet-1' }),
          expect.anything(),
          'dm-1',
          undefined
        );
      });
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });

    it('a custom connector list waits for a Credential', async () => {
      builderApi.credentialRequirement.mockResolvedValue({
        hosts: ['api.example.com'],
        keyParameters: ['Token'],
        fieldList: [],
      });
      builderApi.fittingCredentials.mockResolvedValue([]);
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValue(customers);
      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={[
              {
                name: 'Token',
                title: 'API Token',
                requiredType: RequiredType.STRING,
                required: true,
                attributes: ['SECRET'],
              },
              list('Account'),
            ]}
            initial={{ _id: 'cfg-1', _secrets_id: 'secret-1', Token: '**********' }}
            isEditingExisting
          />
        )
      );

      expect(
        await screen.findByText('Uses its own key until you select a Credential')
      ).toBeInTheDocument();
      await settle();
      expect(previewSpy).not.toHaveBeenCalled();
    });
  });

  it('a list waits only for its required dependencies and reloads when any of them changes', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(customers);
    render(
      inDataMart(
        <Harness
          specification={[
            { name: 'Region', title: 'Region', requiredType: RequiredType.STRING, required: true },
            { name: 'Filter', title: 'Filter', requiredType: RequiredType.STRING },
            list('Account', { optionsDependsOn: ['Region', 'Filter'] }),
          ]}
        />
      )
    );

    await settle();
    expect(previewSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByRole('textbox', { name: 'Region *' }), {
      target: { value: 'eu' },
    });
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(screen.getByRole('textbox', { name: 'Filter' }), {
      target: { value: 'shop' },
    });
    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('custom connector', () => {
    beforeEach(() => {
      builderApi.credentialRequirement.mockResolvedValue({
        hosts: ['api.example.com'],
        keyParameters: [],
        fieldList: [],
      });
    });

    it('sends the pinned version and reloads the list when the version changes', async () => {
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValue(customers);
      function Versions() {
        const [version, setVersion] = useState(3);
        return (
          <>
            <button
              onClick={() => {
                setVersion(4);
              }}
            >
              switch
            </button>
            <Harness
              connectorItem={customConnector}
              specification={[list('Account')]}
              pinnedVersion={version}
            />
          </>
        );
      }
      render(inDataMart(<Versions />));

      await waitFor(() => {
        expect(previewSpy).toHaveBeenLastCalledWith(
          'MyApi',
          'Account',
          expect.anything(),
          expect.anything(),
          'dm-1',
          3
        );
      });

      fireEvent.click(screen.getByRole('button', { name: 'switch' }));
      await waitFor(() => {
        expect(previewSpy).toHaveBeenLastCalledWith(
          'MyApi',
          'Account',
          expect.anything(),
          expect.anything(),
          'dm-1',
          4
        );
      });
    });

    it('sends the version its specification was loaded for when it follows the active one', async () => {
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValue(customers);
      render(
        inDataMart(<Harness connectorItem={customConnector} specification={[list('Account')]} />)
      );

      // Not the Data Mart's saved pin: the form shows the active version, 2.
      await waitFor(() => {
        expect(previewSpy).toHaveBeenLastCalledWith(
          'MyApi',
          'Account',
          expect.anything(),
          expect.anything(),
          'dm-1',
          2
        );
      });
    });

    it('loads its lists one at a time', async () => {
      let resolveFirst: (value: ReturnType<typeof listed>) => void = () => undefined;
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockReturnValueOnce(
          new Promise(resolve => {
            resolveFirst = resolve;
          })
        )
        .mockResolvedValue(customers);
      render(
        inDataMart(
          <Harness
            connectorItem={customConnector}
            specification={[list('Account'), list('Project')]}
          />
        )
      );

      await waitFor(() => {
        expect(previewSpy).toHaveBeenCalledTimes(1);
      });
      await settle();
      expect(previewSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveFirst(customers);
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(previewSpy).toHaveBeenCalledTimes(2);
      });
    });
  });

  it('holds every list above its field: a list in closed Advanced Settings loads once', async () => {
    const previewSpy = vi
      .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
      .mockResolvedValue(listed([{ value: 'p1', label: 'Main project' }]));
    render(
      inDataMart(
        <Harness
          specification={[
            customerId,
            list('Project', { required: false, attributes: ['DYNAMIC_OPTIONS', 'ADVANCED'] }),
          ]}
          initial={{ Project: 'p1' }}
        />
      )
    );

    await waitFor(() => {
      expect(previewSpy).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Advanced Settings' }));
    const combobox = await screen.findByRole('combobox', { name: 'Project' });
    expect(combobox).toBeEnabled();
    expect(combobox).toHaveTextContent('Main project');
    expect(previewSpy).toHaveBeenCalledTimes(1);
  });

  describe('fill-ins', () => {
    const region: ConnectorSpecificationResponseApiDto = {
      name: 'Region',
      title: 'Region',
      requiredType: RequiredType.STRING,
      required: true,
    };

    interface Report {
      configuration: Record<string, unknown>;
      automatic: boolean;
    }

    /** Records each report and whether it is automatic, as ConnectorEditForm reads it. */
    function Reporting({
      reports,
      initial = {},
      specification,
      ...props
    }: Partial<Parameters<typeof ConfigurationStep>[0]> & {
      reports: Report[];
      initial?: Record<string, unknown>;
      specification: ConnectorSpecificationResponseApiDto[];
    }) {
      const [configuration, setConfiguration] = useState<Record<string, unknown>>(initial);
      const onConfigurationChange = useCallback(
        (next: Record<string, unknown>, automatic?: boolean) => {
          reports.push({ configuration: next, automatic: automatic === true });
          setConfiguration(next);
        },
        [reports]
      );
      return (
        <ConfigurationStep
          connector={connector}
          connectorSpecification={specification}
          initialConfiguration={configuration}
          onConfigurationChange={onConfigurationChange}
          {...props}
        />
      );
    }

    it('reports the picked, typed and filled-in values of each list to the form', async () => {
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockImplementation(
        (_connector, field) =>
          Promise.resolve(
            field === 'CustomerId'
              ? listed([
                  { value: '111', label: 'Shop EU' },
                  { value: '222', label: 'Shop US' },
                ])
              : listed([{ value: 'eu', label: 'Europe' }])
          )
      );
      const onListValueCounts = vi.fn();
      render(
        inDataMart(
          <Harness
            specification={[customerList, list('Region')]}
            initial={{ CustomerId: '111,222,999' }}
            onListValueCounts={onListValueCounts}
          />
        )
      );

      await waitFor(() => {
        expect(onListValueCounts).toHaveBeenLastCalledWith({
          CustomerId: { picked: 2, typed: 1, auto: 0 },
          Region: { picked: 0, typed: 0, auto: 1 },
        });
      });
    });

    it('fills in the one option of a required empty field, which alone does not make the form dirty', async () => {
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
        customers
      );
      const reports: Report[] = [];
      render(inDataMart(<Reporting reports={reports} specification={[customerList, region]} />));

      expect(await screen.findByText('Only customer available.')).toHaveClass(
        'text-muted-foreground'
      );
      expect(screen.getByText('Shop EU')).toBeInTheDocument();
      await waitFor(() => {
        expect(reports).toEqual([{ configuration: { CustomerId: '111' }, automatic: true }]);
      });

      fireEvent.click(screen.getByRole('button', { name: 'Remove Shop EU' }));

      expect(screen.queryByText('Only customer available.')).not.toBeInTheDocument();
      expect(reports.at(-1)).toEqual({ configuration: { CustomerId: '' }, automatic: false });
      // A value the member cleared is not filled in again from the same list.
      await settle();
      expect(screen.queryByText('Shop EU')).not.toBeInTheDocument();
      expect(reports.at(-1)?.configuration).toEqual({ CustomerId: '' });

      // The same value picked by the member is the member's value: no hint.
      fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Customer ID *' }));
      fireEvent.click(await within(document.body).findByRole('option', { name: /^Shop EU/ }));
      expect(reports.at(-1)).toEqual({ configuration: { CustomerId: '111' }, automatic: false });
      expect(screen.queryByText('Only customer available.')).not.toBeInTheDocument();
    });

    it('a member edit that renders together with a fill-in makes the form dirty', async () => {
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
        customers
      );
      const reports: Report[] = [];
      let edited = false;
      // The field reports its label in the same effect flush as the fill-in, so both updates render together.
      const editInTheSameRender = (field: string) => {
        if (field !== 'CustomerId' || edited) return;
        edited = true;
        fireEvent.change(screen.getByRole('textbox', { name: 'Region *' }), {
          target: { value: 'eu' },
        });
      };
      render(
        inDataMart(
          <Reporting
            reports={reports}
            specification={[customerList, region]}
            onOptionLabelChange={editInTheSameRender}
          />
        )
      );

      expect(await screen.findByText('Only customer available.')).toBeInTheDocument();
      await waitFor(() => {
        expect(reports).toEqual([
          { configuration: { CustomerId: '111', Region: 'eu' }, automatic: false },
        ]);
      });
    });

    it('a fill-in cleared to an empty configuration does not mark the next member edit automatic', async () => {
      builderApi.credentialRequirement.mockResolvedValue({
        hosts: ['api.example.com'],
        keyParameters: [],
        fieldList: [],
      });
      const previewSpy = vi
        .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValueOnce(listed([{ value: 'a1', label: 'Main account' }]))
        .mockResolvedValue(
          listed([
            { value: 'a2', label: 'US account' },
            { value: 'a3', label: 'Canada account' },
          ])
        );
      const reports: Report[] = [];
      function Versions() {
        const [version, setVersion] = useState(3);
        return (
          <>
            <button
              onClick={() => {
                setVersion(4);
              }}
            >
              switch
            </button>
            <Reporting
              reports={reports}
              connector={customConnector}
              specification={[list('Account')]}
              pinnedVersion={version}
            />
          </>
        );
      }
      render(inDataMart(<Versions />));

      expect(await screen.findByText('Only option available.')).toBeInTheDocument();
      // The hint renders before the echo effect reports the fill-in.
      await waitFor(() => {
        expect(reports).toEqual([{ configuration: { Account: 'a1' }, automatic: true }]);
      });

      // The version is in the list key, so the fill-in is cleared and the configuration is empty.
      fireEvent.click(screen.getByRole('button', { name: 'switch' }));
      await waitFor(() => {
        expect(previewSpy).toHaveBeenLastCalledWith(
          'MyApi',
          'Account',
          {},
          expect.anything(),
          'dm-1',
          4
        );
      });
      fireEvent.click(await screen.findByRole('combobox', { name: /^Account/ }));
      fireEvent.click(await within(document.body).findByRole('option', { name: /^US account/ }));

      expect(reports.at(-1)).toEqual({ configuration: { Account: 'a2' }, automatic: false });
    });

    it('a fill-in that changes nothing leaves no automatic flag behind', async () => {
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
        customers
      );
      const reports: Report[] = [];
      render(
        inDataMart(
          <Reporting
            reports={reports}
            specification={[customerList, region]}
            initial={{ _id: 'cfg-1', CustomerId: '111' }}
            isEditingExisting
          />
        )
      );

      expect(await screen.findByText('Shop EU')).toBeInTheDocument();
      await settle();
      expect(reports).toEqual([]);

      fireEvent.change(screen.getByRole('textbox', { name: 'Region *' }), {
        target: { value: 'eu' },
      });

      expect(reports.at(-1)).toEqual({
        configuration: { _id: 'cfg-1', CustomerId: '111', Region: 'eu' },
        automatic: false,
      });
      expect(screen.queryByText('Only customer available.')).not.toBeInTheDocument();
    });

    it('never replaces a saved value', async () => {
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
        customers
      );
      const reports: Report[] = [];
      render(
        inDataMart(
          <Reporting
            reports={reports}
            specification={[customerList]}
            initial={{ _id: 'cfg-1', CustomerId: '999' }}
            isEditingExisting
          />
        )
      );

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '"999" was not found among the available customers.'
      );
      await settle();
      expect(reports).toEqual([]);
      expect(screen.queryByText('Shop EU')).not.toBeInTheDocument();
      expect(screen.queryByText('Only customer available.')).not.toBeInTheDocument();
    });

    it('never replaces a value typed while the list loads', async () => {
      let resolveList: (value: typeof customers) => void = () => undefined;
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockReturnValue(
        new Promise(resolve => {
          resolveList = resolve;
        })
      );
      const reports: Report[] = [];
      render(inDataMart(<Reporting reports={reports} specification={[customerList]} />));

      const input = screen.getByRole('combobox', { name: 'Customer ID *' });
      fireEvent.mouseDown(input);
      fireEvent.change(input, { target: { value: '42' } });
      fireEvent.click(await screen.findByText('Use "42"'));
      await settle();
      await act(async () => {
        resolveList(customers);
        await Promise.resolve();
      });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        '"42" was not found among the available customers.'
      );
      expect(reports.at(-1)).toEqual({ configuration: { CustomerId: '42' }, automatic: false });
      expect(screen.queryByText('Only customer available.')).not.toBeInTheDocument();
    });

    it('a dependency change clears the fill-in, and the old list does not fill it in again', async () => {
      let resolveSecond: (value: ReturnType<typeof listed>) => void = () => undefined;
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValueOnce(listed([{ value: 'a1', label: 'Main account' }]))
        .mockReturnValueOnce(
          new Promise(resolve => {
            resolveSecond = resolve;
          })
        );
      const reports: Report[] = [];
      render(
        inDataMart(
          <Reporting
            reports={reports}
            specification={[region, list('Account', { optionsDependsOn: ['Region'] })]}
          />
        )
      );
      const regionInput = screen.getByRole('textbox', { name: 'Region *' });

      fireEvent.change(regionInput, { target: { value: 'eu' } });
      expect(await screen.findByText('Only account available.')).toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /^Account/ })).toHaveTextContent('Main account');
      await waitFor(() => {
        expect(reports.at(-1)).toEqual({
          configuration: { Region: 'eu', Account: 'a1' },
          automatic: true,
        });
      });

      fireEvent.change(regionInput, { target: { value: 'us' } });
      expect(reports.at(-2)).toEqual({
        configuration: { Region: 'us', Account: 'a1' },
        automatic: false,
      });
      expect(reports.at(-1)).toEqual({ configuration: { Region: 'us' }, automatic: true });
      expect(screen.queryByText('Only account available.')).not.toBeInTheDocument();

      // The old one-option list stays on screen while the new one loads.
      await settle();
      expect(screen.getByRole('combobox', { name: /^Account/ })).not.toHaveTextContent(
        'Main account'
      );
      expect(reports.at(-1)?.configuration).toEqual({ Region: 'us' });

      await act(async () => {
        resolveSecond(
          listed([
            { value: 'a2', label: 'US account' },
            { value: 'a3', label: 'Canada account' },
          ])
        );
        await Promise.resolve();
      });
      await settle();
      expect(reports.at(-1)?.configuration).toEqual({ Region: 'us' });
    });

    /** Picks a value of a MULTIPLE field, then closes the list, which hides the rest of the page. */
    const pick = async (field: string, label: string) => {
      const input = screen.getByRole('combobox', { name: field });
      fireEvent.mouseDown(input);
      fireEvent.click(
        await within(document.body).findByRole('option', { name: new RegExp(`^${label}`) })
      );
      fireEvent.keyDown(input, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      });
    };

    it('a value copied from another Data Mart stays when it equals an earlier fill-in', async () => {
      toastMock.mockClear();
      vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
        .mockResolvedValueOnce(listed([{ value: 'a1', label: 'Main account' }]))
        .mockResolvedValue(
          listed([
            { value: 'a1', label: 'Main account' },
            { value: 'a2', label: 'US account' },
          ])
        );
      const reports: Report[] = [];
      render(
        inDataMart(
          <Reporting
            reports={reports}
            specification={[region, list('Account', { optionsDependsOn: ['Region'] })]}
          />
        )
      );
      fireEvent.change(screen.getByRole('textbox', { name: 'Region *' }), {
        target: { value: 'eu' },
      });
      expect(await screen.findByText('Only account available.')).toBeInTheDocument();

      await reuseFrom([sourceDataMart({ Region: 'us', Account: 'a1' })]);
      await waitFor(() => {
        expect(toastMock).toHaveBeenCalled();
      });
      await settle();

      expect(reports.at(-1)).toEqual({
        configuration: { Region: 'us', Account: 'a1' },
        automatic: false,
      });
      expect(screen.queryByText('Only account available.')).not.toBeInTheDocument();
    });

    describe('fills of picked options', () => {
      const loginCustomerId: ConnectorSpecificationResponseApiDto = {
        name: 'LoginCustomerId',
        title: 'Login Customer ID',
        requiredType: RequiredType.STRING,
        required: false,
        parse: { strip: '-' },
      };
      const managed = listed([
        { value: '111', label: 'Shop EU (manager: 900)', fills: { LoginCustomerId: '900' } },
        { value: '222', label: 'Shop US (manager: 901)', fills: { LoginCustomerId: '901' } },
        { value: '333', label: 'Shop UK' },
      ]);
      const loginInput = () => screen.getByRole('textbox', { name: 'Login Customer ID' });

      it('fill an empty target and follow the first picked value; a pick makes the form dirty', async () => {
        vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
          managed
        );
        const reports: Report[] = [];
        render(
          inDataMart(
            <Reporting reports={reports} specification={[customerList, loginCustomerId]} />
          )
        );
        await settle();

        await pick('Customer ID *', 'Shop EU');
        expect(reports).toEqual([
          { configuration: { CustomerId: '111' }, automatic: false },
          { configuration: { CustomerId: '111', LoginCustomerId: '900' }, automatic: true },
        ]);
        expect(loginInput()).toHaveValue('900');

        await pick('Customer ID *', 'Shop US');
        expect(reports.at(-1)).toEqual({
          configuration: { CustomerId: '111,222', LoginCustomerId: '900' },
          automatic: false,
        });

        fireEvent.click(screen.getByRole('button', { name: 'Remove Shop EU (manager: 900)' }));
        expect(reports.at(-1)).toEqual({
          configuration: { CustomerId: '222', LoginCustomerId: '901' },
          automatic: true,
        });

        // A client reached directly carries no manager, so the filled one goes.
        fireEvent.click(screen.getByRole('button', { name: 'Remove Shop US (manager: 901)' }));
        await pick('Customer ID *', 'Shop UK');
        expect(reports.at(-1)).toEqual({ configuration: { CustomerId: '333' }, automatic: false });
        expect(loginInput()).toHaveValue('');
      });

      it('a saved target follows the picks when it holds their value, and stays when it does not', async () => {
        vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
          managed
        );
        for (const [saved, afterShopUs, afterShopUk] of [
          ['900', '901', ''],
          // Matches the picks by the field's own parse rule, as a run reads it.
          ['9-00', '901', ''],
          ['777', '777', '777'],
        ]) {
          const reports: Report[] = [];
          const { unmount } = render(
            inDataMart(
              <Reporting
                reports={reports}
                specification={[customerList, loginCustomerId]}
                initial={{ _id: 'cfg-1', CustomerId: '111', LoginCustomerId: saved }}
                isEditingExisting
              />
            )
          );
          await settle();
          expect(reports).toEqual([]);

          fireEvent.click(screen.getByRole('button', { name: 'Remove Shop EU (manager: 900)' }));
          await pick('Customer ID *', 'Shop US');
          expect(loginInput()).toHaveValue(afterShopUs);

          fireEvent.click(screen.getByRole('button', { name: 'Remove Shop US (manager: 901)' }));
          await pick('Customer ID *', 'Shop UK');
          expect(loginInput()).toHaveValue(afterShopUk);
          unmount();
        }
      });

      it('a target copied from another Data Mart with the value of the picks follows them', async () => {
        toastMock.mockClear();
        vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
          managed
        );
        render(
          inDataMart(<Reporting reports={[]} specification={[customerList, loginCustomerId]} />)
        );
        await settle();
        await pick('Customer ID *', 'Shop EU');
        expect(loginInput()).toHaveValue('900');

        await reuseFrom([sourceDataMart({ CustomerId: '111', LoginCustomerId: '900' })]);
        await waitFor(() => {
          expect(toastMock).toHaveBeenCalled();
        });
        await settle();

        fireEvent.click(screen.getByRole('button', { name: 'Remove Shop EU (manager: 900)' }));
        await pick('Customer ID *', 'Shop US');
        expect(loginInput()).toHaveValue('901');
      });

      it('do not replace a typed target', async () => {
        vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
          managed
        );
        const reports: Report[] = [];
        render(
          inDataMart(
            <Reporting reports={reports} specification={[customerList, loginCustomerId]} />
          )
        );
        fireEvent.change(loginInput(), { target: { value: '777' } });
        await settle();

        await pick('Customer ID *', 'Shop EU');
        await settle();

        expect(reports.at(-1)).toEqual({
          configuration: { LoginCustomerId: '777', CustomerId: '111' },
          automatic: false,
        });
      });

      it('picked options of different fills show a warning that does not block Save', async () => {
        const accountIds: ConnectorSpecificationResponseApiDto = {
          name: 'AccountIDs',
          title: 'Account ID(s)',
          requiredType: RequiredType.STRING,
          required: true,
          attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'],
        };
        const customerTarget: ConnectorSpecificationResponseApiDto = {
          name: 'CustomerID',
          title: 'Customer ID',
          requiredType: RequiredType.STRING,
          required: true,
        };
        const accounts = listed([
          { value: '1', label: 'Alpha (customer: 10)', fills: { CustomerID: '10' } },
          { value: '3', label: 'Gamma (customer: 20)', fills: { CustomerID: '20' } },
        ]);
        const cases = [
          {
            specification: [customerList, loginCustomerId],
            list: managed,
            field: 'Customer ID *',
            labels: ['Shop EU', 'Shop US'],
            warning: 'Pick customers of one manager. The connector reads one Login Customer ID.',
          },
          {
            specification: [accountIds, customerTarget],
            list: accounts,
            field: 'Account ID(s) *',
            labels: ['Alpha', 'Gamma'],
            warning: 'Pick accounts of one customer. The connector reads one Customer ID.',
          },
        ];
        for (const { specification, list: options, field, labels, warning } of cases) {
          vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockResolvedValue(
            options
          );
          const onValidationChange = vi.fn();
          const { unmount } = render(
            inDataMart(
              <Harness specification={specification} onValidationChange={onValidationChange} />
            )
          );
          await settle();

          await pick(field, labels[0]);
          expect(screen.queryByText(warning)).not.toBeInTheDocument();
          await pick(field, labels[1]);

          expect(screen.getByText(warning)).toHaveClass('text-warning');
          expect(screen.getByRole('combobox', { name: field })).toHaveAccessibleDescription(
            warning
          );
          expect(onValidationChange).toHaveBeenLastCalledWith(true);
          unmount();
        }
      });
    });

    describe('a Credential change', () => {
      beforeEach(() => {
        // The Credential list asks for the bundled connectors' logos.
        vi.spyOn(ConnectorApiService.prototype, 'getAvailableConnectors').mockResolvedValue([]);
        credentialsState.credentials = [
          credential('ads-a', 'source:GoogleAds:oauth2', 'Ads A'),
          credential('ads-b', 'source:GoogleAds:oauth2', 'Ads B'),
        ];
      });

      it('clears only untouched fill-ins; picked and typed values stay', async () => {
        const loginCustomerId: ConnectorSpecificationResponseApiDto = {
          name: 'LoginCustomerId',
          title: 'Login Customer ID',
          requiredType: RequiredType.STRING,
          required: false,
        };
        vi.spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions').mockImplementation(
          (_name, field, configuration) =>
            Promise.resolve(
              configuration._credential_id === 'ads-a'
                ? field === 'Account'
                  ? listed([{ value: 'a1', label: 'Main account' }])
                  : listed([
                      {
                        value: '111',
                        label: 'Shop EU (manager: 900)',
                        fills: { LoginCustomerId: '900' },
                      },
                      { value: '333', label: 'Shop UK' },
                    ])
                : field === 'Account'
                  ? listed([
                      { value: 'b1', label: 'B one' },
                      { value: 'b2', label: 'B two' },
                    ])
                  : listed([{ value: '444', label: 'Shop CA' }])
            )
        );
        const reports: Report[] = [];
        render(
          inDataMart(
            <Reporting
              reports={reports}
              specification={[authType, customerList, loginCustomerId, region, list('Account')]}
            />
          )
        );

        await selectCredential('Ads A');
        expect(await screen.findByText('Only account available.')).toBeInTheDocument();
        await pick('Customer ID *', 'Shop EU');
        fireEvent.change(screen.getByRole('textbox', { name: 'Region *' }), {
          target: { value: 'eu' },
        });
        expect(reports.at(-1)?.configuration).toMatchObject({
          Account: 'a1',
          CustomerId: '111',
          LoginCustomerId: '900',
          Region: 'eu',
        });

        await selectCredential('Ads B');
        await settle();

        expect(reports.at(-1)?.configuration).toEqual({
          AuthType: { oauth2: {} },
          _credential_id: 'ads-b',
          CustomerId: '111',
          Region: 'eu',
        });
        expect(await screen.findByRole('alert')).toHaveTextContent(
          '"111" was not found among the available customers.'
        );
        expect(screen.queryByText('Only account available.')).not.toBeInTheDocument();
      });

      it('a list for the old Credential that arrives after the change fills nothing', async () => {
        const pending: ((value: ReturnType<typeof listed>) => void)[] = [];
        const previewSpy = vi
          .spyOn(ConnectorApiService.prototype, 'previewConnectorFieldOptions')
          .mockImplementation(
            () =>
              new Promise(resolve => {
                pending.push(resolve);
              })
          );
        const reports: Report[] = [];
        render(
          inDataMart(<Reporting reports={reports} specification={[authType, list('Account')]} />)
        );

        await selectCredential('Ads A');
        await waitFor(() => {
          expect(previewSpy).toHaveBeenCalledTimes(1);
        });
        await selectCredential('Ads B');
        await act(async () => {
          pending[0](listed([{ value: 'a1', label: 'Main account' }]));
          await Promise.resolve();
        });
        await settle();

        expect(reports.at(-1)?.configuration).toEqual({
          AuthType: { oauth2: {} },
          _credential_id: 'ads-b',
        });
        expect(screen.queryByText('Only account available.')).not.toBeInTheDocument();
      });
    });
  });
});
