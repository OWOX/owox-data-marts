import { RedditLoginButton } from '../../../../../../../shared/components/RedditLoginButton/RedditLoginButton';
import type { RedditLoginResponse } from '../../../../../../../shared/components/RedditLoginButton/RedditLoginButton';
import type { OauthRenderComponentProps } from '../OauthRenderFactory';

export function RedditOauthRender({
  isLoading,
  status,
  settings,
  onOAuthSuccess,
}: Pick<OauthRenderComponentProps, 'isLoading' | 'status' | 'settings' | 'onOAuthSuccess'>) {
  const handleRedditLogin = (response: RedditLoginResponse) => {
    void onOAuthSuccess({
      code: response.code,
    });
  };

  return (
    <div className='mt-2 mb-2'>
      <RedditLoginButton
        clientId={settings?.vars.ClientId as string}
        redirectUri={settings?.vars.RedirectUri as string}
        scope={(settings?.vars.Scopes as string) || ''}
        onSuccess={handleRedditLogin}
        disabled={isLoading}
      >
        {status?.user ? (
          <>
            Connected as <strong>{status.user.name ?? status.user.id}</strong>
          </>
        ) : (
          'Continue with Reddit'
        )}
      </RedditLoginButton>
    </div>
  );
}
