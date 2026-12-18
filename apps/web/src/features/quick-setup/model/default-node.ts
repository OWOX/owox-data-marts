export const DEFAULT_NODE: Record<string, string> = {
  FacebookMarketing: 'ad-account/insights-by-campaign',
  TikTokAds: 'ad_insights',
  GoogleAds: 'campaigns_stats',
  LinkedInAds: 'adAnalytics',
  XAds: 'stats',
  RedditAds: 'report',
};

export function defaultNode(connectorName: string, nodes: { name: string }[]): string | undefined {
  const listed = DEFAULT_NODE[connectorName];
  return (nodes.find(node => node.name === listed) ?? nodes.at(0))?.name;
}
