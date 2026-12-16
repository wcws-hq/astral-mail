/** The features the runner can sync. They register themselves once at start-up; nothing here knows what a feature does. */
import type { FeatureId, SyncFeature } from './feature';

const features = new Map<FeatureId, SyncFeature>();

/** Registering an id again replaces the earlier feature. */
export function registerFeature(feature: SyncFeature): void {
  features.set(feature.id, feature);
}

export function getFeatures(): SyncFeature[] {
  return [...features.values()];
}

export function getFeature(id: FeatureId): SyncFeature | undefined {
  return features.get(id);
}

/** For tests. */
export function resetFeatures(): void {
  features.clear();
}
