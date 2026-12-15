import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../../app/api/apiClient';
import { trackEvent } from '../../utils/data-layer';
import { CreditConsumption } from './CreditConsumption';
import type { PluginGalleryEntry } from '../plugins/types';
import type {
  ConsumptionBranch,
  ConsumptionProjection,
  ConsumptionUnit,
  CreditBalance,
} from './cloud-billing';

vi.mock('../../app/api/apiClient', () => ({ default: { get: vi.fn() } }));
vi.mock('../idp/hooks/useAuthState', () => ({
  useUser: () => ({ id: 'user-1', projectId: 'cloud-project', roles: ['viewer'] }),
}));

vi.mock('../../shared/hooks/useProjectId', () => ({
  useProjectId: () => 'cloud-project',
}));
vi.mock('../../app/store/hooks', () => ({
  useFlags: vi.fn(() => ({
    flags: {
      CLOUD_BILLING_ENABLED: 'true',
      CLOUD_BILLING_API_ORIGIN: 'https://billing.example.test',
    },
  })),
}));
vi.mock('../../utils/data-layer', () => ({ trackEvent: vi.fn() }));

let creditsUsedUp = false;

const streamingPluginId = '8b2d31f7-50d4-4418-91c8-78019c7f10f7';
const transformationPluginId = 'fc7769eb-5013-4201-8430-34708fe774b7';
const projectPlugins: PluginGalleryEntry[] = [
  ['streaming-plugin', streamingPluginId],
  ['transformations-plugin', transformationPluginId],
].map(([repository, pluginId]) => ({
  pluginId,
  displayName: repository,
  description: '',
  currentSemver: '1.0.0',
  currentVersionId: 'version-1',
  visibleViaScopes: ['project'],
  suspended: false,
  installationState: 'not_installed',
  source: {
    ownerName: 'OWOX',
    ownerUrl: 'https://github.com/OWOX',
    repositoryUrl: `https://github.com/OWOX/${repository}`,
  },
}));

function branch(
  consumption: number,
  labels: ConsumptionBranch['labels'],
  childBranches: ConsumptionBranch[] | null = null
): ConsumptionBranch {
  return { consumption, labels, childBranches };
}

function unit(
  name: string,
  consumption: number,
  decomposition: ConsumptionBranch[]
): ConsumptionUnit {
  return {
    unit: name,
    consumption,
    roundedConsumption: consumption,
    consumptionUnitPrice: 1,
    credits: consumption,
    updated: '2026-11-10T13:12:00',
    decomposition,
  };
}

function projection(
  id: string,
  title: string,
  origin: string | null = null
): ConsumptionProjection {
  return { id, title, origin, childEntities: null };
}

function renderCredits(
  units: ConsumptionUnit[],
  entityProjections: Record<string, ConsumptionProjection[]>,
  subscriptionPlanType: CreditBalance['subscriptionPlanType'] = 'PAID',
  product = 'DATA_MARTS',
  plugins = projectPlugins
) {
  const credits = units.reduce((total, operation) => total + operation.credits, 0);
  vi.mocked(apiClient.get).mockImplementation(async url =>
    url === '/plugins/gallery'
      ? { data: plugins }
      : url === '/projects/settings/credits-status'
        ? { data: { creditsUsedUp } }
        : {
            data:
              url === '/api/bi-projects/balance'
                ? {
                    subscriptionPlanType,
                    consumedCredits: credits,
                    availableCredits: 500,
                    creditUsagePercentage: 10,
                  }
                : { credits, products: [{ product, credits, units, entityProjections }] },
          }
  );
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CreditConsumption origin='https://billing.example.test' />
      </MemoryRouter>
    </QueryClientProvider>
  );
  return client;
}

beforeEach(() => {
  vi.clearAllMocks();
  creditsUsedUp = false;
});

