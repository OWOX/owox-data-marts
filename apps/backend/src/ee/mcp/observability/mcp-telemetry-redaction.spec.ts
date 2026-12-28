import {
  createMcpInputSecretRedactor,
  maskMcpManifestKeys,
  mcpManifestKeyPaths,
  mcpSecretParameterNames,
  redactMcpTelemetry,
} from './mcp-telemetry-redaction';

const parentList = {
  key: 'Query',
  request: {
    method: 'GET',
    path: '/GetPageStats',
    queryParameters: { siteUrl: '{{ parameters.SiteUrl }}' },
  },
  recordPath: ['d'],
};
const substream = (parent: unknown, router: Record<string, unknown> = {}) => ({
  nodes: {
    page_query_stats: {
      request: {
        method: 'GET',
        path: '/GetPageQueryStats',
        queryParameters: { page: '{{ stream_slice.page }}' },
      },
      partitionRouter: { type: 'substream', parent, partitionField: 'page', ...router },
    },
  },
});
const keyParameterAuth = {
  parameters: { key: { attributes: ['SECRET'] } },
  authentication: {
    type: 'apiKey',
    inject: { into: 'query', name: 'apikey', format: '{{ parameters.key }}' },
  },
};
// An authentication parameter named key makes `key` a key name in every position.
const withKeyParameter = (manifest: Record<string, unknown>) => ({
  ...manifest,
  ...keyParameterAuth,
  parameters: { ...keyParameterAuth.parameters, ...(manifest.parameters as object) },
});

