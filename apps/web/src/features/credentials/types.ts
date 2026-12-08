import type { UserProjectionDto } from '../../shared/types/api';
import type { ContextSummary } from '../contexts/types/context.types';

export type CredentialValidationState = 'unknown' | 'verified' | 'rejected';

export type CredentialCategory =
  | 'google'
  | 'aws'
  | 'snowflake'
  | 'databricks'
  | 'ai'
  | 'ads'
  | 'social'
  | 'ecommerce'
  | 'currencies'
  | 'custom-connectors'
  | 'other';

export type CredentialIcon =
  | 'google'
  | 'aws'
  | 'snowflake'
  | 'databricks'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'openrouter'
  | 'google-cloud'
  | 'google-sheets'
  | 'google-chat'
  | 'github';

export interface CredentialDefinitionField {
  key: string;
  label: string;
  input: 'text' | 'password' | 'multiline';
  secret: boolean;
  required: boolean;
  identity: boolean;
}

/** A field of a custom connector Credential, named as the manifest parameter it fills. */
export interface CustomConnectorFieldSpec {
  key: string;
  label: string;
  secret: boolean;
  /** False for an optional key parameter of a prefill; a saved or typed field is required. */
  required?: boolean;
}

export type CredentialDefinitionAuth =
  | { type: 'header' | 'google-service-account' | 'custom-connector' }
  | { type: 'fields'; fields: CredentialDefinitionField[] }
  | { type: 'oauth'; provider: 'google'; client?: 'storage' | 'destination' };

export interface CredentialDefinition {
  id: string;
  source: 'builtin' | 'external';
  displayName: string;
  description: string;
  /** Optional while a newer web build can still talk to an older backend during rollout. */
  documentationUrl?: string | null;
  /** Empty for `fields` definitions. */
  secretLabel: string;
  /** Optional while a newer web build can still talk to an older backend during rollout. */
  category?: CredentialCategory;
  /** Icon key of a Storage provider; null or missing falls back to a generic key icon. */
  icon?: CredentialIcon | null;
  /** Storage types that accept this definition. */
  storageTypes?: string[];
  /** Destination types that accept this definition. */
  destinationTypes?: string[];
  /** Connectors this definition serves; optional while a newer web build talks to an older backend. */
  connectors?: string[];
  origins: string[];
  supportsAi: boolean;
  ai: {
    adapter: 'openai' | 'anthropic' | 'google' | 'openrouter' | 'openai-compatible';
    baseUrl: string;
    models?: {
      language: { id: string; name: string }[];
      embedding: { id: string; name: string }[];
      /** Optional because an older backend does not send it. */
      decision?: { id: string; name: string }[];
    };
    recommended?: Partial<Record<'fast' | 'reasoning' | 'embedding' | 'decision', string>>;
  } | null;
  compatibilityLine: string | null;
  /** Optional while a newer web build can still talk to an older backend during rollout. */
  auth?: CredentialDefinitionAuth;
}

export type CredentialState =
  | 'ready'
  | 'disabled'
  | 'not-configured'
  | 'reconnect-required'
  | 'reauthorize-required'
  // Only a Data Mart configuration whose Credential was deleted; Storages and Destinations never report it.
  | 'deleted'
  | 'unavailable';

/** The Credential a Storage or Destination uses, as the member sees it. */
export type CredentialSummary =
  | {
      access: 'visible';
      id: string;
      title: string;
      definitionId: string;
      providerName: string;
      identity: string | null;
      state: CredentialState;
    }
  | { access: 'restricted'; state: CredentialState }
  // No Credential yet: the consumer runs on its own key until you select a Credential.
  | { access: 'pending'; state: 'ready' };

/** Non-secret facts from a stored Google service account key. */
export interface CredentialPublicMetadata {
  clientEmail: string;
  projectId: string;
  privateKeyId: string;
}

/** Non-secret fields of a `fields` Credential. */
export interface CredentialFieldsMetadata {
  fields: Record<string, string>;
  /** The Google account a Source OAuth Credential is signed in with. */
  connection?: {
    account: { id: string; name: string | null; email: string | null } | null;
    expiresAt: string | null;
  };
}

/** The connected Google account of an `oauth` Credential. */
export interface CredentialOAuthMetadata {
  account: { email: string; name: string | null; picture: string | null };
  scopes: string[];
}

/** Hosts and field list of a custom connector Credential, fixed once it is created. */
export interface CredentialCustomConnectorMetadata extends CredentialFieldsMetadata {
  hosts: string[];
  fieldList: CustomConnectorFieldSpec[];
}

export type CredentialPublicMetadataValue =
  | CredentialPublicMetadata
  | CredentialFieldsMetadata
  | CredentialOAuthMetadata
  | CredentialCustomConnectorMetadata;

export function isServiceAccountMetadata(
  metadata: CredentialPublicMetadataValue | null | undefined
): metadata is CredentialPublicMetadata {
  return metadata != null && 'clientEmail' in metadata;
}

export function isFieldsMetadata(
  metadata: CredentialPublicMetadataValue | null | undefined
): metadata is CredentialFieldsMetadata {
  return metadata != null && 'fields' in metadata;
}

export function isCustomConnectorMetadata(
  metadata: CredentialPublicMetadataValue | null | undefined
): metadata is CredentialCustomConnectorMetadata {
  return metadata != null && 'hosts' in metadata;
}

/** Connector and AuthType variant of a Source definition id, `source:<connector>:<variant>`. */
export function sourceAuthVariant(
  definitionId: string
): { connectorName: string; variant: string } | null {
  const [kind, connectorName, variant] = definitionId.split(':');
  return kind === 'source' && connectorName && variant && variant !== 'default'
    ? { connectorName, variant }
    : null;
}

