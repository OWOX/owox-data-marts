import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ChildProcess } from 'child_process';
import { spawn } from 'cross-spawn';
import { z } from 'zod';

import { Core } from '@owox/connectors';
import { castError } from '@owox/internal-helpers';
import { ConcurrencyLimitExceededException } from '../../../common/exceptions/concurrency-limit-exceeded.exception';
import { createSecretRedactor } from '../../../common/utils/secret-redaction';
import { ConnectorFieldOptions } from '../../connector-types/connector-field-options';
import { withoutOptionsFrom } from '../../connector-types/custom-connector-key-model';
import { MAX_MANIFEST_SIZE_BYTES } from '../../connector-types/custom-connector-limits';
import { createCapturedLineBuffer, inheritConnectorEnv } from './connector-process-spawner.service';

/**
 * Synthetic field selected only to force a fields-less node to fetch, so the engine
 * still emits its raw SAMPLE for field discovery. The resulting cast rows are
 * meaningless (the node declares no fields) and are discarded before returning.
 */
const SAMPLE_ONLY_FIELD = '__owox_sample__';

/**
 * Wall-clock budget for one live test. Also the worst case a refused caller has to wait
 * for a slot, since a run cannot outlive it — which is what `retryAfterSeconds` reports.
 */
const DEFAULT_TIMEOUT_MS = 20000;

/** The same limit as an in-process field options preview. */
const FIELD_OPTIONS_TIMEOUT_MS = 15000;
const FIELD_OPTIONS_TIMEOUT_ERROR = `The option list did not load in ${FIELD_OPTIONS_TIMEOUT_MS / 1000} seconds.`;
const FIELD_OPTIONS_ABORT_ERROR = 'The option list stopped loading because the request closed.';

/** The runner's FIELD_OPTIONS event. */
const FieldOptionsEvent = z.object({
  options: ConnectorFieldOptions,
  truncated: z.boolean(),
  dropped: z.number().int().nonnegative(),
});

/**
 * How many days of history one live test samples, ending today (UTC, inclusive).
 *
 * A node with an `incremental` block is walked ONE UPSTREAM REQUEST PER DAY
 * (AbstractConnector._processDayByDayNodes), over the window
 * `_getIncrementalStartDate` returns — and with no LastRequestedDate that default is the
 * 1st of the PREVIOUS month, i.e. 29-62 days. A test is a sample, not an import, so it
 * must not walk a backfill window: the only brakes were the row cap and the 20s budget,
 * and neither applies to the case Test exists to debug. A node returning 0 rows has no
 * row cap to hit, so it spent the whole budget on empty days and returned
 * "Test run timed out" INSTEAD of the 0-records diagnostic that names the likely cause.
 *
 * Two days rather than one: "today" is incomplete or empty on most reporting APIs, so a
 * one-day sample would report 0 records for a perfectly good connector and the
 * diagnostic would then blame recordPath — the misdiagnosis this whole path exists to
 * prevent. Yesterday is complete essentially everywhere, at a cost of 2 requests per
 * account instead of 59.
 */
export const TEST_DATE_WINDOW_DAYS = 2;

/** Fallbacks used when no ConfigService is wired; see env-validation.config.ts. */
/**
 * How much output one live test may hold, rows, sample and logs together, in characters. Each
 * line is capped already, but a test may ask for 1000 rows, each up to that cap, and several
 * tests run at once inside the backend process.
 */
export const MAX_TEST_OUTPUT_LENGTH = 16 * 1024 * 1024;

const DEFAULT_MAX_TESTS_PER_PROJECT = 3;
const DEFAULT_MAX_TESTS_TOTAL = 10;

/**
 * Machine-readable marker on the refusal. The response is a 400 like every other
 * BusinessViolationException on this API, so the code is what lets a client tell a
 * transient "come back in a moment" apart from a permanently invalid request.
 */
export const CONNECTOR_TEST_CONCURRENCY_LIMIT_CODE = 'CONNECTOR_TEST_CONCURRENCY_LIMIT';

/**
 * How long a child gets to honour SIGTERM before SIGKILL, and again before the slot is
 * released regardless.
 *
 * A settled run must not hand its slot back while its child is still running — the cap
 * counts processes, so a slot that no longer corresponds to one is a slot that bounds
 * nothing. Short, because the result is already built by the time this is waited on: it
 * only delays the response for a child that ignores the signal, and a child that exits
 * normally is detected immediately.
 */
const CHILD_EXIT_GRACE_MS = 1000;

/**
 * Match short representations only as complete values or keys to preserve ordinary text.
 */
const MIN_REDACTED_VALUE_LENGTH = 6;

export interface ConnectorTestResult {
  rows: Record<string, unknown>[];
  logs: string[];
  error: string | null;
  sample: Record<string, unknown>[];
}

