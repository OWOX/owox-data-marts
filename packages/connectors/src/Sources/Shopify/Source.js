/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { AbstractSource } from '../../Core/AbstractSource.js';

export class ShopifySource extends AbstractSource {
  constructor(context) {
    super(context);

    this.parameters = {
      ShopDomain: {
        isRequired: true,
        requiredType: 'string',
        label: 'Shop Domain',
        description: 'Shopify shop domain, e.g. example-store.myshopify.com',
        attributes: [CONFIG_ATTRIBUTES.CREDENTIAL],
      },
      AccessToken: {
        isRequired: true,
        requiredType: 'string',
        label: 'Admin API Access Token',
        description: 'Private or custom app Admin API access token',
        attributes: [CONFIG_ATTRIBUTES.SECRET],
      },
      Fields: {
        isRequired: true,
        requiredType: 'string',
        label: 'Fields',
        description:
          "Comma separated list in format 'node field'. Example: orders id, orders totalPrice",
      },
      ReimportLookbackWindow: {
        requiredType: 'number',
        isRequired: true,
        default: 2,
        label: 'Reimport Lookback Window',
        description: 'Number of days to look back when reimporting data',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
      CreateEmptyTables: {
        requiredType: 'boolean',
        default: true,
        label: 'Create Empty Tables',
        description: 'Create tables with all schema columns even when API returned zero rows',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
      StartDate: {
        requiredType: 'date',
        label: 'Start Date',
        description: 'Start date for data import',
        attributes: [CONFIG_ATTRIBUTES.MANUAL_BACKFILL, CONFIG_ATTRIBUTES.HIDE_IN_CONFIG_FORM],
      },
      EndDate: {
        requiredType: 'date',
        label: 'End Date',
        description: 'End date for data import',
        attributes: [CONFIG_ATTRIBUTES.MANUAL_BACKFILL, CONFIG_ATTRIBUTES.HIDE_IN_CONFIG_FORM],
      },
    };

    this._registerParameters();

    this.fieldsSchema = ShopifyFieldsSchema;
  }

  /**
   * Entry point to fetch Shopify data.
   * For time-series nodes the connector calls us once per day with
   * startDate === endDate (YYYY-MM-DD). We expand to ISO timestamps for the
   * Shopify GraphQL filter; catalog nodes pass null/null.
   */
  async fetchData({ nodeName, fields = [], startDate = null, endDate = null }) {
    const schema = this.fieldsSchema[nodeName];

    if (nodeName.startsWith('metafield-')) {
      return this._fetchMetafields({ nodeName, schema, fields });
    }

    if (schema.isSingleton) {
      return this._fetchSingleton({ nodeName, schema, fields });
    }

    // For time-series nodes, expand YYYY-MM-DD to a full-day ISO range.
    let formattedStartDate = null;
    let formattedEndDate = null;
    if (startDate) {
      formattedStartDate = `${startDate}T00:00:00Z`;
      formattedEndDate = `${endDate || startDate}T23:59:59Z`;
    }

    return this._fetchPaginated({
      nodeName,
      schema,
      fields,
      startDate: formattedStartDate,
      endDate: formattedEndDate,
      buildQuery: (afterClause, filterClause, graphqlFields) =>
        `query { ${schema.queryName}(first: 250${afterClause}${filterClause}) { nodes { ${graphqlFields} } pageInfo { hasNextPage endCursor } } }`,
      extractNodes: connection => connection.nodes || [],
    });
  }

  /**
   * Generic paginated fetch with customizable query and node extraction.
   */
  async _fetchPaginated({
    nodeName,
    schema,
    fields,
    startDate,
    endDate,
    buildQuery,
    extractNodes,
  }) {
    const queryFields = this._buildQueryFields(schema, fields);
    const dateFilter = this._buildDateFilter(schema, startDate, endDate);

    const results = [];
    let cursor = null;
    let hasNextPage = true;

    while (hasNextPage) {
      const afterClause = cursor ? `, after: "${cursor}"` : '';
      const query = buildQuery(afterClause, dateFilter, queryFields);

      const payload = await this._graphqlRequest(query);
      const connection = payload?.data?.[schema.connectionPath];
      if (!connection) {
        break;
      }

      for (const node of extractNodes(connection)) {
        const normalized =
          nodeName === 'discount-codes'
            ? this._normalizeDiscountCode(node, fields)
            : this._normalizeFromSchema({ node, schema, fields });
        results.push(normalized);
      }

      hasNextPage = connection.pageInfo?.hasNextPage || false;
      cursor = connection.pageInfo?.endCursor || null;
    }

    this.context.log(LOG_LEVEL.INFO, `[Shopify] Fetched ${results.length} records for ${nodeName}`);
    return results;
  }

  /**
   * Fetch singleton (shop).
   */
  async _fetchSingleton({ nodeName, schema, fields }) {
    const queryFields = this._buildQueryFields(schema, fields);
    const query = `query { ${schema.queryName} { ${queryFields} } }`;

    const payload = await this._graphqlRequest(query);
    const node = payload?.data?.[schema.queryName];

    this.context.log(LOG_LEVEL.INFO, `[Shopify] Fetched ${node ? 1 : 0} records for ${nodeName}`);
    return node ? [this._normalizeFromSchema({ node, schema, fields })] : [];
  }

  /**
   * Fetch metafields for various owner types.
   * Shop metafields: single query (shop is singleton)
   * Other metafields: paginate through parent entities (products, orders, etc.)
   */
  async _fetchMetafields({ nodeName, schema, fields }) {
    const queryFields = this._buildQueryFields(schema, fields);
    const isShopMetafields = schema.parentQuery === null;
    const includeOwnerId = fields.includes('ownerId');

    if (isShopMetafields) {
      // TODO: Add pagination for metafields if shop has > 250 metafields
      const query = `query { shop { id metafields(first: 250) { nodes { ${queryFields} } } } }`;
      const payload = await this._graphqlRequest(query);
      const shopId = payload?.data?.shop?.id || null;
      const metafields = payload?.data?.shop?.metafields?.nodes || [];

      this.context.log(
        LOG_LEVEL.INFO,
        `[Shopify] Fetched ${metafields.length} records for ${nodeName}`
      );

      return metafields.map(mf => {
        const normalized = this._normalizeFromSchema({ node: mf, schema, fields });
        if (includeOwnerId) {
          normalized.ownerId = shopId;
        }
        return normalized;
      });
    }

    const metafields = [];
    let cursor = null;

    do {
      const afterClause = cursor ? `, after: "${cursor}"` : '';
      // TODO: Add pagination for metafields if owner has > 250 metafields (currently only first 250 are fetched)
      const query = `query { ${schema.parentQuery}(first: 250${afterClause}) { nodes { id metafields(first: 250) { nodes { ${queryFields} } } } pageInfo { hasNextPage endCursor } } }`;

      const payload = await this._graphqlRequest(query);
      const connection = payload?.data?.[schema.parentQuery];
      if (!connection) {
        break;
      }

      for (const owner of connection.nodes || []) {
        for (const metafield of owner.metafields?.nodes || []) {
          const normalized = this._normalizeFromSchema({ node: metafield, schema, fields });
          if (includeOwnerId) {
            normalized.ownerId = owner.id;
          }
          metafields.push(normalized);
        }
      }

      cursor = connection.pageInfo?.hasNextPage ? connection.pageInfo.endCursor : null;
    } while (cursor);

    this.context.log(
      LOG_LEVEL.INFO,
      `[Shopify] Fetched ${metafields.length} records for ${nodeName}`
    );
    return metafields;
  }

  // ========== Data Processing ==========

  _normalizeFromSchema({ node, schema, fields }) {
    if (!node) {
      return {};
    }

    const result = {};
    for (const field of fields) {
      const fieldDefinition = schema.fields[field];
      if (!fieldDefinition?.graphqlPath) {
        result[field] = null;
        continue;
      }
      const rawValue = this._extractValue(node, fieldDefinition.graphqlPath);
      result[field] = this._formatValue(rawValue);
    }
    return result;
  }

  _normalizeDiscountCode(node, fields) {
    const d = node.codeDiscount || {};
    const all = {
      id: node.id,
      code: d.codes?.nodes?.[0]?.code || null,
      discountType: d.__typename || null,
      title: d.title || null,
      status: d.status || null,
      startsAt: d.startsAt || null,
      endsAt: d.endsAt || null,
      usageLimit: d.usageLimit || null,
      appliesOncePerCustomer: d.appliesOncePerCustomer || null,
      asyncUsageCount: d.asyncUsageCount || null,
      createdAt: d.createdAt || null,
      updatedAt: d.updatedAt || null,
    };
    const result = {};
    for (const field of fields) {
      result[field] = all[field] ?? null;
    }
    return result;
  }

  _extractValue(node, graphqlPath) {
    const match = graphqlPath.match(/^(\w+)\s*\{\s*(.+)\s*\}$/);
    if (match) {
      const [, parent, inner] = match;
      return node[parent] ? this._extractValue(node[parent], inner.trim()) : null;
    }
    // Extract the field name (handle cases like "field(args)" or plain "field")
    const fieldName = graphqlPath.match(/^(\w+)/)?.[1];
    if (!fieldName) {
      return null;
    }
    const value = node[fieldName];
    // If value is a GraphQL connection (has nodes array), extract nodes
    if (value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes)) {
      return value.nodes;
    }
    return value;
  }

  /**
   * Converts arrays and objects to strings for storage compatibility.
   */
  _formatValue(value) {
    if (value == null) {
      return null;
    }
    if (Array.isArray(value)) {
      // If array contains objects (like lineItems), convert to JSON
      if (value.length > 0 && typeof value[0] === 'object') {
        return JSON.stringify(value);
      }
      return value.join(', ');
    }
    if (typeof value === 'object') {
      return JSON.stringify(value);
    }
    return value;
  }

  // ========== Query Builders ==========

  /**
   * Builds GraphQL fields string from requested fields.
   * Handles union types (like discount-codes) with inline fragments.
   */
  _buildQueryFields(schema, fields) {
    const regularFields = [];
    const unionTypeFields = [];

    // Separate regular fields from union type fields
    for (const field of fields) {
      const fieldDefinition = schema.fields[field];
      if (!fieldDefinition?.graphqlPath) {
        continue;
      }

      if (fieldDefinition.isUnionField) {
        unionTypeFields.push(fieldDefinition.graphqlPath);
      } else {
        regularFields.push(fieldDefinition.graphqlPath);
      }
    }

    let queryFields = regularFields.join(' ');

    // Add inline fragments for union types (e.g., discount-codes)
    if (schema.unionField && unionTypeFields.length) {
      const unionFieldsString = unionTypeFields.join(' ');
      const inlineFragments = schema.unionTypes
        .map(typeName => `... on ${typeName} { ${unionFieldsString} }`)
        .join(' ');
      queryFields += ` ${schema.unionField} { __typename ${inlineFragments} }`;
    }

    return queryFields;
  }

  _buildDateFilter(schema, startDate, endDate) {
    if (schema.queryFilterTemplate && startDate && endDate) {
      return `, ${schema.queryFilterTemplate.replace('{{startDate}}', startDate).replace('{{endDate}}', endDate)}`;
    }
    return '';
  }

  // ========== HTTP ==========

  async _graphqlRequest(query) {
    const url = this._buildGraphqlUrl();
    this.context.log(LOG_LEVEL.INFO, `[Shopify] Query: ${query}`);

    const response = await this.urlFetchWithRetry(
      url,
      {
        method: 'POST',
        headers: this._buildHeaders(),
        body: JSON.stringify({ query }),
      },
      nextUrl => {
        // The access token must not leave the store's origin.
        if (!AbstractSource._sameOrigin(url, nextUrl)) {
          throw new Error(
            `Shopify redirected the request to ${new URL(nextUrl).origin}. Check the Shop Domain.`
          );
        }
      }
    );

    const result = await response.json();
    if (result.errors?.length) {
      const errorMessages = result.errors.map(e => e.message).join('; ');
      throw new Error(`[Shopify] GraphQL errors: ${errorMessages}`);
    }
    return result;
  }

  _buildGraphqlUrl() {
    const domain = String(this.context.getParameter('ShopDomain')?.value)
      .trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/$/, '');
    // Only a Shopify host may receive the access token.
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(domain)) {
      throw new Error(
        'Shop Domain must be the myshopify.com address of your store, for example example-store.myshopify.com'
      );
    }
    return `https://${domain}/admin/api/2026-07/graphql.json`;
  }

  _buildHeaders() {
    return {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': this.context.getParameter('AccessToken')?.value,
    };
  }

  isValidToRetry(error) {
    return (
      !error?.statusCode ||
      error.statusCode >= HTTP_STATUS.SERVER_ERROR_MIN ||
      [
        HTTP_STATUS.TOO_MANY_REQUESTS,
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        HTTP_STATUS.GATEWAY_TIMEOUT,
      ].includes(error.statusCode)
    );
  }
}
