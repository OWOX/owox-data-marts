import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

/** Another request keeps the rotation lease on a Credential past the wait, so the caller can try again. */
export class SourceCredentialBusyException extends BusinessViolationException {
  constructor() {
    super(
      'Another request is using this Credential. Try again in a moment.',
      undefined,
      'SOURCE_CREDENTIAL_BUSY'
    );
    this.name = 'SourceCredentialBusyException';
  }
}
