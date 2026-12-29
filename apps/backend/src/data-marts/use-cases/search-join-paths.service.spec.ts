import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { SearchJoinPathsService } from './search-join-paths.service';
import { SearchJoinPathsCommand } from '../dto/domain/search-join-paths.command';
import { Action, EntityType } from '../services/access-decision';

describe('SearchJoinPathsService', () => {
  const result = { hits: [], nextCursor: 'next' };

  const createService = (canAccess = true) => {
    const blendableSchemaService = {
      searchJoinPaths: jest.fn().mockResolvedValue(result),
    };
    const dataMartService = { getByIdAndProjectId: jest.fn().mockResolvedValue({ id: 'dm-1' }) };
    const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(canAccess) };
    const service = new SearchJoinPathsService(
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
        new SearchJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], 'cost', 'cur', 5, true)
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
    expect(blendableSchemaService.searchJoinPaths).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      { userId: 'user-1', roles: ['viewer'] },
      { query: 'cost', cursor: 'cur', limit: 5, includeDraftTargets: true }
    );
  });

  it('omits the details of a joined Data Mart that the user cannot use', async () => {
    const { service, blendableSchemaService } = createService(true);
    blendableSchemaService.searchJoinPaths.mockResolvedValue({
      hits: [
        {
          source: {
            aliasPath: 'orders',
            depth: 1,
            isAccessibleForReporting: false,
            description: 'Closed',
          },
          fields: [{ aliasPath: 'orders', name: 'orders__amount', description: 'Closed' }],
        },
      ],
      nextCursor: null,
    });

    const page = await service.run(
      new SearchJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], 'amount')
    );

    expect(JSON.stringify(page)).not.toContain('Closed');
    expect(page.hits[0].fields[0].name).toBe('orders__amount');
  });

  it('throws ForbiddenException when the user lacks SEE', async () => {
    const { service, blendableSchemaService } = createService(false);

    await expect(
      service.run(
        new SearchJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], 'cost', 'cur', 5, true)
      )
    ).rejects.toThrow(ForbiddenException);
    expect(blendableSchemaService.searchJoinPaths).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException without a user', async () => {
    const { service } = createService(true);

    await expect(
      service.run(
        new SearchJoinPathsCommand('dm-1', 'proj-1', '', ['viewer'], 'cost', 'cur', 5, true)
      )
    ).rejects.toThrow(UnauthorizedException);
  });
});
