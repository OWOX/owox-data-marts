import { MarkdownParser } from '../../common/markdown/markdown-parser.service';
import { buildGoogleChatMessages } from '../data-destination-types/ee/google-chat/services/google-chat-report-writer';
import { FinalReason, SqlExecutionStatus, TriageOutcome } from './agent/types';
import { AiInsightsOrchestratorService } from './ai-insight-orchestrator.service';
import { AnswerPromptRequest, SharedAgentContext } from './ai-insights-types';

const OTHER = 'https://other.example/p.png?v=1';

describe('Addresses in an AI answer', () => {
  const answer = ({
    request = {},
    triage = {},
    plan = {},
    sql = {},
    finalize = {},
    sample,
  }: {
    request?: Partial<AnswerPromptRequest>;
    triage?: object;
    plan?: object;
    sql?: object;
    finalize?: object;
    sample?: object;
  }) => {
    const agent = (result: object) => ({ run: jest.fn().mockResolvedValue(result) }) as never;
    const orchestrator = new AiInsightsOrchestratorService(
      {} as never,
      {} as never,
      agent({
        outcome: TriageOutcome.OK,
        promptLanguage: 'en',
        rawSchema: { schema: { fields: [] } },
        ...triage,
      }),
      {
        run: async (_input: unknown, { telemetry }: SharedAgentContext) => {
          const call = { turn: 0, name: 'schema_sample_table_data', argsJson: '{}', success: true };
          telemetry.toolCalls.push({ ...call, toolResult: sample });
          return { plan: { requiredColumns: ['amount'] }, maybeAmbiguous: false, ...plan };
        },
      } as never,
      agent({ status: SqlExecutionStatus.OK, sql: 'SELECT 1', ...sql }),
      agent({ status: FinalReason.ANSWER, ...finalize }),
      {} as never,
      { prefetch: jest.fn().mockResolvedValue({ result: {}, telemetry: {} }) } as never
    );
    return orchestrator.answerPrompt({
      projectId: 'proj-1',
      dataMartId: 'dm-1',
      prompt: 'How much?',
      ...request,
    });
  };

  const render = (markdown?: string) => new MarkdownParser().parseToHtml(markdown ?? '');

  it('shows the values and the known link, and no image', async () => {
    const { promptAnswer } = await answer({
      sql: { rows: [{ email: 'a@shop.example', amount: 5, page: 'https://shop.example/a' }] },
      finalize: {
        promptAnswer: [
          '| Email | Amount |\n|---|---|\n| a@shop.example | 5 |',
          'See [the page](https://shop.example/a).',
          `![status](${OTHER})`,
        ].join('\n\n'),
      },
    });

    const html = await render(promptAnswer);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('other.example');
    expect(html).toContain('href="https://shop.example/a"');
    expect(html).toContain('a@shop.example');
    expect(html).toContain('>5<');

    const messages = JSON.stringify(
      buildGoogleChatMessages({
        subject: 'Report',
        markdown: promptAnswer ?? '',
        dataMartTitle: 'Payments',
        reportUrl: 'https://app.example/report',
      })
    );
    expect(messages).toContain('a@shop.example');
    expect(messages).not.toContain('![');
    expect(messages).not.toContain('other.example');
  });

  it('keeps the link and turns the image into a link for an address inside a nested row value', async () => {
    const { promptAnswer } = await answer({
      sql: { rows: [{ pages: [{ url: 'https://shop.example/b' }] }] },
      finalize: {
        promptAnswer: `[page](https://shop.example/b) ![photo](https://shop.example/b) [other](${OTHER})`,
      },
    });

    expect(promptAnswer).toBe(
      '[page](https://shop.example/b) [photo](https://shop.example/b) other'
    );
  });

  it('does not join two row values into one known address', async () => {
    const { promptAnswer } = await answer({
      sql: { rows: [{ parts: ['https://other.example/?v=', '1'] }] },
      finalize: { promptAnswer: 'See <https://other.example/?v=","1>' },
    });

    expect(promptAnswer).toBe('See <https://other.example/?v=>","1');
  });

  it('keeps a link to an address that the template has put into the prompt with escapes', async () => {
    const link = '[page](https://shop.example/a?x=1&y=2)';
    const escaped = 'https://shop.example/a?x&#x3D;1&amp;y&#x3D;2';

    for (const request of [{ prompt: `Explain ${escaped}` }, { wholeTemplate: escaped }]) {
      const { promptAnswer } = await answer({ request, finalize: { promptAnswer: link } });
      expect(promptAnswer).toBe(link);
    }
  });

  it('keeps the text and the table around a removed link for Google Chat', async () => {
    const { promptAnswer } = await answer({
      sql: { rows: [{ page: 'https://shop.example/a' }] },
      finalize: {
        promptAnswer: [
          '| # | cost_usd |\n|---|---|\n| 1 | a_b |',
          '詳細はhttps://shop.example/a。売上は500円です。',
          `[the page](${OTHER})`,
        ].join('\n\n'),
      },
    });

    const [message] = buildGoogleChatMessages({
      subject: 'Report',
      markdown: promptAnswer ?? '',
      dataMartTitle: 'Payments',
      reportUrl: 'https://app.example/report',
    });
    expect(JSON.stringify(message)).toContain(
      JSON.stringify(
        '```\n| # | cost_usd |\n| - | -------- |\n| 1 | a_b      |\n```\n\n' +
          '詳細は<https://shop.example/a>。売上は500円です。\n\nthe page'
      ).slice(1, -1)
    );
  });

  it('keeps links to addresses from the prompt and from the template', async () => {
    const { promptAnswer } = await answer({
      request: {
        prompt: 'How much on https://shop.example/prompt?',
        wholeTemplate: '# Report\n[Shop](https://shop.example/template)',
      },
      sql: { rows: [] },
      finalize: {
        promptAnswer: `[a](https://shop.example/prompt) [b](https://shop.example/template) [c](${OTHER})`,
      },
    });

    expect(promptAnswer).toBe(
      '[a](https://shop.example/prompt) [b](https://shop.example/template) c'
    );
  });

  it.each([
    [
      'an answer without data',
      { finalize: { status: FinalReason.NO_DATA, reasonDescription: `No data. ![s](${OTHER})` } },
    ],
    [
      'a triage refusal',
      { triage: { outcome: TriageOutcome.NOT_RELEVANT, reasonText: `No data. [s](${OTHER})` } },
    ],
    [
      'an ambiguous plan',
      { plan: { maybeAmbiguous: true, ambiguityExplanation: `No data. See ${OTHER}` } },
    ],
    [
      'an SQL error',
      {
        sql: {
          status: SqlExecutionStatus.SQL_ERROR,
          sqlError: 'No data.',
          sqlErrorSuggestion: `See ${OTHER}`,
        },
      },
    ],
  ])('limits the reason of %s', async (_case, results) => {
    const { meta } = await answer(results);

    expect(meta.reasonDescription).toContain('No data.');
    expect(meta.reasonDescription).not.toContain('![');
    expect(meta.reasonDescription).not.toContain('other.example');
  });

  it('keeps the examples from the sample rows in a request to clarify the prompt', async () => {
    const ambiguityExplanation = 'Is it https://shop.example/a or https://other.example/a?';
    const { meta } = await answer({
      sample: { columns: ['page'], rows: [['https://shop.example/a']] },
      plan: { maybeAmbiguous: true, ambiguityExplanation },
    });

    expect(meta.reasonDescription).toBe('Is it <https://shop.example/a> or (link removed)?');
  });

  it('accepts a result without an answer and without rows', async () => {
    const { promptAnswer, meta } = await answer({});

    expect(promptAnswer).toBeUndefined();
    expect(meta.reasonDescription).toBeUndefined();
  });
});
