import { describe, expect, it, vi } from 'vitest';
import { LinkedInPagesSource } from '../../../src/Sources/LinkedInPages/Source.js';

class ConnectorConfigurationException extends Error {}
Object.assign(globalThis, {
  ConnectorConfigurationException,
  CONFIG_ATTRIBUTES: {
    ADVANCED: 'ADVANCED',
    HIDE_IN_CONFIG_FORM: 'HIDE_IN_CONFIG_FORM',
    OAUTH_FLOW: 'OAUTH_FLOW',
    MANUAL_BACKFILL: 'MANUAL_BACKFILL',
    SECRET: 'SECRET',
    DYNAMIC_OPTIONS: 'DYNAMIC_OPTIONS',
    MULTIPLE: 'MULTIPLE',
  },
  OAUTH_CONSTANTS: { UI: 'UI', SECRET: 'SECRET', REQUIRED: 'REQUIRED' },
  PARAMETER_OWNER: { SOURCE: 'source', STORAGE: 'storage' },
  LinkedInPagesFieldsSchema: {},
});

const proto = LinkedInPagesSource.prototype;
const BASE = 'https://api.linkedin.com/rest/';
const build = makeRequest => Object.assign(Object.create(proto), { BASE_URL: BASE, makeRequest });
const acls = (from, count, key = 'organization') =>
  Array.from({ length: count }, (_, i) => ({ [key]: `urn:li:organization:${from + i}` }));

describe('LinkedIn Pages OrganizationURNs options', () => {
  it('declares a dynamic multiple field with the organization prefix', () => {
    const source = new LinkedInPagesSource({
      getParameter: () => null,
      registerParameters() {},
      log() {},
    });
    expect(source.parameters.OrganizationURNs.attributes).toEqual(['DYNAMIC_OPTIONS', 'MULTIPLE']);
    expect(source.parameters.OrganizationURNs.parse).toEqual({ prefix: 'urn:li:organization:' });
  });

  it('pages organizationAcls by start, reads both URN keys and names the pages', async () => {
    const urls = [];
    const self = build(async url => {
      urls.push(url);
      if (url.includes('organizationsLookup')) {
        return { results: { 1: { localizedName: 'One' }, 2: { localizedName: 'Two' } } };
      }
      return url.includes('start=100')
        ? { elements: [{ organizationTarget: 'urn:li:organization:2' }] }
        : { elements: [...acls(1, 1), ...acls(900, 99)] };
    });

    const result = await proto.fetchFieldOptions.call(self, 'OrganizationURNs');

    expect(result.truncated).toBe(false);
    expect(result.options.slice(0, 2)).toEqual([
      { value: '1', label: 'One' },
      { value: '900', label: '900' },
    ]);
    expect(result.options.at(-1)).toEqual({ value: '2', label: 'Two' });
    expect(urls[0]).toBe(
      `${BASE}organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED&start=0&count=100`
    );
    expect(urls[1]).toContain('&start=100&count=100');
    expect(urls[2]).toContain('organizationsLookup?ids=List(1,900,');
  });

  it('labels with the id when the lookup is refused, and asks once', async () => {
    const makeRequest = vi.fn(async url => {
      if (url.includes('organizationsLookup')) throw new Error('403');
      return { elements: acls(1, 3) };
    });

    const result = await proto.fetchFieldOptions.call(build(makeRequest), 'OrganizationURNs');

    expect(result.options.map(o => o.label)).toEqual(['1', '2', '3']);
    expect(makeRequest).toHaveBeenCalledTimes(2);
  });

  it('stops requesting pages past 2000 and cuts to 2000', async () => {
    let page = 0;
    const makeRequest = vi.fn(async url => {
      if (url.includes('organizationsLookup')) return { results: {} };
      return { elements: acls(1 + 100 * page++, 100) };
    });

    const result = await proto.fetchFieldOptions.call(build(makeRequest), 'OrganizationURNs');

    const aclCalls = makeRequest.mock.calls.filter(([u]) => u.includes('organizationAcls'));
    expect(aclCalls).toHaveLength(21);
    expect(result.options).toHaveLength(2000);
    expect(result.truncated).toBe(true);
  });

  it('does not request the next page after the signal aborts', async () => {
    const controller = new AbortController();
    const makeRequest = vi.fn(async () => {
      controller.abort();
      return { elements: acls(1, 100) };
    });

    await expect(
      proto.fetchFieldOptions.call(build(makeRequest), 'OrganizationURNs', controller.signal)
    ).rejects.toThrow();
    expect(makeRequest).toHaveBeenCalledTimes(1);
  });

  it('passes an API error on', async () => {
    const self = build(async () => {
      throw new Error('401');
    });
    await expect(proto.fetchFieldOptions.call(self, 'OrganizationURNs')).rejects.toThrow('401');
  });
});
