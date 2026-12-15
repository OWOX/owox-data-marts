import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { toast } from 'react-hot-toast';
import type { Role, User } from '../../../features/idp/types';
import { LINK_INVALID_MESSAGE } from '../../../features/connector-builder/shared/model/manifestLink';
import { trackEvent } from '../../../utils/data-layer';
import ConnectorBuilderRoutePage from './BuilderPage';

vi.mock('../../../utils/data-layer', () => ({ trackEvent: vi.fn() }));

const authUser = vi.hoisted(() => ({ value: null as User | null }));
const create = vi.hoisted(() => vi.fn());
const getById = vi.hoisted(() => vi.fn());
const getVersion = vi.hoisted(() => vi.fn());
const list = vi.hoisted(() => vi.fn());
const saveDraftRequest = vi.hoisted(() => vi.fn());
const publishRequest = vi.hoisted(() => vi.fn());

vi.mock('../../../features/idp/hooks/useAuthState', () => ({
  useAuthState: () => ({ isLoading: false }),
  useUser: () => authUser.value,
  useIsAuthenticated: () => authUser.value !== null,
  useAuthActions: () => ({}),
}));

vi.mock('../../../features/idp/hooks/useAuth', () => ({
  useAuth: () => ({
    status: 'authenticated',
    user: authUser.value && { ...authUser.value, mcpServerUrl: 'https://mcp.owox.com/mcp' },
  }),
}));

vi.mock('../../../features/connector-builder/shared/api/connector-builder-api.service', () => ({
  ConnectorBuilderApiService: class {
    create = create;
    getById = getById;
    getVersion = getVersion;
    list = list;
    saveDraft = saveDraftRequest;
    publish = publishRequest;
    softDelete = vi.fn();
  },
}));

vi.mock('react-hot-toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@monaco-editor/react', () => ({
  Editor: ({ value }: { value: string }) => (
    <textarea data-testid='monaco' value={value} readOnly />
  ),
}));

const TRUSTED_URL =
  'https://raw.githubusercontent.com/OWOX/owox-community-connectors/refs/heads/main/connectors/stripe/manifest.json';
const STRIPE = {
  version: '1.0',
  name: 'Stripe',
  baseUrl: 'https://api.stripe.com',
  parameters: {},
  nodes: { charges: { request: { method: 'GET', path: '/v1/charges' }, fields: {} } },
};

function user(roles: Role[]): User {
  return { id: 'u-1', projectId: 'p-1', roles };
}

function renderRoute(entry: string, reactStrictMode = false) {
  const router = createMemoryRouter(
    [
      { path: '/connectors/builder/:id', element: <ConnectorBuilderRoutePage /> },
      { path: '*', element: null },
    ],
    { initialEntries: [entry] }
  );
  render(<RouterProvider router={router} />, { reactStrictMode });
  return router;
}

const PROMO_TITLE = 'Build it with your AI assistant';
const nameField = () => screen.getByPlaceholderText('MyCustomApi');

const answerWith = (manifest: object) => () =>
  Promise.resolve(new Response(JSON.stringify(manifest)));
/** The signal of the first fetch. */
const fetchSignal = () => vi.mocked(fetch).mock.calls[0][1]?.signal;

/** The fetch answers only when the test calls the returned function. */
function holdFetch(): () => void {
  let answer: (response: Response) => void = () => undefined;
  vi.mocked(fetch).mockReturnValue(
    new Promise<Response>(resolve => {
      answer = resolve;
    })
  );
  return () => {
    answer(new Response(JSON.stringify(STRIPE)));
  };
}

async function leaveAndAnswer(router: ReturnType<typeof renderRoute>, answer: () => void) {
  expect(fetch).toHaveBeenCalled();
  await act(() => router.navigate('/elsewhere'));
  answer();
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}

