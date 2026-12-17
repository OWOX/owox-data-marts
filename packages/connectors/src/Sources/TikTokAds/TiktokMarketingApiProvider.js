/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

class TiktokMarketingApiProvider {
  /**
   * @param {string} appId
   * @param {string} accessToken
   * @param {string} appSecret
   * @param {boolean} [isSandbox]
   * @param {object|null} [context] - Run context, for the retry notices.
   * @param {{maxAttempts?: number, initialDelay?: number}} [retry] - Total attempts for a
   *   failed request and the wait before the first retry, in milliseconds. The source passes
   *   the connector's settings; the provider's own defaults apply when it passes none.
   */
  constructor(appId, accessToken, appSecret, isSandbox = false, context = null, retry = {}) {
    // Constants
    this.BASE_URL = 'https://business-api.tiktok.com/open_api/';
    this.SANDBOX_BASE_URL = 'https://sandbox-ads.tiktok.com/open_api/';
    this.API_VERSION = 'v1.3';
    this.MAX_STRING_LENGTH = 50000;
    this.MAX_RETRIES = 3;
    this.INITIAL_BACKOFF = 1000;
    this.SUCCESS_CODE = 0;
    this.RATE_LIMIT_CODE = 40100;
    // TikTok: "Return codes starting with 5 indicate service errors"; 60001 is maintenance.
    this.SERVICE_ERROR_MIN_CODE = 50000;
    this.SUCCESS_RESPONSE_CODE = 200;
    this.SERVER_ERROR_MIN_STATUS = 500;
    // Request Timeout and Too Many Requests: the two client statuses a retry can fix.
    this.RETRYABLE_CLIENT_STATUSES = [408, 429];
    // As AbstractSource keeps of an error body: enough to read the reason, not a whole page.
    this.MAX_ERROR_BODY_LENGTH = 300;

    this.appId = appId;
    this.accessToken = accessToken;
    this.appSecret = appSecret;
    this.isSandbox = isSandbox;
    this.context = context;
    this.maxAttempts = retry.maxAttempts ?? this.MAX_RETRIES;
    this.initialDelay = retry.initialDelay ?? this.INITIAL_BACKOFF;
    this.currentAdvertiserId = null;
  }

  /**
   * Writes a notice to the run's structured log, falling back to stderr (never
   * stdout, to avoid the host's message parser) when constructed without a
   * context. INFO, as AbstractSource logs its retries: a retry is not a run
   * outcome, and at WARN the backend lists it among the run's warnings.
   *
   * @param {string} message - Notice text.
   */
  _logInfo(message) {
    if (this.context && typeof this.context.log === 'function') {
      this.context.log(LOG_LEVEL.INFO, message);
    } else {
      console.warn(message);
    }
  }

  getBaseUrl() {
    return this.isSandbox ? this.SANDBOX_BASE_URL : this.BASE_URL;
  }

  getApiVersion() {
    return this.API_VERSION;
  }

  /**
   * Sends a request, repeating it when the failure is on TikTok's side: a
   * throttled call, a service error, an HTTP 5xx, or no answer at all. An error
   * that a retry cannot fix (a wrong parameter, a missing permission) is thrown
   * at once.
   */
  async makeRequest(options) {
    const { url, method, data } = options;
    const request = {
      method: method,
      headers: {
        'Access-Token': this.accessToken,
        'Content-Type': 'application/json',
      },
      body: data ? JSON.stringify(data) : null,
    };

    for (let attempt = 1; ; attempt++) {
      try {
        return await this._sendOnce(url, request);
      } catch (error) {
        // The final failure is not logged here: the caller knows whether it ends the import
        // and for which advertiser (TikTokAdsSource.onAccountError).
        if (error.isRetryable !== true || attempt >= this.maxAttempts) throw error;

        const delay = Math.round(AsyncUtils.backoffDelay(this.initialDelay, attempt));
        const requestId = error.requestId ? `, request ID ${error.requestId}` : '';
        const advertiser = this.currentAdvertiserId
          ? ` for advertiser ${this.currentAdvertiserId}`
          : '';
        this._logInfo(
          `${error.message}${requestId}. Retrying${advertiser} in ${delay}ms ` +
            `(attempt ${attempt}/${this.maxAttempts})`
        );
        await AsyncUtils.delay(delay);
      }
    }
  }

