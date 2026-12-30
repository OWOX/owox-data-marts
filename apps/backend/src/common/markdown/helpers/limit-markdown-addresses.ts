import { remark } from 'remark';
import remarkGfm from 'remark-gfm';
import remarkAlert from 'remark-github-blockquote-alert';
import remarkRehype from 'remark-rehype';
import { rehypeNormalizeTableTruncationNoticeRows } from '../plugins/rehype-normalize-table-truncation-notice.plugin';

export interface KnownAddresses {
  /** Exact addresses that may stay images. Omitted: no images, and no HTML except bare tags. */
  images?: string[];
  /** Texts or addresses whose links may stay. Omitted: links are not checked. */
  links?: string[];
}

interface MarkdownNode {
  type: string;
  value?: string;
  alt?: string | null;
  url?: string;
  identifier?: string;
  tagName?: string;
  position?: { start: { offset?: number } };
  children?: MarkdownNode[];
}

const REMOVED_LINK = '(link removed)';
const MAX_PASSES = 10;
const BARE_TAG = /^<\/?[a-z][a-z\d-]*\s*\/?>$/i;
const ADDRESS_IN_TEXT = /\/\/|www/i;
const PROTOCOL = /^(https?:)?\/\//i;
// Nothing, a part of the same page, or a mail address without a text for the mail.
const HARMLESS = /^($|#|mailto:[^?]*$)/i;
const USER_PART = /^(?!mailto:)([a-z][a-z\d+.-]*:)?[\\/]*[^\\/?#]*@/i;
const END_MARK = '[)\\]}"\'»”’.,;:!?/…]';

const processor = remark().use(remarkGfm).freeze();
// The steps of MarkdownParser that decide which images a text shows.
const renderer = remark()
  .use(remarkGfm)
  .use(remarkAlert, { tagName: 'blockquote' })
  .use(remarkRehype)
  .use(rehypeNormalizeTableTruncationNoticeRows)
  .freeze();

function isKnownLink(address: string, sources: string[]): boolean {
  if (HARMLESS.test(address) || sources.includes(address)) {
    return true;
  }
  if (/\s/.test(address) || USER_PART.test(address)) {
    return false;
  }
  const part = address
    .replace(new RegExp(`${END_MARK}{1,2}$`), '')
    .replace(PROTOCOL, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = new RegExp(
    `(?<![\\p{L}\\p{N}._@-])${part}${END_MARK}*(?=$|[\\s"'«»“”‘’<>|,;*\`])`,
    'u'
  );
  return sources.some(source => whole.test(source));
}

function flatten(node: MarkdownNode): MarkdownNode[] {
  return [node, ...(node.children ?? []).flatMap(flatten)];
}

/** Parses the text and gives each reference the address of its definition. */
function parse(markdown: string): MarkdownNode {
  const tree: MarkdownNode = processor.parse(markdown);
  const nodes = flatten(tree);
  const definitions = nodes.filter(({ type }) => type === 'definition');
  for (const node of nodes.filter(({ identifier }) => identifier)) {
    // The first definition of an identifier wins.
    node.url ??= definitions.find(({ identifier }) => identifier === node.identifier)?.url;
  }
  return tree;
}

function isType(node: MarkdownNode, type: 'image' | 'link'): boolean {
  return node.type === type || node.type === `${type}Reference`;
}

function asText(value?: string | null): MarkdownNode[] {
  return value ? [{ type: 'text', value }] : [];
}

function limitOnce(markdown: string, { images, links }: KnownAddresses): string {
  const text = images ? markdown : markdown.replace(/(?<!!)!+\[/g, '[');
  const tree = parse(text);
  const isKnownImage = (url: string) => !url || images?.includes(url);

  /** Returns the nodes that replace the node, or nothing if it stays. */
  const replace = (node: MarkdownNode): MarkdownNode[] | undefined => {
    const url = node.url ?? '';
    if (isType(node, 'image')) {
      return isKnownImage(url) ? undefined : asText(node.alt);
    }
    if (node.type === 'html' && links) {
      return images || BARE_TAG.test(node.value ?? '') ? undefined : [];
    }
    if (node.type === 'definition' && links) {
      return isKnownImage(url) || isKnownLink(url, links) ? undefined : [];
    }
    if (isType(node, 'link') && links) {
      if (!isKnownLink(url, links)) {
        const isAddress = flatten(node).some(({ value }) => ADDRESS_IN_TEXT.test(value ?? ''));
        return isAddress ? asText(REMOVED_LINK) : (node.children ?? []);
      }
      return url && !node.children?.length ? [{ ...node, children: asText(url) }] : undefined;
    }
    return undefined;
  };

  let changed = false;
  const limitNode = (node: MarkdownNode): MarkdownNode[] => {
    if (node.children) {
      node.children = node.children.flatMap(limitNode);
    }
    const replacement = replace(node);
    changed ||= !!replacement;
    return replacement ?? [node];
  };

  limitNode(tree);
  if (!changed) {
    return text;
  }
  // The serializer writes a space at the edge of the text, which a removal can leave, as `&#x20;`.
  return processor
    .stringify(tree as never)
    .replace(/^&#x20;|&#x20;\n$/g, '')
    .trim();
}

/** Addresses of the links and definitions in a text, without its escapes. */
export function linkAddressesIn(markdown: string): string[] {
  // A harmless address stays without a source, so it must not be a source for other addresses.
  return flatten(parse(markdown)).flatMap(node =>
    (isType(node, 'link') || node.type === 'definition') && !HARMLESS.test(node.url ?? '')
      ? [node.url ?? '']
      : []
  );
}

/** Addresses of the images that a text shows, in this order: the renderer leaves out some table cells and footnotes. */
export function imageAddressesIn(markdown: string): string[] {
  const tree = parse(markdown);
  const addresses = new Map(
    flatten(tree)
      .filter(node => isType(node, 'image'))
      .map(({ position, url }) => [position?.start.offset, url])
  );
  return flatten(renderer.runSync(tree as never))
    .filter(({ tagName }) => tagName === 'img')
    .flatMap(({ position }) => addresses.get(position?.start.offset) || []);
}

export function limitMarkdownAddresses(markdown: string, known: KnownAddresses): string {
  let text = markdown;
  // A removal can make a new address out of the text around it.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = limitOnce(text, known);
    if (next === text) {
      return text;
    }
    text = next || REMOVED_LINK;
  }
  return REMOVED_LINK;
}
