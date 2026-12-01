import { ZodError } from 'zod';
import { TypedComponent } from '../../../common/resolver/typed-component.resolver';
import {
  describeInvalidInput,
  FieldErrorScope,
  sanitizeIssues,
  toFieldErrors,
} from '../../utils/field-errors.utils';
import { DataStorageType } from '../enums/data-storage-type.enum';
import { DataStorageConfig } from '../data-storage-config.type';
import { DataStorageCredentials } from '../data-storage-credentials.type';

export enum ValidationResultCode {
  UNCONFIGURED = 'UNCONFIGURED',
  INVALID_CONFIGURATION = 'INVALID_CONFIGURATION',
  CREDENTIAL_UNAVAILABLE = 'CREDENTIAL_UNAVAILABLE',
  OAUTH_REAUTH_REQUIRED = 'OAUTH_REAUTH_REQUIRED',
  OWOX_STORAGE_SETTING_UP = 'OWOX_STORAGE_SETTING_UP',
}

export interface DataStorageAccessValidator extends TypedComponent<DataStorageType> {
  validate(
    config: DataStorageConfig,
    credentials: DataStorageCredentials
  ): Promise<ValidationResult>;
}

export class ValidationResult {
  constructor(
    public readonly valid: boolean,
    public readonly errorMessage?: string,
    public readonly reason?: Record<string, unknown>,
    public readonly code?: ValidationResultCode
  ) {}

  static success(): ValidationResult {
    return new ValidationResult(true);
  }

  static failure(errorMessage?: string, reason?: Record<string, unknown>): ValidationResult {
    return new ValidationResult(false, errorMessage, reason);
  }

  /**
   * The config or credentials failed their schema. `reason.fieldErrors` names each rejected
   * value by its request path so the storage form can highlight the input to fix;
   * `reason.errors` keeps the raw issues for existing API consumers, without the submitted values.
   */
  static invalidInput(scope: FieldErrorScope, error: ZodError): ValidationResult {
    return new ValidationResult(
      false,
      describeInvalidInput(scope, error),
      {
        errors: sanitizeIssues(error.issues),
        fieldErrors: toFieldErrors(scope, error),
      },
      scope === 'config' ? ValidationResultCode.INVALID_CONFIGURATION : undefined
    );
  }

  static unconfigured(errorMessage: string): ValidationResult {
    return new ValidationResult(false, errorMessage, undefined, ValidationResultCode.UNCONFIGURED);
  }

  static credentialUnavailable(errorMessage: string): ValidationResult {
    return new ValidationResult(
      false,
      errorMessage,
      undefined,
      ValidationResultCode.CREDENTIAL_UNAVAILABLE
    );
  }

  static owoxStorageSettingUp(errorMessage: string): ValidationResult {
    return new ValidationResult(
      false,
      errorMessage,
      undefined,
      ValidationResultCode.OWOX_STORAGE_SETTING_UP
    );
  }

  static oauthReauthRequired(errorMessage: string): ValidationResult {
    return new ValidationResult(
      false,
      errorMessage,
      undefined,
      ValidationResultCode.OAUTH_REAUTH_REQUIRED
    );
  }
}
