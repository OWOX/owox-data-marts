import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';

jest.mock('../../idp', () => ({
  __esModule: true,
  Auth: () => () => undefined,
  AuthContext: () => () => undefined,
  Role: {
    admin: jest.fn(),
    viewer: jest.fn(),
  },
  Strategy: {
    INTROSPECT: 'introspect',
    PARSE: 'parse',
  },
}));

import { ProjectSettingsMapper } from '../mappers/project-settings.mapper';
import { GetProjectCreditsStatusService } from '../use-cases/get-project-credits-status.service';
import { GetProjectSettingsService } from '../use-cases/get-project-settings.service';
import { UpdateProjectDescriptionService } from '../use-cases/update-project-description.service';
import { ProjectSettingsController } from './project-settings.controller';

describe('ProjectSettingsController OpenAPI', () => {
  let app: INestApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    const providers = [
      GetProjectSettingsService,
      GetProjectCreditsStatusService,
      UpdateProjectDescriptionService,
      ProjectSettingsMapper,
    ].map(provide => ({ provide, useValue: {} }));

    const moduleRef = await Test.createTestingModule({
      controllers: [ProjectSettingsController],
      providers,
    }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api');
    await app.init();

    document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('Test API').setVersion('1.0').build()
    );
  });

  afterAll(async () => {
    await app.close();
  });

  function resolveRef(ref: string): Record<string, any> {
    const schemaName = ref.split('/').at(-1)!;
    return document.components?.schemas?.[schemaName] as Record<string, any>;
  }

  it('documents the get project settings operation and response', () => {
    const operation = document.paths['/api/projects/settings']?.get;

    expect(operation?.summary).toBe('Get project settings');
    expect(operation?.responses['200']).toMatchObject({
      description: 'The current project settings.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectSettingsResponseApiDto' },
        },
      },
    });

    expect(resolveRef('#/components/schemas/ProjectSettingsResponseApiDto')).toMatchObject({
      required: ['description'],
      properties: {
        description: { type: 'string', nullable: true },
      },
    });
  });

  it('documents the credits status operation and response', () => {
    const operation = document.paths['/api/projects/settings/credits-status']?.get;

    expect(operation?.summary).toBe('Get project credits status');
    expect(operation?.responses['200']).toMatchObject({
      description: 'Whether the project is blocked because it used all its credits.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectCreditsStatusResponseApiDto' },
        },
      },
    });

    expect(resolveRef('#/components/schemas/ProjectCreditsStatusResponseApiDto')).toMatchObject({
      required: ['creditsUsedUp'],
      properties: { creditsUsedUp: { type: 'boolean' } },
    });
  });

  it('documents the update project description request and response', () => {
    const operation = document.paths['/api/projects/settings/description']?.put;

    expect(operation?.summary).toBe('Update the project description');
    expect(operation?.responses['200']).toMatchObject({
      description: 'The updated project settings.',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/ProjectSettingsResponseApiDto' },
        },
      },
    });

    const requestBody = operation?.requestBody as Record<string, any>;
    const requestSchema = requestBody.content['application/json'].schema as Record<string, any>;
    expect(resolveRef(requestSchema.$ref)).toMatchObject({
      required: ['description'],
      properties: {
        description: {
          type: 'string',
          nullable: true,
          minLength: 1,
          maxLength: 10_000,
        },
      },
    });
  });
});
