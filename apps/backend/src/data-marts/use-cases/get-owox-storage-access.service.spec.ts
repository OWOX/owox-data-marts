jest.mock('../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

import type { Repository } from 'typeorm';
import type { IdpProjectionsFacade } from '../../idp/facades/idp-projections.facade';
import { GetOwoxStorageAccessCommand } from '../dto/domain/get-owox-storage-access.command';
import type { ManagedStorage } from '../entities/managed-storage.entity';
import { ManagedStorageService } from '../owox-storage/managed-storage.service';
import { Action, EntityType, type AccessDecisionService } from '../services/access-decision';
import { GetOwoxStorageAccessService } from './get-owox-storage-access.service';

describe('GetOwoxStorageAccessService', () => {
  const projectId = 'project-1';

  function member(userId: string, role = 'editor', isOutbound = false) {
    return { userId, role, isOutbound };
  }

  /** `editable` lists the storages that each user can edit. */
  function setup(options: {
    storageIds?: string[];
    members?: ReturnType<typeof member>[];
    editable?: Record<string, string[]>;
  }) {
    const repository = {
      find: jest
        .fn()
        .mockResolvedValue((options.storageIds ?? []).map(storageId => ({ storageId }))),
    };
    const idpProjectionsFacade = {
      getProjectMembersOrThrow: jest.fn().mockResolvedValue(options.members ?? []),
    };
    const accessDecisionService = {
      canAccessMany: jest.fn(
        async (userId: string, _roles: string[], _type: EntityType, ids: readonly string[]) =>
          new Map(ids.map(id => [id, options.editable?.[userId]?.includes(id) ?? false]))
      ),
    };
    const service = new GetOwoxStorageAccessService(
      new ManagedStorageService(repository as unknown as Repository<ManagedStorage>),
      idpProjectionsFacade as unknown as IdpProjectionsFacade,
      accessDecisionService as unknown as AccessDecisionService
    );
    const run = (userIds: string[], project = projectId) =>
      service.run(new GetOwoxStorageAccessCommand(project, userIds));
    return { run, repository, idpProjectionsFacade, accessDecisionService };
  }

  it.each([[['user-1']], [[]]])(
    'reports no OWOX Storage and does not read the members for user ids %j',
    async userIds => {
      const { run, repository, idpProjectionsFacade } = setup({ members: [member('user-1')] });

      await expect(run(userIds)).resolves.toEqual({ hasOwoxStorage: false, fullAccessUserIds: [] });

      expect(repository.find).toHaveBeenCalledWith({ where: { projectId } });
      expect(idpProjectionsFacade.getProjectMembersOrThrow).not.toHaveBeenCalled();
    }
  );

  it('does not query the storages of all projects for an empty project id', async () => {
    const { run, repository } = setup({ storageIds: ['storage-us'] });

    await expect(run(['user-1'], '')).resolves.toEqual({
      hasOwoxStorage: false,
      fullAccessUserIds: [],
    });

    expect(repository.find).not.toHaveBeenCalled();
  });

  it('returns only the users who can edit every OWOX Storage of the project', async () => {
    const { run } = setup({
      storageIds: ['storage-us', 'storage-eu'],
      members: [member('both'), member('only-us'), member('none')],
      editable: { both: ['storage-us', 'storage-eu'], 'only-us': ['storage-us'] },
    });

    await expect(run(['both', 'only-us', 'none'])).resolves.toEqual({
      hasOwoxStorage: true,
      fullAccessUserIds: ['both'],
    });
  });

  it('checks the edit right with the role from the member list', async () => {
    const { run, idpProjectionsFacade, accessDecisionService } = setup({
      storageIds: ['storage-us', 'storage-eu'],
      members: [member('user-1', 'viewer')],
    });

    await run(['user-1']);

    expect(idpProjectionsFacade.getProjectMembersOrThrow).toHaveBeenCalledWith(projectId, {
      allowStale: false,
    });
    expect(accessDecisionService.canAccessMany.mock.calls).toEqual([
      [
        'user-1',
        ['viewer'],
        EntityType.STORAGE,
        ['storage-us', 'storage-eu'],
        Action.EDIT,
        projectId,
      ],
    ]);
  });

  it('leaves out a user who is not a project member, without a check', async () => {
    const { run, accessDecisionService } = setup({
      storageIds: ['storage-us'],
      members: [member('user-1')],
      editable: { stranger: ['storage-us'] },
    });

    await expect(run(['stranger'])).resolves.toEqual({
      hasOwoxStorage: true,
      fullAccessUserIds: [],
    });

    expect(accessDecisionService.canAccessMany).not.toHaveBeenCalled();
  });

  it('leaves out a removed member who still has the admin role in the list', async () => {
    const { run } = setup({
      storageIds: ['storage-us'],
      members: [member('removed', 'admin', true)],
      editable: { removed: ['storage-us'] },
    });

    await expect(run(['removed'])).resolves.toEqual({
      hasOwoxStorage: true,
      fullAccessUserIds: [],
    });
  });

  it('checks and returns a repeated user id once', async () => {
    const { run, accessDecisionService } = setup({
      storageIds: ['storage-us'],
      members: [member('user-1')],
      editable: { 'user-1': ['storage-us'] },
    });

    await expect(run(['user-1', 'user-1'])).resolves.toEqual({
      hasOwoxStorage: true,
      fullAccessUserIds: ['user-1'],
    });

    expect(accessDecisionService.canAccessMany).toHaveBeenCalledTimes(1);
  });

  it('reports the OWOX Storage and does not read the members when no user ids are given', async () => {
    const { run, idpProjectionsFacade } = setup({
      storageIds: ['storage-us'],
      members: [member('user-1')],
      editable: { 'user-1': ['storage-us'] },
    });

    await expect(run([])).resolves.toEqual({ hasOwoxStorage: true, fullAccessUserIds: [] });

    expect(idpProjectionsFacade.getProjectMembersOrThrow).not.toHaveBeenCalled();
  });

  it('fails when the member list cannot be read', async () => {
    const { run, idpProjectionsFacade } = setup({ storageIds: ['storage-us'] });
    idpProjectionsFacade.getProjectMembersOrThrow.mockRejectedValue(new Error('IDP is down'));

    await expect(run(['user-1'])).rejects.toThrow('IDP is down');
  });
});
