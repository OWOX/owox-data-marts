import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { disableConditionalCaching } from '@owox/internal-helpers';
import compression from 'compression';
import { Express, NextFunction, Request, Response, text } from 'express';
import type { AddressInfo } from 'node:net';
import { initializeTransactionalContext, StorageDriver } from 'typeorm-transactional';
import { AppModule } from './app.module';
import { BaseExceptionFilter } from './common/exceptions/base-exception.filter';
import { GlobalExceptionFilter } from './common/exceptions/global-exception.filter';
import { createLogger } from './common/logger/logger.service';
import { DEFAULT_PORT } from './config/constants';
import { setupGlobalPipes } from './config/global-pipes.config';
import { describeListenAddress, resolveListenHost } from './config/listen-host.config';
import { setupBodyParsers } from './config/body-parser.config';
import { runMigrationsIfNeeded } from './config/migrations.config';
import { PROTOCOL_ROUTE_EXCLUSIONS } from './config/protocol-route-exclusions.config';
import { registerPluginCollectionsBodyParser } from './config/plugin-collections-body-parser.config';
import { setupSwagger } from './config/swagger.config';
import { loadEnv } from './load-env';

const logger = createLogger('Bootstrap');
const PATH_PREFIX = 'api';
const SWAGGER_PATH = 'swagger-ui';

export interface BootstrapOptions {
  express: Express;
  /** True when the identity provider gives every request the admin role (IDP_PROVIDER=none). */
  unauthenticated?: boolean;
}

export async function bootstrap(options: BootstrapOptions): Promise<NestExpressApplication> {
  // Load env if not already loaded
  loadEnv();

  // Run migrations if needed
  await runMigrationsIfNeeded();

  initializeTransactionalContext({ storageDriver: StorageDriver.AUTO });
  registerPluginCollectionsBodyParser(options.express);
  options.express.use(`/${PATH_PREFIX}`, (req: Request, res: Response, next: NextFunction) => {
    disableConditionalCaching(req, res);
    next();
  });

  // Create NestJS app with existing Express instance using ExpressAdapter
  const app = await NestFactory.create<NestExpressApplication>(
    AppModule,
    new ExpressAdapter(options.express),
    { logger }
  );

  setupBodyParsers(app);

  app.useLogger(createLogger());
  app.useGlobalFilters(new GlobalExceptionFilter(), new BaseExceptionFilter());
  app.setGlobalPrefix(PATH_PREFIX, { exclude: PROTOCOL_ROUTE_EXCLUSIONS });

  app.use(
    compression({
      filter: (req, res) => {
        // Don't compress if the response is already custom-compressed(e.g., for looker)
        if (res.getHeader('Content-Encoding')) {
          return false;
        }
        return compression.filter(req, res);
      },
    })
  );

  app.use(text({ type: 'application/jwt' }));

  setupGlobalPipes(app);
  setupSwagger(app, SWAGGER_PATH);

  app.enableShutdownHooks();

  // Get ConfigService from the DI container to ensure it has access to all env variables
  const appConfigService = app.get(ConfigService);
  const port = appConfigService.get<number>('PORT') || DEFAULT_PORT;

  const unauthenticated = options.unauthenticated ?? false;
  const host = resolveListenHost(appConfigService.get<string>('HOST'), unauthenticated);
  const server = host ? await app.listen(port, host) : await app.listen(port);
  server.setTimeout(appConfigService.getOrThrow<number>('SERVER_TIMEOUT_MS'));
  server.keepAliveTimeout = appConfigService.getOrThrow<number>('KEEP_ALIVE_TIMEOUT_MS');
  server.headersTimeout = appConfigService.getOrThrow<number>('HEADERS_TIMEOUT_MS');

  const appUrl = await app.getUrl();
  const normalizedUrl = appUrl.replace('[::1]', 'localhost');

  const listenLine = describeListenAddress(server.address() as AddressInfo, unauthenticated);
  if (listenLine.warn) {
    logger.warn(listenLine.message);
  } else {
    logger.log(listenLine.message);
  }
  logger.log(`Application is running on: ${normalizedUrl}`);
  logger.log(`Swagger is available at: ${normalizedUrl}/${PATH_PREFIX}/${SWAGGER_PATH}`);

  return app;
}
