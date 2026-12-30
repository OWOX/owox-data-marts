import { describe, expect, it } from '@jest/globals';
import vm from 'node:vm';
import { TemplateService } from './template-service.js';

describe('TemplateService', () => {
  it('renders sign-in template with redirect-to fallback for OAuth continuations', () => {
    const html = TemplateService.renderSignIn({
      providers: {
        email: true,
        google: true,
        microsoft: false,
      },
      errorMessage: undefined,
      infoMessage: undefined,
    });

    expect(html.match(/urlParams\.get\('redirect-to'\)/g)).toHaveLength(2);
    expect(html.match(/urlParams\.get\('app-redirect-to'\)/g)).toHaveLength(2);
  });

  it('always forces a fresh state for the social buttons, stripping any state already in the URL', () => {
    const html = TemplateService.renderSignIn({
      providers: { email: true, google: true, microsoft: true },
      errorMessage: undefined,
      infoMessage: undefined,
    });

    expect(html).toContain('function alwaysGetFreshStateThenRun(');
    expect(html).toContain("params.delete('state');");
    expect(html).toContain('form.action = `/auth/sign-in/social-intent?${params.toString()}`;');
    expect(html).toContain("form.method = 'POST';");
    expect(html).toContain('nonce = await requestSocialIntentNonce();');
    expect(html).toContain(
      "googleButton?.addEventListener('click', () => alwaysGetFreshStateThenRun('google'));"
    );
    expect(html).toContain(
      "microsoftButton?.addEventListener('click', () => alwaysGetFreshStateThenRun('microsoft'));"
    );
    // No iframe mechanism - ODM's own sign-in page always sends
    // frame-ancestors 'none', so it can never be the target of a same-site
    // helper frame.
    expect(html).not.toContain('ensureStateViaHiddenFrame');
    expect(html).not.toContain('<iframe');
  });

  it('renders sign-up template with the same always-fresh button behavior', () => {
    const html = TemplateService.renderSignUp({
      providers: { email: true, google: true, microsoft: true },
      errorMessage: undefined,
      infoMessage: undefined,
    });

    expect(html).toContain('function alwaysGetFreshStateThenRun(');
    expect(html).toContain('form.action = `/auth/sign-up/social-intent?${params.toString()}`;');
    expect(html).toContain('nonce = await requestSocialIntentNonce();');
    expect(html).toContain(
      "googleButton?.addEventListener('click', () => alwaysGetFreshStateThenRun('google'));"
    );
    expect(html).toContain(
      "microsoftButton?.addEventListener('click', () => alwaysGetFreshStateThenRun('microsoft'));"
    );
  });

  it('shows the account linking notice once, under the options, on the sign-in and sign-up pages', () => {
    const data = {
      providers: { email: true, google: true, microsoft: true },
      errorMessage: undefined,
      infoMessage: undefined,
    };
    for (const html of [TemplateService.renderSignIn(data), TemplateService.renderSignUp(data)]) {
      expect(html.match(/we link them to your account/g)).toHaveLength(1);
      expect(html).toContain('https://www.owox.com/policies/control-your-data');
      expect(html).toContain(
        'https://www.owox.com/policies/privacy#9-cookies-or-other-tracking-technologies'
      );
      expect(html).not.toContain('acknowledge our');
      expect(html.indexOf('we link them to your account')).toBeGreaterThan(
        html.indexOf('Continue with Google')
      );
    }
  });

  it('keeps the short line on the other auth pages', () => {
    const html = TemplateService.renderMagicLinkConfirm({
      intent: 'signup',
      token: 'token',
      callbackURL: '/',
    });

    expect(html).toContain('acknowledge our');
    expect(html).not.toContain('we link them to your account');
  });

  it('offers OWOX Storage in the onboarding without the coming soon notice', () => {
    const html = TemplateService.renderOnboarding();

    expect(html).toContain('OWOX Storage (EU)');
    expect(html).toContain('OWOX Storage (US)');
    // The answer values stay, so earlier and later answers count together.
    expect(html).toContain('value="owox_cloud_eu"');
    expect(html).toContain('value="owox_cloud_us"');
    expect(html).not.toContain('OWOX Cloud');
    expect(html).not.toContain('owox-cloud-modal');
  });

  describe('when the server limits sign-in attempts', () => {
    const limitText = 'Too many sign-in attempts. Wait a few seconds and try again.';

    /** Runs the scripts of the sign-in page with a minimal page around them. */
    function openSignInPage(autoSubmitProvider?: string) {
      const html = TemplateService.renderSignIn({
        providers: { email: true, google: true, microsoft: true },
        errorMessage: undefined,
        infoMessage: undefined,
        autoSubmitProvider,
      });
      const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map(match => match[1]!)
        .filter(script => script.includes('submitSocial'));
      const elements = new Map<string, Record<string, unknown>>();
      const element = (id: string) => {
        if (!elements.has(id)) {
          elements.set(id, {
            classList: { add() {}, remove() {}, toggle() {} },
            addEventListener() {},
            email: { value: 'user@owox.com' },
            password: { value: 'Passw0rd1' },
          });
        }
        return elements.get(id)!;
      };
      let reloads = 0;
      const page = vm.createContext({
        URLSearchParams,
        console,
        document: { getElementById: element, querySelectorAll: () => [] },
        window: { location: { search: '', reload: () => reloads++ } },
        localStorage: { getItem: () => null, setItem() {} },
        fetch: async () => Response.json({ message: 'Too many requests.' }, { status: 429 }),
      });
      vm.runInContext(scripts.join('\n'), page);
      return { page, element, reloads: () => reloads };
    }

    it('tells the user to wait after too many password attempts', async () => {
      const { page, element } = openSignInPage();

      await vm.runInContext('submitEmailSignIn({ preventDefault() {} })', page);

      expect(element('email-signin-status').textContent).toBe(limitText);
      expect(element('email-signin-submit').disabled).toBe(false);
    });

    it('tells the user to wait instead of a reload when social sign-in continues by itself', async () => {
      const { element, reloads } = openSignInPage('google');

      await new Promise(resolve => setImmediate(resolve));

      expect(element('social-auth-status').textContent).toBe(limitText);
      expect(reloads()).toBe(0);
    });
  });
});
