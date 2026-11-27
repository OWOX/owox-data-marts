import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

// No warehouse runs a query this wide: BigQuery stops at 10,000 columns.
export const MAX_WILDCARD_COLUMNS = 10000;

export function throwTooManyWildcardColumnsError(cap: number): never {
  throw new BusinessViolationException(
    `"columns=**" reads more than ${cap} joined columns or join paths of this Data Mart. ` +
      'Name the columns you need with "column" instead.',
    { maxWildcardColumns: cap },
    'TOO_MANY_WILDCARD_COLUMNS'
  );
}
