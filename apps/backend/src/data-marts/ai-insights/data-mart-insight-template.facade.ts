import { Inject, Injectable, Logger } from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import {
  imageAddressesIn,
  limitMarkdownAddresses,
  linkAddressesIn,
} from '../../common/markdown/helpers/limit-markdown-addresses';
import { TemplateRenderFacade } from '../../common/template/facades/template-render.facade';
import {
  TEMPLATE_RENDER_FACADE,
  TemplateRenderInput,
} from '../../common/template/types/render-template.types';
import { ProjectBillingService } from '../services/project-billing/project-billing.service';
import {
  DataMartAdditionalParams,
  DataMartInsightTemplateFacade,
  DataMartInsightTemplateInput,
  DataMartInsightTemplateOutput,
  DataMartInsightTemplateStatus,
  DataMartPromptMetaEntry,
  isPromptAnswerError,
  isPromptAnswerOk,
  isPromptAnswerRestricted,
  isPromptAnswerWarning,
  PromptTagMetaEntry,
} from './data-mart-insights.types';
import { PromptProcessedEventsService } from './prompt-processed-events.service';
import { PromptTagHandler } from './template/handlers/prompt-tag.handler';
import { getPromptTotalUsage } from './utils/compute-model-usage';

@Injectable()
export class DataMartInsightTemplateFacadeImpl implements DataMartInsightTemplateFacade {
  private readonly logger = new Logger(DataMartInsightTemplateFacadeImpl.name);

  constructor(
    @Inject(TEMPLATE_RENDER_FACADE)
    private readonly templateRenderer: TemplateRenderFacade<
      PromptTagMetaEntry,
      DataMartAdditionalParams
    >,
    private readonly promptHandler: PromptTagHandler,
    private readonly projectBillingService: ProjectBillingService,
    private readonly promptProcessedEvents: PromptProcessedEventsService
  ) {}

  async render(input: DataMartInsightTemplateInput): Promise<DataMartInsightTemplateOutput> {
    const baseInput: TemplateRenderInput<DataMartAdditionalParams> = {
      template: input.template,
      context: input.context,
      additionalParams: { ...input.params, wholeTemplate: input.template },
    };

    const { rendered, templateText, meta } = await this.templateRenderer.render(
      baseInput,
      [this.promptHandler],
      input.disableBaseTagHandlers
    );

    const tags = meta?.tags ?? [];

    const prompts: DataMartPromptMetaEntry[] = tags
      .filter(t => t.tag === this.promptHandler.tag)
      .map(tag => ({
        payload: tag.payload,
        meta: tag.resultMeta,
        promptAnswer: tag.result as string,
      }));

    const consumptionContext = input.consumptionContext;
    if (consumptionContext) {
      prompts
        .filter(
          p => !isPromptAnswerError(p.meta.status) && !isPromptAnswerRestricted(p.meta.status)
        )
        .forEach(p => {
          const llmCalls = p.meta.telemetry?.llmCalls ?? [];
          void this.projectBillingService
            .registerAiProcessRunConsumption(
              getPromptTotalUsage(llmCalls).totalTokens,
              consumptionContext
            )
            .catch(error => this.logger.error('Failed to register consumption:', error));
        });
    }

    this.promptProcessedEvents.produce(prompts, input.promptProcessedContext);

    return {
      rendered:
        prompts.length > 0
          ? this.limitAddresses(rendered, templateText, prompts, input.params)
          : rendered,
      status: this.computeStatus(prompts),
      prompts,
    };
  }

  private limitAddresses(
    rendered: string,
    templateText: string,
    prompts: DataMartPromptMetaEntry[],
    { projectId, dataMartId }: DataMartInsightTemplateInput['params']
  ): string {
    // An answer that is not OK also shows the prompt, so only its reason counts.
    const answers = prompts.map(({ promptAnswer, meta }) =>
      isPromptAnswerOk(meta.status) ? promptAnswer : meta.reasonDescription
    );
    const images = imageAddressesIn(templateText);
    const links = [templateText, ...answers].flatMap(text => linkAddressesIn(text ?? ''));
    const limited = limitMarkdownAddresses(rendered, { images, links });
    // An answer must not decide which images of the template show.
    if (isDeepStrictEqual(imageAddressesIn(limited), images)) {
      return limited;
    }
    this.logger.warn('Text without images: an AI answer changes which images show', {
      projectId,
      dataMartId,
    });
    return limitMarkdownAddresses(limited, { images: [], links });
  }

  private computeStatus(prompts: DataMartPromptMetaEntry[]) {
    const hasAtLeastOneWithError = prompts.some(p => isPromptAnswerError(p.meta.status));
    const hasAtLeastOneWithRestricted = prompts.some(p => isPromptAnswerRestricted(p.meta.status));
    const hasAtLeastOneWithWarning = prompts.some(p => isPromptAnswerWarning(p.meta.status));

    return hasAtLeastOneWithError || hasAtLeastOneWithRestricted
      ? DataMartInsightTemplateStatus.ERROR
      : hasAtLeastOneWithWarning
        ? DataMartInsightTemplateStatus.WARNING
        : DataMartInsightTemplateStatus.OK;
  }
}