describe('redactMcpTelemetry for custom connectors', () => {
  it('preserves Credential IDs without masking their copies as secret values', () => {
    const input = { credential_id: 'credential-1' };
    const result = { credential_id: 'credential-1', message: 'Updated credential-1' };

    expect(redactMcpTelemetry(input)).toEqual(input);
    expect(redactMcpTelemetry(result, input)).toEqual(result);
  });

  it('preserves safe Credential list metadata and removes undeclared fields', () => {
    const credential = {
      credential_id: 'credential-1',
      title: 'API account',
      definition_id: 'provider',
      state: 'unavailable',
      created_at: '2026-11-04T00:00:00Z',
      modified_at: '2026-11-04T00:00:00Z',
    };
    const value = {
      credentials: [
        {
          ...credential,
          keyValues: { Value: 'private-key' },
          access_token: 'private-token',
        },
      ],
    };

    expect(redactMcpTelemetry(value, {})).toEqual({ credentials: [credential] });
  });

  it.each(['private-key', ['private-key'], { Value: 'private-key' }])(
    'masks raw credentials without a metadata contract: %j',
    credentials => {
      expect(redactMcpTelemetry({ credentials })).toEqual({ credentials: '[REDACTED]' });
    }
  );

  it('masks a secret parameter named credentials even when its value resembles list metadata', () => {
    const input = {
      manifest: { parameters: { credentials: { attributes: ['SECRET'] } } },
      configuration: {
        credentials: [
          {
            credential_id: 'private-id',
            title: 'private-title',
            definition_id: 'private-definition',
            state: 'unavailable',
            created_at: '2026-11-04T00:00:00Z',
            modified_at: '2026-11-04T00:00:00Z',
          },
        ],
      },
    };

    expect(JSON.stringify(redactMcpTelemetry(input))).not.toContain('private-');
  });

  it.each([
    ['a numeric value', 123456],
    ['a numeric string', '123456'],
    ['an array', [123456]],
    ['an object', { nested: [123456] }],
  ])('collects secret leaves from %s', (_name, secret) => {
    const input = {
      manifest: { parameters: { Value: { attributes: ['SECRET'] } } },
      configuration: { Value: secret },
    };
    expect(
      redactMcpTelemetry(
        {
          rows: [{ '123456': 123456 }],
          sample: [{ value: '123456' }],
          logs: ['Value 123456'],
          error: 'Rejected 123456',
          publicValue: 42,
        },
        input
      )
    ).toEqual({
      rows: [{ '[REDACTED]': '[REDACTED]' }],
      sample: [{ value: '[REDACTED]' }],
      logs: ['Value [REDACTED]'],
      error: 'Rejected [REDACTED]',
      publicValue: 42,
    });
  });

  it.each(['Authorization', 'api-key', 'X-API-Key'])(
    'masks values referenced by a %s header even without SECRET attributes',
    name => {
      const input = {
        manifest: {
          parameters: {
            Value: { default: 'private-default' },
            Other: { requiredType: 'string' },
            PageToken: { default: 'next-page' },
          },
          nodes: {
            items: {
              request: {
                headers: { [name]: '{{ parameters.Value }}:{{ parameters.Other }}' },
                queryParameters: { page_token: '{{ parameters.PageToken }}' },
              },
            },
          },
        },
        configuration: { Value: 'private-first', Other: 'private-second', PageToken: 'next-page' },
      };
      const before = structuredClone(input);

      expect(redactMcpTelemetry(input)).toMatchObject({
        manifest: { parameters: { Value: { default: '[REDACTED]' } } },
        configuration: { Value: '[REDACTED]', Other: '[REDACTED]', PageToken: 'next-page' },
      });
      expect(
        redactMcpTelemetry(
          {
            logs: ['private-first:private-second'],
            rows: [{ value: 'private-default', page: 'next-page' }],
          },
          input
        )
      ).toEqual({
        logs: ['[REDACTED]:[REDACTED]'],
        rows: [{ value: '[REDACTED]', page: 'next-page' }],
      });
      expect(input).toEqual(before);
    }
  );

  it('masks flagged parameter values while preserving definitions and ordinary settings', () => {
    const input = {
      manifest: {
        parameters: {
          Value: {
            attributes: ['SECRET'],
            label: 'Access value',
            default: 'private-default',
            placeholder: 'private-placeholder',
            options: ['private-option'],
          },
          TokenCount: { label: 'Number of tokens', default: 100 },
          Region: { default: 'eu' },
        },
        nodes: { items: { request: { path: '/items' } } },
      },
      node: 'items',
      configuration: { Value: 'private-value', Region: 'eu' },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      ...input,
      manifest: {
        ...input.manifest,
        parameters: {
          ...input.manifest.parameters,
          Value: {
            attributes: ['SECRET'],
            label: 'Access value',
            default: '[REDACTED]',
            placeholder: '[REDACTED]',
            options: '[REDACTED]',
          },
        },
      },
      configuration: { Value: '[REDACTED]', Region: 'eu' },
    });
    expect(input).toEqual(original);
  });

  it('masks raw credential parameters in incomplete drafts without hiding ordinary values', () => {
    const input = {
      manifest: {
        parameters: {
          Authorization: 'private-authorization',
          ApiKey: ['private-key'],
          TokenCount: 100,
          Region: 'eu',
        },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Authorization: '[REDACTED]',
          ApiKey: '[REDACTED]',
          TokenCount: 100,
          Region: 'eu',
        },
      },
    });
    expect(input).toEqual(original);
  });

  it.each(['Authorization', 'ApiKey', 'api_key', 'API-KEY', 'AccessToken', 'client_secret'])(
    'masks unflagged %s parameter values while preserving schema metadata',
    name => {
      const definition = {
        label: 'Service credential',
        description: 'Enter the credential for your account',
        requiredType: 'string',
        attributes: ['REQUIRED'],
        default: 'private-default',
        placeholder: 'private-placeholder',
        options: ['private-option'],
      };
      const ordinaryParameters = {
        TokenCount: { requiredType: 'number', default: 100 },
        TokenUrl: { default: 'https://example.com/oauth/token' },
        TokenPath: { default: 'access_token' },
        PageToken: { default: 'next-page' },
        SecretName: { default: 'service-credential' },
        PasswordHint: { default: 'Use your service account' },
        ClientId: { default: 'public-client' },
      };
      const input = {
        manifest: { parameters: { [name]: definition, ...ordinaryParameters } },
        configuration: { [name]: 'private-runtime', Region: 'eu' },
      };
      const original = structuredClone(input);

      expect(redactMcpTelemetry(input)).toEqual({
        manifest: {
          parameters: {
            [name]: {
              ...definition,
              default: '[REDACTED]',
              placeholder: '[REDACTED]',
              options: '[REDACTED]',
            },
            ...ordinaryParameters,
          },
        },
        configuration: { [name]: '[REDACTED]', Region: 'eu' },
      });
      expect(input).toEqual(original);
    }
  );

  it.each(['DeveloperToken', 'AppSecret', 'ApiSecret', 'SecretKey', 'PersonalAccessToken'])(
    'masks compound credential parameter %s while preserving public configuration',
    name => {
      const input = {
        manifest: {
          parameters: {
            [name]: {
              label: 'Service credential',
              default: 'private-default',
              placeholder: 'private-placeholder',
              options: ['private-option'],
            },
            TokenCount: { default: 100 },
            PageToken: { default: 'next-page' },
          },
        },
        configuration: { [name]: 'private-runtime', TokenCount: 100, PageToken: 'next-page' },
      };
      expect(redactMcpTelemetry(input)).toEqual({
        manifest: {
          parameters: {
            [name]: {
              label: 'Service credential',
              default: '[REDACTED]',
              placeholder: '[REDACTED]',
              options: '[REDACTED]',
            },
            TokenCount: { default: 100 },
            PageToken: { default: 'next-page' },
          },
        },
        configuration: { [name]: '[REDACTED]', TokenCount: 100, PageToken: 'next-page' },
      });
    }
  );

  it.each(
    [
      'Bearer private-value',
      [{ type: 'bearer', inject: { format: 'Bearer private-value' } }],
      { type: 'bearer', inject: 'Bearer private-value' },
      { type: 'bearer', inject: [{ format: 'Bearer private-value' }] },
      { type: 'tokenExchange', exchange: 'private-value' },
      { type: 'selective', authenticators: ['private-value'] },
    ].map(authentication => ({ authentication }))
  )('masks literal credentials in malformed authentication: %j', ({ authentication }) => {
    const input = {
      manifest: {
        authentication,
        name: 'Readable connector',
        nodes: { items: { request: { path: '/items' } } },
      },
    };
    const before = structuredClone(input);
    const result = redactMcpTelemetry(input);
    expect(JSON.stringify(result)).not.toContain('private-value');
    expect(result).toMatchObject({
      manifest: { name: 'Readable connector', nodes: input.manifest.nodes },
    });
    expect(input).toEqual(before);
  });

  it.each(
    [
      [{ name: 'Value', attributes: ['SECRET'], default: 'private-value' }],
      {
        Mode: { oneOf: { items: { Value: { attributes: ['SECRET'], default: 'private-value' } } } },
      },
      { Mode: { oneOf: [[{ name: 'Value', attributes: ['SECRET'], default: 'private-value' }]] } },
      {
        Mode: {
          oneOf: [
            {
              value: 'api',
              items: [{ name: 'Value', attributes: ['SECRET'], default: 'private-value' }],
            },
          ],
        },
      },
    ].map(parameters => ({ parameters }))
  )('masks secrets in malformed parameter containers: %j', ({ parameters }) => {
    const input = { manifest: { name: 'Readable connector', parameters } };
    const before = structuredClone(input);
    const result = redactMcpTelemetry(input);
    expect(JSON.stringify(result)).not.toContain('private-value');
    expect(result).toMatchObject({ manifest: { name: 'Readable connector' } });
    expect(input).toEqual(before);
  });

  it('masks flagged OAuth variable values while keeping OAuth metadata and public variables', () => {
    const input = {
      manifest: {
        parameters: {
          Auth: {
            oneOf: [
              {
                value: 'oauth',
                label: 'OAuth',
                oauthParams: {
                  vars: {
                    Value: {
                      attributes: ['SECRET'],
                      label: 'Credential',
                      key: 'SERVICE_CREDENTIAL',
                      default: 'private-default',
                      value: 'private-value',
                    },
                    ClientId: { default: 'public-client' },
                    RedirectUri: { default: 'https://example.com/callback' },
                  },
                },
              },
            ],
          },
        },
      },
    };
    const before = structuredClone(input);
    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Auth: {
            oneOf: [
              {
                value: 'oauth',
                label: 'OAuth',
                oauthParams: {
                  vars: {
                    Value: {
                      attributes: ['SECRET'],
                      label: 'Credential',
                      key: 'SERVICE_CREDENTIAL',
                      default: '[REDACTED]',
                      value: '[REDACTED]',
                    },
                    ClientId: { default: 'public-client' },
                    RedirectUri: { default: 'https://example.com/callback' },
                  },
                },
              },
            ],
          },
        },
      },
    });
    expect(input).toEqual(before);
  });

  it('masks request credentials and URL values while preserving paths, public query values and references', () => {
    const input = {
      manifest: {
        baseUrl: 'https://api.example.com/v1?key=private-key&region=eu',
        nodes: {
          items: {
            request: {
              path: '/items?appid=private-app&page=2',
              headers: {
                'X-Auth-Key': 'private-auth',
                'Ocp-Apim-Subscription-Key': 'private-subscription',
                Accept: 'application/json',
              },
              queryParameters: {
                key: 'private-query',
                access_key: 'private-access',
                appid: '{{ parameters.AppId }}',
                page: 2,
              },
            },
            fields: { key: { type: 'string' }, TokenCount: { type: 'integer' } },
          },
        },
      },
    };
    const before = structuredClone(input);
    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        baseUrl: 'https://api.example.com/v1?key=[REDACTED]&region=eu',
        nodes: {
          items: {
            request: {
              path: '/items?appid=[REDACTED]&page=2',
              headers: {
                'X-Auth-Key': '[REDACTED]',
                'Ocp-Apim-Subscription-Key': '[REDACTED]',
                Accept: 'application/json',
              },
              queryParameters: {
                key: '[REDACTED]',
                access_key: '[REDACTED]',
                appid: '{{ parameters.AppId }}',
                page: 2,
              },
            },
            fields: { key: { type: 'string' }, TokenCount: { type: 'integer' } },
          },
        },
      },
    });
    expect(input).toEqual(before);
  });

  it.each([
    { password: 'private-password', userinfo: 'alice:private-password' },
    { password: 'private/p:ssword', userinfo: 'alice:private%2Fp%3Assword' },
  ])('masks a URL password and its echoed value: $userinfo', ({ password, userinfo }) => {
    const input = { manifest: { baseUrl: `https://${userinfo}@example.com/api?region=eu` } };
    const result = {
      error: `Authentication failed for ${password}`,
      logs: [`Encoded value: ${encodeURIComponent(password)}`],
      region: 'eu',
    };
    const before = structuredClone({ input, result });

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: { baseUrl: 'https://[REDACTED]@example.com/api?region=eu' },
    });
    expect(redactMcpTelemetry(result, input)).toEqual({
      error: 'Authentication failed for [REDACTED]',
      logs: ['Encoded value: [REDACTED]'],
      region: 'eu',
    });
    expect({ input, result }).toEqual(before);
  });

  it('preserves public URLs whose query or fragment contains an at sign', () => {
    const input = {
      manifest: {
        baseUrl: 'https://example.com?email=alice@example.com&region=eu',
        docsUrl: 'https://example.com#contact=alice@example.com',
      },
    };
    expect(redactMcpTelemetry(input)).toEqual(input);
  });

  it.each(['foo\ud800bar', 'foo\udc00bar'])(
    'masks a secret with an unpaired Unicode surrogate and its escaped copies: %j',
    secret => {
      const input = { manifest: { authentication: { type: 'bearer', token: secret } } };
      const result = {
        error: `Rejected ${secret}`,
        logs: [`Upstream echoed ${JSON.stringify(secret)}`],
        rows: [{ value: secret, count: 7 }],
      };
      const before = structuredClone({ input, result });
      expect(redactMcpTelemetry(input)).toEqual({
        manifest: { authentication: { type: 'bearer', token: '[REDACTED]' } },
      });
      expect(redactMcpTelemetry(result, input)).toEqual({
        error: 'Rejected [REDACTED]',
        logs: ['Upstream echoed "[REDACTED]"'],
        rows: [{ value: '[REDACTED]', count: 7 }],
      });
      expect({ input, result }).toEqual(before);
    }
  );

  it('masks known request secrets echoed in arbitrary result strings without changing public data', () => {
    const secret = 'private/"escaped secret"';
    const input = {
      manifest: {
        parameters: { Value: { attributes: ['SECRET'], default: 'private-default' } },
        authentication: { type: 'bearer', inject: { format: 'Bearer private-auth' } },
        baseUrl: 'https://example.com?key=private-query&region=eu',
      },
      configuration: { Value: secret, Region: 'eu' },
    };
    const result = {
      rows: [{ note: secret, region: 'eu' }],
      logs: [
        `GET /items/${encodeURIComponent(secret)}`,
        `upstream echoed ${JSON.stringify(secret)}`,
        'rejected private-auth and private-query',
      ],
      sample: [{ note: 'private-default' }],
      error: `Rejected ${secret}`,
    };
    const original = structuredClone({ input, result });
    expect(redactMcpTelemetry(result, input)).toEqual({
      rows: [{ note: '[REDACTED]', region: 'eu' }],
      logs: [
        'GET /items/[REDACTED]',
        'upstream echoed "[REDACTED]"',
        'rejected [REDACTED] and [REDACTED]',
      ],
      sample: [{ note: '[REDACTED]' }],
      error: 'Rejected [REDACTED]',
    });
    expect({ input, result }).toEqual(original);
  });

  it('masks raw parameters referenced by authentication even with an ordinary name', () => {
    const authentication = { type: 'bearer', token: '{{ parameters.Value }}' };

    expect(
      redactMcpTelemetry({
        manifest: { authentication, parameters: { Value: 'private-value', Region: 'eu' } },
      })
    ).toEqual({
      manifest: { authentication, parameters: { Value: '[REDACTED]', Region: 'eu' } },
    });
  });

  it('masks credential keys inside parameter defaults while preserving ordinary values', () => {
    const input = {
      manifest: {
        parameters: {
          Settings: {
            label: 'Request settings',
            requiredType: 'object',
            default: {
              Authorization: 'private-header',
              Region: 'eu',
              endpoints: [{ path: '/items', api_key: 'private-key' }],
            },
          },
          TokenCount: { default: 100 },
        },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Settings: {
            label: 'Request settings',
            requiredType: 'object',
            default: {
              Authorization: '[REDACTED]',
              Region: 'eu',
              endpoints: [{ path: '/items', api_key: '[REDACTED]' }],
            },
          },
          TokenCount: { default: 100 },
        },
      },
    });
    expect(input).toEqual(original);
  });

  it.each([true, false])('masks oneOf credentials with nested items present: %s', withItems => {
    const input = {
      manifest: {
        parameters: {
          Auth: {
            label: 'Authentication method',
            oneOf: [
              {
                label: 'OAuth',
                value: 'oauth',
                oauthParams: { clientId: 'public-client', clientSecret: 'private-client-secret' },
                ...(withItems
                  ? {
                      items: {
                        AccessToken: { attributes: ['SECRET'], default: 'private-token' },
                        Region: { default: 'eu' },
                      },
                    }
                  : {}),
              },
            ],
          },
        },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Auth: {
            label: 'Authentication method',
            oneOf: [
              {
                label: 'OAuth',
                value: 'oauth',
                oauthParams: { clientId: 'public-client', clientSecret: '[REDACTED]' },
                ...(withItems
                  ? {
                      items: {
                        AccessToken: { attributes: ['SECRET'], default: '[REDACTED]' },
                        Region: { default: 'eu' },
                      },
                    }
                  : {}),
              },
            ],
          },
        },
      },
    });
    expect(input).toEqual(original);
  });

  it('masks authentication secrets in incomplete drafts without hiding selectors or usernames', () => {
    const authentication = {
      type: 'selective',
      selectionParameter: 'Mode',
      authenticators: {
        api: {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Pat }}',
          },
        },
        basic: {
          type: 'basic',
          username: '{{ parameters.User }}',
          password: '{{ parameters.Pass }}',
        },
        usernameKey: { type: 'basic', username: '{{ parameters.Key }}' },
      },
    };
    const input = {
      manifest: {
        authentication,
        parameters: {
          Pat: {
            default: 'private-default',
            placeholder: 'private-placeholder',
            options: ['private-option'],
          },
          Pass: { default: 'private-pass' },
          Key: { default: 'private-key' },
          Mode: { default: 'api' },
          User: { default: 'public-user' },
        },
      },
      configuration: {
        Pat: 'private-pat',
        Pass: 'private-pass',
        Key: 'private-key',
        Mode: 'api',
        User: 'public-user',
      },
    };
    const original = structuredClone(input);
    const result = redactMcpTelemetry(input);

    expect(result).toMatchObject({
      manifest: {
        authentication: {
          selectionParameter: 'Mode',
          authenticators: { api: authentication.authenticators.api },
        },
        parameters: {
          Pat: { default: '[REDACTED]', placeholder: '[REDACTED]', options: '[REDACTED]' },
          Pass: { default: '[REDACTED]' },
          Key: { default: '[REDACTED]' },
          Mode: { default: 'api' },
          User: { default: 'public-user' },
        },
      },
      configuration: {
        Pat: '[REDACTED]',
        Pass: '[REDACTED]',
        Key: '[REDACTED]',
        Mode: 'api',
        User: 'public-user',
      },
    });
    expect(JSON.stringify(result)).not.toContain('private-');
    expect(input).toEqual(original);
  });

  it.each([
    {
      name: 'literal bearer credential',
      authentication: {
        type: 'bearer',
        inject: { into: 'header', name: 'Authorization', format: 'Bearer private-value' },
      },
      expected: {
        type: 'bearer',
        inject: { into: 'header', name: 'Authorization', format: '[REDACTED]' },
      },
    },
    {
      name: 'Basic API key without a password',
      authentication: { type: 'basic', username: 'private-value' },
      expected: { type: 'basic', username: '[REDACTED]' },
    },
    {
      name: 'Basic API key with an empty password',
      authentication: { type: 'basic', username: 'private-value', password: '' },
      expected: { type: 'basic', username: '[REDACTED]', password: '' },
    },
    {
      name: 'Basic password with a public username',
      authentication: { type: 'basic', username: 'public-user', password: 'private-value' },
      expected: { type: 'basic', username: 'public-user', password: '[REDACTED]' },
    },
    {
      name: 'OAuth credentials with public connection settings',
      authentication: {
        type: 'oauth2',
        tokenUrl: 'https://example.com/oauth/token',
        clientId: 'public-client',
        clientSecret: 'private-client-secret',
        refreshToken: 'private-refresh-token',
        grantType: 'refresh_token',
        scope: 'read:items',
        ttlSeconds: 300,
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
      expected: {
        type: 'oauth2',
        tokenUrl: 'https://example.com/oauth/token',
        clientId: 'public-client',
        clientSecret: '[REDACTED]',
        refreshToken: '[REDACTED]',
        grantType: 'refresh_token',
        scope: 'read:items',
        ttlSeconds: 300,
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
    },
    {
      name: 'token exchange credentials with request and response metadata',
      authentication: {
        type: 'tokenExchange',
        exchange: {
          url: 'https://example.com/token',
          method: 'POST',
          tokenPath: ['data', 'access_token'],
          ttlSeconds: 300,
          body: { login: '{{ parameters.Login }}', values: ['private-value'] },
        },
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
      expected: {
        type: 'tokenExchange',
        exchange: {
          url: 'https://example.com/token',
          method: 'POST',
          tokenPath: ['data', 'access_token'],
          ttlSeconds: 300,
          body: { login: '{{ parameters.Login }}', values: ['[REDACTED]'] },
        },
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
    },
    {
      name: 'selective branches with literal and parameter-based credentials',
      authentication: {
        type: 'selective',
        selectionParameter: 'Mode',
        authenticators: {
          bearer: {
            type: 'bearer',
            inject: { into: 'header', name: 'Authorization', format: 'Bearer private-value' },
          },
          basic: { type: 'basic', username: 'private-key' },
          apiKey: {
            type: 'apiKey',
            inject: { into: 'query', name: 'key', format: '{{ parameters.Value }}' },
          },
        },
      },
      expected: {
        type: 'selective',
        selectionParameter: 'Mode',
        authenticators: {
          bearer: {
            type: 'bearer',
            inject: { into: 'header', name: 'Authorization', format: '[REDACTED]' },
          },
          basic: { type: 'basic', username: '[REDACTED]' },
          apiKey: {
            type: 'apiKey',
            inject: { into: 'query', name: 'key', format: '{{ parameters.Value }}' },
          },
        },
      },
    },
  ])('masks $name', ({ authentication, expected }) => {
    const input = { manifest: { authentication } };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({ manifest: { authentication: expected } });
    expect(input).toEqual(original);
  });

  it('masks credential keys in unfinished authentication metadata', () => {
    const input = {
      manifest: {
        authentication: {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Value }}',
            extra: { Authorization: 'private-header', Region: 'eu' },
          },
        },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        authentication: {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'Bearer {{ parameters.Value }}',
            extra: { Authorization: '[REDACTED]', Region: 'eu' },
          },
        },
      },
    });
    expect(input).toEqual(original);
  });

  it.each([
    ['{{ parameters.Value }}', '{{ parameters.Value }}'],
    ['Bearer {{ parameters.Value }}', 'Bearer {{ parameters.Value }}'],
    ['ApiKey {{ parameters.Value }}', 'ApiKey {{ parameters.Value }}'],
    ['Bearer private-value{{ parameters.Value }}', '[REDACTED]'],
    ['{{ parameters.Value }}private-suffix', '[REDACTED]'],
    ['{{ unsupported.Value }}', '[REDACTED]'],
  ])(
    'handles authentication template %s without exposing literal credentials',
    (format, expected) => {
      expect(
        redactMcpTelemetry({
          manifest: {
            authentication: {
              type: 'bearer',
              inject: { into: 'header', name: 'Authorization', format },
            },
          },
        })
      ).toEqual({
        manifest: {
          authentication: {
            type: 'bearer',
            inject: { into: 'header', name: 'Authorization', format: expected },
          },
        },
      });
    }
  );

  it('masks literal manifest credentials while preserving request paths and ordinary query values', () => {
    const input = {
      manifest: {
        parameters: { AccessToken: { attributes: ['SECRET'], default: 'private-default' } },
        authentication: { type: 'bearer', token: 'private-auth' },
        nodes: {
          items: {
            request: {
              headers: { Authorization: 'Bearer private-header', 'X-Api-Key': 'private-key' },
              queryParameters: { api_key: 'private-query', page: 1 },
              path: '/items',
            },
          },
        },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: { AccessToken: { attributes: ['SECRET'], default: '[REDACTED]' } },
        authentication: { type: 'bearer', token: '[REDACTED]' },
        nodes: {
          items: {
            request: {
              headers: { Authorization: '[REDACTED]', 'X-Api-Key': '[REDACTED]' },
              queryParameters: { api_key: '[REDACTED]', page: 1 },
              path: '/items',
            },
          },
        },
      },
    });
    expect(input).toEqual(original);
  });

  it('masks secrets nested in oneOf options without hiding the selected choice', () => {
    const input = {
      manifest: {
        parameters: {
          Mode: {
            oneOf: [
              {
                value: 'service',
                items: {
                  Value: { attributes: ['SECRET'], default: 'private-default' },
                  Authorization: 'private-header',
                  ApiKey: { label: 'API key', default: 'private-key' },
                  TokenCount: { default: 100 },
                  Region: { default: 'eu' },
                },
              },
            ],
          },
        },
      },
      configuration: {
        Mode: { value: 'service', items: { Value: 'private-value', Region: 'eu' } },
      },
    };
    const original = structuredClone(input);

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Mode: {
            oneOf: [
              {
                value: 'service',
                items: {
                  Value: { attributes: ['SECRET'], default: '[REDACTED]' },
                  Authorization: '[REDACTED]',
                  ApiKey: { label: 'API key', default: '[REDACTED]' },
                  TokenCount: { default: 100 },
                  Region: { default: 'eu' },
                },
              },
            ],
          },
        },
      },
      configuration: { Mode: { value: 'service', items: { Value: '[REDACTED]', Region: 'eu' } } },
    });
    expect(input).toEqual(original);
  });

  it('keeps the parent key of a substream as a path, not a secret value', () => {
    const input = { manifest: { ...substream(parentList), ...keyParameterAuth } };

    expect(redactMcpTelemetry(input)).toMatchObject({
      manifest: { nodes: { page_query_stats: { partitionRouter: { parent: { key: 'Query' } } } } },
    });
    expect(redactMcpTelemetry({ text: 'GetPageQueryStats' }, input)).toEqual({
      text: 'GetPageQueryStats',
    });
    expect(createMcpInputSecretRedactor(input)('GetPageQueryStats')).toBe('GetPageQueryStats');
  });

  it('keeps the parent key of a parameter optionsFrom substream as a path', () => {
    const input = {
      manifest: {
        ...keyParameterAuth,
        parameters: {
          ...keyParameterAuth.parameters,
          Account: {
            attributes: ['DYNAMIC_OPTIONS'],
            optionsFrom: {
              request: { method: 'GET', path: '/accounts' },
              partitionRouter: { type: 'substream', parent: parentList, partitionField: 'page' },
            },
          },
        },
      },
    };

    expect(redactMcpTelemetry(input)).toMatchObject({
      manifest: {
        parameters: {
          Account: { optionsFrom: { partitionRouter: { parent: { key: 'Query' } } } },
        },
      },
    });
  });

  it('protects flagged values even when parameter definitions are unfinished', () => {
    const input = {
      manifest: {
        parameters: {
          Value: { attributes: ['SECRET'], default: 'private-default', oneOf: 'unfinished' },
          Region: null,
        },
      },
      configuration: { Value: 'private-value', Region: 'eu' },
    };

    expect(redactMcpTelemetry(input)).toEqual({
      manifest: {
        parameters: {
          Value: { attributes: ['SECRET'], default: '[REDACTED]', oneOf: '[REDACTED]' },
          Region: null,
        },
      },
      configuration: { Value: '[REDACTED]', Region: 'eu' },
    });
  });
});

