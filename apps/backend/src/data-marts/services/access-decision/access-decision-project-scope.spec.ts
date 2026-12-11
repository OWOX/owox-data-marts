jest.mock('../../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

import { AccessDecisionService } from './access-decision.service';
import { ContextAccessService } from '../context/context-access.service';
import { RoleScope } from '../../enums/role-scope.enum';
import { Action, EntityType } from './access-decision.types';

const PROJECT = 'proj-1';
const USER = 'user-1';

type Repo = { find: jest.Mock; findOne: jest.Mock; count: jest.Mock };

describe('AccessDecisionService — project scope', () => {
  // `inProject` holds the ids that belong to PROJECT; every other id is outside it.
  const create = (inProject: string[] = []) => {
    const repo = (): Repo => ({
      find: jest.fn(async ({ where }) =>
        (where.id.value as string[]).filter(id => inProject.includes(id)).map(id => ({ id }))
      ),
      findOne: jest.fn().mockResolvedValue({
        availableForReporting: true,
        availableForMaintenance: true,
        availableForUse: true,
      }),
      count: jest.fn().mockResolvedValue(0),
    });
    const repos = {
      dataMart: repo(),
      storage: repo(),
      destination: repo(),
      report: repo(),
      credential: repo(),
    };
    const contextAccessService = {
      getRoleScope: jest.fn().mockResolvedValue(RoleScope.ENTIRE_PROJECT),
      hasContextOverlap: jest.fn().mockResolvedValue(true),
    };
    const service = new AccessDecisionService(
      repos.dataMart as never,
      repos.storage as never,
      repos.destination as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repo() as never,
      repos.report as never,
      contextAccessService as unknown as ContextAccessService,
      repos.credential as never,
      repo() as never
    );
    return { service, repos };
  };

  const types: Array<[EntityType, keyof ReturnType<typeof create>['repos']]> = [
    [EntityType.DATA_MART, 'dataMart'],
    [EntityType.STORAGE, 'storage'],
    [EntityType.DESTINATION, 'destination'],
    [EntityType.CREDENTIAL, 'credential'],
    [EntityType.REPORT, 'report'],
  ];

  describe.each(types)('%s', (entityType, repoKey) => {
    it.each([['admin'], ['editor']])('refuses a %s outside the project', async role => {
      const { service } = create([]);
      await expect(
        service.canAccess(USER, [role], entityType, 'e-1', Action.SEE, PROJECT)
      ).resolves.toBe(false);
    });

    // The matrix has no rule for this type for any role, so it is always refused.
    const keepsAdmin = entityType === EntityType.REPORT ? it.skip : it;
    keepsAdmin('keeps the admin result inside the project', async () => {
      const { service } = create(['e-1']);
      await expect(
        service.canAccess(USER, ['admin'], entityType, 'e-1', Action.SEE, PROJECT)
      ).resolves.toBe(true);
    });

    it('scopes the lookup to the project', async () => {
      const { service, repos } = create(['e-1']);
      await service.canAccess(USER, ['admin'], entityType, 'e-1', Action.SEE, PROJECT);
      const where = repos[repoKey].find.mock.calls[0][0].where;
      expect(repos[repoKey].find.mock.calls[0][0].loadEagerRelations).toBe(false);
      if (entityType === EntityType.REPORT) {
        expect(where.dataMart).toEqual({ projectId: PROJECT });
      } else {
        expect(where.projectId).toBe(PROJECT);
      }
    });
  });

  it('keeps a non-admin result inside the project', async () => {
    const { service } = create(['dm-1']);
    await expect(
      service.canAccess(USER, ['editor'], EntityType.DATA_MART, 'dm-1', Action.SEE, PROJECT)
    ).resolves.toBe(true);
  });

  it('refuses without a projectId', async () => {
    const { service, repos } = create(['dm-1']);
    await expect(
      service.canAccess(USER, ['admin'], EntityType.DATA_MART, 'dm-1', Action.SEE, '')
    ).resolves.toBe(false);
    await expect(
      service.canAccessMany(USER, ['admin'], EntityType.DATA_MART, ['dm-1'], Action.SEE, '')
    ).resolves.toEqual(new Map([['dm-1', false]]));
    await expect(
      service.canAccessDmTrigger(USER, ['admin'], 't-1', 'dm-1', Action.SEE, '')
    ).resolves.toBe(false);
    await expect(
      service.canAccessReport(USER, ['admin'], 'r-1', 'dm-1', Action.SEE, '')
    ).resolves.toBe(false);
    expect(repos.dataMart.find).not.toHaveBeenCalled();
  });

  it('refuses an entity type it cannot scope', async () => {
    const { service } = create([]);
    await expect(
      service.canAccess(USER, ['admin'], EntityType.DM_TRIGGER, 't-1', Action.SEE, PROJECT)
    ).resolves.toBe(false);
  });

  it('refuses a Credential when its repository is absent', async () => {
    const { service } = create([]);
    (service as unknown as { credentialRepository?: unknown }).credentialRepository = undefined;
    await expect(
      service.canAccess(USER, ['admin'], EntityType.CREDENTIAL, 'c-1', Action.SEE, PROJECT)
    ).resolves.toBe(false);
  });

  it('canAccessMany refuses the id outside the project with one project query', async () => {
    const { service, repos } = create(['dm-1', 'dm-2']);
    const result = await service.canAccessMany(
      USER,
      ['admin'],
      EntityType.DATA_MART,
      ['dm-1', 'dm-2', 'dm-3'],
      Action.SEE,
      PROJECT
    );
    expect(Array.from(result.entries())).toEqual([
      ['dm-1', true],
      ['dm-2', true],
      ['dm-3', false],
    ]);
    expect(repos.dataMart.find).toHaveBeenCalledTimes(1);
  });

  describe.each([
    [
      'canAccessReport',
      (s: AccessDecisionService, id: string) =>
        s.canAccessReport(USER, ['admin'], 'r-1', id, Action.SEE, PROJECT),
    ],
    [
      'canAccessDmTrigger',
      (s: AccessDecisionService, id: string) =>
        s.canAccessDmTrigger(USER, ['admin'], 't-1', id, Action.SEE, PROJECT),
    ],
  ])('%s for an admin', (_name, call) => {
    it('refuses a Data Mart outside the project', async () => {
      const { service } = create([]);
      await expect(call(service, 'dm-x')).resolves.toBe(false);
    });
    it('allows a Data Mart inside the project', async () => {
      const { service } = create(['dm-1']);
      await expect(call(service, 'dm-1')).resolves.toBe(true);
    });
  });
});