export interface ConnectorTestRequest {
  projectId: string;
  manifest: Record<string, unknown>;
  node: string;
  configuration: Record<string, unknown>;
  maxRows?: number;
  maxPages?: number;
  timeoutMs?: number;
  /** Set when `configuration` carries a Credential's values. */
  credential?: ConnectorTestCredential;
}

export interface ConnectorFieldOptionsRequest {
  projectId: string;
  manifest: Record<string, unknown>;
  /** The parameter whose values the list loads. */
  field: string;
  configuration: Record<string, unknown>;
  /** Set when `configuration` carries a Credential's values. */
  credential?: ConnectorTestCredential;
  /** Stops the child, for example when the HTTP request closes. */
  signal?: AbortSignal;
}

export interface ConnectorFieldOptionsResult {
  options: ConnectorFieldOptions;
  truncated: boolean;
  /** Values the child left out, plus the ones that masking would change. */
  dropped: number;
}

export interface ConnectorTestCredential {
  /** The parameters the Credential filled, for OW_KEY_PARAMETERS. */
  readonly keyParameters: readonly string[];
  /** The Credential's values, removed from everything the test returns. */
  readonly values: readonly string[];
  /** Receives what the run rotated; that line never reaches the logs. */
  readonly onRotated: (credentials: Record<string, unknown>) => void;
  /** True while the call holds the rotation lease: a list then runs to its end or its time limit. */
  readonly leased?: boolean;
}

/**
 * Test-only hooks, a separate argument so that nothing built from a user's request can carry
 * them: `env` entries are merged into the child env after its allow-list, `hang` makes the
 * fake runner hang. They let specs drive the `fake-test-runner.mjs` fixture's `FAKE_*`
 * toggles without production code reading ambient `process.env` for them.
 */
export interface ConnectorTestHooks {
  hang?: boolean;
  env?: Record<string, string>;
}

/**
 * Reads the failure envelope the runner writes to stderr (`RunFailureReport`): a warning
 * carries the message itself, an error carries the stack, whose first line holds the
 * message. Returns null for any other stderr line.
 */
function readRunFailureEnvelope(line: string): string | null {
  let envelope: { type?: unknown; warning?: unknown; error?: unknown };
  try {
    envelope = JSON.parse(line) as typeof envelope;
  } catch {
    return null;
  }
  if (envelope?.type === 'addWarningToCurrentStatus' && typeof envelope.warning === 'string') {
    return envelope.warning;
  }
  if (envelope?.type === 'error' && typeof envelope.error === 'string') {
    return envelope.error.split('\n')[0].replace(/^\w*Error: /, '');
  }
  return null;
}

function redactorFor(values: readonly string[]): (value: unknown) => unknown {
  return createSecretRedactor(values, {
    replacement: '***',
    minimumSubstringLength: MIN_REDACTED_VALUE_LENGTH,
  });
}

/** Keep API field names separate from provider data that can contain secret keys. */
function redactValues(result: ConnectorTestResult, values: readonly string[]): ConnectorTestResult {
  const redact = redactorFor(values);
  return {
    rows: redact(result.rows) as ConnectorTestResult['rows'],
    logs: redact(result.logs) as ConnectorTestResult['logs'],
    error: redact(result.error) as ConnectorTestResult['error'],
    sample: redact(result.sample) as ConnectorTestResult['sample'],
  };
}

@Injectable()
export class ConnectorTestService {
  /** Live tests currently holding a slot, keyed by project. Entries are deleted at zero. */
  private readonly activeTestsByProject = new Map<string, number>();
  /** Live tests currently holding a slot across every project on this instance. */
  private activeTestsTotal = 0;

  /**
   * `@Optional()` so the service stays constructible without a DI container — the specs
   * build it directly, and falling back to the constants above is the safe behaviour if
   * it is ever resolved outside the app context. It is never "no limit".
   */
  constructor(@Optional() private readonly configService?: ConfigService) {}

  /** Wrap a flat { name: value } config into the { name: { value } } shape AbstractContext expects. */
  wrapConfig(configuration: Record<string, unknown>): Record<string, { value: unknown }> {
    return Object.fromEntries(Object.entries(configuration).map(([k, v]) => [k, { value: v }]));
  }

  /**
   * Reduce the manifest to a single node so the runner processes only that one. The
   * `optionsFrom` blocks go too: a node run reads none, and Load options checks them.
   */
  pruneToNode(manifest: Record<string, unknown>, node: string): Record<string, unknown> {
    const nodes = (manifest.nodes ?? {}) as Record<string, unknown>;
    if (!nodes[node]) {
      throw new BadRequestException(`Unknown node "${node}"`);
    }
    return withoutOptionsFrom({ ...manifest, nodes: { [node]: nodes[node] } });
  }

