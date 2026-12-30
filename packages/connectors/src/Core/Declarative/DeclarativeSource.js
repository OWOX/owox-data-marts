/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

import { AbstractSource } from '../AbstractSource.js';
import { TemplateEngine } from './TemplateEngine.js';
import { SsrfGuard } from './SsrfGuard.js';
import { Authenticator } from './Authenticator.js';
import { Requester } from './Requester.js';
import { FieldCaster } from './FieldCaster.js';
import { formatCursorDate } from './dateFormat.js';
import { Transformer } from './Transformer.js';
import { ErrorHandler, retryAfterDelayMs } from './ErrorHandler.js';
import { AccountResolver } from './AccountResolver.js';
import { RetrieverFactory } from './RetrieverFactory.js';
import { createRateLimiter } from './rateLimiter.js';
import { RecordFilter } from './RecordFilter.js';
import { ManifestParser } from './ManifestParser.js';
import { sliceOf } from './recordSlices.js';
import { setPathSafe } from './pathUtils.js';
import { finishSliceScope, readSliceCheckpoint, sliceCheckpointHash } from './sliceCheckpoint.js';
import { isTimeSeriesManifestNode, nodeDateStrategy } from './timeSeries.js';
import {
  PARAMETER_OWNER,
  DATE_STRATEGY,
  LOG_LEVEL,
  CONFIG_ATTRIBUTES,
} from '../../Constants/CommonConstants.js';
import { SampleEvent } from '../Events/SampleEvent.js';
import {
  GENERATED_REFRESH_TOKEN_CONFIG_FIELD,
  GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD,
} from '../../Constants/CredentialConstants.js';

// Canonical storage-layer field types (UPPERCASE DATA_TYPES). Declared locally
// because the DATA_TYPES constant (Constants/DataTypes.js) is a bundle-global with
// no ES export, and this module is unit-tested in isolation.
const STORAGE_FIELD_TYPES = new Set([
  'STRING',
  'BOOLEAN',
  'INTEGER',
  'NUMBER',
  'DATE',
  'DATETIME',
  'TIME',
  'TIMESTAMP',
  'ARRAY',
  'OBJECT',
]);

// A picker shows this many options; the 2,001st only proves the list is longer.
const FIELD_OPTIONS_MAX = 2000;
const FIELD_OPTIONS_MAX_PAGES = 100;
const FIELD_OPTIONS_MAX_SLICES = 100;
const FIELD_OPTION_MAX_LENGTH = 200;

/**
 * Normalizes a manifest field type to the canonical UPPERCASE vocabulary the
 * storage layer expects. Manifest fields are authored in lowercase (JSON-schema
 * style, e.g. "integer") via the no-code builder, but the storage `_convertTypeToStorageType`
 * switches on UPPERCASE DATA_TYPES and throws on anything else. Bundled sources
 * already emit uppercase. Unknown/missing types fall back to STRING so a
 * hand-authored manifest never crashes a run mid-flight.
 * @param {unknown} type
 * @returns {string}
 */
function toStorageFieldType(type) {
  if (!type) return 'STRING';
  const upper = String(type).toUpperCase();
  return STORAGE_FIELD_TYPES.has(upper) ? upper : 'STRING';
}

/**
 * A connector defined entirely by a declarative manifest. Implements the
 * AbstractSource hook contract by compiling the manifest; AbstractConnector
 * orchestrates it like any other Source.
 */
