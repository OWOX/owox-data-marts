import { MarkdownParser } from '../../common/markdown/markdown-parser.service';
import { buildGoogleChatMessages } from '../data-destination-types/ee/google-chat/services/google-chat-report-writer';
import { FinalReason, SqlExecutionStatus, TriageOutcome } from './agent/types';
import { AiInsightsOrchestratorService } from './ai-insight-orchestrator.service';
import { AnswerPromptRequest } from './ai-insights-types';

const OTHER = 'https://other.example/p.png?v=1';

describe('Addresses in an AI answer', () => {
  const answer = ({
    request = {},
    triage = {},
    plan = {},
    sql = {},
    finalize = {},
  }: {
    request?: Partial<AnswerPromptRequest>;
    triage?: object;
    plan?: object;
    sql?: object;
    finalize?: object;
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
      agent({ plan: { requiredColumns: ['amount'] }, maybeAmbiguous: false, ...plan }),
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

    expect(promptAnswer).not.toContain('other.example');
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

  it('accepts a result without an answer and without rows', async () => {
    const { promptAnswer, meta } = await answer({});

    expect(promptAnswer).toBeUndefined();
    expect(meta.reasonDescription).toBeUndefined();
  });
});
