/* global AbortController, document, structuredClone */
/* global dashboardUi, monthlySeriesError */

dashboardUi.unavailableMessage =
  'Open the published dashboard with your OWOX connection to load data.';
const boot = document.getElementById('boot');
const surface = document.getElementById('surface');
let session;

function clearDashboard() {
  session?.abort();
  session = undefined;
  surface.replaceChildren();
  document.title = 'OWOX dashboard';
  boot.hidden = false;
}

function checkKeys(input) {
  if (!input || typeof input !== 'object') return;
  for (const [key, value] of Object.entries(input)) {
    if (key === 'prototype' || Object.hasOwn(Object.prototype, key))
      throw Error('Unsupported configuration key.');
    checkKeys(value);
  }
}

function showDashboard(config, app, publicOrigin) {
  clearDashboard();
  try {
    checkKeys(config);
    if (
      config?.version !== 1 ||
      !config.project?.id ||
      typeof config.title !== 'string' ||
      !Array.isArray(config.pages) ||
      !config.pages.length ||
      !config.queries ||
      !config.metrics
    )
      throw Error('Expected a v1 dashboard definition.');
    for (const [id, metric] of Object.entries(config.metrics)) {
      const error = monthlySeriesError(config.queries, metric);
      if (error) {
        boot.textContent = `Metric “${id}”. ${error}`;
        return;
      }
    }
    session = new AbortController();
    surface.append(document.getElementById('layout').content.cloneNode(true));
    dashboardUi.applyDashboardTheme(
      config.theme,
      surface.querySelector('header'),
      app,
      session.signal
    );
    dashboardUi.mountDashboard(
      surface.firstElementChild,
      structuredClone(config),
      app,
      session,
      publicOrigin
    );
    document.title = config.title;
    boot.hidden = true;
  } catch {
    clearDashboard();
    boot.textContent =
      'This dashboard definition could not be rendered. Ask the assistant to correct it.';
  }
}

Object.assign(dashboardUi, { clearDashboard, showDashboard });
