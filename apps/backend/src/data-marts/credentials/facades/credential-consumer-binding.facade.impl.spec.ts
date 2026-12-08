jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
}));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { CredentialConsumerBindingFacadeImpl } from './credential-consumer-binding.facade.impl';
import { CredentialBindingService } from '../services/credential-binding.service';
import { normalizeCredentialRequirement } from '../credential.types';

const credential = {
  id: 'credential-1',
  projectId: 'project-1',
  definitionId: 'github',
  acceptedCompatibilityLine: null,
  enabled: true,
  secret: { value: 'never-return-this' },
  aiModelMappings: null,
};

function setup() {
  const bindings = {
    find: jest.fn().mockResolvedValue([]),
    findOneBy: jest.fn(),
    create: jest.fn(value => ({ id: 'binding-1', ...value })),
    save: jest.fn().mockImplementation(value => Promise.resolve(value)),
    update: jest.fn().mockResolvedValue(undefined),
  };
  const credentials = { findOneBy: jest.fn().mockResolvedValue(credential) };
  const definitions = {
    getForCredential: jest.fn().mockResolvedValue({
      definitionId: 'github',
      source: 'builtin',
      compatibilityLine: null,
      contract: {
        id: 'github',
        displayName: 'GitHub',
        description: '',
        auth: { type: 'header', label: 'API key', headerName: 'authorization', prefix: 'Bearer ' },
        origins: ['https://api.github.com'],
      },
    }),
  };
  const access = { canAccess: jest.fn().mockResolvedValue(true) };
  const credentialService = {
    lockActiveByIdAndProjectId: jest.fn().mockResolvedValue(credential),
    markLastUsed: jest.fn().mockResolvedValue(undefined),
  };
  return {
    facade: new CredentialConsumerBindingFacadeImpl(
      bindings as never,
      new CredentialBindingService(
        bindings as never,
        credentials as never,
        {} as never,
        access as never,
        credentialService as never
      ),
      definitions as never,
      access as never,
      credentialService as never
    ),
    bindings,
    credentials,
    definitions,
    access,
    credentialService,
  };
}

const request = {
  projectId: 'project-1',
  userId: 'member-1',
  roles: ['viewer'],
  consumerType: 'plugin-installation' as const,
  consumerId: 'installation-1',
  requirements: ['github'],
  selections: { github: 'credential-1' },
};

