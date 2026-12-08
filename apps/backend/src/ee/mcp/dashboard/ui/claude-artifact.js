/* global document, window, dashboardUi */
function claudeArtifact(connector, project) {
  let mcp;
  function bridgeError(error, tool) {
    switch (error?.code) {
      case 'server_not_connected':
      case 'needs_reauth':
        return dashboardUi.connectionError(
          `Reconnect “${connector}”, choose the OWOX project “${project.title}” and reopen the dashboard.`
        );
      case 'blocked_by_policy':
        return dashboardUi.connectionError('Your organization does not allow this OWOX request.');
      case 'selection_required':
        return dashboardUi.connectionError(
          `Select the “${connector}” connection for this dashboard.`
        );
      case 'approval_required':
        return dashboardUi.connectionError(
          `Approve ${tool || 'connector access'} for “${connector}”, then select Refresh data.`
        );
      case 'not_granted':
        return dashboardUi.connectionError(
          `Reload the dashboard and approve access to “${connector}”.`
        );
      case 'capability_disabled':
        return dashboardUi.connectionError(
          'Connector access is disabled. Check your workspace settings.'
        );
      case 'not_in_manifest':
      case 'capability_removed':
        return dashboardUi.connectionError(
          `Ask the assistant to publish this dashboard with access to get_project_context and query_data_mart on “${connector}”.`
        );
      default:
        if (dashboardUi.isAccessError(error))
          return dashboardUi.connectionError(`Check access to “${connector}”.`);
        return Error(
          `Could not reach “${connector}”. Check the OWOX Run history before you retry.`
        );
    }
  }
  async function callTool(name, args) {
    let payload;
    let isError = false;
    try {
      ({ payload } = await mcp.callTool(connector, name, args, { cache: false }));
    } catch (error) {
      if (error?.code !== 'tool_error') throw bridgeError(error, name);
      isError = true;
      payload = String(error.message);
    }
    if (typeof payload === 'string') {
      try {
        payload = JSON.parse(payload);
      } catch {
        if (isError) return { isError, content: [{ type: 'text', text: payload }] };
        throw dashboardUi.connectionError(`OWOX returned unreadable data for ${name}.`);
      }
    }
    return { isError, structuredContent: payload };
  }
  return {
    unavailableMessage: dashboardUi.unavailableMessage,
    getHostCapabilities: () => ({
      serverTools:
        typeof window.claude?.use === 'function' ||
        window.parent !== window ||
        /^https?:$/.test(window.location.protocol),
    }),
    async beforeLoad(signal) {
      // The viewer can inject its connector SDK after the document opens.
      const deadline = Date.now() + 3000;
      while (!signal.aborted && !window.claude?.use && Date.now() < deadline)
        await new Promise(resolve => window.setTimeout(resolve, 100));
      if (signal.aborted) return;
      if (typeof window.claude?.use !== 'function')
        throw dashboardUi.connectionError(
          'The dashboard viewer did not load its connector API. Open the published dashboard. If the error persists, ask the assistant for a new export.'
        );
      try {
        const bridge = await window.claude.use('mcp');
        if (signal.aborted) return;
        mcp = bridge;
      } catch (error) {
        throw bridgeError(error);
      }
      if (!mcp)
        throw dashboardUi.connectionError(
          `Check access to “${connector}” in this dashboard’s permissions. If the connection is missing, ask the assistant to publish with connector access.`
        );
      if (typeof mcp.callTool !== 'function')
        throw dashboardUi.connectionError(
          'This viewer does not support connector calls through mcp.callTool.'
        );
      const context = await callTool('get_project_context', {});
      if (context.isError) {
        const code = context.structuredContent?.error_code;
        const reason = typeof code === 'string' && /^[a-z_]{1,64}$/.test(code) ? ` (${code})` : '';
        throw dashboardUi.connectionError(
          `OWOX could not run get_project_context${reason}. Check access for “${connector}”.`
        );
      }
      const id = context.structuredContent?.current_project?.id;
      if (!id)
        throw dashboardUi.connectionError(
          'OWOX did not return a project ID for get_project_context.'
        );
      if (id !== project.id) {
        throw dashboardUi.connectionError(
          `Connect “${connector}” to the OWOX project “${project.title}” to load this dashboard.`
        );
      }
    },
    callServerTool: ({ name, arguments: args }) => callTool(name, args),
  };
}

const { config, connector, public_origin } = JSON.parse(
  document.getElementById('dashboard-definition').textContent
);
dashboardUi.showDashboard(
  { ...config, connector },
  claudeArtifact(connector, config.project),
  public_origin
);
