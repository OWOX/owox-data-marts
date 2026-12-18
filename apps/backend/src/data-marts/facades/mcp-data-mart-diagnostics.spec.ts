import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';
import {
  DataMartValidationCode,
  ValidationResult,
} from '../data-storage-types/interfaces/data-mart-validator.interface';
import { DATA_MART_ERROR_MESSAGES } from '../errors/data-mart-error-messages';
import {
  safeMcpDataMartErrorMessage,
  safeMcpSchemaWarnings,
  safeMcpDataMartValidationMessage,
} from './mcp-data-mart-diagnostics';

describe('MCP Data Mart diagnostics', () => {
  it('gives a fixed message for a calculated field type set from its formula result', () => {
    expect(
      safeMcpSchemaWarnings([
        { code: 'FORMULA_TYPE_SET_FROM_RESULT', field: 'flag', message: 'any' },
      ])
    ).toEqual([
      {
        code: 'FORMULA_TYPE_SET_FROM_RESULT',
        message:
          'A calculated field type did not match its formula result. OWOX changed the type to the result type.',
      },
    ]);
  });

  const connectorTablePathMessages = [
    DATA_MART_ERROR_MESSAGES.BIGQUERY_CONNECTOR_IDENTIFIER_INVALID,
    DATA_MART_ERROR_MESSAGES.ATHENA_CONNECTOR_IDENTIFIER_INVALID,
    DATA_MART_ERROR_MESSAGES.DUCKDB_IDENTIFIER_INVALID,
  ];

  it.each(connectorTablePathMessages)('gives the expected format on validate: %s', message => {
    const result = ValidationResult.authoredFailure(
      DataMartValidationCode.INVALID_IDENTIFIER_FORMAT,
      message
    );

    expect(safeMcpDataMartValidationMessage(result)).toBe(message);
  });

  it.each(connectorTablePathMessages)('gives the expected format on save: %s', message => {
    const error = new BusinessViolationException(
      message,
      undefined,
      DataMartValidationCode.INVALID_IDENTIFIER_FORMAT
    );

    expect(safeMcpDataMartErrorMessage(error)).toBe(message);
  });

  // The message holds fixed text, the join path and field the caller sent, and the field's type.
  it('names the field when Join Settings give a BOOLEAN-only function to another type', () => {
    const message =
      '`orders.status` is STRING. Any True (BOOL_OR) and All True (BOOL_AND) work only on a ' +
      'BOOLEAN field. Choose another Dedup for this field.';
    const error = new BusinessViolationException(
      message,
      { aliasPath: 'orders', field: 'status' },
      'BLENDED_FIELD_FUNCTION_TYPE_INVALID'
    );

    expect(safeMcpDataMartErrorMessage(error)).toBe(message);
  });
});
