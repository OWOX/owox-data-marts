import { z } from 'zod';
import type { AnnouncedRelease, ReleaseChapter } from '../model/types';

/**
 * Published by owox.com with its changelog page: the recent releases, newest first, with their
 * dates, changes and what's-new videos. `releasedAt` is midnight UTC of the release day.
 */
export const RELEASE_FEED_URL = 'https://www.owox.com/product/changelog/releases.json';

// The same shapes owox.com writes into the feed.
const releaseSchema = z.object({
  // The feed also lists patch releases. They bring fixes, so they are not announced: only a
  // version that ends in `.0` is kept.
  version: z.string().regex(/^\d+\.\d+\.0$/),
  releasedAt: z.iso.datetime().nullable().catch(null),
  videoUrl: z
    .string()
    .regex(/^https:\/\/customer-[a-z0-9]+\.cloudflarestream\.com\/[0-9a-f]+\/iframe$/)
    .nullable()
    .catch(null),
  chapters: z.array(z.unknown()).catch([]),
  changes: z.array(z.unknown()).catch([]),
});

const chapterSchema = z.object({
  title: z.string().trim().min(1),
  startTime: z.number().nonnegative(),
  label: z
    .string()
    .regex(/^\d+:\d{2}$/)
    .optional()
    .catch(undefined),
});

const changeSchema = z.string().trim().min(1);

const feedSchema = z.object({ releases: z.array(z.unknown()) });

/** Keeps the well-formed releases, chapters and changes of the feed and drops anything else. */
export function parseReleaseFeed(payload: unknown): AnnouncedRelease[] {
  const feed = feedSchema.safeParse(payload);
  if (!feed.success) return [];

  return feed.data.releases.flatMap((item): AnnouncedRelease[] => {
    const release = releaseSchema.safeParse(item);
    if (!release.success) return [];
    const { version, releasedAt, videoUrl } = release.data;
    // Chapters belong to the video, so without one they have nothing to play.
    const chapters = videoUrl
      ? release.data.chapters.flatMap((chapter): ReleaseChapter[] => {
          const parsed = chapterSchema.safeParse(chapter);
          return parsed.success ? [parsed.data] : [];
        })
      : [];
    const changes = release.data.changes.flatMap(change => {
      const parsed = changeSchema.safeParse(change);
      return parsed.success ? [parsed.data] : [];
    });
    return [{ version, releasedAt, videoUrl, chapters, changes }];
  });
}

export async function fetchReleaseFeed(): Promise<AnnouncedRelease[]> {
  const response = await fetch(RELEASE_FEED_URL, { credentials: 'omit' });
  if (!response.ok) throw new Error(`Release feed request failed: ${response.status}`);
  return parseReleaseFeed(await response.json());
}
