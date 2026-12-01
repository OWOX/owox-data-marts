import { useEffect } from 'react';
import { useFlags } from '../store/hooks';
import { RequestStatus } from '../../shared/types/request-status.ts';
import { isViewOnlySession, useAuth } from '../../features/idp';
import { trackPendingSignUp } from '../../utils/data-layer';

const GTM_SCRIPT_ID = 'gtm-script';
const GTM_NOSCRIPT_ID = 'gtm-noscript';
const GTM_CONTAINER_ID_FLAG = 'GOOGLE_TAG_MANAGER_CONTAINER_ID';

function isGTMAlreadyInstalled(): boolean {
  return Boolean(document.getElementById(GTM_SCRIPT_ID));
}

function createGTMScript(containerId: string): HTMLScriptElement {
  const script = document.createElement('script');
  script.id = GTM_SCRIPT_ID;
  script.innerHTML = `
    (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
    new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
    j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
    'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
    })(window,document,'script','dataLayer','${containerId}');
  `;
  return script;
}

function createGTMNoScript(containerId: string): HTMLElement {
  const noscript = document.createElement('noscript');
  noscript.id = GTM_NOSCRIPT_ID;
  noscript.innerHTML = `
    <iframe src="https://www.googletagmanager.com/ns.html?id=${containerId}" 
            height="0" 
            width="0" 
            style="display:none;visibility:hidden">
    </iframe>
  `;
  return noscript;
}

function insertGTMScript(containerId: string): void {
  if (isGTMAlreadyInstalled()) return;

  const script = createGTMScript(containerId);
  document.head.prepend(script);
}

function insertGTMNoScript(containerId: string): void {
  if (document.getElementById(GTM_NOSCRIPT_ID)) return;

  const noscript = createGTMNoScript(containerId);
  if (document.body.firstChild) {
    document.body.insertBefore(noscript, document.body.firstChild);
  } else {
    document.body.appendChild(noscript);
  }
}

function initializeGTM(containerId: string): void {
  try {
    insertGTMScript(containerId);
    insertGTMNoScript(containerId);
  } catch (error) {
    console.warn('Failed to initialize Google Tag Manager:', error);
  }
}

function extractContainerId(flags: Record<string, unknown>): string {
  const containerId = flags[GTM_CONTAINER_ID_FLAG] as string | undefined;
  return (containerId ?? '').trim();
}

/**
 * Loads GTM when configured via app flags.
 * Skipped in view-only sessions and sessions without project roles so PostHog / GA4 tags
 * and session recordings do not start before project access is available.
 *
 * Limitation: if the session flips normal → view-only mid-SPA after GTM was
 * already bootstrapped, we only stop new dataLayer pushes (see
 * suppressClientAnalytics). Tags already running inside the container are not
 * torn down without a full page reload.
 */
export function GoogleTagManager(): null {
  const { flags, callState } = useFlags();
  const { user } = useAuth();

  useEffect(() => {
    // Fail closed until auth resolves: do not load GTM without a known user.
    if (callState !== RequestStatus.LOADED || !flags || !user) return;
    if (isViewOnlySession(user)) return;
    if (Array.isArray(user.roles) && user.roles.length === 0) return;

    const containerId = extractContainerId(flags);
    if (!containerId) return;

    initializeGTM(containerId);
    // Read here, not on sign-in: a page that never loads GTM keeps the marker.
    trackPendingSignUp(user.id);
  }, [flags, callState, user]);

  return null;
}

export default GoogleTagManager;
