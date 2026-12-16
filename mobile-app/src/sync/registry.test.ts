import { blankReport, type FeatureId, type SyncFeature } from './feature';
import { getFeature, getFeatures, registerFeature, resetFeatures } from './registry';

const feature = (id: FeatureId, label: string = id): SyncFeature => ({
  id,
  label,
  isEnabled: () => true,
  permission: () => Promise.resolve('granted'),
  requestPermission: () => Promise.resolve(true),
  run: ({ reason }) => Promise.resolve(blankReport(id, reason, 0)),
  clear: () => Promise.resolve(),
});

beforeEach(() => {
  resetFeatures();
});

describe('feature registry', () => {
  it('starts empty', () => {
    expect(getFeatures()).toEqual([]);
    expect(getFeature('calendar')).toBeUndefined();
  });

  it('finds features by id and lists them in the order they were registered', () => {
    const contacts = feature('contacts');
    const calendar = feature('calendar');
    registerFeature(contacts);
    registerFeature(calendar);
    expect(getFeature('calendar')).toBe(calendar);
    expect(getFeature('contacts')).toBe(contacts);
    expect(getFeatures()).toEqual([contacts, calendar]);
  });

  it('replaces a feature registered again, keeping its place', () => {
    const first = feature('calendar', 'first');
    const second = feature('calendar', 'second');
    registerFeature(first);
    registerFeature(feature('contacts'));
    registerFeature(second);
    expect(getFeature('calendar')?.label).toBe('second');
    expect(getFeatures().map((entry) => entry.id)).toEqual(['calendar', 'contacts']);
  });

  it('forgets everything on reset', () => {
    registerFeature(feature('calendar'));
    resetFeatures();
    expect(getFeatures()).toEqual([]);
  });
});
