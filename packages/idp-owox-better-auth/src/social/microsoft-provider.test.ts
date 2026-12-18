import { afterEach, describe, expect, it, jest } from '@jest/globals';
import {
  createMicrosoftTenantResolver,
  MicrosoftProvider,
  resolveMicrosoftTenant,
} from './microsoft-provider.js';

const tenantId = '22222222-2222-4222-8222-222222222222';
const options = {
  clientId: 'microsoft-client',
  clientSecret: 'microsoft-secret',
  tenantId: 'contoso.onmicrosoft.com',
  authority: 'https://login.microsoftonline.com',
};

describe('Microsoft tenant resolution', () => {
  afterEach(() => jest.restoreAllMocks());

  it('does not request domain discovery until Microsoft needs it and shares concurrent requests', async () => {
    let finishDiscovery: ((response: Response) => void) | undefined;
    const discovery = jest.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise<Response>(resolve => {
          finishDiscovery = resolve;
        })
    );
    const config = createMicrosoftTenantResolver(options);

    expect(discovery).not.toHaveBeenCalled();
    const first = config.resolveTenantId?.();
    const second = config.resolveTenantId?.();

    expect(discovery).toHaveBeenCalledTimes(1);
    finishDiscovery?.(
      Response.json({ issuer: `https://login.microsoftonline.com/${tenantId}/v2.0` })
    );
    await expect(first).resolves.toBe(tenantId);
    await expect(second).resolves.toBe(tenantId);
  });

  it('retries a failed domain discovery on a later Microsoft attempt', async () => {
    const discovery = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({ issuer: `https://login.microsoftonline.com/${tenantId}/v2.0` })
      );
    const config = createMicrosoftTenantResolver(options);

    await expect(config.resolveTenantId?.()).rejects.toThrow('Tenant discovery failed');
    await expect(config.resolveTenantId?.()).resolves.toBe(tenantId);
    expect(discovery).toHaveBeenCalledTimes(2);
  });

  it('normalizes a blank authority to the default for discovery and provider configuration', async () => {
    const discovery = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(
        Response.json({ issuer: `https://login.microsoftonline.com/${tenantId}/v2.0` })
      );

    await expect(resolveMicrosoftTenant({ ...options, authority: '   ' })).resolves.toMatchObject({
      tenantId,
      authority: 'https://login.microsoftonline.com',
    });
    expect(discovery).toHaveBeenCalledWith(
      'https://login.microsoftonline.com/contoso.onmicrosoft.com/v2.0/.well-known/openid-configuration',
      expect.any(Object)
    );

    const provider = new MicrosoftProvider({ ...options, authority: '   ' }).buildConfig();
    expect(provider.authority).toBe('https://login.microsoftonline.com');
  });
});
