import { Controller, Get, Post, Param, Body, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { abortOnClose } from '../../common/helpers/abort-on-close.helper';
import { ApiTags } from '@nestjs/swagger';
import { AvailableConnectorService } from '../use-cases/connector/available-connector.service';
import {
  GetAvailableConnectorsSpec,
  GetConnectorSpecificationSpec,
  GetConnectorFieldsSpec,
  PreviewConnectorFieldsSpec,
  PreviewConnectorFieldOptionsSpec,
  ExchangeOAuthCredentialsSpec,
  GetConnectorOAuthStatusSpec,
  GetConnectorOAuthSettingsSpec,
} from './spec/connector.api';
import { ConnectorDefinitionResponseApiDto } from '../dto/presentation/connector-definition-response-api.dto';
import { ConnectorSpecificationResponseApiDto } from '../dto/presentation/connector-specification-response-api.dto';
import { ConnectorFieldsResponseApiDto } from '../dto/presentation/connector-fields-response-api.dto';
import { SpecificationConnectorService } from '../use-cases/connector/specification-connector.service';
import { FieldsConnectorService } from '../use-cases/connector/fields-connector.service';
import { ConnectorMapper } from '../mappers/connector.mapper';
import {
  Auth,
  AuthContext,
  AuthorizationContext,
  RejectApiKeyAuth,
  RejectPluginAuth,
} from '../../idp';
import { Role } from '../../idp/types/role-config.types';
import { ExchangeOAuthCredentialsDto } from '../dto/presentation/exchange-oauth-credentials.dto';
import { ConnectorOAuthCredentialsResponseApiDto } from '../dto/presentation/connector-oauth-credentials-response-api.dto';
import { ConnectorOauthService } from '../services/connector/connector-oauth.service';
import { ConnectorOAuthStatusResponseApiDto } from '../dto/presentation/connector-oauth-credentials-status-response-api.dto';
import { ConnectorOAuthSettingsResponseApiDto } from '../dto/presentation/connector-oauth-settings-response-api.dto';
import { ConnectorFieldsPreviewService } from '../services/connector/connector-fields-preview.service';
import { ConnectorFieldsPreviewRequestApiDto } from '../dto/presentation/connector-fields-preview-request-api.dto';
import { ConnectorFieldOptionsPreviewService } from '../services/connector/connector-field-options-preview.service';
import { ConnectorFieldOptionsPreviewRequestApiDto } from '../dto/presentation/connector-field-options-preview-request-api.dto';
import { ConnectorFieldOptionResponseApiDto } from '../dto/presentation/connector-field-option-response-api.dto';
import { ConnectSourceOAuthCredentialService } from '../use-cases/connect-source-oauth-credential.service';
import { pluginAuthRejected } from '../../idp/decorators/reject-plugin-auth.decorator';

/** The lists this route served to a plugin runtime token before it listed ad accounts. */
const isPluginReadableList = (connectorName: string, field: string) =>
  connectorName === 'GoogleSheets' && (field === 'SpreadsheetId' || field === 'SheetName');

@Controller('connectors')
@ApiTags('Connectors')
export class ConnectorController {
  constructor(
    private readonly availableConnectorService: AvailableConnectorService,
    private readonly specificationConnectorService: SpecificationConnectorService,
    private readonly fieldsConnectorService: FieldsConnectorService,
    private readonly connectorFieldsPreviewService: ConnectorFieldsPreviewService,
    private readonly connectorFieldOptionsPreviewService: ConnectorFieldOptionsPreviewService,
    private readonly mapper: ConnectorMapper,
    private readonly connectorOauthService: ConnectorOauthService,
    private readonly connectSourceOAuthCredentialService: ConnectSourceOAuthCredentialService
  ) {}

  @Auth(Role.none())
  @Get()
  @GetAvailableConnectorsSpec()
  async getAvailableConnectors(): Promise<ConnectorDefinitionResponseApiDto[]> {
    const connectors = await this.availableConnectorService.run();
    return this.mapper.toDefinitionResponseList(connectors);
  }

  @Auth(Role.none())
  @Get(':connectorName/specification')
  @GetConnectorSpecificationSpec()
  async getConnectorSpecification(
    @Param('connectorName') connectorName: string
  ): Promise<ConnectorSpecificationResponseApiDto[]> {
    const specification = await this.specificationConnectorService.run(connectorName);
    return this.mapper.toSpecificationResponse(specification);
  }

  @Auth(Role.none())
  @Get(':connectorName/fields')
  @GetConnectorFieldsSpec()
  async getConnectorFields(
    @Param('connectorName') connectorName: string
  ): Promise<ConnectorFieldsResponseApiDto[]> {
    const fields = await this.fieldsConnectorService.run(connectorName);
    return this.mapper.toFieldsResponse(fields);
  }

  @Auth(Role.editor())
  @Post(':connectorName/fields/preview')
  @PreviewConnectorFieldsSpec()
  async previewConnectorFields(
    @AuthContext() context: AuthorizationContext,
    @Param('connectorName') connectorName: string,
    @Body() body: ConnectorFieldsPreviewRequestApiDto
  ): Promise<ConnectorFieldsResponseApiDto[]> {
    const fields = await this.connectorFieldsPreviewService.run(
      context,
      connectorName,
      body.configuration ?? {},
      body.dataMartId
    );
    return this.mapper.toFieldsResponse(fields);
  }

  @Auth(Role.editor())
  @Post(':connectorName/options/preview')
  @PreviewConnectorFieldOptionsSpec()
  async previewConnectorFieldOptions(
    @AuthContext() context: AuthorizationContext,
    @Param('connectorName') connectorName: string,
    @Body() body: ConnectorFieldOptionsPreviewRequestApiDto,
    @Res({ passthrough: true }) response: Response
  ): Promise<ConnectorFieldOptionResponseApiDto[]> {
    // The Data Explorer plugin reads the Google Sheets lists; the lists of ad accounts stay closed to a plugin.
    if (context.authFlow === 'plugin' && !isPluginReadableList(connectorName, body.field)) {
      throw pluginAuthRejected();
    }
    // A dropped request stops the list; a list that holds the rotation lease runs to its end.
    const signal = abortOnClose(response);
    const { options, truncated } = await this.connectorFieldOptionsPreviewService.run(
      context,
      connectorName,
      body.field,
      body.configuration ?? {},
      body.dataMartId,
      body.version,
      signal
    );
    if (truncated) response.setHeader('X-Options-Truncated', 'true');
    return this.mapper.toFieldOptionsResponse(options);
  }

  @Auth(Role.viewer())
  @RejectApiKeyAuth()
  @RejectPluginAuth()
  @Get(':connectorName/oauth/settings')
  @GetConnectorOAuthSettingsSpec()
  async getConnectorOAuthSettings(
    @Param('connectorName') connectorName: string,
    @Query('path') path: string
  ): Promise<ConnectorOAuthSettingsResponseApiDto> {
    const settings = await this.connectorOauthService.getOAuthSettings(connectorName, path);
    return this.mapper.toSettingsResponse(settings);
  }

  @Auth(Role.viewer())
  @RejectApiKeyAuth()
  @RejectPluginAuth()
  @Post(':connectorName/oauth/exchange')
  @ExchangeOAuthCredentialsSpec()
  async handleOAuthCallback(
    @AuthContext() context: AuthorizationContext,
    @Param('connectorName') connectorName: string,
    @Body() body: ExchangeOAuthCredentialsDto
  ): Promise<ConnectorOAuthCredentialsResponseApiDto> {
    const result = await this.connectSourceOAuthCredentialService.run(context, connectorName, body);
    return this.mapper.toCredentialsResponse(result);
  }

  @Auth(Role.viewer())
  @RejectApiKeyAuth()
  @RejectPluginAuth()
  @Get(':connectorName/oauth/status/:credentialId')
  @GetConnectorOAuthStatusSpec()
  async getConnectorOAuthStatus(
    @AuthContext() context: AuthorizationContext,
    @Param('connectorName') connectorName: string,
    @Param('credentialId') credentialId: string
  ): Promise<ConnectorOAuthStatusResponseApiDto> {
    const status = await this.connectorOauthService.getCredentialStatus(
      connectorName,
      credentialId,
      context
    );
    return this.mapper.toStatusResponse(status);
  }
}
