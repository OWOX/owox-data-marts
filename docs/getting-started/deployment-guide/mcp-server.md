# Enable the MCP Server on a Self-Managed Deployment

A self-managed OWOX Data Marts deployment serves its own [MCP server](../setup-guide/mcp.md) at `{PUBLIC_ORIGIN}/mcp`. AI assistants such as Claude and ChatGPT connect to it as a custom connector. Each person signs in with their own account of the deployment, and the assistant works with that person's project role.

The deployment is both the MCP server and its OAuth authorization server. It needs no OWOX Cloud account for sign-in.

With `IDP_PROVIDER=better-auth`, the MCP server is on by default. This includes a deployment that you update from an earlier version.

## Before you begin

You need:

- A deployment with `IDP_PROVIDER=better-auth`. See [Self-Managed Authentication](../setup-guide/members-management/better-auth.md). Without an identity provider (`IDP_PROVIDER=none`), the MCP server is not available.
- A public HTTPS address for the deployment, if people use Claude, ChatGPT or Grok on the web or in their desktop apps. These assistants connect to the MCP server from their own cloud. They cannot reach `localhost` or a private network. Claude connects only to the standard HTTPS port, 443. To get such an address, point a domain name at the deployment and use a reverse proxy with a TLS certificate. Then set `PUBLIC_ORIGIN` to this address. Local clients, such as Claude Code or Cursor, can connect to a local or private address.
- A [license key](license-key-setup.md) for the tools that run reports, such as `query_data_mart` and `run_report`. Without it, the assistant can explore and configure the project, but every Report Run finishes as restricted.

## 1. Set the environment variables

| Variable | Value | What happens without it |
| --- | --- | --- |
| `IDP_PROVIDER` | `better-auth` | The MCP server rejects every connection. |
| `IDP_BETTER_AUTH_SECRET` | A random secret of at least 32 characters | The application does not start. |
| `PUBLIC_ORIGIN` | The address people open in the browser, for example `https://data-marts.example.com` | It defaults to `http://localhost:${PORT}`. The application rejects MCP requests to all other addresses with `Invalid MCP resource`. |
| `TRUST_PROXY_HOPS` | The number of reverse proxies in front of the application. Default: `1` | The default is correct for one proxy. Do not set `0` behind a proxy that terminates TLS. With `0`, the application sees `http` instead of `https`, and every MCP request fails with `Invalid MCP resource`. |
| `LICENSE_KEY` | The key created in OWOX Data Marts Cloud | Report Runs started from the assistant finish as restricted. |

```env
IDP_PROVIDER=better-auth
IDP_BETTER_AUTH_SECRET=<random-secret-of-at-least-32-characters>
PUBLIC_ORIGIN=https://data-marts.example.com
LICENSE_KEY=<full-key-copied-from-owox-data-marts-cloud>
```

By default, Claude, ChatGPT and Grok can connect on the web and in their desktop apps. The list does not apply to desktop and command-line clients, such as Claude Code, that receive the OAuth callback over HTTP on `localhost`. To let another web assistant connect, set `MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS` to the full list of origins. A set value replaces the default.

To prevent new connections from more assistants, set `MCP_DYNAMIC_CLIENT_REGISTRATION_ENABLED=false`. Assistants that are already registered continue to work.

The MCP server URL and the OAuth issuer default to `PUBLIC_ORIGIN`. Do not set `MCP_PUBLIC_BASE_URL` or `OWOX_AUTH_PUBLIC_BASE_URL`. OWOX Cloud uses them because its MCP server and its application use different hosts.

Keep `IDP_BETTER_AUTH_SECRET` stable. It also encrypts MCP access tokens. After a change, the current access tokens stop working, and clients get new access tokens with their refresh tokens.

See [Environment Variables](environment-variables.md) for the ways to pass these values.

## 2. Configure the reverse proxy

- Send every path of `PUBLIC_ORIGIN` to the application. The MCP connection uses `/mcp`, `/oauth/*`, `/auth/*` and `/.well-known/oauth-*`. If another service answers `/.well-known/` on the same host, for example for certificate renewal, forward the `/.well-known/oauth-*` paths to the application.
- Keep the `Host` header and send `X-Forwarded-Proto`. The application compares the address of each MCP request with `PUBLIC_ORIGIN`.
- Set the response timeout of `/mcp` to at least 5 minutes. A data query can take up to 3 minutes, and the application keeps an MCP request open for up to 4 minutes.
- Do not buffer the responses of `/mcp`. The application sends some of them as server-sent events.

