import { useState, useEffect, useRef } from 'react';
import { cn } from '@owox/ui/lib/utils';

const FINISH_GRACE_MS = 300;
const HIDE_DELAY_MS = 300;

interface GlobalLoaderProps {
  isLoading: boolean;
  /** A fraction from 0 to 1. The bar shows it once it passes the estimate, and stops estimating. */
  progress?: number;
  className?: string;
}

export function GlobalLoader({ isLoading, progress: reported, className }: GlobalLoaderProps) {
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  // The interval reads the latest value without restarting when it changes.
  const reportedRef = useRef(reported);
  reportedRef.current = reported;
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const runningRef = useRef(false);
  // A new run remounts the bar, so it starts at 0 without animating back from 100.
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (isLoading) {
      if (!runningRef.current) {
        runningRef.current = true;
        setRun(prevRun => prevRun + 1);
        setProgress(0);
        setVisible(true);
      }

      return;
    }

    if (!runningRef.current) return;

    let finishTimeout: NodeJS.Timeout | undefined;
    let hideTimeout: NodeJS.Timeout;
    const finish = () => {
      runningRef.current = false;
      setProgress(100);

      hideTimeout = setTimeout(() => {
        setVisible(false);
      }, HIDE_DELAY_MS);
    };

    // Loading that resumes within the grace period continues the same bar instead of restarting it.
    // A bar already reported as complete has nothing to continue, so it finishes at once.
    if (progressRef.current >= 100) {
      finish();
    } else {
      finishTimeout = setTimeout(finish, FINISH_GRACE_MS);
    }

    return () => {
      clearTimeout(finishTimeout);
      clearTimeout(hideTimeout);
    };
  }, [isLoading]);

  // The estimate runs for as long as the bar is shown, so short loading phases of one run add up.
  useEffect(() => {
    if (!visible) return;

    const progressInterval = setInterval(() => {
      setProgress(prevProgress => {
        if (reportedRef.current === undefined && prevProgress < 90) {
          return prevProgress + (90 - prevProgress) / 10;
        }
        return prevProgress;
      });
    }, 200);

    return () => {
      clearInterval(progressInterval);
    };
  }, [visible]);

  // Declared after the first effect, so a reset to 0 on a new start comes first.
  useEffect(() => {
    if (isLoading && reported !== undefined) {
      // Forward only: a fraction below the estimate holds the bar instead of pulling it back.
      setProgress(prevProgress => Math.max(prevProgress, reported * 100));
    }
  }, [isLoading, reported]);

  return (
    <div
      className={cn(
        'fixed top-0 right-0 left-0 z-50 h-1 transition-opacity duration-300',
        !visible && 'opacity-0',
        className
      )}
    >
      <div
        key={run}
        className='bg-primary h-full transition-all duration-300 ease-out'
        style={{ width: `${progress.toString()}%` }}
      />
    </div>
  );
}
