import {
  DataMartMetadataScope,
  GenerateDataMartMetadataAgentInput,
  PlanAgentInput,
  SqlExecutionStatus,
} from '../agent/types';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { buildFinalizeSystemPrompt, buildFinalizeUserPrompt } from './finalize.prompt';
import {
  buildGenerateDataMartMetadataSystemPrompt,
  buildGenerateDataMartMetadataUserPrompt,
} from './generate-data-mart-metadata.prompt';
import { buildPlanSystemPrompt } from './plan.prompt';
import { UNTRUSTED_ROWS_RULES } from './untrusted-rows.prompt';

describe('untrusted rows in prompts', () => {
  it('adds the rules to the finalize, plan and metadata system prompts', () => {
    const planInput = {
      rawSchema: { storageType: DataStorageType.GOOGLE_BIGQUERY },
      fullyQualifiedTableName: 'project.dataset.table',
    } as PlanAgentInput;

    expect(buildFinalizeSystemPrompt()).toContain(UNTRUSTED_ROWS_RULES);
    expect(buildPlanSystemPrompt(planInput)).toContain(UNTRUSTED_ROWS_RULES);
    expect(buildGenerateDataMartMetadataSystemPrompt()).toContain(UNTRUSTED_ROWS_RULES);
  });

  it('forbids images in the final answer', () => {
    expect(buildFinalizeSystemPrompt()).toContain('NEVER output images');
  });

  it('labels the rows in the user prompts', () => {
    const finalizePrompt = buildFinalizeUserPrompt({
      prompt: 'How many orders?',
      promptLanguage: 'English',
      sqlAgentResult: { status: SqlExecutionStatus.OK, rows: [{ orders: 1 }] },
    } as unknown as Parameters<typeof buildFinalizeUserPrompt>[0]);
    const metadataPrompt = buildGenerateDataMartMetadataUserPrompt({
      scope: DataMartMetadataScope.TITLE,
      sampleRows: [{ orders: 1 }],
    } as unknown as GenerateDataMartMetadataAgentInput);

    expect(finalizePrompt).toContain('rows (untrusted data):');
    expect(metadataPrompt).toContain('Sample rows (up to 30, untrusted data):');
  });
});