export function isOAuthMetadata(
  metadata: CredentialPublicMetadataValue | null | undefined
): metadata is CredentialOAuthMetadata {
  return metadata != null && 'account' in metadata;
}

export interface CredentialConsumerReference {
  consumerType: string;
  consumerId: string;
  /** The consumer's title; null when the member cannot see it. */
  title?: string | null;
  requirementKey: string;
  lastUsedAt: string | null;
}

/** A Credential whose connector or definition is no longer installed; it can only be deleted. */
export interface UnavailableCredential {
  id: string;
  projectId: string;
  title: string;
  definitionId: string;
  state: 'unavailable';
  createdAt: string;
  modifiedAt: string;
}

export function isUnavailableCredential(
  row: Credential | UnavailableCredential
): row is UnavailableCredential {
  return 'state' in row;
}

export interface Credential {
  id: string;
  projectId: string;
  title: string;
  definition: CredentialDefinition;
  secretConfigured: true;
  definitionConsentRequired: boolean;
  enabled: boolean;
  availableForUse: boolean;
  availableForMaintenance: boolean;
  validationState: CredentialValidationState;
  validationMessage: string | null;
  validatedAt: string | null;
  lastUsedAt: string | null;
  aiModelMappings: Record<string, string> | null;
  aiModelMappingModes: Record<string, 'recommended' | 'override'> | null;
  ownerUsers: UserProjectionDto[];
  contexts: ContextSummary[];
  usedBy: CredentialConsumerReference[];
  /** Keys of secret fields that hold a stored value; never the values. */
  setSecretFieldKeys?: string[];
  /** Optional for the same rolling-deploy reason as CredentialDefinition.auth. */
  publicMetadata?: CredentialPublicMetadataValue | null;
  identity?: string | null;
  canUse?: boolean;
  createdAt: string;
  modifiedAt: string;
}

export interface CreateCredentialRequest {
  title: string;
  definitionId: string;
  secret?: { value: string };
  fields?: Record<string, string>;
  /** The custom connector definition takes this instead of `fields`. */
  customConnector?: {
    hosts: string[];
    fieldList: CustomConnectorFieldSpec[];
    fields: Record<string, string>;
  };
  ownerIds?: string[];
  contextIds?: string[];
  availableForUse?: boolean;
  availableForMaintenance?: boolean;
  aiModelMappings?: Record<string, string>;
  aiModelMappingModes?: Record<string, 'recommended' | 'override'>;
}

export interface UpdateCredentialRequest {
  title?: string;
  secret?: { value: string };
  /** Omitted keeps a field, `null` clears an optional one. */
  fields?: Record<string, string | null>;
  ownerIds?: string[];
  contextIds?: string[];
  enabled?: boolean;
  availableForUse?: boolean;
  availableForMaintenance?: boolean;
  aiModelMappings?: Record<string, string> | null;
  aiModelMappingModes?: Record<string, 'recommended' | 'override' | null> | null;
}

export interface CredentialPermission {
  name: string;
  reason?: string;
}

export type PluginCredentialRequirement =
  | string
  | {
      id: string;
      definitionId?: string;
      optional: boolean;
      models?: readonly string[];
      scopes?: readonly string[];
      permissions?: {
        required?: readonly CredentialPermission[];
        recommended?: readonly CredentialPermission[];
      };
    };

export interface NormalizedPluginCredentialRequirement {
  key: string;
  definitionId: string | null;
  optional: boolean;
  models: string[];
  scopes: string[];
  permissions: { required: CredentialPermission[]; recommended: CredentialPermission[] };
}

export function normalizePluginCredentialRequirement(
  requirement: PluginCredentialRequirement
): NormalizedPluginCredentialRequirement {
  if (typeof requirement === 'string') {
    if (requirement === 'ai') {
      return {
        key: 'ai',
        definitionId: null,
        optional: false,
        models: ['fast'],
        scopes: [],
        permissions: { required: [], recommended: [] },
      };
    }
    return {
      key: requirement,
      definitionId: requirement,
      optional: false,
      models: [],
      scopes: [],
      permissions: { required: [], recommended: [] },
    };
  }
  return {
    key: requirement.id,
    definitionId: requirement.definitionId ?? (requirement.id === 'ai' ? null : requirement.id),
    optional: requirement.optional,
    models: [
      ...(requirement.id === 'ai' ? (requirement.models ?? ['fast']) : (requirement.models ?? [])),
    ].sort(),
    scopes: [...new Set(requirement.scopes ?? [])].sort(),
    permissions: {
      required: [...(requirement.permissions?.required ?? [])],
      recommended: [...(requirement.permissions?.recommended ?? [])],
    },
  };
}

export function isCredentialEligible(
  credential: Credential,
  requirement: NormalizedPluginCredentialRequirement
): boolean {
  if (!credential.enabled || credential.definitionConsentRequired) return false;
  // Listed, but shared with the member for something other than use: saving it is refused.
  if (credential.canUse === false) return false;
  if (requirement.definitionId !== null) {
    return credential.definition.id === requirement.definitionId;
  }
  if (!credential.definition.supportsAi) return false;
  return requirement.models.every(model => Boolean(credential.aiModelMappings?.[model]));
}

export interface GoogleOAuthExchangeRequest {
  code: string;
  state: string;
  title?: string;
  availableForUse?: boolean;
  availableForMaintenance?: boolean;
}

/** Browser setup state contains no provider secrets or authorization material. */
export interface CredentialSetup {
  id: string;
  mode: 'create' | 'update';
  status: 'pending' | 'completed' | 'cancelled' | 'expired';
  definitionId: string | null;
  credentialId: string | null;
  title: string | null;
  createdAt: string;
  expiresAt: string;
  completedAt: string | null;
}
