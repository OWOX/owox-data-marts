import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEffect } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import apiClient from '../../../../app/api/apiClient';
import { showApiErrorToast } from '../../../../shared/utils';
import { BuilderProvider } from '../../shared/model/context/BuilderProvider';
import type { TestInputs } from '../../shared/model/context/types';
import { useBuilder } from '../../shared/model/hooks/useBuilder';
import { ConnectorBuilderApiService } from '../../shared/api/connector-builder-api.service';
import type { ConnectorTestOptionsResultDto } from '../../shared/api/types';
import {
  createEmptyManifest,
  createEmptyNode,
  type BuilderManifest,
  type ManifestParameter,
} from '../../shared/model/manifest.types';
import { OptionsFromSection } from './OptionsFromSection';
import { ResultsDock } from './ResultsDock';

vi.mock('../../../../shared/utils', async importActual => ({
  ...(await importActual<typeof import('../../../../shared/utils')>()),
  showApiErrorToast: vi.fn(),
}));

vi.mock('../../../credentials', () => ({
  ConsumerCredentialField: (props: {
    value: string | null;
    onChange: (id: string) => void;
    onCreated?: (credential: { id: string }) => void;
  }) => (
    <>
      <span>Credential: {props.value ?? 'none'}</span>
      <button
        onClick={() => {
          props.onChange('c1');
        }}
      >
        Pick Credential
      </button>
      <button
        onClick={() => {
          props.onCreated?.({ id: 'c3' });
          props.onChange('c3');
        }}
      >
        Create Credential
      </button>
    </>
  ),
}));

const account = (attributes?: string[]): ManifestParameter => ({
  requiredType: 'string',
  isRequired: false,
  label: 'Ad account',
  attributes,
  optionsFrom: {
    request: { method: 'GET', path: '/accounts' },
    recordSelector: { recordPath: ['data'] },
    value: '{{ record.id }}',
    label: '{{ record.name }}',
  },
});

const draft = (extra: Partial<BuilderManifest> = {}): BuilderManifest => ({
  ...createEmptyManifest(),
  name: 'MyApi',
  baseUrl: 'https://api.example.com',
  parameters: {
    Token: { requiredType: 'string', isRequired: true, attributes: ['SECRET'] },
    Region: { requiredType: 'string', isRequired: false },
    Account: account(),
  },
  ...extra,
});

function Seed({ manifest, inputs }: { manifest: BuilderManifest; inputs?: Partial<TestInputs> }) {
  const { setManifest, setTestInputs } = useBuilder();
  useEffect(() => {
    setManifest(manifest);
    if (inputs) setTestInputs(inputs);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- seeds once
  }, []);
  return null;
}

function renderSection(manifest: BuilderManifest, inputs?: Partial<TestInputs>) {
  return render(
    <BuilderProvider>
      <Seed manifest={manifest} inputs={inputs} />
      <OptionsFromSection name='Account' onRemove={vi.fn()} />
    </BuilderProvider>
  );
}

const loaded = (result: Partial<ConnectorTestOptionsResultDto> = {}) =>
  vi.spyOn(ConnectorBuilderApiService.prototype, 'testOptions').mockResolvedValue({
    options: [],
    truncated: false,
    dropped: 0,
    ...result,
  });

const fitting = (ids: string[], keyParameters: string[] = ['Token']) => {
  const list = vi
    .spyOn(ConnectorBuilderApiService.prototype, 'fittingCredentials')
    .mockResolvedValue(ids.map(id => ({ id, title: id, hosts: [], fieldKeys: [], refusal: null })));
  vi.spyOn(ConnectorBuilderApiService.prototype, 'credentialRequirement').mockResolvedValue({
    hosts: ['api.example.com'],
    fieldList: [],
    keyParameters,
  });
  return list;
};

const loadButton = () => screen.findByRole('button', { name: 'Load options' });

