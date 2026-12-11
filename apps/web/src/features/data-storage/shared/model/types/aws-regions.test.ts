import { describe, expect, it } from 'vitest';
import { awsRegionOptions, normalizeRegion } from './aws-regions';

describe('awsRegionOptions', () => {
  it('has unique region IDs in the AWS format', () => {
    const ids = awsRegionOptions.map(o => o.value);
    expect(new Set(ids).size).toBe(ids.length);
    ids.forEach(id => {
      expect(id).toMatch(/^[a-z]{2}(-[a-z]+)+-\d$/);
    });
  });
  it('has no China, GovCloud, ISO or European Sovereign Cloud regions', () => {
    awsRegionOptions.forEach(o => {
      expect(o.value).not.toMatch(/^(cn-|us-gov-|us-iso|eusc-)/);
    });
  });
  it('labels each region "<id> (<place>, <country>)" or "<id> (<country>)" in a known group', () => {
    const groups = [
      'North America',
      'South America',
      'Europe',
      'Middle East',
      'Africa',
      'Asia Pacific',
    ];
    awsRegionOptions.forEach(o => {
      expect(o.label).toMatch(new RegExp(`^${o.value} \\((.+, )?.+\\)$`));
      expect(groups).toContain(o.group);
    });
    expect(awsRegionOptions.map(o => o.label)).toContain('me-central-1 (United Arab Emirates)');
    expect(awsRegionOptions.map(o => o.value)).toEqual(
      expect.arrayContaining(['us-east-1', 'eu-west-1'])
    );
  });
});

describe('normalizeRegion', () => {
  it('trims and lowercases a typed region', () => {
    expect(normalizeRegion(' EU-WEST-1 ')).toBe('eu-west-1');
  });

  it('removes spaces inside a typed region', () => {
    expect(normalizeRegion(' EU-West -1 ')).toBe('eu-west-1');
  });
});
