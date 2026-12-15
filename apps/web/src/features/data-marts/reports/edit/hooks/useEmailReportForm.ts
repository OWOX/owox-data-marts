import { type RefObject, useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import type { DataMartReport } from '../../shared/model/types/data-mart-report';
import { isEmailDestinationConfig } from '../../shared/model/types/data-mart-report';
import {
  DestinationTypeConfigEnum,
  ReportFormMode,
  TemplateSourceTypeEnum,
  useReport,
} from '../../shared';
import type {
  EmailDestinationConfigDto,
  TemplateSourceDto,
} from '../../shared/services/types/update-report.request.dto';
import type { DataDestination } from '../../../../data-destination';
import { ReportConditionEnum } from '../../shared/enums/report-condition.enum';
import { DEFAULT_REPORT_TITLE } from '../../shared';
import {
  AggregationRuleSchema,
  DateTruncRuleSchema,
  FilterRuleSchema,
  SortRuleSchema,
} from '../../../shared/types/output-config';

export const EmailReportEditFormSchema = z
  .object({
    title: z.string().trim().min(1, 'Title is required'),
    dataDestinationId: z.string().min(1, 'Destination is required'),
    reportCondition: z.enum(ReportConditionEnum),
    subject: z.string().trim().min(1, 'Subject is required'),
    // messageTemplate is required only for CUSTOM_MESSAGE
    messageTemplate: z.string().optional(),
    insightTemplateId: z.string().optional(),
    // Track which template source type is selected
    templateSourceType: z.enum(TemplateSourceTypeEnum),
    columnConfig: z
      .array(z.string())
      .nullable()
      .refine(val => val === null || val.length > 0, 'At least one column must be selected'),
    filterConfig: z.array(FilterRuleSchema).nullable(),
    sortConfig: z.array(SortRuleSchema).nullable(),
    limitConfig: z.number().int().positive().max(10_000_000).nullable(),
    aggregationConfig: z.array(AggregationRuleSchema).nullable(),
    dateTruncConfig: z.array(DateTruncRuleSchema).nullable(),
    uniqueCountConfig: z.array(z.string()),
    autoAggregationOptOut: z.array(z.string()).optional(),
    runAfterConnectorRun: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.templateSourceType === TemplateSourceTypeEnum.CUSTOM_MESSAGE) {
      if (!data.messageTemplate?.trim()) {
        ctx.addIssue({
          code: 'custom',
          message: 'Message is required',
          path: ['messageTemplate'],
        });
      }
      return;
    }

    if (!data.insightTemplateId?.trim()) {
      ctx.addIssue({
        code: 'custom',
        message: 'Insight is required',
        path: ['insightTemplateId'],
      });
    }
  });

export type EmailReportEditFormValues = z.infer<typeof EmailReportEditFormSchema>;

interface UseEmailReportFormOptions {
  initialReport?: DataMartReport;
  mode: ReportFormMode;
  dataMartId: string;
  onAfterSubmit?: (report: DataMartReport) => Promise<void> | void;
  onSuccess?: () => void;
  preSelectedDestination?: DataDestination | null;
  pendingOwnerIdsRef?: RefObject<string[] | null>;
}

