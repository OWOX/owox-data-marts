import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorConfig } from '../../data-marts/edit/model/types/connector-definition-config';
import type { QuickSetupApi } from '../model/api';
import { FailedLoad } from './FailedLoad';

interface SheetProps {
  isOpen: boolean;
  existingConnector: ConnectorConfig;
  configurationOnly: boolean;
  hideRunAfterSave: boolean;
  onSubmit: (config: ConnectorConfig, runAfterSave: boolean) => void;
}
const sheet = vi.hoisted(() => ({ props: undefined as SheetProps | undefined }));
vi.mock('../../connectors/edit', () => ({
  ConnectorEditSheet: (props: SheetProps) => {
    sheet.props = props;
    return props.isOpen ? <div data-testid='connectorSheet' /> : null;
  },
}));
vi.mock('../../connectors/shared/model/context', () => ({
  ConnectorContextProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../data-marts/edit/model/context', () => ({
  DataMartProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useDataMartContext: () => ({ syncDataMartFromResponse: vi.fn(async () => undefined) }),
}));
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => `/ui/p1${path}`, navigate: vi.fn() }),
}));

const api = {
  getDataMart: vi.fn(),
  updateDataMartDefinition: vi.fn(),
  runDataMart: vi.fn(),
};

const dataMart = (configuration: Record<string, unknown>[]) => ({
  id: 'dm1',
  status: 'PUBLISHED',
  storage: { id: 'st1', type: 'GOOGLE_BIGQUERY' },
  definitionType: 'CONNECTOR',
  definition: {
    connector: {
      source: { name: 'Fb', node: 'insights', fields: ['a'], configuration },
      storage: { fullyQualifiedName: 'ds.t' },
    },
  },
});

const failedRun = (loaded = false) =>
  ({
    id: 'c1',
    type: 'CONNECTOR',
    status: 'FAILED',
    loaded,
    errors: ['{"type":"error","at":"2026-12-18T11:26:51.005Z","error":"Token expired"}'],
  }) as never;

function renderFailed(loaded = false) {
  return render(
    <MemoryRouter>
      <FailedLoad
        api={api as unknown as QuickSetupApi}
        dataMartId='dm1'
        run={failedRun(loaded)}
        onRestarted={vi.fn()}
      />
    </MemoryRouter>
  );
}

const submitEdit = (account: string) => {
  const props = sheet.props;
  if (!props) throw new Error('sheet not rendered');
  props.onSubmit(
    {
      ...props.existingConnector,
      source: {
        ...props.existingConnector.source,
        configuration: [{ ...props.existingConnector.source.configuration[0], account }],
      },
    },
    false
  );
};

describe('FailedLoad', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sheet.props = undefined;
    api.updateDataMartDefinition.mockResolvedValue({});
    api.runDataMart.mockResolvedValue({ runId: 'r2' });
  });

  it('shows the error the connector logged as text, with the buttons outside the alert', () => {
    renderFailed();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Token expired');
    expect(alert).not.toHaveTextContent('"type"');
    expect(alert).not.toContainElement(screen.getByRole('button', { name: 'Edit source' }));
  });

  it('shows the run error and Open Data Mart', () => {
    renderFailed();

    expect(screen.getByText('Token expired')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Data Mart' })).toHaveAttribute(
      'href',
      '/ui/p1/data-marts/dm1/data-setup'
    );
    expect(screen.queryByText(/already sent once/)).not.toBeInTheDocument();
  });

  it('says a partial load already delivered the reports once', () => {
    renderFailed(true);

    expect(screen.getByText(/already sent once/)).toBeInTheDocument();
  });

  it('edits the first configuration only and keeps one added while the sheet was open', async () => {
    api.getDataMart.mockResolvedValueOnce(
      dataMart([
        { _id: 'c1', account: 'old' },
        { _id: 'c2', account: 'b' },
      ])
    );
    renderFailed();
    fireEvent.click(screen.getByRole('button', { name: 'Edit source' }));
    await screen.findByTestId('connectorSheet');
    expect(sheet.props).toMatchObject({ configurationOnly: true, hideRunAfterSave: true });
    expect(sheet.props?.existingConnector.source.configuration).toEqual([
      { _id: 'c1', account: 'old' },
    ]);

    api.getDataMart.mockResolvedValueOnce(
      dataMart([
        { _id: 'c3', account: 'added' },
        { _id: 'c1', account: 'old' },
        { _id: 'c2', account: 'b' },
      ])
    );
    submitEdit('new');

    await waitFor(() => {
      expect(api.runDataMart).toHaveBeenCalledWith('dm1', { runType: 'INCREMENTAL' });
    });
    expect(api.updateDataMartDefinition).toHaveBeenCalledWith('dm1', {
      definitionType: 'CONNECTOR',
      definition: expect.objectContaining({
        connector: expect.objectContaining({
          source: expect.objectContaining({
            configuration: [
              { _id: 'c3', account: 'added' },
              { _id: 'c1', account: 'new' },
              { _id: 'c2', account: 'b' },
            ],
          }),
        }),
      }),
    });
  });

  it('sends nothing when the configuration was removed while the sheet was open', async () => {
    api.getDataMart.mockResolvedValueOnce(dataMart([{ _id: 'c1', account: 'old' }]));
    renderFailed();
    fireEvent.click(screen.getByRole('button', { name: 'Edit source' }));
    await screen.findByTestId('connectorSheet');

    api.getDataMart.mockResolvedValueOnce(dataMart([{ _id: 'c9', account: 'other' }]));
    submitEdit('new');

    expect(
      await screen.findByText('This configuration was removed. Open the Data Mart to fix the load.')
    ).toBeInTheDocument();
    expect(api.updateDataMartDefinition).not.toHaveBeenCalled();
    expect(api.runDataMart).not.toHaveBeenCalled();
  });
});
