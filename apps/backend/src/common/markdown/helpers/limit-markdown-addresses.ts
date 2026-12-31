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
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
}

const REMOVED_LINK = '(link removed)';
const MAX_PASSES = 10;
const BARE_TAG = /^<\/?[a-z][a-z\d-]*\s*\/?>$/i;
const PROTOCOL = /^(https?:)?\/\//i;
// Nothing, a part of the same page, or a mail address without a text for the mail.
const HARMLESS = /^($|#|mailto:[^?]*$)/i;
const USER_PART = /^(?!mailto:)([a-z][a-z\d+.-]*:)?[\\/]*[^\\/?#]*@/i;
const END_MARK = '[)\\]}"\'»”’.,;:!?/…]';
const SEPARATORS = '\\s"\'«»“”‘’<>|,;*`';
// Markdown reads a bare address up to the next space, also if text of another language follows it.
const ADDRESS_IN_TEXT = new RegExp(
  `((?:(?<![a-z])[a-z]+://|\\bwww(?=\\.|$))(?:[^${SEPARATORS}\\u0080-\\uffff]*[^${SEPARATORS}\\u0080-\\uffff.:!?])?)`,
  'i'
);

const processor = remark()
  .use(remarkGfm)
  .use({
    settings: {
      handlers: {
        // The serializer also escapes `_` inside a word, where it has no meaning.
        text: (node, _parent, state, info) =>
          state.safe(node.value, info).replace(/(?<=[\p{L}\p{N}])\\_(?=[\p{L}\p{N}])/gu, '_'),
      },
    },
  })
  .freeze();
const plainTextWriter = remark()
  .use(remarkGfm)
  .use({ settings: { handlers: { text: node => node.value } } })
  .freeze();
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
  const whole = new RegExp(`(?<![\\p{L}\\p{N}._@-])${part}${END_MARK}*(?=$|[${SEPARATORS}])`, 'u');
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

function isBareLink({ url, children = [] }: MarkdownNode): boolean {
  const text = children.length === 1 && children[0].value;
  return !!text && (url === text || url === `http://${text}`);
}

/** Removes each `!` before `[`, but not in code. */
function withoutImageMarks(markdown: string): string {
  const code = flatten(parse(markdown))
    .filter(({ type }) => type === 'code' || type === 'inlineCode')
    .map(({ position }) => [position?.start.offset ?? 0, position?.end.offset ?? 0]);
  return markdown.replace(/(?<!!)!+\[/g, (mark, offset: number) =>
    code.some(([start, end]) => start <= offset && offset < end) ? mark : '['
  );
}

function limitOnce(
  markdown: string,
  { images, links }: KnownAddresses,
  isPlainText: boolean
): string {
  const text = images ? markdown : withoutImageMarks(markdown);
  const tree = parse(text);
  const isKnownImage = (url: string) => !url || images?.includes(url);

  /** The text of a removed link: an address in it stays only if it is known. */
  const unlink = (node: MarkdownNode, sources: string[]): MarkdownNode[] => {
    if (node.type !== 'text') {
      return [
        node.children
          ? { ...node, children: node.children.flatMap(child => unlink(child, sources)) }
          : node,
      ];
    }
    return (node.value ?? '').split(ADDRESS_IN_TEXT).flatMap((part, index) => {
      if (index % 2 === 0) {
        return asText(part);
      }
      if (!isKnownLink(part, sources)) {
        return asText(REMOVED_LINK);
      }
      return isPlainText
        ? asText(`${part} `)
        : [{ type: 'link', url: part.replace(/^www/i, 'http://$&'), children: asText(part) }];
    });
  };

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
        return (node.children ?? []).flatMap(child => unlink(child, links));
      }
      return !images && url && !node.children?.length
        ? [{ ...node, children: asText(url) }]
        : undefined;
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
    return replacement ?? (isPlainText && isBareLink(node) ? (node.children ?? []) : [node]);
  };

  limitNode(tree);
  if (!changed) {
    return text;
  }
  // The serializer writes a space at the edge of the text, which a removal can leave, as `&#x20;`.
  return (isPlainText ? plainTextWriter : processor)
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
  if (!markdown.includes('![')) {
    return [];
  }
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

/** @param isPlainText the text is shown as it is, so the result has no Markdown escapes */
export function limitMarkdownAddresses(
  markdown: string,
  known: KnownAddresses,
  isPlainText = false
): string {
  let text = markdown;
  // A removal can make a new address out of the text around it.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = limitOnce(text, known, isPlainText);
    if (next === text) {
      return text;
    }
    text = next || REMOVED_LINK;
  }
  return REMOVED_LINK;
}
