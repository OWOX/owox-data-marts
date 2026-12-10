import { useCallback, useEffect, useRef } from 'react';

/**
 * For a link that sends the person to another tab to change something this tab shows. Returns
 * `arm`, which the link calls when it is used. From then on, while the component stays mounted,
 * every return to this tab calls `onReturn` once, so a change saved there shows up here, even when
 * the person came back before saving it and returned again after.
 */
export function useRefreshOnReturn(onReturn: () => void): () => void {
  const onReturnRef = useRef(onReturn);
  onReturnRef.current = onReturn;
  const armed = useRef(false);
  const away = useRef(false);

  useEffect(() => {
    const leave = () => {
      away.current = true;
    };
    const comeBack = () => {
      if (!armed.current || !away.current) return;
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      away.current = false;
      onReturnRef.current();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') leave();
      else comeBack();
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', comeBack);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', comeBack);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return useCallback(() => {
    armed.current = true;
  }, []);
}
