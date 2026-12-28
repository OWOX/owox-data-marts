/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { AbstractSource } from '../../Core/AbstractSource.js';

const LINKEDIN_PAGES_OPTIONS_MAX = 2000;
const LINKEDIN_PAGES_ACL_PAGE_SIZE = 100;
const LINKEDIN_PAGES_LOOKUP_BATCH = 100;

export class LinkedInPagesSource extends AbstractSource {
  constructor(context) {
    super(context);

    this.parameters = {
      AuthType: {
        requiredType: 'object',
        label: 'Auth Type',
        description: 'Authentication type',
        isRequired: true,
        oneOf: [
          {
            label: 'OAuth2',
            value: 'oauth2',
            requiredType: 'object',
            attributes: [CONFIG_ATTRIBUTES.OAUTH_FLOW],
            oauthParams: {
              vars: {
                ClientId: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_LINKEDIN_PAGES_CLIENT_ID',
                  attributes: [
                    OAUTH_CONSTANTS.UI,
                    OAUTH_CONSTANTS.SECRET,
                    OAUTH_CONSTANTS.REQUIRED,
                  ],
                },
                ClientSecret: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_LINKEDIN_PAGES_CLIENT_SECRET',
                  attributes: [OAUTH_CONSTANTS.SECRET, OAUTH_CONSTANTS.REQUIRED],
                },
                RedirectUri: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_LINKEDIN_PAGES_REDIRECT_URI',
                  attributes: [OAUTH_CONSTANTS.UI, OAUTH_CONSTANTS.REQUIRED],
                },
                Scopes: {
                  type: 'string',
                  store: 'env',
                  key: 'OAUTH_LINKEDIN_PAGES_SCOPE',
                  default: 'r_organization_social,rw_organization_admin',
                  attributes: [OAUTH_CONSTANTS.UI],
                },
              },
              mapping: {
                RefreshToken: {
                  type: 'string',
                  required: true,
                  store: 'secret',
                  key: 'refresh_token',
                },
                ClientId: {
                  type: 'string',
                  required: true,
                  store: 'secret',
                  key: 'client_id',
                },
                ClientSecret: {
                  type: 'string',
                  required: true,
                  store: 'secret',
                  key: 'client_secret',
                },
                AccessToken: {
                  type: 'string',
                  required: false,
                  store: 'secret',
                  key: 'access_token',
                },
              },
            },
            items: {
              ClientId: {
                isRequired: true,
                requiredType: 'string',
                label: 'Client ID',
                description: 'LinkedIn API Client ID for authentication',
              },
              ClientSecret: {
                isRequired: true,
                requiredType: 'string',
                label: 'Primary Client Secret',
                description: 'LinkedIn API Primary Client Secret for authentication',
                attributes: [CONFIG_ATTRIBUTES.SECRET],
              },
              RefreshToken: {
                isRequired: true,
                requiredType: 'string',
                label: 'Refresh Token',
                description: 'LinkedIn API Refresh Token for authentication',
                attributes: [CONFIG_ATTRIBUTES.SECRET],
              },
              AccessToken: {
                requiredType: 'string',
                label: 'Access Token',
                description: 'LinkedIn API Access Token (auto-generated)',
                attributes: [CONFIG_ATTRIBUTES.SECRET],
              },
            },
          },
        ],
      },
      ClientID: {
        isRequired: false,
        requiredType: 'string',
        label: 'Client ID',
        description: 'LinkedIn API Client ID for authentication',
        attributes: [CONFIG_ATTRIBUTES.DEPRECATED, CONFIG_ATTRIBUTES.HIDE_IN_CONFIG_FORM],
      },
      ClientSecret: {
        isRequired: false,
        requiredType: 'string',
        label: 'Primary Client Secret',
        description: 'LinkedIn API Primary Client Secret for authentication',
        attributes: [
          CONFIG_ATTRIBUTES.SECRET,
          CONFIG_ATTRIBUTES.DEPRECATED,
          CONFIG_ATTRIBUTES.HIDE_IN_CONFIG_FORM,
        ],
      },
      RefreshToken: {
        isRequired: false,
        requiredType: 'string',
        label: 'Refresh Token',
        description: 'LinkedIn API Refresh Token for authentication',
        attributes: [
          CONFIG_ATTRIBUTES.SECRET,
          CONFIG_ATTRIBUTES.DEPRECATED,
          CONFIG_ATTRIBUTES.HIDE_IN_CONFIG_FORM,
        ],
      },
      ReimportLookbackWindow: {
        requiredType: 'number',
        isRequired: true,
        default: 2,
        label: 'Reimport Lookback Window',
        description: 'Number of days to look back when reimporting data',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
      CleanUpToKeepWindow: {
        requiredType: 'number',
        label: 'Clean Up To Keep Window',
        description: 'Number of days to keep data before cleaning up',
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
      Fields: {
        isRequired: true,
        label: 'Fields',
        description: 'List of fields to fetch from LinkedIn API',
      },
      OrganizationURNs: {
        isRequired: true,
        label: 'Organization URNs',
        description: 'LinkedIn Organization URNs to fetch data from',
        attributes: [CONFIG_ATTRIBUTES.DYNAMIC_OPTIONS, CONFIG_ATTRIBUTES.MULTIPLE],
        parse: { prefix: 'urn:li:organization:' },
      },
      CreateEmptyTables: {
        requiredType: 'boolean',
        default: true,
        label: 'Create Empty Tables',
        description: 'Create tables with all columns even if no data is returned from API',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
    };

    this._registerParameters();

    this.fieldsSchema = LinkedInPagesFieldsSchema;
    this.BASE_URL = 'https://api.linkedin.com/rest/';
  }

  // LinkedIn Pages stats accept a date range (start/end timestamps) — single call.
  getDateStrategy(nodeName) {
    return DATE_STRATEGY.RANGE;
  }

  getAccounts(context) {
    const urnsParam = context.getParameter('OrganizationURNs');
    if (!urnsParam?.value) return [null];
    return FormatUtils.parseIds(urnsParam.value, { prefix: 'urn:li:organization:' }).map(id => ({
      id,
    }));
  }

  /**
   * Lists the pages the Credential administers; names come from a batch lookup.
   * @param {string} fieldName
   * @param {AbortSignal} [signal]
   * @returns {Promise<{options: Array<{value: string, label: string}>, truncated: boolean}>}
   */
  async fetchFieldOptions(fieldName, signal) {
    if (fieldName !== 'OrganizationURNs') {
      throw new ConnectorConfigurationException(
        `Field '${fieldName}' does not provide dynamic options`
      );
    }
    const ids = [];
    for (let start = 0; ; start += LINKEDIN_PAGES_ACL_PAGE_SIZE) {
      signal?.throwIfAborted();
      const page = await this.makeRequest(
        `${this.BASE_URL}organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED` +
          `&start=${start}&count=${LINKEDIN_PAGES_ACL_PAGE_SIZE}`
      );
      const elements = page.elements ?? [];
      for (const element of elements) {
        // The docs use both keys.
        const urn = element.organization ?? element.organizationTarget;
        const id = urn ? String(urn).split(':').pop() : null;
        if (id && !ids.includes(id)) ids.push(id);
      }
      // Past the cap the list is truncated whatever follows, so reading stops.
      if (elements.length < LINKEDIN_PAGES_ACL_PAGE_SIZE || ids.length > LINKEDIN_PAGES_OPTIONS_MAX) {
        break;
      }
    }

    const truncated = ids.length > LINKEDIN_PAGES_OPTIONS_MAX;
    const kept = ids.slice(0, LINKEDIN_PAGES_OPTIONS_MAX);
    const names = {};
    let lookupRefused = false;
    for (let i = 0; i < kept.length && !lookupRefused; i += LINKEDIN_PAGES_LOOKUP_BATCH) {
      signal?.throwIfAborted();
      try {
        const batch = kept.slice(i, i + LINKEDIN_PAGES_LOOKUP_BATCH);
        const res = await this.makeRequest(
          `${this.BASE_URL}organizationsLookup?ids=List(${batch.join(',')})`
        );
        for (const [id, org] of Object.entries(res.results ?? {})) {
          if (org?.localizedName) names[id] = org.localizedName;
        }
      } catch (error) {
        // A refused lookup leaves the ids as labels; the list does not fail.
        if (signal?.aborted) throw error;
        lookupRefused = true;
      }
    }
    return {
      options: kept.map(id => ({ value: id, label: names[id] ?? id })),
      truncated,
    };
  }

  async exchangeOauthCredentials(credentials, variables) {
    try {
      const tokenUrl = 'https://www.linkedin.com/oauth/v2/accessToken';
      const payload = {
        grant_type: 'authorization_code',
        code: credentials.code,
        client_id: variables.ClientId,
        client_secret: variables.ClientSecret,
        redirect_uri: variables.RedirectUri,
      };

      const options = {
        method: 'post',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: Object.entries(payload)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&'),
      };

      const response = await fetch(tokenUrl, options);
      const data = await response.json();

      if (data.error || !data.refresh_token) {
        throw new OauthFlowException({
          message:
            data.error_description ||
            data.error ||
            'Failed to exchange LinkedIn authorization code',
          payload: data,
        });
      }

      const expiresIn = data.expires_in ?? 3600;

      return OauthCredentialsDto.builder()
        .withUser({ id: 'unknown', name: 'LinkedIn Pages User' })
        .withSecret({
          refresh_token: data.refresh_token,
          access_token: data.access_token,
          client_id: variables.ClientId,
          client_secret: variables.ClientSecret,
        })
        .withExpiresIn(expiresIn)
        .build()
        .toObject();
    } catch (error) {
      if (error instanceof OauthFlowException) {
        throw error;
      }
      throw new OauthFlowException({
        message: 'Failed to exchange LinkedIn Pages authorization code',
        payload: error.message,
      });
    }
  }

  _getOAuthConfig() {
    const authTypeParam = this.context.getParameter('AuthType');
    const isOAuth2 = authTypeParam?.value === 'oauth2';
    return isOAuth2 ? authTypeParam.items || {} : {};
  }

  _getClientId() {
    const oauthConfig = this._getOAuthConfig();
    return (
      oauthConfig.ClientId?.value ||
      this.context.getParameter('ClientID')?.value ||
      process.env.OAUTH_LINKEDIN_PAGES_CLIENT_ID
    );
  }

  _getClientSecret() {
    const oauthConfig = this._getOAuthConfig();
    return (
      oauthConfig.ClientSecret?.value ||
      this.context.getParameter('ClientSecret')?.value ||
      process.env.OAUTH_LINKEDIN_PAGES_CLIENT_SECRET
    );
  }

  _getRefreshToken() {
    const oauthConfig = this._getOAuthConfig();
    return oauthConfig.RefreshToken?.value || this.context.getParameter('RefreshToken')?.value;
  }

  /**
   * Main entry point for fetching data from LinkedIn Pages API.
   * accountId is the numeric organization ID.
   */
  async fetchData({ nodeName, fields = [], accountId, startDate, endDate }) {
    const urn = accountId;
    const uniqueKeys = this.fieldsSchema[nodeName]?.uniqueKeys || [];
    const missingKeys = uniqueKeys.filter(key => !fields.includes(key));

    if (missingKeys.length > 0) {
      throw new Error(
        `Missing required unique fields for endpoint '${nodeName}'. Missing fields: ${missingKeys.join(', ')}`
      );
    }

    // LinkedIn Pages API requires end date to be one day AFTER the last day of data needed,
    // so we add +1 here (inside fetchData) to keep that quirk encapsulated to this source.
    let adjustedEndDate = endDate;
    if (endDate && this.fieldsSchema[nodeName].isTimeSeries) {
      // UTC methods throughout, matching XAds/Source.js. `new Date("YYYY-MM-DD")`
      // parses as UTC midnight and `toISOString()` truncates in UTC, so advancing
      // with local-time setDate/getDate mixes two clocks: on a spring-forward date
      // west of UTC the lost hour eats the whole adjustment (2026-03-08 in
      // America/Los_Angeles is local 2026-03-07 16:00 PST; +1 local day is
      // 2026-03-08 16:00 PDT = 23:00Z, still "2026-03-08"). Since LinkedIn's end
      // bound is EXCLUSIVE, the no-op silently drops the final day of the window
      // and the run still reports success.
      const d = new Date(endDate);
      d.setUTCDate(d.getUTCDate() + 1);
      adjustedEndDate = d.toISOString().split('T')[0];
    }

    switch (nodeName) {
      case 'follower_statistics_time_bound':
        return await this.fetchOrganizationStats({
          urn,
          nodeName,
          endpoint: 'organizationalEntityFollowerStatistics',
          entityParam: 'organizationalEntity',
          formatter: this.transformFollowerStatisticsTimeBound.bind(this),
          fields,
          startDate,
          endDate: adjustedEndDate,
        });
      case 'follower_statistics':
        return await this.fetchOrganizationStats({
          urn,
          nodeName,
          endpoint: 'organizationalEntityFollowerStatistics',
          entityParam: 'organizationalEntity',
          formatter: this.transformFollowerStatistics.bind(this),
          fields,
          startDate,
          endDate: adjustedEndDate,
        });
      default:
        throw new Error(`Unknown node: ${nodeName}`);
    }
  }

  /**
   * Fetch organization statistics from LinkedIn Pages API
   */
  async fetchOrganizationStats({
    urn,
    nodeName,
    endpoint,
    entityParam,
    formatter,
    fields,
    startDate,
    endDate,
  }) {
    const orgUrn = `urn:li:organization:${urn}`;
    const encodedUrn = encodeURIComponent(orgUrn);

    let url = `${this.BASE_URL}${endpoint}?q=${entityParam}&${entityParam}=${encodedUrn}`;

    const isTimeSeries = this.fieldsSchema[nodeName].isTimeSeries;

    if (isTimeSeries && startDate && endDate) {
      const startTimestamp = new Date(startDate).getTime();
      const endTimestamp = new Date(endDate).getTime();
      url += `&timeIntervals=(timeRange:(start:${startTimestamp},end:${endTimestamp}),timeGranularityType:DAY)`;
    }

    const response = await this.makeRequest(url);
    const elements = response.elements || [];

    if (elements.length === 0) {
      return [];
    }

    return formatter({ elements, orgUrn, fields });
  }

  /**
   * Make a request to LinkedIn API with proper headers and auth
   */
  async makeRequest(url) {
    this.context.log(LOG_LEVEL.INFO, `LinkedIn Pages API URL: ${url}`);
    const clientId = this._getClientId();
    const clientSecret = this._getClientSecret();
    const refreshToken = this._getRefreshToken();

    if (!clientId || !clientSecret || !refreshToken) {
      throw new Error('LinkedIn Pages OAuth credentials are not configured');
    }

    const accessToken = await OAuthUtils.getAccessToken({
      context: this.context,
      tokenUrl: 'https://www.linkedin.com/oauth/v2/accessToken',
      formData: {
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: clientId,
        client_secret: clientSecret,
      },
    });

    const headers = {
      'LinkedIn-Version': '202609',
      'X-RestLi-Protocol-Version': '2.0.0',
    };

    const authUrl = `${url}${url.includes('?') ? '&' : '?'}oauth2_access_token=${accessToken}`;

    const response = await this.urlFetchWithRetry(authUrl, { headers });
    const result = await response.text();
    const parsedResult = JSON.parse(result);
    if (parsedResult.status && parsedResult.status >= HTTP_STATUS.BAD_REQUEST) {
      throw new Error(
        `LinkedIn API Error: ${parsedResult.message || 'Unknown error'} (Status: ${parsedResult.status})`
      );
    }
    return parsedResult;
  }

  /**
   * Process time-bound statistics data
   */
  transformFollowerStatisticsTimeBound({ elements, orgUrn, fields }) {
    return elements.map(element => {
      const dataObj = {
        organization_urn: element.organizationalEntity,
        time_range_start: element.timeRange.start,
        time_range_end: element.timeRange.end,
        organic_follower_gain: element.followerGains?.organicFollowerGain || 0,
        paid_follower_gain: element.followerGains?.paidFollowerGain || 0,
        follower_counts_by_association_type: element.followerCountsByAssociationType || [],
        follower_counts_by_seniority: element.followerCountsBySeniority || [],
        follower_counts_by_industry: element.followerCountsByIndustry || [],
        follower_counts_by_function: element.followerCountsByFunction || [],
        follower_counts_by_staff_count_range: element.followerCountsByStaffCountRange || [],
        follower_counts_by_geo_country: element.followerCountsByGeoCountry || [],
        follower_counts_by_geo: element.followerCountsByGeo || [],
      };

      return this.filterDataByFields(dataObj, fields);
    });
  }

  /**
   * Transform follower statistics into a denormalized format
   */
  transformFollowerStatistics({ elements, orgUrn, fields }) {
    const results = [];
    const element = elements[0];
    const organizationUrn = element.organizationalEntity || orgUrn;
    const categoryTypes = this.extractCategoryTypes(element);

    categoryTypes.forEach(category => {
      const items = element[category.type] || [];
      items.forEach(item => {
        const dataObj = {
          organization_urn: organizationUrn,
          category_type: category.type,
          segment_name: category.segmentName,
          segment_value: item[category.segmentName],
          organic_follower_count: item.followerCounts?.organicFollowerCount || 0,
          paid_follower_count: item.followerCounts?.paidFollowerCount || 0,
        };

        results.push(this.filterDataByFields(dataObj, fields));
      });
    });

    return results;
  }

  /**
   * Extract category types from the API response element
   */
  extractCategoryTypes(element) {
    return Object.keys(element)
      .filter(
        key =>
          Array.isArray(element[key]) &&
          element[key].length > 0 &&
          element[key][0]?.followerCounts !== undefined
      )
      .map(type => {
        const firstItem = element[type][0] || {};
        const segmentKeys = Object.keys(firstItem).filter(key => key !== 'followerCounts');
        return { type, segmentName: segmentKeys[0] };
      });
  }

  filterDataByFields(dataObj, fields) {
    return Object.keys(dataObj)
      .filter(key => fields.includes(key))
      .reduce((obj, key) => {
        obj[key] = dataObj[key];
        return obj;
      }, {});
  }
}
