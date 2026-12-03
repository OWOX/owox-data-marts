import { ShieldAlert, ShieldX } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@owox/ui/components/popover';
import { useEffect, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { DataQualityCompactSummary } from '../../shared/types';
import {
  DATA_QUALITY_STATUS_TEXT_CLASSES,
  getDataQualityStatusVisual,
} from '../../shared/utils/data-quality-status';
import { DataQualitySummaryDetails } from '../../data-quality/components/DataQualitySummaryDetails';
import { pluralizeCount } from '../model/erd-node';

interface DataQualityCanvasStatusIconProps {
  dataMartTitle: string;
  summary: DataQualityCompactSummary;
  onOpenQuality: () => void;
  onRunQuality: () => Promise<void>;
}

const PREVIEW_OPEN_DELAY_MS = 100;
const PREVIEW_CLOSE_DELAY_MS = 200;

export function DataQualityCanvasStatusIcon({
  dataMartTitle,
  summary,
  onOpenQuality,
  onRunQuality,
}: DataQualityCanvasStatusIconProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isStartingQuality, setIsStartingQuality] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const openActionRef = useRef<HTMLButtonElement>(null);
  const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isPinnedRef = useRef(false);
  const restoreFocusOnCloseRef = useRef(false);
  const suppressFocusOpenRef = useRef(false);
  const presentation = getDataQualityStatusVisual(summary);
  const StatusIcon = presentation.icon;
  const resultIndicators = [
    {
      count: summary.errorChecks,
      singular: 'execution error',
      tone: 'error' as const,
      icon: ShieldX,
    },
    {
      count: summary.errorFindings,
      singular: 'critical finding',
      tone: 'error' as const,
      icon: ShieldAlert,
    },
    {
      count: summary.warningFindings,
      singular: 'warning finding',
      tone: 'warning' as const,
      icon: ShieldAlert,
    },
    {
      count: summary.noticeFindings,
      singular: 'notice finding',
      tone: 'notice' as const,
      icon: ShieldAlert,
    },
  ].filter(indicator => indicator.count > 0);
  const showResultIndicators =
    (summary.state === 'ISSUES' || summary.state === 'EXECUTION_FAILED') &&
    resultIndicators.length > 0;
  const resultIndicatorLabel = resultIndicators
    .map(indicator => pluralizeCount(indicator.count, indicator.singular))
    .join(', ');
  const actionLabel = `Open Data Quality for ${dataMartTitle}: ${presentation.label}${showResultIndicators ? `, ${resultIndicatorLabel}` : ''}`;

  function clearOpenTimer() {
    if (openTimerRef.current === null) return;
    clearTimeout(openTimerRef.current);
    openTimerRef.current = null;
  }

  function clearCloseTimer() {
    if (closeTimerRef.current === null) return;
    clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }

  function clearPreviewTimers() {
    clearOpenTimer();
    clearCloseTimer();
  }

  function schedulePreviewOpen() {
    clearCloseTimer();
    if (isOpen || isPinnedRef.current || openTimerRef.current !== null) return;

    openTimerRef.current = setTimeout(() => {
      openTimerRef.current = null;
      if (isPinnedRef.current) return;
      setIsOpen(true);
    }, PREVIEW_OPEN_DELAY_MS);
  }

  function schedulePreviewClose() {
    clearOpenTimer();
    if (!isOpen || isPinnedRef.current || closeTimerRef.current !== null) return;

    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      if (isPinnedRef.current) return;
      setIsOpen(false);
    }, PREVIEW_CLOSE_DELAY_MS);
  }

  function handleTriggerClick(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation();
    event.preventDefault();
    clearPreviewTimers();

    if (isPinnedRef.current && isOpen) {
      isPinnedRef.current = false;
      setIsOpen(false);
      return;
    }

    isPinnedRef.current = true;
    setIsOpen(true);

    if (event.detail === 0) {
      queueMicrotask(() => {
        openActionRef.current?.focus();
      });
    }
  }

  function handleOpenChange(nextOpen: boolean) {
    clearPreviewTimers();
    if (nextOpen) {
      isPinnedRef.current = true;
      setIsOpen(true);
      return;
    }

    isPinnedRef.current = false;
    setIsOpen(false);
  }

  async function handleRunQuality() {
    if (presentation.isActive || isStartingQuality) return;

    setIsStartingQuality(true);
    try {
      await onRunQuality();
    } finally {
      setIsStartingQuality(false);
    }
  }

  useEffect(() => {
    return () => {
      if (openTimerRef.current !== null) clearTimeout(openTimerRef.current);
      if (closeTimerRef.current !== null) clearTimeout(closeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;

    function handleOutsidePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return;

      if (openTimerRef.current !== null) {
        clearTimeout(openTimerRef.current);
        openTimerRef.current = null;
      }
      if (closeTimerRef.current !== null) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      isPinnedRef.current = false;
      setIsOpen(false);
    }

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
    };
  }, [isOpen]);

  return (
    <Popover open={isOpen} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type='button'
          className={`${showResultIndicators ? '' : DATA_QUALITY_STATUS_TEXT_CLASSES[presentation.tone]} -ml-0.5 inline-flex shrink-0 cursor-pointer items-center rounded p-0.5 transition-colors ${showResultIndicators ? 'gap-1.5' : ''}`}
          aria-label={actionLabel}
          onPointerDown={event => {
            event.stopPropagation();
          }}
          onPointerEnter={() => {
            schedulePreviewOpen();
          }}
          onPointerLeave={() => {
            schedulePreviewClose();
          }}
          onFocus={() => {
            if (suppressFocusOpenRef.current) {
              suppressFocusOpenRef.current = false;
              return;
            }
            schedulePreviewOpen();
          }}
          onBlur={() => {
            schedulePreviewClose();
          }}
          onClick={handleTriggerClick}
        >
          {showResultIndicators ? (
            resultIndicators.map(indicator => {
              const label = pluralizeCount(indicator.count, indicator.singular);
              const IndicatorIcon = indicator.icon;
              return (
                <span
                  key={indicator.singular}
                  role='img'
                  aria-label={label}
                  className={`${DATA_QUALITY_STATUS_TEXT_CLASSES[indicator.tone]} inline-flex items-center gap-0.5`}
                >
                  <IndicatorIcon className='size-4' aria-hidden={true} />
                  <span className='leading-none font-medium tabular-nums'>{indicator.count}</span>
                </span>
              );
            })
          ) : (
            <StatusIcon
              className={`size-4 ${summary.state === 'RUNNING' ? 'animate-spin' : ''}`}
              aria-hidden={true}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={contentRef}
        side='top'
        align='center'
        role='region'
        aria-label={`Data Quality checks for ${dataMartTitle}`}
        className='w-72 max-w-72 p-3 text-xs sm:w-72 sm:max-w-72'
        onOpenAutoFocus={event => {
          event.preventDefault();
        }}
        onCloseAutoFocus={event => {
          event.preventDefault();
          if (!restoreFocusOnCloseRef.current) return;

          restoreFocusOnCloseRef.current = false;
          suppressFocusOpenRef.current = true;
          triggerRef.current?.focus({ preventScroll: true });
          queueMicrotask(() => {
            suppressFocusOpenRef.current = false;
          });
        }}
        onEscapeKeyDown={() => {
          restoreFocusOnCloseRef.current = true;
        }}
        onPointerEnter={() => {
          clearCloseTimer();
        }}
        onPointerLeave={() => {
          schedulePreviewClose();
        }}
        onPointerDown={event => {
          event.stopPropagation();
        }}
      >
        <DataQualitySummaryDetails
          dataMartTitle={dataMartTitle}
          summary={summary}
          isStartingQuality={isStartingQuality}
          onOpenQuality={onOpenQuality}
          onRunQuality={() => {
            void handleRunQuality();
          }}
          openActionRef={openActionRef}
        />
      </PopoverContent>
    </Popover>
  );
}
