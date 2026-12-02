import { StrictMode } from 'react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountLinkPage } from './AccountLinkPage';
import { appFlagsService } from '../../app/services/app-flags.service';
import { downloadBlob } from '../data-marts/model-canvas/export/download';

vi.mock('../data-marts/model-canvas/export/download', () => ({ downloadBlob: vi.fn() }));
vi.mock('../../app/services/app-flags.service', () => ({
  appFlagsService: { getPublicFlags: vi.fn() },
}));

const topics = {
  topics: [{ id: 'Offers', subscribed: false, signature: 'fresh-topic-proof' }],
  allSignature: 'all-proof',
};
function renderLink(
  action: 'subscriptions' | 'export' | 'erasure' = 'subscriptions',
  search = '?email=anna%2Btest%40example.test&hash=old-proof&topicName=Offers&expires_date=2030-01-02',
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
) {
  render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`/${action}${search}`]}>
          <AccountLinkPage action={action} />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>
  );
}

afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Public account links', () => {
  function cloud() {
    vi.mocked(appFlagsService.getPublicFlags).mockResolvedValue({
      IDP_PROVIDER: 'owox-better-auth',
      CLOUD_ACCOUNT_API_ORIGIN: 'https://ib.example.test',
    });
  }

  it('automatically unsubscribes once without an auth or project provider, even in Strict Mode', async () => {
    cloud();
    const fetch = vi.fn().mockResolvedValue(Response.json(topics));
    vi.stubGlobal('fetch', fetch);
    renderLink();
    expect(await screen.findByRole('switch', { name: 'Offers' })).not.toBeChecked();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      new URL('https://ib.example.test/api/account/email-preferences/link'),
      expect.objectContaining({
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify({
          email: 'anna+test@example.test',
          signature: 'old-proof',
          topicId: 'Offers',
          expiresAt: '2030-01-02',
          subscribed: false,
        }),
      })
    );
  });

  it('uses the returned per-topic proof and original expiry for the next toggle', async () => {
    cloud();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(topics))
      .mockResolvedValueOnce(
        Response.json({ ...topics, topics: [{ ...topics.topics[0], subscribed: true }] })
      );
    vi.stubGlobal('fetch', fetch);
    renderLink();
    fireEvent.click(await screen.findByRole('switch', { name: 'Offers' }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Offers' })).toBeChecked();
    });
    expect(fetch).toHaveBeenLastCalledWith(
      expect.any(URL),
      expect.objectContaining({
        body: JSON.stringify({
          email: 'anna+test@example.test',
          signature: 'fresh-topic-proof',
          topicId: 'Offers',
          expiresAt: '2030-01-02',
          subscribed: true,
        }),
      })
    );
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the recipient choices through reconnect and a failed flags refetch without replaying unsubscribe', async () => {
    cloud();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json(topics))
      .mockResolvedValueOnce(Response.json({ topics: [{ ...topics.topics[0], subscribed: true }] }))
      .mockImplementation(() => Promise.resolve(Response.json(topics)));
    vi.stubGlobal('fetch', fetch);
    renderLink('subscriptions', undefined, client);
    fireEvent.click(await screen.findByRole('switch', { name: 'Offers' }));
    await waitFor(() => {
      expect(screen.getByRole('switch', { name: 'Offers' })).toBeChecked();
    });
    const initialFlagsRequests = vi.mocked(appFlagsService.getPublicFlags).mock.calls.length;

    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(appFlagsService.getPublicFlags).toHaveBeenCalledTimes(initialFlagsRequests);

    vi.mocked(appFlagsService.getPublicFlags).mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['public-account-flags'] });
    });
    expect(screen.getByRole('switch', { name: 'Offers' })).toBeChecked();
    expect(
      screen.queryByText('Could not load profile settings. Try again.')
    ).not.toBeInTheDocument();

    cloud();
    await act(async () => {
      await client.refetchQueries({ queryKey: ['public-account-flags'] });
    });
    expect(screen.getByRole('switch', { name: 'Offers' })).toBeChecked();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(['a!b@example.com', 'name@shop.xn--p1ai'])(
    'passes the signed recipient %s to the server without a restrictive email pattern',
    async email => {
      cloud();
      const fetch = vi.fn().mockResolvedValue(Response.json({ topics: topics.topics }));
      vi.stubGlobal('fetch', fetch);
      renderLink('subscriptions', `?${new URLSearchParams({ email, hash: 'proof' })}`);
      expect(await screen.findByRole('switch', { name: 'Offers' })).toBeVisible();
      expect(fetch).toHaveBeenCalledWith(
        expect.any(URL),
        expect.objectContaining({
          body: JSON.stringify({ email, signature: 'proof', topicId: 'all', subscribed: false }),
        })
      );
    }
  );

  it('exits the pending state when the signed request times out', async () => {
    cloud();
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetch = vi.fn(
      (_url: RequestInfo | URL, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('Timed out'));
            },
            { once: true }
          );
        })
    );
    vi.stubGlobal('fetch', fetch);
    renderLink();
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      controller.abort(new DOMException('Timed out', 'TimeoutError'));
    });
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(screen.queryByText('Updating email preferences...')).not.toBeInTheDocument();
  });

  it('does not silently retry an invalid signature or display its response body', async () => {
    cloud();
    const fetch = vi.fn().mockResolvedValue(new Response('secret-response', { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    renderLink();
    expect(await screen.findByRole('alert')).toHaveTextContent('invalid or expired');
    expect(screen.queryByText('secret-response')).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not call an API for missing email link fields', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    renderLink('subscriptions', '?email=&hash=proof');
    expect(screen.getByRole('alert')).toHaveTextContent('full link');
    expect(appFlagsService.getPublicFlags).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['better-auth', 'none'])('does not enable Cloud actions for %s', async provider => {
    vi.mocked(appFlagsService.getPublicFlags).mockResolvedValue({
      IDP_PROVIDER: provider,
      CLOUD_ACCOUNT_API_ORIGIN: 'https://ib.example.test',
    });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    renderLink();
    expect(await screen.findByRole('alert')).toHaveTextContent('only in OWOX Cloud');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires an explicit click to download personal data from a signed link', async () => {
    cloud();
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        account: 'anna@example.test',
        name: 'Anna',
        email: '',
        phone: null,
        companyName: null,
        companyWebsite: null,
        policyInteraction: null,
      })
    );
    vi.stubGlobal('fetch', fetch);
    renderLink('export');
    const button = await screen.findByRole('button', { name: 'Download personal data' });
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => {
      expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'user_info.json');
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
  it('requests profile deletion only after an explicit click', async () => {
    cloud();
    const fetch = vi.fn().mockResolvedValue(Response.json({ status: 'created' }));
    vi.stubGlobal('fetch', fetch);
    renderLink('erasure', '?email=anna%2Btest%40example.test&hash=erasure-proof');
    const button = await screen.findByRole('button', { name: 'Request profile deletion' });
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(button);
    expect(await screen.findByRole('status')).toHaveTextContent('Deletion requested');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(
      new URL('https://ib.example.test/api/account/erasure-request/link'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'omit',
        body: JSON.stringify({ email: 'anna+test@example.test', signature: 'erasure-proof' }),
      })
    );
  });

  it.each(['pending', 'confirmed'])(
    'tells the person a %s request already exists',
    async status => {
      cloud();
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ status })));
      renderLink('erasure', '?email=anna%40example.test&hash=erasure-proof');
      fireEvent.click(await screen.findByRole('button', { name: 'Request profile deletion' }));
      expect(await screen.findByRole('status')).toHaveTextContent('Request already exists');
    }
  );

  it('explains a rejected erasure link and keeps other failures retryable', async () => {
    cloud();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('secret-response', { status: 400 }))
      .mockResolvedValueOnce(new Response('', { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    renderLink('erasure', '?email=anna%40example.test&hash=wrong');
    const button = await screen.findByRole('button', { name: 'Request profile deletion' });
    fireEvent.click(button);
    expect(await screen.findByRole('alert')).toHaveTextContent('This link is invalid');
    expect(screen.queryByText('secret-response')).not.toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Try again');
    });
  });
});
