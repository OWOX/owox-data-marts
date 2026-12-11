import { GetBucketLocationCommand, S3Client } from '@aws-sdk/client-s3';
import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { DataStorage } from '../../../entities/data-storage.entity';
import { isAthenaCredentials } from '../../data-storage-credentials.guards';
import type { DataStorageCredentials } from '../../data-storage-credentials.type';
import { DataStorageCredentialsResolver } from '../../data-storage-credentials-resolver.service';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import type {
  IStorageResourceBrowserProvider,
  StorageLocationSummary,
} from '../../interfaces/storage-resource-browser.interface';
import { raceWithTimeout } from '../../../../common/utils/promise.util';
import { athenaOutputLocation } from '../utils/athena-output-location.util';

// S3 reports the classic us-east-1 as an empty constraint and the old eu-west-1 as `EU`.
export function bucketRegion(locationConstraint: string | null | undefined): string {
  if (!locationConstraint) return 'us-east-1';
  return locationConstraint === 'EU' ? 'eu-west-1' : locationConstraint;
}

@Injectable()
export class AthenaStorageResourceBrowser implements IStorageResourceBrowserProvider {
  readonly type = DataStorageType.AWS_ATHENA;

  constructor(private readonly credentialsResolver: DataStorageCredentialsResolver) {}

  async listLocations(
    storage: DataStorage,
    namespaceId: string,
    givenCredentials?: DataStorageCredentials
  ): Promise<StorageLocationSummary> {
    const credentials = givenCredentials ?? (await this.credentialsResolver.resolve(storage));
    if (!isAthenaCredentials(credentials)) {
      throw new BadRequestException('Athena credentials are not properly configured');
    }
    // The Output Bucket may carry a folder; S3 wants the bucket name alone.
    const { bucket } = athenaOutputLocation(namespaceId, '');
    // GetBucketLocation works from any Region, so the client Region does not matter.
    const client = new S3Client({
      region: 'us-east-1',
      // A bucket in an opt-in Region answers with a redirect to its own Region.
      followRegionRedirects: true,
      credentials: {
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        sessionToken: credentials.sessionToken,
      },
    });
    try {
      const { LocationConstraint } = await raceWithTimeout(
        client.send(new GetBucketLocationCommand({ Bucket: bucket })),
        30_000,
        'S3 GetBucketLocation'
      );
      return { locations: [], suggestedLocation: bucketRegion(LocationConstraint) };
    } catch (error) {
      // An S3 denial can name the IAM user and the account of a key the member cannot see.
      if (
        (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 403
      ) {
        throw new ForbiddenException(
          'The storage credentials do not have permission to list resources.'
        );
      }
      throw error;
    } finally {
      client.destroy();
    }
  }
}
