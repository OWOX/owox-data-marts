import type { JoinPathLevelDto } from '../dto/domain/blendable-schema.dto';

/**
 * Prepares joined sources for an API response. The report form needs the title and the field names
 * of a source that the caller cannot use, to show the columns that a report already has. The
 * descriptions and the names that the joined Data Mart hides are only for members who can use it.
 */
export function omitInaccessibleSourceDetails<T extends JoinPathLevelDto>(dto: T): T {
  const inaccessible = dto.availableSources.filter(source => !source.isAccessibleForReporting);
  if (inaccessible.length === 0) return dto;

  for (const source of inaccessible) {
    source.description = undefined;
    // The text and the keys of a deeper join belong to a joined Data Mart, not to the main one.
    if (source.depth > 1) {
      source.joinDescription = undefined;
      source.mainGrainKeyFields = [];
    }
    // A key column can be a hidden one.
    source.uniqueCountKeyFields = [];
  }
  const paths = new Set(inaccessible.map(source => source.aliasPath));
  for (const field of dto.blendedFields) {
    if (paths.has(field.aliasPath)) field.description = '';
  }

  // A name that Join Settings of the main Data Mart hide is still a field here, so it stays.
  const fieldNames = new Set(dto.blendedFields.map(field => field.name));
  const prefixes = new Set([...paths].map(path => path.replace(/\./g, '_')));
  dto.hiddenFieldNames = dto.hiddenFieldNames.filter(
    name => fieldNames.has(name) || !startsWithAlias(name, prefixes)
  );
  return dto;
}

/** `<alias>__<field>`, where the alias itself can contain `__`. */
function startsWithAlias(name: string, prefixes: ReadonlySet<string>): boolean {
  for (let end = name.indexOf('__'); end !== -1; end = name.indexOf('__', end + 1)) {
    if (prefixes.has(name.slice(0, end))) return true;
  }
  return false;
}
