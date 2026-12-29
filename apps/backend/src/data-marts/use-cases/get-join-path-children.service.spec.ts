import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { GetJoinPathChildrenService } from './get-join-path-children.service';
import { GetJoinPathChildrenCommand } from '../dto/domain/get-join-path-children.command';
import { Action, EntityType } from '../services/access-decision';

describe('GetJoinPathChildrenService', () => {
  const result = {
    marker: true,
    availableSources: [],
    blendedFields: [],
    hiddenFieldNames: [],
  };

  const createService = (canAccess = true) => {
    const blendableSchemaService = {
      getJoinPathChildren: jest.fn().mockResolvedValue(result),
    };
    const dataMartService = { getByIdAndProjectId: jest.fn().mockResolvedValue({ id: 'dm-1' }) };
    const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(canAccess) };
    const service = new GetJoinPathChildrenService(
      blendableSchemaService as never,
      dataMartService as never,
      accessDecisionService as never
    );
    return { service, blendableSchemaService, accessDecisionService };
  };

  it('passes its options to the service when the user can see the Data Mart', async () => {
    const { service, blendableSchemaService, accessDecisionService } = createService(true);

    await expect(
      service.run(
        new GetJoinPathChildrenCommand('dm-1', 'proj-1', 'user-1', ['viewer'], 'a.b', true)
      )
    ).resolves.toEqual(expect.objectContaining(result));

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['viewer'],
      EntityType.DATA_MART,
      'dm-1',
      Action.SEE,
      'proj-1'
    );
    expect(blendableSchemaService.getJoinPathChildren).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      { userId: 'user-1', roles: ['viewer'] },
      { path: 'a.b', includeDraftTargets: true }
    );
  });

  it('omits the details of a joined Data Mart that the user cannot use', async () => {
    const { service, blendableSchemaService } = createService(true);
    blendableSchemaService.getJoinPathChildren.mockResolvedValue({
      availableSources: [
        { aliasPath: 'orders', depth: 1, isAccessibleForReporting: false, description: 'Closed' },
      ],
      blendedFields: [{ aliasPath: 'orders', name: 'orders__amount', description: 'Closed' }],
      hiddenFieldNames: ['orders__secret'],
    });

    const level = await service.run(
      new GetJoinPathChildrenCommand('dm-1', 'proj-1', 'user-1', ['viewer'], '')
    );

    expect(JSON.stringify(level)).not.toMatch(/Closed|secret/);
    expect(level.blendedFields[0].name).toBe('orders__amount');
  });

  it('throws ForbiddenException when the user lacks SEE', async () => {
    const { service, blendableSchemaService } = createService(false);

    await expect(
      service.run(
        new GetJoinPathChildrenCommand('dm-1', 'proj-1', 'user-1', ['viewer'], 'a.b', true)
      )
    ).rejects.toThrow(ForbiddenException);
    expect(blendableSchemaService.getJoinPathChildren).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException without a user', async () => {
    const { service } = createService(true);

    await expect(
      service.run(new GetJoinPathChildrenCommand('dm-1', 'proj-1', '', ['viewer'], 'a.b', true))
    ).rejects.toThrow(UnauthorizedException);
  });
});
