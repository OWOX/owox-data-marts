/* global CSS, document, window */
/* global dashboardUi, colorToken, colorValue, fontFamily, isGoogleFontStylesheet, owoxLogo */

const defaultFonts =
  'https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&family=Space+Mono:wght@400;700&display=swap';

/** Scope styles and the external stylesheet to one mounted tool result. */
dashboardUi.applyDashboardTheme = function (theme = {}, header, signal) {
  const root = document.documentElement;
  const logo = header.querySelector('#logo');
  const status = header.querySelector('#brand-status');
  const report = message => {
    if (signal.aborted) return;
    status.textContent = message;
    status.hidden = false;
  };
  const media = window.matchMedia('(prefers-color-scheme: light)');
  const properties = new Set();
  const set = (property, value) => {
    properties.add(property);
    root.style.setProperty(property, value);
  };
  const dark = theme.tokens?.dark ?? {};
  const light = theme.tokens?.light ?? {};
  const keys = new Set([...Object.keys(dark), ...Object.keys(light)]);
  function applyPalette() {
    const viewer = media.matches ? 'light' : 'dark';
    const mode = theme.follow_viewer ? viewer : (theme.color_scheme ?? 'dark');
    const palette = mode === 'dark' ? dark : theme.follow_viewer ? light : { ...dark, ...light };
    root.dataset.theme = mode;
    for (const key of keys) {
      if (!colorToken.test(key)) continue;
      const color = palette[key];
      if (typeof color === 'string' && colorValue.test(color) && CSS.supports('color', color))
        set(key, color);
      else root.style.removeProperty(key);
    }
  }
  media.addEventListener('change', applyPalette, { signal });
  signal.addEventListener(
    'abort',
    () => {
      for (const key of properties) root.style.removeProperty(key);
      delete root.dataset.theme;
      document.body.classList.remove('grid-bg');
    },
    { once: true }
  );
  applyPalette();
  if (Number.isFinite(theme.radius)) set('--radius', theme.radius + 'px');
  document.body.classList.toggle('grid-bg', theme.grid !== false);

  if (theme.logo !== false) {
    const custom = theme.logo;
    if (custom && !/^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,/.test(custom.src)) {
      throw new Error('The dashboard logo must be an embedded image.');
    }
    logo.addEventListener(
      'error',
      () => {
        logo.hidden = true;
        report('The supplied dashboard logo could not be displayed.');
      },
      { signal }
    );
    logo.src = custom?.src ?? owoxLogo;
    logo.alt = custom ? (custom.alt ?? '') : 'OWOX';
    if (custom?.scale) logo.style.setProperty('--logo-scale', String(custom.scale));
    logo.hidden = false;
  }

  const useDefaultFont = !theme.font_body || !theme.font_mono;
  const stylesheet = theme.fonts_css ?? (useDefaultFont ? defaultFonts : undefined);
  if (stylesheet && isGoogleFontStylesheet(stylesheet)) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = stylesheet;
    link.referrerPolicy = 'no-referrer';
    if (theme.fonts_css) {
      link.addEventListener(
        'error',
        () => report('Google Fonts is unavailable. Using installed fonts.'),
        { signal }
      );
    }
    document.head.append(link);
    signal.addEventListener('abort', () => link.remove(), { once: true });
  }
  for (const [property, font, fallback] of [
    ['--font-body', theme.font_body, 'system-ui, sans-serif'],
    ['--font-mono', theme.font_mono, 'ui-monospace, monospace'],
  ]) {
    if (!font) continue;
    if (typeof font !== 'string' || !fontFamily.test(font))
      throw new Error('Invalid dashboard font family.');
    const generic = /^(?:(?:ui-)?(?:sans-serif|serif|monospace)|system-ui|cursive|fantasy)$/i.test(
      font
    );
    set(property, (generic ? font : '"' + font + '"') + ', ' + fallback);
  }
};
