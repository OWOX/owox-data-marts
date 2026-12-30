import { limitMarkdownAddresses } from '../../common/markdown/helpers/limit-markdown-addresses';
import { MarkdownParser } from '../../common/markdown/markdown-parser.service';
import { TABLE_TRUNCATION_NOTICE_MARKER } from '../../common/template/constants/table-truncation-notice.constants';
import { TemplateRenderFacadeImpl } from '../../common/template/facades/template-render-facade-impl.service';
import { DataMartInsightTemplateFacadeImpl } from './data-mart-insight-template.facade';
import { PromptAnswer } from './data-mart-insights.types';
import { PromptTagHandler } from './template/handlers/prompt-tag.handler';

const P = '{{#prompt}}q{{/prompt}}';
const V = `Comment: {{value column='c'}}\n${P}\n`;
const U = '//other.example/p.png?v=1';
const X = '//other.example/x';
const SHOP = 'https://shop.example/a';

describe('DataMartInsightTemplateFacadeImpl', () => {
  const renderer = new TemplateRenderFacadeImpl();
  const toHtml = (markdown: string) => new MarkdownParser().parseToHtml(markdown);
  const contextWith = (cell: string) => ({
    tableSources: { main: { dataHeaders: [{ name: 'c' }], dataRows: [[cell]] } },
  });

  /** A prompt tag with answers that are already limited one by one. */
  const promptTag = (answers: string[], links: string[] = []) => {
    const queue = answers.values();
    return {
      tag: 'prompt',
      buildPayload: () => ({}),
      handle: async () => ({
        rendered: limitMarkdownAddresses(queue.next().value ?? '', { links }),
        meta: { status: PromptAnswer.OK },
      }),
    };
  };

  const render = async (template: string, cell: string, promptHandler: object) => {
    const facade = new DataMartInsightTemplateFacadeImpl(
      renderer as never,
      promptHandler as never,
      {} as never,
      { produce: jest.fn() } as never
    );
    const params = { projectId: 'proj-1', dataMartId: 'dm-1' };
    return (await facade.render({ template, params, context: contextWith(cell) })).rendered;
  };

  it.each<[template: string, cell: string, ...answers: string[]]>([
    [V, '![x', '](http:other.example/p.png?v=1)'],
    [V, '![x](', `${U})`],
    [V, '![x][r]\n\n[r]:', U],
    [`${P}\n${P}\n`, '', '5 [Open', `](${U})`],
    [`![${P}](https://cdn.example/a.png)`, '', `x](${U})`],
    [`![photo](${P})`, '', U],
    [`Great!${P}`, '', `[r]: mailto:a "https:${X}"\n\nb`],
    [`Great!${P}`, '', `[b]: mailto:a\n\n[a [b] c](${X})`],
    [`Great!${P}`, '', `[^1]: note\n\n[^1](${X})`],
    [`Great!${P}`, '', `[^1](${X})\n\n[^1]: note`],
    [`Great!${P}`, '', `[^https:${X}]: note\n\nb`],
    [`Total: ${P}`, '', `\`\`\` [s](${X})\nb\n\`\`\`\``],
    [`text\n${P}`, '', `===\n[r]: ${X}\n\n[open][r]`],
    [`text\n${P}`, '', `[r]: mailto:a@shop.example[t](${X})`],
    [`text\n${P}`, '', `|-|\nSee [a](mailto:a "x\nhttps:${X}")`],
    [`## ${P}`, '', `Top\n[r]: ${X}\n\n[open][r]`],
    [`- one\n- ${P}\n- two`, '', `See [a](mailto:a "x\n2. https:${X}")`],
    [`- one\n- ${P}\n- two`, '', `See [x\n2. https:${X}](mailto:a)`],
    [`- one\n- ${P}\n- two`, '', `[a\n2. 1https:${X}`],
    [`- one\n- ${P}\n- two`, '', `s\nb\n     ===\n[r]: ${X}\n\n[open][r]`],
    [`> ${P}`, '', `[s\n===\n](${X})`],
    [`> ${P}`, '', `===\n[s\n> ](${X})`],
    [`> [!WARNING] \n> ${P}`, '', `|-|\n> See [a](mailto:a "x\n> https:${X}")`],
    [`<div>\n${P}`, '', `a\n[^1]: note\n\n[^1](${X})`],
    [`\`\`\`\n${P}\n\`\`\``, '', 'a\n\n```\nfn[0](other.example/x)\n```'],
  ])('keeps only known addresses in %j with the value %j and the answer %j', async (...args) => {
    const [template, cell, ...answers] = args;

    const html = await toHtml(await render(template, cell, promptTag(answers)));

    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/="[^"]*other\.example/);
  });

  it.each(['0-2', '0-', '0-2!?', '0-1 "'])(
    'adds no image if an answer defines a reference of the data as %j',
    async end => {
      const list = 'https://other.example/0-1 https://other.example/0-2 https://other.example/1-1';
      const answer = `Total 5\n\n[a]: https://other.example/${end}\n[b]: https://other.example/1-1`;

      const html = await toHtml(
        await render(V, `![][a]![][b] ${list}`, promptTag([answer], [list]))
      );

      expect(html).not.toContain('<img');
      expect(html).toContain('href="https://other.example/0-1"');
      expect(html).toContain('Total 5');
    }
  );

  it.each([
    '| a |\n|---|\n| 5 | ![](https://other.example/1) ![](https://other.example/2) |\n\n![][a]',
    '[^1]: ![](https://other.example/1) ![](https://other.example/2)\n\n![][a]',
  ])('adds no image from a part of %j that the renderer does not show', async cell => {
    const template = `{{value column='c'}}\n\n${P}`;
    const answer = 'Total 5\n\n[a]: https://other.example/2';

    const html = await toHtml(await render(template, cell, promptTag([answer], [cell])));

    expect(html).not.toContain('<img');
    expect(html).toContain('Total 5');
  });

  const IMAGES = [0, 1, 2, 3].map(n => `https://other.example/${n}`);

  it.each<[name: string, template: string, cell: string, answer: string]>([
    [
      'images of a notice row',
      `{{value column='c'}}\n\n${P}`,
      `| a | b |\n|---|---|\n| ${TABLE_TRUNCATION_NOTICE_MARKER}n ${IMAGES.map(a => `![](${a})`).join('')} | 5 |\n\n![][a]`,
      `Total 5\n\n[a]: ${IMAGES[1]}`,
    ],
    [
      'definitions of the data that stand after the answer',
      `${P}\n\n{{value column='c'}}`,
      `${IMAGES.map((_, n) => `![][a${n}]`).join('')}\n\n${IMAGES.map((a, n) => `[a${n}]: ${a}`).join('\n')}`,
      `Total 5\n\n[a0]: ${IMAGES[2]}\n[a1]: #\n[a2]: #\n[a3]: #`,
    ],
    [
      'unfinished images of the data',
      V,
      IMAGES.map(a => `![x ![](${a})`).join(' '),
      `Total 5 ](<${IMAGES[0]}>)](<${IMAGES[0]}>)`,
    ],
    [
      'a footnote of the data that the template does not use',
      V,
      `5\n\n[^1]: ![](${IMAGES[0]})\n\n`,
      'Total 5[^1]',
    ],
  ])('does not let an answer choose the images: %s', async (_name, template, cell, answer) => {
    const imagesOf = async (markdown: string) =>
      (await toHtml(markdown)).match(/<img[^>]*>/g) ?? [];
    const alone = await imagesOf(await render(template, cell, promptTag(['Total 5'])));

    const rendered = await render(template, cell, promptTag([answer], [cell]));

    expect([[], alone]).toContainEqual(await imagesOf(rendered));
    expect(rendered).toContain('Total 5');
  });

  it('does not take a link to a part of the page as a known address', async () => {
    const answer = `5 ](${U}) [a](#https:${U})`;

    const html = await toHtml(await render(V, '[Open', promptTag([answer])));

    expect(html).not.toContain(`href="${U}"`);
  });

  it('does not change a template with definitions that nothing uses', async () => {
    const template = `[//]: # (a comment)\n[note]: todo\n[unused]: ${SHOP}\n\n* a\n\nTotal: ${P}`;

    expect(await render(template, '', promptTag(['5']))).toBe(template.replace(P, '5\n'));
  });

  it('keeps the text of a known link behind an exclamation mark of the template', async () => {
    const template = `{{table}}\n\nGreat!${P}`;
    const html = await toHtml(await render(template, SHOP, promptTag([`[t](${SHOP})`], [SHOP])));

    expect(html).not.toContain('<img');
    expect(html).toContain('Greatt');
  });

  it.each([
    [`![c](https://chart.example/c?v={{value column='c'}})\n\n${P}`, '5', 'chart.example/c?v=5'],
    [`{{table}}\n\n${P}`, '![p](https://shop.example/p.png)', 'shop.example/p.png'],
  ])('keeps the image of %j with the value %j', async (template, cell, address) => {
    const html = await toHtml(await render(template, cell, promptTag(['Total 5'])));

    expect(html.match(/<img[^>]*>/g)).toEqual([expect.stringContaining(address)]);
  });

  it.each([
    [`{{table}}\n\n${P}`, '![p](https://shop.example/p.png?v=1&w=2)'],
    [`{{table}}\n\n${P}`, '[t](https://shop.example/a?x=1&y=2|3)'],
    [`![c](https://chart.example/c?{{value column='c'}})\n\n${P}`, 'a=1&b=2'],
    [`[d](https://shop.example/?a=1&amp;b=2) {{value column='c'}}\n\n${P}`, '5'],
    [`[call](sip:a@pbx.example)\n\n{{table}}\n\n${P}`, 'https://name@git.example/r'],
    [`![c](<https://chart.example/c?l={{value column='c'}}>)\n\n${P}`, 'New York'],
    [`![logo][l] {{value column='c'}}\n\n${P}\n\n[l]: https://cdn.example/l.png`, '5'],
    [`{{value column='c'}}\n\n${P}`, 'https://a.example/1,https://b.example/2'],
  ])('returns %j with the value %j as it was', async (template, cell) => {
    const input = { template, context: contextWith(cell) };
    const unchecked = await renderer.render(input, [promptTag(['Total 5'])], false);

    expect(await render(template, cell, promptTag(['Total 5']))).toBe(unchecked.rendered);
  });

  it('keeps only known links in an answer that shows its prompt and a reason', async () => {
    const template = "{{#prompt}}Explain {{value column='c'}}{{/prompt}}";
    const reasonDescription = limitMarkdownAddresses(`](${U}) [t](${SHOP})`, { links: [SHOP] });
    const answerPrompt = async ({ prompt }: { prompt: string }) => ({
      status: PromptAnswer.NO_DATA,
      meta: { prompt, reasonDescription },
    });
    const promptHandler = new PromptTagHandler(
      { answerPrompt } as never,
      { verifyCanPerformOperations: jest.fn() } as never
    );

    const html = await toHtml(await render(template, 'a\n\n[x', promptHandler));

    expect(html).not.toMatch(/="[^"]*other\.example/);
    expect(html).toContain(`href="${SHOP}"`);
  });

  it('returns an answer with a table and a known link as it was', async () => {
    const template = `# Report\n\n<div align="center">{{value column='c'}}</div>\n\n* one\n\n${P}\n`;
    const answer = `| A | B |\n|---|---|\n| a_b | 1 |\n\nSee [the page](${SHOP}).`;

    const unchecked = await renderer.render(
      { template, context: contextWith('5') },
      [promptTag([answer], [SHOP])],
      false
    );

    expect(unchecked.rendered).toContain(answer);
    expect(await render(template, '5', promptTag([answer], [SHOP]))).toBe(unchecked.rendered);
  });

  it('keeps an answer inside an HTML block of the template', async () => {
    const rendered = await render(`<div>\n${P}`, '', promptTag(['Total 5']));

    expect(rendered).toBe('<div>\nTotal 5\n');
  });

  it('does not change a template without a prompt', async () => {
    const template = `<div align="center">\n\n* a_b ![x](${U}) [t](https://name@other.example/a)\n\n</div>\n`;

    expect(await render(template, '', promptTag([]))).toBe(template);
  });
});
