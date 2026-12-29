import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { ResolveJoinPathsService } from './resolve-join-paths.service';
import { ResolveJoinPathsCommand } from '../dto/domain/resolve-join-paths.command';
import { Action, EntityType } from '../services/access-decision';

describe('ResolveJoinPathsService', () => {
  const result = {
    marker: true,
    availableSources: [],
    blendedFields: [],
    hiddenFieldNames: [],
  };

  const createService = (canAccess = true) => {
    const blendableSchemaService = {
      computeBlendableSchema: jest.fn().mockResolvedValue(result),
    };
    const dataMartService = { getByIdAndProjectId: jest.fn().mockResolvedValue({ id: 'dm-1' }) };
    const accessDecisionService = { canAccess: jest.fn().mockResolvedValue(canAccess) };
    const service = new ResolveJoinPathsService(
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
        new ResolveJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], ['a__f0'], ['a'], true)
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
    expect(blendableSchemaService.computeBlendableSchema).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      { userId: 'user-1', roles: ['viewer'] },
      {
        includeDraftTargets: true,
        scope: { columnNames: ['a__f0'], aliasPaths: ['a'] },
        scopeInFullMode: true,
      }
    );
  });

  it('omits the details of a joined Data Mart that the user cannot use', async () => {
    const { service, blendableSchemaService } = createService(true);
    blendableSchemaService.computeBlendableSchema.mockResolvedValue({
      availableSources: [
        { aliasPath: 'orders', depth: 1, isAccessibleForReporting: false, description: 'Closed' },
      ],
      blendedFields: [{ aliasPath: 'orders', name: 'orders__amount', description: 'Closed' }],
      hiddenFieldNames: ['orders__secret'],
    });

    const schema = await service.run(
      new ResolveJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], [], ['orders'])
    );

    expect(JSON.stringify(schema)).not.toMatch(/Closed|secret/);
    expect(schema.blendedFields[0].name).toBe('orders__amount');
  });

  it('throws ForbiddenException when the user lacks SEE', async () => {
    const { service, blendableSchemaService } = createService(false);

    await expect(
      service.run(
        new ResolveJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], ['a__f0'], ['a'], true)
      )
    ).rejects.toThrow(ForbiddenException);
    expect(blendableSchemaService.computeBlendableSchema).not.toHaveBeenCalled();
  });

  it('throws UnauthorizedException without a user', async () => {
    const { service } = createService(true);

    await expect(
      service.run(
        new ResolveJoinPathsCommand('dm-1', 'proj-1', '', ['viewer'], ['a__f0'], ['a'], true)
      )
    ).rejects.toThrow(UnauthorizedException);
  });

  it('marks a full result with joinPathMode full and keeps lazy', async () => {
    const full = createService(true);
    const lazy = createService(true);
    full.blendableSchemaService.computeBlendableSchema.mockResolvedValue({ ...result });
    lazy.blendableSchemaService.computeBlendableSchema.mockResolvedValue({
      ...result,
      joinPathMode: 'lazy',
    });
    const command = new ResolveJoinPathsCommand('dm-1', 'proj-1', 'user-1', ['viewer'], [], []);

    await expect(full.service.run(command)).resolves.toEqual({ ...result, joinPathMode: 'full' });
    await expect(lazy.service.run(command)).resolves.toEqual({ ...result, joinPathMode: 'lazy' });
  });
});