describe('OptionsFromSection — Load options', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the test Credential without its key values and fits the whole draft', async () => {
    const list = fitting(['c1']);
    const testOptions = loaded();
    renderSection(draft({ nodes: { items: createEmptyNode() } }), {
      values: { Token: 'typed-key', Region: 'eu' },
      keysFrom: 'credential',
      credentialId: 'c1',
    });

    expect(await screen.findByText('Credential: c1')).toBeInTheDocument();
    fireEvent.click(await loadButton());

    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0]).toMatchObject({
      field: 'Account',
      credentialId: 'c1',
      configuration: { Region: 'eu' },
    });
    expect(testOptions.mock.calls[0][0].configuration).not.toHaveProperty('Token');
    expect(list).toHaveBeenCalled();
    for (const [query] of list.mock.calls) expect(query).not.toHaveProperty('node');
  });

  it('shows the Credential choice and waits for one that fits the whole draft', async () => {
    fitting(['c1']);
    const testOptions = loaded();
    renderSection(draft(), { keysFrom: 'credential', credentialId: 'c9' });

    expect(await screen.findByText('Credential: none')).toBeInTheDocument();
    expect(await loadButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Pick Credential' }));
    await waitFor(async () => {
      expect(await loadButton()).toBeEnabled();
    });
    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledWith(
        expect.objectContaining({ credentialId: 'c1' }),
        expect.anything()
      );
    });
  });

  it('warns that the keys go to a host over plain HTTP', async () => {
    fitting(['c1']);
    vi.spyOn(ConnectorBuilderApiService.prototype, 'credentialRequirement').mockResolvedValue({
      hosts: ['tracker.example.com'],
      fieldList: [],
      keyParameters: ['Token'],
      plainHttpHosts: ['tracker.example.com'],
    });
    renderSection(draft(), { keysFrom: 'credential', credentialId: 'c1' });

    expect(
      await screen.findByText(
        'This connector sends the keys to tracker.example.com over HTTP, without encryption.'
      )
    ).toBeInTheDocument();
    expect(await loadButton()).toBeEnabled();
  });

  it('sends the selection of a selective authentication like the Test', async () => {
    const testOptions = loaded();
    const parameters = {
      ...draft().parameters,
      AuthType: { requiredType: 'string', isRequired: false, default: 'apiKey' },
    } satisfies Record<string, ManifestParameter>;
    renderSection(
      draft({
        parameters,
        authentication: { type: 'selective', selectionParameter: 'AuthType', authenticators: {} },
      })
    );

    fireEvent.click(await loadButton());

    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0]).toMatchObject({ selection: 'apiKey' });
  });

  it('shows the list as the form shows it', async () => {
    loaded({
      options: [
        { value: '1', label: 'Alpha' },
        { value: '2', label: 'Beta' },
      ],
    });
    renderSection(draft());

    fireEvent.click(await loadButton());

    const field = await screen.findByRole('combobox', { name: 'Ad account' });
    // Prefixed, so the parameter name cannot clash with another id on the Builder page.
    expect(field).toHaveAttribute('id', 'load-options-Account');
    fireEvent.click(field);
    const rows = await screen.findAllByRole('option');
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('Alpha'),
      expect.stringContaining('Beta'),
    ]);
    expect(screen.queryByText(/Shows the first/)).not.toBeInTheDocument();
    expect(screen.queryByText(/values were left out/)).not.toBeInTheDocument();
  });

  it('shows a MULTIPLE list with chips, as the form does', async () => {
    loaded({ options: [{ value: '1', label: 'Alpha' }] });
    renderSection(draft({ parameters: { ...draft().parameters, Account: account(['MULTIPLE']) } }));

    fireEvent.click(await loadButton());

    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Ad account' }));
    expect((await screen.findAllByRole('option')).map(row => row.textContent)).toEqual([
      expect.stringContaining('Alpha'),
    ]);
  });

  it('shows the accounts.from parameter as the engine reads it: MULTIPLE, with its strip rule', async () => {
    loaded({ options: [{ value: '123', label: 'Alpha' }] });
    renderSection(draft({ accounts: { from: '{{ parameters.Account }}', parse: { strip: '-' } } }));

    fireEvent.click(await loadButton());

    const input = await screen.findByRole('combobox', { name: 'Ad account' });
    fireEvent.mouseDown(input);
    fireEvent.change(input, { target: { value: '1-2-3' } });
    expect((await screen.findAllByRole('option')).map(row => row.textContent)).toEqual([
      expect.stringContaining('Alpha'),
    ]);
    fireEvent.click(screen.getByRole('option', { name: /Alpha/ }));
    expect(await screen.findByRole('button', { name: 'Remove Alpha' })).toBeInTheDocument();
  });

  it('says when the list is cut and how many values were left out', async () => {
    loaded({
      options: Array.from({ length: 1500 }, (_, index) => ({
        value: String(index),
        label: `Account ${String(index)}`,
      })),
      truncated: true,
      dropped: 3,
    });
    renderSection(draft());

    fireEvent.click(await loadButton());

    expect(
      await screen.findByText('Shows the first 1,500. Type a value that is not in the list.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        '3 values were left out: they were empty, longer than 200 characters, or held a comma or a Credential value.'
      )
    ).toBeInTheDocument();
  });

  it('shows a refusal once, under the button and not in a toast', async () => {
    const adapter = apiClient.defaults.adapter;
    apiClient.defaults.adapter = (config: InternalAxiosRequestConfig) =>
      Promise.reject(
        new AxiosError('Request failed with status code 400', 'ERR_BAD_REQUEST', config, null, {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config,
          data: { statusCode: 400, message: 'The request to /accounts failed: 401.' },
        })
      );
    try {
      renderSection(draft());

      fireEvent.click(await loadButton());

      expect((await screen.findByRole('alert')).textContent).toBe(
        'The request to /accounts failed: 401.'
      );
      expect(showApiErrorToast).not.toHaveBeenCalled();
    } finally {
      apiClient.defaults.adapter = adapter;
    }
  });

  it('shows the error the route returns', async () => {
    vi.spyOn(ConnectorBuilderApiService.prototype, 'testOptions').mockRejectedValue(
      Object.assign(new Error('Request failed with status code 400'), {
        response: { data: { statusCode: 400, message: 'The request to /accounts failed: 401.' } },
      })
    );
    renderSection(draft());

    fireEvent.click(await loadButton());

    expect((await screen.findByRole('alert')).textContent).toBe(
      'The request to /accounts failed: 401.'
    );
    expect(screen.queryByRole('combobox', { name: 'Ad account' })).not.toBeInTheDocument();
  });

  it('is busy while a load runs, and cancels the request when the section closes', async () => {
    const answers: ((result: ConnectorTestOptionsResultDto) => void)[] = [];
    const testOptions = vi
      .spyOn(ConnectorBuilderApiService.prototype, 'testOptions')
      .mockImplementation(
        () =>
          new Promise(resolve => {
            answers.push(resolve);
          })
      );
    const { unmount } = renderSection(draft());
    const button = await loadButton();

    fireEvent.click(button);
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(button);
    expect(testOptions).toHaveBeenCalledTimes(1);

    await act(async () => {
      answers[0]({ options: [], truncated: false, dropped: 0 });
      await Promise.resolve();
    });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(2);
    });

    unmount();
    expect(testOptions.mock.calls[1][1]?.signal?.aborted).toBe(true);
  });

  it('drops the answer for the old name when the parameter is renamed during a load', async () => {
    const answers: ((result: ConnectorTestOptionsResultDto) => void)[] = [];
    const testOptions = vi
      .spyOn(ConnectorBuilderApiService.prototype, 'testOptions')
      .mockImplementation(
        () =>
          new Promise(resolve => {
            answers.push(resolve);
          })
      );
    const manifest = draft({ parameters: { ...draft().parameters, Customer: account() } });
    const tree = (name: string) => (
      <BuilderProvider>
        <Seed manifest={manifest} />
        <OptionsFromSection name={name} onRemove={vi.fn()} />
      </BuilderProvider>
    );
    const { rerender } = render(tree('Account'));

    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    rerender(tree('Customer'));
    expect(testOptions.mock.calls[0][1]?.signal?.aborted).toBe(true);

    await act(async () => {
      answers[0]({ options: [{ value: '1', label: 'Alpha' }], truncated: false, dropped: 7 });
      await Promise.resolve();
    });
    expect(screen.queryByRole('combobox', { name: 'Ad account' })).not.toBeInTheDocument();
    expect(screen.queryByText(/values were left out/)).not.toBeInTheDocument();
  });
});

