/**
 * What a syncable feature (calendar, contacts) looks like to the runner and to the settings screens. The two real
 * features are built on the generic engine in ./core; the runner only knows this interface.
 */

export type FeatureId = 'calendar' | 'contacts';

/** Every feature, in the order the runner syncs them. */
export const FEATURE_IDS: readonly FeatureId[] = ['calendar', 'contacts'];

/** Why a sync was asked for. */
export type SyncReason =
  'foreground' | 'pull-to-refresh' | 'app-edit' | 'push' | 'background' | 'manual' | 'native-change' | 'enabled';

/** Items changed by one run, per direction. `reverted` counts phone edits undone in a read-only collection. */
export interface FeatureCounts {
  createdNative: number;
  updatedNative: number;
  deletedNative: number;
  createdRemote: number;
  updatedRemote: number;
  deletedRemote: number;
  linked: number;
  reverted: number;
}

export interface SyncProblem {
  /** The server key of the item, when the problem belongs to one item. */
  key?: string;
  /** Plain words, fit for the settings screen. */
  message: string;
}

export interface FeatureReport {
  feature: FeatureId;
  reason: SyncReason;
  startedAt: number;
  finishedAt: number;
  /** No item failed and the run was not stopped. */
  ok: boolean;
  counts: FeatureCounts;
  /** Items where both sides changed the same field; the server value was kept. */
  conflicts: number;
  /** Server deletions that were held back by the mass delete guard. */
  guarded: number;
  errors: SyncProblem[];
  /** Why the whole run stopped: FATAL_SESSION, FATAL_CANCELLED or a sentence. */
  fatal?: string;
  /** The code of the SyncError that stopped the run, when it was one. The sentence is for people; this is for code. */
  fatalCode?: SyncErrorCode;
}

/** `fatal` of a run that ended because the server no longer accepts the session. The runner stops quietly. */
export const FATAL_SESSION = 'session';
/** `fatal` of a run that was aborted through its signal. */
export const FATAL_CANCELLED = 'cancelled';

export type PermissionState = 'granted' | 'denied' | 'undetermined';

export interface SyncFeature {
  id: FeatureId;
  label: string;
  isEnabled(): boolean;
  permission(): Promise<PermissionState>;
  requestPermission(): Promise<boolean>;
  run(options: { reason: SyncReason; signal?: AbortSignal }): Promise<FeatureReport>;
  /** Removes everything this feature put on the phone and its id map. Used when turning it off and on sign-out. */
  clear(): Promise<void>;
}

/**
 * 'forbidden': the server refused to change an item the person may not edit (an invitation they only attend, a
 * read-only share). The engine undoes the phone's copy instead of reporting an error.
 */
export type SyncErrorCode = 'permission' | 'no-local-source' | 'unavailable' | 'session' | 'forbidden' | 'unknown';

/** A failure with a known cause, worded for a person. */
export class SyncError extends Error {
  readonly code: SyncErrorCode;

  constructor(code: SyncErrorCode, message: string) {
    super(message);
    this.name = 'SyncError';
    this.code = code;
  }
}

export function emptyCounts(): FeatureCounts {
  return {
    createdNative: 0,
    updatedNative: 0,
    deletedNative: 0,
    createdRemote: 0,
    updatedRemote: 0,
    deletedRemote: 0,
    linked: 0,
    reverted: 0,
  };
}

/** A report that has not found anything yet: ok, nothing changed. */
export function blankReport(feature: FeatureId, reason: SyncReason, at: number): FeatureReport {
  return {
    feature,
    reason,
    startedAt: at,
    finishedAt: at,
    ok: true,
    counts: emptyCounts(),
    conflicts: 0,
    guarded: 0,
    errors: [],
  };
}