  /**
   * Sends the request once and returns TikTok's answer when it reports success.
   * Any other outcome is thrown as an error whose `isRetryable` says whether
   * repeating the request can help.
   *
   * @param {string} url
   * @param {object} request - fetch options.
   * @returns {Promise<object>} TikTok's answer, `code` 0.
   */
  async _sendOnce(url, request) {
    let status;
    let text;
    try {
      const response = await fetch(url, request);
      status = response.status;
      text = await response.text();
    } catch (error) {
      // No answer arrived, or it broke off while being read. fetch puts the network reason in
      // `cause`; without one it refused to send the request, for example for an invalid header.
      error.isRetryable = Boolean(error.cause);
      error.message = AbstractSource.describeFetchError(error);
      throw error;
    }

    let answer = null;
    try {
      const parsed = JSON.parse(text);
      // TikTok wraps every answer, also a failed one, in an object with a numeric return code.
      if (typeof parsed?.code === 'number') answer = parsed;
    } catch {
      // Not JSON: a gateway page or a body that was cut off. _apiError reports it by status.
    }

    if (status === this.SUCCESS_RESPONSE_CODE && answer?.code === this.SUCCESS_CODE) return answer;
    throw this._apiError(status, text, answer);
  }

  /**
   * Builds the error for an answer that is not a success.
   *
   * The text has to stay the same from one call to the next: the engine recognises an
   * account that keeps failing by the text of its error. So TikTok's request ID, which
   * differs on every call, goes to `requestId`, and a body without a TikTok code is cut short.
   *
   * @param {number} status - HTTP status.
   * @param {string} text - Raw body.
   * @param {object|null} answer - The parsed body when it carries a TikTok return code.
   * @returns {Error}
   */
  _apiError(status, text, answer) {
    const reason = answer
      ? `${answer.message} (code ${answer.code})`
      : `HTTP ${status}: ${text.slice(0, this.MAX_ERROR_BODY_LENGTH)}`;
    const error = new Error(`TikTok API error: ${reason}`);
    error.requestId = answer?.request_id;
    // Matched on message text because TikTok's Business API docs don't publish
    // reliable numeric codes for these; switch to the code if they ever do
    error.isWarning = /No permission to operate advertiser|doesn't exist or has been deleted/.test(
      answer?.message ?? ''
    );

