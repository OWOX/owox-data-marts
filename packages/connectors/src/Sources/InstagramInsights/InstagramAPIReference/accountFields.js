/**
 * Copyright (c) OWOX, Inc.
 *
 * For the full copyright and license information, please view the LICENSE
 * file that was distributed with this source code.
 */

/* eslint-disable no-unused-vars, no-undef */

// Fields of the Instagram User object. Each name is the name the Graph API uses.
var accountFields = {
  'id': {
    'description': 'The ID of the Instagram professional account.',
    'type': DATA_TYPES.STRING
  },
  'username': {
    'description': 'The username of the account, without the @ sign.',
    'type': DATA_TYPES.STRING
  },
  'name': {
    'description': 'The profile name of the account.',
    'type': DATA_TYPES.STRING
  },
  'biography': {
    'description': 'The text of the profile bio.',
    'type': DATA_TYPES.STRING
  },
  'website': {
    'description': 'The website address shown on the profile.',
    'type': DATA_TYPES.STRING
  },
  'followers_count': {
    'description': 'The number of accounts that follow this account at the time of the import.',
    'type': DATA_TYPES.INTEGER
  },
  'follows_count': {
    'description': 'The number of accounts this account follows at the time of the import.',
    'type': DATA_TYPES.INTEGER
  },
  'media_count': {
    'description': 'The number of posts and Reels published by the account.',
    'type': DATA_TYPES.INTEGER
  },
  'profile_picture_url': {
    'description': 'The address of the profile picture. Meta changes this address over time.',
    'type': DATA_TYPES.STRING
  }
};
