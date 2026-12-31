jest.mock('../services/user-projections-fetcher.service', () => ({
  UserProjectionsFetcherService: jest.fn(),
}));
jest.mock('../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

import { ForbiddenException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ListRelationshipsByStorageService } from './list-relationships-by-storage.service';
import { ListRelationshipsByStorageCommand } from '../dto/domain/list-relationships-by-storage.command';
import { EntityType, Action } from '../services/access-decision';

describe('ListRelationshipsByStorageService', () => {
  const relationships = [
    {
      id: 'rel-1',
      sourceDataMart: { id: 'dm-source-1' },
      targetDataMart: { id: 'dm-target-1' },
    },
    {
      id: 'rel-2',
      sourceDataMart: { id: 'dm-source-2' },
      targetDataMart: { id: 'dm-target-2' },
    },
  ];

  const allVisible: [string, boolean][] = [
    ['dm-source-1', true],
    ['dm-target-1', true],
    ['dm-source-2', true],
    ['dm-target-2', true],
  ];

  const createService = (canAccess = true, access = allVisible, stored = relationships) => {
    const relationshipService = {
      findByStorageId: jest.fn().mockResolvedValue(stored),
    };
    const dataStorageService = {
      getByProjectIdAndId: jest.fn().mockResolvedValue({ id: 'storage-1' }),
    };
    const mapper = {
      toDomainDtoList: jest.fn().mockReturnValue([{ id: 'rel-1' }, { id: 'rel-2' }]),
    };
    const userProjectionsFetcherService = {
      fetchRelevantUserProjections: jest.fn().mockResolvedValue([]),
    };
    const accessDecisionService = {
      canAccess: jest.fn().mockResolvedValue(canAccess),
      canAccessMany: jest.fn().mockResolvedValue(new Map(access)),
    };

    const service = new ListRelationshipsByStorageService(
      relationshipService as never,
      dataStorageService as never,
      mapper as never,
      userProjectionsFetcherService as never,
      accessDecisionService as never
    );

    return {
      service,
      relationshipService,
      dataStorageService,
      accessDecisionService,
      mapper,
      userProjectionsFetcherService,
    };
  };

  beforeEach(() => jest.clearAllMocks());

  it('lists relationships when user has SEE access on storage', async () => {
    const { service, relationshipService, accessDecisionService } = createService(true);

    const command = new ListRelationshipsByStorageCommand('storage-1', 'proj-1', 'user-1', [
      'viewer',
    ]);

    const result = await service.run(command);

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      EntityType.STORAGE,
      'storage-1',
      Action.SEE,
      'proj-1'
    );
    expect(relationshipService.findByStorageId).toHaveBeenCalledWith('storage-1', 'proj-1');
    expect(result).toHaveLength(2);
  });

  it('throws ForbiddenException when user lacks SEE on storage', async () => {
    const { service } = createService(false);

    const command = new ListRelationshipsByStorageCommand('storage-1', 'proj-1', 'user-1', []);

    await expect(service.run(command)).rejects.toThrow(ForbiddenException);
  });

  it('throws UnauthorizedException when userId is empty', async () => {
    const { service, accessDecisionService, dataStorageService } = createService(true);

    const command = new ListRelationshipsByStorageCommand('storage-1', 'proj-1', '', []);

    await expect(service.run(command)).rejects.toThrow(UnauthorizedException);
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
    expect(dataStorageService.getByProjectIdAndId).not.toHaveBeenCalled();
  });

  it('performs project-scope check via dataStorageService before the access check', async () => {
    const { service, dataStorageService, accessDecisionService } = createService(true);

    const command = new ListRelationshipsByStorageCommand('storage-1', 'proj-1', 'user-1', [
      'viewer',
    ]);

    await service.run(command);

    expect(dataStorageService.getByProjectIdAndId).toHaveBeenCalledWith('proj-1', 'storage-1');
    const lookupOrder = dataStorageService.getByProjectIdAndId.mock.invocationCallOrder[0];
    const accessOrder = accessDecisionService.canAccess.mock.invocationCallOrder[0];
    expect(lookupOrder).toBeLessThan(accessOrder);
  });

  it('does not call canAccess when the project-scope lookup fails', async () => {
    const { service, dataStorageService, accessDecisionService } = createService(true);
    dataStorageService.getByProjectIdAndId.mockRejectedValueOnce(
      new NotFoundException('not found')
    );

    const command = new ListRelationshipsByStorageCommand('storage-1', 'proj-1', 'user-1', [
      'viewer',
    ]);

    await expect(service.run(command)).rejects.toThrow(NotFoundException);
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
  });

  const listed = async (access: [string, boolean][], stored = relationships) => {
    const { service, mapper, userProjectionsFetcherService } = createService(true, access, stored);

    await service.run(
      new ListRelationshipsByStorageCommand('storage-1', 'proj-1', 'user-1', ['viewer'])
    );

    const mapped = mapper.toDomainDtoList.mock.calls[0][0];
    expect(userProjectionsFetcherService.fetchRelevantUserProjections).toHaveBeenCalledWith(mapped);
    return mapped.map((r: { id: string }) => r.id);
  };

  const closed = (id: string) =>
    allVisible.map(([dm, visible]): [string, boolean] => [dm, dm === id ? false : visible]);

  it('leaves out a relationship whose target Data Mart the member cannot see', async () => {
    expect(await listed(closed('dm-target-2'))).toEqual(['rel-1']);
  });

  it('leaves out a relationship whose source Data Mart the member cannot see', async () => {
    expect(await listed(closed('dm-source-1'))).toEqual(['rel-2']);
  });

  it('lists a relationship of a visible Data Mart with itself', async () => {
    const self = {
      id: 'rel-self',
      sourceDataMart: { id: 'dm-source-1' },
      targetDataMart: { id: 'dm-source-1' },
    };

    expect(await listed(allVisible, [self])).toEqual(['rel-self']);
  });

  it('leaves out a relationship of a Data Mart that has no access decision', async () => {
    expect(await listed(allVisible.filter(([dm]) => dm !== 'dm-target-2'))).toEqual(['rel-1']);
  });
});
