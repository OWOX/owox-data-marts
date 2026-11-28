import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

// BigQuery returns at most 10,000 columns in a query result.
export const MAX_WILDCARD_COLUMNS = 10000;

export function throwTooManyWildcardColumnsError(cap: number): never {
  throw new BusinessViolationException(
    `"columns=**" reads more than ${cap} joined columns or join paths of this Data Mart. ` +
      'Name the columns you need with "column" instead.',
    { maxWildcardColumns: cap },
    'TOO_MANY_WILDCARD_COLUMNS'
  );
}
