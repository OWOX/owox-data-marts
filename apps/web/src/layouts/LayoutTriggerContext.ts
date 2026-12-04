import { createContext, useContext, useLayoutEffect } from 'react';

/** Tells the layout to stop drawing its floating menu button. */
export const LayoutTriggerContext = createContext<(suppressed: boolean) => void>(() => undefined);

/** For a page that draws its own menu button: the layout draws none while the page is mounted. */
export function useSuppressLayoutTrigger(): void {
  const setSuppressed = useContext(LayoutTriggerContext);
  // A layout effect removes the floating button before the browser paints two buttons.
  useLayoutEffect(() => {
    setSuppressed(true);
    return () => {
      setSuppressed(false);
    };
  }, [setSuppressed]);
}
