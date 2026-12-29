import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PublicOriginService } from '../../common/config/public-origin.service';
import { GithubAccessMode } from '../enums/github-access-mode.enum';

const DEFAULT_GITHUB_API_BASE_URL = 'https://api.github.com';
const DEFAULT_AUTHENTICATED_SYNC_MIN_INTERVAL_SEC = 30;
const DEFAULT_ANONYMOUS_SYNC_MIN_INTERVAL_SEC = 300;
const DEFAULT_REMOTE_PROBE_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_SCHEDULES_PER_INSTALLATION = 20;
const DEFAULT_MAX_SCHEDULE_PARAMETERS_KIB = 64;
const DEFAULT_SCHEDULE_RETRY_SEC = 60;
const DEFAULT_SCHEDULE_STUCK_SEC = 600;
const DEFAULT_QUEUE_SWEEP_INSTALLATIONS = 500;

/** Redirect hops followed while validating a delivery URL. Not configurable. */
const MAX_REDIRECT_HOPS = 5;

/**
 * One page of 100 releases. Not configurable: a sync walks releases newest first and stops
 * at the first that validates, so a second page could only ever hold versions that cannot
 * become current. Needing one would mean the newest hundred releases are all broken, which
 * is the publisher's problem to fix rather than the deployment's to tune around.
 */
const MAX_RELEASE_PAGES = 1;

/**
 * How many releases a sync tries before it stops. Each one costs a few GitHub calls, and all
 * projects of the deployment share its GitHub quota.
 */
export const MAX_RELEASES_TRIED = 10;

@Injectable()
export class PluginHostConfigService {
  constructor(
    private readonly config: ConfigService,
    private readonly publicOriginService: PublicOriginService
  ) {}

