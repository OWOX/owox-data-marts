import {
  BadGatewayException,
  BadRequestException,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import {
  ConnectorFieldOptions,
  normalizeFieldOptionsResult,
} from '../../connector-types/connector-field-options';
import type { ConnectorSpecification } from '../../connector-types/connector-specification';
import type { ConnectorDefinition } from '../../dto/schemas/data-mart-table-definitions/connector-definition.schema';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { AuthorizationContext } from '../../../idp';
import { DataMartService } from '../data-mart.service';
import {
  ConnectorPreviewCredentialsService,
  type PreviewCredentialConfig,
} from './connector-preview-credentials.service';
import { ConnectorDefinitionService } from './connector-definition.service';
import { ConnectorTestService } from './connector-test.service';
import { ConnectorService } from './connector.service';
import {
  connectorSourceImplements,
  createConnectorPreviewSource,
  mapConnectorPreviewError,
  withConnectorPreviewTimeout,
} from './connector-preview-support';

const DYNAMIC_OPTIONS_ATTRIBUTE = 'DYNAMIC_OPTIONS';

const PREVIEW_ERROR_MESSAGES = {
  timeout: 'Connector field options preview timed out',
  unexpected: 'Unable to preview connector field options',
  unexpectedLog: 'Unexpected connector field options preview failure',
};

const INVALID_OPTION_LIST = 'The connector returned an option list that is not valid.';

export interface ConnectorFieldOptionsPreview {
  options: ConnectorFieldOptions;
  truncated: boolean;
}

/**
 * Resolves the allowed values of a configuration field declared with the
 * DYNAMIC_OPTIONS attribute (for example the sheet tabs of a spreadsheet).
 *
 * Unlike the fields preview, the whole configuration is not validated up
 * front: the caller is still filling the form, so only the fields the source
 * needs for this lookup are expected to be present. Sources must therefore not
 * rely on validation side effects (defaults, required checks) in
 * `fetchFieldOptions` and report what is missing as a configuration error.
 */
@Injectable()
export class ConnectorFieldOptionsPreviewService {
  private readonly logger = new Logger(ConnectorFieldOptionsPreviewService.name);

  constructor(
    private readonly previewCredentials: ConnectorPreviewCredentialsService,
    private readonly connectorService: ConnectorService,
    private readonly connectorDefinitionService: ConnectorDefinitionService,
    private readonly connectorTestService: ConnectorTestService,
    private readonly dataMartService: DataMartService
  ) {}

  /** A custom connector lists in a test process; a bundled one lists in this process. */
  async run(
    context: AuthorizationContext,
    connectorName: string,
    field: string,
    configuration: Record<string, unknown>,
    dataMartId?: string,
    version?: number,
    signal?: AbortSignal
  ): Promise<ConnectorFieldOptionsPreview> {
    // An empty field puts the test process into a normal run.
    if (!field) throw new BadRequestException('Send the name of the field to list.');
    const manifest = connectorSourceImplements(connectorName, 'fetchFieldOptions')
      ? undefined
      : await this.resolveCustomManifest(context.projectId, connectorName, dataMartId, version);
    this.assertFieldDeclaresDynamicOptions(
      manifest
        ? this.connectorService.getSpecificationFromManifest(manifest)
        : await this.connectorService.getConnectorSpecification(connectorName),
      field
    );

    try {
      return await this.previewCredentials.inject(
        { connectorName, config: configuration, context, dataMartId, manifest },
        preview =>
          this.mapListErrors(() =>
            manifest
              ? this.listInTestProcess(context.projectId, manifest, field, preview, signal)
              : this.listInProcess(connectorName, field, preview)
          )
      );
    } catch (error) {
      // The list maps its own failures to HTTP errors, so only a Credential failure is left here.
      if (error instanceof HttpException || error instanceof BusinessViolationException) {
        throw error;
      }
      this.logger.error(
        `Failed to resolve credentials for ${connectorName} field options preview`,
        error
      );
      throw new InternalServerErrorException(
        'Unable to resolve credentials for field options preview'
      );
    }
  }

  /** The manifest a run would use: the given version, else the bound Data Mart's, else the active one. */
  private async resolveCustomManifest(
    projectId: string,
    connectorName: string,
    dataMartId: string | undefined,
    version: number | undefined
  ): Promise<Record<string, unknown>> {
    const manifest = await this.connectorDefinitionService.tryResolveManifest(
      projectId,
      connectorName,
      await this.resolveVersion(projectId, connectorName, dataMartId, version)
    );
    if (!manifest) {
      throw new BadRequestException(
        `Connector '${connectorName}' does not support dynamic field options`
      );
    }
    return manifest;
  }

  /** The version a list reads: the given one, else the bound Data Mart's pin, else none (the active one). */
  async resolveVersion(
    projectId: string,
    connectorName: string,
    dataMartId: string | undefined,
    version: number | undefined
  ): Promise<number | undefined> {
    if (version !== undefined || !dataMartId) return version;
    const [dataMart] = await this.dataMartService.findByIdsAndProjectIdForSourceLookup(
      [dataMartId],
      projectId
    );
    const source = (dataMart?.definition as ConnectorDefinition | undefined)?.connector?.source;
    return source?.name === connectorName ? source.version : undefined;
  }

  private async mapListErrors(
    list: () => Promise<ConnectorFieldOptionsPreview>
  ): Promise<ConnectorFieldOptionsPreview> {
    try {
      return await list();
    } catch (error) {
      // A limit or a busy lease keeps its code, so the client can try again.
      if (error instanceof BusinessViolationException) throw error;
      throw mapConnectorPreviewError(error, this.logger, PREVIEW_ERROR_MESSAGES);
    }
  }

  private async listInTestProcess(
    projectId: string,
    manifest: Record<string, unknown>,
    field: string,
    { config, credential }: PreviewCredentialConfig,
    signal: AbortSignal | undefined
  ): Promise<ConnectorFieldOptionsPreview> {
    const { options, truncated } = await this.connectorTestService.runFieldOptions({
      projectId,
      manifest,
      field,
      configuration: config,
      credential,
      signal,
    });
    return { options, truncated };
  }

  private async listInProcess(
    connectorName: string,
    field: string,
    { config, onRotated }: PreviewCredentialConfig
  ): Promise<ConnectorFieldOptionsPreview> {
    const source = createConnectorPreviewSource(connectorName, config, this.logger, onRotated);
    // The full run budget of retries can pass the preview timeout before the provider's message comes.
    source.shortRetries = true;
    const raw = await withConnectorPreviewTimeout(
      signal => source.fetchFieldOptions(field, signal),
      PREVIEW_ERROR_MESSAGES.timeout
    );
    let result: ConnectorFieldOptionsPreview;
    try {
      result = normalizeFieldOptionsResult(raw);
    } catch {
      throw new BadGatewayException(INVALID_OPTION_LIST);
    }
    this.warnAboutDroppedLinks(connectorName, field, raw, result.options);
    return result;
  }

  /**
   * The schema drops an option link that is not an https URL, and the web then falls back
   * silently, so the dropped links are logged to make such a connector bug visible.
   */
  private warnAboutDroppedLinks(
    connectorName: string,
    field: string,
    raw: unknown,
    parsed: ConnectorFieldOptions
  ): void {
    const rawOptions = Array.isArray(raw) ? raw : (raw as { options?: unknown } | null)?.options;
    if (!Array.isArray(rawOptions)) return;
    const dropped = parsed.filter(
      (option, index) =>
        option.url === undefined &&
        (rawOptions[index] as { url?: unknown } | null | undefined)?.url !== undefined
    ).length;
    if (dropped > 0) {
      this.logger.warn(
        `Connector '${connectorName}' returned ${dropped} '${field}' option link(s) that are not https URLs; they were dropped`
      );
    }
  }

  /**
   * The specification is the contract: a field is eligible only when the
   * connector declares it with DYNAMIC_OPTIONS, regardless of what the source
   * method would accept.
   */
  private assertFieldDeclaresDynamicOptions(
    specification: ConnectorSpecification,
    field: string
  ): void {
    const item = specification.find(candidate => candidate.name === field);

    if (!item?.attributes?.includes(DYNAMIC_OPTIONS_ATTRIBUTE)) {
      throw new BadRequestException(`Field '${field}' does not provide dynamic options`);
    }
  }
}
