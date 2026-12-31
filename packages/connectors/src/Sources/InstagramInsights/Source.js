/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { AbstractSource } from '../../Core/AbstractSource.js';
import { evaluateMetaGraphRetry } from '../../Core/Utils/MetaGraphErrors.js';

const INSTAGRAM_GRAPH_URL = 'https://graph.facebook.com/v27.0';
const INSTAGRAM_ACCOUNT_OPTIONS_MAX = 2000;
const INSTAGRAM_ACCOUNT_OPTIONS_PAGE = 200;
const INSTAGRAM_MEDIA_PAGE = 100;
const SECONDS_IN_DAY = 86400;
// Always read from a media object: the ID, and what decides whether the media is kept.
const INSTAGRAM_MEDIA_BASE_FIELDS = ['id', 'timestamp', 'media_type', 'media_product_type'];

// Graph API error codes of a token or permission problem: 10 and 200-299 are permission
// errors, 102 and 190 are a session or token that is no longer valid.
const INSTAGRAM_AUTH_ERROR_CODES = [10, 102, 190];
const INSTAGRAM_PERMISSION_ERROR_MIN = 200;
const INSTAGRAM_PERMISSION_ERROR_MAX = 299;
// "Invalid parameter": among other things, a metric this media does not support.
const INSTAGRAM_INVALID_PARAMETER_CODE = 100;
// With code 100: the media does not exist any more, or the token cannot read it.
const INSTAGRAM_MISSING_OBJECT_SUBCODE = 33;
// The media was published before the account became a professional one; it has no insights.
const INSTAGRAM_BEFORE_PROFESSIONAL_SUBCODE = 2108006;

// How many shared accounts the name of a signed-in Credential lists.
const INSTAGRAM_CREDENTIAL_NAME_ACCOUNTS = 3;
// The sign-in makes two steps of requests one after the other, and the route that calls it
// answers "timed out" after 30 seconds without stopping the work. Both steps have to end
// before that, or the person sees a failure while a Credential is still being created.
const INSTAGRAM_OAUTH_TIMEOUT_MS = 10000;
// Meta can report a day up to 48 hours late, so a younger day with a part of its metrics is
// expected and the next run completes it.
const INSTAGRAM_LATE_REPORT_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * One Graph API request of the sign-in exchange. Plain fetch on purpose: a sign-in code is
 * spent by its first use, and the retrying client logs URLs, which here carry the app secret.
 */
