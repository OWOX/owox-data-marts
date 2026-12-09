import type { RouteObject } from 'react-router';
import { GoogleOAuthCallbackPage } from '../features/google-oauth/pages/GoogleOAuthCallbackPage';
import {
  TikTokCallback,
  MicrosoftCallback,
  GoogleAdsCallback,
  GoogleSheetsCallback,
  LinkedInCallback,
  RedditCallback,
} from '../pages/oauth';

export const oauthRoutes: RouteObject = {
  path: 'oauth',
  children: [
    {
      path: 'tiktok/callback',
      element: <TikTokCallback />,
    },
    {
      path: 'microsoft-ads/callback',
      element: <MicrosoftCallback />,
    },
    {
      path: 'google-ads/callback',
      element: <GoogleAdsCallback />,
    },
    {
      path: 'google-sheets/callback',
      element: <GoogleSheetsCallback />,
    },
    {
      path: 'google/callback',
      element: <GoogleOAuthCallbackPage />,
    },
    {
      path: 'linkedin-ads/callback',
      element: <LinkedInCallback />,
    },
    {
      path: 'linkedin-pages/callback',
      element: <LinkedInCallback />,
    },
    {
      path: 'reddit-ads/callback',
      element: <RedditCallback />,
    },
  ],
};
