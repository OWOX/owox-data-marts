import { GetBucketLocationCommand, S3Client } from '@aws-sdk/client-s3';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { DataStorage } from '../../../entities/data-storage.entity';
import {
  AthenaStorageResourceBrowser,
  bucketRegion,
} from './athena-storage-resource-browser.service';

describe('bucketRegion', () => {
  it.each([
    [undefined, 'us-east-1'],
    [null, 'us-east-1'],
    ['', 'us-east-1'],
    ['EU', 'eu-west-1'],
    ['eu-north-1', 'eu-north-1'],
  ])('bucketRegion(%p) is %p', (input, expected) => {
    expect(bucketRegion(input)).toBe(expected);
  });
});

describe('AthenaStorageResourceBrowser', () => {
  const storage = { id: 'storage' } as DataStorage;
  const keys = { accessKeyId: 'AKIA', secretAccessKey: 's' };
  let sent: unknown[];
  let clients: S3Client[];
  let resolver: { resolve: jest.Mock };
  let browser: AthenaStorageResourceBrowser;

  beforeEach(() => {
    sent = [];
    clients = [];
    jest.spyOn(S3Client.prototype, 'send').mockImplementation(async function (
      this: S3Client,
      command: unknown
    ) {
      clients.push(this);
      sent.push(command);
      return { LocationConstraint: 'eu-west-1' };
    });
    resolver = { resolve: jest.fn().mockResolvedValue(keys) };
    browser = new AthenaStorageResourceBrowser(resolver as never);
  });

  afterEach(() => jest.restoreAllMocks());

  it('asks S3 for the bucket of an Output Bucket with a folder, with the given Credential', async () => {
    await expect(browser.listLocations(storage, 'results/uploads/', keys)).resolves.toEqual({
      locations: [],
      suggestedLocation: 'eu-west-1',
    });

    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(GetBucketLocationCommand);
    expect((sent[0] as GetBucketLocationCommand).input).toEqual({ Bucket: 'results' });
    expect(resolver.resolve).not.toHaveBeenCalled();
  });

  it('follows the S3 redirect of a bucket in an opt-in Region', async () => {
    await browser.listLocations(storage, 'results', keys);

    expect(clients).toHaveLength(1);
    await expect(Promise.resolve(clients[0].config.followRegionRedirects)).resolves.toBe(true);
  });

  it('uses the saved key when no Credential is given', async () => {
    await expect(browser.listLocations(storage, 'results')).resolves.toEqual({
      locations: [],
      suggestedLocation: 'eu-west-1',
    });
    expect(resolver.resolve).toHaveBeenCalledWith(storage);
  });

  it('destroys its client after an answer', async () => {
    const destroy = jest.spyOn(S3Client.prototype, 'destroy');
    await browser.listLocations(storage, 'results', keys);
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('destroys its client after a failure', async () => {
    jest.spyOn(S3Client.prototype, 'send').mockRejectedValue(new Error('AccessDenied'));
    const destroy = jest.spyOn(S3Client.prototype, 'destroy');
    await expect(browser.listLocations(storage, 'results', keys)).rejects.toThrow('AccessDenied');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('hides the AWS identity of the key when S3 denies access', async () => {
    jest
      .spyOn(S3Client.prototype, 'send')
      .mockRejectedValue(
        Object.assign(
          new Error(
            'User: arn:aws:iam::123456789012:user/alice is not authorized to perform: s3:GetBucketLocation'
          ),
          { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } }
        )
      );

    const error = await browser.listLocations(storage, 'results', keys).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as Error).message).toBe(
      'The storage credentials do not have permission to list resources.'
    );
  });

  it('gives up after 30 seconds and still destroys its client', async () => {
    jest.useFakeTimers();
    try {
      jest.spyOn(S3Client.prototype, 'send').mockReturnValue(new Promise(() => undefined) as never);
      const destroy = jest.spyOn(S3Client.prototype, 'destroy');
      const result = expect(browser.listLocations(storage, 'results', keys)).rejects.toThrow(
        'Timed out after 30000ms: S3 GetBucketLocation'
      );
      await jest.advanceTimersByTimeAsync(30_000);
      await result;
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses credentials that are not AWS keys', async () => {
    resolver.resolve.mockResolvedValue({});

    await expect(browser.listLocations(storage, 'results')).rejects.toThrow(
      new BadRequestException('Athena credentials are not properly configured')
    );
    expect(sent).toHaveLength(0);
  });
});
