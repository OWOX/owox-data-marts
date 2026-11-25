import { ApiProperty } from '@nestjs/swagger';
import { DataMartDefinitionType } from '../../enums/data-mart-definition-type.enum';
import { DataMartDefinition } from '../schemas/data-mart-table-definitions/data-mart-definition';
import { DataMartStatus } from '../../enums/data-mart-status.enum';
import { UserProjection } from '../schemas/user-projection.schema';
import { UserProjectionDto } from '../../../idp/dto/domain/user-projection.dto';
import { DataStorageResponseApiDto } from './data-storage-response-api.dto';
import { DataMartSchema } from '../../data-storage-types/data-mart-schema.type';
import { ConnectorState as ConnectorStateData } from '../../connector-types/interfaces/connector-state';
import { ConnectorStateResponseApiDto } from './connector-state-response-api.dto';
import { BlendedFieldsConfig } from '../schemas/blended-fields-config.schema';
import { ContextSummary } from '../../utils/extract-context-summaries';
import { ContextSummaryApiDto } from './context-summary-api.dto';
import { DataMartDataLastUpdatedResponseApiDto } from './data-mart-data-last-updated-response-api.dto';
import { DataMartSourceCredentialApiDto } from './data-mart-source-credential-api.dto';
import {
  DATA_MART_ICON_API_DESCRIPTION,
  type DataMartIconValue,
} from '../../enums/data-mart-icon.enum';

export class DataMartResponseApiDto {
  @ApiProperty({ example: '9cabc24e-1234-4a5a-8b12-abcdef123456' })
  id: string;

  @ApiProperty({ example: 'First Data Mart' })
  title: string;

  @ApiProperty({ enum: DataMartStatus, example: DataMartStatus.DRAFT })
  status: DataMartStatus;

  @ApiProperty()
  storage: DataStorageResponseApiDto;

  @ApiProperty({ enum: DataMartDefinitionType, example: DataMartDefinitionType.SQL })
  definitionType?: DataMartDefinitionType;

  @ApiProperty({
    description:
      'A connector configuration item bound to a Credential carries its `_credential_id` and no key values.',
  })
  definition?: DataMartDefinition;

  @ApiProperty({
    type: [DataMartSourceCredentialApiDto],
    required: false,
    description:
      'The Credential of each bound connector configuration, as the member sees it. A configuration whose Credential was deleted is listed as restricted with state deleted, and one whose connector is no longer installed with state unavailable.',
  })
  sourceCredentials?: DataMartSourceCredentialApiDto[];

  @ApiProperty()
  description?: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'purchases',
    description: `User-picked icon: ${DATA_MART_ICON_API_DESCRIPTION} null means the default icon.`,
  })
  icon: DataMartIconValue | null;

  @ApiProperty({
    description:
      'Each calculated field carries its effective calculated.level. A calculated metric also carries calculated.rollupAggregations: the functions that combine its computed values. A calculated metric accepts no aggregation in a query.',
  })
  schema?: DataMartSchema;

  @ApiProperty({ required: false, type: ConnectorStateResponseApiDto })
  connectorState?: ConnectorStateData;

  @ApiProperty({ example: 1 })
  triggersCount: number;

  @ApiProperty({ example: 2 })
  reportsCount: number;

  @ApiProperty()
  createdByUser: UserProjection | null;

  @ApiProperty({ type: [UserProjectionDto] })
  businessOwnerUsers: UserProjection[];

  @ApiProperty({ type: [UserProjectionDto] })
  technicalOwnerUsers: UserProjection[];

  @ApiProperty({ required: false, nullable: true })
  blendedFieldsConfig?: BlendedFieldsConfig | null;

  @ApiProperty({ example: '2024-01-01T12:00:00.000Z' })
  createdAt: Date;

  @ApiProperty({ example: '2024-01-02T15:30:00.000Z' })
  modifiedAt: Date;

  @ApiProperty({ example: true })
  availableForReporting?: boolean;

  @ApiProperty({ example: true })
  availableForMaintenance?: boolean;

  @ApiProperty({ type: [ContextSummaryApiDto] })
  contexts: ContextSummary[];

  @ApiProperty({
    type: DataMartDataLastUpdatedResponseApiDto,
    nullable: true,
    description:
      'Last-known Data Last Updated snapshot for this DataMart, refreshed on user demand. Null when never computed.',
  })
  dataLastUpdated: DataMartDataLastUpdatedResponseApiDto | null;
}