    const isRetryableStatus =
      status >= this.SERVER_ERROR_MIN_STATUS || this.RETRYABLE_CLIENT_STATUSES.includes(status);
    const isRetryableAnswer = answer
      ? answer.code === this.RATE_LIMIT_CODE || answer.code >= this.SERVICE_ERROR_MIN_CODE
      : // HTTP 200 without TikTok's wrapper is a broken answer, not a refusal.
        status === this.SUCCESS_RESPONSE_CODE;
    error.isRetryable = isRetryableStatus || isRetryableAnswer;
    return error;
  }

  async handlePagination(endpoint, params = {}) {
    let allData = [];
    let page = 1;
    let hasMorePages = true;
    const pageSize = 100;

    while (hasMorePages) {
      const paginatedParams = { ...params, page, page_size: pageSize };
      const url = this.buildUrl(endpoint, paginatedParams);
      const response = await this.makeRequest({ url, method: 'GET' });

      const pageData = response.data.list || [];
      allData = allData.concat(pageData);

      const total = response.data.page_info ? response.data.page_info.total_number : 0;
      const currentCount = page * pageSize;
      hasMorePages = currentCount < total && pageData.length > 0;
      page++;

      if (hasMorePages) {
        await AsyncUtils.delay(100);
      }
    }

    return allData;
  }

  buildUrl(endpoint, params = {}) {
    let url = `${this.getBaseUrl()}${this.getApiVersion()}/${endpoint}`;
    const queryParams = [];

    for (const [key, value] of Object.entries(params)) {
      if (value !== null && value !== undefined) {
        if (typeof value === 'object') {
          queryParams.push(`${key}=${encodeURIComponent(JSON.stringify(value))}`);
        } else {
          queryParams.push(`${key}=${encodeURIComponent(value)}`);
        }
      }
    }

    if (queryParams.length > 0) {
      url += '?' + queryParams.join('&');
    }

    return url;
  }

  getValidAdInsightsMetrics() {
    return [
      // Parent-hierarchy IDs — at AUCTION_AD level TikTok returns these only when
      // requested as `metrics`; passing them in `dimensions` is rejected at this level.
      'campaign_id',
      'adgroup_id',

      // Cost metrics
      'spend',
      'cpc',
      'cpm',
      'cpr',
      'cpa',
      'cost_per_1000_reached',

      // Performance metrics
      'impressions',
      'clicks',
      'ctr',
      'reach',
      'frequency',
      'viewable_impression',
      'viewable_rate',
      'video_play_actions',
      'video_watched_2s',
      'video_watched_6s',
      'average_video_play',
      'average_video_play_per_user',
      'video_views_p25',
      'video_views_p50',
      'video_views_p75',
      'video_views_p100',
      'profile_visits',
      'profile_visits_rate',
      'likes',
      'comments',
      'shares',
      'follows',
      'landing_page_views',

      // Conversion metrics
      'conversion',
      'cost_per_conversion',
      'conversion_rate',
      'conversion_1d_click',
      'conversion_7d_click',
      'conversion_28d_click',
    ];
  }

  async getAdvertisers(advertiserIds) {
    if (!this.appId || !this.appSecret) {
      throw new Error('To fetch advertiser data, both AppId and AppSecret must be provided.');
    }

    this.currentAdvertiserId = typeof advertiserIds === 'string' ? advertiserIds : null;
    const params = {
      advertiser_ids: advertiserIds,
      app_id: this.appId,
      secret: this.appSecret,
    };

    const url = this.buildUrl('oauth2/advertiser/get/', params);
    const response = await this.makeRequest({ url, method: 'GET' });
    return response.data.list;
  }

  async getCampaigns(advertiserId, fields = [], filtering = null) {
    this.currentAdvertiserId = advertiserId;
    const params = {
      advertiser_id: advertiserId,
      fields: fields,
      filtering: filtering,
    };

    return await this.handlePagination('campaign/get/', params);
  }

  async getAdGroups(advertiserId, fields = [], filtering = null) {
    this.currentAdvertiserId = advertiserId;
    const params = {
      advertiser_id: advertiserId,
      fields: fields,
      filtering: filtering,
    };

    return await this.handlePagination('adgroup/get/', params);
  }

  async getAds(advertiserId, fields = [], filtering = null) {
    this.currentAdvertiserId = advertiserId;
    const params = {
      advertiser_id: advertiserId,
      fields: fields,
      filtering: filtering,
    };

    return await this.handlePagination('ad/get/', params);
  }

  async getAdInsights(options) {
    const { advertiserId, dataLevel, dimensions, metrics, startDate, endDate } = options;
    this.currentAdvertiserId = advertiserId;
    const params = {
      advertiser_id: advertiserId,
      report_type: 'BASIC',
      dimensions: dimensions,
      metrics: metrics,
      data_level: dataLevel,
      start_date: startDate,
      end_date: endDate,
    };

    return await this.handlePagination('report/integrated/get/', params);
  }

  async getAudiences(advertiserId) {
    this.currentAdvertiserId = advertiserId;
    const params = {
      advertiser_id: advertiserId,
    };

    return await this.handlePagination('dmp/custom_audience/list/', params);
  }
}
