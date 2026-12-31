import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FacebookOauthRender } from './FacebookOauthRender';

// The answers are written as Meta sends them, which the button's own type does not cover:
// a configuration sign-in has no access token and no user.
type LoginCallback = (response: { status: string; authResponse?: object }) => void;

const login = vi.fn<(callback: LoginCallback, options: object) => void>();
const onOAuthSuccess = vi.fn().mockResolvedValue(null);

function renderButton(vars: Record<string, unknown>) {
  render(
    <FacebookOauthRender
      isLoading={false}
      status={null}
      settings={{ vars, isEnabled: true }}
      onOAuthSuccess={onOAuthSuccess}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Facebook' }));
  return login.mock.calls[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  window.FB = {
    init: vi.fn(),
    login: login as unknown as NonNullable<Window['FB']>['login'],
    api: (_path, callback) => {
      callback({ id: 'user-1', name: 'Ada' });
    },
  };
});

afterEach(() => {
  delete window.FB;
});

describe('Facebook sign-in with a login configuration', () => {
  const vars = { AppId: 'app-1', ConfigId: 'config-1' };

  it('opens the dialog with the configuration and no scope, and sends the code to the server', () => {
    const [callback, options] = renderButton(vars);

    expect(options).toEqual({
      config_id: 'config-1',
      response_type: 'code',
      override_default_response_type: true,
    });

    // What Meta answers for this dialog: no "connected" status and no user.
    callback({
      status: 'unknown',
      authResponse: { userID: null, expiresIn: 0, code: 'one-time-code' },
    });

    expect(onOAuthSuccess).toHaveBeenCalledExactlyOnceWith({ code: 'one-time-code' });
  });

  it('reports a closed dialog and exchanges nothing', () => {
    const [callback] = renderButton(vars);

    act(() => {
      callback({ status: 'unknown' });
    });

    expect(onOAuthSuccess).not.toHaveBeenCalled();
    expect(screen.getByText('User cancelled login or did not fully authorize')).toBeVisible();
  });
});

describe('Facebook sign-in with a scope list', () => {
  it('still asks for the scope and sends the access token', () => {
    const [callback, options] = renderButton({ AppId: 'app-1', Scopes: 'ads_read' });

    expect(options).toEqual({ scope: 'ads_read' });

    callback({
      status: 'connected',
      authResponse: { accessToken: 'short-token', expiresIn: 3600, userID: 'user-1' },
    });

    expect(onOAuthSuccess).toHaveBeenCalledExactlyOnceWith({ accessToken: 'short-token' });
  });
});

// Kept last: it loads the SDK through the button, which fixes the page's app for this file.
describe('Facebook sign-in on an installation with two Meta apps', () => {
  const settings = (AppId: string) => ({ vars: { AppId }, isEnabled: true });
  const renderFor = (AppId: string) =>
    render(
      <FacebookOauthRender
        isLoading={false}
        status={null}
        settings={settings(AppId)}
        onOAuthSuccess={onOAuthSuccess}
      />
    );

  it('names the cause and opens no dialog for the connector of the second app', () => {
    delete window.FB;
    renderFor('app-1').unmount();
    window.FB = {
      init: vi.fn(),
      login: login as unknown as NonNullable<Window['FB']>['login'],
      api: vi.fn(),
    };

    renderFor('app-2');

    expect(screen.getByText(/two different Meta apps/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue with Facebook' })).toBeDisabled();

    // The connector of the first app still signs in.
    renderFor('app-1');
    const [first] = screen
      .getAllByRole('button', { name: 'Continue with Facebook' })
      .filter(button => !(button as HTMLButtonElement).disabled);
    fireEvent.click(first);
    expect(login).toHaveBeenCalledOnce();
  });
});
