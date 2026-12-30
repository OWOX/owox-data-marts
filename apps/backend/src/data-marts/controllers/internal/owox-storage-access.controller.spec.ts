jest.mock('../../../idp', () => ({
  Auth: () => () => undefined,
  Role: { none: () => 'none' },
}));
jest.mock('../../../idp/facades/idp-projections.facade', () => ({
  IdpProjectionsFacade: jest.fn(),
}));

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as supertest from 'supertest';
import { InternalApiGuard } from '../../../common/guards/internal-api.guard';
import { setupGlobalPipes } from '../../../config/global-pipes.config';
import { GetOwoxStorageAccessCommand } from '../../dto/domain/get-owox-storage-access.command';
import { GetOwoxStorageAccessService } from '../../use-cases/get-owox-storage-access.service';
import { OwoxStorageAccessController } from './owox-storage-access.controller';

describe('OwoxStorageAccessController', () => {
  const useCase = { run: jest.fn() };
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [OwoxStorageAccessController],
      providers: [{ provide: GetOwoxStorageAccessService, useValue: useCase }],
    })
      .overrideGuard(InternalApiGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api');
    setupGlobalPipes(app);
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => jest.resetAllMocks());

  const post = (body: object) =>
    supertest.default(app.getHttpServer()).post('/api/internal/owox-storage-access').send(body);

  it('is protected by InternalApiGuard', () => {
    expect(Reflect.getMetadata('__guards__', OwoxStorageAccessController)).toEqual([
      InternalApiGuard,
    ]);
  });

  it('answers 200 with the access of the given users', async () => {
    const access = { hasOwoxStorage: true, fullAccessUserIds: ['user-1'] };
    useCase.run.mockResolvedValue(access);

    await post({ projectId: 'project-1', userIds: ['user-1', 'user-2'] }).expect(200, access);

    expect(useCase.run).toHaveBeenCalledWith(
      new GetOwoxStorageAccessCommand('project-1', ['user-1', 'user-2'])
    );
  });

  it.each([0, 1000])('accepts %i user ids', async count => {
    const access = { hasOwoxStorage: false, fullAccessUserIds: [] };
    useCase.run.mockResolvedValue(access);

    await post({
      projectId: 'project-1',
      userIds: Array.from({ length: count }, (_, i) => `user-${i}`),
    }).expect(200, access);
  });

  it.each([
    ['no project id', { userIds: [] }],
    ['an empty project id', { projectId: '', userIds: [] }],
    ['a project id that is not a string', { projectId: 1, userIds: [] }],
    ['no user ids', { projectId: 'project-1' }],
    ['user ids that are not an array', { projectId: 'project-1', userIds: 'user-1' }],
    ['an empty user id', { projectId: 'project-1', userIds: [''] }],
    ['a user id that is not a string', { projectId: 'project-1', userIds: [null] }],
    ['1001 user ids', { projectId: 'project-1', userIds: Array(1001).fill('user-1') }],
  ])('rejects %s', async (_, body) => {
    await post(body).expect(400);

    expect(useCase.run).not.toHaveBeenCalled();
  });
});
