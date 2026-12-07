import type { UserProjection } from '../../shared/types';

export type PluginPublicationScope = 'deployment' | 'project' | 'member';

export type PluginInstallationState = 'not_installed' | 'installed' | 'uninstalled';

/**
 * Where a plugin comes from, as far as a member is allowed to know.
 *
 * A private repository has no repositoryUrl: naming it would confirm that one specific
 * private repository exists.
 */
export interface PluginSource {
  ownerName: string;
  ownerUrl: string;
  repositoryUrl?: string;
}

/**
 * Mirrors the member-facing backend response exactly.
 *
 * There is deliberately no delivery URL, commit or sync diagnostics here -- those are
 * publisher-only, and the only place a delivery URL reaches the browser is the runtime
 * entry endpoint below.
 */
export interface PluginGalleryEntry {
  pluginId: string;
  displayName: string;
  description: string;
  currentSemver: string | null;
  /** Installing confirms this id: two versions can share a SemVer. */
  currentVersionId: string | null;
  /** GitHub release time of the current version. Optional for the same rolling-deploy reason as addedAt. */
  currentReleasedAt?: string | null;
  /** Why this is visible. Informational: the levels are independent, with no precedence. */
  visibleViaScopes: PluginPublicationScope[];
  suspended: boolean;
  installationState: PluginInstallationState;
  source: PluginSource;
  /**
   * When OWOX first learned of this plugin. Backs the "Newest" ordering.
   *
   * Optional because a backend older than this build does not send it, and the browser
   * can be the newer half of a rolling deploy. Ordering degrades; nothing breaks.
   */
  addedAt?: string;
  /**
   * When this deployment checks GitHub for a newer version on its own.
   *
   * Null while nothing publishes or installs the plugin, which takes it off daily
   * maintenance. Optional for the same rolling-deploy reason as addedAt.
   */
  nextCheckAt?: string | null;
  /** Immutable requirements declared by the current plugin version. */
  credentialRequirements?: (
    | string
    | {
        id: string;
        definitionId?: string;
        optional: boolean;
        models?: readonly string[];
        scopes?: readonly string[];
      }
  )[];
  /** Origin of the server the current version runs backend actions on; absent without one. */
  backendOrigin?: string;
}

export interface InstalledPlugin extends PluginGalleryEntry {
  installationId: string;
  installedAt: string;
  uninstalledAt: string | null;
}

/** The Credential granted to each requirement now; an ungranted requirement is absent. */
export interface PluginCredentialSelections {
  credentialSelections: Record<string, string>;
}

export interface PluginEntryPoint {
  deliveryUrl: string;
  displayName: string;
  /** Stable across releases, renames and transfers -- unlike versionId. */
  pluginId: string;
  versionId: string;
  /** Set by the backend only for a privileged plugin; absent or false for every other plugin. */
  privileged?: boolean;
  credentialHandles: (
    | { name: string; kind: 'exact' }
    | { name: string; kind: 'ai'; models: ('fast' | 'reasoning' | 'embedding' | 'decision')[] }
  )[];
}

export interface PluginRuntimeToken {
  runtimeToken: string;
  /** Seconds. The bridge re-mints ahead of this rather than waiting for a 401. */
  expiresIn: number;
}

export interface OwoxAiStatus {
  models: ('fast' | 'reasoning' | 'embedding' | 'decision')[];
  /** True when calls use the project's credits. */
  billed: boolean;
}

export interface PluginInstallation {
  installationId: string;
  pluginId: string;
  createdAt: string;
  installedAt: string;
  uninstalledAt: string | null;
}

export type PluginScheduleDisabledReason =
  | 'ACTION_NOT_DECLARED'
  | 'INVALID_PARAMETERS'
  | 'PAUSED_BY_ADMIN';

/** A schedule as the plugin page lists it: the settings the plugin chose are not sent. */
export interface PluginScheduleSummary {
  id: string;
  name: string | null;
  action: string;
  cron: string;
  timeZone: string;
  enabled: boolean;
  disabledReason: PluginScheduleDisabledReason | null;
  nextRunAt: string | null;
  lastRun: {
    executionId: string;
    status: string;
    errorCode: string | null;
    finishedAt: string | null;
  } | null;
  createdAt: string;
  modifiedAt: string;
}

