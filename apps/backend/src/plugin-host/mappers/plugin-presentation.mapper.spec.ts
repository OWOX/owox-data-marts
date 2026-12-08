import { PluginVersion } from '../entities/plugin-version.entity';
import { Plugin } from '../entities/plugin.entity';
import { PluginPublicationScope } from '../enums/plugin-publication-scope.enum';
import { PluginPresentationMapper } from './plugin-presentation.mapper';

const plugin = (overrides: Partial<Plugin> = {}): Plugin =>
  ({
    id: 'p1',
    githubRepoId: '42',
    repoOwner: 'OWOX',
    repoName: 'example-plugin',
    repoHtmlUrl: 'https://github.com/OWOX/example-plugin',
    createdAt: new Date('2026-07-01T00:00:00.000Z'),
    isPrivateRepo: false,
    currentVersionId: 'v1',
    suspendedAt: null,
    ...overrides,
  }) as Plugin;

const version = (overrides: Partial<PluginVersion> = {}): PluginVersion =>
  ({
    id: 'v1',
    semver: '1.2.3',
    commitSha: 'abc123',
    displayName: 'Example Plugin',
    description: 'What this plugin does',
    deliveryUrl: 'https://plugin.example.com',
    ...overrides,
  }) as PluginVersion;

const mapper = new PluginPresentationMapper();

const memberView = (p = plugin(), v: PluginVersion | null = version()) =>
  mapper.toMemberDto(p, v, {
    scopes: [PluginPublicationScope.DEPLOYMENT],
    installationState: 'not_installed',
  });