export function useEmailReportForm({
  initialReport,
  mode,
  dataMartId,
  onAfterSubmit,
  onSuccess,
  preSelectedDestination,
  pendingOwnerIdsRef,
}: UseEmailReportFormOptions) {
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const { updateReport, createReport, error: reportError, clearError } = useReport();

  useEffect(() => {
    if (isSubmitting && reportError) {
      setFormError(reportError);
      setIsSubmitting(false);
    }
  }, [reportError, isSubmitting]);

  const form = useForm<EmailReportEditFormValues>({
    resolver: zodResolver(EmailReportEditFormSchema),
    defaultValues: {
      title: initialReport?.title ?? DEFAULT_REPORT_TITLE,
      dataDestinationId: initialReport?.dataDestination.id ?? preSelectedDestination?.id ?? '',
      reportCondition:
        initialReport?.destinationConfig &&
        isEmailDestinationConfig(initialReport.destinationConfig)
          ? initialReport.destinationConfig.reportCondition
          : ReportConditionEnum.ALWAYS,
      subject:
        initialReport?.destinationConfig &&
        isEmailDestinationConfig(initialReport.destinationConfig)
          ? initialReport.destinationConfig.subject
          : '',
      messageTemplate:
        initialReport?.destinationConfig &&
        isEmailDestinationConfig(initialReport.destinationConfig) &&
        initialReport.destinationConfig.templateSource.type ===
          TemplateSourceTypeEnum.CUSTOM_MESSAGE
          ? initialReport.destinationConfig.templateSource.config.messageTemplate
          : initialReport?.destinationConfig &&
              isEmailDestinationConfig(initialReport.destinationConfig) &&
              initialReport.destinationConfig.templateSource.type ===
                TemplateSourceTypeEnum.INSIGHT_TEMPLATE
            ? initialReport.destinationConfig.templateSource.config.insightTemplateId
            : '',
      insightTemplateId:
        initialReport?.destinationConfig &&
        isEmailDestinationConfig(initialReport.destinationConfig) &&
        initialReport.destinationConfig.templateSource.type ===
          TemplateSourceTypeEnum.INSIGHT_TEMPLATE
          ? initialReport.destinationConfig.templateSource.config.insightTemplateId
          : undefined,
      templateSourceType:
        initialReport?.destinationConfig &&
        isEmailDestinationConfig(initialReport.destinationConfig)
          ? (initialReport.destinationConfig.templateSource.type as TemplateSourceTypeEnum)
          : TemplateSourceTypeEnum.CUSTOM_MESSAGE,
      columnConfig: initialReport?.columnConfig ?? null,
      filterConfig: initialReport?.filterConfig ?? null,
      sortConfig: initialReport?.sortConfig ?? null,
      limitConfig: initialReport?.limitConfig ?? null,
      aggregationConfig: initialReport?.aggregationConfig ?? null,
      dateTruncConfig: initialReport?.dateTruncConfig ?? null,
      uniqueCountConfig: initialReport?.uniqueCountConfig ?? [],
      autoAggregationOptOut: initialReport?.autoAggregationOptOut ?? [],
      runAfterConnectorRun: initialReport?.runAfterConnectorRun ?? false,
    },
    mode: 'onTouched',
  });

  const { handleSubmit, formState, reset } = form;
  const { isDirty, errors, isValid } = formState;

  const onSubmit = useCallback(
    async (data: EmailReportEditFormValues) => {
      try {
        setFormError(null);
        clearError();
        setIsSubmitting(true);

        let result;
        // Build templateSource from flat form fields
        const templateSource: TemplateSourceDto =
          data.templateSourceType === TemplateSourceTypeEnum.INSIGHT_TEMPLATE
            ? {
                type: TemplateSourceTypeEnum.INSIGHT_TEMPLATE,
                config: {
                  insightTemplateId: data.insightTemplateId ?? '',
                },
              }
            : {
                type: TemplateSourceTypeEnum.CUSTOM_MESSAGE,
                config: {
                  messageTemplate: data.messageTemplate ?? '',
                },
              };

        const destinationConfig: EmailDestinationConfigDto = {
          type: DestinationTypeConfigEnum.EMAIL_CONFIG,
          reportCondition: data.reportCondition,
          subject: data.subject,
          templateSource,
        };

        if (mode === ReportFormMode.CREATE) {
          result = await createReport({
            title: data.title,
            dataMartId,
            dataDestinationId: data.dataDestinationId,
            destinationConfig,
            ...(pendingOwnerIdsRef?.current != null
              ? { ownerIds: pendingOwnerIdsRef.current }
              : {}),
            columnConfig: data.columnConfig,
            filterConfig: data.filterConfig,
            sortConfig: data.sortConfig,
            limitConfig: data.limitConfig,
            aggregationConfig: data.aggregationConfig,
            dateTruncConfig: data.dateTruncConfig,
            uniqueCountConfig: data.uniqueCountConfig,
            autoAggregationOptOut: data.autoAggregationOptOut,
            ...(data.runAfterConnectorRun ? { runAfterConnectorRun: true } : {}),
          });
        } else {
          if (!initialReport) {
            setFormError('Initial report is required for edit mode');
            return;
          }
          const runAfter = data.runAfterConnectorRun ?? false;
          result = await updateReport(initialReport.id, {
            title: data.title,
            dataDestinationId: data.dataDestinationId,
            destinationConfig,
            ...(pendingOwnerIdsRef?.current != null
              ? { ownerIds: pendingOwnerIdsRef.current }
              : {}),
            columnConfig: data.columnConfig,
            filterConfig: data.filterConfig,
            sortConfig: data.sortConfig,
            limitConfig: data.limitConfig,
            aggregationConfig: data.aggregationConfig,
            dateTruncConfig: data.dateTruncConfig,
            uniqueCountConfig: data.uniqueCountConfig,
            autoAggregationOptOut: data.autoAggregationOptOut,
            ...(runAfter !== initialReport.runAfterConnectorRun
              ? { runAfterConnectorRun: runAfter }
              : {}),
          });
        }

        if (!result || reportError) {
          setFormError(reportError ?? 'An error occurred while submitting the form');
          return;
        }

        try {
          await onAfterSubmit?.(result);
        } catch (e) {
          console.error('onAfterSubmit failed', e);
        }

        onSuccess?.();
      } catch (error) {
        console.error('Error submitting form:', error);
        setFormError('An error occurred while submitting the form');
      }
    },
    [
      mode,
      initialReport,
      dataMartId,
      createReport,
      updateReport,
      onAfterSubmit,
      onSuccess,
      clearError,
      reportError,
      pendingOwnerIdsRef,
    ]
  );

  return {
    form,
    handleSubmit,
    errors,
    isDirty,
    isValid,
    reset,
    formError,
    isSubmitting,
    setFormError,
    onSubmit,
  };
}
