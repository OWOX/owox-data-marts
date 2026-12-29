import { z } from 'zod';

/**
 * Allowed values of a connector configuration field resolved from the source
 * at configuration time (fields declared with the DYNAMIC_OPTIONS attribute).
 *
 * `url`, when a source provides it, opens the value in the provider (for example
 * one tab of a spreadsheet). Only `https://` links are kept: the web renders it as
 * a link, and a malformed one is dropped rather than failing the whole list.
 *
 * `fills` holds values for other fields of the same configuration. Every value is a string.
 */
export const ConnectorFieldOptions = z.array(
  z.object({
    value: z.string(),
    label: z.string(),
    url: z
      .url({ protocol: /^https$/ })
      .optional()
      .catch(() => undefined),
    fills: z.record(z.string(), z.string()).optional(),
  })
);

export type ConnectorFieldOptions = z.infer<typeof ConnectorFieldOptions>;

/**
 * Turns a source result into one shape. A bundled source returns an array or
 * `{ options, truncated }`. The declarative engine adds `dropped`, which callers do not need here.
 */
export function normalizeFieldOptionsResult(result: unknown): {
  options: ConnectorFieldOptions;
  truncated: boolean;
} {
  if (Array.isArray(result)) {
    return { options: ConnectorFieldOptions.parse(result), truncated: false };
  }
  const { options, truncated } = (result ?? {}) as { options?: unknown; truncated?: unknown };
  return { options: ConnectorFieldOptions.parse(options), truncated: truncated === true };
}