async function instagramOauthGet(path, params) {
  const url = new URL(`${INSTAGRAM_GRAPH_URL}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { signal: AbortSignal.timeout(INSTAGRAM_OAUTH_TIMEOUT_MS) });
  const data = await response.json();
  if (data.error) {
    // Meta's own wording goes into the message: it is the only part the person sees, and it
    // tells a spent code from a wrong app secret.
    throw new OauthFlowException({
      message: `Meta refused the Instagram sign-in: ${data.error.message}`,
    });
  }
  return data;
}

export class InstagramInsightsSource extends AbstractSource {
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
                AppId: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_INSTAGRAM_INSIGHTS_APP_ID',
                  attributes: [OAUTH_CONSTANTS.UI, OAUTH_CONSTANTS.REQUIRED],
                },
                AppSecret: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_INSTAGRAM_INSIGHTS_APP_SECRET',
                  attributes: [OAUTH_CONSTANTS.SECRET, OAUTH_CONSTANTS.REQUIRED],
                },
                // The Facebook Login for Business configuration: it names the permissions and
                // makes Meta return a system-user token. It replaces the scope list.
                ConfigId: {
                  type: 'string',
                  required: true,
                  store: 'env',
                  key: 'OAUTH_INSTAGRAM_INSIGHTS_CONFIG_ID',
                  attributes: [OAUTH_CONSTANTS.UI, OAUTH_CONSTANTS.REQUIRED],
                },
              },
              mapping: {
                AccessToken: {
                  type: 'string',
                  required: true,
                  store: 'secret',
                  key: 'accessToken',
                },
              },
            },
            items: {
              AccessToken: {
                isRequired: true,
                requiredType: 'string',
                label: 'Access Token',
                description:
                  'Meta access token with the instagram_basic and instagram_manage_insights permissions',
                attributes: [CONFIG_ATTRIBUTES.SECRET],
              },
            },
          },
        ],
      },
      AccountIDs: {
        isRequired: true,
        label: 'Instagram Account IDs',
        description:
          'Instagram professional accounts to fetch data from. If the list is empty, type the numeric account ID, not the @username',
        attributes: [CONFIG_ATTRIBUTES.DYNAMIC_OPTIONS, CONFIG_ATTRIBUTES.MULTIPLE],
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
        description: 'List of fields to fetch from Instagram API',
      },
      CreateEmptyTables: {
        requiredType: 'boolean',
        default: true,
        label: 'Create Empty Tables',
        description:
          'Create tables with all columns even if no data is returned from API (true/false)',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
      ReimportLookbackWindow: {
        requiredType: 'number',
        isRequired: true,
        default: 30,
        label: 'Reimport Lookback Window',
        description:
          'Number of days to look back when reimporting data. Metrics of a post or Reel keep growing after publication, so each run reads again the media published within this window',
        attributes: [CONFIG_ATTRIBUTES.ADVANCED],
      },
    };

    this._registerParameters();

    this.fieldsSchema = InstagramInsightsFieldsSchema;
    this._loggedOnce = new Set();
    // Metrics Meta refused in this run, as `scope:metric`; they are not asked for again.
    this._refusedMetrics = new Set();
  }

  // Account insights take one day per request. Media metrics are totals since publication,
  // so a media node reads the whole window of publication dates at once.
  getDateStrategy(nodeName) {
    return this.fieldsSchema[nodeName]?.mediaProductType
      ? DATE_STRATEGY.RANGE
      : DATE_STRATEGY.DAY_BY_DAY;
  }

  /**
   * Parse comma/semicolon-separated AccountIDs into [{ id }, ...].
   */
  getAccounts(context) {
    const accountIdsParam = context.getParameter('AccountIDs');
    if (!accountIdsParam?.value) return [null];
    return String(accountIdsParam.value)
      .split(/[,;]/)
      .map(s => s.trim())
      .filter(Boolean)
      .map(id => ({ id }));
  }

  /**
   * Lists the Instagram professional accounts shared with the access token.
   * @param {string} fieldName
   * @param {AbortSignal} [signal]
   * @returns {Promise<{options: Array<{value: string, label: string, url?: string}>, truncated: boolean}>}
   */
  async fetchFieldOptions(fieldName, signal) {
    if (fieldName !== 'AccountIDs') {
      throw new ConnectorConfigurationException(
        `Field '${fieldName}' does not provide dynamic options`
      );
    }
    // ponytail: this edge exists for the system-user token of Instagram API with Unified Login.
    // A Facebook Login user token lists accounts under /me/accounts; add that request if
    // members who paste such a token need the list. They can type the account ID meanwhile.
    const first = this._url('me/assigned_instagram_accounts', {
      fields: 'id,username',
      limit: INSTAGRAM_ACCOUNT_OPTIONS_PAGE,
    });

    const options = [];
    let truncated = false;
    for (let url = first; url && !truncated; ) {
      signal?.throwIfAborted();
      const page = await this.urlFetchJsonWithRetry(url, { signal });
      for (const account of page.data ?? []) {
        if (options.length >= INSTAGRAM_ACCOUNT_OPTIONS_MAX) {
          truncated = true;
          break;
        }
        const value = String(account.id);
        options.push(
          account.username
            ? {
                value,
                label: `@${account.username}`,
                url: `https://www.instagram.com/${account.username}/`,
              }
            : { value, label: value }
        );
      }
      url = page.paging?.next;
    }
    return { options, truncated };
  }

  /**
   * Exchanges the code of the Facebook Login for Business dialog for the access token of the
   * business that signed in, and names the Credential after the Instagram accounts it shared.
   * @param {{code: string}} credentials
   * @param {{AppId: string, AppSecret: string}} variables
   */
  async exchangeOauthCredentials(credentials, variables) {
    try {
      if (!credentials?.code) {
        throw new OauthFlowException({ message: 'Missing authorization code' });
      }
      // The code comes from the JavaScript SDK popup, so the exchange takes no redirect_uri.
      const token = await instagramOauthGet('oauth/access_token', {
        client_id: variables.AppId,
        client_secret: variables.AppSecret,
        code: credentials.code,
      });
      if (!token.access_token) {
        throw new OauthFlowException({ message: 'Missing access_token in exchange response' });
      }

      const access = { access_token: token.access_token };
      const [me, accounts] = await Promise.all([
        instagramOauthGet('me', { fields: 'id', ...access }),
        instagramOauthGet('me/assigned_instagram_accounts', {
          fields: 'id,username',
          limit: INSTAGRAM_CREDENTIAL_NAME_ACCOUNTS + 1,
          ...access,
        }),
      ]);
      const shared = accounts.data ?? [];
      if (shared.length === 0) {
        throw new OauthFlowException({
          message:
            'No Instagram account was shared. Sign in again and select the Instagram accounts to share.',
        });
      }
      const shown = shared
        .slice(0, INSTAGRAM_CREDENTIAL_NAME_ACCOUNTS)
        .map(account => (account.username ? `@${account.username}` : String(account.id)));
      const name = shared.length > shown.length ? `${shown.join(', ')} and more` : shown.join(', ');

      const oauthCredentials = OauthCredentialsDto.builder()
        .withUser({ id: me.id, name })
        .withSecret({ accessToken: token.access_token });
      // ponytail: the token never expires unless the login configuration says so, and then
      // Meta reports the lifetime here. Nothing renews it: the person signs in again. Renewal
      // is Meta's system-user token API, which needs business_management; add it if a
      // deployment has to use an expiring configuration.
      if (token.expires_in) oauthCredentials.withExpiresIn(token.expires_in);
      return oauthCredentials.build().toObject();
    } catch (error) {
      if (error instanceof OauthFlowException) throw error;
      throw new OauthFlowException({
        message: 'Failed to exchange the Instagram sign-in code',
        payload: error.message,
      });
    }
  }

  isValidToRetry(error) {
    return evaluateMetaGraphRetry(error).retry;
  }

  /**
   * Meta answers a token or permission problem with HTTP 400 and a code, not with 401/403.
   * It also types an invalid parameter (code 100) as OAuthException, so the type alone
   * cannot tell a credential problem from a request to fix: only the code can.
   *
   * @param {Error} error - The error to check
   * @return {boolean} True if the member has to reconnect or grant access
   */
  _isAuthError(error) {
    if (evaluateMetaGraphRetry(error).retry) {
      return false;
    }
    const code = Number(error.payload?.error?.code);
    return (
      INSTAGRAM_AUTH_ERROR_CODES.includes(code) ||
      (code >= INSTAGRAM_PERMISSION_ERROR_MIN && code <= INSTAGRAM_PERMISSION_ERROR_MAX) ||
      super._isAuthError(error)
    );
  }

  /**
   * AbstractConnector calls this once per account for `account`, once per account and day
   * for `account_insights`, and once per account and date window for the media nodes.
   * A media node hands each page to `onBatch`, which the engine writes at once.
   */
  async fetchData({ nodeName, accountId, fields = [], startDate, endDate, onBatch }) {
    // The ID is a part of the request path, so any other text would change the request. It is a
    // warning, because a retry cannot help and must not hold the checkpoint of the other accounts.
    if (!/^\d+$/.test(accountId)) {
      throw Object.assign(
        new Error(
          `Instagram Account ID must be a number, not a username or a link, got: ${accountId}`
        ),
        { isWarning: true }
      );
    }

    switch (nodeName) {
      case 'account':
        return this._fetchAccount(accountId, fields);
      case 'account_insights':
        return this._fetchAccountInsights(accountId, fields, startDate);
      case 'post_insights':
      case 'reel_insights':
        return this._fetchMediaInsights({
          nodeName,
          accountId,
          fields,
          startDate,
          endDate,
          onBatch,
        });
      default:
        throw new Error(`Unknown node: ${nodeName}`);
    }
  }

  async _fetchAccount(accountId, fields) {
    const schemaFields = this.fieldsSchema.account.fields;
    const apiFields = [...new Set(['id', ...fields])].filter(name => schemaFields[name]);
    const account = await this.urlFetchJsonWithRetry(
      this._url(accountId, { fields: apiFields.join(',') })
    );
    return [
      Object.fromEntries(
        apiFields.filter(name => account[name] !== undefined).map(name => [name, account[name]])
      ),
    ];
  }

  /**
   * One row with the totals of one day. Returns no row when Meta has no value for any of the
   * metrics, so that an import of a day Meta no longer keeps does not replace a row imported
   * earlier with empty values. A day for which Meta returns only some of the metrics still
   * gives a row, and the engine writes the missing ones as empty. Meta keeps `viewers` for a
   * shorter time than the other metrics (about 200 days against about 400 on 2026-12-28), so a
   * backfill of an old day empties values imported earlier; the run warns about it.
   */
  async _fetchAccountInsights(accountId, fields, date) {
    const schemaFields = this.fieldsSchema.account_insights.fields;
    const selected = fields.filter(field => schemaFields[field]?.metric);
    // The plain metrics go in one request and each breakdown in its own: Meta refuses the
    // whole request when one of its metrics does not support the breakdown.
    const fieldsByBreakdown = new Map();
    for (const name of selected) {
      const breakdown = schemaFields[name].breakdown?.name ?? '';
      fieldsByBreakdown.set(breakdown, [...(fieldsByBreakdown.get(breakdown) ?? []), name]);
    }

    const values = {};
    for (const [breakdown, names] of fieldsByBreakdown) {
      const metrics = [...new Set(names.map(name => schemaFields[name].metric))];
      const totals = await this._fetchAccountTotals(accountId, metrics, breakdown, date);
      for (const name of names) {
        const { metric, breakdown: split } = schemaFields[name];
        const total = totals[metric];
        const value = split ? this._breakdownValue(total, split.value) : total?.value;
        if (value !== undefined && value !== null) values[name] = value;
      }
    }

    if (Object.keys(values).length === 0) {
      this._logOnce(
        LOG_LEVEL.INFO,
        'Meta returned no account insights for some days of the window, so they have no row. ' +
          'A day starts at 07:00 or 08:00 UTC, and Meta can report it up to 48 hours late'
      );
      return [];
    }
    const missing = selected.filter(name => !(name in values));
    if (missing.length > 0 && Date.now() - Date.parse(`${date}T00:00:00Z`) > INSTAGRAM_LATE_REPORT_MS) {
      this._logOnce(
        LOG_LEVEL.WARN,
        `Meta returned no ${missing.join(', ')} for some older days of the window. These ` +
          'fields are written as empty for such a day and replace a value imported earlier, ' +
          'so do not backfill days Meta no longer keeps a metric for'
      );
    }
    return [{ date: new Date(`${date}T00:00:00Z`), account_id: String(accountId), ...values }];
  }

  /**
   * The totals of one day by metric name. When Meta refuses the combined request with code
   * 100, each metric is asked for alone and a refused one is left out with a warning. When
   * every metric is refused, the request is wrong and not a metric, so the import fails as it
   * does for a single metric.
   */
  async _fetchAccountTotals(accountId, metrics, breakdown, date) {
    const scope = `account_insights/${breakdown}`;
    const request = async asked => {
      const body = await this.urlFetchJsonWithRetry(
        this._url(`${accountId}/insights`, {
          metric: asked.join(','),
          period: 'day',
          metric_type: 'total_value',
          ...(breakdown && { breakdown }),
          ...this._dayWindow(date),
        })
      );
      return Object.fromEntries((body.data ?? []).map(item => [item.name, item.total_value]));
    };

    const asked = metrics.filter(metric => !this._refusedMetrics.has(`${scope}:${metric}`));
    if (asked.length === 0) return {};
    try {
      return await request(asked);
    } catch (error) {
      const isInvalidParameter =
        Number(error.payload?.error?.code) === INSTAGRAM_INVALID_PARAMETER_CODE;
      if (!isInvalidParameter || asked.length === 1) throw error;
      const { values, refused } = await this._requestMetricsOneByOne(scope, asked, request);
      if (refused.length === asked.length) throw error;
      for (const metric of refused) {
        this._logOnce(
          LOG_LEVEL.WARN,
          `Instagram does not return ${metric} for account insights, so it stays empty`
        );
      }
      return values;
    }
  }

  /**
   * Asks for each metric alone after Meta refused them together with code 100. A metric that
   * is refused while another one is answered is remembered for the rest of the run: then it
   * is the metric Meta does not support, and asking again costs a request each time.
   * @returns {Promise<{values: Object, refused: string[]}>}
   */
  async _requestMetricsOneByOne(scope, metrics, request) {
    const values = {};
    const refused = [];
    for (const metric of metrics) {
      try {
        Object.assign(values, await request([metric]));
      } catch (error) {
        if (Number(error.payload?.error?.code) !== INSTAGRAM_INVALID_PARAMETER_CODE) throw error;
        refused.push(metric);
      }
    }
    if (refused.length < metrics.length) {
      for (const metric of refused) this._refusedMetrics.add(`${scope}:${metric}`);
    }
    return { values, refused };
  }

  /** The part of a broken-down total whose dimension value is `dimensionValue`. */
  _breakdownValue(total, dimensionValue) {
    return (total?.breakdowns ?? [])
      .flatMap(breakdown => breakdown.results ?? [])
      .find(result =>
        (result.dimension_values ?? []).some(
          value => String(value).toUpperCase() === dimensionValue
        )
      )?.value;
  }

  /**
   * One row per media of the node's product type published in [startDate, endDate], with
   * its metrics as totals since publication.
   */
  async _fetchMediaInsights({ nodeName, accountId, fields, startDate, endDate, onBatch }) {
    const node = this.fieldsSchema[nodeName];
    const selected = fields.filter(name => node.fields[name]);
    const mediaFields = [
      ...new Set([
        ...INSTAGRAM_MEDIA_BASE_FIELDS,
        ...selected.map(name => node.fields[name].mediaField).filter(Boolean),
      ]),
    ];
    const metrics = selected.map(name => node.fields[name].metric).filter(Boolean);
    const stats = { media: 0, withoutInsights: 0, missing: 0 };
    const rows = [];

    let url = this._url(`${accountId}/media`, {
      fields: mediaFields.join(','),
      since: this._dayWindow(startDate).since,
      until: this._dayWindow(endDate).until,
      limit: INSTAGRAM_MEDIA_PAGE,
    });
    while (url) {
      const page = await this.urlFetchJsonWithRetry(url);
      const batch = [];
      for (const media of page.data ?? []) {
        // The API reports timestamps in UTC, so the first ten characters are the UTC day.
        const publishedDate = String(media.timestamp).slice(0, 10);
        // The list holds every product type, and `since`/`until` are checked here too: a
        // media outside the window must not cost an insights request.
        if (
          media.media_product_type !== node.mediaProductType ||
          publishedDate < startDate ||
          publishedDate > endDate
        ) {
          continue;
        }
        // ponytail: one insights request per media. On 2026-12-28 Meta also answered
        // `insights.metric(...)` as a field of the media list, ten media in one request.
        // Switch to it if the request count hurts, after checking what it returns for a
        // media without insights.
        const values = await this._fetchMediaMetrics(media, metrics, stats);
        // A media Meta no longer has: a row of empty metrics would replace the totals of
        // earlier runs, and no later run lists the media again to restore them.
        if (!values) continue;
        batch.push(this._mediaRow({ node, selected, media, accountId, publishedDate, values }));
      }
      stats.media += batch.length;
      if (onBatch && batch.length) await onBatch(batch);
      else rows.push(...batch);
      url = page.paging?.next;
    }

    if (stats.withoutInsights > 0) {
      this.context.log(
        LOG_LEVEL.INFO,
        `${stats.withoutInsights} of ${stats.media} media in ${nodeName} have no insights and ` +
          'keep empty metrics: Meta has none for media published before the account became ' +
          'a professional one'
      );
    }
    if (stats.missing > 0) {
      this.context.log(
        LOG_LEVEL.WARN,
        `${stats.missing} media in ${nodeName} got no row in this run: Meta listed them and then ` +
          'answered that they do not exist or that the token cannot read them. A media deleted ' +
          'during the import does this; rows imported earlier are kept'
      );
    }
    return rows;
  }

  _mediaRow({ node, selected, media, accountId, publishedDate, values }) {
    const filledBySource = {
      account_id: String(accountId),
      fetched_at: new Date(),
    };
    // The unique keys are written even when they are not selected.
    const row = {
      published_date: new Date(`${publishedDate}T00:00:00Z`),
      media_id: String(media.id),
    };
    for (const name of selected) {
      if (name in row) continue;
      const field = node.fields[name];
      if (field.metric) row[name] = values[field.metric] ?? null;
      else if (!field.mediaField) row[name] = filledBySource[name] ?? null;
      else if (field.type === DATA_TYPES.TIMESTAMP) {
        row[name] = DateUtils.parseDate(media[field.mediaField]);
      } else row[name] = media[field.mediaField] ?? null;
    }
    return row;
  }

  /**
   * The lifetime metrics of one media, by metric name. A media published before the account
   * became professional gives an empty object, a media Meta no longer has gives null, and any
   * other failure is thrown.
   *
   * Meta refuses the whole request when one metric is not available for the media. On
   * 2026-12-28 it accepted every metric of the schema for a photo, a carousel, a feed video
   * and a Reel, so the fallback is the path for a metric Meta stops returning later: each
   * metric is asked for alone and a refused one stays empty. A selection of refused metrics
   * only gives the same result as a mixed one: the row with empty metrics and a warning, not a
   * run that fails on this media every time.
   */
  async _fetchMediaMetrics(media, metrics, stats) {
    // ponytail: remembered per media type and product. If the warning shows that Meta
    // refuses a metric for a whole media type, give that type its own metric list in the
    // schema instead.
    const scope = `${media.media_product_type}/${media.media_type}`;
    const request = asked => this._requestMediaInsights(media.id, asked);
    const asked = metrics.filter(metric => !this._refusedMetrics.has(`${scope}:${metric}`));
    if (asked.length === 0) return {};
    try {
      return await request(asked);
    } catch (error) {
      const graphError = error.payload?.error ?? {};
      const code = Number(graphError.code);
      const subcode = Number(graphError.error_subcode);
      if (subcode === INSTAGRAM_BEFORE_PROFESSIONAL_SUBCODE) {
        stats.withoutInsights += 1;
        return {};
      }
      if (code !== INSTAGRAM_INVALID_PARAMETER_CODE) throw error;
      if (subcode === INSTAGRAM_MISSING_OBJECT_SUBCODE) {
        stats.missing += 1;
        return null;
      }
      if (asked.length === 1) {
        this._noteRefusedMetric(media, asked[0]);
        return {};
      }
      const { values, refused } = await this._requestMetricsOneByOne(scope, asked, request);
      for (const metric of refused) this._noteRefusedMetric(media, metric);
      return values;
    }
  }

  _noteRefusedMetric(media, metric) {
    this._logOnce(
      LOG_LEVEL.WARN,
      `Instagram does not return ${metric} for ${media.media_type} media in ` +
        `${media.media_product_type}, so it stays empty for them`
    );
  }

  async _requestMediaInsights(mediaId, metrics) {
    const body = await this.urlFetchJsonWithRetry(
      this._url(`${mediaId}/insights`, { metric: metrics.join(',') })
    );
    return Object.fromEntries(
      (body.data ?? [])
        .map(item => [item.name, item.values?.[0]?.value ?? item.total_value?.value])
        .filter(([, value]) => value !== undefined && value !== null)
    );
  }

  /**
   * `since` and `until` of one UTC day, as Unix timestamps.
   * Meta keeps each of its days, which run on Pacific Time, under the moment the day starts:
   * 07:00 or 08:00 UTC of the same date (the API names it `end_time`). A total covers every
   * day whose start lies in [since, until], so 24 hours from 00:00 UTC hold exactly one of
   * them, with daylight saving or without. Checked on a live account on 2026-12-28.
   */
  _dayWindow(date) {
    const since = Date.parse(`${date}T00:00:00Z`) / 1000;
    return { since, until: since + SECONDS_IN_DAY };
  }

  _url(path, params) {
    const url = new URL(`${INSTAGRAM_GRAPH_URL}/${path}`);
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value);
    }
    url.searchParams.set('access_token', this._getAccessToken());
    return url.toString();
  }

  _getAccessToken() {
    return this.context.getParameter('AuthType')?.items?.AccessToken?.value;
  }

  /** Logs a message once per run: the same note for every day or media buries the rest. */
  _logOnce(level, message) {
    if (this._loggedOnce.has(message)) return;
    this._loggedOnce.add(message);
    this.context.log(level, message);
  }
}