export class DeclarativeSource extends AbstractSource {
  /**
   * @param {import('../AbstractContext.js').AbstractContext} context
   * @param {object} model - ManifestModel from ManifestParser
   * @param {object} [options={}] - optional run limits
   * @param {number} [options.maxPages] - cap page count (e.g. for live-test runs)
   * @param {number} [options.maxRows]  - cap row count (e.g. for live-test runs)
   */
  constructor(context, model, options = {}) {
    super(context);
    this.model = model;
    this.templateEngine = new TemplateEngine();
    this.ssrfGuard = new SsrfGuard(model.allowedHosts, {
      plainHttpHosts: model.plainHttpHosts,
      context,
    });
    this.rateLimiter = createRateLimiter(model.rateLimit);

    this.parameters = model.parameters || {};
    // The storage's settings share this context, and the manifest is written by whoever
    // authors the connector: getParameter would return the storage's setting, credentials
    // included, for a parameter with the same name.
    for (const name of Object.keys(this.parameters)) {
      if (context.storageConfig?.[name] !== undefined) {
        throw new Error(
          `Parameter "${name}" has the same name as a setting of the destination storage. ` +
            `Rename it in the connector.`
        );
      }
    }
    // A Credential's values, and the token they buy, stay inside requests.
    this._keyParameters = context.keyParameters ?? new Set();
    // Read before registerParameters, which adds the default values of the manifest.
    const suppliedKeys = [...this._keyParameters].filter(
      name => context.sourceConfig?.[name] !== undefined
    );
    context.registerParameters(this.parameters, PARAMETER_OWNER.SOURCE);
    // A new refresh token is saved to the Credential only when it replaces one of these.
    this._credentialValues = new Set(suppliedKeys.map(name => context.sourceConfig[name]?.value));
    this._keyParameterMisuse = this._keyParameters.size
      ? new ManifestParser().keyParameterMisuse(model, this._keyParameters)
      : [];

    this.fieldsSchema = this._compileNodes(model.nodes);
    this.runLimits = {
      maxPages: options.maxPages,
      maxRows: options.maxRows,
      maxSlices: options.maxSlices,
    };
    this.emitSample = Boolean(options.emitSample);
    this.sampleSize = options.sampleSize ?? 3;
    this._sampleEmitted = false;
    this._activeErrorHandler = null;
    this._pendingBackoff = null;
    // Run-scoped access-token cache, handed to every Authenticator this source
    // builds. It has to live HERE rather than on the Authenticator because
    // fetchData constructs a fresh Authenticator per node x account x date
    // slice: a per-instance cache never survives to a second use, so an
    // incremental backfill re-authenticated on every slice. Entries are keyed by
    // the rendered token request (Authenticator._tokenCacheKey), so accounts
    // with different credentials cannot see each other's tokens; one Map per
    // source instance additionally means it cannot outlive the run.
    this._tokenCache = new Map();
    // nodeName -> { tag, count } of raw records over the run, for onImportComplete.
    this._extractedByNode = new Map();
    // Nodes whose rows an earlier attempt of this run loaded in part or in full.
    this._checkpointSkippedNodes = new Set();
    this._sliceCheckpoint = null;
    this._resumeFrom = null;
    this._now = () => Date.now();
  }

  _compileNodes(nodes = {}) {
    const schema = {};
    for (const [name, node] of Object.entries(nodes)) {
      schema[name] = {
        fields: this._normalizeFieldTypes(node.fields || {}),
        uniqueKeys: node.uniqueKeys || [],
        defaultFields: node.defaultFields || Object.keys(node.fields || {}),
        destinationName: node.destinationName || name,
        // Inferred, not just copied: a node that declares an `incremental`
        // strategy is time-series whether or not it also spells out
        // `isTimeSeries` (see timeSeries.js for why both spellings had to be
        // accepted). ManifestParser gates the StartDate/EndDate backfill
        // parameters on the same predicate so the two cannot disagree.
        isTimeSeries: isTimeSeriesManifestNode(node),
        // Opts the node into AbstractConnector's full-refresh mode: the snapshot
        // replaces the destination table outright, so rows removed upstream are
        // removed downstream too. Without this a manifest could not express what
        // the bundled Google Sheets source does.
        isFullRefresh: Boolean(node.isFullRefresh),
        overview: node.overview || '',
      };
    }
    return schema;
  }

  /**
   * Returns a copy of the node's fields with each `type` normalized to the
   * canonical storage vocabulary (UPPERCASE). New objects are returned so the raw
   * manifest (`this.model.nodes`) keeps its authored lowercase types — FieldCaster
   * reads those directly and switches on the lowercase vocabulary.
   */
  _normalizeFieldTypes(fields) {
    const out = {};
    for (const [fieldName, def] of Object.entries(fields)) {
      out[fieldName] = { ...(def || {}), type: toStorageFieldType(def?.type) };
    }
    return out;
  }

  // --- hooks ---

