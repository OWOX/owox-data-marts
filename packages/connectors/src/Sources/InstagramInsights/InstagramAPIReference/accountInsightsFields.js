/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/* eslint-disable no-unused-vars, no-undef */

// A field with `metric` is requested from GET /{ig-user-id}/insights under that name, as a
// total for one day. `breakdown` splits the metric, and the field takes the part whose
// dimension value is `breakdown.value`. A field without `metric` is filled by the source.
var accountInsightsFields = {
  'date': {
    'description': 'The day the metrics belong to. Meta counts a day in Pacific Time, so it starts at 07:00 or 08:00 UTC. The current day is incomplete until it ends.',
    'type': DATA_TYPES.DATE,
    'GoogleBigQueryPartitioned': true
  },
  'account_id': {
    'description': 'The ID of the Instagram professional account.',
    'type': DATA_TYPES.STRING
  },
  'reach': {
    'description': 'The number of unique accounts that saw your content at least once, including in ads. Estimated. Do not sum it across days: the same account is counted on each day.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'reach'
  },
  'views': {
    'description': 'The number of times your posts, Reels and stories were played or displayed.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'views'
  },
  'viewers': {
    'description': 'The number of Accounts Center accounts that viewed your content at least once, including in ads. Estimated. Meta keeps it for 200 days. Do not sum it across days.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'viewers'
  },
  'total_views': {
    'description': 'The number of times your content was played or displayed on Instagram, plus the views of your crossposted content on Facebook. Includes ads.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_views'
  },
  'accounts_engaged': {
    'description': 'The number of accounts that interacted with your content, including in ads. Estimated. Do not sum it across days.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'accounts_engaged'
  },
  'total_interactions': {
    'description': 'The number of interactions with your posts, stories, Reels, videos and live videos, including boosted content.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_interactions'
  },
  'likes': {
    'description': 'The number of likes on your posts, Reels and videos.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'likes'
  },
  'comments': {
    'description': 'The number of comments on your posts, Reels, videos and live videos.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'comments'
  },
  'shares': {
    'description': 'The number of shares of your posts, stories, Reels, videos and live videos.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'shares'
  },
  'saves': {
    'description': 'The number of saves of your posts, Reels and videos.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'saves'
  },
  'replies': {
    'description': 'The number of replies to your stories, including text replies and quick reactions.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'replies'
  },
  'reposts': {
    'description': 'The number of reposts of your posts, stories, Reels and videos.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'reposts'
  },
  'profile_links_taps': {
    'description': 'The number of taps on the address, call, email and text buttons of your profile.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'profile_links_taps'
  },
  'profile_views': {
    'description': 'The number of times your profile was viewed. Meta accepts this metric but does not list it in its reference.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'profile_views'
  },
  'website_clicks': {
    'description': 'The number of taps on the website link of your profile. Meta accepts this metric but does not list it in its reference.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'website_clicks'
  },
  'active_follower_count': {
    'description': 'The total number of followers the account had on the day. Available from July 7, 2026, for accounts with 100 followers or more. Empty for the current day.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'active_follower_count'
  },
  'follows': {
    'description': 'The number of accounts that followed you on the day. Available for accounts with 100 followers or more.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'follows_and_unfollows',
    'breakdown': { 'name': 'follow_type', 'value': 'FOLLOWER' }
  },
  'unfollows': {
    'description': 'The number of accounts that unfollowed you or left Instagram on the day. Available for accounts with 100 followers or more.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'follows_and_unfollows',
    'breakdown': { 'name': 'follow_type', 'value': 'NON_FOLLOWER' }
  }
};