describe('Credits consumption by license', () => {
  it('groups nested rows by license and links to the originating project', async () => {
    renderCredits(
      [
        unit('DATA_MARTS_SHEETS_REPORT_RUN', 20, [
          branch(3, { DATA_MART: 'cloud-mart' }),
          branch(12, { SELF_MANAGED_LICENSE_KEY_ID: 'license-eu' }, [
            branch(7, { SELF_MANAGED_PROJECT_ID: 'first / project', DATA_MART: 'eu-mart' }),
            branch(5, { SELF_MANAGED_PROJECT_ID: 'second-project', DATA_MART: 'eu-mart' }),
          ]),
          branch(5, {
            SELF_MANAGED_LICENSE_KEY_ID: 'license-us',
            SELF_MANAGED_PROJECT_ID: 'us-project',
            DATA_MART: 'us-mart',
          }),
        ]),
        {
          ...unit('DATA_MARTS_MCP_QUERY_RUN', 4, [
            branch(4, {
              SELF_MANAGED_LICENSE_KEY_ID: 'license-eu',
              SELF_MANAGED_PROJECT_ID: 'second-project',
              DATA_MART: 'eu-mart',
            }),
          ]),
          roundedConsumption: 5,
          consumptionUnitPrice: 0.5,
          credits: 2.5,
        },
      ],
      {
        SELF_MANAGED_LICENSE: [
          projection('license-eu', 'Europe deployment', 'https://eu.example.test'),
          projection('license-us', 'US deployment', 'https://us.example.test'),
        ],
        DATA_MART: [projection('eu-mart', 'Orders'), projection('cloud-mart', 'Cloud orders')],
      }
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Google Sheets Report Run' }));
    const europe = within(screen.getByRole('region', { name: 'Europe deployment' }));
    const us = within(screen.getByRole('region', { name: 'US deployment' }));
    const cloud = within(screen.getByRole('region', { name: 'Default consumption' }));
    expect(us.getByRole('cell', { name: '5' })).toBeInTheDocument();
    expect(cloud.getByRole('link', { name: 'Cloud orders' })).toHaveAttribute(
      'href',
      '/ui/cloud-project/data-marts/cloud-mart/data-setup'
    );
    expect(
      europe.getAllByRole('link', { name: 'Orders' }).map(link => link.getAttribute('href'))
    ).toEqual([
      'https://eu.example.test/ui/first%20%2F%20project/data-marts/eu-mart/data-setup',
      'https://eu.example.test/ui/second-project/data-marts/eu-mart/data-setup',
    ]);
    expect(europe.queryByText(/license-eu|first \/ project/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('row', { name: /MCP Query Run/ }));
    expect(screen.getByRole('button', { name: 'Google Sheets Report Run' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    const mcp = within(screen.getByRole('table', { name: /MCP Query Run details/ }));
    expect(mcp.getByRole('link', { name: 'Orders' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'US deployment' })).not.toBeInTheDocument();
  });

  it('keeps partial and unknown attribution visible and does not link to an unsafe origin', async () => {
    renderCredits(
      [
        unit('DATA_MARTS_SHEETS_REPORT_RUN', 12, [
          branch(2, { SELF_MANAGED_LICENSE_KEY_ID: 'partial', DATA_MART: 'partial-mart' }),
          branch(4, {
            SELF_MANAGED_LICENSE_KEY_ID: 'missing',
            SELF_MANAGED_PROJECT_ID: 'local-project',
            DATA_MART: 'missing-mart',
          }),
          branch(6, {
            SELF_MANAGED_LICENSE_KEY_ID: 'unsafe',
            SELF_MANAGED_PROJECT_ID: 'local-project',
            DATA_MART: 'unsafe-mart',
          }),
        ]),
      ],
      {
        SELF_MANAGED_LICENSE: [projection('unsafe', 'Unsafe origin', 'javascript:alert(1)')],
        DATA_MART: [projection('unsafe-mart', 'Support tickets')],
      }
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Google Sheets Report Run' }));
    expect(
      within(screen.getByRole('region', { name: 'Invalid license attribution' })).getByRole(
        'cell',
        { name: '2' }
      )
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Unknown license' })).getByRole('cell', {
        name: '4',
      })
    ).toBeInTheDocument();
    const unsafe = within(screen.getByRole('region', { name: 'Unsafe origin' }));
    expect(unsafe.getByText('Support tickets')).toBeInTheDocument();
    expect(unsafe.queryByRole('link')).not.toBeInTheDocument();
  });
});

it('shows operations immediately and renders paginated Process Run details on row click', async () => {
  const rows = Array.from({ length: 11 }, (_, index) =>
    branch(1, { PRODUCT_NAME: 'TRANSFORMATION', PROCESS_RUN_ENTITY_ID: `operation-${index + 1}` })
  );
  renderCredits(
    [unit('PLATFORM_PROCESS_RUN', 11, rows)],
    {
      TRANSFORMATION: [
        {
          ...projection('transformation', 'Sales'),
          childEntities: rows.map((row, index) =>
            projection(row.labels.PROCESS_RUN_ENTITY_ID, `Step ${index + 1}`)
          ),
        },
      ],
    },
    'NOT_PAID',
    'PLATFORM'
  );

  const operation = await screen.findByRole('button', { name: 'Process Run' });
  expect(screen.getByText('Consumed this month')).toBeInTheDocument();
  expect(screen.queryByText('Available this month')).not.toBeInTheDocument();
  expect(operation).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByText('Last calculated Nov 10, 2026, 01:12 PM')).toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Process Run details' })).not.toBeInTheDocument();
  fireEvent.click(operation);
  const details = within(screen.getByRole('table', { name: 'Process Run details' }));
  expect(await details.findByRole('link', { name: 'Sales · Step 1' })).toHaveAttribute(
    'href',
    `/ui/cloud-project/plugins/${transformationPluginId}/open/transformations/transformation`
  );
  expect(details.queryByText('Sales · Step 11')).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Go to next page' }));
  expect(details.getByText('Sales · Step 11')).toBeInTheDocument();
  expect(details.queryByText('Sales · Step 1')).not.toBeInTheDocument();

  fireEvent.change(screen.getByPlaceholderText('Search details'), { target: { value: 'step 2' } });
  await details.findByText('Sales · Step 2');
  expect(details.queryByText('Sales · Step 11')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));

  fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  const [field, operator] = await within(await screen.findByRole('dialog')).findAllByRole(
    'combobox'
  );
  fireEvent.pointerDown(field, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('option', { name: 'Title' }));
  fireEvent.pointerDown(operator, { button: 0, ctrlKey: false, pointerType: 'mouse' });
  fireEvent.click(await screen.findByRole('option', { name: 'contains' }));
  fireEvent.change(screen.getByPlaceholderText('Value'), { target: { value: 'Step 11' } });
  fireEvent.click(screen.getByRole('button', { name: 'Apply filters' }));

  await details.findByText('Sales · Step 11');
  expect(details.queryByText('Sales · Step 1')).not.toBeInTheDocument();
  expect(
    vi.mocked(apiClient.get).mock.calls.filter(([url]) => url.includes('project-summary'))
  ).toHaveLength(1);
});

it('links to the Google Sheets document and tab using names from the report projections', async () => {
  renderCredits(
    [
      unit('SMART_DATA_REPORT_RUN_LITE', 5, [
        branch(5, { GOOGLE_SHEETS_DOCUMENT: 'document-1' }, [
          branch(5, { GOOGLE_SHEETS_DOCUMENT_LIST: '123' }),
        ]),
      ]),
    ],
    {
      GOOGLE_SHEETS_DOCUMENT: [
        {
          ...projection('document-1', 'Sales report'),
          childEntities: [projection('123', 'November data')],
        },
      ],
    },
    'PAID',
    'PLATFORM'
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Report Run' }));

  const details = within(screen.getByRole('table', { name: 'Report Run details' }));
  expect(details.getByRole('link', { name: 'Sales report' })).toHaveAttribute(
    'href',
    'https://docs.google.com/spreadsheets/d/document-1'
  );
  const sheet = details.getByRole('link', { name: 'November data' });
  expect(sheet).toHaveAttribute(
    'href',
    'https://docs.google.com/spreadsheets/d/document-1/edit#gid=123'
  );
  expect(sheet).toHaveAttribute('target', '_blank');
});

it('opens the named stream in its plugin and leaves deleted streams as text', async () => {
  renderCredits(
    [
      unit('STREAMING_CLIENT_SIDE_USERS', 5, [
        branch(3, { STREAMING_ID: 'stream-1' }),
        branch(2, { STREAMING_ID: 'stream-deleted' }),
      ]),
    ],
    {
      STREAMING: [
        projection('stream-1', 'Web events'),
        { ...projection('stream-deleted', 'Archived events'), isEntityDeleted: true },
      ],
    },
    'PAID',
    'STREAMING'
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Client-Side User' }));

  const details = within(screen.getByRole('table', { name: 'Client-Side User details' }));
  expect(await details.findByRole('link', { name: 'Web events' })).toHaveAttribute(
    'href',
    `/ui/cloud-project/plugins/${streamingPluginId}/open/streaming/ga4/stream-1`
  );
  expect(details.getByText('Archived events')).toBeInTheDocument();
  expect(details.queryByRole('link', { name: 'Archived events' })).not.toBeInTheDocument();
});

it('uses the project catalog plugin ID for transformation and operation links', async () => {
  renderCredits(
    [
      unit('TRANSFORMATION_OPERATION_RUN', 3, [
        branch(3, {
          TRANSFORMATION_ID: '04b85c112ee94ea496b9b6547a5bedb0',
          TRANSFORMATION_OPERATION_ID: 'op-1',
        }),
      ]),
    ],
    {
      TRANSFORMATION: [
        {
          ...projection('04b85c112ee94ea496b9b6547a5bedb0', 'Sales'),
          childEntities: [projection('op-1', 'Aggregate orders')],
        },
      ],
    },
    'PAID',
    'PLATFORM'
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Transformation Operation Run' }));
  const details = within(
    screen.getByRole('table', { name: 'Transformation Operation Run details' })
  );
  const href = `/ui/cloud-project/plugins/${transformationPluginId}/open/transformations/04b85c112ee94ea496b9b6547a5bedb0`;
  expect(await details.findByRole('link', { name: 'Sales' })).toHaveAttribute('href', href);
  expect(details.getByRole('link', { name: 'Aggregate orders' })).toHaveAttribute('href', href);
  expect(vi.mocked(apiClient.get).mock.calls.some(([url]) => url.includes('/lookup'))).toBe(false);
});

it('keeps stream names as text when the plugin is not in the accessible catalog', async () => {
  renderCredits(
    [unit('STREAMING_CLIENT_SIDE_USERS', 3, [branch(3, { STREAMING_ID: 'stream-1' })])],
    { STREAMING: [projection('stream-1', 'Web events')] },
    'PAID',
    'STREAMING',
    []
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Client-Side User' }));
  const details = within(screen.getByRole('table', { name: 'Client-Side User details' }));
  expect(await details.findByText('Web events')).toBeInTheDocument();
  expect(details.queryByRole('link', { name: 'Web events' })).not.toBeInTheDocument();
});

describe('Credit balance card', () => {
  it.each([
    ['FREE', 'Upgrade'],
    ['PAID', 'Manage'],
    ['NOT_PAID', 'View plans'],
  ] as const)('offers %s plans the %s action', async (planType, name) => {
    renderCredits([], {}, planType);
    expect(await screen.findByRole('link', { name })).toHaveAttribute(
      'href',
      '/ui/cloud-project/pricing'
    );
  });

  it.each([
    [120, '380'],
    [620, '0'],
  ])('shows the credits left after %d of 500 are consumed', async (consumed, left) => {
    renderCredits([unit('DATA_MARTS_MCP_QUERY_RUN', consumed, [])], {});
    expect((await screen.findByText('Credits left')).nextElementSibling).toHaveTextContent(
      new RegExp(`^${left}$`)
    );
  });

  it('sends credits_link_clicked from the pricing action', async () => {
    renderCredits([], {});
    fireEvent.click(await screen.findByRole('link', { name: 'Manage' }));
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'credits_link_clicked', label: 'credit_consumption' })
    );
  });

  it('says the project used all its credits while it is blocked', async () => {
    creditsUsedUp = true;
    renderCredits([], {});
    expect(
      await screen.findByText(
        'This project used all its credits. OWOX Data Marts restricts new runs until the project gets more credits.'
      )
    ).toBeInTheDocument();
  });

  it('has no credits line while the project has credits', async () => {
    const client = renderCredits([], {});
    await screen.findByText('Consumed this month');
    await waitFor(() => {
      const state = client
        .getQueryCache()
        .find({ queryKey: ['cloud-billing', 'credits-status'], exact: false })?.state;
      expect(state?.fetchStatus).toBe('idle');
      expect(state?.status).toBe('success');
    });
    expect(screen.queryByText(/used all its credits/)).toBeNull();
  });
});