  getAccounts(context) {
    this._refuseKeyParameterMisuse(null);
    const accountsConfig = this.model.accounts || null;
    const resolver = new AccountResolver(accountsConfig, () =>
      accountsConfig
        ? this.templateEngine.render(accountsConfig.from, this._dataScope(this._baseScope()))
        : ''
    );
    return resolver.resolve();
  }

  getDateStrategy(nodeName) {
    return nodeDateStrategy(this.model.nodes[nodeName]);
  }

  getEndLagDays(nodeName) {
    const node = this.model.nodes[nodeName];
    if (nodeDateStrategy(node) === DATE_STRATEGY.NONE) return 0;
    return node.incremental.endLagDays ?? 0;
  }

  async fetchData({
    nodeName,
    fields,
    accountId,
    startDate,
    endDate,
    onBatch,
    batch,
    destinationParameters,
  }) {
    const node = this.model.nodes[nodeName];
    if (!node) throw new Error(`DeclarativeSource: unknown node "${nodeName}"`);
    this._refuseKeyParameterMisuse(nodeName);

    const scope = this._scope({ accountId, startDate, endDate, fields });

    // Inject the date window: into the submit body for async, into the request
    // (query) for sync.
    let nodeForRetriever = node;
    if (node.retriever?.type === 'async') {
      const submit = this._withDateWindow(
        node.retriever.submit,
        node.incremental,
        startDate,
        endDate
      );
      nodeForRetriever = { ...node, retriever: { ...node.retriever, submit } };
    } else {
      const requestSpec = this._withDateWindow(node.request, node.incremental, startDate, endDate);
      nodeForRetriever = { ...node, request: requestSpec };
    }

    // Per-node error policy. _activeErrorHandler / _pendingBackoff are
    // instance fields read later by the isValidToRetry / calculateBackoff
    // overrides. This is race-free ONLY because AbstractConnector.run processes
    // nodes strictly sequentially (one awaited fetchData per source instance at
    // a time) — do not introduce concurrent fetchData on the same instance.
    const isSync = node.retriever?.type !== 'async';
    this._activeErrorHandler =
      isSync && node.errorHandler ? new ErrorHandler(node.errorHandler) : null;
    this._pendingBackoff = null;

    const requester = this._buildRequester({
      responseFormat: node.recordSelector?.responseFormat,
      nodeName,
    });
    const retriever = RetrieverFactory.build(
      nodeForRetriever,
      {
        requester,
        httpClient: this,
        ssrfGuard: this.ssrfGuard,
        context: this.context,
      },
      this.runLimits
    );

    if (node.partitionRouter && onBatch && !this.emitSample && this.context.env?.runId) {
      return this._fetchSliceBatches(retriever, scope, node, {
        nodeName,
        fields,
        accountId,
        startDate,
        endDate,
        onBatch,
        batch,
        destinationParameters,
      });
    }
    const rawRecords = await retriever.run(scope);
    this._countExtracted(nodeName, rawRecords.length);
    return this._processRecords(rawRecords, node, scope, fields);
  }