A self-managed deployment has a single project, so it does not need the per-project subdomains that OWOX Cloud uses.

## 3. Check the setup

Restart the deployment, then request the MCP server metadata:

```bash
curl https://data-marts.example.com/.well-known/oauth-protected-resource
```

The response names your deployment as both the resource and the authorization server:

```json
{
  "resource": "https://data-marts.example.com/mcp",
  "authorization_servers": ["https://data-marts.example.com"],
  "scopes_supported": ["mcp:read", "mcp:write"],
  "resource_documentation": "https://docs.owox.com/docs/getting-started/setup-guide/mcp/"
}
```

Signed-in users find the same URL in **Project Settings → Overview → MCP server**. If this card says that only local clients can use the URL, `PUBLIC_ORIGIN` does not start with `https://`.

## 4. Connect an assistant

Each person adds the URL to their assistant as a custom connector and signs in with their account of the deployment. See [Self-managed deployments](../setup-guide/mcp.md#self-managed-deployments) in the MCP server guide.

## How access works

- An MCP connection acts as the person who signed in, with the role that person has now. A role change applies to the next request.
- If a person is already signed in to OWOX Data Marts in the same browser and has a password, the assistant connects without a password prompt.
- When a person signs out of OWOX Data Marts, the connected assistants keep their access. To disconnect an assistant, disconnect OWOX Data Marts in the connector settings of that assistant. Do not remove a connector that your organization shares.
- Access tokens last one hour. Clients renew them with a refresh token. A refresh token lasts 30 days and changes at every renewal.
- If the deployment receives a replaced refresh token again, it stops renewal for that connection. The access token that the deployment already issued works until it expires. Then the person connects the assistant again.
- When you remove a member from the project, their MCP access ends at the next request.
- When a person changes their password, or an administrator resets it, the access of all assistants of that person ends at the next request. The person sets the new password and then connects the assistants again.
- Report Runs that an assistant starts use the credits of the OWOX Data Marts Cloud project that issued the license key. Other Report Runs use the same credits. See [What costs credits](../setup-guide/mcp.md#what-costs-credits).

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| The assistant cannot connect or reports a network error | Claude, ChatGPT and Grok must reach the deployment over HTTPS from the internet. For Claude, the port must be 443. Open `{PUBLIC_ORIGIN}/.well-known/oauth-protected-resource` from outside your network. |
| The check in step 3 or every MCP request fails with `Invalid MCP resource` | The address of the request does not match `PUBLIC_ORIGIN`. Set `PUBLIC_ORIGIN` to the address people use, then restart. Make sure that the proxy keeps `Host` and sends `X-Forwarded-Proto: https`. Make sure that `TRUST_PROXY_HOPS` is not `0`. |
| Registration fails with `redirect_uri origin is not allowlisted` | If `MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS` is set to an empty value, remove the variable. Then the default list applies. Otherwise, add the origin from the message to `MCP_DYNAMIC_CLIENT_ALLOWED_REDIRECT_ORIGINS`. Also include the default origins that you still use. Then restart. |
| After sign-in, the browser opens OWOX Data Marts instead of returning to the assistant | The person had no password and signed in with an invitation link. The person sets a password and then connects the assistant again. |
| The assistant reports `access_denied` after sign-in | The person has no password. The person opens an invitation link, sets a password and then connects the assistant again. |
| The connection works, but `query_data_mart` and `run_report` runs finish as restricted | Configure a valid [license key](license-key-setup.md). |
| The assistant reports `Your OWOX MCP connection is no longer authorized` | The person changed the password, an administrator reset it, or the person is no longer a project member. If necessary, restore the membership. Then reconnect the assistant. |

## Related guides

- [MCP Server](../setup-guide/mcp.md)
- [Configure a Self-Managed License Key](license-key-setup.md)
- [Self-Managed Authentication](../setup-guide/members-management/better-auth.md)
- [Environment Variables](environment-variables.md)
