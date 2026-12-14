import { forwardRef, useEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import { useOwnerState } from '../../../../../../shared/hooks/useOwnerState';
import { focusFirstInvalidField } from '../../../../../../utils';
import { UserReference } from '../../../../../../shared/components/UserReference/UserReference';
import { useUser } from '../../../../../idp/hooks/useAuthState';
import { useNavigate, Link } from 'react-router';
import { Edit2, Eye, FileCode, ExternalLink, Sparkles, Plus } from 'lucide-react';
import { cn } from '@owox/ui/lib/utils';
import { useProjectRoute } from '../../../../../../shared/hooks';
import { Input } from '@owox/ui/components/input';
import { Button } from '@owox/ui/components/button';
import {
  Form,
  AppForm,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormLayout,
  FormSection,
  FormDescription,
} from '@owox/ui/components/form';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@owox/ui/components/select';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@owox/ui/components/tabs';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@owox/ui/components/tooltip';
import { useDataMartContext } from '../../../../edit/model';
import {
  type DataDestination,
  DataDestinationType,
  useDataDestination,
} from '../../../../../data-destination';
import { DestinationOptionContent } from './DestinationOptionContent.tsx';
import { RecipientsDisplay } from './RecipientsDisplay.tsx';
import { TimeTriggerAnnouncement } from '../../../../scheduled-triggers';
import {
  ReportSchedulesInlineList,
  type ReportSchedulesInlineListHandle,
} from '../../../../scheduled-triggers/components/ReportSchedulesInlineList/ReportSchedulesInlineList';
import type { DataMartReport } from '../../../shared/model/types/data-mart-report';
import { ReportFormMode, TemplateSourceTypeEnum } from '../../../shared';
import { OwnersSection } from '../../../../../../shared/components/OwnersSection/OwnersSection';
import type { UserProjectionDto } from '../../../../../../shared/types/api';
import { useEmailReportForm } from '../../hooks/useEmailReportForm';
import { usePendingAutoAggregation } from '../../hooks/usePendingAutoAggregation';
import { ReportConditionEnum } from '../../../shared/enums/report-condition.enum';
import {
  MarkdownEditorPreview,
  useMarkdownPreview,
} from '../../../../../../shared/components/MarkdownEditor';
import {
  InsightTemplateEditor,
  useInsightTemplates,
  insightTemplatesService,
} from '../../../../insights';
import { InsightsProvider } from '../../../../insights';
import MessageTemplateDescription from './FormDescriptions/MessageTemplateDescription.tsx';
import SendingConditionDescription from './FormDescriptions/SendingConditionDescription.tsx';
import { DataDestinationConfigSheet } from '../../../../../data-destination/edit';
import type { DataDestinationFormData } from '../../../../../data-destination';
import { useReport } from '../../../shared';
import { isEmailDestinationConfig } from '../../../shared/model/types/data-mart-report';
import { ReportFormActions } from '../shared/ReportFormActions';
import { UpdateAfterLoadSwitch } from '../shared/UpdateAfterLoadSwitch';
import {
  ReportColumnPicker,
  ReportColumnsCountBadge,
  type ReportColumnSelectionCount,
} from '../../../../edit/components/ReportColumnPicker/ReportColumnPicker';
import {
  applyColumnConfigChange,
  applyOutputConfigChange,
} from '../../utils/apply-output-config-change';
import { useHasUnsavedSqlChanges } from '../../hooks/useHasUnsavedSqlChanges';
import { DEFAULT_REPORT_TITLE } from '../../../shared';

export interface EmailReportEditFormProps {
  initialReport?: DataMartReport;
  mode: ReportFormMode;
  onDirtyChange?: (isDirty: boolean) => void;
  /** Reports whether unsaved edits would change the report's generated SQL. */
  onSqlDirtyChange?: (isSqlDirty: boolean) => void;
  formError?: string | null;
  onFormErrorChange?: (error: string | null) => void;
  onSubmit?: () => void;
  onCancel?: () => void;
  preSelectedDestination?: DataDestination | null;
  prefill?: {
    title?: string;
    subject?: string;
    messageTemplate?: string;
    insightTemplateId?: string;
    templateSourceType?: TemplateSourceTypeEnum;
  };
  allowedDestinationTypes?: DataDestinationType[];
  isInsightContext?: boolean;
  isReadOnly?: boolean;
  promo?: ReactNode;
}

const MESSAGE_DESTINATION_TYPES: DataDestinationType[] = [
  DataDestinationType.EMAIL,
  DataDestinationType.SLACK,
  DataDestinationType.GOOGLE_CHAT,
  DataDestinationType.MS_TEAMS,
];

function buildDefaultEmailReportLabel(dataMartTitle?: string | null): string {
  const normalizedTitle = dataMartTitle?.trim();
  return normalizedTitle ? `Report: ${normalizedTitle}` : DEFAULT_REPORT_TITLE;
}

function buildDefaultEmailMessageTemplate(): string {
  return '{{table}}';
}

export const EmailReportEditForm = forwardRef<HTMLFormElement, EmailReportEditFormProps>(
  (
    {
      initialReport,
      mode,
      onDirtyChange,
      onSqlDirtyChange,
      onFormErrorChange,
      onSubmit,
      onCancel,
      preSelectedDestination,
      prefill,
      allowedDestinationTypes,
      isInsightContext = false,
      isReadOnly = false,
      promo,
    },
    ref
  ) => {
    const formId = 'email-report-edit-form';
    const navigate = useNavigate();
    const { scope } = useProjectRoute();
    const { dataMart } = useDataMartContext();
    const scheduleRef = useRef<ReportSchedulesInlineListHandle | null>(null);
    const runAfterSaveRef = useRef(false);
    const [triggersDirty, setTriggersDirty] = useState(false);
    const [columnsCount, setColumnsCount] = useState<ReportColumnSelectionCount>({
      selected: 0,
      total: 0,
    });
    const [isCreatingInsight, setIsCreatingInsight] = useState(false);
    const [useInsightTemplateMode, setUseInsightTemplateMode] = useState(isInsightContext);
    const [isDestinationSelectOpen, setIsDestinationSelectOpen] = useState(false);
    const lastCustomMessageRef = useRef<string>('');
    const { runReport } = useReport();

    useEffect(() => {
      if (isInsightContext && mode === ReportFormMode.CREATE) {
        const timer = setTimeout(() => {
          setIsDestinationSelectOpen(true);
        }, 500);
        return () => {
          clearTimeout(timer);
        };
      }
    }, [isInsightContext, mode]);

    const { data: insightTemplates = [], isLoading: loadingInsightTemplates } = useInsightTemplates(
      dataMart?.id ?? ''
    );

    useEffect(() => {
      if (isInsightContext) {
        setUseInsightTemplateMode(true);
      }
    }, [isInsightContext]);

    const {
      dataDestinations,
      fetchDataDestinations,
      loading: loadingDestinations,
    } = useDataDestination();
    const [filteredDestinations, setFilteredDestinations] = useState<DataDestination[]>([]);
    const [isCreateDestinationOpen, setIsCreateDestinationOpen] = useState(false);

    useEffect(() => {
      if (dataMart) {
        void fetchDataDestinations();
      }
    }, [dataMart, fetchDataDestinations]);

    useEffect(() => {
      if (dataDestinations.length > 0) {
        const allowedTypes =
          allowedDestinationTypes ??
          (preSelectedDestination?.type
            ? [preSelectedDestination.type]
            : MESSAGE_DESTINATION_TYPES);

        const filtered = dataDestinations.filter(d => allowedTypes.includes(d.type));
        setFilteredDestinations(filtered);
      }
    }, [dataDestinations, preSelectedDestination?.type, allowedDestinationTypes]);

    const currentUser = useUser();
    const initialOwnerUsers =
      (initialReport?.ownerUsers as UserProjectionDto[] | undefined) ??
      (currentUser
        ? [
            {
              userId: currentUser.id,
              fullName: currentUser.fullName ?? null,
              email: currentUser.email ?? null,
              avatar: currentUser.avatar ?? null,
            },
          ]
        : []);
    const {
      ownerUsers,
      ownersDirty,
      pendingOwnerIdsRef,
      handleOwnersChange,
      consumePendingOwnerIds,
    } = useOwnerState(initialOwnerUsers);

    const { pendingAutoAggregation, noteOutputConfigChange, clearPendingAutoAggregation } =
      usePendingAutoAggregation();

    const {
      isDirty,
      reset,
      form,
      isSubmitting,
      formError: internalFormError,
      onSubmit: handleFormSubmit,
    } = useEmailReportForm({
      initialReport,
      mode,
      dataMartId: dataMart?.id ?? '',
      pendingOwnerIdsRef,
      onAfterSubmit: async report => {
        try {
          await scheduleRef.current?.persist(report.id);
        } catch (e) {
          // ignore UI errors here; hook will handle formError
          console.error('Failed to persist schedule for report', e);
        }
        consumePendingOwnerIds();
        clearPendingAutoAggregation();
        if (runAfterSaveRef.current) {
          try {
            await runReport(report.id);
          } catch (e) {
            console.error('Failed to run report', e);
            throw e;
          } finally {
            runAfterSaveRef.current = false;
          }
        }
      },
      onSuccess: () => {
        onSubmit?.();
      },
      preSelectedDestination,
    });
    const messageTemplate = form.watch('messageTemplate') ?? '';
    const templateSourceType = form.watch('templateSourceType');
    const messageTemplateError = form.formState.errors.messageTemplate?.message;
    const insightTemplateError = form.formState.errors.insightTemplateId?.message;
    const customMessageHasError =
      templateSourceType === TemplateSourceTypeEnum.CUSTOM_MESSAGE && !!messageTemplateError;
    const insightTemplateHasError =
      templateSourceType === TemplateSourceTypeEnum.INSIGHT_TEMPLATE && !!insightTemplateError;
    const defaultEmailReportLabel = buildDefaultEmailReportLabel(dataMart?.title);
    const defaultEmailMessageTemplate = buildDefaultEmailMessageTemplate();

    useEffect(() => {
      if (onFormErrorChange) onFormErrorChange(internalFormError);
    }, [internalFormError, onFormErrorChange]);

    useEffect(() => {
      if (mode === ReportFormMode.EDIT && initialReport) {
        if (isEmailDestinationConfig(initialReport.destinationConfig)) {
          const hasInsightTemplate =
            initialReport.destinationConfig.templateSource.type ===
            TemplateSourceTypeEnum.INSIGHT_TEMPLATE;
          setUseInsightTemplateMode(hasInsightTemplate);
        }
      } else if (mode === ReportFormMode.CREATE) {
        const destinationId = preSelectedDestination?.id ?? '';
        const defaultEmailMetadata =
          preSelectedDestination?.type === DataDestinationType.EMAIL ? defaultEmailReportLabel : '';
        const templateSourceType =
          prefill?.templateSourceType ??
          (isInsightContext
            ? TemplateSourceTypeEnum.INSIGHT_TEMPLATE
            : TemplateSourceTypeEnum.CUSTOM_MESSAGE);
        const defaultMessageTemplate =
          preSelectedDestination?.type === DataDestinationType.EMAIL &&
          templateSourceType === TemplateSourceTypeEnum.CUSTOM_MESSAGE
            ? defaultEmailMessageTemplate
            : '';
        const hasInsightTemplate = templateSourceType === TemplateSourceTypeEnum.INSIGHT_TEMPLATE;
        setUseInsightTemplateMode(hasInsightTemplate);
        reset({
          title: prefill?.title ?? defaultEmailMetadata,
          dataDestinationId: destinationId,
          reportCondition: ReportConditionEnum.ALWAYS,
          subject: prefill?.subject ?? defaultEmailMetadata,
          messageTemplate: prefill?.messageTemplate ?? defaultMessageTemplate,
          insightTemplateId: prefill?.insightTemplateId,
          templateSourceType,
          columnConfig: null,
          filterConfig: null,
          sortConfig: null,
          limitConfig: null,
          aggregationConfig: null,
          dateTruncConfig: null,
          uniqueCountConfig: [],
          autoAggregationOptOut: [],
          runAfterConnectorRun: false,
        });
      }
    }, [
      initialReport,
      mode,
      reset,
      preSelectedDestination,
      prefill?.title,
      prefill?.subject,
      prefill?.messageTemplate,
      prefill?.insightTemplateId,
      prefill?.templateSourceType,
      isInsightContext,
      defaultEmailReportLabel,
      defaultEmailMessageTemplate,
    ]);

    useEffect(() => {
      onDirtyChange?.(isDirty || triggersDirty || ownersDirty);
    }, [isDirty, triggersDirty, ownersDirty, onDirtyChange]);

    const isSqlDirty = useHasUnsavedSqlChanges(form);
    useEffect(() => {
      onSqlDirtyChange?.(isSqlDirty);
    }, [isSqlDirty, onSqlDirtyChange]);

    const reportConditionOptions = useMemo(
      () => [
        { value: ReportConditionEnum.ALWAYS, label: 'Send always' },
        { value: ReportConditionEnum.RESULT_IS_EMPTY, label: 'Send only when result is empty' },
        {
          value: ReportConditionEnum.RESULT_IS_NOT_EMPTY,
          label: 'Send only when result is not empty',
        },
      ],
      []
    );

    // Tabs for Message editor/preview
    const [messageTab, setMessageTab] = useState<'markdown' | 'preview'>('markdown');

    // Remember the last custom message so switching tabs doesn't lose content
    useEffect(() => {
      if (templateSourceType === TemplateSourceTypeEnum.CUSTOM_MESSAGE) {
        lastCustomMessageRef.current = messageTemplate;
      }
    }, [templateSourceType, messageTemplate]);

    const {
      html: previewHtml,
      loading: previewLoading,
      error: previewError,
    } = useMarkdownPreview({
      markdown: messageTemplate,
      enabled: messageTab === 'preview',
    });

    // Track currently selected destination id via form
    const selectedDestinationId = form.watch('dataDestinationId');

    // Memoize the selected destination to avoid repeated searches and IIFEs in JSX
    const selectedDestination = useMemo(() => {
      return selectedDestinationId && filteredDestinations.length > 0
        ? (filteredDestinations.find(d => d.id === selectedDestinationId) ?? null)
        : null;
    }, [selectedDestinationId, filteredDestinations]);

    const handleCreateInsight = async () => {
      if (!dataMart?.id) return;
      try {
        setIsCreatingInsight(true);
        const newInsight = await insightTemplatesService.createInsightTemplate(dataMart.id, {
          title: 'New Insight',
        });
        void navigate(scope(`/data-marts/${dataMart.id}/insights-v2/${newInsight.id}`));
      } catch (error) {
        console.error('Failed to create insight:', error);
      } finally {
        setIsCreatingInsight(false);
      }
    };

    return (
      <>
        <Form {...form}>
          <AppForm
            id={formId}
            ref={ref}
            noValidate
            onSubmit={e => {
              void form.handleSubmit(handleFormSubmit, focusFirstInvalidField)(e);
            }}
          >
            <FormLayout>
              <FormSection title='General'>
                <FormField
                  control={form.control}
                  name='title'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel tooltip='Add a title that reflects the report`s purpose'>
                        Title
                      </FormLabel>
                      <FormControl>
                        <Input placeholder='Enter a report title' {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='dataDestinationId'
                  render={({ field }) => (
                    <FormItem>
                      <div className='flex items-center justify-between gap-2'>
                        <FormLabel tooltip='Select one of your existing destinations'>
                          Destination
                        </FormLabel>
                      </div>
                      <Select
                        open={isDestinationSelectOpen}
                        onOpenChange={setIsDestinationSelectOpen}
                        onValueChange={value => {
                          if (value === '__create_new__') {
                            setIsCreateDestinationOpen(true);
                            return;
                          }
                          field.onChange(value);
                        }}
                        value={field.value}
                        disabled={loadingDestinations}
                      >
                        <FormControl>
                          <SelectTrigger className='w-full max-w-full overflow-hidden'>
                            <SelectValue className='truncate' placeholder='Select a destination'>
                              {selectedDestination && (
                                <DestinationOptionContent destination={selectedDestination} />
                              )}
                            </SelectValue>
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {filteredDestinations.map(destination => (
                            <SelectItem key={destination.id} value={destination.id}>
                              <DestinationOptionContent destination={destination} />
                            </SelectItem>
                          ))}
                          {filteredDestinations.length > 0 && <SelectSeparator />}
                          {!preSelectedDestination && (
                            <SelectItem value='__create_new__'>+ Create new</SelectItem>
                          )}
                        </SelectContent>
                      </Select>
                      <RecipientsDisplay destination={selectedDestination} />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </FormSection>

              <FormSection title='Template'>
                <FormField
                  control={form.control}
                  name='subject'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel tooltip='Add a short, clear subject line for your report'>
                        Subject
                      </FormLabel>
                      <FormControl>
                        <Input placeholder='Enter a message title' {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='templateSourceType'
                  render={({ field }) => (
                    <FormItem className='space-y-4'>
                      {!isInsightContext && !isReadOnly ? (
                        <Tabs
                          value={field.value}
                          onValueChange={(value: string) => {
                            const val = value as TemplateSourceTypeEnum;
                            field.onChange(val);
                            setUseInsightTemplateMode(
                              val === TemplateSourceTypeEnum.INSIGHT_TEMPLATE
                            );
                            if (val === TemplateSourceTypeEnum.CUSTOM_MESSAGE) {
                              form.setValue('messageTemplate', lastCustomMessageRef.current, {
                                shouldDirty: true,
                              });
                              form.setValue('insightTemplateId', undefined, {
                                shouldDirty: true,
                              });
                            } else {
                              lastCustomMessageRef.current =
                                form.getValues('messageTemplate') ?? '';
                              form.setValue('messageTemplate', '', {
                                shouldDirty: true,
                              });
                            }
                          }}
                        >
                          <div className='flex items-center justify-between gap-4'>
                            <FormLabel className='mt-0!'>Message</FormLabel>
                            <TabsList className='grid grid-cols-2'>
                              <TabsTrigger
                                value={TemplateSourceTypeEnum.CUSTOM_MESSAGE}
                                className={cn(
                                  customMessageHasError &&
                                    'border-destructive text-destructive data-[state=active]:border-destructive data-[state=active]:text-destructive'
                                )}
                              >
                                Custom
                              </TabsTrigger>
                              <TabsTrigger
                                value={TemplateSourceTypeEnum.INSIGHT_TEMPLATE}
                                className={cn(
                                  insightTemplateHasError &&
                                    'border-destructive text-destructive data-[state=active]:border-destructive data-[state=active]:text-destructive'
                                )}
                              >
                                Insight
                              </TabsTrigger>
                            </TabsList>
                          </div>

                          <TabsContent
                            value={TemplateSourceTypeEnum.CUSTOM_MESSAGE}
                            className='mt-1'
                          >
                            <FormField
                              control={form.control}
                              name='messageTemplate'
                              render={({ field: messageField }) => (
                                <FormItem variant='light' className='gap-4'>
                                  <FormControl>
                                    <div
                                      className={cn(
                                        'border-input focus-within:border-ring focus-within:ring-ring/50 flex items-stretch overflow-hidden rounded-md border shadow-xs transition-[color,box-shadow] focus-within:ring-[3px]',
                                        customMessageHasError &&
                                          'border-destructive focus-within:border-destructive focus-within:ring-destructive/20'
                                      )}
                                    >
                                      <div className='flex-1 border-r'>
                                        {messageTab === 'markdown' ? (
                                          <InsightsProvider>
                                            <InsightTemplateEditor
                                              value={messageField.value ?? ''}
                                              onChange={(v: string) => {
                                                messageField.onChange(v);
                                              }}
                                              height={240}
                                            />
                                          </InsightsProvider>
                                        ) : (
                                          <MarkdownEditorPreview
                                            html={previewHtml}
                                            loading={previewLoading}
                                            error={previewError}
                                            height={240}
                                          />
                                        )}
                                      </div>
                                      <div className='bg-muted/30 flex flex-col justify-start border-l'>
                                        <TooltipProvider>
                                          <Tooltip>
                                            <TooltipTrigger asChild>
                                              <Button
                                                variant='ghost'
                                                size='icon'
                                                type='button'
                                                onClick={() => {
                                                  setMessageTab('markdown');
                                                }}
                                                className={cn(
                                                  'h-10 w-10 shrink-0 rounded-none transition-colors',
                                                  messageTab === 'markdown'
                                                    ? 'bg-background shadow-xs'
                                                    : 'text-muted-foreground hover:bg-muted/50'
                                                )}
                                              >
                                                <Edit2 className='size-4' />
                                              </Button>
                                            </TooltipTrigger>
                                            <TooltipContent side='left'>Edit</TooltipContent>
                                          </Tooltip>
                                        </TooltipProvider>
                                        <div className='border-t' />
                                        <TooltipProvider>
                                          <Tooltip>
                                            <TooltipTrigger asChild>
                                              <Button
                                                variant='ghost'
                                                size='icon'
                                                type='button'
                                                onClick={() => {
                                                  setMessageTab('preview');
                                                }}
                                                className={cn(
                                                  'h-10 w-10 shrink-0 rounded-none transition-colors',
                                                  messageTab === 'preview'
                                                    ? 'bg-background shadow-xs'
                                                    : 'text-muted-foreground hover:bg-muted/50'
                                                )}
                                              >
                                                <Eye className='size-4' />
                                              </Button>
                                            </TooltipTrigger>
                                            <TooltipContent side='left'>Preview</TooltipContent>
                                          </Tooltip>
                                        </TooltipProvider>
                                      </div>
                                    </div>
                                  </FormControl>
                                  <FormDescription>
                                    <MessageTemplateDescription
                                      type={TemplateSourceTypeEnum.CUSTOM_MESSAGE}
                                    />
                                  </FormDescription>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </TabsContent>

                          <TabsContent
                            value={TemplateSourceTypeEnum.INSIGHT_TEMPLATE}
                            className='mt-1 space-y-4'
                          >
                            <FormField
                              control={form.control}
                              name='insightTemplateId'
                              render={({ field: insightField }) => (
                                <FormItem variant='light' className='gap-4'>
                                  {insightTemplates.length === 0 && !loadingInsightTemplates ? (
                                    <div
                                      className={cn(
                                        'flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-8 text-center',
                                        insightTemplateHasError && 'border-destructive'
                                      )}
                                    >
                                      <div className='bg-muted mb-3 flex h-12 w-12 items-center justify-center rounded-full'>
                                        <Sparkles className='text-muted-foreground h-6 w-6' />
                                      </div>
                                      <h3 className='text-sm font-semibold'>No Insights</h3>
                                      <p className='text-muted-foreground mt-1 mb-4 max-w-[240px] text-xs'>
                                        Create an Insight to use it as a source for your report
                                        messages
                                      </p>
                                      <div className='flex gap-2'>
                                        <Button
                                          variant='outline'
                                          size='sm'
                                          onClick={() => {
                                            void handleCreateInsight();
                                          }}
                                          disabled={isCreatingInsight}
                                        >
                                          <Plus className='mr-2 h-3.5 w-3.5' />
                                          Create Insight
                                        </Button>
                                      </div>
                                    </div>
                                  ) : (
                                    <div className='flex items-center gap-2'>
                                      <Select
                                        value={insightField.value}
                                        onValueChange={insightField.onChange}
                                        disabled={loadingInsightTemplates}
                                      >
                                        <FormControl>
                                          <SelectTrigger className='w-full max-w-full overflow-hidden'>
                                            <SelectValue placeholder='Select an insight'>
                                              <span className='block truncate'>
                                                {insightField.value
                                                  ? insightTemplates.find(
                                                      t => t.id === insightField.value
                                                    )?.title
                                                  : 'Select an insight'}
                                              </span>
                                            </SelectValue>
                                          </SelectTrigger>
                                        </FormControl>
                                        <SelectContent className='max-w-[calc(var(--radix-select-trigger-width)+2px)]'>
                                          {insightTemplates.map(template => (
                                            <SelectItem key={template.id} value={template.id}>
                                              <span className='line-clamp-2 block pr-1 text-sm font-medium whitespace-normal'>
                                                {template.title}
                                              </span>
                                            </SelectItem>
                                          ))}
                                          {insightTemplates.length === 0 &&
                                            !loadingInsightTemplates && (
                                              <div className='text-muted-foreground p-2 text-sm'>
                                                No insight available
                                              </div>
                                            )}
                                        </SelectContent>
                                      </Select>
                                      {insightField.value && dataMart && (
                                        <Link
                                          to={scope(
                                            `/data-marts/${dataMart.id}/insights-v2/${insightField.value}`
                                          )}
                                          target='_blank'
                                          title='Open Insight'
                                          className='text-muted-foreground hover:text-primary shrink-0 p-1.5 transition-colors'
                                        >
                                          <ExternalLink className='h-4 w-4' />
                                        </Link>
                                      )}
                                    </div>
                                  )}
                                  <FormDescription>
                                    <MessageTemplateDescription
                                      type={TemplateSourceTypeEnum.INSIGHT_TEMPLATE}
                                    />
                                  </FormDescription>
                                  <FormMessage />
                                </FormItem>
                              )}
                            />
                          </TabsContent>
                        </Tabs>
                      ) : (
                        <Tabs
                          className='space-y-4'
                          value={
                            useInsightTemplateMode
                              ? TemplateSourceTypeEnum.INSIGHT_TEMPLATE
                              : TemplateSourceTypeEnum.CUSTOM_MESSAGE
                          }
                        >
                          <div className='mb-0! flex items-center justify-between gap-4'>
                            <FormLabel className='mt-0!'>Message</FormLabel>
                            <TabsList className='grid grid-cols-1'>
                              <TabsTrigger value={TemplateSourceTypeEnum.INSIGHT_TEMPLATE} disabled>
                                Insight
                              </TabsTrigger>
                            </TabsList>
                          </div>
                          <div className='flex items-stretch overflow-hidden rounded-md border'>
                            <div className='flex-1 border-r'>
                              {useInsightTemplateMode ? (
                                <div className='bg-muted/30 p-4'>
                                  <div className='flex items-start justify-between gap-4'>
                                    <div className='min-w-0 flex-1'>
                                      <div className='flex min-w-0 items-center gap-2'>
                                        <p className='min-w-0 flex-1 text-sm leading-relaxed font-semibold'>
                                          {form.watch('insightTemplateId')
                                            ? (insightTemplates.find(
                                                t => t.id === form.watch('insightTemplateId')
                                              )?.title ?? 'Selected Insight')
                                            : 'No Insight selected'}
                                        </p>
                                        {!isInsightContext &&
                                          dataMart &&
                                          form.watch('insightTemplateId') && (
                                            <Link
                                              to={scope(
                                                `/data-marts/${dataMart.id}/insights-v2/${String(form.watch('insightTemplateId'))}`
                                              )}
                                              target='_blank'
                                              title='Open Insight'
                                              className='text-muted-foreground hover:text-primary shrink-0 transition-colors'
                                            >
                                              <ExternalLink className='h-3.5 w-3.5' />
                                            </Link>
                                          )}
                                      </div>
                                      <p className='text-muted-foreground mt-1 text-xs'>
                                        The Insight will be used when the report runs
                                      </p>
                                    </div>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  {messageTab === 'markdown' ? (
                                    <InsightsProvider>
                                      <InsightTemplateEditor
                                        value={form.watch('messageTemplate') ?? ''}
                                        onChange={(): void => undefined}
                                        height={240}
                                        readOnly
                                      />
                                    </InsightsProvider>
                                  ) : (
                                    <MarkdownEditorPreview
                                      html={previewHtml}
                                      loading={previewLoading}
                                      error={previewError}
                                      height={240}
                                    />
                                  )}
                                </>
                              )}
                            </div>
                            {!useInsightTemplateMode && (
                              <div className='bg-muted/30 flex flex-col justify-start border-l'>
                                <TooltipProvider>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        variant='ghost'
                                        size='icon'
                                        type='button'
                                        onClick={() => {
                                          setMessageTab('markdown');
                                        }}
                                        className={cn(
                                          'h-10 w-10 shrink-0 rounded-none transition-colors',
                                          messageTab === 'markdown'
                                            ? 'bg-background shadow-xs'
                                            : 'text-muted-foreground hover:bg-muted/50'
                                        )}
                                      >
                                        <FileCode className='size-4' />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side='left'>View Source</TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                                <div className='border-t' />
                                <TooltipProvider>
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        variant='ghost'
                                        size='icon'
                                        type='button'
                                        onClick={() => {
                                          setMessageTab('preview');
                                        }}
                                        className={cn(
                                          'h-10 w-10 shrink-0 rounded-none transition-colors',
                                          messageTab === 'preview'
                                            ? 'bg-background shadow-xs'
                                            : 'text-muted-foreground hover:bg-muted/50'
                                        )}
                                      >
                                        <Eye className='size-4' />
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent side='left'>Preview</TooltipContent>
                                  </Tooltip>
                                </TooltipProvider>
                              </div>
                            )}
                          </div>
                          <FormDescription>
                            <MessageTemplateDescription
                              type={
                                useInsightTemplateMode
                                  ? TemplateSourceTypeEnum.INSIGHT_TEMPLATE
                                  : TemplateSourceTypeEnum.CUSTOM_MESSAGE
                              }
                            />
                          </FormDescription>
                        </Tabs>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </FormSection>

              <FormSection title='Sending conditions'>
                <FormField
                  control={form.control}
                  name='reportCondition'
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel tooltip='Define when the report should be sent based on your Data Mart’s execution result'>
                        Data Mart Run results
                      </FormLabel>
                      <Select onValueChange={field.onChange} value={field.value}>
                        <FormControl>
                          <SelectTrigger className='w-full max-w-full overflow-hidden'>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          {reportConditionOptions.map(opt => (
                            <SelectItem key={opt.value} value={opt.value}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        <SendingConditionDescription />
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </FormSection>

              <FormSection
                title='Report Columns'
                tooltip='Select which columns to include in the report'
                titleAdornment={<ReportColumnsCountBadge count={columnsCount} />}
                fields={[
                  'columnConfig',
                  'filterConfig',
                  'sortConfig',
                  'limitConfig',
                  'aggregationConfig',
                  'dateTruncConfig',
                  'uniqueCountConfig',
                  'autoAggregationOptOut',
                ]}
              >
                <FormField
                  control={form.control}
                  name='columnConfig'
                  render={() => (
                    <FormItem>
                      {dataMart?.id && (
                        <FormControl>
                          <div className='space-y-3' tabIndex={-1}>
                            <ReportColumnPicker
                              dataMartId={dataMart.id}
                              dataMartTitle={dataMart.title}
                              storageType={dataMart.storage.type}
                              collapsesOnDelivery
                              value={form.watch('columnConfig')}
                              onChange={(value, options) => {
                                applyColumnConfigChange(form, value, options);
                              }}
                              outputConfig={{
                                filterConfig: form.watch('filterConfig') ?? [],
                                sortConfig: form.watch('sortConfig') ?? [],
                                limitConfig: form.watch('limitConfig') ?? null,
                                aggregationConfig: form.watch('aggregationConfig') ?? [],
                                dateTruncConfig: form.watch('dateTruncConfig') ?? [],
                                uniqueCountConfig: form.watch('uniqueCountConfig'),
                                autoAggregationOptOut: form.watch('autoAggregationOptOut'),
                              }}
                              onOutputConfigChange={(config, options) => {
                                applyOutputConfigChange(form, config, options);
                                noteOutputConfigChange(options);
                              }}
                              onCountChange={setColumnsCount}
                            />
                          </div>
                        </FormControl>
                      )}
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </FormSection>

              <FormSection title='Automate Report Runs'>
                {dataMart?.id ? (
                  <ReportSchedulesInlineList
                    ref={scheduleRef}
                    dataMartId={dataMart.id}
                    reportId={mode === ReportFormMode.EDIT ? (initialReport?.id ?? null) : null}
                    onDirtyChange={setTriggersDirty}
                  />
                ) : (
                  <TimeTriggerAnnouncement />
                )}
                <UpdateAfterLoadSwitch
                  hasSendCondition
                  dataMartType={dataMart?.definitionType}
                  destinationType={
                    initialReport?.dataDestination.type ??
                    preSelectedDestination?.type ??
                    DataDestinationType.EMAIL
                  }
                  value={form.watch('runAfterConnectorRun') ?? false}
                  onChange={value => {
                    form.setValue('runAfterConnectorRun', value, { shouldDirty: true });
                  }}
                />
              </FormSection>

              {!isReadOnly && (
                <FormSection title='Ownership'>
                  <FormItem>
                    <FormLabel tooltip='Team members responsible for this report'>Owners</FormLabel>
                    <OwnersSection ownerUsers={ownerUsers} onSave={handleOwnersChange} />
                  </FormItem>
                </FormSection>
              )}

              {initialReport?.createdAt && (
                <FormSection title='Details'>
                  <FormItem>
                    <FormLabel>Created By</FormLabel>
                    <div className='text-sm'>
                      {initialReport.createdByUser ? (
                        <UserReference
                          userProjection={initialReport.createdByUser}
                          variant='full'
                        />
                      ) : (
                        <span className='text-muted-foreground'>Unknown</span>
                      )}
                    </div>
                  </FormItem>
                  <FormItem>
                    <FormLabel>Created At</FormLabel>
                    <div className='text-muted-foreground text-sm'>
                      {new Date(initialReport.createdAt).toLocaleDateString('en-US', {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                      })}
                    </div>
                  </FormItem>
                </FormSection>
              )}
            </FormLayout>
            <ReportFormActions
              mode={mode}
              isSubmitting={isSubmitting || form.formState.isSubmitting}
              isDirty={isDirty}
              triggersDirty={triggersDirty}
              ownersDirty={ownersDirty}
              hasPendingRepair={pendingAutoAggregation}
              runAfterSaveRef={runAfterSaveRef}
              onSubmit={() => void form.handleSubmit(handleFormSubmit, focusFirstInvalidField)()}
              onCancel={onCancel}
            />
            {promo}
          </AppForm>
        </Form>

        {/* Inline create destination flow */}
        <DataDestinationConfigSheet
          isOpen={isCreateDestinationOpen}
          onClose={() => {
            setIsCreateDestinationOpen(false);
          }}
          dataDestination={null}
          initialFormData={
            {
              title: 'New Destination',
              type: allowedDestinationTypes?.[0] ?? DataDestinationType.EMAIL,
            } as DataDestinationFormData
          }
          allowedDestinationTypes={allowedDestinationTypes}
          onSaveSuccess={dest => {
            void fetchDataDestinations().then(() => {
              form.setValue('dataDestinationId', dest.id, { shouldDirty: true, shouldTouch: true });
              setIsCreateDestinationOpen(false);
            });
          }}
        />
      </>
    );
  }
);

EmailReportEditForm.displayName = 'EmailReportEditForm';
