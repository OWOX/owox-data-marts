/* global Blob, URL, document, fetch, window, dashboardUi */
function chatGptSite() {
  return {
    unavailableMessage: dashboardUi.unavailableMessage,
    connectExtras(wants, add) {
      if (!wants.forecast) return;
      add('download', async ({ filename, text }) => {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
        link.download = filename;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      });
    },
    getHostCapabilities: () => ({ serverTools: /^https?:$/.test(window.location.protocol) }),
    async callServerTool({ arguments: args }, { signal }) {
      const response = await fetch('/api/dashboard/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal,
      });
      const outcome = await response.json().catch(() => null);
      if (response.ok && outcome?.status === 'success' && outcome.result) return outcome.result;
      const responseType = response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase();
      if (
        !outcome?.status &&
        (response.status === 404 ||
          response.status === 405 ||
          (response.ok && responseType === 'text/html'))
      ) {
        throw Error(
          'This Site did not serve the dashboard query at /api/dashboard/query. Open the signed-in Site. If this continues, ask the assistant to update this Site with dashboard-worker.mjs.'
        );
      }
      const message =
        typeof outcome?.message === 'string' ? outcome.message.slice(0, 240) : undefined;
      if (
        response.status === 403 &&
        outcome?.status === 'tool_error' &&
        outcome.data_mart_id === args.data_mart_id &&
        outcome.result
      )
        return { ...outcome.result, isError: true };
      if (!dashboardUi.isAccessError(response)) {
        if (outcome?.status === 'tool_error' && outcome.result)
          return { ...outcome.result, isError: true };
        throw Object.assign(
          Error(
            message || 'OWOX did not confirm this request. Check the Run history before you retry.'
          ),
          {
            reason: outcome?.status,
            // A request limit refuses the read before OWOX runs it. Other failures can come
            // after a billed query.
            soft: outcome?.status === 'rate_limited',
            retryAfterMs: outcome?.retryAfterMs,
          }
        );
      }
      const error = dashboardUi.connectionError(message || dashboardUi.unavailableMessage);
      if (
        response.status === 401 &&
        outcome?.status === 'reauthentication_required' &&
        typeof outcome.chatGPTSignInPath === 'string' &&
        outcome.chatGPTSignInPath.startsWith('/signin-with-chatgpt?')
      ) {
        error.signInPath = outcome.chatGPTSignInPath;
      }
      throw error;
    },
  };
}

const { config, public_origin } = JSON.parse(
  document.getElementById('dashboard-definition').textContent
);
dashboardUi.showDashboard(config, chatGptSite(), public_origin);
