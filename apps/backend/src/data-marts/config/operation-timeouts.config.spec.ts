import {
  Controller,
  Delete,
  Get,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  Post,
  Put,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import * as supertest from 'supertest';

// Each timeout middleware writes its limit, so the last one that runs on a route sets the header.
jest.mock('../../common/middleware/operation-timeout.middleware', () => ({
  createOperationTimeoutMiddleware:
    (timeoutMs: number) => (_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('x-operation-timeout-ms', String(timeoutMs));
      next();
    },
}));

import { configureOperationTimeouts } from './operation-timeouts.config';

@Controller()
class StubController {
  @Post('plugins/runtime/credentials/:handle/ai/:operation')
  ai(): string {
    return 'ok';
  }

  @Post('plugins/runtime/credentials/:handle/fetch')
  fetch(): string {
    return 'ok';
  }

  @Put('data-marts/:id/schema')
  schema(): string {
    return 'ok';
  }

  @Put('data-destinations/:id')
  updateDestination(): string {
    return 'ok';
  }

  @Post('data-storages')
  createStorage(): string {
    return 'ok';
  }

  @Post('data-storages/owox-storage')
  createOwoxStorage(): string {
    return 'ok';
  }

  @Post('data-storages/:id/owox-storage/restore')
  restoreOwoxStorage(): string {
    return 'ok';
  }

  @Get('data-storages/:id/resources')
  listResources(): string {
    return 'ok';
  }

  @Delete('data-storages/:id')
  deleteStorage(): string {
    return 'ok';
  }

  @Delete('data-storages/:id/owox-storage/tables/:tableName')
  deleteOwoxStorageTable(): string {
    return 'ok';
  }
}

@Module({ controllers: [StubController] })
class StubModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    configureOperationTimeouts(consumer);
  }
}

describe('configureOperationTimeouts', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [StubModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each(['generate', 'embed', 'stream'])(
    'gives a plugin AI %s call 180 seconds',
    async operation => {
      await supertest
        .default(app.getHttpServer())
        .post(`/api/plugins/runtime/credentials/handle-1/ai/${operation}`)
        .expect('x-operation-timeout-ms', '180000');
    }
  );

  it('keeps 30 seconds for a plugin credential fetch', async () => {
    await supertest
      .default(app.getHttpServer())
      .post('/api/plugins/runtime/credentials/handle-1/fetch')
      .expect('x-operation-timeout-ms', '30000');
  });

  it('keeps 180 seconds for the schema save', async () => {
    await supertest
      .default(app.getHttpServer())
      .put('/api/data-marts/data-mart-1/schema')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('gives a Destination save 180 seconds, because it can ask Google about each report', async () => {
    await supertest
      .default(app.getHttpServer())
      .put('/api/data-destinations/destination-1')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('gives the OWOX Storage create 180 seconds', async () => {
    await supertest
      .default(app.getHttpServer())
      .post('/api/data-storages/owox-storage')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('gives the OWOX Storage restore 180 seconds', async () => {
    await supertest
      .default(app.getHttpServer())
      .post('/api/data-storages/storage-1/owox-storage/restore')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('gives a storage delete 180 seconds, because an OWOX Storage waits for Integrated Backend', async () => {
    await supertest
      .default(app.getHttpServer())
      .delete('/api/data-storages/storage-1')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('gives the resources listing 180 seconds', async () => {
    await supertest
      .default(app.getHttpServer())
      .get('/api/data-storages/storage-1/resources')
      .expect('x-operation-timeout-ms', '180000');
  });

  it('keeps 30 seconds for an OWOX Storage table delete', async () => {
    await supertest
      .default(app.getHttpServer())
      .delete('/api/data-storages/storage-1/owox-storage/tables/events')
      .expect('x-operation-timeout-ms', '30000');
  });

  it('keeps 30 seconds for the create of other storages', async () => {
    await supertest
      .default(app.getHttpServer())
      .post('/api/data-storages')
      .expect('x-operation-timeout-ms', '30000');
  });
});
