/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/* eslint-disable no-unused-vars, no-undef */

// A field with `mediaField` is read from the Instagram Media object under that name. A field
// with `metric` is requested from GET /{ig-media-id}/insights under that name; Meta returns
// it as a total since publication. A field with neither is filled by the source.
// Posts and Reels live in one file because both spread the shared maps below, and the
// bundle does not promise an order between files.
var mediaMetadataFields = {
  'media_id': {
    'description': 'The ID of the post or Reel.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'id'
  },
  'account_id': {
    'description': 'The ID of the Instagram professional account that published it.',
    'type': DATA_TYPES.STRING
  },
  'published_date': {
    'description': 'The day of publication, in UTC.',
    'type': DATA_TYPES.DATE,
    'GoogleBigQueryPartitioned': true
  },
  'timestamp': {
    'description': 'The time of publication, in UTC.',
    'type': DATA_TYPES.TIMESTAMP,
    'mediaField': 'timestamp'
  },
  'caption': {
    'description': 'The caption text.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'caption'
  },
  'media_type': {
    'description': 'The media type: IMAGE, VIDEO or CAROUSEL_ALBUM.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'media_type'
  },
  'media_product_type': {
    'description': 'The surface the media was published to: FEED or REELS.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'media_product_type'
  },
  'permalink': {
    'description': 'The permanent address of the post or Reel on Instagram.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'permalink'
  },
  'shortcode': {
    'description': 'The short code from the address of the post or Reel.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'shortcode'
  },
  'thumbnail_url': {
    'description': 'The address of the video thumbnail. Empty for images. Meta changes this address over time.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'thumbnail_url'
  },
  'media_url': {
    'description': 'The address of the media file. Empty for a video with copyrighted or licensed audio. Meta changes this address over time.',
    'type': DATA_TYPES.STRING,
    'mediaField': 'media_url'
  },
  'like_count': {
    'description': 'The number of likes, read from the post or Reel itself. Filled also for media Meta has no insights for, such as posts published before the account became professional. Empty when the owner hides like counts.',
    'type': DATA_TYPES.INTEGER,
    'mediaField': 'like_count'
  },
  'comments_count': {
    'description': 'The number of comments, read from the post or Reel itself. Filled also for media Meta has no insights for.',
    'type': DATA_TYPES.INTEGER,
    'mediaField': 'comments_count'
  },
  'fetched_at': {
    'description': 'The time the metrics were read. Metrics are totals since publication, so a later import replaces them.',
    'type': DATA_TYPES.TIMESTAMP
  }
};

var mediaEngagementFields = {
  'reach': {
    'description': 'The number of unique accounts that saw the media at least once. Estimated. The Instagram app shows Viewers instead; see the viewers field.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'reach'
  },
  'views': {
    'description': 'The number of times the media was played or displayed on Instagram. Does not count ads. Meta returns 0 for media published before July 2024, when it started counting views.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'views'
  },
  'viewers': {
    'description': 'The number of Accounts Center accounts that viewed the media at least once, shown as Viewers in the Instagram app. Does not count ads. Estimated. For media published before Meta started counting viewers, Meta returns the reach value here, and the Instagram app shows a smaller number.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'viewers'
  },
  'likes': {
    'description': 'The number of likes on the media. Does not count likes on ads made from it.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'likes'
  },
  'comments': {
    'description': 'The number of comments on the media. Does not count comments on ads made from it.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'comments'
  },
  'shares': {
    'description': 'The number of shares of the media.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'shares'
  },
  'saved': {
    'description': 'The number of times the media was saved.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'saved'
  },
  'reposts': {
    'description': 'The number of reposts of the media, minus deleted reposts.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'reposts'
  },
  'total_interactions': {
    'description': 'The number of likes, saves, comments and shares, minus unlikes, unsaves and deleted comments.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_interactions'
  },
  'total_views': {
    'description': 'The number of times the media was seen on all surfaces, including ads made from it and Facebook.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_views'
  },
  'total_viewers': {
    'description': 'The number of Accounts Center accounts that viewed the media at least once, including in ads made from it. An account that saw both can be counted twice. Estimated. For media published before Meta started counting viewers, Meta returns the reach value here.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_viewers'
  },
  'total_likes': {
    'description': 'The number of likes on all surfaces, including ads made from the media.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_likes'
  },
  'total_comments': {
    'description': 'The number of comments on all surfaces, including ads made from the media.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'total_comments'
  }
};

var postInsightsFields = {
  ...mediaMetadataFields,
  ...mediaEngagementFields,
  'follows': {
    'description': 'The number of accounts that started following you from the post.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'follows'
  },
  'profile_visits': {
    'description': 'The number of times your profile was visited from the post.',
    'type': DATA_TYPES.INTEGER,
    'metric': 'profile_visits'
  }
};

var reelInsightsFields = {
  ...mediaMetadataFields,
  'is_shared_to_feed': {
    'description': 'True when the Reel is also shown in the feed.',
    'type': DATA_TYPES.BOOLEAN,
    'mediaField': 'is_shared_to_feed'
  },
  ...mediaEngagementFields,
  'ig_reels_avg_watch_time': {
    'description': 'The average time spent playing the Reel, in milliseconds.',
    'type': DATA_TYPES.NUMBER,
    'metric': 'ig_reels_avg_watch_time'
  },
  'ig_reels_video_view_total_time': {
    'description': 'The total time the Reel was played, including replays, in milliseconds.',
    'type': DATA_TYPES.NUMBER,
    'metric': 'ig_reels_video_view_total_time'
  },
  'reels_skip_rate': {
    'description': 'The percentage of first views in which the viewer skipped the Reel within 3 seconds, from 0 to 100. Estimated.',
    'type': DATA_TYPES.NUMBER,
    'metric': 'reels_skip_rate'
  }
};
