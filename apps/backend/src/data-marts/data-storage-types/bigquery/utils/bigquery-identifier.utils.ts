/**
 * Escaping BigQuery identifiers to prevent SQL injection
 * @see {@link https://cloud.google.com/bigquery/docs/reference/standard-sql/lexical#quoted_identifiers} BigQuery Quoted Identifiers
 */

import { createIdentifierEscaper } from '../../utils/identifier-escaper.utils';

/**
 * A BigQuery quoted identifier has the escape sequences of a string literal: a backslash escapes the
 * next character, and a doubled backtick ends the identifier.
 */
export function quoteBigQueryIdentifierPart(part: string): string {
  return `\`${part.replace(/[\\`]/g, '\\$&')}\``;
}

/**
 * @example
 * escapeBigQueryIdentifier('my_table') // => `my_table`
 * escapeBigQueryIdentifier('dataset.table') // => `dataset`.`table`
 * escapeBigQueryIdentifier('project.dataset.table') // => `project`.`dataset`.`table`
 * escapeBigQueryIdentifier('table`name') // => `table\`name`
 */
export const escapeBigQueryIdentifier = createIdentifierEscaper({
  quoteChar: '`',
  quotePart: quoteBigQueryIdentifierPart,
});

/**
 * A query job reads `dataset.table` in its own project, and an OWOX Storage runs its jobs in another
 * project than its datasets: a two-part name gets the storage's project. The project is quoted,
 * because a domain-scoped project id (`example.com:project`) has a dot.
 *
 * @example
 * qualifyBigQueryTableName('ds.table', 'storage-project') // => '`storage-project`.ds.table'
 * qualifyBigQueryTableName('project.ds.table', 'storage-project') // => 'project.ds.table'
 */
export function qualifyBigQueryTableName(name: string, projectId: string | undefined): string {
  return projectId && name.split('.').length === 2 ? `\`${projectId}\`.${name}` : name;
}
