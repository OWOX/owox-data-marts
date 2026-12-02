import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { Button } from '@owox/ui/components/button';
import { LoadingSpinner } from '@owox/ui/components/common/loading-spinner';
import { appFlagsService } from '../../app/services/app-flags.service';
import { ThemeProvider } from '../../app/providers/theme-provider';
import { StatusLabel, StatusTypeEnum } from '../../shared/components/StatusLabel';
import { getAccountApiOrigin } from './use-account-api-origin';
import { EmailTopicSwitches } from './EmailTopicSwitches';
import {
  downloadPersonalDataByLink,
  InvalidAccountLinkError,
  parseAccountLink,
  requestErasureByLink,
  updateEmailPreferenceByLink,
  type AccountLinkAction,
  type EmailLink,
  type SignedEmailPreferences,
  type SubscriptionLink,
} from './account-link.service';

/** Public capability-link flow: no authentication, project initialization or analytics. */
export function AccountLinkPage({ action }: { action: AccountLinkAction }) {
  const [params] = useSearchParams();
  const location = useLocation();
  const link = useMemo(() => parseAccountLink(params, action), [params, action]);
  const flags = useQuery({
    queryKey: ['public-account-flags'],
    queryFn: ({ signal }) => appFlagsService.getPublicFlags(signal),
    enabled: link.success,
    staleTime: Infinity,
    refetchOnReconnect: false,
  });
  const origin = getAccountApiOrigin(flags.data);
  const title = TITLES[action];

  let content: ReactNode;
  if (!link.success) {
    content = <LinkError>Open the full link from your OWOX email.</LinkError>;
  } else if (flags.isPending) {
    content = <LoadingSpinner message='Loading profile settings...' />;
  } else if (flags.isError && !origin) {
    content = (
      <>
        <LinkError>Could not load profile settings. Try again.</LinkError>
        <Button variant='outline' onClick={() => void flags.refetch()}>
          Try again
        </Button>
      </>
    );
  } else if (!origin) {
    content = <LinkError>This link is available only in OWOX Cloud.</LinkError>;
  } else if (action === 'subscriptions') {
    content = (
      <EmailLinkPreferences
        key={location.key}
        origin={origin}
        link={link.data as SubscriptionLink}
      />
    );
  } else if (action === 'erasure') {
    content = <EmailLinkErasure key={location.key} origin={origin} link={link.data} />;
  } else {
    content = <EmailLinkExport key={location.key} origin={origin} link={link.data} />;
  }

  return (
    <ThemeProvider>
      <meta name='referrer' content='no-referrer' />
      <div className='bg-background flex min-h-dvh flex-col items-center justify-center gap-3 p-4'>
        <main className='bg-card text-card-foreground flex w-full max-w-lg flex-col items-start gap-4 rounded-lg p-6 shadow-lg'>
          <h1 className='text-lg font-semibold'>{title}</h1>
          {content}
        </main>
      </div>
    </ThemeProvider>
  );
}

const TITLES: Record<AccountLinkAction, string> = {
  subscriptions: 'Email preferences',
  export: 'Personal data',
  erasure: 'Profile deletion',
};

function LinkError({ children }: { children: ReactNode }) {
  return (
    <p role='alert' className='text-destructive text-sm'>
      {children}
    </p>
  );
}

function EmailLinkExport({ origin, link }: { origin: string; link: EmailLink }) {
  const download = useMutation({
    mutationFn: () => downloadPersonalDataByLink(origin, link),
    gcTime: 0,
  });
  return (
    <>
      <p className='text-muted-foreground text-sm'>
        Download your profile information and details about how OWOX uses your personal data.
      </p>
      <Button
        disabled={download.isPending}
        onClick={() => {
          download.mutate();
        }}
      >
        {download.isPending ? 'Preparing download...' : 'Download personal data'}
      </Button>
      {download.isError && (
        <LinkError>
          Could not download your data. Open the link from your email and try again.
        </LinkError>
      )}
    </>
  );
}

