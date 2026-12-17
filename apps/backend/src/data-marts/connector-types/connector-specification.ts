import { z } from 'zod';

export const ConnectorSpecificationItem = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  default: z
    .union([z.string(), z.number(), z.boolean(), z.object({}), z.array(z.string()), z.unknown()])
    .optional(),
  requiredType: z
    .enum(['string', 'number', 'boolean', 'bool', 'object', 'array', 'date'])
    .optional(),
  required: z.boolean().optional(),
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
  minimum: z.number().optional(),
  attributes: z.array(z.string()).optional(),
  /**
   * Configuration fields whose values are needed before the dynamic options of
   * this field can be resolved (only meaningful with the DYNAMIC_OPTIONS attribute).
   */
  optionsDependsOn: z.array(z.string()).optional(),
  oauthParams: z.record(z.string(), z.unknown()).optional(),
  /** How to compare a stored value with an option value. Display only, so an odd one is dropped. */
  parse: z
    .object({ strip: z.string().optional(), prefix: z.string().optional() })
    .optional()
    .catch(undefined),
});

export const ConnectorSpecificationSchema = ConnectorSpecificationItem.extend({
  oneOf: z
    .array(
      z.object({
        label: z.string(),
        value: z.string(),
        requiredType: z
          .enum(['string', 'number', 'boolean', 'bool', 'object', 'array', 'date'])
          .optional(),
        attributes: z.array(z.string()).optional(),
        oauthParams: z.record(z.string(), z.unknown()).optional(),
        items: z.record(z.string(), ConnectorSpecificationItem),
      })
    )
    .optional(),
});

export const ConnectorSpecification = z.array(ConnectorSpecificationSchema);

export type ConnectorSpecification = z.infer<typeof ConnectorSpecification>;
export type ConnectorSpecificationItem = z.infer<typeof ConnectorSpecificationItem>;
export type ConnectorSpecificationSchema = z.infer<typeof ConnectorSpecificationSchema>;