describe('OptionsFromSection — Load options shares the Test inputs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the values and the Credential set in Test settings', async () => {
    fitting(['c1']);
    vi.spyOn(ConnectorBuilderApiService.prototype, 'test').mockResolvedValue({
      rows: [],
      logs: [],
      error: null,
    });
    const testOptions = loaded();
    render(
      <BuilderProvider>
        <Seed manifest={draft({ nodes: { items: createEmptyNode() } })} />
        <OptionsFromSection name='Account' onRemove={vi.fn()} />
        <ResultsDock open onToggleOpen={vi.fn()} />
      </BuilderProvider>
    );

    const closeSettings = async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() => {
        expect(screen.queryByTestId('test-settings')).not.toBeInTheDocument();
      });
    };

    fireEvent.click(await screen.findByTestId('test-settings-gear'));
    fireEvent.change(await screen.findByTestId('test-param-Token'), {
      target: { value: 'typed-key' },
    });
    fireEvent.change(screen.getByTestId('test-param-Region'), { target: { value: 'eu' } });
    await closeSettings();
    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0].configuration).toEqual({
      Token: 'typed-key',
      Region: 'eu',
    });

    fireEvent.click(screen.getByTestId('test-settings-gear'));
    fireEvent.click(screen.getByRole('tab', { name: 'Use a Credential' }));
    fireEvent.click(
      await within(screen.getByTestId('test-settings')).findByRole('button', {
        name: 'Pick Credential',
      })
    );
    await closeSettings();
    await waitFor(async () => {
      expect(await loadButton()).toBeEnabled();
    });
    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(2);
    });
    expect(testOptions.mock.calls[1][0]).toMatchObject({
      credentialId: 'c1',
      configuration: { Region: 'eu' },
    });
  });

  const renderWithoutNode = (manifest: BuilderManifest) =>
    render(
      <BuilderProvider>
        <Seed manifest={manifest} />
        <OptionsFromSection name='Account' onRemove={vi.fn()} />
        <ResultsDock open onToggleOpen={vi.fn()} />
      </BuilderProvider>
    );
  const closeTestSettings = async () => {
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('test-settings')).not.toBeInTheDocument();
    });
  };

  it('sends the values typed in Test settings when the draft has no node', async () => {
    const testOptions = loaded();
    const manifest = draft();
    renderWithoutNode(manifest);

    fireEvent.click(await screen.findByTestId('test-settings-gear'));
    const settings = await screen.findByTestId('test-settings');
    // Only the run needs a node.
    expect(
      within(settings).getByText('Add a node first to test the connector.')
    ).toBeInTheDocument();
    expect(within(settings).queryByTestId('run-test-settings')).not.toBeInTheDocument();
    fireEvent.change(within(settings).getByTestId('test-param-Token'), {
      target: { value: 'typed-key' },
    });
    fireEvent.change(within(settings).getByTestId('test-param-Region'), {
      target: { value: 'eu' },
    });
    await closeTestSettings();
    fireEvent.click(await loadButton());

    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    const [payload, config] = testOptions.mock.calls[0];
    expect(payload).toEqual({
      manifest,
      field: 'Account',
      configuration: { Token: 'typed-key', Region: 'eu' },
    });
    expect(config?.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends the Credential picked in Test settings when the draft has no node', async () => {
    const list = fitting(['c1']);
    const testOptions = loaded();
    renderWithoutNode(draft());

    fireEvent.click(await screen.findByTestId('test-settings-gear'));
    const settings = await screen.findByTestId('test-settings');
    fireEvent.click(within(settings).getByRole('tab', { name: 'Use a Credential' }));
    fireEvent.click(await within(settings).findByRole('button', { name: 'Pick Credential' }));
    expect(await within(settings).findByText('Credential: c1')).toBeInTheDocument();
    fireEvent.change(within(settings).getByTestId('test-param-Region'), {
      target: { value: 'eu' },
    });
    await closeTestSettings();
    await waitFor(async () => {
      expect(await loadButton()).toBeEnabled();
    });
    fireEvent.click(await loadButton());

    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0]).toEqual({
      manifest: draft(),
      field: 'Account',
      configuration: { Region: 'eu' },
      credentialId: 'c1',
    });
    for (const [query] of list.mock.calls) expect(query).not.toHaveProperty('node');
  });

  // The Test node list and the whole-draft list answer from their own lists.
  const fittingByQuery = (node: () => string[], draft: () => string[]) => {
    vi.spyOn(ConnectorBuilderApiService.prototype, 'fittingCredentials').mockImplementation(query =>
      Promise.resolve(
        (query.node ? node() : draft()).map(id => ({
          id,
          title: id,
          hosts: [],
          fieldKeys: [],
          refusal: null,
        }))
      )
    );
    vi.spyOn(ConnectorBuilderApiService.prototype, 'credentialRequirement').mockResolvedValue({
      hosts: [],
      fieldList: [],
      keyParameters: ['Token'],
    });
  };
  const renderWithDock = (inputs: Partial<TestInputs>) =>
    render(
      <BuilderProvider>
        <Seed manifest={draft({ nodes: { items: createEmptyNode() } })} inputs={inputs} />
        <OptionsFromSection name='Account' onRemove={vi.fn()} />
        <ResultsDock open onToggleOpen={vi.fn()} />
      </BuilderProvider>
    );
  const settle = () =>
    act(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });

  it('keeps a Credential that fits the whole draft but not the Test node, and the Test shows none', async () => {
    fittingByQuery(
      () => ['c1'],
      () => ['c1', 'c2']
    );
    const testOptions = loaded();
    renderWithDock({ keysFrom: 'credential', credentialId: 'c2' });

    expect(await screen.findByText('Credential: c2')).toBeInTheDocument();
    await settle();
    expect(screen.getByText('Credential: c2')).toBeInTheDocument();
    expect(screen.getByTestId('run-test')).toBeDisabled();

    fireEvent.click(screen.getByTestId('test-settings-gear'));
    const settings = await screen.findByTestId('test-settings');
    expect(await within(settings).findByText('Credential: none')).toBeInTheDocument();
    expect(within(settings).getByTestId('run-test-settings')).toBeDisabled();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByTestId('test-settings')).not.toBeInTheDocument();
    });

    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0]).toMatchObject({ credentialId: 'c2' });
  });

  it('keeps a Credential created from the Load options select', async () => {
    const server = { created: false };
    const lists = () => (server.created ? ['c1', 'c3'] : ['c1']);
    fittingByQuery(lists, lists);
    const testOptions = loaded();
    renderWithDock({ keysFrom: 'credential', credentialId: 'c1' });
    expect(await screen.findByText('Credential: c1')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('run-test')).toBeEnabled();
    });

    server.created = true;
    fireEvent.click(screen.getByRole('button', { name: 'Create Credential' }));
    await settle();

    expect(screen.getByText('Credential: c3')).toBeInTheDocument();
    fireEvent.click(await loadButton());
    await waitFor(() => {
      expect(testOptions).toHaveBeenCalledTimes(1);
    });
    expect(testOptions.mock.calls[0][0]).toMatchObject({ credentialId: 'c3' });
  });
});