describe('ConnectorBuilderRoutePage — a manifest from an install link', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authUser.value = user(['editor']);
    list.mockResolvedValue([]);
    vi.stubGlobal('fetch', vi.fn(answerWith(STRIPE)));
    create.mockResolvedValue({ id: 'def-1', name: 'Stripe', title: 'Stripe' });
    getById.mockResolvedValue({
      id: 'def-1',
      name: 'Stripe',
      title: 'Stripe',
      description: null,
      logo: null,
      docUrl: null,
      activeVersionId: null,
      versions: [{ version: 1, status: 'draft', publishedAt: null }],
    });
    getVersion.mockResolvedValue({ version: 1, status: 'draft', manifest: STRIPE });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads the manifest into a new connector', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(nameField()).toHaveValue('Stripe');
    });
    expect(fetch).toHaveBeenCalledWith(
      TRUSTED_URL,
      expect.objectContaining({ credentials: 'omit', referrerPolicy: 'no-referrer' })
    );
    expect(getById).not.toHaveBeenCalled();
  });

  it('fetches the manifest once in StrictMode', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`, true);

    await screen.findByText('From OWOX Community Connectors');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetchSignal()?.aborted).toBe(false);
  });

  it('shows a loading view in place of the form until the manifest arrives', async () => {
    const answer = holdFetch();
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    expect(
      await screen.findByText('Loading the manifest from raw.githubusercontent.com…')
    ).toBeInTheDocument();
    expect(screen.queryByPlaceholderText('MyCustomApi')).toBeNull();
    expect(screen.queryByTestId('mode-code')).toBeNull();
    expect(screen.queryByText(PROMO_TITLE)).toBeNull();
    expect(screen.getByRole('button', { name: /^publish$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /save draft/i })).toBeDisabled();
    fireEvent.pointerDown(screen.getByTestId('builder-more'), { button: 0, ctrlKey: false });
    expect(await screen.findByTestId('builderImportJson')).toHaveAttribute('data-disabled');

    await act(async () => {
      answer();
      await new Promise(resolve => setTimeout(resolve, 0));
    });

    expect(nameField()).toHaveValue('Stripe');
    expect(screen.queryByText(/Loading the manifest/)).toBeNull();
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('cancels the fetch when the person leaves the Builder', async () => {
    holdFetch();
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    expect(fetchSignal()?.aborted).toBe(false);

    await act(() => router.navigate('/elsewhere'));
    await act(() => Promise.resolve());

    expect(fetchSignal()?.aborted).toBe(true);
  });

  it('shows the green banner', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    expect(await screen.findByText('From OWOX Community Connectors')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /view on github/i })).toHaveAttribute(
      'href',
      'https://github.com/OWOX/owox-community-connectors/tree/main/connectors/stripe'
    );
  });

  it('hides the AI assistant card', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    expect(screen.queryByText(PROMO_TITLE)).toBeNull();
    await screen.findByText('From OWOX Community Connectors');
    expect(screen.queryByText(PROMO_TITLE)).toBeNull();
  });

  it('shows the warning banner for another source', async () => {
    renderRoute('/connectors/builder/install?url=https://example.com/m.json');

    expect(await screen.findByText('Not from OWOX Community Connectors')).toBeInTheDocument();
    expect(screen.getByText(/Loaded from example\.com\/m\.json\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /view on github/i })).toBeNull();
  });

  it('keeps the banner after the first save', async () => {
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await screen.findByText('From OWOX Community Connectors');

    fireEvent.click(screen.getByRole('button', { name: /save draft/i }));

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/connectors/builder/def-1');
    });
    await waitFor(() => {
      expect(getVersion).toHaveBeenCalledWith('def-1', 1);
    });
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('hides the banner after Discard', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await screen.findByText('From OWOX Community Connectors');

    fireEvent.pointerDown(screen.getByTestId('builder-more'), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByTestId('builder-reset'));
    fireEvent.click(await screen.findByRole('button', { name: /^discard$/i }));

    await waitFor(() => {
      expect(nameField()).toHaveValue('');
    });
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
  });

  it('keeps the banner after Discard once the connector is saved', async () => {
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await screen.findByText('From OWOX Community Connectors');
    fireEvent.click(screen.getByRole('button', { name: /save draft/i }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/connectors/builder/def-1');
    });
    await waitFor(() => {
      expect(getVersion).toHaveBeenCalledWith('def-1', 1);
    });
    fireEvent.change(screen.getByPlaceholderText('My Custom API'), {
      target: { value: 'Edited' },
    });

    fireEvent.pointerDown(screen.getByTestId('builder-more'), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByTestId('builder-reset'));
    fireEvent.click(await screen.findByRole('button', { name: /^discard$/i }));

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Changes discarded');
    });
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('hides the banner after Import JSON', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await screen.findByText('From OWOX Community Connectors');
    const file = new File([JSON.stringify({ ...STRIPE, name: 'FromFile' })], 'm.json', {
      type: 'application/json',
    });

    fireEvent.change(screen.getByTestId('builderImportInput'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: /^import$/i }));

    await waitFor(() => {
      expect(nameField()).toHaveValue('FromFile');
    });
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
  });

  it('opens an empty Builder on a bad link', async () => {
    renderRoute('/connectors/builder/install?url=http://x');

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(LINK_INVALID_MESSAGE);
    });
    expect(nameField()).toHaveValue('');
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    expect(screen.getByText(PROMO_TITLE)).toBeInTheDocument();
  });

  it.each(['/connectors/builder/install', `/connectors/builder/install?uri=${TRUSTED_URL}`])(
    'opens an empty Builder on a link without url: %s',
    async entry => {
      renderRoute(entry);

      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(LINK_INVALID_MESSAGE);
      });
      expect(nameField()).toHaveValue('');
      expect(fetch).not.toHaveBeenCalled();
      expect(screen.getByText(PROMO_TITLE)).toBeInTheDocument();
    }
  );

  it('says nothing about a missing url on a new connector', () => {
    renderRoute('/connectors/builder/new');

    expect(nameField()).toHaveValue('');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('opens an empty Builder when the fetch fails', async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false } as Response);
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Could not load the manifest from raw.githubusercontent.com.'
      );
    });
    expect(nameField()).toHaveValue('');
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    expect(screen.getByText(PROMO_TITLE)).toBeInTheDocument();
  });

  it('ends the loading view on a manifest nested too deeply', async () => {
    const deep = `{"nodes":{},"x":${'['.repeat(10_000)}${']'.repeat(10_000)}}`;
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(new Response(deep)));
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'The manifest from raw.githubusercontent.com is not valid: Manifest is nested too deeply.'
      );
    });
    expect(screen.queryByText(/Loading the manifest/)).toBeNull();
    expect(nameField()).toHaveValue('');
  });

  it('ends the loading view when the check of the manifest fails', async () => {
    vi.stubGlobal(
      'TextEncoder',
      class {
        encode(): never {
          throw new RangeError('Maximum call stack size exceeded');
        }
      }
    );
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        'Could not load the manifest from raw.githubusercontent.com.'
      );
    });
    expect(screen.queryByText(/Loading the manifest/)).toBeNull();
    expect(nameField()).toHaveValue('');
  });

  it('tracks the import', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(trackEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'custom_connector_imported',
          where: 'link',
          result: 'success',
          trusted: true,
        })
      );
    });
  });

  it('drops a late answer after the person leaves the Builder', async () => {
    const answer = holdFetch();
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await leaveAndAnswer(router, answer);

    expect(trackEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'custom_connector_imported' })
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('reads no link on a connector that is already open', async () => {
    renderRoute(`/connectors/builder/def-1?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(getById).toHaveBeenCalledWith('def-1');
    });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('ConnectorBuilderRoutePage — a linked manifest for a connector in the project', () => {
  const STORED = { ...STRIPE, baseUrl: 'https://old.stripe.com' };
  const baseUrlField = () => screen.getByPlaceholderText('https://api.example.com');
  const saveDraft = () => screen.getByRole('button', { name: /save draft/i });
  const REPLACE_TEXT =
    'Nothing changes until you save or publish. Publishing makes this version active for the Data Marts that follow the active version, from their next run.';

  const CONNECTOR = {
    id: 'c1',
    name: 'Stripe',
    title: 'Stripe',
    description: null,
    logo: null,
    docUrl: null,
    activeVersionId: 'v2',
    activeVersion: 2,
  };
  const DETAIL = {
    ...CONNECTOR,
    versions: [
      { version: 1, status: 'published', publishedAt: null },
      { version: 2, status: 'published', publishedAt: null },
    ],
  };

  const V1 = { ...STRIPE, baseUrl: 'https://v1.stripe.com' };
  const withV3 = (status: 'draft' | 'published') => ({
    ...DETAIL,
    ...(status === 'published' ? { activeVersionId: 'v3', activeVersion: 3 } : {}),
    versions: [...DETAIL.versions, { version: 3, status, publishedAt: null }],
  });

  function storedAs(manifest: object) {
    getVersion.mockResolvedValue({ version: 2, status: 'published', manifest });
  }

  /** v1 and v2 differ from the link; v3 holds what the link gave. */
  function storedByVersion() {
    getVersion.mockImplementation((_id: string, version: number) =>
      Promise.resolve({
        version,
        status: version === 3 ? 'draft' : 'published',
        manifest: ({ 1: V1, 2: STORED, 3: STRIPE } as Record<number, object>)[version],
      })
    );
  }

  /** Saves the draft and waits until React has run the Builder's effects after the save. */
  async function saveAndSettle() {
    await act(async () => {
      fireEvent.click(saveDraft());
    });
    expect(saveDraft()).toBeDisabled();
  }

  async function replace() {
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Replace' })
    );
    await screen.findByText('From OWOX Community Connectors');
  }

  async function openVersion(version: number) {
    fireEvent.click(screen.getByTestId('version-badge'));
    const panel = await screen.findByTestId('version-history');
    fireEvent.click(
      within(within(panel).getByTestId(`version-row-${version}`)).getByText(`v${version}`)
    );
    await waitFor(() => {
      expect(getVersion).toHaveBeenCalledWith('c1', version);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    authUser.value = user(['editor']);
    vi.stubGlobal('fetch', vi.fn(answerWith(STRIPE)));
    list.mockResolvedValue([CONNECTOR]);
    getById.mockResolvedValue(DETAIL);
    storedAs(STORED);
    saveDraftRequest.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('opens the existing connector and asks', async () => {
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    const dialog = await screen.findByRole('dialog');
    expect(router.state.location.pathname).toBe('/connectors/builder/c1');
    expect(getById).toHaveBeenCalledWith('c1');
    expect(within(dialog).getByText('Replace with the manifest from this link?')).toBeVisible();
    expect(within(dialog).getByText(REPLACE_TEXT)).toBeVisible();
    expect(within(dialog).getByText('From OWOX Community Connectors')).toHaveClass('text-success');
    const icon = dialog.querySelector('svg.lucide-shield-check');
    expect(icon).toHaveClass('text-success');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(within(dialog).queryByText(/Loaded from/)).toBeNull();
  });

  it('keeps the loading view until the existing connector is open', async () => {
    let open = () => {};
    getById.mockImplementation(
      () =>
        new Promise(resolve => {
          open = () => {
            resolve(DETAIL);
          };
        })
    );
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(getById).toHaveBeenCalledWith('c1');
    });
    expect(screen.queryByPlaceholderText('MyCustomApi')).toBeNull();
    expect(screen.getByRole('button', { name: /^publish$/i })).toBeDisabled();

    await act(async () => {
      open();
    });

    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(screen.queryByText(/Loading the manifest/)).toBeNull();
  });

  it('says which draft Save draft replaces', async () => {
    getById.mockResolvedValue(withV3('draft'));
    storedByVersion();
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByText(`${REPLACE_TEXT} Save draft replaces draft v3.`)).toBeVisible();
  });

  it('names an untrusted source in the dialog as the banner does', async () => {
    renderRoute('/connectors/builder/install?url=https://example.com/m.json');

    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByText('Not from OWOX Community Connectors')).toHaveClass(
      'text-warning'
    );
    const icon = dialog.querySelector('svg.lucide-triangle-alert');
    expect(icon).toHaveClass('text-warning');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(within(dialog).getByText('Loaded from example.com/m.json.')).toBeVisible();
  });

  it('replaces on confirm', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));

    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://api.stripe.com');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('From OWOX Community Connectors');
    expect(saveDraft()).toBeEnabled();
  });

  it('keeps the connector on cancel', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(baseUrlField()).toHaveValue('https://old.stripe.com');
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    expect(saveDraft()).toBeDisabled();
    expect(screen.getByText('Maintain it with your AI assistant')).toBeInTheDocument();
  });

  it('hides the banner after Discard of a replaced manifest', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Replace' })
    );
    await screen.findByText('From OWOX Community Connectors');

    fireEvent.pointerDown(screen.getByTestId('builder-more'), { button: 0, ctrlKey: false });
    fireEvent.click(await screen.findByTestId('builder-reset'));
    fireEvent.click(await screen.findByRole('button', { name: /^discard$/i }));

    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://old.stripe.com');
    });
    await waitFor(() => {
      expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    });
  });

  it('hides the banner over a version the link did not give', async () => {
    storedByVersion();
    saveDraftRequest.mockImplementation(() => {
      getById.mockResolvedValue(withV3('draft'));
      return Promise.resolve();
    });
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await replace();

    await saveAndSettle();
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
    await openVersion(1);

    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://v1.stripe.com');
    });
    await waitFor(() => {
      expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    });
  });

  it('keeps the banner over a saved edit of the linked manifest', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await replace();
    fireEvent.change(screen.getByPlaceholderText('My Custom API'), {
      target: { value: 'Edited' },
    });

    await saveAndSettle();
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('keeps the banner hidden when a save follows Import JSON', async () => {
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await replace();
    const file = new File(
      [JSON.stringify({ ...STRIPE, baseUrl: 'https://file.example.com' })],
      'm.json'
    );
    fireEvent.change(screen.getByTestId('builderImportInput'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: /^import$/i }));
    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://file.example.com');
    });

    await saveAndSettle();
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
  });

  it('shows the banner again over the version published from the link', async () => {
    storedByVersion();
    publishRequest.mockImplementation(() => {
      getById.mockResolvedValue(withV3('published'));
      return Promise.resolve({ version: 3, warnings: [] });
    });
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);
    await replace();

    fireEvent.click(screen.getByRole('button', { name: /^publish$/i }));
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Published');
    });
    await openVersion(2);
    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://old.stripe.com');
    });
    await waitFor(() => {
      expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    });

    await openVersion(3);

    await waitFor(() => {
      expect(baseUrlField()).toHaveValue('https://api.stripe.com');
    });
    expect(await screen.findByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('asks and keeps the banner when the newest draft has the linked content', async () => {
    getById.mockResolvedValue(withV3('draft'));
    storedByVersion();
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await replace();
    expect(toast.success).not.toHaveBeenCalledWith('Already up to date');
    await saveAndSettle();
    expect(saveDraftRequest).toHaveBeenCalled();
    expect(screen.getByText('From OWOX Community Connectors')).toBeInTheDocument();
  });

  it('matches the connector name in any case and keeps the stored name', async () => {
    list.mockResolvedValue([{ ...CONNECTOR, name: 'stripe' }]);
    getById.mockResolvedValue({ ...DETAIL, name: 'stripe' });
    storedAs({ ...STORED, name: 'stripe' });
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await replace();

    expect(router.state.location.pathname).toBe('/connectors/builder/c1');
    expect(nameField()).toHaveValue('stripe');
    expect(baseUrlField()).toHaveValue('https://api.stripe.com');
  });

  it('stays on the page the person moved to when the answer is late', async () => {
    const answer = holdFetch();
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await leaveAndAnswer(router, answer);

    expect(router.state.location.pathname).toBe('/elsewhere');
    expect(getById).not.toHaveBeenCalled();
  });

  it('loads a new connector when the list fails', async () => {
    list.mockRejectedValue(new Error('offline'));
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await screen.findByText('From OWOX Community Connectors');
    expect(router.state.location.pathname).toBe('/connectors/builder/install');
    expect(baseUrlField()).toHaveValue('https://api.stripe.com');
    expect(getById).not.toHaveBeenCalled();
  });

  it('says up to date', async () => {
    const { nodes, parameters, baseUrl, name, version } = STRIPE;
    storedAs({ nodes, parameters, baseUrl, name, version });
    const router = renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Already up to date');
    });
    expect(router.state.location.pathname).toBe('/connectors/builder/c1');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText(/OWOX Community Connectors/)).toBeNull();
    expect(saveDraft()).toBeDisabled();
  });

  it('asks when an older version is active', async () => {
    storedAs(STRIPE);
    getById.mockResolvedValue({ ...DETAIL, activeVersionId: 'v1', activeVersion: 1 });
    renderRoute(`/connectors/builder/install?url=${TRUSTED_URL}`);

    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(toast.success).not.toHaveBeenCalledWith('Already up to date');
  });
});
