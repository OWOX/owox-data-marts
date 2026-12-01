import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

export class OwoxStorageStatementException extends BusinessViolationException {
  constructor(statementType: string) {
    super(`OWOX Storage runs SELECT queries only. This query is a ${statementType}.`);
  }
}

/** Google's daily query quota stopped the job: of the project's storages, or of all storages together. */
export class OwoxStorageQueryLimitException extends BusinessViolationException {
  constructor() {
    super(
      'OWOX Storage has used its query capacity for today. It resets at midnight Pacific Time. If you need it sooner, contact OWOX support.'
    );
  }
}

export class OwoxStorageProvisioningException extends BusinessViolationException {
  constructor() {
    super('OWOX Storage could not be created. Try again later.');
  }
}

export class OwoxStorageRestoreException extends BusinessViolationException {
  constructor() {
    super('The OWOX Storage could not be restored. Try again in a few minutes.');
  }
}

export class OwoxStorageUsageReadException extends BusinessViolationException {
  constructor() {
    super('OWOX Storage usage could not be read. Try again later.');
  }
}

export class OwoxStorageTableDeleteException extends BusinessViolationException {
  constructor() {
    super('The table could not be deleted. Try again later.');
  }
}

export const OWOX_STORAGE_SETTING_UP_CODE = 'OWOX_STORAGE_SETTING_UP';
export const OWOX_STORAGE_SETTING_UP_MESSAGE =
  'This OWOX Storage is still setting up access. This usually takes 1 to 5 minutes after it is created or restored. Try again in a minute.';

/** IAM has not applied the grants of a new or restored storage yet. */
export class OwoxStorageSettingUpException extends BusinessViolationException {
  constructor() {
    super(OWOX_STORAGE_SETTING_UP_MESSAGE, undefined, OWOX_STORAGE_SETTING_UP_CODE);
  }
}