  /**
   * Build the `"node field, node field, ..."` selection that the connector's
   * `parseFields` expects, covering every declared field of the node. A live
   * test selects all of the node's fields (the data-mart UI supplies this on a
   * real run; the test panel has no field picker). Returns "" when the node
   * declares no fields.
   */
  selectNodeFields(manifest: Record<string, unknown>, node: string): string {
    const nodes = (manifest.nodes ?? {}) as Record<string, { fields?: Record<string, unknown> }>;
    const fields = nodes[node]?.fields ?? {};
    return Object.keys(fields)
      .map(f => `${node} ${f}`)
      .join(', ');
  }

  /**
   * The parser's complaint about `manifest`, or null when it accepts it.
   *
   * One helper for both parses a test does -- the pruned node it is about to run, and the
   * whole manifest -- because the two differ only in what the caller does with the answer,
   * not in how the answer is obtained. What each parse means is at its call site in
   * execute(): the pruned one is a refusal, the whole-manifest one is a note in the log.
   */
  private manifestParseError(manifest: Record<string, unknown>): string | null {
    try {
      new Core.ManifestParser().parse(JSON.stringify(manifest), { authoring: true });
      return null;
    } catch (e) {
      return castError(e).message;
    }
  }

  /**
   * Refuse a payload the spawn could never carry.
   *
   * The manifest and the configuration both reach the runner as process ENVIRONMENT
   * STRINGS (OW_MANIFEST, OW_CONFIG), and Linux -- the deployment target -- refuses a
   * single env string longer than MAX_ARG_STRLEN, 32 * PAGE_SIZE = 131072 bytes. Over that
   * the spawn fails with E2BIG, which reaches the caller through the `error` handler as a
   * raw "spawn node E2BIG" on an otherwise 200-shaped result: true, and useless to the
   * author who has to act on it.
   *
   * Enforced on the service as well as the HTTP DTO: unlike create()/saveDraft(), a test
   * stores nothing, so there is no later choke point it has to pass.
   *
   * MAX_MANIFEST_SIZE_BYTES is the ceiling those two already apply for the same kernel
   * reason: a manifest that can be tested but never saved would be its own kind of trap.
   * Measured in BYTES, matching what the kernel counts -- both payloads are user-authored
   * text, and a character count would wave through three times the limit.
   */
  private assertFitsChildEnv(label: string, serialized: string): void {
    const sizeBytes = Buffer.byteLength(serialized, 'utf8');
    if (sizeBytes > MAX_MANIFEST_SIZE_BYTES) {
      throw new BadRequestException(
        `Connector test ${label} is ${sizeBytes} bytes, over the ${MAX_MANIFEST_SIZE_BYTES}-byte limit. ` +
          `It is handed to the connector runner as an environment variable, which the operating ` +
          `system refuses past that size.`
      );
    }
  }

  protected runnerPath(): string {
    return require.resolve('@owox/connectors/runner');
  }

  /**
   * Terminate the test child and resolve once it has actually exited.
   *
   * SIGTERM first, SIGKILL after {@link CHILD_EXIT_GRACE_MS}, and resolve anyway after a
   * second grace period. That last step is deliberate: SIGKILL cannot be caught, so
   * reaching it means the process is wedged in a way no further signal fixes, and holding
   * the slot forever would turn a stuck child into a permanently smaller cap — a worse
   * failure than the one being guarded against.
   */
  private stopChild(child: ChildProcess): Promise<void> {
    // Nothing to wait for: no process was ever created (a failed spawn, which reaches
    // `finish` through the `error` handler), or it has already been reaped — the `close`
    // path, and the common case.
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
      return Promise.resolve();
    }