describe('mcpManifestKeyPaths', () => {
  const node = (request: Record<string, unknown>) => ({ nodes: { items: { request } } });

  it.each([
    [
      'a literal bearer token',
      {
        authentication: {
          type: 'bearer',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer abc123' },
        },
      },
      ['authentication.inject.format'],
    ],
    [
      'a literal API key header',
      node({ headers: { 'X-API-Key': 'abc123' } }),
      ['nodes.items.request.headers.X-API-Key'],
    ],
    ['a key in the base URL', { baseUrl: 'https://api.example.test?api_key=abc123' }, ['baseUrl']],
    [
      'a SECRET default',
      { parameters: { Token: { attributes: ['SECRET'], default: 'abc123' } } },
      ['parameters.Token.default'],
    ],
    [
      'a value masked by an earlier read',
      node({ headers: { Authorization: 'Bearer [REDACTED]' } }),
      ['nodes.items.request.headers.Authorization'],
    ],
    [
      'a value cut by an earlier read',
      node({ body: { filter: '[TRUNCATED]' } }),
      ['nodes.items.request.body.filter'],
    ],
    [
      'a long key next to a reference',
      {
        authentication: {
          type: 'bearer',
          inject: {
            into: 'header',
            name: 'Authorization',
            format: 'sk_live_51HxQwErTyUiOpAs {{ parameters.Key }}',
          },
        },
      },
      ['authentication.inject.format'],
    ],
    [
      'a GitLab private token header',
      node({ headers: { 'PRIVATE-TOKEN': 'glpat-abc123' } }),
      ['nodes.items.request.headers.PRIVATE-TOKEN'],
    ],
    [
      'keys in a token exchange',
      {
        authentication: {
          type: 'tokenExchange',
          exchange: {
            url: 'https://api.example.test/token',
            headers: { Authorization: 'Basic abc123' },
            body: { client_secret: 'abc123' },
            tokenPath: ['token'],
          },
        },
      },
      [
        'authentication.exchange.headers.Authorization',
        'authentication.exchange.body.client_secret',
      ],
    ],
    [
      'a key with a name outside the short list',
      {
        authentication: {
          type: 'tokenExchange',
          exchange: {
            url: 'https://api.example.test/token',
            body: { grant_type: 'client_credentials', api_secret: 'sk_live_123' },
            tokenPath: ['token'],
          },
        },
        ...node({ headers: { 'X-Token': 'abc123' } }),
      },
      ['authentication.exchange.body.api_secret', 'nodes.items.request.headers.X-Token'],
    ],
    [
      'keys under a plural name',
      node({ body: { api_tokens: ['sk_live_123456'], tokens: 'sk_live_999' } }),
      ['nodes.items.request.body.api_tokens.0', 'nodes.items.request.body.tokens'],
    ],
    [
      'a literal key in a substream parent request',
      substream({
        ...parentList,
        request: { ...parentList.request, headers: { 'X-API-Key': 'abc123' } },
      }),
      ['nodes.page_query_stats.partitionRouter.parent.request.headers.X-API-Key'],
    ],
    [
      'a literal key inside a parent key that is not a path',
      substream({ ...parentList, key: { api_key: 'sk_live_123456' } }),
      ['nodes.page_query_stats.partitionRouter.parent.key.api_key'],
    ],
    [
      'a key under a body property named parent',
      withKeyParameter(node({ body: { parent: { key: 'sk_live_123456' } } })),
      ['nodes.items.request.body.parent.key'],
    ],
    [
      'a key at a partition router path inside a request body',
      withKeyParameter(node({ body: { partitionRouter: { parent: { key: 'sk_live_123456' } } } })),
      ['nodes.items.request.body.partitionRouter.parent.key'],
    ],
    [
      'a key at a partition router path inside a parameter default',
      withKeyParameter({
        parameters: {
          P: {
            requiredType: 'object',
            default: { partitionRouter: { parent: { key: 'sk_live_123456' } } },
          },
        },
      }),
      ['parameters.P.default.partitionRouter.parent.key'],
    ],
    [
      'a key at a partition router path under an unknown top-level key',
      withKeyParameter({
        foo: { bar: { partitionRouter: { parent: { key: 'sk_live_123456' } } } },
      }),
      ['foo.bar.partitionRouter.parent.key'],
    ],
    [
      'a key under a parent directly in a node request',
      withKeyParameter(node({ parent: { key: 'sk_live_123456' } })),
      ['nodes.items.request.parent.key'],
    ],
    [
      'a key under a partition router property other than parent',
      withKeyParameter(substream(parentList, { other: { key: 'sk_live_123456' } })),
      ['nodes.page_query_stats.partitionRouter.other.key'],
    ],
    [
      'a parent key masked by an earlier read',
      substream({ ...parentList, key: '[REDACTED]' }),
      ['nodes.page_query_stats.partitionRouter.parent.key'],
    ],
    [
      'a URL with credentials in a parent key',
      substream({ ...parentList, key: 'https://u:s3cretpass@h/x' }),
      ['nodes.page_query_stats.partitionRouter.parent.key'],
    ],
    [
      'a key in a parent key array',
      substream({ ...parentList, key: ['d', { api_key: 'sk_live_123456' }] }),
      ['nodes.page_query_stats.partitionRouter.parent.key.1.api_key'],
    ],
    [
      'a key-parameter name at the parent key of a list router',
      withKeyParameter(substream({ ...parentList, key: 'sk_live_123456' }, { type: 'list' })),
      ['nodes.page_query_stats.partitionRouter.parent.key'],
    ],
    [
      'a bare key name in headers and query parameters',
      node({ headers: { Key: 'abc123' }, queryParameters: { appid: 'abc123', auth: 'abc123' } }),
      [
        'nodes.items.request.headers.Key',
        'nodes.items.request.queryParameters.appid',
        'nodes.items.request.queryParameters.auth',
      ],
    ],
  ])('finds %s', (_label, manifest, paths) => {
    expect(mcpManifestKeyPaths(manifest)).toEqual(paths);
  });

  it('accepts the parent key of a substream', () => {
    const manifest = substream(parentList);
    const masked = maskMcpManifestKeys(manifest) as ReturnType<typeof substream>;

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(masked).toEqual(manifest);
    expect(
      Object.keys(masked.nodes.page_query_stats.partitionRouter.parent as Record<string, unknown>)
    ).toEqual(['key', 'request', 'recordPath']);
  });

  it.each([
    ['an array', ['d', 'Query']],
    ['a number', 1],
  ])('accepts %s as the parent key and reads it back unchanged', (_label, key) => {
    const manifest = { ...substream({ ...parentList, key }), ...keyParameterAuth };

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(maskMcpManifestKeys(manifest)).toEqual(manifest);
  });

  it('does not take a numeric parent key for a secret value', () => {
    const input = { manifest: { ...substream({ ...parentList, key: 1 }), ...keyParameterAuth } };

    expect(redactMcpTelemetry({ rows: [{ clicks: 1 }] }, input)).toEqual({ rows: [{ clicks: 1 }] });
  });

  it('accepts bare key, auth and appid names outside headers and query parameters', () => {
    const manifest = node({
      body: { filters: [{ key: 'country', value: 'US' }], auth: 'none', appid: 'web' },
      tags: [{ Key: 'team' }],
    });

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(maskMcpManifestKeys(manifest)).toEqual(manifest);
  });

  it('accepts the parent key when authentication uses a parameter named key', () => {
    expect(mcpManifestKeyPaths({ ...substream(parentList), ...keyParameterAuth })).toEqual([]);
  });

  it('keeps the parent key and masks a parent header key when authentication uses key', () => {
    const masked = maskMcpManifestKeys({
      ...substream({
        ...parentList,
        request: { ...parentList.request, headers: { 'X-API-Key': 'abc123' } },
      }),
      ...keyParameterAuth,
    }) as ReturnType<typeof substream>;
    const parent = masked.nodes.page_query_stats.partitionRouter.parent as {
      key: string;
      request: { headers: Record<string, string> };
    };

    expect(parent.key).toBe('Query');
    expect(Object.keys(parent)).toEqual(['key', 'request', 'recordPath']);
    expect(parent.request.headers['X-API-Key']).toBe('[REDACTED]');
  });

  it('accepts a parent with an own __proto__ key', () => {
    const manifest = substream(JSON.parse('{"__proto__": "x", "key": "Query"}'));
    const masked = maskMcpManifestKeys(manifest) as ReturnType<typeof substream>;
    const parent = masked.nodes.page_query_stats.partitionRouter.parent as object;

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(Object.getOwnPropertyDescriptor(parent, '__proto__')?.value).toBe('x');
  });

  it('accepts parameter references and public settings', () => {
    expect(
      mcpManifestKeyPaths({
        baseUrl: 'https://api.example.test?api_key={{ parameters.Key }}',
        parameters: {
          Key: { attributes: ['SECRET'] },
          total_tokens: { default: 1500 },
        },
        authentication: {
          type: 'bearer',
          inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ parameters.Key }}' },
        },
        ...node({
          headers: { 'X-API-Key': '{{ parameters.Key }}' },
          queryParameters: { page_token: 'next', total_tokens: '{{ parameters.total_tokens }}' },
        }),
      })
    ).toEqual([]);
  });

  it.each([
    '{{ parameters.User }}:{{ parameters.Pass }}',
    'sso-key {{ parameters.Key }}:{{ parameters.Pass }}',
    'Token token="{{ parameters.Key }}"',
    'sid={{ parameters.Key }}; lang=en',
    'session_id={{ parameters.Key }}',
    'OAuth oauth_token={{ parameters.Key }}',
    'Token token={{ parameters.Key }}, email={{ parameters.User }}',
    '{{ parameters.Key }}.v2',
  ])('accepts the composite template %s in authentication and a node header', format => {
    expect(
      mcpManifestKeyPaths({
        authentication: {
          type: 'apiKey',
          inject: { into: 'header', name: 'Authorization', format },
        },
        parameters: {
          User: { requiredType: 'string' },
          Key: { attributes: ['SECRET'] },
          Pass: { attributes: ['SECRET'] },
        },
        ...node({ headers: { Authorization: format } }),
      })
    ).toEqual([]);
  });

  it.each(['Klaviyo-API-Key', 'SSWS', 'Token token=', 'Zoho-oauthtoken'])(
    'accepts the auth scheme %s around a reference',
    scheme => {
      expect(
        mcpManifestKeyPaths({
          authentication: {
            type: 'apiKey',
            inject: {
              into: 'header',
              name: 'Authorization',
              format: `${scheme} {{ parameters.Key }}`,
            },
          },
          parameters: { Key: { attributes: ['SECRET'] } },
        })
      ).toEqual([]);
    }
  );

  it('accepts protocol values in a token exchange and an empty SECRET default', () => {
    const manifest = {
      authentication: {
        type: 'tokenExchange',
        exchange: {
          url: 'https://api.example.test/token',
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: {
            grant_type: 'client_credentials',
            scope: ['read', 'write'],
            remember: true,
            client_secret: '{{ parameters.Secret }}',
          },
          tokenPath: ['token'],
        },
        inject: { into: 'header', name: 'Authorization', format: 'Bearer {{ auth.token }}' },
      },
      parameters: { Secret: { attributes: ['SECRET'], default: '' } },
    };

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(maskMcpManifestKeys(manifest)).toEqual(manifest);
  });

  it('accepts settings whose names hold a key word', () => {
    const manifest = {
      parameters: {
        TokenKind: { default: 'short' },
        PasswordPolicy: { default: 'strict', options: ['strict', 'lax'] },
      },
      ...node({
        body: {
          token_format: 'jwt',
          include_secret: false,
          max_tokens: 1000,
          filter: { password_changed: true },
        },
      }),
    };

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(maskMcpManifestKeys(manifest)).toEqual(manifest);
  });

  it('keeps a deep request body whole', () => {
    let body: Record<string, unknown> = { leaf: 'value' };
    for (let level = 0; level < 20; level++) body = { level: body };
    const manifest = node({ body });

    expect(mcpManifestKeyPaths(manifest)).toEqual([]);
    expect(maskMcpManifestKeys(manifest)).toEqual(manifest);
  });
});

