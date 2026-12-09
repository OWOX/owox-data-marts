import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RedditLoginButton } from './RedditLoginButton';

const REDIRECT_URI = `${window.location.origin}/oauth/reddit-ads/callback`;

describe('RedditLoginButton', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the Reddit authorize page and asks for a permanent token', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({ closed: false } as unknown as Window);
    render(
      <RedditLoginButton
        clientId='client-1'
        redirectUri={REDIRECT_URI}
        scope='adsread, adsedit  history'
        onSuccess={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /Continue with Reddit/ }));

    const url = new URL(open.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe('https://www.reddit.com/api/v1/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('duration')).toBe('permanent');
    expect(url.searchParams.get('scope')).toBe('adsread adsedit history');
    expect(url.searchParams.get('client_id')).toBe('client-1');
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(url.searchParams.get('state')).toBeTruthy();
  });

  it('is disabled and opens nothing when the app is not configured', () => {
    const open = vi.spyOn(window, 'open');
    render(<RedditLoginButton clientId='' redirectUri='' scope='adsread' onSuccess={vi.fn()} />);

    const button = screen.getByRole('button', { name: 'OAuth not configured' });
    fireEvent.click(button);

    expect(button).toBeDisabled();
    expect(open).not.toHaveBeenCalled();
  });
});
