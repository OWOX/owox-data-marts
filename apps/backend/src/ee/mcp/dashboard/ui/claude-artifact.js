/* global document, window, dashboardUi */
function claudeArtifact(connector, project) {
  let mcp;
  let viewer;
  const readTools = ['get_project_context', 'query_data_mart'];
  // The viewer can inject its SDK after the document opens.
  async function sdkReady(signal) {
    const deadline = Date.now() + 3000;
    while (!signal?.aborted && !window.claude?.use && Date.now() < deadline)
      await new Promise(resolve => window.setTimeout(resolve, 100));
    return typeof window.claude?.use === 'function';
  }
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
          `Approve ${tool || 'connector access'} for “${connector}”, then ${!tool || readTools.includes(tool) ? 'select Refresh data' : 'export again'}.`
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
          `Ask the assistant to publish this dashboard with access to ${!tool || readTools.includes(tool) ? readTools.join(' and ') : tool} on “${connector}”.`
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
      if (error?.code !== 'tool_error')
        throw Object.assign(bridgeError(error, name), {
          reason: error?.code,
          // OWOX bills each query that it runs, so the page sends a read again only when the host
          // refused it before OWOX got it. A timeout or a "retryable" mark does not show that.
          soft: error?.code === 'rate_limited',
          retryAfterMs: error?.retryAfterMs,
        });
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
    reportTools: true,
    async connectExtras(wants, add) {
      if (!(await sdkReady())) return;
      const use = name => window.claude.use(name).catch(() => null);
      if (wants.advice)
        void use('sample').then(sample => {
          if (sample) add('sample', { by: 'Claude', ask: prompt => sample.json(prompt) });
        });
      if (wants.forecast)
        void use('downloads').then(downloads => {
          if (downloads)
            add('download', ({ filename, text }) => downloads.save({ filename, data: text }));
        });
      const [db, user] = await Promise.all([use('db'), use('user')]);
      if (!db) return;
      const me = await user?.id().catch(() => null);
      const names = async ids => user.profiles(ids);
      add('runs', {
        me,
        names,
        save:
          me &&
          (runs =>
            db
              .doc(`runs/${me}`)
              .set({ runs })
              .catch(error => {
                // A viewer who cannot write keeps a local log.
                if (error?.code === 'quota_exceeded')
                  throw Error(
                    'The shared storage of this page is full. Other people do not see your new runs.'
                  );
              })),
        // ponytail: the page reads the documents of 50 viewers. Read by pages if a page gets more.
        subscribe(next) {
          return db
            .collection('runs')
            .limit(50)
            .onSnapshot(
              snapshot =>
                snapshot.metadata?.fromCache ||
                next(snapshot.docs.map(doc => ({ by: doc.id, runs: doc.data()?.runs }))),
              () => {}
            );
        },
      });
      if (!wants.forecast) return;
      add('scenarios', {
        me,
        names,
        shared: true,
        subscribe(next) {
          return db.collection('scenarios').onSnapshot(
            snapshot => next(snapshot.docs.map(doc => ({ uid: doc.id, items: doc.data()?.items }))),
            () => {}
          );
        },
        async save(items) {
          await db.doc(`scenarios/${me}`).set({ items, at: Date.now() });
        },
      });
    },
    getHostCapabilities: () => ({
      serverTools:
        typeof window.claude?.use === 'function' ||
        window.parent !== window ||
        /^https?:$/.test(window.location.protocol),
    }),
    async beforeLoad(signal) {
      const ready = await sdkReady(signal);
      if (signal.aborted) return;
      if (!ready)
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
      viewer ??= await Promise.race([
        window.claude.use('user').then(user => user?.id?.()),
        new Promise(resolve => window.setTimeout(resolve, 3000)),
      ]).catch(() => undefined);
      return viewer;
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
