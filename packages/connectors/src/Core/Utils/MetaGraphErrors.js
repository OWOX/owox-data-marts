/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/**
 * Retry rules for the sources that call Meta's Graph API (graph.facebook.com): Facebook Ads
 * and Instagram Insights.
 * Source: https://developers.facebook.com/docs/graph-api/guides/error-handling
 */

// Platform rate limits (4, 17, 32, 613) and Business Use Case rate limits (80000-80008);
// 80002 is the Instagram one.
const META_GRAPH_RATE_LIMIT_ERROR_CODES = [
  4, 17, 32, 613, 80000, 80001, 80002, 80003, 80004, 80005, 80006, 80008,
];

// Every Graph API error code or subcode that is worth another attempt.
export const META_GRAPH_RETRYABLE_ERROR_CODES = Object.freeze([
  ...META_GRAPH_RATE_LIMIT_ERROR_CODES,
  2, // Temporary OAuth error
  960, // Batch error
  99, // Unknown error
  104, // Connection reset
  1504018, // Subcode of "Your request timed out"
]);

/**
 * Decides whether a failed Graph API request is worth another attempt.
 *
 * @param {Error} error - The error from urlFetchWithRetry, with `statusCode` and `payload`
 * @return {{retry: boolean, reason: string}} The decision and the inputs behind it
 */
export function evaluateMetaGraphRetry(error) {
  // Network-level errors (ETIMEDOUT, ECONNRESET, etc.) have no statusCode — always retry
  if (!error.statusCode) {
    return { retry: true, reason: 'no statusCode (network-level error)' };
  }

  // 500 is inlined: the HTTP_STATUS global exists only in the built bundle, and this
  // module is also imported directly.
  if (error.statusCode >= 500) {
    return { retry: true, reason: 'server error' };
  }

  if (!error.payload || !error.payload.error) {
    return { retry: false, reason: 'no Graph API error payload' };
  }

  const graphError = error.payload.error;
  const code = Number(graphError.code);
  const subcode = Number(graphError.error_subcode);
  const codeRetryable = META_GRAPH_RETRYABLE_ERROR_CODES.includes(code);
  const subcodeRetryable = META_GRAPH_RETRYABLE_ERROR_CODES.includes(subcode);

  return {
    retry: graphError.is_transient === true || codeRetryable || subcodeRetryable,
    reason:
      `code=${code} subcode=${subcode} is_transient=${graphError.is_transient} ` +
      `codeRetryable=${codeRetryable} subcodeRetryable=${subcodeRetryable}`,
  };
}
