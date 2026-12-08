import { describe, expect, it } from 'vitest';
import {
  isCredentialEligible,
  normalizePluginCredentialRequirement,
  type Credential,
} from './types';

const credential = (overrides: Partial<Credential> = {}): Credential => ({
  id: 'credential-1',
  projectId: 'project-1',
  title: 'GitHub',
  definition: {
    id: 'github',
    source: 'builtin',
    displayName: 'GitHub',
    description: '',
    documentationUrl: null,
    secretLabel: 'Personal access token',
    origins: ['https://api.github.com'],
    supportsAi: false,
    ai: null,
    compatibilityLine: null,
    connectors: [],
  },
  secretConfigured: true,
  definitionConsentRequired: false,
  enabled: true,
  availableForUse: true,
  availableForMaintenance: false,
  validationState: 'unknown',
  validationMessage: null,
  validatedAt: null,
  lastUsedAt: null,
  aiModelMappings: null,
  aiModelMappingModes: null,
  ownerUsers: [],
  contexts: [],
  usedBy: [],
  createdAt: '2026-08-27T00:00:00.000Z',
  modifiedAt: '2026-08-27T00:00:00.000Z',
  ...overrides,
});

describe('Credential installation eligibility', () => {
  it('matches exact requirements only by definition identity', () => {
    expect(isCredentialEligible(credential(), normalizePluginCredentialRequirement('github'))).toBe(
      true
    );
    expect(isCredentialEligible(credential(), normalizePluginCredentialRequirement('openai'))).toBe(
      false
    );
  });

  it('requires every declared logical AI mapping', () => {
    const aiCredential = credential({
      definition: {
        ...credential().definition,
        id: 'openai',
        supportsAi: true,
        ai: {
          adapter: 'openai',
          baseUrl: 'https://api.openai.com/v1',
        },
      },
      aiModelMappings: { fast: 'gpt-fast' },
    });
    const requirement = normalizePluginCredentialRequirement({
      id: 'ai',
      optional: false,
      models: ['fast', 'reasoning'],
    });

    expect(isCredentialEligible(aiCredential, requirement)).toBe(false);
    expect(
      isCredentialEligible(
        { ...aiCredential, aiModelMappings: { fast: 'gpt-fast', reasoning: 'gpt-reasoning' } },
        requirement
      )
    ).toBe(true);
  });

  it('rejects disabled Credentials and pending external-definition consent', () => {
    const requirement = normalizePluginCredentialRequirement('github');
    expect(isCredentialEligible(credential({ enabled: false }), requirement)).toBe(false);
    expect(isCredentialEligible(credential({ definitionConsentRequired: true }), requirement)).toBe(
      false
    );
  });

  // Listed to the member for something other than use: saving or running it is refused.
  it('rejects a Credential the member may see but not use', () => {
    const requirement = normalizePluginCredentialRequirement('github');
    expect(isCredentialEligible(credential({ canUse: false }), requirement)).toBe(false);
    expect(isCredentialEligible(credential({ canUse: true }), requirement)).toBe(true);
  });
});

describe('normalizePluginCredentialRequirement scopes', () => {
  it('sorts and de-duplicates declared scopes and leaves them empty otherwise', () => {
    expect(
      normalizePluginCredentialRequirement({
        id: 'google-service-account',
        optional: false,
        scopes: ['https://b', 'https://a', 'https://b'],
      }).scopes
    ).toEqual(['https://a', 'https://b']);
    expect(normalizePluginCredentialRequirement('github').scopes).toEqual([]);
  });
});

describe('normalizePluginCredentialRequirement permissions', () => {
  it('keeps both declared lists in order and gives empty lists otherwise', () => {
    const required = [{ name: 'Contents: Read and write', reason: 'Commits the export' }];
    const recommended = [{ name: 'Pull requests: Read and write' }];
    expect(
      normalizePluginCredentialRequirement({
        id: 'github',
        optional: false,
        permissions: { required, recommended },
      }).permissions
    ).toEqual({ required, recommended });
    expect(normalizePluginCredentialRequirement('github').permissions).toEqual({
      required: [],
      recommended: [],
    });
    expect(
      normalizePluginCredentialRequirement({ id: 'github', optional: false, permissions: {} })
        .permissions
    ).toEqual({ required: [], recommended: [] });
  });
});