  /** Writes the node in batches and checkpoints each, so a resumed run skips what it wrote. */
  async _fetchSliceBatches(
    retriever,
    scope,
    node,
    { nodeName, fields, accountId, startDate, endDate, onBatch, batch, destinationParameters }
  ) {
    // Same values as AbstractStorage.RESUME_BATCH; the engine passes the storage's own value.
    batch = { rows: 2500, ms: 120000, ...batch };
    const account = accountId == null ? '' : ` (account ${accountId})`;
    const fingerprint = this._nodeFingerprint(node, fields, scope, destinationParameters);
    const scopeKey = [nodeName, accountId, startDate, endDate, fingerprint].join('|');
    if (!this._sliceCheckpoint) {
      this._sliceCheckpoint = readSliceCheckpoint(
        this.context.runConfig?.state?.sliceCheckpoint,
        this.context.env.runId
      );
      // Resume decisions read only what an earlier attempt saved, never this attempt's writes.
      this._resumeFrom = {
        done: new Set(this._sliceCheckpoint.done),
        current: this._sliceCheckpoint.current,
      };
    }
    if (this._resumeFrom.done.has(scopeKey)) {
      this._checkpointSkippedNodes.add(nodeName);
      this.context.log(
        LOG_LEVEL.INFO,
        `Node "${nodeName}"${account}: an earlier attempt of this run already loaded it. Skipped.`
      );
      return [];
    }

    let slices = 0;
    let hash = '';
    let parts = [];
    let buffered = 0;
    let extracted = 0;
    let checkpointedAt = this._now();
    const write = async () => {
      const count = extracted;
      const rows = parts.flat();
      parts = [];
      buffered = 0;
      extracted = 0;
      if (rows.length > 0) await onBatch(rows);
      this._countExtracted(nodeName, count);
    };
    const checkpoint = sliceCheckpoint => {
      this._sliceCheckpoint = sliceCheckpoint;
      this.context.updateState({ sliceCheckpoint });
      checkpointedAt = this._now();
    };

    await retriever.run(scope, {
      onSliceList: sliceValues => {
        slices = sliceValues.length;
        hash = sliceCheckpointHash(JSON.stringify(sliceValues));
        const current = this._resumeFrom.current;
        if (current?.scope !== scopeKey || current.slices !== slices || current.hash !== hash) {
          return 0;
        }
        this._resumeFrom.current = null;
        this._checkpointSkippedNodes.add(nodeName);
        this.context.log(
          LOG_LEVEL.INFO,
          `Node "${nodeName}"${account}: resuming at slice ${current.next + 1} of ${slices}. ` +
            `An earlier attempt of this run loaded the slices before it.`
        );
        return current.next;
      },
      onSlice: async (records, index) => {
        extracted += records.length;
        const rows = this._processRecords(records, node, scope, fields);
        parts.push(rows);
        buffered += rows.length;
        if (buffered < batch.rows && this._now() - checkpointedAt < batch.ms) return;
        await write();
        const current = { scope: scopeKey, slices, hash, next: index + 1 };
        checkpoint({ ...this._sliceCheckpoint, current });
      },
    });
    await write();
    checkpoint(finishSliceScope(this._sliceCheckpoint, scopeKey));
    return [];
  }

  /** Changes with an edit of the node or manifest, its fields, a parameter value or the destination. */
  _nodeFingerprint(node, fields, scope, destinationParameters = []) {
    const parameters = { ...this._dataScope(scope).parameters };
    // A rotated refresh token is the same grant, and the next attempt gets the rotated one.
    delete parameters[GENERATED_REFRESH_TOKEN_CONFIG_FIELD];
    const destination = ['DestinationTableName', ...destinationParameters].map(
      name => this.context.getParameter(name)?.value ?? null
    );
    // plainHttpHosts repeats the addresses of the manifest, and with it in the hash a run that an
    // older version interrupted would not resume.
    const manifest = { ...this.model, nodes: undefined, plainHttpHosts: undefined };
    return sliceCheckpointHash(
      JSON.stringify([node, fields ?? null, parameters, destination, manifest])
    );
  }

  _countExtracted(nodeName, count) {
    const tag = this.context.getParameter('DestinationTableName')?.value ?? nodeName;
    this._extractedByNode.set(nodeName, {
      tag,
      count: (this._extractedByNode.get(nodeName)?.count ?? 0) + count,
    });
    if (count > 0) this.context.emitAnalytics('rows_extracted', count, { node: tag });
  }

  _processRecords(rawRecords, node, scope, fields) {
    const dataScope = this._dataScope(scope);
    const recordFilters = [].concat(node.recordFilter ?? []).map(c => new RecordFilter(c));
    const filtered = recordFilters.length
      ? rawRecords.filter(r => recordFilters.every(f => f.keep(r, dataScope)))
      : rawRecords;
    const records = new Transformer(node.transformations || [], this.templateEngine).transform(
      filtered,
      dataScope
    );
    if (this.emitSample && !this._sampleEmitted) {
      this._sampleEmitted = true;
      this.context.emit(new SampleEvent(records.slice(0, this.sampleSize)));
    }
    return this._selectFields(new FieldCaster(node.fields || {}).cast(records), node, fields);
  }