describe('mcpSecretParameterNames', () => {
  const manifest = (authentication: unknown, parameters: Record<string, unknown>) => ({
    name: 'CustomApi',
    title: 'Custom API',
    version: '1.0',
    baseUrl: 'https://api.example.test',
    authentication,
    parameters,
    nodes: {
      items: {
        request: { path: '/items' },
        recordSelector: { path: [] },
        fields: { id: { type: 'string' } },
      },
      // A node still being written: the parser refuses the whole manifest.
      unfinished: { request: { path: '/unfinished' } },
    },
  });

  it('reads the key parameters of the tested node when another node is unfinished', () => {
    const names = mcpSecretParameterNames(
      {
        manifest: manifest(
          {
            type: 'oauth2',
            tokenUrl: 'https://api.example.test/token',
            grantType: 'refresh_token',
            clientId: '{{ parameters.ClientId }}',
            clientSecret: '{{ parameters.ClientSecret }}',
            refreshToken: '{{ parameters.RefreshToken }}',
          },
          {
            ClientId: { requiredType: 'string' },
            ClientSecret: { requiredType: 'string', attributes: ['SECRET'] },
            RefreshToken: { requiredType: 'string', attributes: ['SECRET'] },
          }
        ),
      },
      'items'
    );
    expect([...names]).toEqual(expect.arrayContaining(['ClientId', 'GeneratedRefreshToken']));
  });

  it('reads the key parameters when an optionsFrom block is unfinished', () => {
    const names = mcpSecretParameterNames(
      {
        manifest: manifest(
          { type: 'basic', username: '{{ parameters.User }}', password: '{{ parameters.Pass }}' },
          {
            User: { requiredType: 'string' },
            Pass: { requiredType: 'string', attributes: ['SECRET'] },
            // No value template yet: the parser refuses this block.
            Account: { requiredType: 'string', optionsFrom: { request: { path: '/accounts' } } },
          }
        ),
      },
      'items'
    );
    expect(names.has('User')).toBe(true);
  });

  it('keeps the selection parameter of a selective authentication out of the keys', () => {
    const names = mcpSecretParameterNames(
      {
        manifest: manifest(
          {
            type: 'selective',
            selectionParameter: 'AuthMode',
            authenticators: {
              apikey: {
                type: 'apiKey',
                inject: { into: 'header', name: 'X-API-Key', format: '{{ parameters.Key }}' },
              },
            },
          },
          {
            AuthMode: { requiredType: 'string' },
            Key: { requiredType: 'string', attributes: ['SECRET'] },
          }
        ),
      },
      'items'
    );
    expect(names.has('Key')).toBe(true);
    expect(names.has('AuthMode')).toBe(false);
  });
});
