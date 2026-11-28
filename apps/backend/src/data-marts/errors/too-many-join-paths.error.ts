import { BusinessViolationException } from '../../common/exceptions/business-violation.exception';

// Join paths are enumerated in memory, and a dense relationship graph has millions of them.
export const MAX_JOIN_PATHS = 5000;
export const JOIN_PATH_LIMIT = 'JOIN_PATH_LIMIT';

export function throwTooManyJoinPathsError(): never {
  throw new BusinessViolationException(
    `The relationships of this storage give this Data Mart more than ${MAX_JOIN_PATHS} join paths. ` +
      'Remove the relationships that repeat an existing path, for example reverse relationships.',
    { maxJoinPaths: MAX_JOIN_PATHS },
    'TOO_MANY_JOIN_PATHS'
  );
}

// Twice the `columns=**` cap, so a wildcard read near its cap still resolves.
export const MAX_JOIN_PATH_CANDIDATES = 20000;

export function throwTooManyJoinPathCandidatesError(): never {
  throw new BusinessViolationException(
    `The requested column names match more than ${MAX_JOIN_PATH_CANDIDATES} join paths of this Data Mart. ` +
      'Rename the relationship aliases that make one column name match many join paths, for example aliases that contain "_".',
    { maxJoinPathCandidates: MAX_JOIN_PATH_CANDIDATES },
    'TOO_MANY_JOIN_PATH_CANDIDATES'
  );
}
