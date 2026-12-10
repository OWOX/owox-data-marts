import { readBoundedBody } from '../../../common/helpers/read-bounded-body.helper';
import { fetchPublicUrl } from '../../../common/helpers/safe-url.helper';
import { MAX_LOGO_BYTES, type DashboardTheme } from './dashboard-theme.schema';

function logoMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')
    return 'image/webp';
  let svg = bytes
    .toString('utf8')
    .trimStart()
    .replace(/^<\?xml\s[^?]*\?>\s*/i, '');
  while (svg.startsWith('<!--')) {
    const end = svg.indexOf('-->', 4);
    if (end === -1) return;
    svg = svg.slice(end + 3).trimStart();
  }
  // SVGs are displayed exclusively as img sources, never inserted as markup.
  if (
    /^<svg(?:\s|>)/i.test(svg) &&
    !/<!DOCTYPE|<!ENTITY|<(?:[\w.-]+:)?(?:script|foreignObject)\b|\son[\w:-]+\s*=|javascript:/i.test(
      svg
    )
  )
    return 'image/svg+xml';
}

async function embedLogo(src: string, signal: AbortSignal) {
  let bytes: Buffer | null;
  let declaredMime: string | undefined;
  if (src.startsWith('data:')) {
    const comma = src.indexOf(',');
    declaredMime = src.slice(5, src.indexOf(';'));
    const encoded = src.slice(comma + 1);
    bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) throw new Error('Invalid base64 in dashboard logo.');
  } else {
    try {
      const response = await fetchPublicUrl(src, { signal }, { allowedProtocols: ['https:'] });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('Unavailable asset');
      }
      bytes = await readBoundedBody(response, MAX_LOGO_BYTES);
    } catch {
      throw new Error(
        'Could not load the dashboard logo. Provide a public HTTPS image or an embedded copy.'
      );
    }
  }
  if (!bytes || bytes.length > MAX_LOGO_BYTES)
    throw new Error(`Dashboard logo exceeds ${MAX_LOGO_BYTES} bytes.`);
  const mime = logoMime(bytes);
  if (!mime || (declaredMime && declaredMime !== mime))
    throw new Error(
      'Unsupported dashboard logo file. Use a static PNG, JPEG, GIF, WebP or SVG image.'
    );
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

export async function embedDashboardTheme(
  theme: DashboardTheme,
  requestSignal?: AbortSignal
): Promise<DashboardTheme> {
  if (!theme.logo) return theme;
  const timeout = AbortSignal.timeout(8000);
  const signal = requestSignal ? AbortSignal.any([requestSignal, timeout]) : timeout;
  return { ...theme, logo: { ...theme.logo, src: await embedLogo(theme.logo.src, signal) } };
}
