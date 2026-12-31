import { FacebookLoginButton } from '../../../../../../../shared/components/FacebookLoginButton';
import type { FacebookLoginResponse } from '../../../../../../../shared/components/FacebookLoginButton';
import type { OauthRenderComponentProps } from '../OauthRenderFactory';

export function FacebookOauthRender({
  isLoading,
  status,
  settings,
  onOAuthSuccess,
}: Pick<OauthRenderComponentProps, 'isLoading' | 'status' | 'settings' | 'onOAuthSuccess'>) {
  const handleFacebookLogin = (response: FacebookLoginResponse) => {
    void onOAuthSuccess({
      accessToken: response.accessToken,
    });
  };

  // A connector that signs in through a Facebook Login for Business configuration sends its
  // ID: the dialog then returns a code, and the connector exchanges it on the server.
  const configId = settings?.vars.ConfigId as string | undefined;

  return (
    <div className='mt-2 mb-2'>
      <FacebookLoginButton
        appId={settings?.vars.AppId as string}
        scope={settings?.vars.Scopes as string | undefined}
        configId={configId}
        onSuccess={handleFacebookLogin}
        onCode={code => void onOAuthSuccess({ code })}
        disabled={isLoading}
      >
        {status?.user ? (
          <>
            Authenticated as <strong>{status.user.name ?? status.user.id}</strong>
          </>
        ) : (
          'Continue with Facebook'
        )}
      </FacebookLoginButton>
    </div>
  );
}
