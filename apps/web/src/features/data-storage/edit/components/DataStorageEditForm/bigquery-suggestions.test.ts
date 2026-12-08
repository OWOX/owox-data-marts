import { describe, expect, it } from 'vitest';
import { locationSuggestion, matchLocationOption, projectFillIn } from './bigquery-suggestions';

describe('projectFillIn', () => {
  it('fills in the only project', () => {
    expect(projectFillIn([{ id: 'p1' }])).toEqual({ value: 'p1', hint: 'Only project available.' });
  });

  it('fills in the key project with its hint', () => {
    expect(projectFillIn([{ id: 'p1', source: 'service_account_key' }])).toEqual({
      value: 'p1',
      hint: 'From the Service Account key.',
    });
  });

  it('fills in nothing for several projects or none', () => {
    expect(projectFillIn([{ id: 'p1' }, { id: 'p2' }])).toBeNull();
    expect(projectFillIn([])).toBeNull();
  });
});

describe('matchLocationOption', () => {
  it('matches a location option with case ignored', () => {
    expect(matchLocationOption('eu')).toBe('EU');
    expect(matchLocationOption('EUROPE-WEST1')).toBe('europe-west1');
  });

  it('ignores a location outside the list', () => {
    expect(matchLocationOption('mars-central1')).toBeNull();
  });
});

describe('locationSuggestion', () => {
  it('suggests with the counts', () => {
    expect(
      locationSuggestion({
        locations: [
          { location: 'EU', datasetCount: 19 },
          { location: 'US', datasetCount: 1 },
        ],
        suggestedLocation: 'EU',
      })
    ).toEqual({ value: 'EU', count: 19, total: 20 });
  });

  it('suggests nothing without suggestedLocation', () => {
    expect(locationSuggestion({ locations: [{ location: 'EU', datasetCount: 3 }] })).toBeNull();
  });
});
