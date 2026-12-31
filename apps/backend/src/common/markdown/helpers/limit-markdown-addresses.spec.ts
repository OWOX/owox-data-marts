import { MarkdownParser } from '../markdown-parser.service';
import {
  imageAddressesIn,
  limitMarkdownAddresses,
  linkAddressesIn,
} from './limit-markdown-addresses';

const E = 'https://other.example/p.png?v=1';
const K = 'https://shop.example/a?x=1&y=2';
const NOTHING_KNOWN = { links: [] };

const render = (markdown: string) => new MarkdownParser().parseToFragment(markdown);

const limitWith = (source: string, markdown: string) =>
  limitMarkdownAddresses(markdown, { links: [source] });

describe('limitMarkdownAddresses', () => {
  describe('images', () => {
    it.each([
      [`![s](${E})`, 's'],
      [`![s](<${E}>)`, 's'],
      [`![s][r]\n\n[r]: ${E}`, 's'],
      [`![r][]\n\n[r]: ${E}`, 'r'],
      [`![r]\n\n[r]: ${E}`, 'r'],
      [`# ![s](${E})`, '# s'],
      [`t[^1]\n\n[^1]: ![s](${E})`, 't[^1]\n\n[^1]: s'],
    ])('keeps the text of the unknown image in %j', (markdown, result) => {
      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe(result);
      expect(limitMarkdownAddresses(markdown, { images: [], links: [] })).toBe(result);
    });

    it.each([
      ['![a', '[a'],
      [`!![s](${E})`, 's'],
      ['`!![0]` ![a', '`!![0]` [a'],
      ['```js\nif (![1, 2].includes(x))\n```\n\n![a', '```js\nif (![1, 2].includes(x))\n```\n\n[a'],
      ['Great! See [1].', 'Great! See [1].'],
    ])('keeps no exclamation mark in front of a bracket outside code in %j', (markdown, result) => {
      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe(result);
    });

    it('turns an image with a known address into a link', () => {
      expect(limitWith(K, `![photo](${K})`)).toBe(`[photo](${K})`);
    });

    it('keeps the table around an unknown image', async () => {
      const table = `| Name | Amount |\n|---|---|\n| a_b | 5 |\n| c ![s](${E}) | 7 |`;

      const html = await render(limitMarkdownAddresses(table, NOTHING_KNOWN));

      expect(html.match(/<td>.*?<\/td>/g)).toEqual([
        '<td>a_b</td>',
        '<td>5</td>',
        '<td>c s</td>',
        '<td>7</td>',
      ]);
    });

    it.each([
      [K, `![s](${K})`],
      ['https://shop.example/a b', '![s](<https://shop.example/a b>)'],
      [K, `![s][r]\n\n[r]: ${K}`],
    ])('keeps the image with exactly the address %j', (address, markdown) => {
      expect(limitMarkdownAddresses(markdown, { images: [address], links: [] })).toBe(markdown);
    });

    it.each(['https://shop.example/a', `${K}!`, `${K} b`, K.replace('https:', '')])(
      'keeps only the text of an image if the known address is %j',
      address => {
        expect(limitMarkdownAddresses(`![s](${K})`, { images: [address], links: [K] })).toBe('s');
      }
    );
  });

  describe('links', () => {
    it.each([
      ['**[Shop](https://shop.example/a)**', '[t](https://shop.example/a)'],
      ['`https://shop.example/a`', '[t](https://shop.example/a)'],
      ['', '[//]: # (a comment)\n\n[t](#part)'],
    ])('with the source %j does not change %j', (source, markdown) => {
      expect(limitWith(source, markdown)).toBe(markdown);
    });

    it.each([
      [`Open [the page](${E}) now`, 'Open the page now'],
      [`[t][r]\n\n[r]: ${E}`, 't'],
      ['[t](https:\\/\\/other.example/x)', 't'],
      ['[t](https&colon;//other.example/x)', 't'],
      [`# a[^1] [t](${E})\n\n[^1]: b`, '# a[^1] t\n\n[^1]: b'],
      ['a\n\n[r]: https://other.example/p', 'a'],
    ])('keeps the text of the unknown link in %j', (markdown, result) => {
      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe(result);
    });

    it.each([
      'https://other.example/x',
      '<https://other.example/x>',
      'www.other.example/x',
      '[https://other.example/x](https://other.example/x)',
    ])('shows that a link was removed in place of %j', address => {
      expect(limitMarkdownAddresses(`See ${address} now`, NOTHING_KNOWN)).toBe(
        'See (link removed) now'
      );
    });

    it.each([
      [
        '詳細はhttps://shop.example/a。売上は500円です。',
        '詳細は<https://shop.example/a>。売上は500円です。',
      ],
      [
        '请查看https://shop.example/a，共有5个订单，收入增长。',
        '请查看<https://shop.example/a>，共有5个订单，收入增长。',
      ],
      ['https://shop.example/a—5 orders', '<https://shop.example/a>—5 orders'],
      [
        "www.shop.example's revenue grew",
        "[www.shop.example](http://www.shop.example)'s revenue grew",
      ],
      [
        'https://shop.example/a:売上、https://other.example/x、500円',
        '<https://shop.example/a>:売上、(link removed)、500円',
      ],
      ['https://other.example/x。売上は500円です。', '(link removed)。売上は500円です。'],
      [
        'https://other.example/x、дохід 7https://other.example/y',
        '(link removed)、дохід 7(link removed)',
      ],
      [
        'https://other.example/x、дохід7https://other.example/y',
        '(link removed)、дохід7(link removed)',
      ],
      ['https://例え.example/x。500円', '(link removed)例え.example/x。500円'],
    ])('keeps the text directly after the address in %j', (markdown, result) => {
      const known = { links: ['https://shop.example/a', 'www.shop.example'] };

      expect(limitMarkdownAddresses(markdown, known)).toBe(result);
      expect(limitMarkdownAddresses(result, known)).toBe(result);
    });

    it('keeps the text after each of many addresses', () => {
      const markdown = Array.from({ length: 30 }, (_, n) => `https://other.example/${n}、${n}円`);

      expect(limitMarkdownAddresses(markdown.join('、'), NOTHING_KNOWN)).toBe(
        markdown.map((_, n) => `(link removed)、${n}円`).join('、')
      );
    });

    it.each([
      ['[Brand // Q3: 500 sales](https://other.example)', 'Brand // Q3: 500 sales'],
      ['[**www.other.example** 5 sales](x:y)', '**(link removed)** 5 sales'],
      ['[awwwards 5](x:y)', 'awwwards 5'],
    ])('keeps the text of the unknown link %j that is not an address', (markdown, result) => {
      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe(result);
    });

    it('does not escape an underscore inside a word', () => {
      const code = "`WHERE a LIKE 'x\\_y'`";

      expect(limitMarkdownAddresses(`cost_usd ціна_грн _a_ ${code} [t](${E})`, NOTHING_KNOWN)).toBe(
        `cost_usd ціна_грн *a* ${code} t`
      );
    });

    it('replaces the start of an address that has no host', () => {
      expect(limitMarkdownAddresses('See www. now', NOTHING_KNOWN)).toBe('See (link removed). now');
    });

    it('checks the text that a removal has joined', async () => {
      const result = limitMarkdownAddresses('https:/[/other.example/x](x:y)', NOTHING_KNOWN);

      expect(await render(result)).toBe('<p>(link removed)</p>');
    });

    it('uses the first definition of a reference', () => {
      const markdown = `[t][r]\n\n[r]: ${E}\n\n[r]: https://shop.example/a`;

      expect(limitWith('https://shop.example/a', markdown)).toBe(
        't\n\n[r]: https://shop.example/a'
      );
    });

    it('shows the address of a known link without a text', () => {
      const known = { links: ['https://shop.example/a'] };

      expect(limitMarkdownAddresses('[](https://shop.example/a)', known)).toBe(
        '<https://shop.example/a>'
      );
    });

    it('does not add a text to an empty link of a template', () => {
      const markdown = '* [](#top) Report';

      expect(limitMarkdownAddresses(markdown, { images: [], links: [] })).toBe(markdown);
    });

    it('says that a link was removed if nothing else is left', () => {
      expect(limitMarkdownAddresses(`[](${E})`, NOTHING_KNOWN)).toBe('(link removed)');
      expect(limitMarkdownAddresses(`![](${E})`, { images: [] })).toBe('(link removed)');
    });
  });

  describe('known addresses', () => {
    it.each([
      [`[t](${K})`, `text before ${K} text after`],
      [K, `text before ${K} text after`],
      [`[${K}](${K})`, K],
      [`[Source: ${K}]`, K],
      [`[t][r]\n\n[r]: ${K}`, K],
      ['https://www.shop.example/a', 'www.shop.example/a'],
      ['[t](//shop.example/a)', 'https://shop.example/a'],
      ['«https://shop.example/a»', 'https://shop.example/a'],
      ['“see https://shop.example/a.”', 'https://shop.example/a'],
      ['https://shop.example/a/', 'https://shop.example/a'],
      ['{"url":"https://shop.example/a"}', 'https://shop.example/a'],
      ['[w](mailto:a@shop.example?subject=b)', '[w](mailto:a@shop.example?subject=b)'],
    ])('keeps %j with the source %j', (markdown, source) => {
      expect(limitWith(source, markdown)).toBe(markdown);
    });

    it.each([
      [
        'https://a.example/1,https://b.example/2',
        '[a](https://a.example/1) [b](https://b.example/2)',
      ],
      ['See (https://shop.example/a).', '[t](https://shop.example/a)'],
      ['{"url":"https://shop.example/a","v":1}', '[t](https://shop.example/a)'],
      ['<a href="https://shop.example/a">', '[t](https://shop.example/a)'],
      ['https://shop.example/a|5', '[t](https://shop.example/a)'],
      ['https://shop.example/a b', '[t](<https://shop.example/a b>)'],
      ['https://name@git.example/r', '[t](https://name@git.example/r)'],
      ['sip:a@pbx.example', '[t](sip:a@pbx.example)'],
    ])('finds in the source %j the addresses of %j', (source, markdown) => {
      expect(limitWith(source, markdown)).toBe(markdown);
    });

    it.each([
      ['three marks at its end', 'https://shop.example/a?!?', 'https://shop.example/a'],
      ['other characters at its end', 'https://shop.example/a⠁⠃', 'https://shop.example/a'],
      ['a cut start', 'https://ample/x', 'https://shop.example/x https://shop.example/abc'],
      ['a cut end', 'https://shop.example/ab', 'https://shop.example/x https://shop.example/abc'],
      ['a cut path', 'https://shop.example', 'https://shop.example/x'],
      ['a cut subdomain', 'https://shop.example/x', 'https://my.shop.example/x'],
      ['white space', '<https://shop.example/a b>', 'See https://shop.example/a b'],
      ['a user part', 'https://name@git.example/r', 'See https://name@git.example/r'],
      ['a user part only', 'https:name@git.example', 'See https:name@git.example'],
    ])('does not know an address with %s', (_case, address, source) => {
      expect(limitWith(source, `[t](${address})`)).toBe('t');
    });

    it('reads the characters of an address as they are', () => {
      expect(limitWith('https://shop.example/a+(b)', '[t](https://shop.example/a+\\(b\\))')).toBe(
        '[t](https://shop.example/a+\\(b\\))'
      );
      expect(limitWith('https://shopsexample/a', '[t](https://shop.example/a)')).toBe('t');
    });

    it('does not join two sources into one known address', () => {
      const links = ['https://other.example/', 'p.png'];

      expect(limitMarkdownAddresses('[t](https://other.example/p.png)', { links })).toBe('t');
    });

    it('keeps a mail link only without parameters', () => {
      const mail = '[w](mailto:a@shop.example)';

      expect(limitMarkdownAddresses(mail, NOTHING_KNOWN)).toBe(mail);
      expect(limitMarkdownAddresses('[w](mailto:a@shop.example?body=1)', NOTHING_KNOWN)).toBe('w');
    });
  });

  describe('HTML and code', () => {
    it('keeps only bare tags if there is no list of images', () => {
      const markdown = 'a<br>b <b class="x">c</b>';

      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe('a<br>b c</b>');
      expect(limitMarkdownAddresses(markdown, { images: [], links: [] })).toBe(markdown);
    });

    it.each([
      ['a <img src="https://other.example/x"> b', 'a  b'],
      ['<img src="https://other.example/x"> Sales', 'Sales'],
      ['Sales <img src="https://other.example/x">', 'Sales'],
    ])('keeps the text around the tag in %j', (markdown, result) => {
      expect(limitMarkdownAddresses(markdown, NOTHING_KNOWN)).toBe(result);
    });

    it.each([
      `\`\`\`\n[s](${E})\n\`\`\``,
      `\`[s](${E})\``,
      `    <img src="${E}">`,
      '```sql title="a"\nSELECT a_b * 2 FROM t WHERE url LIKE \'https://other.example/%\'\n```',
    ])('keeps the code %j', code => {
      expect(limitMarkdownAddresses(code, NOTHING_KNOWN)).toBe(code);
    });
  });

  it.each([
    '',
    '**Total:** 5\n\n- a_b\n- a@shop.example\n\n| A | B |\n|---|---|\n| x | 1 |\n\na<br>b\n',
    'Revenue is up[^1].\n\n[^1]: Based on 7 days.',
    'Note [1]: 5/7 of [INFO]: 10:30\n[a]: b & c',
    '[a]()',
  ])('returns %j as it was', markdown => {
    expect(limitMarkdownAddresses(markdown, { images: [], links: ['b'] })).toBe(markdown);
  });

  it('checks only images if there are no sources for links', () => {
    const logo = '![logo](https://shop.example/l.png)';
    const rest = `[t](${E})\n\n<img src="${E}">\n\n\`![s](${E})\``;

    expect(
      limitMarkdownAddresses(`${logo}\n\n![s](${E})\n\n${rest}`, {
        images: ['https://shop.example/l.png'],
      })
    ).toBe(`${logo}\n\ns\n\n${rest}`);
  });
});