describe('CredentialConsumerBindingFacadeImpl', () => {
  it('normalizes shorthand ai to the logical fast model contract', () => {
    expect(normalizeCredentialRequirement('ai')).toEqual({
      key: 'ai',
      definitionId: null,
      optional: false,
      models: ['fast'],
      scopes: [],
    });
  });
  it('normalizes scopes sorted and unique, and empty for every other requirement', () => {
    expect(
      normalizeCredentialRequirement({
        id: 'google-service-account',
        optional: false,
        scopes: ['https://b', 'https://a', 'https://b'],
      }).scopes
    ).toEqual(['https://a', 'https://b']);
    expect(normalizeCredentialRequirement('github').scopes).toEqual([]);
  });

  it('keeps a binding saved before scopes existed active, with the same revision', async () => {
    const state = setup();
    const legacy = {
      id: 'legacy',
      requirementKey: 'github',
      // A snapshot written before this change has no scopes key at all.
      requirementSnapshot: { key: 'github', definitionId: 'github', optional: false, models: [] },
      requirementRevision: 'legacy-revision',
      active: true,
    };
    state.bindings.find.mockResolvedValue([legacy]);

    await state.facade.reconcileBindings({
      consumerType: 'plugin-installation',
      consumerIds: ['installation-1'],
      requirements: ['github'],
    });
    expect(state.bindings.update).not.toHaveBeenCalled();

    const fresh = setup();
    await fresh.facade.replaceBindings(request);
    expect(fresh.bindings.save).toHaveBeenCalledWith([
      expect.objectContaining({
        // sha256 of {"key":"github","definitionId":"github","optional":false,"models":[]}
        requirementRevision: '33c6dfa7ead1cfe69341c183498e53a42a0dc4983bf16b2e578a94c7b6852fd0',
      }),
    ]);
  });

  it('deactivates a binding when a release changes its scopes, not when it reorders them', async () => {
    const DOCS = 'https://www.googleapis.com/auth/documents';
    const SHEETS = 'https://www.googleapis.com/auth/spreadsheets';
    const google = (scopes: string[]) => ({
      id: 'google-service-account',
      optional: false,
      scopes,
    });
    const state = setup();
    const binding = {
      id: 'google',
      requirementKey: 'google-service-account',
      requirementSnapshot: normalizeCredentialRequirement(google([SHEETS, DOCS])),
      requirementRevision: 'google-revision',
      active: true,
    };
    state.bindings.find.mockResolvedValue([binding]);

    await state.facade.reconcileBindings({
      consumerType: 'plugin-installation',
      consumerIds: ['installation-1'],
      requirements: [google([DOCS, SHEETS])],
    });
    expect(state.bindings.update).not.toHaveBeenCalled();

    await state.facade.reconcileBindings({
      consumerType: 'plugin-installation',
      consumerIds: ['installation-1'],
      requirements: [google([DOCS])],
    });
    expect(state.bindings.update).toHaveBeenCalledWith(
      expect.objectContaining({ active: true, requirementRevision: 'google-revision' }),
      { active: false }
    );
  });

  it('keeps a binding active when a release changes only the declared permissions', async () => {
    const github = (name: string) => ({
      id: 'github',
      optional: false,
      permissions: { required: [{ name }] },
    });
    const state = setup();
    state.bindings.find.mockResolvedValue([
      {
        id: 'github',
        requirementKey: 'github',
        requirementSnapshot: normalizeCredentialRequirement(github('Contents: Read')),
        requirementRevision: 'github-revision',
        active: true,
      },
    ]);

    await state.facade.reconcileBindings({
      consumerType: 'plugin-installation',
      consumerIds: ['installation-1'],
      requirements: [github('Contents: Read and write')],
    });

    expect(state.bindings.update).not.toHaveBeenCalled();
  });

  describe('Google scopes at runtime', () => {
    const DOCS = 'https://www.googleapis.com/auth/documents';
    const SHEETS = 'https://www.googleapis.com/auth/spreadsheets';
    const google = (scopes: string[]) => ({
      id: 'google-service-account',
      optional: false,
      scopes,
    });
    const resolveRequest = (scopes: string[]) => ({
      projectId: 'project-1',
      userId: 'member-1',
      roles: ['viewer'],
      consumerType: 'plugin-installation' as const,
      consumerId: 'installation-1',
      requirement: google(scopes),
    });
    function googleState(snapshotScopes: string[]) {
      const state = setup();
      state.credentials.findOneBy.mockResolvedValue({
        ...credential,
        definitionId: 'google-service-account',
      });
      state.bindings.findOneBy.mockResolvedValue({
        credentialId: 'credential-1',
        requirementKey: 'google-service-account',
        requirementSnapshot: normalizeCredentialRequirement(google(snapshotScopes)),
        active: true,
      });
      return state;
    }

    it('refuses a binding whose snapshot predates a scope the release now needs', async () => {
      const state = googleState([DOCS]);

      await expect(
        state.facade.resolveBinding(resolveRequest([DOCS, SHEETS]))
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        state.facade.assertConsumerReady({
          ...resolveRequest([]),
          requirements: [google([DOCS, SHEETS])],
        })
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('resolves a matching snapshot with the requirement scopes', async () => {
      const state = googleState([SHEETS, DOCS]);

      const resolved = await state.facade.resolveBinding(resolveRequest([DOCS, SHEETS]));

      expect(resolved.requirement.scopes).toEqual([DOCS, SHEETS]);
    });
  });

  it('lists the active grants made for the current requirements, not ones a release changed or dropped', async () => {
    const { facade, bindings } = setup();
    bindings.find.mockResolvedValue([
      {
        requirementKey: 'ai',
        credentialId: 'credential-1',
        requirementSnapshot: normalizeCredentialRequirement('ai'),
      },
      {
        requirementKey: 'github',
        credentialId: 'credential-2',
        // Granted while the release still let the plugin go without it.
        requirementSnapshot: { ...normalizeCredentialRequirement('github'), optional: true },
      },
      {
        requirementKey: 'removed',
        credentialId: 'credential-3',
        requirementSnapshot: normalizeCredentialRequirement('removed'),
      },
    ]);

    const selections = await facade.listSelections({
      projectId: 'project-1',
      consumerType: 'plugin-installation',
      consumerId: 'installation-1',
      requirements: ['ai', 'github'],
    });

    expect(bindings.find).toHaveBeenCalledWith({
      where: {
        consumerType: 'plugin-installation',
        consumerId: 'installation-1',
        projectId: 'project-1',
        active: true,
      },
      select: { requirementKey: true, credentialId: true, requirementSnapshot: true },
    });
    expect(selections).toEqual({ ai: 'credential-1' });
  });

  it('lists no grants without reading when nothing is required', async () => {
    const { facade, bindings } = setup();

    const selections = await facade.listSelections({
      projectId: 'project-1',
      consumerType: 'plugin-installation',
      consumerId: 'installation-1',
      requirements: [],
    });

    expect(selections).toEqual({});
    expect(bindings.find).not.toHaveBeenCalled();
  });

  it('validates all requirements before saving an active project-owned binding', async () => {
    const state = setup();

    await state.facade.replaceBindings(request);

    expect(state.bindings.save).toHaveBeenCalledWith([
      expect.objectContaining({
        credentialId: 'credential-1',
        requirementKey: 'github',
        configuredById: 'member-1',
        active: true,
      }),
    ]);
    expect(state.credentialService.lockActiveByIdAndProjectId).toHaveBeenCalledWith(
      'credential-1',
      'project-1'
    );
  });

  it('refuses to bind a Credential deleted before the binding lock is acquired', async () => {
    const state = setup();
    state.credentialService.lockActiveByIdAndProjectId.mockResolvedValue(null);

    await expect(state.facade.replaceBindings(request)).rejects.toBeInstanceOf(BadRequestException);
    expect(state.bindings.save).not.toHaveBeenCalled();
  });

  it('rejects an incomplete required selection atomically', async () => {
    const state = setup();
    await expect(
      state.facade.replaceBindings({ ...request, selections: {} })
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(state.bindings.save).not.toHaveBeenCalled();
  });

  it('requires an explicit skip for optional requirements and rejects undeclared selections', async () => {
    const state = setup();
    const optionalRequest = {
      ...request,
      requirements: [{ id: 'openai', optional: true }],
      selections: {},
    };

    await expect(state.facade.replaceBindings(optionalRequest)).rejects.toBeInstanceOf(
      BadRequestException
    );
    await expect(
      state.facade.replaceBindings({ ...optionalRequest, selections: { openai: null } })
    ).resolves.toBeUndefined();
    await expect(
      state.facade.replaceBindings({
        ...optionalRequest,
        selections: { openai: null, github: 'credential-1' },
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rechecks USE permission every time runtime resolves a binding', async () => {
    const state = setup();
    state.bindings.findOneBy.mockResolvedValue({
      credentialId: 'credential-1',
      requirementKey: 'github',
      requirementSnapshot: {
        key: 'github',
        definitionId: 'github',
        optional: false,
        models: [],
      },
      active: true,
    });
    state.access.canAccess.mockResolvedValue(false);

    await expect(
      state.facade.resolveBinding({
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['viewer'],
        consumerType: 'plugin-installation',
        consumerId: 'installation-1',
        requirement: 'github',
      })
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it.each([
    ['disabled', new ForbiddenException('disabled')],
    ['access-revoked', new ForbiddenException('access revoked')],
    ['consent-pending', new ConflictException('consent pending')],
  ])('omits an optional handle when its Credential is %s', async (_state, failure) => {
    const state = setup();
    state.bindings.findOneBy.mockResolvedValue({
      credentialId: 'credential-1',
      requirementKey: 'github',
      requirementSnapshot: {
        key: 'github',
        definitionId: 'github',
        optional: true,
        models: [],
      },
      active: true,
    });
    jest.spyOn(state.facade, 'resolveBinding').mockRejectedValue(failure);

    await expect(
      state.facade.assertConsumerReady({
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['viewer'],
        consumerType: 'plugin-installation',
        consumerId: 'installation-1',
        requirements: [{ id: 'github', optional: true }],
      })
    ).resolves.toEqual([]);
  });

  it('requires setup when an overridden AI model disappears from the catalog', async () => {
    const state = setup();
    state.bindings.findOneBy.mockResolvedValue({
      credentialId: 'credential-1',
      requirementKey: 'ai',
      requirementSnapshot: {
        key: 'ai',
        definitionId: null,
        optional: false,
        models: ['fast'],
      },
      active: true,
    });
    state.credentials.findOneBy.mockResolvedValue({
      ...credential,
      definitionId: 'openai',
      aiModelMappings: { fast: 'removed-model' },
      aiModelMappingModes: { fast: 'override' },
      aiModelMappingSources: { fast: 'catalog' },
    });
    state.definitions.getForCredential.mockResolvedValue({
      definitionId: 'openai',
      source: 'builtin',
      compatibilityLine: null,
      contract: {
        id: 'openai',
        displayName: 'OpenAI',
        description: '',
        auth: { type: 'header', label: 'API key', headerName: 'authorization' },
        origins: ['https://api.openai.com'],
        ai: {
          adapter: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          models: {
            language: [{ id: 'current-model', name: 'Current model' }],
            embedding: [],
          },
          recommended: { fast: 'current-model', reasoning: 'current-model' },
        },
      },
    });

    await expect(
      state.facade.assertConsumerReady({
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['viewer'],
        consumerType: 'plugin-installation',
        consumerId: 'installation-1',
        requirements: [{ id: 'ai', optional: false, models: ['fast'] }],
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('decision requirement', () => {
    const decisionState = (mappings: object, modes: object) => {
      const state = setup();
      state.bindings.findOneBy.mockResolvedValue({
        credentialId: 'credential-1',
        requirementKey: 'ai',
        requirementSnapshot: {
          key: 'ai',
          definitionId: null,
          optional: false,
          models: ['decision'],
        },
        active: true,
      });
      state.credentials.findOneBy.mockResolvedValue({
        ...credential,
        definitionId: 'openai',
        aiModelMappings: mappings,
        aiModelMappingModes: modes,
        aiModelMappingSources: { decision: 'catalog' },
      });
      state.definitions.getForCredential.mockResolvedValue({
        definitionId: 'openai',
        source: 'builtin',
        compatibilityLine: null,
        contract: {
          id: 'openai',
          displayName: 'OpenAI',
          description: '',
          auth: { type: 'header', label: 'API key', headerName: 'authorization' },
          origins: ['https://api.openai.com'],
          ai: {
            adapter: 'openai',
            baseUrl: 'https://api.openai.com/v1',
            models: {
              language: [{ id: 'current-model', name: 'Current model' }],
              embedding: [],
              decision: [{ id: 'decide-1', name: 'Decide 1' }],
            },
            recommended: {
              fast: 'current-model',
              reasoning: 'current-model',
              decision: 'decide-1',
            },
          },
        },
      });
      return state;
    };
    const readyRequest = {
      projectId: 'project-1',
      userId: 'member-1',
      roles: ['viewer'],
      consumerType: 'plugin-installation' as const,
      consumerId: 'installation-1',
      requirements: [{ id: 'ai', optional: false, models: ['decision'] }],
    };

    it('requires setup when a plugin declares decision and the Credential has no decision mapping', async () => {
      const state = decisionState({ fast: 'current-model' }, { fast: 'override' });
      await expect(state.facade.assertConsumerReady(readyRequest)).rejects.toBeInstanceOf(
        BadRequestException
      );
    });

    it('binds when the decision mapping is recommended', async () => {
      const state = decisionState({}, { decision: 'recommended' });
      await expect(state.facade.assertConsumerReady(readyRequest)).resolves.not.toThrow();
    });
  });

  it('keeps an advanced manual AI model usable outside the catalog', async () => {
    const state = setup();
    state.bindings.findOneBy.mockResolvedValue({
      credentialId: 'credential-1',
      requirementKey: 'ai',
      requirementSnapshot: {
        key: 'ai',
        definitionId: null,
        optional: false,
        models: ['fast'],
      },
      active: true,
    });
    state.credentials.findOneBy.mockResolvedValue({
      ...credential,
      definitionId: 'openai',
      aiModelMappings: { fast: 'advanced-preview-model' },
      aiModelMappingModes: { fast: 'override' },
      aiModelMappingSources: { fast: 'manual' },
    });
    state.definitions.getForCredential.mockResolvedValue({
      definitionId: 'openai',
      source: 'builtin',
      compatibilityLine: null,
      contract: {
        id: 'openai',
        displayName: 'OpenAI',
        description: '',
        auth: { type: 'header', label: 'API key', headerName: 'authorization' },
        origins: ['https://api.openai.com'],
        ai: {
          adapter: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          models: {
            language: [{ id: 'current-model', name: 'Current model' }],
            embedding: [],
          },
          recommended: { fast: 'current-model', reasoning: 'current-model' },
        },
      },
    });

    await expect(
      state.facade.assertConsumerReady({
        projectId: 'project-1',
        userId: 'member-1',
        roles: ['viewer'],
        consumerType: 'plugin-installation',
        consumerId: 'installation-1',
        requirements: [{ id: 'ai', optional: false, models: ['fast'] }],
      })
    ).resolves.toHaveLength(1);
  });

  it('deactivates removed or structurally changed requirements without touching stable bindings', async () => {
    const state = setup();
    const stable = {
      id: 'stable',
      requirementKey: 'github',
      requirementSnapshot: normalizeCredentialRequirement('github'),
      requirementRevision: 'stable-revision',
      active: true,
    };
    const removed = {
      id: 'removed',
      requirementKey: 'openai',
      requirementSnapshot: normalizeCredentialRequirement('openai'),
      requirementRevision: 'removed-revision',
      active: true,
    };
    const changed = {
      id: 'changed',
      requirementKey: 'ai',
      requirementSnapshot: normalizeCredentialRequirement('ai'),
      requirementRevision: 'changed-revision',
      active: true,
    };
    state.bindings.find.mockResolvedValue([stable, removed, changed]);

    await state.facade.reconcileBindings({
      consumerType: 'plugin-installation',
      consumerIds: ['installation-1'],
      requirements: ['github', { id: 'ai', optional: false, models: ['fast', 'reasoning'] }],
    });

    expect(stable.active).toBe(true);
    expect(state.bindings.update).toHaveBeenCalledTimes(2);
    expect(state.bindings.update).toHaveBeenCalledWith(
      expect.objectContaining({ active: true, requirementRevision: 'removed-revision' }),
      { active: false }
    );
    expect(state.bindings.update).toHaveBeenCalledWith(
      expect.objectContaining({ active: true, requirementRevision: 'changed-revision' }),
      { active: false }
    );
  });
});
