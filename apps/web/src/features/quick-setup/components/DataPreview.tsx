import { useEffect, useRef, useState } from 'react';
import { Table } from 'lucide-react';
import { AppWizardStepItem } from '@owox/ui/components/common/wizard';
import { Skeleton } from '@owox/ui/components/skeleton';
import { GuideStep } from './GuideStep';
import { apiErrorMessage } from '../../../app/api';
import { UpgradePlanText } from '../../cloud-billing/CreditConsumptionLink';
import { PreviewResultsTable } from '../../data-marts/edit/components/DataMartPreview/PreviewResultsTable';
import type { PreviewDataMartResponseDto } from '../../data-marts/shared/types/api';
import type { QuickSetupApi } from '../model/api';

const PREVIEW_LIMIT = 10;

/** Checks the schema on every `tick` until it exists, then previews once per `runKey`. */
export function DataPreview({
  api,
  dataMartId,
  tick,
  runKey,
  loading = false,
  actions,
}: {
  api: QuickSetupApi;
  dataMartId: string;
  tick: number;
  runKey: string;
  /** Shows a placeholder until the preview comes */
  loading?: boolean;
  actions?: React.ReactNode;
}) {
  const [preview, setPreview] = useState<PreviewDataMartResponseDto>();
  const [note, setNote] = useState<string>();
  const [empty, setEmpty] = useState(false);
  const seen = useRef<{
    schemaReady: boolean;
    previewedFor?: string;
    busy: boolean;
    missed?: boolean;
  }>({ schemaReady: false, busy: false });
  // A tick that came while a check was running is checked again after it
  const [again, setAgain] = useState(0);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!tick) return;
    if (seen.current.busy) {
      seen.current.missed = true;
      return;
    }
    const live = () => mounted.current;
    const check = seen.current;
    check.busy = true;
    const load = async () => {
      if (!check.schemaReady) {
        const dataMart = await api.getDataMart(dataMartId);
        check.schemaReady = !!dataMart.schema?.fields.length;
        if (live()) {
          setNote(undefined);
          setEmpty(!check.schemaReady);
        }
      }
      if (!check.schemaReady || check.previewedFor === runKey) return;
      check.previewedFor = runKey;
      try {
        const result = await api.previewDataMart(dataMartId, { limit: PREVIEW_LIMIT });
        if (!live()) return;
        setPreview(result);
        setNote(undefined);
      } catch (e) {
        if (live()) setNote(apiErrorMessage(e, 'The preview is not available.'));
      }
    };
    void load()
      .catch((e: unknown) => {
        if (live()) setNote(apiErrorMessage(e, 'The preview is not available.'));
      })
      .finally(() => {
        check.busy = false;
        if (check.missed && live()) {
          check.missed = false;
          setAgain(n => n + 1);
        }
      });
  }, [api, dataMartId, tick, runKey, again]);

  if (!preview && !note && !loading && !empty) return null;
  return (
    <GuideStep icon={Table} title='Preview data' status='current' actions={actions}>
      <AppWizardStepItem>
        {!preview && !note && !loading && (
          <p className='text-muted-foreground text-sm'>No data loaded yet.</p>
        )}
        {!preview && !note && loading && (
          <div className='flex flex-col gap-2' role='status'>
            <p className='text-muted-foreground text-sm'>Loading the preview…</p>
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className='h-6 w-full' />
            ))}
          </div>
        )}
        {note && (
          <p className='text-muted-foreground text-sm'>
            <UpgradePlanText text={note} source='quick_setup' />
          </p>
        )}
        {preview && <PreviewResultsTable columns={preview.columns} rows={preview.rows} />}
      </AppWizardStepItem>
    </GuideStep>
  );
}
