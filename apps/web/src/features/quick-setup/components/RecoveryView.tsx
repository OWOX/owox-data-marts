import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { Alert, AlertDescription } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { AppWizardStepItem, AppWizardStepLoading } from '@owox/ui/components/common/wizard';
import { apiErrorMessage } from '../../../app/api/extract-api-error.util';
import { useProjectRoute } from '../../../shared/hooks';
import { formatRelativeTime } from '../../../shared/utils/formatRelativeTime';
import { mapDataMartListFromDto } from '../../data-marts/list/model/mappers/data-mart-list.mapper';
import type { DataMartListItem } from '../../data-marts/list/model/types';
import type { QuickSetupApi } from '../model/api';
import { trackQuickSetup } from '../model/events';
import { continueSetup, findAlreadySetUp, findRecoveryCandidates } from '../model/recovery';
import type { QuickSetupStore } from '../model/state';
import { BlockTitle } from './GuideStep';

function Row({ item, action }: { item: DataMartListItem; action: React.ReactNode }) {
  return (
    <div className='flex items-center justify-between gap-4'>
      <div className='flex min-w-0 flex-col'>
        <span className='truncate text-sm font-medium'>{item.title}</span>
        <span className='text-muted-foreground text-sm'>
          {item.status.displayName} · created {formatRelativeTime(item.createdAt.toISOString())}
        </span>
      </div>
      {action}
    </div>
  );
}

export function RecoveryView({
  api,
  store,
  userId,
  onContinued,
  onStartNew,
}: {
  api: QuickSetupApi;
  store: QuickSetupStore;
  userId: string;
  onContinued: () => void;
  onStartNew: () => void;
}) {
  const { scope } = useProjectRoute();
  const [lists, setLists] = useState<{ open: DataMartListItem[]; done: DataMartListItem[] }>();
  const [error, setError] = useState<string>();
  const [continuing, setContinuing] = useState<string>();

  useEffect(() => {
    let active = true;
    api.listDataMarts().then(
      response => {
        if (!active) return;
        const items = mapDataMartListFromDto(response);
        const nowMs = Date.now();
        const open = findRecoveryCandidates(items, userId, nowMs);
        const done = findAlreadySetUp(items, userId, nowMs);
        if (!open.length && !done.length) onStartNew();
        else setLists({ open, done });
      },
      () => {
        if (active) setError('Could not load your recent Data Marts. You can start a new setup.');
      }
    );
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- listed once per mount
  }, []);

  const resume = (id: string) => {
    setContinuing(id);
    setError(undefined);
    continueSetup(api, store, id).then(onContinued, (e: unknown) => {
      setError(apiErrorMessage(e, 'Could not continue this setup'));
      setContinuing(undefined);
    });
  };

  if (!lists && !error) return <AppWizardStepLoading variant='list' items={2} />;

  return (
    <>
      {error && (
        <Alert variant='destructive'>
          <AlertTriangle className='h-4 w-4' />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!!lists?.open.length && (
        <AppWizardStepItem>
          <BlockTitle>Started in the last 24 hours</BlockTitle>
          {lists.open.map(item => (
            <Row
              key={item.id}
              item={item}
              action={
                <Button
                  size='sm'
                  variant='outline'
                  disabled={continuing !== undefined}
                  onClick={() => {
                    resume(item.id);
                  }}
                >
                  {continuing === item.id && <Loader2 className='h-4 w-4 animate-spin' />}
                  Continue this setup
                </Button>
              }
            />
          ))}
        </AppWizardStepItem>
      )}
      {!!lists?.done.length && (
        <AppWizardStepItem>
          <BlockTitle>Already set up</BlockTitle>
          {lists.done.map(item => (
            <Row
              key={item.id}
              item={item}
              action={
                <Button size='sm' variant='outline' asChild>
                  <Link
                    to={scope(`/data-marts/${item.id}/data-setup`)}
                    onClick={() => {
                      trackQuickSetup('handoff_clicked', {
                        step: 'data-mart',
                        dataMartId: item.id,
                      });
                    }}
                  >
                    Open Data Mart
                  </Link>
                </Button>
              }
            />
          ))}
        </AppWizardStepItem>
      )}
      <div>
        <Button variant={lists?.open.length ? 'outline' : 'default'} onClick={onStartNew}>
          Start new
        </Button>
      </div>
    </>
  );
}