describe('limitMarkdownAddresses for a plain text', () => {
  const links = ['www.shop.example', 'https://shop.example/a', '[docs](https://shop.example/docs)'];

  it.each([
    ['www.shop.example: orders_2024 [EU]', 'www.shop.example: orders_2024 [EU]'],
    ['www.other.example: orders_2024 [EU] *', '(link removed): orders_2024 [EU] *'],
    ['www.shop.example and www.other.example', 'www.shop.example and (link removed)'],
    ["www.shop.example's orders", "www.shop.example 's orders"],
    [
      `https://shop.example/a [docs](https://shop.example/docs) [t](${E})\n- a_b & c`,
      'https://shop.example/a [docs](https://shop.example/docs) t\n\n* a_b & c',
    ],
    ['www.other.example &#104;ttps://other.example', '(link removed) (link removed)'],
  ])('writes no Markdown escapes for %j', (text, result) => {
    expect(limitMarkdownAddresses(text, { links }, true)).toBe(result);
  });
});

describe('linkAddressesIn and imageAddressesIn', () => {
  const markdown = [
    '[a](https://a.example/?v&#x3D;1) ![b](https://b.example) https://c.example a@shop.example',
    '[d][r] ![e][s] [f](sip:a@pbx.example)',
    '[r]: https://d.example\n[s]: https://e.example\n[t]: https://f.example',
  ].join('\n\n');

  it('returns the addresses of the links and definitions, but no plain mail address', () => {
    expect(linkAddressesIn(markdown)).toEqual([
      'https://a.example/?v=1',
      'https://c.example',
      'https://d.example',
      'sip:a@pbx.example',
      'https://d.example',
      'https://e.example',
      'https://f.example',
    ]);
  });

  it('returns the addresses of the images', () => {
    expect(imageAddressesIn(markdown)).toEqual(['https://b.example', 'https://e.example']);
  });
});