  _buildRequester({ responseFormat, nodeName }) {
    const auth = new Authenticator(
      this.model.authentication || null,
      this.templateEngine,
      this.ssrfGuard,
      {
        // Survives this call: the Authenticator itself does not (a fresh one is
        // built per fetchData), so the ACCESS token cache is owned by the source
        // and passed down. See the constructor for why it is keyed, not shared
        // blindly.
        tokenCache: this._tokenCache,
        // The Authenticator stays context-free: it reports a provider-rotated
        // refresh token here. A fresh Authenticator is constructed on every
        // fetchData call (this line runs per-node), so the token must ALSO be
        // written into the run's GeneratedRefreshToken context parameter — not
        // just forwarded to the host — or a later node in this same run would
        // rebuild its scope from the still-stale manifest-configured value (see
        // _setGeneratedRefreshToken / _baseScope).
        onCredentialsUpdate: (credentials, replaced) => {
          const rotated = credentials?.[GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD];
          if (rotated) this._setGeneratedRefreshToken(rotated);
          if (this._keyParameters.size) {
            if (!this._credentialValues.has(replaced)) {
              if (!this._unsavedTokenLogged) {
                this._unsavedTokenLogged = true;
                // INFO: the host counts a WARN as an error of the run.
                this.context.log(
                  LOG_LEVEL.INFO,
                  'The new refresh token is not saved to the Credential, because it does not ' +
                    "replace the Credential's own refresh token. Read refreshToken from a " +
                    'parameter that the Credential fills, and use a tokenUrl without a query.'
                );
              }
              // Without the token: the host only learns that the provider gives new ones.
              this.context.updateCredentials({});
              return;
            }
            this._credentialValues.add(rotated);
          }
          this.context.updateCredentials(credentials);
        },
        onToken: token => this.context.addSecret(token),
      }
    );
    const requester = new Requester({
      baseUrl: this.model.baseUrl,
      httpClient: this,
      auth,
      ssrfGuard: this.ssrfGuard,
      templateEngine: this.templateEngine,
      responseFormat,
      rateLimiter: this.rateLimiter,
      // Only so an errorHandler IGNORE that discards a response can say WHICH
      // node and path it discarded (see Requester._reportIgnored).
      context: this.context,
      nodeName,
    });
    return requester;
  }

