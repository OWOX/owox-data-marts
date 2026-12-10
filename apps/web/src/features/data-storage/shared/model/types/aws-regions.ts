import type { LocationOption } from './google-bigquery-locations';

// Regions of the AWS commercial partition, from @aws-sdk/core 3.977.9 (without aws-global).
export const awsRegionOptions: LocationOption[] = [
  // North America
  { value: 'us-east-1', label: 'us-east-1 (N. Virginia, United States)', group: 'North America' },
  { value: 'us-east-2', label: 'us-east-2 (Ohio, United States)', group: 'North America' },
  { value: 'us-west-1', label: 'us-west-1 (N. California, United States)', group: 'North America' },
  { value: 'us-west-2', label: 'us-west-2 (Oregon, United States)', group: 'North America' },
  { value: 'ca-central-1', label: 'ca-central-1 (Montréal, Canada)', group: 'North America' },
  { value: 'ca-west-1', label: 'ca-west-1 (Calgary, Canada)', group: 'North America' },
  { value: 'mx-central-1', label: 'mx-central-1 (Querétaro, Mexico)', group: 'North America' },
  // South America
  { value: 'sa-east-1', label: 'sa-east-1 (São Paulo, Brazil)', group: 'South America' },
  // Europe
  { value: 'eu-central-1', label: 'eu-central-1 (Frankfurt, Germany)', group: 'Europe' },
  { value: 'eu-central-2', label: 'eu-central-2 (Zurich, Switzerland)', group: 'Europe' },
  { value: 'eu-north-1', label: 'eu-north-1 (Stockholm, Sweden)', group: 'Europe' },
  { value: 'eu-south-1', label: 'eu-south-1 (Milan, Italy)', group: 'Europe' },
  { value: 'eu-south-2', label: 'eu-south-2 (Aragón, Spain)', group: 'Europe' },
  { value: 'eu-west-1', label: 'eu-west-1 (Dublin, Ireland)', group: 'Europe' },
  { value: 'eu-west-2', label: 'eu-west-2 (London, United Kingdom)', group: 'Europe' },
  { value: 'eu-west-3', label: 'eu-west-3 (Paris, France)', group: 'Europe' },
  // Middle East
  { value: 'il-central-1', label: 'il-central-1 (Tel Aviv, Israel)', group: 'Middle East' },
  {
    value: 'me-central-1',
    label: 'me-central-1 (Dubai, United Arab Emirates)',
    group: 'Middle East',
  },
  { value: 'me-south-1', label: 'me-south-1 (Manama, Bahrain)', group: 'Middle East' },
  // Africa
  { value: 'af-south-1', label: 'af-south-1 (Cape Town, South Africa)', group: 'Africa' },
  // Asia Pacific
  { value: 'ap-east-1', label: 'ap-east-1 (Hong Kong, Hong Kong)', group: 'Asia Pacific' },
  { value: 'ap-east-2', label: 'ap-east-2 (Taipei, Taiwan)', group: 'Asia Pacific' },
  { value: 'ap-northeast-1', label: 'ap-northeast-1 (Tokyo, Japan)', group: 'Asia Pacific' },
  { value: 'ap-northeast-2', label: 'ap-northeast-2 (Seoul, South Korea)', group: 'Asia Pacific' },
  { value: 'ap-northeast-3', label: 'ap-northeast-3 (Osaka, Japan)', group: 'Asia Pacific' },
  { value: 'ap-south-1', label: 'ap-south-1 (Mumbai, India)', group: 'Asia Pacific' },
  { value: 'ap-south-2', label: 'ap-south-2 (Hyderabad, India)', group: 'Asia Pacific' },
  {
    value: 'ap-southeast-1',
    label: 'ap-southeast-1 (Singapore, Singapore)',
    group: 'Asia Pacific',
  },
  { value: 'ap-southeast-2', label: 'ap-southeast-2 (Sydney, Australia)', group: 'Asia Pacific' },
  { value: 'ap-southeast-3', label: 'ap-southeast-3 (Jakarta, Indonesia)', group: 'Asia Pacific' },
  {
    value: 'ap-southeast-4',
    label: 'ap-southeast-4 (Melbourne, Australia)',
    group: 'Asia Pacific',
  },
  {
    value: 'ap-southeast-5',
    label: 'ap-southeast-5 (Kuala Lumpur, Malaysia)',
    group: 'Asia Pacific',
  },
  {
    value: 'ap-southeast-6',
    label: 'ap-southeast-6 (Auckland, New Zealand)',
    group: 'Asia Pacific',
  },
  { value: 'ap-southeast-7', label: 'ap-southeast-7 (Bangkok, Thailand)', group: 'Asia Pacific' },
];

export function normalizeRegion(value: string): string {
  return value.trim().toLowerCase();
}
