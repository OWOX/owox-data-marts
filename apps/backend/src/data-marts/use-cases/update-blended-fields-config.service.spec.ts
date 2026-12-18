jest.mock('typeorm-transactional', () => ({
  Transactional: () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
    descriptor,
}));

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import { UpdateBlendedFieldsConfigService } from './update-blended-fields-config.service';
import { UpdateBlendedFieldsConfigCommand } from '../dto/domain/update-blended-fields-config.command';
import { EntityType, Action } from '../services/access-decision';

describe('UpdateBlendedFieldsConfigService', () => {
  const dataMart = {
    id: 'dm-1',
    projectId: 'proj-1',
    blendedFieldsConfig: null,
  };

  const createService = (canAccess = true, stored: object | null = null) => {
    const dataMartService = {
      getByIdAndProjectId: jest
        .fn()
        .mockResolvedValue({ ...dataMart, blendedFieldsConfig: stored }),
      save: jest.fn().mockResolvedValue(dataMart),
    };
    const reportDataCacheService = {
      invalidateByDataMartId: jest.fn().mockResolvedValue(undefined),
    };
    const mapper = {
      toDomainDto: jest.fn().mockReturnValue({ id: 'dm-1' }),
    };
    const accessDecisionService = {
      canAccess: jest.fn().mockResolvedValue(canAccess),
    };
    const field = (originalFieldName: string, sourceFieldType: string) => ({
      name: `orders__${originalFieldName}`,
      aliasPath: 'orders',
      originalFieldName,
      sourceFieldType,
      type: sourceFieldType,
    });
    const blendableSchemaService = {
      computeBlendableSchema: jest.fn().mockResolvedValue({
        blendedFields: [field('status', 'STRING'), field('is_paid', 'BOOLEAN')],
      }),
    };
    const service = new UpdateBlendedFieldsConfigService(
      dataMartService as never,
      reportDataCacheService as never,
      mapper as never,
      accessDecisionService as never,
      blendableSchemaService as never
    );

    return {
      service,
      dataMartService,
      reportDataCacheService,
      accessDecisionService,
      blendableSchemaService,
    };
  };
  const configWith = (fields: Record<string, { aggregateFunction: string }>) => ({
    sources: [{ path: 'orders', fields }],
  });
  const commandWith = (config: object) =>
    new UpdateBlendedFieldsConfigCommand('dm-1', 'proj-1', config as never, 'user-1', ['editor']);

  beforeEach(() => jest.clearAllMocks());

  it('should update blended fields config when user has EDIT access', async () => {
    const { service, accessDecisionService } = createService(true);

    const command = new UpdateBlendedFieldsConfigCommand('dm-1', 'proj-1', null, 'user-1', [
      'editor',
    ]);

    await service.run(command);

    expect(accessDecisionService.canAccess).toHaveBeenCalledWith(
      'user-1',
      ['editor'],
      EntityType.DATA_MART,
      'dm-1',
      Action.EDIT,
      'proj-1'
    );
  });

  it('should throw ForbiddenException when user lacks EDIT access', async () => {
    const { service } = createService(false);

    const command = new UpdateBlendedFieldsConfigCommand('dm-1', 'proj-1', null, 'user-1', [
      'viewer',
    ]);

    await expect(service.run(command)).rejects.toThrow(ForbiddenException);
  });

  it('throws UnauthorizedException when userId is empty', async () => {
    const { service, accessDecisionService, dataMartService } = createService(true);

    const command = new UpdateBlendedFieldsConfigCommand('dm-1', 'proj-1', null, '', []);

    await expect(service.run(command)).rejects.toThrow(UnauthorizedException);
    expect(accessDecisionService.canAccess).not.toHaveBeenCalled();
    expect(dataMartService.getByIdAndProjectId).not.toHaveBeenCalled();
  });

  // The read falls back to the type default, so the saved setting would show one function and
  // the report would use another.
  it.each(['BOOL_OR', 'BOOL_AND'])('refuses %s on a field that is not BOOLEAN', async fn => {
    const { service, dataMartService } = createService();

    const error = service.run(commandWith(configWith({ status: { aggregateFunction: fn } })));

    await expect(error).rejects.toBeInstanceOf(BusinessViolationException);
    await expect(error).rejects.toMatchObject({
      code: 'BLENDED_FIELD_FUNCTION_TYPE_INVALID',
      message: expect.stringContaining('`orders.status`'),
    });
    expect(dataMartService.save).not.toHaveBeenCalled();
  });

  it('accepts BOOL_OR on a BOOLEAN field', async () => {
    const { service, dataMartService, blendableSchemaService } = createService();

    await service.run(commandWith(configWith({ is_paid: { aggregateFunction: 'BOOL_OR' } })));

    expect(blendableSchemaService.computeBlendableSchema).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      { userId: 'user-1', roles: ['editor'] },
      expect.objectContaining({
        scope: { columnNames: ['orders__is_paid'], aliasPaths: [] },
      })
    );
    expect(dataMartService.save).toHaveBeenCalled();
  });

  // A field's type can change after the save; the stored setting must not block other changes.
  it('keeps a stored BOOL_OR setting that the request does not change', async () => {
    const stored = configWith({ status: { aggregateFunction: 'BOOL_OR' } });
    const { service, dataMartService, blendableSchemaService } = createService(true, stored);

    await service.run(
      commandWith({
        sources: [{ ...stored.sources[0], alias: 'Orders' }],
      })
    );

    expect(blendableSchemaService.computeBlendableSchema).not.toHaveBeenCalled();
    expect(dataMartService.save).toHaveBeenCalled();
  });
});