  /**
   * Lists the values a parameter's `optionsFrom` request offers, for a picker.
   * Reads until MAX_OPTIONS + 1 kept options exist or the pages end, so `truncated` is true
   * only when more than MAX_OPTIONS options exist or a page or slice cap ended the read.
   * @param {string} field - parameter name
   * @param {AbortSignal} [signal]
   * @returns {Promise<{options: {value: string, label: string}[], truncated: boolean, dropped: number}>}
   */
  async fetchFieldOptions(field, signal) {
    const spec = this.parameters[field];
    const block = spec?.optionsFrom;
    if (!block) throw new Error(`Parameter "${field}" does not list its values with optionsFrom`);
    this._refuseKeyParameterMisuse(`optionsFrom:${field}`);
    signal?.throwIfAborted();

    // The same node shape a sync node has, minus the manifest keys a node adds.
    const node = {
      request: block.request,
      pagination: block.pagination,
      recordSelector: block.recordSelector,
      partitionRouter: block.partitionRouter,
    };
    this._activeErrorHandler = block.errorHandler ? new ErrorHandler(block.errorHandler) : null;
    this._pendingBackoff = null;

    const requester = this._buildRequester({
      responseFormat: block.recordSelector?.responseFormat,
      nodeName: `optionsFrom:${field}`,
    });
    const scope = this._baseScope();
    // A run's validate() puts the default in for an empty value; a list does not validate.
    for (const [name, def] of Object.entries(this.parameters)) {
      const value = scope.parameters[name];
      if (def?.default !== undefined && (value === undefined || value === null || value === '')) {
        scope.parameters[name] = def.default;
      }
    }
    const dataScope = this._dataScope(scope);
    const recordFilters = [].concat(block.recordFilter ?? []).map(c => new RecordFilter(c));
    const multiple = Boolean(spec.attributes?.includes(CONFIG_ATTRIBUTES.MULTIPLE));
    // A run adds the prefix back only to the parameter that is the whole `accounts.from`.
    const prefix =
      ManifestParser.accountsFromParameter(this.model.accounts) === field
        ? this.model.accounts.parse?.prefix
        : undefined;
    const seen = new Set();
    const options = [];
    let dropped = 0;
    // Called per page: true once the 2,001st kept option exists, so a long list is not read to its end.
    const onRecords = records => {
      for (const record of records) {
        if (!recordFilters.every(f => f.keep(record, dataScope))) continue;
        const recordScope = { ...dataScope, record, stream_slice: sliceOf(record) };
        // An unresolved value drops the record; a scope or segment error is an authoring error.
        let value = this.templateEngine.renderOptional(block.value, recordScope) ?? '';
        // Checked before the prefix strip: the rest of a Credential value is not masked later.
        const holdsSecret = this.context.redactSecrets(value) !== value;
        if (prefix && value.startsWith(prefix)) value = value.slice(prefix.length);
        if (
          value === '' ||
          holdsSecret ||
          value.length > FIELD_OPTION_MAX_LENGTH ||
          (multiple && /[,;]/.test(value))
        ) {
          dropped++;
          continue;
        }
        // A copy is not counted: its value is in the list.
        if (seen.has(value)) continue;
        seen.add(value);
        const label = block.label
          ? this.templateEngine.render(block.label, recordScope, { lenient: true })
          : '';
        // Masked before the cut: a cut Credential value is not masked later.
        const shown = this.context.redactSecrets(label || value);
        options.push({ value, label: shown.slice(0, FIELD_OPTION_MAX_LENGTH) });
        if (options.length > FIELD_OPTIONS_MAX) return true;
      }
      return false;
    };
    const retriever = RetrieverFactory.build(
      node,
      { requester, httpClient: this, ssrfGuard: this.ssrfGuard, context: this.context },
      { maxPages: FIELD_OPTIONS_MAX_PAGES, maxSlices: FIELD_OPTIONS_MAX_SLICES, onRecords }
    );
    await retriever.run(scope);
    const truncated = options.length > FIELD_OPTIONS_MAX || Boolean(retriever.stoppedAtLimit);
    return { options: options.slice(0, FIELD_OPTIONS_MAX), truncated, dropped };
  }

  /**
   * Names each node whose requests got no records in the whole run. A record path that
   * misses the data or a wrong parameter value completes like a run with nothing new, so this
   * is the only hint the run leaves. INFO, not WARN: an API with nothing for the window is
   * also a normal outcome.
   */
  onImportComplete() {
    for (const [nodeName, { tag, count }] of this._extractedByNode) {
      if (count > 0 || this._checkpointSkippedNodes.has(nodeName)) continue;
      this.context.emitAnalytics('rows_extracted', 0, { node: tag });
      this.context.log(
        LOG_LEVEL.INFO,
        `No records came back for node "${nodeName}" in this run. If you expected data, check ` +
          `the node's record path, and the parameters and dates its request uses.` +
          DeclarativeSource._partitionHint(this.model.nodes[nodeName]?.partitionRouter)
      );
    }
  }

  /**
   * A partitioned node sends one request per slice, and none when there are no slices, so
   * its own request is not where an empty run starts. Named as the builder's Partition form
   * names the fields.
   */
  static _partitionHint(partitionRouter) {
    if (partitionRouter?.type === 'substream') {
      return (
        ' Its requests run once per parent record, so also check Parent record path and ' +
        'Parent key: when they find nothing, the node sends no requests.'
      );
    }
    if (partitionRouter?.type === 'list') {
      return (
        ' Its requests run once per value of its list, so also check Values or Values from ' +
        'parameter: an empty list sends no requests.'
      );
    }
    return '';
  }

  /**
   * Keeps the fields the Data Mart selected, and the node's unique keys, which the storage
   * merges on. A bundled source reads only the selected fields; casting every declared one
   * made BigQuery and Snowflake create and fill the columns a user had deselected.
   */
  _selectFields(records, node, fields) {
    if (!Array.isArray(fields) || fields.length === 0) return records;
    const keep = new Set([...fields, ...(node.uniqueKeys || [])]);
    return records.map(record =>
      Object.fromEntries(Object.entries(record).filter(([name]) => keep.has(name)))
    );
  }

