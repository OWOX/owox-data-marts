/* global window, boot, App, dashboardUi */

const app = new App({ name: 'OWOX dashboard', version: '1.0.0' }, {});
let pending,
  ready = false;
app.addEventListener('toolresult', result => {
  if (result.isError) {
    pending = undefined;
    dashboardUi.clearDashboard();
    boot.textContent = 'The server declined the dashboard definition.';
    return;
  }
  if (!Object.hasOwn(result._meta || {}, 'dashboard_config')) {
    if (!pending && result.structuredContent?.filename) boot.textContent = 'Dashboard file ready.';
    return;
  }
  const id = result.structuredContent?.dashboard_id;
  if (
    id &&
    id === pending?.structuredContent?.dashboard_id &&
    pending._meta.public_origin === result._meta.public_origin
  )
    return;
  pending = result;
  if (ready)
    dashboardUi.showDashboard(pending._meta.dashboard_config, app, pending._meta.public_origin);
});
app.onteardown = async () => {
  pending = undefined;
  dashboardUi.clearDashboard();
  return {};
};
async function connect() {
  if (window.parent === window) {
    boot.textContent = 'Open this dashboard in an MCP Apps host.';
    return;
  }
  try {
    await app.connect();
    ready = true;
    if (pending)
      dashboardUi.showDashboard(pending._meta.dashboard_config, app, pending._meta.public_origin);
  } catch {
    dashboardUi.clearDashboard();
    boot.textContent = 'The dashboard host could not establish an MCP Apps connection.';
  }
}
void connect();
