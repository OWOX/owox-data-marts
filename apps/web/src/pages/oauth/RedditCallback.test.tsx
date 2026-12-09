import { render } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RedditCallback } from './RedditCallback';

const CALLBACK_PATH = '/oauth/reddit-ads/callback';

describe('RedditCallback', () => {
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    postMessage = vi.fn();
    Object.defineProperty(window, 'opener', {
      value: { postMessage },
      writable: true,
      configurable: true,
    });
    vi.spyOn(window, 'close').mockImplementation(() => undefined);
  });

  afterEach(() => {
    Object.defineProperty(window, 'opener', { value: null, writable: true, configurable: true });
    vi.restoreAllMocks();
  });

  const renderAt = (search: string) =>
    render(
      <MemoryRouter initialEntries={[`${CALLBACK_PATH}${search}`]}>
        <RedditCallback />
      </MemoryRouter>
    );

  it('posts the code and state to the opener', () => {
    renderAt('?code=abc&state=s');

    expect(postMessage).toHaveBeenCalledWith(
      { type: 'REDDIT_AUTH_SUCCESS', code: 'abc', state: 's' },
      window.location.origin
    );
  });

  it('posts the error to the opener', () => {
    renderAt('?error=access_denied&state=s');

    expect(postMessage).toHaveBeenCalledWith(
      { type: 'REDDIT_AUTH_ERROR', error: 'access_denied' },
      window.location.origin
    );
  });
});