  /**
   * Stash a freshly rotated refresh token on the run's GeneratedRefreshToken
   * parameter so a later node's scope (rebuilt from context on every fetchData
   * call — see _baseScope) reads the live value instead of the one baked into
   * the manifest. Mirrors MicrosoftAds/Source.js's _setGeneratedRefreshToken.
   * @param {string} refreshToken
   */
  _setGeneratedRefreshToken(refreshToken) {
    const existing = this.context.getParameter(GENERATED_REFRESH_TOKEN_CONFIG_FIELD);
    if (existing && typeof existing === 'object') {
      existing.value = refreshToken;
      return;
    }
    this.context.sourceConfig[GENERATED_REFRESH_TOKEN_CONFIG_FIELD] = { value: refreshToken };
  }

  /** Both public fetch methods end here, so no request can miss the guard's connect-time check. */
  async _urlFetchWithRetry(url, options = {}, validate, parseJson = false) {
    const dispatcher = await this.ssrfGuard.dispatcher();
    return super._urlFetchWithRetry(url, { ...options, dispatcher }, validate, parseJson);
  }

  async isValidToRetry(error) {
    // Before the filters: a refusal has no body, and an empty `messageContains` would match it.
    if (error.cause?.isRefusal) {
      error._declAction = null;
      this._pendingBackoff = null;
      return false;
    }
    const handler = this._activeErrorHandler;
    if (!handler) {
      error._declAction = null;
      const retry = this._defaultRetryable(error);
      this._pendingBackoff = retry ? { filter: null, response: error.response } : null;
      return retry;
    }
    let bodyText = '';
    let bodyJson = null;
    if (handler.needsBody()) {
      bodyText = await this._readErrorBody(error);
      try {
        bodyJson = JSON.parse(bodyText);
      } catch {
        bodyJson = null;
      }
    }
    const matched = handler.match(error.statusCode, bodyText, bodyJson);
    error._declAction = matched ? matched.action : null;
    const retry = matched ? matched.action === 'RETRY' : this._defaultRetryable(error);
    this._pendingBackoff = retry ? { filter: matched, response: error.response } : null;
    return retry;
  }

  calculateBackoff(attempt, initialDelay) {
    const pending = this._pendingBackoff;
    this._pendingBackoff = null;
    if (pending && this._activeErrorHandler) {
      const ms = this._activeErrorHandler.delayMs(
        pending.filter,
        pending.response,
        attempt,
        initialDelay
      );
      if (ms != null) return ms;
    }
    // An API that says when to come back knows better than the default backoff, which spent
    // its retries seconds into a minute-long rate limit. It is a floor, not a replacement: a
    // `Retry-After: 0`, or a date already past on our clock, must not retry sooner than before.
    // A builder Test keeps its short retry, so the author reads the refusal instead of waiting
    // out a timeout.
    const fallback = super.calculateBackoff(attempt, initialDelay);
    if (pending && !process.env.OW_TEST) {
      const ms = retryAfterDelayMs(pending.response);
      if (ms != null) return Math.max(ms, fallback);
    }
    return fallback;
  }

  /**
   * A 401 or 403 skips the account as refused access, but not one a filter mapped to FAIL:
   * that filter is the author asking for the run to fail on the status.
   */
  _isAuthError(error) {
    if (error._declAction === 'FAIL') return false;
    return super._isAuthError(error);
  }

  _defaultRetryable(error) {
    if (error.statusCode && error.statusCode >= 500) return true;
    if (error.statusCode === 429) return true;
    if (!error.statusCode) return true;
    return false;
  }