/** A schedule as Plugins → Schedules lists it: the caller's own, or every one for a project admin. */
export interface ProjectPluginSchedule extends PluginScheduleSummary {
  pluginId: string;
  /** The current version's display name. */
  pluginName: string;
  installationId: string;
  installationState: 'installed' | 'uninstalled';
  owner: UserProjection | null;
  /** False while the owner is not an active project member: the runs are skipped. Null when unknown. */
  ownerIsMember: boolean | null;
  /** True for the installation owner and for a project admin. */
  canManage: boolean;
}

export type PluginRunStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'TIMED_OUT';

/** `frontend` is a start from the plugin page. */
export type PluginRunTrigger = 'frontend' | 'schedule';

/** One run of a plugin backend action; its input and result are never sent. */
export interface PluginRun {
  id: string;
  pluginId: string;
  pluginName: string;
  pluginVersion: string | null;
  action: string;
  status: PluginRunStatus;
  trigger: PluginRunTrigger;
  scheduleId: string | null;
  /** Null once the schedule is deleted. */
  scheduleName: string | null;
  owner: UserProjection | null;
  createdAt: string;
  queuedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  timeLimitSeconds: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** The 24-hour sweep removed the plugin's own message. */
  errorMessageCleared: boolean;
  canCancel: boolean;
}

export interface PluginRunPage {
  items: PluginRun[];
  nextCursor: string | null;
}

/** Run History filters; the API applies userId for project admins only. */
export interface PluginRunFilters {
  statuses: PluginRunStatus[];
  trigger?: PluginRunTrigger;
  pluginId?: string;
  scheduleId?: string;
  userId?: string;
}

/**
 * What the deployment's managed check did.
 *
 * `already_running` means another check for this plugin is recent or in flight and its
 * result stands; `failed` means the current version is still active and the deployment
 * tries again at its next daily check.
 */
export type PluginUpdateOutcome = 'updated' | 'up_to_date' | 'already_running' | 'failed';

export interface PluginUpdateResult {
  pluginId: string;
  repository?: string;
  currentVersionId: string | null;
  currentSemver: string | null;
  /** Optional for the same rolling-deploy reason as addedAt; `updated` is the fallback. */
  outcome?: PluginUpdateOutcome;
  /** False when nothing newer was found -- a normal outcome, not a failure. */
  updated: boolean;
  /** When the deployment checks again on its own. Asking now does not move it. */
  nextCheckAt?: string | null;
  /** Present for publishers of this plugin; null for ordinary members. */
  diagnostics?: PluginPublisherDiagnostics | null;
}

/** Publisher management diagnostics; only management API responses carry it. */
export interface PluginPublisherDiagnostics {
  deliveryUrl: string | null;
  commitSha: string | null;
  accessMode: string | null;
  syncedAt: string | null;
  acceptedSemvers: string[];
  unchangedSemvers: string[];
  rejections: {
    tagName: string;
    githubReleaseId: string | null;
    code: string;
    detail: string;
  }[];
}

export interface PluginPublication {
  publicationId: string;
  pluginId: string;
  /** Canonical `owner/name`. Unpublish addresses a publication by this, not by id. */
  repository: string;
  scope: PluginPublicationScope;
  isActive: boolean;
  allProjects: boolean;
  audienceProjectIds: string[];
  currentSemver: string | null;
  /** Publisher management diagnostics; present on management API responses. */
  diagnostics?: PluginPublisherDiagnostics;
}

export interface PublishPluginRequest {
  repository: string;
  scope: PluginPublicationScope;
}

export type PluginHistoryType = 'all' | 'installations' | 'publications';

export type PluginHistoryAction =
  | 'install'
  | 'restore'
  | 'uninstall'
  | 'publish'
  | 'unpublish'
  | 'update'
  | 'suspend'
  | 'resume';

export type PluginHistoryActor =
  | { kind: 'you' }
  | { kind: 'member'; name: string }
  | { kind: 'deployment' };

export interface PluginHistoryEvent {
  id: string;
  occurredAt: string;
  action: PluginHistoryAction;
  /** Set for publish and unpublish only. */
  scope: PluginPublicationScope | null;
  plugin: { pluginId: string; displayName: string; ownerName: string };
  actor: PluginHistoryActor | null;
  version: string | null;
}

export interface PluginHistoryPage {
  items: PluginHistoryEvent[];
  nextCursor: string | null;
}