describe('PluginPresentationMapper', () => {
  describe('member view', () => {
    it('carries the release date of the current version', () => {
      const view = memberView(
        plugin(),
        version({ releasePublishedAt: new Date('2026-11-25T13:07:00.000Z') })
      );
      expect(view.currentReleasedAt).toBe('2026-11-25T13:07:00.000Z');
    });

    it('carries no release date without a version or a stored date', () => {
      expect(memberView(plugin({ currentVersionId: null }), null).currentReleasedAt).toBeNull();
      expect(
        memberView(plugin(), version({ releasePublishedAt: null })).currentReleasedAt
      ).toBeNull();
    });

    it('carries what the Gallery needs', () => {
      expect(memberView()).toMatchObject({
        pluginId: 'p1',
        displayName: 'Example Plugin',
        description: 'What this plugin does',
        currentSemver: '1.2.3',
        visibleViaScopes: [PluginPublicationScope.DEPLOYMENT],
        suspended: false,
        installationState: 'not_installed',
      });
    });

    // Asserted on keys, not values: a `deliveryUrl: undefined` property still serializes
    // as a leak the day someone changes the serializer.
    it.each(['deliveryUrl', 'commitSha', 'repoOwner', 'repoName', 'lastSyncReport', 'accessMode'])(
      'never exposes %s',
      key => {
        expect(Object.keys(memberView())).not.toContain(key);
      }
    );

    it('discloses owner, repository and a link for a public repository', () => {
      expect(memberView().source).toEqual({
        ownerName: 'OWOX',
        ownerUrl: 'https://github.com/OWOX',
        repositoryUrl: 'https://github.com/OWOX/example-plugin',
      });
    });

    // Naming the repository would tell a member that a specific private repository
    // exists, which is exactly what §16 withholds.
    it('discloses only the owner for a private repository', () => {
      const source = memberView(plugin({ isPrivateRepo: true })).source;

      expect(source).toEqual({ ownerName: 'OWOX', ownerUrl: 'https://github.com/OWOX' });
      expect(Object.keys(source)).not.toContain('repositoryUrl');
    });

    it('reports suspension so the Gallery can mark it unavailable rather than hide it', () => {
      expect(memberView(plugin({ suspendedAt: new Date() })).suspended).toBe(true);
    });

    it('survives a plugin with no eligible version yet', () => {
      const view = memberView(plugin({ currentVersionId: null }), null);

      expect(view.currentSemver).toBeNull();
      expect(view.displayName).toBe('example-plugin');
      expect(view.description).toBe('');
    });

    // The name fallback must not hand back what `source` withholds one field above.
    it('falls back to the owner rather than the repository name for a private repository', () => {
      const view = memberView(plugin({ currentVersionId: null, isPrivateRepo: true }), null);

      expect(view.displayName).toBe('OWOX');
      expect(view.displayName).not.toBe('example-plugin');
    });

    describe('backend origin', () => {
      const backend = (url: string): PluginVersion['backend'] => ({
        url,
        actions: { sync: { timeoutSeconds: 30 } },
      });

      it('names only the origin of an absolute backend URL', () => {
        const view = memberView(
          plugin(),
          version({ backend: backend('https://acme.workers.dev/owox?region=eu') })
        );

        expect(view.backendOrigin).toBe('https://acme.workers.dev');
      });

      // A relative URL is served next to the plugin, so its origin is the delivery origin.
      it('resolves a relative backend URL against the delivery URL', () => {
        const view = memberView(
          plugin(),
          version({ deliveryUrl: 'https://a.workers.dev/app/', backend: backend('/owox') })
        );

        expect(view.backendOrigin).toBe('https://a.workers.dev');
      });

      it('carries no backend origin when the version declares no backend', () => {
        expect(Object.keys(memberView(plugin(), version({ backend: null })))).not.toContain(
          'backendOrigin'
        );
        expect(Object.keys(memberView(plugin({ currentVersionId: null }), null))).not.toContain(
          'backendOrigin'
        );
      });
    });
  });

  describe('gallery response', () => {
    it('copies the release date', () => {
      const view = memberView(
        plugin(),
        version({ releasePublishedAt: new Date('2026-11-25T13:07:00.000Z') })
      );
      expect(mapper.toGalleryEntryResponse(view).currentReleasedAt).toBe(
        '2026-11-25T13:07:00.000Z'
      );
    });

    it('keeps permissions and scopes on an object Credential requirement', () => {
      const requirement = {
        id: 'google-service-account',
        optional: false,
        scopes: ['https://www.googleapis.com/auth/documents'],
        permissions: { required: [{ name: 'Metadata: Read' }] },
      };
      const view = memberView(plugin(), version({ credentialRequirements: [requirement] }));
      expect(mapper.toGalleryEntryResponse(view).credentialRequirements).toEqual([requirement]);
    });

    it('carries the backend origin from the DTO and omits it when absent', () => {
      const withOrigin = mapper.toGalleryEntryResponse({
        ...memberView(),
        backendOrigin: 'https://acme.workers.dev',
      });
      expect(withOrigin.backendOrigin).toBe('https://acme.workers.dev');
      expect(Object.keys(mapper.toGalleryEntryResponse(memberView()))).not.toContain(
        'backendOrigin'
      );
    });
  });

  describe('installed plugin response', () => {
    it('carries the release date of the current version', () => {
      const view = memberView(
        plugin(),
        version({ releasePublishedAt: new Date('2026-11-25T13:07:00.000Z') })
      );

      expect(
        mapper.toInstalledPluginResponse({
          ...view,
          installationId: 'i1',
          installedAt: new Date('2026-11-26T00:00:00.000Z'),
          uninstalledAt: null,
        }).currentReleasedAt
      ).toBe('2026-11-25T13:07:00.000Z');
    });
  });

  describe('installation entry response', () => {
    it('carries the privileged mark', () => {
      const entry = {
        deliveryUrl: 'https://plugin.example.com',
        displayName: 'Example Plugin',
        pluginId: 'p1',
        versionId: 'v1',
        credentialHandles: [],
        privileged: true,
      };
      expect(mapper.toInstallationEntryResponse(entry).privileged).toBe(true);
      expect(mapper.toInstallationEntryResponse({ ...entry, privileged: false }).privileged).toBe(
        false
      );
    });
  });

  // Publisher diagnostics reach a publisher through the diagnostics block on a
  // publication response, never through a second flavour of the plugin view -- so there
  // is no view-building entry point that could be told which audience to serve.
  it('builds only member views', () => {
    expect('toPublisherDto' in mapper).toBe(false);
    expect(mapper.toMemberDto).toHaveLength(3);
  });
});