  /**
   * The error-response body text the errorHandler filters match against.
   *
   * Reads `error.responseBody` FIRST. AbstractSource.urlFetchWithRetry has
   * already consumed the body on this very error (it embeds a snippet in the
   * message) and attached the full text there, and a fetch Response body is
   * single-shot: calling `.text()` a second time rejects with "Body is
   * unusable". The `.catch(() => '')` below then turned that into an empty
   * string and the memo froze it, so against a real Response EVERY
   * `messageContains` / `bodyMatch` filter saw '' and never matched — every
   * IGNORE/RETRY/FAIL rule an author wrote was inert, silently. Test doubles
   * that re-serve `.text()` on demand hid it, which is why the suite was green.
   *
   * The `.text()` branch is kept for an error that reaches here without the
   * fetch path having captured a body (a caller that threw its own error object).
   */
  _readErrorBody(error) {
    if (error._declBodyText !== undefined) return Promise.resolve(error._declBodyText);
    if (typeof error.responseBody === 'string') {
      error._declBodyText = error.responseBody;
      return Promise.resolve(error._declBodyText);
    }
    const resp = error.response;
    return Promise.resolve()
      .then(() => (resp && typeof resp.text === 'function' ? resp.text() : ''))
      .catch(() => '')
      .then(t => (error._declBodyText = t ?? ''));
  }

  // --- scope helpers ---

  _baseScope() {
    const parameters = {};
    for (const [name] of Object.entries(this.parameters)) {
      // The source's own settings only: getParameter reads the storage's first.
      const p = this.context.sourceConfig[name];
      // The context turns a `date` parameter into a Date at UTC midnight, which a template
      // would render as "Mon Jan 15 2024 00:00:00 GMT…"; the request gets the date entered.
      if (p)
        parameters[name] = p.value instanceof Date ? p.value.toISOString().slice(0, 10) : p.value;
    }
    return { parameters };
  }

  /** The scope outside requests: no parameters a Credential filled, no `auth` a request set. */
  _dataScope(scope) {
    if (!this._keyParameters.size) return scope;
    const { auth, ...rest } = scope;
    const parameters = Object.fromEntries(
      Object.entries(scope.parameters).filter(([name]) => !this._keyParameters.has(name))
    );
    return { ...rest, parameters };
  }

  /** Fails before a key parameter from a Credential reaches a row; `node` null means accounts. */
  _refuseKeyParameterMisuse(node) {
    const misuse = this._keyParameterMisuse.find(entry => entry.node === node);
    if (!misuse) return;
    throw new Error(
      `Key parameter "${misuse.parameter}" cannot be used in ${misuse.position}` +
        (node ? ` of node "${node}"` : '')
    );
  }

  _scope({ accountId, startDate, endDate, fields }) {
    return {
      ...this._baseScope(),
      account: { id: accountId },
      dateWindow: { start: startDate, end: endDate },
      node: { selectedFields: Array.isArray(fields) ? fields.join(',') : '' },
    };
  }

  /**
   * Returns a copy of the request/submit spec with the date window injected.
   * incremental.request.into === 'query' adds startName/endName query params;
   * === 'body' sets startPath/endPath into a cloned body object.
   */
  _withDateWindow(spec, incremental, startDate, endDate) {
    if (!spec || !incremental || incremental.strategy === DATE_STRATEGY.NONE) return spec;
    const inj = incremental.request;
    if (!inj) return spec;

    if (inj.into === 'query') {
      const query = { ...(spec.queryParameters || {}) };
      if (inj.startName && startDate)
        query[inj.startName] = formatCursorDate(startDate, inj.format);
      if (inj.endName && endDate) {
        query[inj.endName] = formatCursorDate(endDate, inj.format, { endOfDay: true });
      }
      return { ...spec, queryParameters: query };
    }

    if (inj.into === 'body') {
      const body = JSON.parse(JSON.stringify(spec.body || {}));
      if (inj.startPath && startDate)
        this._setPath(body, inj.startPath, formatCursorDate(startDate, inj.format));
      if (inj.endPath && endDate) {
        this._setPath(body, inj.endPath, formatCursorDate(endDate, inj.format, { endOfDay: true }));
      }
      return { ...spec, body };
    }

    return spec;
  }

  /**
   * In-place deep-set into the already-cloned date-window body (see
   * _withDateWindow, which clones before calling this), so unlike the
   * Paginator's variant it does not clone or return, and it accepts whatever
   * path shape the manifest declared. Shares the unsafe-segment guard.
   */
  _setPath(obj, path, value) {
    setPathSafe(obj, path, value, '_setPath');
  }
}
