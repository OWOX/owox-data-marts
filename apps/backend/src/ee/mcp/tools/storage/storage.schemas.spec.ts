import { z } from 'zod';
import {
  listStorageResourcesSchema,
  storageConfigurationSchema,
  storageValidationOutputSchema,
} from './storage.schemas';

describe('listStorageResourcesSchema', () => {
  it('accepts credential_id and level locations', () => {
    expect(
      listStorageResourcesSchema.safeParse({
        storage_id: 'storage',
        level: 'locations',
        namespace_id: 'my-project',
        credential_id: 'credential',
      }).success
    ).toBe(true);
  });

  it('refuses credential_id with level resources', () => {
    const result = listStorageResourcesSchema.safeParse({
      storage_id: 'storage',
      level: 'resources',
      namespace_id: 'my-project',
      credential_id: 'credential',
    });
    expect(result.success ? '' : result.error.issues[0].message).toBe(
      'credential_id works only with level namespaces or locations.'
    );
  });

  it('requires namespace_id for locations', () => {
    const result = listStorageResourcesSchema.safeParse({
      storage_id: 'storage',
      level: 'locations',
    });
    expect(result.success ? '' : result.error.issues[0].message).toBe(
      'Supply namespace_id to list resources or locations.'
    );
  });
});

describe('storageConfigurationSchema', () => {
  it.each([undefined, null])('defaults BigQuery location %s to automatic detection', location => {
    expect(storageConfigurationSchema.parse({ projectId: 'my-project', location })).toEqual({
      projectId: 'my-project',
      location: 'AUTODETECT',
    });
  });

  it('preserves an explicit BigQuery location', () => {
    expect(storageConfigurationSchema.parse({ projectId: 'my-project', location: 'EU' })).toEqual({
      projectId: 'my-project',
      location: 'EU',
    });
  });

  it('rejects secret fields when the BigQuery location is null', () => {
    expect(
      storageConfigurationSchema.safeParse({
        projectId: 'my-project',
        location: null,
        password: 'secret',
      }).success
    ).toBe(false);
  });

  it('accepts setting_up as a validation state', () => {
    expect(
      z.object(storageValidationOutputSchema).parse({
        storage_id: 's1',
        valid: false,
        state: 'setting_up',
        message: 'Access is being set up.',
      }).state
    ).toBe('setting_up');
  });

  it('publishes input and normalized output JSON schemas', () => {
    const input = z.toJSONSchema(storageConfigurationSchema, { io: 'input' });
    const output = z.toJSONSchema(storageConfigurationSchema, { io: 'output' });
    expect(input.anyOf?.[0]).toMatchObject({
      properties: {
        location: { type: ['string', 'null'] },
      },
      additionalProperties: false,
    });
    expect(output.anyOf?.[0]).toMatchObject({
      properties: { location: { type: 'string' } },
      additionalProperties: false,
    });
  });
});
