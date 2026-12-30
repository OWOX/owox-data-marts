import { AiInsightsOrchestratorService } from './ai-insight-orchestrator.service';
import { FinalReason, SqlExecutionStatus, TriageOutcome } from './agent/types';

describe('AiInsightsOrchestratorService', () => {
  it('gives the prefetched table name to the plan and the SQL agents', async () => {
    const fullyQualifiedTableName = '`example.com:proj.ds.orders`';
    const rawSchema = { schema: { fields: [] } };
    const triageAgent = {
      run: jest.fn().mockResolvedValue({ outcome: TriageOutcome.OK, rawSchema }),
    };
    const planAgent = {
      run: jest
        .fn()
        .mockResolvedValue({ plan: { requiredColumns: [], dimensions: [], metrics: [] } }),
    };
    const sqlAgent = { run: jest.fn().mockResolvedValue({ status: SqlExecutionStatus.OK }) };
    const finalizeAgent = { run: jest.fn().mockResolvedValue({ status: FinalReason.ANSWER }) };
    const prefetchService = {
      prefetch: jest.fn().mockResolvedValue({
        result: { metadata: rawSchema, fullyQualifiedTableName },
        telemetry: {},
      }),
    };
    const service = new AiInsightsOrchestratorService(
      {} as never,
      {} as never,
      triageAgent as never,
      planAgent as never,
      sqlAgent as never,
      finalizeAgent as never,
      {} as never,
      prefetchService as never
    );

    await service.answerPrompt({
      projectId: 'p-1',
      dataMartId: 'dm-1',
      prompt: 'How many orders?',
    });

    const withTableName = expect.objectContaining({ fullyQualifiedTableName });
    expect(planAgent.run).toHaveBeenCalledWith(withTableName, expect.anything());
    expect(sqlAgent.run).toHaveBeenCalledWith(withTableName, expect.anything());
  });
});
