import { Link } from 'react-router';
import { Zap } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@owox/ui/components/alert';
import { Button } from '@owox/ui/components/button';
import { useProjectRoute } from '../../../shared/hooks';
import { FINISHED, latestConnectorRun } from '../model/catch-up';
import { useQuickSetupState } from '../model/state';

/** Leads back to the quick setup that built this Data Mart until its outcome has been seen there */
export function QuickSetupCard({
  projectId,
  userId,
  dataMartId,
  runs,
}: {
  projectId: string;
  userId: string;
  dataMartId: string;
  runs: { status: string; type: string }[];
}) {
  const { scope } = useProjectRoute();
  const { state } = useQuickSetupState(projectId, userId);
  if (!state.goal || state.ids.dataMartId !== dataMartId) return null;

  const connector = state.goal.sourceKind === 'connector';
  const seen = Object.keys(state.terminalSeenAtMs ?? {}).length > 0;
  if (state.startCompletedAtMs && (!connector || seen)) return null;

  const run = latestConnectorRun(runs);
  const [title, text, action] = !state.startPressedAtMs
    ? ['Quick setup isn’t finished', 'Pick up where you left off.', 'Continue setup']
    : run && FINISHED.has(run.status)
      ? ['Your first load has finished', 'See what was loaded and where it goes.', 'See results']
      : ['Your first load is running', 'Follow it in quick setup.', 'See progress'];

  return (
    <Alert className='mb-4 flex items-center justify-between gap-4'>
      <Zap className='size-4 shrink-0' />
      <div className='min-w-0 flex-1'>
        <AlertTitle>{title}</AlertTitle>
        <AlertDescription>{text}</AlertDescription>
      </div>
      <Button size='sm' variant='outline' asChild>
        <Link to={scope('/quick-setup')}>{action}</Link>
      </Button>
    </Alert>
  );
}