    return new Promise<void>(resolve => {
      let done = false;
      const settle = () => {
        if (done) return;
        done = true;
        clearTimeout(killTimer);
        clearTimeout(giveUpTimer);
        resolve();
      };

      child.once('close', settle);
      // A spawn that failed never produces `close`; without this the wait would run to
      // the give-up timer for a child that never existed.
      child.once('error', settle);

      const killTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* already gone */
        }
      }, CHILD_EXIT_GRACE_MS);
      const giveUpTimer = setTimeout(settle, CHILD_EXIT_GRACE_MS * 2);

      try {
        child.kill('SIGTERM');
      } catch {
        settle();
      }
    });
  }

  /**
   * The bounded window a live test samples, as the engine formats dates (UTC YYYY-MM-DD).
   *
   * `end` is where the engine ends the node's window: today, or `endLagDays` before it for a
   * node whose API reports only completed days. `start` is the value fed to the engine as
   * LastRequestedDate.
   */
  private testDateWindow(endLagDays: number): { start: string; end: string } {
    const endMs = Date.now() - endLagDays * 86400000;
    return {
      start: new Date(endMs - (TEST_DATE_WINDOW_DAYS - 1) * 86400000).toISOString().split('T')[0],
      end: new Date(endMs).toISOString().split('T')[0],
    };
  }

  /** The node's `incremental.endLagDays`, or 0 when it sets none the engine would accept. */
  private endLagDaysOf(manifest: Record<string, unknown>, node: string): number {
    const nodes = (manifest.nodes ?? {}) as Record<
      string,
      { incremental?: { endLagDays?: unknown } }
    >;
    const lag = nodes[node]?.incremental?.endLagDays;
    return typeof lag === 'number' && Number.isInteger(lag) && lag > 0 ? lag : 0;
  }

  /**
   * Read one concurrency limit, never trusting it to disable the cap: a missing, blank or
   * nonsensical value falls back to the constant rather than to "unbounded".
   */
  private limit(key: string, fallback: number): number {
    const configured = Number(this.configService?.get(key, fallback) ?? fallback);
    return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : fallback;
  }

  /**
   * Reserve one live-test slot for `projectId`, or refuse. Returns the release callback.
   *
   * Bounds spawned CHILD PROCESSES rather than request rate, because that is what the
   * endpoint actually costs: one `node` process holding a slot for up to 20s while it
   * drives up to 50 pages of outbound HTTP at a host the manifest author chose. Rate
   * limiting the route would leave a slow caller free to keep any number of them alive at
   * once.
   *
   * Refusal is immediate; there is no queue. `data-marts.module.ts` deliberately excludes
   * this route from the 30s operation timeout, so a waiting request has no server-side
   * deadline: it would hold a connection until the client gives up and could still take a
   * slot afterwards, spawning a process nobody is waiting for. Saying so now is honest.
   */
  private acquireTestSlot(projectId: string): () => void {
    const perProject = this.limit('MAX_CONNECTOR_TESTS_PER_PROJECT', DEFAULT_MAX_TESTS_PER_PROJECT);
    const total = this.limit('MAX_CONNECTOR_TESTS_TOTAL', DEFAULT_MAX_TESTS_TOTAL);
    const retryAfterSeconds = Math.ceil(DEFAULT_TIMEOUT_MS / 1000);
    const active = this.activeTestsByProject.get(projectId) ?? 0;

    // Per-project first: when a project saturates both caps, the message it can act on is
    // the one about its own tests, not about the deployment.
    if (active >= perProject) {
      throw new ConcurrencyLimitExceededException(
        `This project already has ${perProject} connector test${perProject === 1 ? '' : 's'} running. ` +
          `Wait for one to finish, then try again.`,
        { scope: 'project', limit: perProject, retryAfterSeconds },
        CONNECTOR_TEST_CONCURRENCY_LIMIT_CODE
      );
    }
    if (this.activeTestsTotal >= total) {
      throw new ConcurrencyLimitExceededException(
        `This deployment already has ${total} connector tests running. Try again in a moment.`,
        { scope: 'deployment', limit: total, retryAfterSeconds },
        CONNECTOR_TEST_CONCURRENCY_LIMIT_CODE
      );
    }

    this.activeTestsByProject.set(projectId, active + 1);
    this.activeTestsTotal += 1;

    let released = false;
    return () => {
      // Idempotent: releasing twice would hand out a slot that was never taken.
      if (released) return;
      released = true;
      this.activeTestsTotal -= 1;
      const remaining = (this.activeTestsByProject.get(projectId) ?? 1) - 1;
      if (remaining > 0) this.activeTestsByProject.set(projectId, remaining);
      else this.activeTestsByProject.delete(projectId);
    };
  }

  async runTest(
    args: ConnectorTestRequest,
    hooks: ConnectorTestHooks = {}
  ): Promise<ConnectorTestResult> {
    // Ahead of the slot: a payload that can never produce a child process must not be able
    // to hold one of the slots that bound them, or a caller sending nothing but oversized
    // manifests would lock its project's real tests out.
    //
    // The manifest is measured whole even though only the pruned node is spawned, which is
    // stricter than the spawn strictly needs -- but it is the whole manifest that has to
    // fit once it is published, so refusing here says so while the author is still writing
    // it. The configuration is measured WRAPPED, because that is the form OW_CONFIG
    // carries: wrapConfig adds ten bytes per parameter, so the request-shaped number would
    // be a ceiling on something else.
    this.assertFitsChildEnv('manifest', JSON.stringify(args.manifest));
    this.assertFitsChildEnv(
      'configuration',
      JSON.stringify(this.wrapConfig(args.configuration ?? {}))
    );

    const release = this.acquireTestSlot(args.projectId);
    try {
      // Awaited, not returned directly: `finally` runs when the returned promise is
      // CREATED, not when it settles, so dropping this await would free the slot while
      // the child process is still running and make the cap meaningless.
      const result = await this.execute(args, hooks);
      return result;
    } finally {
      release();
    }
  }

  /**
   * Loads the values of a custom connector's `optionsFrom` parameter in a child process, on
   * the same slots, limits and masking as a live test.
   */
  async runFieldOptions(
    args: ConnectorFieldOptionsRequest,
    hooks: ConnectorTestHooks = {}
  ): Promise<ConnectorFieldOptionsResult> {
    const sourceConfig = this.wrapConfig(args.configuration ?? {});
    this.assertFitsChildEnv('manifest', JSON.stringify(args.manifest));
    this.assertFitsChildEnv('configuration', JSON.stringify(sourceConfig));
    // Nobody waits for the list: do not take a slot for it.
    if (args.signal?.aborted) throw new GatewayTimeoutException(FIELD_OPTIONS_ABORT_ERROR);

    const release = this.acquireTestSlot(args.projectId);
    try {
      const env = this.childEnv(
        {
          OW_FIELD_OPTIONS: args.field,
          // The list mode reads no node, so the child does not parse them.
          OW_MANIFEST: JSON.stringify({ ...args.manifest, nodes: {} }),
          OW_CONFIG: JSON.stringify({
            source: { name: String(args.manifest.name ?? 'Custom'), config: sourceConfig },
            storage: { name: 'LiveTest', config: {} },
          }),
        },
        args.credential,
        hooks
      );
      const hidden = [...(args.credential?.values ?? [])];
      let event: unknown;
      let runFailure: string | null = null;

      const error = await this.spawnRunner(env, {
        timeoutMs: FIELD_OPTIONS_TIMEOUT_MS,
        timeoutError: FIELD_OPTIONS_TIMEOUT_ERROR,
        // A stop in the middle of a token exchange would lose the rotated token.
        signal: args.credential?.leased ? undefined : args.signal,
        abortError: FIELD_OPTIONS_ABORT_ERROR,
        // The requester writes TRACE lines to stdout too, so the event is found by its type.
        stdout: line => {
          let evt: { type?: unknown; credentials?: Record<string, unknown> } | null;
          try {
            evt = JSON.parse(line) as typeof evt;
          } catch {
            return;
          }
          if (evt?.type === 'CREDENTIALS') {
            this.takeRotated(evt.credentials ?? {}, args.credential, hidden);
          } else if (evt?.type === 'FIELD_OPTIONS') {
            event ??= evt;
          }
        },
        stderr: line => {
          runFailure ??= readRunFailureEnvelope(line);
        },
        finished: reason => reason,
      });

      if (error === FIELD_OPTIONS_TIMEOUT_ERROR || error === FIELD_OPTIONS_ABORT_ERROR) {
        throw new GatewayTimeoutException(error);
      }
      const redact = redactorFor(hidden);
      // The runner's own report says more than the exit code of a crash after it.
      const failure = runFailure ?? error;
      if (failure !== null) throw new BadGatewayException(redact(failure) as string);
      const parsed = FieldOptionsEvent.safeParse(event);
      if (!parsed.success) {
        throw new BadGatewayException(
          event === undefined
            ? 'The connector returned no option list.'
            : 'The connector returned an option list that is not valid.'
        );
      }
      // A masked value looks valid but fails in a run, so it is dropped, not shown masked.
      const kept = parsed.data.options.filter(option => redact(option.value) === option.value);
      return {
        options: kept.map(option => ({
          value: option.value,
          label: redact(option.label) as string,
        })),
        truncated: parsed.data.truncated,
        dropped: parsed.data.dropped + parsed.data.options.length - kept.length,
      };
    } finally {
      release();
    }
  }

  private async execute(
    args: ConnectorTestRequest,
    hooks: ConnectorTestHooks
  ): Promise<ConnectorTestResult> {
    const maxRows = args.maxRows ?? 25;
    const maxPages = args.maxPages ?? 1;
    // Default below the web client's 30s axios timeout so the backend responds
    // first with a clear "timed out" result instead of the web giving up generically.
    const timeoutMs = args.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    const pruned = this.pruneToNode(args.manifest, args.node);
    // The node under test has to run, so its parse error is a refusal.
    const prunedError = this.manifestParseError(pruned);
    if (prunedError) {
      throw new BadRequestException(`Invalid manifest: ${prunedError}`);
    }

    // The pruned manifest is the full one minus the other nodes, so it having parsed means
    // anything the full manifest trips on is in a node this run does not touch. That is the
    // ordinary shape of an assistant-authored connector -- each node written in turn, only
    // the one just written tested -- and it passes its test and is refused at publish.
    //
    // Reported rather than thrown on purpose. The caller asked about ONE node and deserves
    // an answer about it: an author iterating on the first node while the second is
    // half-written would otherwise be locked out of testing anything. The parser names the
    // offending node, so the note is actionable without being an obstacle.
    const untestedNodeError = this.manifestParseError(withoutOptionsFrom(args.manifest));

    // The connector only fetches nodes selected via the `Fields` config param
    // (`"node field, ..."`). On a real run the data-mart UI supplies it; the live
    // test panel has no field picker, so select every declared field of the node.
    const sourceConfig: Record<string, { value: unknown }> = this.wrapConfig(args.configuration);
    // A node is only fetched if it appears in the `Fields` selection (see the
    // connector's parseFields). The test panel has no field picker, so we select
    // every declared field. When the node declares none, that selection is empty and
    // the connector would skip the node entirely — no HTTP, no sample — leaving the
    // author unable to discover the API shape. Select a synthetic field purely to
    // force the fetch: the engine still emits the raw SAMPLE (pre-projection), which
    // is what discovery needs. The cast rows are meaningless in that mode, so they are
    // blanked when the result is resolved below.
    let sampleOnly = false;
    if (sourceConfig.Fields === undefined) {
      const fieldsSelection = this.selectNodeFields(pruned, args.node);
      if (fieldsSelection) {
        sourceConfig.Fields = { value: fieldsSelection };
      } else {
        sampleOnly = true;
        sourceConfig.Fields = { value: `${args.node} ${SAMPLE_ONLY_FIELD}` };
      }
    }

    // Clamp the incremental window to a sample (see TEST_DATE_WINDOW_DAYS). These are
    // the only two values `_getIncrementalStartDate` reads, so setting both is what
    // makes the bound a bound:
    //   startDate = LastRequestedDate - ReimportLookbackWindow, endDate = today.
    // Set AFTER wrapConfig on purpose — they overwrite whatever the caller supplied. A
    // configuration that could widen the window would reinstate the walk, and
    // ReimportLookbackWindow is not even the author's to withhold: ManifestParser
    // injects it (default 2) into every declarative manifest that omits it. Written
    // unconditionally rather than only for a time-series node because the engine reads
    // them ONLY on that path, and the predicate that decides it deliberately lives in
    // one place inside the engine (Core/Declarative/timeSeries.js) — copying it here is
    // exactly the drift that file exists to prevent.
    const dateWindow = this.testDateWindow(this.endLagDaysOf(args.manifest, args.node));
    sourceConfig.LastRequestedDate = { value: dateWindow.start };
    sourceConfig.ReimportLookbackWindow = { value: 0 };

    const env = this.childEnv(
      {
        OW_TEST_MAX_ROWS: String(maxRows),
        OW_TEST_MAX_PAGES: String(maxPages),
        OW_MANIFEST: JSON.stringify(pruned),
        OW_CONFIG: JSON.stringify({
          source: { name: String(args.manifest.name ?? 'Custom'), config: sourceConfig },
          storage: { name: 'LiveTest', config: {} },
        }),
        OW_RUN_CONFIG: JSON.stringify({ type: 'INCREMENTAL', data: [], state: {} }),
      },
      args.credential,
      hooks
    );

    const marker: string = Core.TEST_ROW_MARKER;
    const rows: Record<string, unknown>[] = [];
    const logs: string[] = [];
    const errorLogs: string[] = [];
    // The engine's own verdict on a failed run. The runner exits 0 either way, so this is
    // the only signal of a run that failed before an account was attempted, or whose
    // accounts were all skipped for a 401/403, which is logged at WARN only.
    let runFailure: string | null = null;
    let sample: Record<string, unknown>[] = [];
    const hidden = [...(args.credential?.values ?? [])];

    let held = 0;
    let overBudget = false;
    // Counts a line against MAX_TEST_OUTPUT_LENGTH; the line that would outgrow it ends the
    // test with what arrived before it.
    const admit = (line: string, finish: (error: string | null) => void): boolean => {
      if (overBudget) return false;
      if (held + line.length <= MAX_TEST_OUTPUT_LENGTH) {
        held += line.length;
        return true;
      }
      overBudget = true;
      logs.push(
        `Stopped reading the test output at ${MAX_TEST_OUTPUT_LENGTH / 1024 / 1024} MiB: ` +
          `the rows shown are the ones that arrived by then.`
      );
      finish(null);
      return false;
    };

    const onLine = (line: string, finish: (error: string | null) => void) => {
      if (!line || !admit(line, finish)) return;
      if (line.startsWith(marker)) {
        try {
          rows.push(JSON.parse(line.slice(marker.length)) as Record<string, unknown>);
        } catch {
          /* malformed */
        }
        if (rows.length >= maxRows) finish(null);
        return;
      }
      try {
        const evt = JSON.parse(line) as {
          type?: string;
          level?: string;
          message?: string;
          action?: string;
          error?: unknown;
          records?: Record<string, unknown>[];
          credentials?: Record<string, unknown>;
        };
        if (evt && evt.type === 'CREDENTIALS') {
          if (!this.takeRotated(evt.credentials ?? {}, args.credential, hidden)) {
            logs.push(
              'The provider issued new credentials during this test; they were not stored.'
            );
          }
          return;
        }
        if (evt && evt.type === 'SAMPLE') {
          // engine emits at most one SAMPLE event per run; if more arrive, last wins
          sample = Array.isArray(evt.records) ? evt.records : [];
          return;
        }
        // Track engine-level errors: the run may still exit 0, so we need this to mark
        // the test failed below.
        if (evt && evt.type === 'LOG' && evt.level === 'error' && typeof evt.message === 'string') {
          errorLogs.push(evt.message);
        }
        if (
          evt &&
          evt.type === 'CONTROL' &&
          evt.action === 'failed' &&
          typeof evt.error === 'string'
        ) {
          runFailure ??= evt.error;
        }
      } catch {
        /* not JSON — fall through to logs */
      }
      logs.push(line);
    };

    // Built when the run ends; the logs are read only after the child has exited.
    const { result, diagnostics } = await this.spawnRunner(env, {
      timeoutMs,
      timeoutError: `Test run timed out after ${timeoutMs}ms`,
      stdout: onLine,
      stderr: (line, finish) => {
        // Blank lines carry nothing; `onLine` drops them on the stdout side too.
        if (!line || !admit(line, finish)) return;
        logs.push(line);
        const reported = readRunFailureEnvelope(line);
        if (reported !== null) runFailure ??= reported;
      },
      finished: (error: string | null) => {
        const captured = rows.slice(0, maxRows);
        // Must stay in sync with boundTestLogsForMcp, which keeps the final diagnostics.
        const diagnostics: string[] = [];
        // The runner exits 0 even when the run failed, so the run's verdict becomes the test
        // error whatever was captured: the engine writes one account's rows before the next
        // account fails, and reports that failure only after the last one. The first error
        // it logged stands in for a verdict only when there are no rows to show.
        if (error === null) error = runFailure;
        if (error === null && captured.length === 0) error = errorLogs[0] ?? null;
        // A run that "succeeds" but yields 0 rows is the most common silent
        // connector bug (usually a wrong recordPath/path/filter). The request
        // and process logs look healthy, so neither a human reading the test
        // panel nor the Build-with-AI "Fix" flow (which is fed these logs) can
        // tell anything is wrong. Surface it explicitly.
        if (error === null && captured.length === 0) {
          diagnostics.push(
            `Test produced 0 records: the request completed without error but recordSelector.recordPath matched no rows.` +
              (sample.length > 0
                ? ` A raw response sample WAS received (${sample.length} record(s)), so recordPath is the likely culprit — compare it against the sample shape.`
                : ` Check recordPath, the request path/queryParameters, and any filters.`) +
              // The clamp above creates a second way to read 0 records, and it is not a
              // defect: a date-partitioned node whose sampled days genuinely hold no data.
              // Naming the window keeps the recordPath advice from being read as the only
              // explanation — by a human, and by the Build-with-AI fix flow these logs feed.
              ` If this node is fetched by date, note that a live test samples only ` +
              `${dateWindow.start} to ${dateWindow.end}; a window with no data upstream ` +
              `returns 0 records too.`
          );
        }
        if (untestedNodeError) {
          diagnostics.push(
            `This test ran only the node "${args.node}". Publishing validates every node, and ` +
              `another node in this manifest cannot be published: ${untestedNodeError}`
          );
        }
        // In sample-only mode the cast rows are meaningless (no declared fields); the
        // raw `sample` is the payload. `captured` is left intact above so the 0-record
        // diagnostic still keys off the genuine record count.
        return { result: { rows: sampleOnly ? [] : captured, error, sample }, diagnostics };
      },
    });

    const shown: ConnectorTestResult = { ...result, logs: [...logs, ...diagnostics] };
    return hidden.length > 0 ? redactValues(shown, hidden) : shown;
  }

  /**
   * The child env: the allow-list, the test markers, `own`, the key parameters, the hooks.
   *
   * Allow-list only what the spawned runner genuinely needs. Never spread `...process.env`
   * here — the parent (backend) process env may carry secrets (API keys, DB credentials,
   * etc.) that a project editor's arbitrary manifest/config should never be able to read or
   * exfiltrate via the connector-test child process. The list is shared with
   * ConnectorProcessSpawnerService, which applies it to production runs of the same
   * user-authored manifests; note the test child deliberately does NOT inherit
   * OW_ALLOW_LOCAL_EGRESS, so a live test can never reach a private host.
   */
  private childEnv(
    own: Record<string, string>,
    credential: ConnectorTestCredential | undefined,
    hooks: ConnectorTestHooks
  ): Record<string, string | undefined> {
    const env: Record<string, string | undefined> = {
      ...inheritConnectorEnv(),
      OW_DATAMART_ID: 'test',
      OW_RUN_ID: 'test',
      OW_TEST: '1',
      ...own,
    };
    if (credential) env.OW_KEY_PARAMETERS = JSON.stringify(credential.keyParameters);
    if (hooks.hang) env.FAKE_HANG = '1';
    if (hooks.env) Object.assign(env, hooks.env);
    return env;
  }

  /**
   * Hides the values a CREDENTIALS event rotated, and hands them to the Credential at once.
   * Returns false when no Credential stores them.
   */
  private takeRotated(
    rotated: Record<string, unknown>,
    credential: ConnectorTestCredential | undefined,
    hidden: string[]
  ): boolean {
    hidden.push(
      ...Object.values(rotated).filter((value): value is string => typeof value === 'string')
    );
    credential?.onRotated(rotated);
    return credential !== undefined;
  }

  /**
   * Spawns the runner and feeds its output lines to `run`. Resolves with what `finished`
   * returned, only after the child has exited.
   *
   * `finish(error)` ends the run once: on the timeout, the abort signal, the child's exit or
   * spawn error, or when a line handler calls it. `error` is null for a clean exit.
   */
  private spawnRunner<T>(
    env: Record<string, string | undefined>,
    run: {
      timeoutMs: number;
      timeoutError: string;
      signal?: AbortSignal;
      abortError?: string;
      stdout: (line: string, finish: (error: string | null) => void) => void;
      stderr: (line: string, finish: (error: string | null) => void) => void;
      /** Runs once when the run ends, before the child is stopped. */
      finished: (error: string | null) => T;
    }
  ): Promise<T> {
    return new Promise<T>(resolve => {
      const child = spawn('node', ['--no-deprecation', this.runnerPath()], {
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let settled = false;
      const finish = (error: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        run.signal?.removeEventListener('abort', onAbort);
        // A partial stderr line is still diagnostic on the paths that settle without
        // waiting for `close` (timeout, maxRows reached). Safe to flush here because
        // `settled` is already set, so a stderr handler that calls `finish` returns at once.
        stderrBuffer.flush();
        const value = run.finished(error);
        // Resolve only once the child is gone. The caller releases the concurrency slot
        // when this promise settles, and that slot bounds child PROCESSES — releasing it
        // while one is still running makes the cap count something that no longer exists.
        void this.stopChild(child).then(() => resolve(value));
      };
      const timer = setTimeout(() => finish(run.timeoutError), run.timeoutMs);
      const onAbort = () => finish(run.abortError ?? null);

      // Reassemble lines through the SAME bounded buffer a production connector run
      // uses. A manifest echoes payloads from an API we do not control, so a single
      // newline-free line can be arbitrarily large; without the bound each live test
      // could grow the heap by that line, and up to MAX_CONNECTOR_TESTS_TOTAL of them
      // run at once. Over the cap the buffer emits a truncation notice and drops the
      // rest of that line, leaving later output intact.
      const stdoutBuffer = createCapturedLineBuffer(line => run.stdout(line, finish));
      const stderrBuffer = createCapturedLineBuffer(line => run.stderr(line, finish));
      // Decode on the STREAM, not per chunk. A pipe hands over bytes, so a multi-byte UTF-8
      // character is routinely split across two chunks -- at every 64 KiB boundary of a
      // large response, which is the size at which a connector echoes real payload data.
      // Decoding each chunk on its own turns that character into U+FFFD in both halves, and
      // the sample rows this panel exists to show are exactly where non-ASCII data lives.
      // setEncoding holds the partial sequence until its remaining bytes arrive.
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => stdoutBuffer.push(chunk));
      child.stderr?.on('data', (chunk: string) => stderrBuffer.push(chunk));
      child.on('close', code => {
        if (settled) return;
        stdoutBuffer.flush();
        stderrBuffer.flush();
        // The runner reports every engine failure and exits 0, so any other exit is a crash,
        // and rows read before it do not make the run a success.
        finish(code === 0 ? null : `Test process exited with code ${String(code)}`);
      });
      child.on('error', err => finish(err.message));
      // Last, so a failed spawn already has its `error` listener when the abort stops it.
      if (run.signal?.aborted) onAbort();
      else run.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}
