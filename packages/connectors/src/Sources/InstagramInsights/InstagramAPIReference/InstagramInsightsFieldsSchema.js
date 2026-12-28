/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/* eslint-disable no-unused-vars, no-undef */

// `mediaProductType` marks a node that lists the account's media and keeps this product type.
var InstagramInsightsFieldsSchema = {
  'account': {
    'overview': 'Account',
    'description': 'The profile of the Instagram professional account and its current follower count.',
    'documentation': 'https://developers.facebook.com/documentation/instagram-platform/instagram-graph-api/reference/ig-user',
    'fields': accountFields,
    'uniqueKeys': ['id'],
    'defaultFields': ['id', 'username', 'name', 'followers_count', 'follows_count', 'media_count'],
    'destinationName': 'instagram_account',
    'isTimeSeries': false
  },
  'account_insights': {
    'overview': 'Account Insights',
    'description': 'Daily reach, views, interactions and follower changes of the account. Meta promises 90 days of history for most of these metrics; older days often still return data.',
    'documentation': 'https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights',
    'fields': accountInsightsFields,
    'uniqueKeys': ['date', 'account_id'],
    'defaultFields': ['date', 'account_id', 'views', 'viewers', 'reach', 'accounts_engaged', 'total_interactions', 'likes', 'comments', 'shares', 'saves', 'follows', 'unfollows'],
    'destinationName': 'instagram_account_insights',
    'isTimeSeries': true
  },
  'post_insights': {
    'overview': 'Post Insights',
    'description': 'One row for each feed post (photo, video or carousel) with its metrics as totals since publication. Each import replaces the totals of the posts it reads.',
    'documentation': 'https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights',
    'fields': postInsightsFields,
    'mediaProductType': 'FEED',
    'uniqueKeys': ['published_date', 'media_id'],
    'defaultFields': ['published_date', 'media_id', 'account_id', 'timestamp', 'media_type', 'caption', 'permalink', 'views', 'viewers', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions', 'fetched_at'],
    'destinationName': 'instagram_post_insights',
    'isTimeSeries': true
  },
  'reel_insights': {
    'overview': 'Reel Insights',
    'description': 'One row for each Reel with its metrics as totals since publication. Each import replaces the totals of the Reels it reads.',
    'documentation': 'https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights',
    'fields': reelInsightsFields,
    'mediaProductType': 'REELS',
    'uniqueKeys': ['published_date', 'media_id'],
    'defaultFields': ['published_date', 'media_id', 'account_id', 'timestamp', 'caption', 'permalink', 'views', 'viewers', 'reach', 'likes', 'comments', 'shares', 'saved', 'total_interactions', 'ig_reels_avg_watch_time', 'ig_reels_video_view_total_time', 'fetched_at'],
    'destinationName': 'instagram_reel_insights',
    'isTimeSeries': true
  }
};
