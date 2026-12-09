import { Button } from '@owox/ui/components/button';
import { useOAuthPopup } from '../../hooks/useOAuthPopup';

interface RedditLoginButtonProps {
  clientId: string;
  redirectUri: string;
  scope: string;
  onSuccess: (response: RedditLoginResponse) => void;
  onError?: (error: Error) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}

export interface RedditLoginResponse {
  code: string;
}

type RedditAuthMessage =
  | { type: 'REDDIT_AUTH_SUCCESS'; code: string; state: string | null }
  | { type: 'REDDIT_AUTH_ERROR'; error: string };

const REDDIT_AUTH_URL = 'https://www.reddit.com/api/v1/authorize';

function isRedditAuthMessage(data: unknown): data is RedditAuthMessage {
  if (typeof data !== 'object' || data === null) return false;
  const msg = data as Record<string, unknown>;

  if (msg.type === 'REDDIT_AUTH_SUCCESS') {
    return typeof msg.code === 'string';
  }

  if (msg.type === 'REDDIT_AUTH_ERROR') {
    return typeof msg.error === 'string';
  }

  return false;
}

export function RedditLoginButton({
  clientId,
  redirectUri,
  scope,
  onSuccess,
  onError,
  disabled = false,
  children,
}: RedditLoginButtonProps) {
  const normalizedScope = (scope || '')
    .split(/[,\s]+/)
    .map(item => item.trim())
    .filter(Boolean)
    .join(' ');

  const { openPopup, isLoading, error } = useOAuthPopup<RedditLoginResponse, RedditAuthMessage>({
    redirectUri,
    buildAuthUrl: (state: string) => {
      const url = new URL(REDDIT_AUTH_URL);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('duration', 'permanent');
      url.searchParams.set('scope', normalizedScope);
      return url.toString();
    },
    onSuccess,
    onError,
    isAuthMessage: isRedditAuthMessage,
    getSuccessResponse: (msg: RedditAuthMessage) => {
      if (msg.type === 'REDDIT_AUTH_SUCCESS') {
        return { code: msg.code };
      }
      throw new Error('Invalid response');
    },
    getErrorMessage: (msg: RedditAuthMessage) => {
      if (msg.type === 'REDDIT_AUTH_ERROR') {
        return msg.error;
      }
      return 'Unknown error';
    },
  });

  const handleLogin = () => {
    if (!clientId || !redirectUri) {
      onError?.(new Error('Reddit OAuth configuration is incomplete'));
      return;
    }
    openPopup();
  };

  const isDisabled = disabled || isLoading || !clientId || !redirectUri;

  const getButtonContent = () => {
    if (isLoading) {
      return 'Connecting...';
    }
    if (children) {
      return children;
    }
    if (!clientId || !redirectUri) {
      return 'OAuth not configured';
    }
    return 'Continue with Reddit';
  };

  return (
    <div className='flex flex-col gap-2'>
      <Button
        type='button'
        onClick={handleLogin}
        disabled={isDisabled}
        className='flex items-center justify-center gap-2 rounded-md border-none bg-[#FF4500] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#E03D00] disabled:cursor-not-allowed disabled:opacity-60'
      >
        <svg width={20} height={20} viewBox='0 0 24 24' fill='currentColor' aria-hidden='true'>
          <path d='M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z' />
        </svg>
        {getButtonContent()}
      </Button>

      {error && <div className='text-destructive mt-1 text-xs'>{error}</div>}
    </div>
  );
}
