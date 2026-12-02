import { z } from 'zod';
import { colorToken, colorValue, fontFamily, isGoogleFontStylesheet } from './dashboard-rules';

export const MAX_LOGO_BYTES = 300_000;
export const MAX_FONT_BYTES = 512_000;
const color = z.string().max(80).regex(colorValue, 'Use a hex, rgb() or rgba() color.');
const palette = z.record(z.string().regex(colorToken), color);
const family = z
  .string()
  .min(1)
  .max(80)
  .refine(value => fontFamily.test(value), 'Provide one font family name.');

const httpsAsset = z
  .string()
  .max(2048)
  .regex(/^https:\/\//)
  .refine(value => {
    const url = URL.parse(value);
    return !!url && !url.username && !url.password && !url.hash;
  }, 'Use a public HTTPS asset URL without credentials or a fragment.');

function assetSource(mime: string, maxBytes: number) {
  return z.union([
    httpsAsset,
    z
      .string()
      .max(4 * Math.ceil(maxBytes / 3) + 40)
      .regex(
        new RegExp(`^data:${mime};base64,[A-Za-z0-9+/]+={0,2}$`),
        'Provide an embedded asset or a public HTTPS URL.'
      ),
  ]);
}

const font = z.union([
  family,
  z.strictObject({
    family,
    src: assetSource('font/woff2', MAX_FONT_BYTES),
  }),
]);
export const dashboardThemeSchema = z.strictObject({
  logo: z
    .union([
      z.literal(false),
      z.strictObject({
        src: assetSource('image/(?:png|jpeg|gif|webp|svg\\+xml)', MAX_LOGO_BYTES),
        alt: z.string().trim().min(1).max(200).optional(),
        scale: z.number().min(0.5).max(1.5).optional(),
      }),
    ])
    .optional(),
  font_body: font.optional(),
  font_mono: font.optional(),
  fonts_css: z
    .string()
    .max(2048)
    .refine(isGoogleFontStylesheet, 'Use a Google Fonts family stylesheet.')
    .optional(),
  tokens: z.strictObject({ dark: palette.optional(), light: palette.optional() }).optional(),
  color_scheme: z.enum(['light', 'dark']).optional(),
  follow_viewer: z.boolean().optional(),
  radius: z.number().int().nonnegative().optional(),
  grid: z.boolean().optional(),
});
export type DashboardTheme = z.infer<typeof dashboardThemeSchema>;
