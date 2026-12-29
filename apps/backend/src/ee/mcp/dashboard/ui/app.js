/* global window, boot, App, dashboardUi */

const app = new App({ name: 'OWOX dashboard', version: '1.0.0' }, {});
const host = {
  preview: true,
  reportTools: true,
  getHostCapabilities: () => app.getHostCapabilities(),
  callServerTool: (call, options) => app.callServerTool(call, options),
  connectExtras(wants, add) {
    const offers = app.getHostCapabilities() ?? {};
    if (wants.advice && offers.sampling)
      add('sample', {
        by: 'The assistant',
        async ask(prompt) {
          const { content } = await app.createSamplingMessage({
            messages: [{ role: 'user', content: { type: 'text', text: prompt } }],
            maxTokens: 2000,
          });
          const text = [content].flat().find(block => block?.type === 'text')?.text ?? '';
          return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        },
      });
    if (wants.forecast && offers.downloadFile)
      add('download', async ({ filename, text }) => {
        const { isError } = await app.downloadFile({
          contents: [
            {
              type: 'resource',
              resource: { uri: 'file:///' + filename, mimeType: 'text/csv', text },
            },
          ],
        });
        if (isError)
          throw Object.assign(Error('The host declined the file.'), { code: 'declined' });
      });
  },
};
let pending,
  ready = false;
app.addEventListener('toolresult', result => {
  if (result.isError) {
    pending = undefined;
    dashboardUi.clearDashboard();
    boot.textContent = 'The server declined the dashboard definition.';
    return;
  }
  if (!Object.hasOwn(result._meta || {}, 'dashboard_config')) return;
  const id = result.structuredContent?.dashboard_id;
  if (
    id &&
    id === pending?.structuredContent?.dashboard_id &&
    pending._meta.public_origin === result._meta.public_origin
  )
    return;
  pending = result;
  if (ready)
    dashboardUi.showDashboard(pending._meta.dashboard_config, host, pending._meta.public_origin);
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
      dashboardUi.showDashboard(pending._meta.dashboard_config, host, pending._meta.public_origin);
  } catch {
    dashboardUi.clearDashboard();
    boot.textContent = 'The dashboard host could not establish an MCP Apps connection.';
  }
}
void connect();
