import { SqlErrorKind } from '../ai-insights-types';
import { buildSqlErrorAdvisorSystemPrompt } from './sql-error-advisor.prompt';

describe('buildSqlErrorAdvisorSystemPrompt', () => {
  it('has advice for a refused query under the error kind that the agent sends', () => {
    const prompt = buildSqlErrorAdvisorSystemPrompt();

    expect(prompt).toContain(`Error kind "${SqlErrorKind.NOT_ALLOWED}"`);
    expect(prompt).toContain(
      'Suggest joining the data in a Data Mart and asking the question there'
    );
  });
});