  /**
   * API key IDs allowed to publish, unpublish, suspend and resume at deployment scope.
   *
   * This allowlist is the whole authorization model for deployment scope -- it stands in
   * for the deployment administration panel the spec deliberately does not build. An unset
   * or blank value yields an empty list, which denies everyone; it must never mean "any".
   */
  get deploymentPublisherApiKeyIds(): readonly string[] {
    return (this.config.get<string>('OWOX_DEPLOYMENT_PLUGIN_PUBLISHER_API_KEY_IDS') ?? '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);
  }

  /**
   * Numeric GitHub repository ids of privileged plugins. An unset or blank value yields an
   * empty list, which means "no plugin is privileged" -- never "any".
   */
  get privilegedPluginRepositoryIds(): readonly string[] {
    return (this.config.get<string>('OWOX_PRIVILEGED_PLUGIN_REPOSITORY_IDS') ?? '')
      .split(',')
      .map(id => id.trim())
      .filter(Boolean);
  }

  /**
   * Https origins privileged plugins are delivered from, normalized with `new URL(value).origin`;
   * unparseable and non-https entries are dropped (which also keeps out the "null" origin of
   * a file: or data: URL). An unset or blank value yields an empty list, which means "no
   * plugin is privileged" -- never "any".
   */
  get privilegedPluginOrigins(): readonly string[] {
    const origins: string[] = [];
    for (const value of (this.config.get<string>('OWOX_PRIVILEGED_PLUGIN_ORIGINS') ?? '').split(
      ','
    )) {
      try {
        const url = new URL(value.trim());
        if (url.protocol === 'https:') {
          origins.push(url.origin);
        }
      } catch {
        // Not a URL: dropped rather than guessed at.
      }
    }
    return origins;
  }

  /**
   * A plugin is privileged only when its repository and the origin of its
   * delivery URL are both listed. A plugin served from the deployment's own host never
   * qualifies. Host names are compared, not origins: PUBLIC_ORIGIN without a scheme, or
   * one behind TLS termination, reads as http here and would never equal a listed https
   * origin. The port is left out because cookies are shared across ports of one host.
   */
  isPrivilegedPlugin(githubRepoId: string, deliveryUrl: string): boolean {
    const publicOrigin = this.publicOrigin;
    if (!publicOrigin || !this.privilegedPluginRepositoryIds.includes(githubRepoId)) {
      return false;
    }
    let delivery: URL;
    try {
      delivery = new URL(deliveryUrl);
    } catch {
      return false;
    }
    return (
      delivery.hostname !== new URL(publicOrigin).hostname &&
      this.privilegedPluginOrigins.includes(delivery.origin)
    );
  }

  get githubApiBaseUrl(): string {
    return this.trimmed('GITHUB_API_BASE_URL') ?? DEFAULT_GITHUB_API_BASE_URL;
  }

  get githubAppId(): string | undefined {
    return this.trimmed('GITHUB_APP_ID');
  }

  /** Only used to build the actionable "install the app here" URL. */
  get githubAppSlug(): string | undefined {
    return this.trimmed('GITHUB_APP_SLUG');
  }

  /**
   * Accepts the PEM itself, or just its base64 body with the armour left off.
   *
   * The armour is what makes a PEM hostile to secret pipelines: `-----BEGIN RSA PRIVATE
   * KEY-----` carries spaces, and the body carries newlines. A store that ends in an
   * unquoted `export KEY=$value` splits on the spaces and eats the backslashes, so the
   * process receives no usable key and no way to tell that is what happened. The body
   * alone is a single word with neither, so it arrives intact and we rebuild the rest.
   *
   * `RSA PRIVATE KEY` for the rebuilt armour because OpenSSL reads both PKCS#1 (what
   * GitHub hands out) and PKCS#8 under it, which leaves nothing to detect.
   */
  get githubAppPrivateKey(): string | undefined {
    // PEM keys are commonly supplied as a single line with escaped newlines.
    const value = this.trimmed('GITHUB_APP_PRIVATE_KEY')?.replace(/\\n/g, '\n');
    if (!value || value.startsWith('-----')) {
      return value;
    }

    return `-----BEGIN RSA PRIVATE KEY-----\n${value}\n-----END RSA PRIVATE KEY-----`;
  }

  /**
   * Which GITHUB_APP_* variables are absent. Empty means App mode is fully configured.
   *
   * Named rather than boolean because a partially configured deployment is the failure
   * worth reporting: App mode switches off silently, and the anonymous fallback then
   * reports a private repository as "install the App", which sends the publisher to
   * GitHub for a fault that lives in our own environment.
   */
  get missingGithubAppVars(): string[] {
    return [
      !this.githubAppId && 'GITHUB_APP_ID',
      !this.githubAppSlug && 'GITHUB_APP_SLUG',
      !this.githubAppPrivateKey && 'GITHUB_APP_PRIVATE_KEY',
    ].filter(Boolean) as string[];
  }

  get isAppModeConfigured(): boolean {
    return this.missingGithubAppVars.length === 0;
  }

  /** Self-managed deployments only. Read by the server, never by the CLI. */
  get githubToken(): string | undefined {
    return this.trimmed('GITHUB_TOKEN');
  }

  getSyncMinIntervalMs(accessMode: GithubAccessMode): number {
    const defaultSeconds =
      accessMode === GithubAccessMode.ANONYMOUS
        ? DEFAULT_ANONYMOUS_SYNC_MIN_INTERVAL_SEC
        : DEFAULT_AUTHENTICATED_SYNC_MIN_INTERVAL_SEC;

    return this.numeric('PLUGIN_HOST_SYNC_MIN_INTERVAL_SEC', defaultSeconds) * 1000;
  }

  get maxReleasePages(): number {
    return MAX_RELEASE_PAGES;
  }

  get remoteProbeTimeoutMs(): number {
    return this.numeric('PLUGIN_HOST_REMOTE_PROBE_TIMEOUT_MS', DEFAULT_REMOTE_PROBE_TIMEOUT_MS);
  }

  get maxRedirectHops(): number {
    return MAX_REDIRECT_HOPS;
  }

  get maxSchedulesPerInstallation(): number {
    return this.numeric(
      'PLUGIN_HOST_MAX_SCHEDULES_PER_INSTALLATION',
      DEFAULT_MAX_SCHEDULES_PER_INSTALLATION
    );
  }

  get maxScheduleParametersBytes(): number {
    return (
      this.numeric('PLUGIN_HOST_MAX_SCHEDULE_PARAMETERS_KIB', DEFAULT_MAX_SCHEDULE_PARAMETERS_KIB) *
      1024
    );
  }

  /** How soon a schedule that could not start for a passing reason, such as a database error, tries again. */
  get scheduleRetrySeconds(): number {
    return this.numeric('PLUGIN_HOST_SCHEDULE_RETRY_SEC', DEFAULT_SCHEDULE_RETRY_SEC);
  }

  /** After this long in processing, the scheduler takes a schedule back from a replica that died. */
  get scheduleStuckSeconds(): number {
    return this.numeric('PLUGIN_HOST_SCHEDULE_STUCK_SEC', DEFAULT_SCHEDULE_STUCK_SEC);
  }

  /** Installations with queued runs that the sweep reads per page. */
  get queueSweepInstallations(): number {
    return this.numeric('PLUGIN_HOST_QUEUE_SWEEP_INSTALLATIONS', DEFAULT_QUEUE_SWEEP_INSTALLATIONS);
  }

  /**
   * Origin a plugin vendor may name in `frame-ancestors` for us to accept it.
   *
   * The deployment's own public origin, not a second setting beside it. A separate
   * variable would have to mean "PUBLIC_ORIGIN is right for everything except plugins",
   * and the page that embeds the iframe is served from that same origin -- so two values
   * could only ever drift into validating against something that is not the real embedder.
   */
  get publicOrigin(): string | undefined {
    try {
      return new URL(this.publicOriginService.getPublicOrigin()).origin;
    } catch {
      // getPublicOrigin falls back to localhost and validates before returning, so this
      // is unreachable in practice; refusing beats booting on an origin we cannot parse.
      return undefined;
    }
  }

  /**
   * Not every value arrives as a string: the boot-time schema in env-validation.config
   * coerces the numeric plugin settings, so ConfigService hands back numbers for them.
   * Normalizing here keeps that a detail of validation rather than a trap for callers.
   */
  private trimmed(key: string): string | undefined {
    const value = this.config.get<unknown>(key);
    return value === undefined || value === null ? undefined : String(value).trim() || undefined;
  }

  private numeric(key: string, fallback: number): number {
    const parsed = Number(this.trimmed(key));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
}
