import { useEffect, useState } from 'react';
import { Button } from '@owox/ui/components/button';

interface FacebookLoginButtonProps {
  appId: string;
  /** Permissions to ask for. Not used with `configId`. */
  scope?: string;
  /**
   * A Facebook Login for Business configuration. With it the dialog returns a one-time code
   * to `onCode`, which the server exchanges for the token; `onSuccess` is not called.
   */
  configId?: string;
  onSuccess?: (response: FacebookLoginResponse) => void;
  onCode?: (code: string) => void;
  onError?: (error: Error) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}

export interface FacebookLoginResponse {
  accessToken: string;
  expiresIn: number;
  userID: string;
  userName?: string;
  userEmail?: string;
}

// Declare Facebook SDK types
declare global {
  interface Window {
    fbAsyncInit?: () => void;
    FB?: {
      init: (params: { appId: string; cookie: boolean; xfbml: boolean; version: string }) => void;
      login: (
        callback: (response: FacebookAuthResponse) => void,
        options:
          | { scope: string }
          | { config_id: string; response_type: 'code'; override_default_response_type: true }
      ) => void;
      api: (path: string, callback: (response: FacebookUserResponse) => void) => void;
    };
  }
}

interface FacebookAuthResponse {
  status: string;
  authResponse?: {
    accessToken: string;
    expiresIn: number;
    signedRequest: string;
    userID: string;
    /** Present only when the dialog was opened with a configuration. */
    code?: string;
  };
}

interface FacebookUserResponse {
  name?: string;
  email?: string;
  id?: string;
}

let globalAppId: string | null = null;

// A page loads Meta's SDK for one app, so a second connector set up with another app cannot
// sign in here. Said in words an operator can act on: Meta's own error names no cause.
const OTHER_APP_MESSAGE =
  'Sign-in with Facebook is set up for two different Meta apps on this installation, and a page can use only one. Ask your administrator to use the same Meta app for every connector that signs in with Facebook.';

export function FacebookLoginButton({
  appId,
  scope = '',
  configId,
  onSuccess,
  onCode,
  onError,
  disabled = false,
  children,
}: FacebookLoginButtonProps) {
  const [isLoading, setIsLoading] = useState(false);
  const [sdkReady, setSdkReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isOtherApp, setIsOtherApp] = useState(false);

  useEffect(() => {
    // Checked first: the SDK loaded for the other app makes every branch below report "ready".
    if (appId && globalAppId && globalAppId !== appId) {
      setIsOtherApp(true);
      return;
    }

    if (window.FB) {
      setSdkReady(true);
      return;
    }

    if (document.getElementById('facebook-jssdk')) {
      const checkInterval = setInterval(() => {
        if (window.FB) {
          setSdkReady(true);
          clearInterval(checkInterval);
        }
      }, 100);
      return () => {
        clearInterval(checkInterval);
      };
    }

    if (!appId) {
      return;
    }

    globalAppId ??= appId;

    window.fbAsyncInit = function () {
      if (window.FB && globalAppId) {
        window.FB.init({
          appId: globalAppId,
          cookie: true,
          xfbml: true,
          version: 'v26.0',
        });
        setSdkReady(true);
      }
    };

    const script = document.createElement('script');
    script.id = 'facebook-jssdk';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    document.body.appendChild(script);
  }, [appId]);

  const handleLogin = () => {
    if (!window.FB || !sdkReady) {
      const err = new Error('Facebook SDK not loaded or not ready');
      setError(err.message);
      onError?.(err);
      return;
    }

    setIsLoading(true);
    setError(null);

    const fail = () => {
      const err = new Error('User cancelled login or did not fully authorize');
      setError(err.message);
      onError?.(err);
      setIsLoading(false);
    };

    if (configId) {
      window.FB.login(
        (response: FacebookAuthResponse) => {
          // Meta reports this dialog's status as 'unknown' and gives no user: the code is
          // the only sign that the person finished it.
          const code = response.authResponse?.code;
          if (!code) {
            fail();
            return;
          }
          onCode?.(code);
          setIsLoading(false);
        },
        { config_id: configId, response_type: 'code', override_default_response_type: true }
      );
      return;
    }

    window.FB.login(
      (response: FacebookAuthResponse) => {
        if (response.status === 'connected' && response.authResponse) {
          const { accessToken, expiresIn, userID } = response.authResponse;

          window.FB?.api('/me?fields=name,email', (userResponse: FacebookUserResponse) => {
            const result: FacebookLoginResponse = {
              accessToken,
              expiresIn,
              userID,
              userName: userResponse.name,
              userEmail: userResponse.email,
            };
            onSuccess?.(result);
            setIsLoading(false);
          });
        } else {
          fail();
        }
      },
      { scope }
    );
  };

  const isDisabled = disabled || isLoading || !sdkReady || isOtherApp;

  const getButtonContent = () => {
    if (isLoading) {
      return 'Connecting...';
    }
    if (children) {
      return children;
    }
    if (!sdkReady && !isOtherApp) {
      return 'Loading...';
    }
    return 'Continue with Facebook';
  };

  return (
    <div className='flex flex-col gap-2'>
      <Button
        type='button'
        onClick={handleLogin}
        disabled={isDisabled}
        className='flex items-center justify-center gap-2 rounded-md border-none bg-[#1877F2] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#166FE5] disabled:cursor-not-allowed disabled:opacity-60'
      >
        <svg width={20} height={20} viewBox='0 0 24 24' fill='currentColor' aria-hidden='true'>
          <path d='M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z' />
        </svg>
        {getButtonContent()}
      </Button>

      {(isOtherApp || error) && (
        <div className='mt-1 text-xs text-red-600'>{isOtherApp ? OTHER_APP_MESSAGE : error}</div>
      )}
    </div>
  );
}