function EmailLinkErasure({ origin, link }: { origin: string; link: EmailLink }) {
  const erasure = useMutation({
    mutationFn: () => requestErasureByLink(origin, link),
    gcTime: 0,
  });

  if (erasure.isSuccess) {
    return erasure.data === 'created' ? (
      <>
        <p role='status'>
          <StatusLabel type={StatusTypeEnum.SUCCESS}>Deletion requested</StatusLabel>
        </p>
        <p className='text-muted-foreground text-sm'>
          Your Cloud profile and personal data will be deleted after the request is confirmed. To
          cancel while the request is pending, sign in and open My account.
        </p>
      </>
    ) : (
      <>
        <p role='status'>
          <StatusLabel type={StatusTypeEnum.INFO}>Request already exists</StatusLabel>
        </p>
        <p className='text-muted-foreground text-sm'>
          A deletion request for this profile already exists, so no new request was created.
        </p>
      </>
    );
  }

  return (
    <>
      <p className='text-muted-foreground text-sm'>
        Request deletion of your Cloud profile and personal data. After the request is confirmed,
        your name, email addresses, and phone number are anonymized or removed, and you are
        unsubscribed from OWOX emails.
      </p>
      <Button
        variant='destructive'
        disabled={erasure.isPending}
        onClick={() => {
          erasure.mutate();
        }}
      >
        {erasure.isPending ? 'Requesting deletion...' : 'Request profile deletion'}
      </Button>
      {erasure.isError && (
        <LinkError>
          {erasure.error instanceof InvalidAccountLinkError
            ? 'This link is invalid, or the profile was already deleted. Open the full link from your OWOX email.'
            : 'Could not request profile deletion. Try again.'}
        </LinkError>
      )}
    </>
  );
}

function EmailLinkPreferences({ origin, link }: { origin: string; link: SubscriptionLink }) {
  const [preferences, setPreferences] = useState<SignedEmailPreferences>();
  const started = useRef(false);
  const { mutate, isPending, isError, variables } = useMutation({
    mutationFn: ({ proof, subscribed }: { proof: SubscriptionLink; subscribed: boolean }) =>
      updateEmailPreferenceByLink(origin, proof, subscribed),
    onSuccess: setPreferences,
    gcTime: 0,
  });
  useEffect(() => {
    // Strict Mode's effect replay must not emit the unsubscribe event twice.
    if (started.current) return;
    started.current = true;
    mutate({ proof: link, subscribed: false });
  }, [link, mutate]);

  if (!preferences) {
    return isError ? (
      <>
        <LinkError>
          Could not update your email preferences. The link may be invalid or expired.
        </LinkError>
        <Button
          variant='outline'
          disabled={isPending}
          onClick={() => {
            mutate({ proof: link, subscribed: false });
          }}
        >
          Try again
        </Button>
      </>
    ) : (
      <LoadingSpinner message='Updating email preferences...' />
    );
  }

  return (
    <>
      {!isError && (
        <p role='status'>
          <StatusLabel type={isPending ? StatusTypeEnum.NEUTRAL : StatusTypeEnum.SUCCESS}>
            {isPending ? 'Saving email preferences...' : 'Email preferences updated'}
          </StatusLabel>
        </p>
      )}
      <p className='text-muted-foreground text-sm'>
        You can choose which emails you receive below.
      </p>
      <div className='w-full'>
        <EmailTopicSwitches
          topics={preferences.topics}
          saving={isPending}
          savingId={variables?.proof.topicId}
          onChange={({ id, subscribed }) => {
            const topic = preferences.topics.find(topic => topic.id === id);
            if (topic)
              mutate({ proof: { ...link, topicId: id, signature: topic.signature }, subscribed });
          }}
        />
      </div>
      {isError && <LinkError>Could not save your email preference. Try again.</LinkError>}
    </>
  );
}
