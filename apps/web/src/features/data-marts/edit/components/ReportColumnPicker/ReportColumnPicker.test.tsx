import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { ReportColumnPicker } from './ReportColumnPicker';
import { FieldInfoTooltip } from './FieldInfoTooltip';
import { BLENDABLE_SCHEMA_QUERY_KEY } from '../../../shared/hooks/blendable-schema-query-key';
import { dataMartRelationshipService } from '../../../shared/services/data-mart-relationship.service';
import type {
  AvailableSource,
  BlendableSchema,
  BlendedField,
  JoinedUniqueCountAvailability,
} from '../../../shared/types/relationship.types';
import { DataStorageType } from '../../../../data-storage/shared/model/types/data-storage-type.enum';
import { MAIN_UNIQUE_COUNT_SOURCE, type OutputConfig } from '../../../shared/types/output-config';

vi.mock('../../../shared/services/data-mart-relationship.service', () => ({
  dataMartRelationshipService: {
    getBlendableSchema: vi.fn(),
  },
}));

vi.mock('../../../../../shared/hooks/useProjectRoute', () => ({
  useProjectRoute: () => ({ scope: (path: string) => path }),
}));

const DATA_MART_ID = 'dm-root';

function buildAvailableSource(overrides: Partial<AvailableSource> = {}): AvailableSource {
  return {
    aliasPath: 'b',
    title: 'Joined DM',
    description: undefined,
    defaultAlias: 'Joined DM',
    depth: 1,
    fieldCount: 1,
    isIncluded: true,
    relationshipId: 'rel-1',
    dataMartId: 'dm-1',
    isAccessibleForReporting: true,
    uniqueCountAvailability: 'available',
    ...overrides,
  };
}

function buildBlendedField(overrides: Partial<BlendedField> = {}): BlendedField {
  return {
    name: 'b__some_field',
    sourceRelationshipId: 'rel-1',
    sourceDataMartId: 'dm-1',
    sourceDataMartTitle: 'Joined DM',
    targetAlias: 'b',
    originalFieldName: 'some_field',
    type: 'STRING',
    alias: '',
    description: '',
    isHidden: false,
    aggregateFunction: 'STRING_AGG',
    transitiveDepth: 1,
    aliasPath: 'b',
    outputPrefix: 'Joined DM',
    ...overrides,
  };
}

function buildSchema(overrides: Partial<BlendableSchema> = {}): BlendableSchema {
  return {
    nativeFields: [{ name: 'native_one', type: 'STRING' }] as unknown[],
    nativeDescription: undefined,
    blendedFields: [],
    availableSources: [],
    ...overrides,
  };
}

function renderPicker(
  schema: BlendableSchema,
  value: string[] | null,
  props: Partial<ComponentProps<typeof ReportColumnPicker>> = {}
) {
  vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const onChange = vi.fn();
  const utils = render(
    <ReportColumnPicker
      dataMartId={DATA_MART_ID}
      dataMartTitle='Main Data Mart'
      value={value}
      onChange={onChange}
      {...props}
    />,
    { wrapper }
  );
  return { ...utils, onChange, client };
}

describe('ReportColumnPicker access flag', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders an accessible blended source normally with all of its fields visible', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({ name: 'b__field_a', originalFieldName: 'field_a' }),
        buildBlendedField({ name: 'b__field_b', originalFieldName: 'field_b' }),
      ],
      availableSources: [buildAvailableSource({ isAccessibleForReporting: true })],
    });

    renderPicker(schema, ['b__field_a']);

    expect(screen.getByRole('button', { name: /Collapse Joined DM/ })).toBeInTheDocument();
    expect(screen.getByText('field_a')).toBeInTheDocument();
    expect(screen.getByText('field_b')).toBeInTheDocument();
    expect(
      screen.queryByLabelText('You do not have access to this data mart')
    ).not.toBeInTheDocument();
  });

  it('hides an inaccessible source entirely when nothing is selected from it', () => {
    const schema = buildSchema({
      blendedFields: [buildBlendedField({ name: 'b__field_a', originalFieldName: 'field_a' })],
      availableSources: [buildAvailableSource({ isAccessibleForReporting: false })],
    });

    renderPicker(schema, []);

    expect(screen.queryByText('Joined DM')).not.toBeInTheDocument();
    expect(screen.queryByText('field_a')).not.toBeInTheDocument();
  });

  it('renders an inaccessible source with destructive styling, an alert icon, and only its selected fields', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({ name: 'b__keep', originalFieldName: 'keep' }),
        buildBlendedField({ name: 'b__hide_me', originalFieldName: 'hide_me' }),
      ],
      availableSources: [buildAvailableSource({ isAccessibleForReporting: false })],
    });

    renderPicker(schema, ['b__keep']);

    expect(screen.getByLabelText('You do not have access to this data mart')).toBeInTheDocument();

    const trigger = screen.getByRole('button', { name: /Collapse Joined DM/ });
    const block = trigger.closest<HTMLElement>('.border-destructive');
    expect(block).not.toBeNull();
    expect(block!.className).toMatch(/border-destructive/);
    expect(block!.className).toMatch(/bg-destructive\/10/);

    const title = within(block!).getByText('Joined DM');
    expect(title.className).toMatch(/text-destructive/);

    expect(screen.getByText('keep')).toBeInTheDocument();
    expect(screen.queryByText('hide_me')).not.toBeInTheDocument();
  });

  it('Select all toggles only accessible fields and preserves already-selected inaccessible ones', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__yes',
          originalFieldName: 'yes',
          aliasPath: 'b',
          outputPrefix: 'b',
          targetAlias: 'b',
          sourceRelationshipId: 'rel-b',
          sourceDataMartId: 'dm-b',
        }),
        buildBlendedField({
          name: 'c__no_new',
          originalFieldName: 'no_new',
          aliasPath: 'c',
          outputPrefix: 'c',
          targetAlias: 'c',
          sourceRelationshipId: 'rel-c',
          sourceDataMartId: 'dm-c',
        }),
        buildBlendedField({
          name: 'c__keep',
          originalFieldName: 'keep',
          aliasPath: 'c',
          outputPrefix: 'c',
          targetAlias: 'c',
          sourceRelationshipId: 'rel-c',
          sourceDataMartId: 'dm-c',
        }),
      ],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'b',
          relationshipId: 'rel-b',
          dataMartId: 'dm-b',
          isAccessibleForReporting: true,
        }),
        buildAvailableSource({
          aliasPath: 'c',
          title: 'Locked DM',
          relationshipId: 'rel-c',
          dataMartId: 'dm-c',
          isAccessibleForReporting: false,
        }),
      ],
    });

    const { onChange } = renderPicker(schema, ['c__keep']);

    const masterCheckbox = screen.getByRole('checkbox', { name: 'Select all fields' });
    fireEvent.click(masterCheckbox);

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['native_one', 'b__yes', 'c__keep']));
    expect(next).not.toContain('c__no_new');
  });

  it('removes the inaccessible block from the DOM after the last selected field is unchecked', () => {
    const schema = buildSchema({
      blendedFields: [buildBlendedField({ name: 'b__only', originalFieldName: 'only' })],
      availableSources: [buildAvailableSource({ isAccessibleForReporting: false })],
    });

    const { rerender, onChange } = renderPicker(schema, ['b__only']);

    const fieldLabel = screen.getByText('only').closest('label');
    expect(fieldLabel).not.toBeNull();
    const fieldCheckbox = within(fieldLabel!).getByRole('checkbox');

    fireEvent.click(fieldCheckbox);
    expect(onChange).toHaveBeenCalled();
    const next = onChange.mock.calls.at(-1)?.[0] as string[];
    expect(next).not.toContain('b__only');

    rerender(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        value={next}
        onChange={() => {}}
      />
    );

    expect(screen.queryByText('Joined DM')).not.toBeInTheDocument();
    expect(screen.queryByText('only')).not.toBeInTheDocument();
  });
});

describe('ReportColumnPicker array native fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps a repeated parent selectable, omits its descendants, and leaves an ordinary scalar controllable', async () => {
    const outputConfig: OutputConfig = {
      filterConfig: [],
      sortConfig: [],
      limitConfig: null,
      aggregationConfig: [],
      dateTruncConfig: [],
      uniqueCountConfig: [],
    };
    const schema = buildSchema({
      nativeFields: [
        {
          name: 'items',
          type: 'STRING',
          mode: 'REPEATED',
          fields: [{ name: 'sku', type: 'STRING' }],
        },
        { name: 'title', type: 'STRING' },
      ] as unknown[],
    });

    const { onChange } = renderPicker(schema, ['title'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig,
      onOutputConfigChange: vi.fn(),
    });

    const itemsRow = screen
      .getByText('items')
      .closest<HTMLElement>('[data-slot="native-field-row"]')!;
    expect(within(itemsRow).getByRole('checkbox')).not.toHaveAttribute('aria-disabled');
    expect(within(itemsRow).queryByRole('button', { name: 'Add filter' })).not.toBeInTheDocument();
    expect(
      within(itemsRow).queryByRole('button', { name: /aggregation/i })
    ).not.toBeInTheDocument();
    expect(screen.queryByText('items.sku')).not.toBeInTheDocument();
    expect(screen.queryByText('sku')).not.toBeInTheDocument();

    fireEvent.click(within(itemsRow).getByRole('checkbox'));
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('items');

    const titleRow = screen.getByText('title').closest('label')!;
    expect(within(titleRow).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();
    expect(within(titleRow).getByRole('button', { name: /aggregation/i })).toBeInTheDocument();

    const openPicker = async (name: RegExp) => {
      const trigger = screen
        .getAllByRole('button', { name })
        .find(button => button.getAttribute('aria-haspopup') === 'listbox');
      fireEvent.click(trigger!);
      return screen.findByRole('listbox');
    };

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    let listbox = await openPicker(/Add filter/);
    expect(within(listbox).getByText('title')).toBeInTheDocument();
    expect(within(listbox).queryByText('items')).not.toBeInTheDocument();
    fireEvent.keyDown(listbox, { key: 'Escape' });

    listbox = await openPicker(/Add sort by/);
    expect(within(listbox).getByText('title')).toBeInTheDocument();
    expect(within(listbox).queryByText('items')).not.toBeInTheDocument();
    fireEvent.keyDown(listbox, { key: 'Escape' });

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    listbox = await openPicker(/Add aggregation/);
    expect(within(listbox).getByText('title')).toBeInTheDocument();
    expect(within(listbox).queryByText('items')).not.toBeInTheDocument();
  });

  it.each(['native', 'joined'])('keeps a selected %s array free of row output controls', source => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'items', type: 'STRING', mode: 'REPEATED' },
        { name: 'title', type: 'STRING' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'b__items',
          originalFieldName: 'joined_items',
          type: 'STRING',
          sourceFieldType: 'ARRAY<STRING>',
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

    const column = source === 'native' ? 'items' : 'b__items';
    renderPicker(schema, [column, 'title'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      onOutputConfigChange: vi.fn(),
      outputConfig: {
        filterConfig: [{ column, operator: 'is_blank' }],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
    });

    const itemsRow = screen
      .getByText(source === 'native' ? 'items' : 'joined_items')
      .closest<HTMLElement>(
        `[data-slot="${source === 'native' ? 'native' : 'blended'}-field-row"]`
      )!;
    expect(within(itemsRow).getByRole('checkbox')).toBeChecked();
    expect(within(itemsRow).getByRole('checkbox')).not.toBeDisabled();
    expect(within(itemsRow).queryByRole('button')).not.toBeInTheDocument();
    expect(
      within(itemsRow).queryByRole('button', { name: /aggregation/i })
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByText('title').closest('label')!).getByRole('button', {
        name: /aggregation/i,
      })
    ).toBeInTheDocument();
  });

  it('keeps a typed array parent selectable but does not expose its descendants', () => {
    const schema = buildSchema({
      nativeFields: [
        {
          name: 'items',
          type: 'ARRAY<STRUCT<sku STRING>>',
          fields: [{ name: 'sku', type: 'STRING' }],
        },
      ] as unknown[],
    });

    renderPicker(schema, [], {
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: vi.fn(),
    });

    const itemsRow = screen
      .getByText('items')
      .closest<HTMLElement>('[data-slot="native-field-row"]')!;
    expect(within(itemsRow).getByRole('checkbox')).not.toHaveAttribute('aria-disabled');
    expect(within(itemsRow).queryByRole('button', { name: 'Add filter' })).not.toBeInTheDocument();
    expect(screen.queryByText('items.sku')).not.toBeInTheDocument();
    expect(screen.queryByText('sku')).not.toBeInTheDocument();
  });

  it('uses a joined field’s source type when offering slices', async () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__items',
          originalFieldName: 'items',
          type: 'STRING',
          sourceFieldType: 'ARRAY<STRING>',
        }),
        buildBlendedField({ name: 'b__title', originalFieldName: 'title', type: 'STRING' }),
      ],
      availableSources: [buildAvailableSource()],
    });
    const { onChange } = renderPicker(schema, ['native_one', 'b__title'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: vi.fn(),
    });

    const itemsRow = screen
      .getByText('items')
      .closest<HTMLElement>('[data-slot="blended-field-row"]')!;
    expect(within(itemsRow).getByText('(JSON array · ARRAY<STRING>)')).toBeInTheDocument();
    const itemsCheckbox = within(itemsRow).getByRole('checkbox');
    expect(itemsCheckbox).not.toBeDisabled();
    fireEvent.click(itemsCheckbox);
    expect(onChange.mock.calls.at(-1)?.[0]).toContain('b__items');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    const trigger = screen
      .getAllByRole('button', { name: /Add slice/ })
      .find(button => button.getAttribute('aria-haspopup') === 'listbox');
    fireEvent.click(trigger!);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('title')).toBeInTheDocument();
    expect(within(listbox).queryByText('items')).not.toBeInTheDocument();
  });
});

describe('ReportColumnPicker joined source details', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps description wheel events inside a bounded scroll area', async () => {
    const onWheel = vi.fn();
    render(
      <div className='group/data-mart' onWheel={onWheel}>
        <FieldInfoTooltip
          text='A long field or Data Mart description.'
          dataMartHeader
          label='Customers'
        />
      </div>
    );

    fireEvent.focusIn(screen.getByRole('button', { name: 'Data Mart details for Customers' }));
    const tooltip = await screen.findByRole('tooltip');

    expect(tooltip).toHaveClass('max-w-xs', 'whitespace-pre-wrap');
    const scrollArea = tooltip.firstElementChild;
    expect(scrollArea).toHaveClass('max-h-64', 'overflow-y-auto');

    fireEvent.wheel(scrollArea!, { deltaY: 48 });
    expect(onWheel).not.toHaveBeenCalled();
  });

  it('builds a multi-hop join path from the same titles shown by the picker', async () => {
    const firstSource = buildAvailableSource({
      aliasPath: 'orders_tech',
      title: 'Orders native title',
      defaultAlias: 'Orders for reporting',
      relationshipId: 'rel-orders',
      dataMartId: 'dm-orders',
      depth: 1,
    });
    const secondSource = buildAvailableSource({
      aliasPath: 'orders_tech.items_tech',
      title: 'Line Items native title',
      description: 'Line item data mart description.',
      defaultAlias: 'Line Items for reporting',
      relationshipId: 'rel-items',
      dataMartId: 'dm-items',
      depth: 2,
    });
    const schema = buildSchema({
      nativeFields: [
        { name: 'native_one', type: 'STRING', description: 'Native field description.' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'orders_tech__items_tech__sku',
          sourceRelationshipId: 'rel-items',
          sourceDataMartId: 'dm-items',
          sourceDataMartTitle: 'Line Items native title',
          targetAlias: 'items_tech',
          originalFieldName: 'sku',
          description: 'SKU field description.',
          transitiveDepth: 2,
          aliasPath: secondSource.aliasPath,
          outputPrefix: secondSource.defaultAlias,
        }),
      ],
      availableSources: [firstSource, secondSource],
    });
    renderPicker(schema, []);

    const trigger = await screen.findByLabelText('Show join path for Line Items for reporting');
    const header = screen.getByRole('button', { name: 'Expand Line Items for reporting' });
    const headerRow = header.parentElement;
    expect(headerRow).toHaveClass('group/data-mart');
    expect(header).toHaveClass('flex-1');
    expect(header).not.toContainElement(trigger);
    expect(headerRow).toContainElement(trigger);
    expect(trigger).toHaveAttribute('type', 'button');
    expect(trigger).toHaveClass('h-6', 'w-6', 'items-center', 'justify-center');
    expect(header).not.toHaveClass('group');
    expect(trigger).toHaveClass('group-hover/data-mart:opacity-100');
    expect(trigger).toHaveClass('focus-visible:opacity-100');
    expect(trigger).toHaveClass('text-muted-foreground');
    expect(trigger).not.toHaveClass('text-muted-foreground/50');
    expect(trigger).not.toHaveClass('group-hover:opacity-100');

    const infoTrigger = screen.getByRole('button', {
      name: 'Data Mart details for Line Items for reporting',
    });
    const infoIcon = infoTrigger.querySelector('.lucide-info');
    expect(infoIcon).toHaveClass('size-3.5');
    expect(header).not.toContainElement(infoTrigger);
    expect(headerRow).toContainElement(infoTrigger);
    expect(infoTrigger).toHaveAttribute('type', 'button');
    expect(infoTrigger).toHaveClass('h-6', 'w-6', 'items-center', 'justify-center');
    expect(infoTrigger).toHaveClass('group-hover/data-mart:opacity-100');
    expect(infoTrigger).toHaveClass('focus-visible:opacity-100');
    expect(infoTrigger).toHaveClass('text-muted-foreground');
    expect(infoTrigger).not.toHaveClass('text-muted-foreground/50');
    expect(infoTrigger).not.toHaveClass('group-hover:opacity-100');
    expect(infoTrigger.nextElementSibling).toBe(trigger);

    fireEvent.click(header);
    for (const fieldName of ['native_one', 'sku']) {
      const row = screen.getByText(fieldName).closest('label');
      expect(row).toHaveClass('group/row');
      expect(row).not.toHaveClass('group');

      const fieldInfoTrigger = row
        ?.querySelector('.lucide-info')
        ?.closest('[data-slot="tooltip-trigger"]');
      expect(row?.querySelector('.ml-auto')).toContainElement(fieldInfoTrigger as HTMLElement);
      expect(fieldInfoTrigger).toHaveClass('h-6', 'w-6', 'items-center', 'justify-center');
      expect(fieldInfoTrigger).toHaveClass('group-hover/row:opacity-100');
      expect(fieldInfoTrigger).not.toHaveClass('group-hover:opacity-100');
    }

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    const tooltip = await screen.findByRole('tooltip');

    expect(tooltip).toHaveClass(
      'max-w-sm',
      'overflow-auto',
      'overscroll-contain',
      'whitespace-nowrap'
    );
    expect(tooltip).not.toHaveClass('max-w-64', 'overflow-y-auto');
    Object.defineProperties(tooltip, {
      clientHeight: { configurable: true, value: 40 },
      clientWidth: { configurable: true, value: 384 },
      scrollHeight: { configurable: true, value: 40 },
      scrollWidth: { configurable: true, value: 800 },
    });
    fireEvent.wheel(tooltip, { deltaX: 0, deltaY: 48 });
    expect(tooltip.scrollLeft).toBe(48);
    expect(tooltip).toHaveTextContent('Main Data Mart');
    expect(tooltip).not.toHaveTextContent('Default Data Mart');
    expect(tooltip).toHaveTextContent('Orders for reporting');
    expect(tooltip).toHaveTextContent('Line Items for reporting');
    expect(tooltip).not.toHaveTextContent('Orders native title');
    expect(tooltip).not.toHaveTextContent('Line Items native title');
    expect(tooltip).not.toHaveTextContent('orders_tech');
    expect(tooltip).not.toHaveTextContent('items_tech');
  });

  it('shows the effective join description in the join-path tooltip when the node has one', async () => {
    const source = buildAvailableSource({
      aliasPath: 'orders_tech',
      title: 'Orders',
      defaultAlias: 'Orders for reporting',
      relationshipId: 'rel-orders',
      dataMartId: 'dm-orders',
      depth: 1,
      joinDescription: 'Orders placed by this customer',
    });
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'orders_tech__revenue',
          sourceRelationshipId: 'rel-orders',
          sourceDataMartId: 'dm-orders',
          sourceDataMartTitle: 'Orders',
          targetAlias: 'orders_tech',
          originalFieldName: 'revenue',
          aliasPath: source.aliasPath,
          outputPrefix: source.defaultAlias,
        }),
      ],
      availableSources: [source],
    });
    renderPicker(schema, []);

    const trigger = await screen.findByLabelText('Show join path for Orders for reporting');
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    const tooltip = await screen.findByRole('tooltip');

    expect(tooltip).toHaveTextContent('Orders placed by this customer');
    // The description must wrap even though the path tree keeps the tooltip nowrap.
    expect(screen.getByText('Orders placed by this customer')).toHaveClass('whitespace-pre-wrap');
  });
});

describe('ReportColumnPicker unresolved columns', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lists selected columns missing from the schema in a Disconnected columns block', () => {
    const schema = buildSchema({
      blendedFields: [buildBlendedField({ name: 'page__pageGroup' })],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, ['native_one', 'page_hash__pageGroup', 'page_hash__pagePath']);

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('page_hash__pageGroup')).toBeInTheDocument();
    expect(within(block as HTMLElement).getByText('page_hash__pagePath')).toBeInTheDocument();
  });

  it('puts a column the analyst hid in its own block, not among the disconnected ones', () => {
    // Hidden and disconnected arrive here identically — every reporting list drops both — but
    // they are not the same fact: nothing is missing, so there is no schema to restore, and the
    // analyst who hid the column is the one who can show it again.
    const schema = buildSchema({ hiddenFieldNames: ['ROAS'] });

    renderPicker(schema, ['native_one', 'ROAS', 'old_column']);

    const hidden = screen.getByTestId('hidden-columns-title').closest('div[class*="border"]');
    expect(within(hidden as HTMLElement).getByText('ROAS')).toBeInTheDocument();

    const disconnected = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(within(disconnected as HTMLElement).getByText('old_column')).toBeInTheDocument();
    expect(within(disconnected as HTMLElement).queryByText('ROAS')).not.toBeInTheDocument();
  });

  it('shows no Disconnected block at all when every unresolved column is merely hidden', () => {
    const schema = buildSchema({ hiddenFieldNames: ['ROAS'] });

    renderPicker(schema, ['native_one', 'ROAS']);

    expect(screen.getByTestId('hidden-columns-title')).toBeInTheDocument();
    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
  });

  it('lets a hidden column be unchecked away, exactly like a disconnected one', () => {
    const schema = buildSchema({ hiddenFieldNames: ['ROAS'] });

    const { onChange } = renderPicker(schema, ['native_one', 'ROAS']);

    const row = screen.getByText('ROAS').closest('label');
    fireEvent.click(within(row!).getByRole('checkbox'));

    expect(onChange.mock.calls[0][0]).toEqual(['native_one']);
  });

  it('calls a column disconnected when the schema says nothing about hidden fields', () => {
    // An older cached blendable schema carries no such list. The column still does not resolve,
    // so the report is just as broken — it is only the explanation that goes back to the old one.
    const schema = buildSchema();

    renderPicker(schema, ['native_one', 'ROAS']);

    expect(screen.queryByTestId('hidden-columns-title')).not.toBeInTheDocument();
    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(within(block as HTMLElement).getByText('ROAS')).toBeInTheDocument();
  });

  it('removes an unresolved column from the report when its checkbox is unchecked', () => {
    const schema = buildSchema();

    const { onChange } = renderPicker(schema, ['native_one', 'gone__field']);

    const row = screen.getByText('gone__field').closest('label');
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole('checkbox'));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual(['native_one']);
  });

  it('does not render the block when every selected column resolves against the schema', () => {
    const schema = buildSchema({
      blendedFields: [buildBlendedField({ name: 'b__some_field' })],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, ['native_one', 'b__some_field']);

    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
  });

  it('treats hidden-for-reporting nested native fields as disconnected', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'native_one', type: 'STRING' },
        {
          name: 'user',
          type: 'RECORD',
          fields: [
            { name: 'email', type: 'STRING' },
            { name: 'secret_child', type: 'STRING', isHiddenForReporting: true },
          ],
        },
      ] as unknown[],
    });

    renderPicker(schema, ['native_one', 'user.email', 'user.secret_child']);

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('user.secret_child')).toBeInTheDocument();
    expect(within(block as HTMLElement).queryByText('user.email')).not.toBeInTheDocument();
    expect(screen.getAllByText('user.secret_child')).toHaveLength(1);
  });

  it('treats DISCONNECTED native fields as disconnected columns', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'native_one', type: 'STRING' },
        { name: 'legacy', type: 'STRING', status: 'DISCONNECTED' },
      ] as unknown[],
    });

    renderPicker(schema, ['native_one', 'legacy']);

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('legacy')).toBeInTheDocument();
    expect(screen.getAllByText('legacy')).toHaveLength(1);
  });

  it('treats blended fields hidden in the joined data marts setup as disconnected', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__hidden_field',
          originalFieldName: 'hidden_field',
          isHidden: true,
        }),
        buildBlendedField({ name: 'b__visible_field', originalFieldName: 'visible_field' }),
      ],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, ['native_one', 'b__hidden_field', 'b__visible_field']);

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('b__hidden_field')).toBeInTheDocument();
    expect(within(block as HTMLElement).queryByText('b__visible_field')).not.toBeInTheDocument();
  });

  it('does not treat excluded-source blended fields as unresolved', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'c__excluded_field',
          originalFieldName: 'excluded_field',
          aliasPath: 'c',
          targetAlias: 'c',
          sourceRelationshipId: 'rel-c',
          sourceDataMartId: 'dm-c',
        }),
      ],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'c',
          relationshipId: 'rel-c',
          dataMartId: 'dm-c',
          isIncluded: false,
        }),
      ],
    });

    renderPicker(schema, ['native_one', 'c__excluded_field']);

    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
  });

  // The badge and the sort row answer to the backend, not to the sort menu: an excluded source's
  // fields are never offered, but a stored sort on a selected one still resolves and runs.
  it('does not flag a sort on a selected column of an EXCLUDED source as disconnected', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'c__excluded_field',
          originalFieldName: 'excluded_field',
          aliasPath: 'c',
          targetAlias: 'c',
          sourceRelationshipId: 'rel-c',
          sourceDataMartId: 'dm-c',
        }),
      ],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'c',
          relationshipId: 'rel-c',
          dataMartId: 'dm-c',
          isIncluded: false,
        }),
      ],
    });

    renderPicker(schema, ['native_one', 'c__excluded_field'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [{ column: 'c__excluded_field', direction: 'asc' }],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Output controls count')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    expect(screen.getByText('c__excluded_field')).not.toHaveClass('line-through');
    expect(screen.queryByLabelText('Column not found in schema')).not.toBeInTheDocument();
  });

  it('shows a filter-only reference to a missing column as a disconnected row with its filter', () => {
    const schema = buildSchema();
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [{ column: 'ghost__col', operator: 'eq', value: 'x' }] as never,
          sortConfig: [],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={() => {}}
      />,
      { wrapper }
    );

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');
    const row = within(block as HTMLElement)
      .getByText('ghost__col')
      .closest('label');
    expect(row).not.toBeNull();
    const checkbox = within(row as HTMLElement).getByRole('checkbox');
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeDisabled();
    expect(
      within(row as HTMLElement).getByRole('button', { name: 'Manage filters and slices' })
    ).toBeInTheDocument();
  });

  it('keeps a sort-only reference out of disconnected columns and removable in output settings', () => {
    const schema = buildSchema();
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const onOutputConfigChange = vi.fn();

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [],
          sortConfig: [{ column: 'ghost__sort', direction: 'asc' }],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={onOutputConfigChange}
      />,
      { wrapper }
    );

    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    expect(screen.getByText('ghost__sort')).toBeInTheDocument();
    expect(screen.getByLabelText('Column not found in schema')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove sort' }));

    expect(onOutputConfigChange).toHaveBeenCalledWith({
      filterConfig: [],
      sortConfig: [],
      limitConfig: null,
      aggregationConfig: [],
      dateTruncConfig: [],
      uniqueCountConfig: [],
    });
  });

  it('flags filters on hidden blended fields as disconnected but not filters on known columns', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__hidden_field',
          originalFieldName: 'hidden_field',
          isHidden: true,
        }),
      ],
      availableSources: [buildAvailableSource()],
    });
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [
            { column: 'b__hidden_field', operator: 'eq', value: 'x' },
            { column: 'native_one', operator: 'eq', value: 'y' },
          ] as never,
          sortConfig: [],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={() => {}}
      />,
      { wrapper }
    );

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('b__hidden_field')).toBeInTheDocument();
    expect(within(block as HTMLElement).queryByText('native_one')).not.toBeInTheDocument();
  });

  it('flags pre-join slices on hidden joined fields as disconnected with the slice removable', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__hidden_field',
          originalFieldName: 'hidden_field',
          isHidden: true,
        }),
        buildBlendedField({ name: 'b__visible_field', originalFieldName: 'visible_field' }),
      ],
      availableSources: [buildAvailableSource()],
    });
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one', 'b__visible_field']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [
            {
              column: 'b__hidden_field',
              operator: 'eq',
              value: 'x',
              placement: 'pre-join',
            },
            {
              column: 'b__visible_field',
              operator: 'eq',
              value: 'y',
              placement: 'pre-join',
            },
          ],
          sortConfig: [],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={() => {}}
      />,
      { wrapper }
    );

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    const row = within(block as HTMLElement)
      .getByText('b__hidden_field')
      .closest('label');
    expect(row).not.toBeNull();
    const checkbox = within(row as HTMLElement).getByRole('checkbox');
    expect(checkbox).not.toBeChecked();
    expect(checkbox).toBeDisabled();
    expect(
      within(row as HTMLElement).getByRole('button', { name: 'Manage filters and slices' })
    ).toBeInTheDocument();
    expect(within(block as HTMLElement).queryByText('b__visible_field')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('2');
  });

  it('puts a slice on a hidden joined field in the amber block, where save and run already put it', () => {
    // Same fixture as above plus the one fact the schema now carries: the joined field was hidden,
    // not lost. Save and run answer "Hidden columns … ask your analyst to show them in reports
    // again", so the editor must not be telling the reader to have the schema restored.
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__hidden_field',
          originalFieldName: 'hidden_field',
          isHidden: true,
        }),
      ],
      availableSources: [buildAvailableSource()],
      hiddenFieldNames: ['b__hidden_field'],
    });
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [
            {
              column: 'b__hidden_field',
              operator: 'eq',
              value: 'x',
              placement: 'pre-join',
            },
          ],
          sortConfig: [],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={() => {}}
      />,
      { wrapper }
    );

    const hidden = screen.getByTestId('hidden-columns-title').closest('div[class*="border"]');
    expect(within(hidden as HTMLElement).getByText('b__hidden_field')).toBeInTheDocument();
    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
  });

  // A slice filters the joined rows before the join. A joined row field has a value there, so its
  // slice resolves. A joined metric has none, and an unavailable field is refused by name: the
  // backend answers JOINED_CALCULATED_FIELD_UNSUPPORTED for both, so both show as disconnected.
  it('flags a pre-join slice on a joined metric or an unavailable field as disconnected', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__margin',
          originalFieldName: 'margin',
          type: 'FLOAT',
          isCalculated: true,
          calculated: { level: 'metric' },
        }),
        buildBlendedField({
          name: 'b__legacy',
          originalFieldName: 'legacy',
          type: 'FLOAT',
          isCalculated: true,
        }),
        buildBlendedField({
          name: 'b__margin_row',
          originalFieldName: 'margin_row',
          type: 'FLOAT',
          isCalculated: true,
          calculated: { level: 'column' },
        }),
        buildBlendedField({ name: 'b__visible_field', originalFieldName: 'visible_field' }),
      ],
      availableSources: [buildAvailableSource()],
    });
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        value={['native_one', 'b__visible_field']}
        onChange={() => {}}
        outputConfig={{
          filterConfig: [
            { column: 'b__margin', operator: 'eq', value: 'x', placement: 'pre-join' },
            { column: 'b__legacy', operator: 'eq', value: 'x', placement: 'pre-join' },
            { column: 'b__margin_row', operator: 'eq', value: 'x', placement: 'pre-join' },
            { column: 'b__visible_field', operator: 'eq', value: 'y', placement: 'pre-join' },
          ],
          sortConfig: [],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        }}
        onOutputConfigChange={() => {}}
      />,
      { wrapper }
    );

    const block = screen.getByText('Disconnected columns').closest('div[class*="border"]');
    expect(block).not.toBeNull();
    expect(within(block as HTMLElement).getByText('b__margin')).toBeInTheDocument();
    expect(within(block as HTMLElement).getByText('b__legacy')).toBeInTheDocument();
    // The joined row field and the ordinary joined field still resolve, so the exclusion is the
    // metric and the unavailable field, not the whole joined source.
    expect(within(block as HTMLElement).queryByText('b__margin_row')).not.toBeInTheDocument();
    expect(within(block as HTMLElement).queryByText('b__visible_field')).not.toBeInTheDocument();
  });

  it('shows a neutral output controls count when all controls resolve', () => {
    const schema = buildSchema();

    renderPicker(schema, ['native_one'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [{ column: 'native_one', operator: 'eq', value: 'ok' }] as never,
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    expect(screen.getByLabelText('Output controls count')).toHaveTextContent('1');
    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();
  });

  it('does not mark output controls on inaccessible but known blended fields as disconnected', () => {
    const schema = buildSchema({
      blendedFields: [buildBlendedField({ name: 'b__field', originalFieldName: 'field' })],
      availableSources: [buildAvailableSource({ isAccessibleForReporting: false })],
    });

    renderPicker(schema, ['native_one'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [
          { column: 'b__field', operator: 'eq', value: 'x' },
          { column: 'b__field', operator: 'eq', value: 'y', placement: 'pre-join' },
        ],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    expect(screen.getByLabelText('Output controls count')).toHaveTextContent('2');
    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
  });

  it('counts unresolved columns in both selected and total', () => {
    const schema = buildSchema();
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], schema);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const onCountChange = vi.fn();
    render(
      <ReportColumnPicker
        dataMartId={DATA_MART_ID}
        dataMartTitle='Main Data Mart'
        value={['native_one', 'gone__field']}
        onChange={() => {}}
        onCountChange={onCountChange}
      />,
      { wrapper }
    );

    expect(onCountChange).toHaveBeenLastCalledWith({ selected: 2, total: 2 });
  });
});

describe('ReportColumnPicker aggregation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const aggSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'native_one', type: 'STRING' },
        { name: 'revenue', type: 'INTEGER' },
        { name: 'ordered_at', type: 'TIMESTAMP' },
      ] as unknown[],
    });

  it('AGG button badge counts aggregation + date-trunc rules', () => {
    renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [{ column: 'native_one', operator: 'eq', value: 'x' }] as never,
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [
          { column: 'revenue', function: 'SUM' },
          { column: 'revenue', function: 'AVG' },
        ],
        dateTruncConfig: [{ column: 'ordered_at', unit: 'MONTH' }],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    // AGG badge = 2 aggregations + 1 date-trunc = 3.
    expect(screen.getByLabelText('Aggregations count')).toHaveTextContent('3');
    // Output controls badge counts only the filter (1), NOT aggregation.
    expect(screen.getByLabelText('Output controls count')).toHaveTextContent('1');
  });

  it('opens the AGG panel (with aggregation controls) on click; neither panel has a row-count toggle', () => {
    renderPicker(aggSchema(), ['native_one', 'revenue'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    // Output controls panel: no row-count toggle.
    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    expect(screen.queryByLabelText('Add a Row Count metric')).not.toBeInTheDocument();

    // AGG panel: no row-count toggle (Row Count is never added to reports).
    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    expect(screen.queryByLabelText('Add a Row Count metric')).not.toBeInTheDocument();
  });

  it('scopes every configured-control edit icon to its own row hover', () => {
    renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [{ column: 'native_one', operator: 'eq', value: 'x' }],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [{ column: 'revenue', function: 'SUM' }],
        dateTruncConfig: [{ column: 'ordered_at', unit: 'MONTH' }],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const expectOwnRowHover = (accessibleName: string) => {
      const editButton = screen.getByRole('button', { name: accessibleName });
      expect(editButton).toHaveClass('group-hover/control-row:opacity-100');
      expect(editButton).not.toHaveClass('group-hover:opacity-100');

      const row = editButton.closest('div.rounded');
      expect(row).toHaveClass('group/control-row');
      expect(row).not.toHaveClass('group');
    };

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    expectOwnRowHover('Edit filter');

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    expectOwnRowHover('Edit aggregation');
    expectOwnRowHover('Edit date bucket');
  });

  it('shows a per-row AGG icon on a selected aggregatable field, hidden on an unselected one', () => {
    renderPicker(aggSchema(), ['revenue'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const selectedRow = screen.getByText('revenue').closest('label') as HTMLElement;
    expect(
      within(selectedRow).getByRole('button', { name: 'Add aggregation' })
    ).toBeInTheDocument();

    // ordered_at is NOT selected → no AGG icon on its row.
    const unselectedRow = screen.getByText('ordered_at').closest('label') as HTMLElement;
    expect(
      within(unselectedRow).queryByRole('button', { name: /aggregation/i })
    ).not.toBeInTheDocument();
  });

  describe('unchecking a column prunes the rules set on it', () => {
    const configured = (): OutputConfig => ({
      filterConfig: [{ column: 'revenue', operator: 'gt', value: 0 }] as never,
      sortConfig: [
        { column: 'revenue', direction: 'desc' },
        { column: 'native_one', direction: 'asc' },
      ],
      limitConfig: null,
      aggregationConfig: [
        { column: 'revenue', function: 'SUM' },
        { column: 'native_one', function: 'COUNT' },
      ],
      dateTruncConfig: [{ column: 'ordered_at', unit: 'MONTH' }],
      uniqueCountConfig: [],
    });

    it('drops the aggregation and the sort on the unchecked row, keeps its filter, as a user edit', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: configured(),
        onOutputConfigChange,
      });

      const row = screen.getByText('revenue').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onChange).toHaveBeenCalledWith(['native_one', 'ordered_at']);
      expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
      // The second argument is absent: this is the user's own edit, and the form must dirty.
      expect(onOutputConfigChange.mock.calls[0]).toHaveLength(1);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...configured(),
        // COUNT on native_one still groups the report, so the sort on revenue cannot resolve.
        sortConfig: [{ column: 'native_one', direction: 'asc' }],
        aggregationConfig: [{ column: 'native_one', function: 'COUNT' }],
      });
    });

    it('drops the date bucket on the unchecked row', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: configured(),
        onOutputConfigChange,
      });

      const row = screen.getByText('ordered_at').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({ ...configured(), dateTruncConfig: [] });
    });

    it('keeps the sort on the unchecked row once nothing groups the report any more', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(aggSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...configured(),
          aggregationConfig: [{ column: 'revenue', function: 'SUM' }],
          dateTruncConfig: [],
        },
        onOutputConfigChange,
      });

      const row = screen.getByText('revenue').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...configured(),
        aggregationConfig: [],
        dateTruncConfig: [],
      });
    });

    it('prunes for every row "Select all" unchecks, in one change', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: configured(),
        onOutputConfigChange,
      });

      fireEvent.click(screen.getByRole('checkbox', { name: 'Deselect all fields' }));

      expect(onChange).toHaveBeenCalledWith([]);
      expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...configured(),
        // Nothing groups the report any more, so the sorts stay valid on the plain projection.
        aggregationConfig: [],
        dateTruncConfig: [],
      });
    });

    it('does not touch the output config when the unchecked row carries no rule', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(aggSchema(), ['native_one', 'revenue', 'ordered_at'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...configured(), dateTruncConfig: [] },
        onOutputConfigChange,
      });

      const row = screen.getByText('ordered_at').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).not.toHaveBeenCalled();
    });

    it('drops the aggregation and the sort on an unchecked row-level calculated field', () => {
      const schema = buildSchema({
        nativeFields: [
          { name: 'native_one', type: 'STRING' },
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'clicks_x2',
            type: 'INTEGER',
            calculated: { formula: '{{ref field="clicks"}} * 2', level: 'column' },
          },
        ] as unknown[],
      });
      const onOutputConfigChange = vi.fn();
      renderPicker(schema, ['native_one', 'clicks_x2'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          filterConfig: [],
          sortConfig: [{ column: 'clicks_x2', direction: 'asc' }],
          limitConfig: null,
          aggregationConfig: [{ column: 'clicks_x2', function: 'SUM' }],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        },
        onOutputConfigChange,
      });

      const row = screen.getByText('clicks_x2').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      });
    });

    // A HAVING rule is a condition on SUM(revenue), not on revenue: once the aggregation goes the
    // backend refuses the orphaned pair, while the row filter holds whether or not the column is
    // printed.
    it('drops the HAVING filter with the aggregation it filters, keeps the row filter', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(aggSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...configured(),
          filterConfig: [
            { column: 'revenue', operator: 'gt', value: 0 },
            { column: 'revenue', operator: 'gt', value: 100, function: 'SUM' },
          ],
          sortConfig: [],
          dateTruncConfig: [],
        },
        onOutputConfigChange,
      });

      const row = screen.getByText('revenue').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...configured(),
        filterConfig: [{ column: 'revenue', operator: 'gt', value: 0 }],
        sortConfig: [],
        aggregationConfig: [{ column: 'native_one', function: 'COUNT' }],
        dateTruncConfig: [],
      });
    });

    // A disconnected row: the column is gone from the schema, so its sort can never resolve and
    // goes with the uncheck even though the plain report would keep a sort on a live column.
    it('drops the sort on an unchecked disconnected column of a plain report', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(aggSchema(), ['native_one', 'ghost'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          filterConfig: [],
          sortConfig: [
            { column: 'ghost', direction: 'asc' },
            { column: 'native_one', direction: 'asc' },
          ],
          limitConfig: null,
          aggregationConfig: [],
          dateTruncConfig: [],
          uniqueCountConfig: [],
        },
        onOutputConfigChange,
      });

      const row = screen.getByText('ghost').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onChange).toHaveBeenCalledWith(['native_one']);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        filterConfig: [],
        sortConfig: [{ column: 'native_one', direction: 'asc' }],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      });
    });
  });

  // An ungrouped report with an explicit selection orders by ANY column of the schema, exactly
  // like a filter — the flat builders resolve ORDER BY against the source row. The exception
  // renders as a name the query does not have: a calculated field is a SELECT alias planned only
  // when selected. The moment the report groups, ORDER BY resolves through the printed columns
  // only, and the sort goes with the edit that grouped it.
  // A rule that was orphaned before the edit is not the edit's to remove: it stays struck through
  // in the Sort section for the user, whatever unrelated click follows.
  it('leaves a stale sort on a missing column alone when another column is checked', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(aggSchema(), ['native_one'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [{ column: 'ghost', direction: 'asc' }],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange,
    });

    const row = screen.getByText('revenue').closest('label') as HTMLElement;
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onChange).toHaveBeenCalledWith(['native_one', 'revenue']);
    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  describe('a sort on an unselected column', () => {
    const flatSchema = () =>
      buildSchema({
        nativeFields: [
          { name: 'native_one', type: 'STRING' },
          { name: 'revenue', type: 'INTEGER' },
          { name: 'country', type: 'STRING' },
          {
            name: 'doubled_revenue',
            type: 'INTEGER',
            calculated: { formula: 'revenue * 2', level: 'column' },
          },
          {
            name: 'ctr',
            type: 'INTEGER',
            calculated: { formula: 'SUM(revenue) / COUNT(*)', level: 'metric' },
          },
        ] as unknown[],
      });

    const sortedByCountry = (): OutputConfig => ({
      filterConfig: [],
      sortConfig: [
        { column: 'country', direction: 'asc' },
        { column: 'revenue', direction: 'desc' },
      ],
      limitConfig: null,
      aggregationConfig: [],
      dateTruncConfig: [],
      uniqueCountConfig: [],
    });

    const openSortPicker = () => {
      const trigger = screen
        .getAllByRole('button', { name: /Add sort by/ })
        .find(b => b.getAttribute('aria-haspopup') === 'listbox');
      fireEvent.click(trigger!);
    };

    it('is offered for a native column but not for a row-level calculated field', async () => {
      renderPicker(flatSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...sortedByCountry(), sortConfig: [] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      openSortPicker();

      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).getByText('country')).toBeInTheDocument();
      expect(within(listbox).getByText('revenue')).toBeInTheDocument();
      expect(within(listbox).queryByText('doubled_revenue')).not.toBeInTheDocument();
    });

    it('is not flagged as disconnected while nothing groups the report', () => {
      renderPicker(flatSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: sortedByCountry(),
        onOutputConfigChange: vi.fn(),
      });

      expect(
        screen.queryByLabelText('Output controls with unresolved columns')
      ).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      expect(screen.queryByLabelText('Column not found in schema')).not.toBeInTheDocument();
    });

    // The twin of the deselect pruning: the aggregation is what retracts the sort, so it goes
    // with the same edit instead of staying behind as a rule the badge flags and the save refuses.
    it('goes with the aggregation that makes the report group, as the same user edit', async () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(flatSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: sortedByCountry(),
        onOutputConfigChange,
      });

      // `revenue` also qualifies for the auto-collapse ghost here, which renders under its own
      // label.
      const revenueRow = screen.getByText('revenue').closest('label') as HTMLElement;
      fireEvent.click(within(revenueRow).getByRole('button', { name: /aggregation/i }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'SUM' }));
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

      expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
      // No second argument: the user's own edit, and the form must dirty.
      expect(onOutputConfigChange.mock.calls[0]).toHaveLength(1);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...sortedByCountry(),
        aggregationConfig: [{ column: 'revenue', function: 'SUM' }],
        sortConfig: [{ column: 'revenue', direction: 'desc' }],
      });
    });

    it('goes when an aggregate-level calculated field is checked, which groups the report on its own', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(flatSchema(), ['native_one', 'revenue'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: sortedByCountry(),
        onOutputConfigChange,
      });

      const row = screen.getByText('ctr').closest<HTMLElement>('[data-slot="native-field-row"]')!;
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onChange).toHaveBeenCalledWith(['native_one', 'revenue', 'ctr']);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...sortedByCountry(),
        sortConfig: [{ column: 'revenue', direction: 'desc' }],
      });
    });
  });

  it('materializes columnConfig to the explicit selection when an aggregation is applied while columns are implicit (null = all)', async () => {
    const { onChange } = renderPicker(aggSchema(), null, {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    // Apply SUM on the numeric `revenue` field via its per-row Σ.
    const revenueRow = screen.getByText('revenue').closest('label') as HTMLElement;
    fireEvent.click(within(revenueRow).getByRole('button', { name: 'Add aggregation' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'SUM' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    // Backend rejects a null columnConfig with aggregations → the picker materializes the
    // implicit "all selected" to the explicit native column list so the report stays saveable.
    expect(onChange).toHaveBeenCalledWith(['native_one', 'revenue', 'ordered_at']);
  });

  it('emits columnConfig in the picker DISPLAY order, not the order fields were toggled on', () => {
    // Schema/display order is native_one, revenue, ordered_at. Start with an out-of-order
    // selection and toggle one more on — the emitted config must be re-sorted to display order.
    const { onChange } = renderPicker(aggSchema(), ['revenue', 'native_one'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
    });

    const row = screen.getByText('ordered_at').closest('label') as HTMLElement;
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onChange).toHaveBeenLastCalledWith(['native_one', 'revenue', 'ordered_at']);
  });

  it('hides the per-row AGG icon when the field has an empty allowed-aggregation set', () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'locked', type: 'INTEGER', allowedAggregations: [] }] as unknown[],
    });

    renderPicker(schema, ['locked'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('locked').closest('label') as HTMLElement;
    expect(within(row).queryByRole('button', { name: /aggregation/i })).not.toBeInTheDocument();
  });

  it('renders AGG button before Output Controls button in DOM order', () => {
    renderPicker(aggSchema(), ['native_one', 'revenue'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const aggBtn = screen.getByRole('button', { name: 'Aggregations' });
    const outputBtn = screen.getByRole('button', { name: 'Output controls' });
    expect(
      aggBtn.compareDocumentPosition(outputBtn) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('applies blue class to Sigma icon when aggregations are present; no AGG text label', () => {
    renderPicker(aggSchema(), ['native_one', 'revenue'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [{ column: 'revenue', function: 'SUM' }],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const aggBtn = screen.getByRole('button', { name: 'Aggregations' });
    // Sigma svg has text-blue-500 when active.
    const sigmaIcon = aggBtn.querySelector('svg');
    expect(sigmaIcon).not.toBeNull();
    expect(sigmaIcon!.getAttribute('class')).toMatch(/text-blue-500/);
    // The "AGG" text label is gone.
    expect(
      Array.from(aggBtn.querySelectorAll('span')).find(el => el.textContent === 'AGG')
    ).toBeUndefined();
    // Badge count is visible.
    expect(screen.getByLabelText('Aggregations count')).toBeInTheDocument();
  });
});

/**
 * The Unique Count row container. Not `closest('label')`: the row only wraps its checkbox in a
 * label when it has no note — a note replaces the plain text with a focusable tooltip trigger,
 * which a label may not own alongside the checkbox.
 */
function uniqueCountRowOf(label: string): HTMLElement {
  return screen.getByText(label).closest('[data-slot="unique-count-row"]')!;
}

/**
 * A JOINED source's Unique Count row, addressed through its group. Every row reads a bare
 * `Unique Count` — the group header already names the source — so the label alone no longer tells
 * the main Data Mart's row from a joined one.
 */
function queryJoinedUniqueCountRowOf(groupAlias: string): HTMLElement | null {
  const header = screen.queryByRole('button', {
    name: new RegExp(`^(Collapse|Expand) ${groupAlias}$`),
  });
  return (
    header?.parentElement?.parentElement?.querySelector('[data-slot="unique-count-row"]') ?? null
  );
}

function joinedUniqueCountRowOf(groupAlias: string): HTMLElement {
  return queryJoinedUniqueCountRowOf(groupAlias)!;
}

/** The joined row's checkbox — `getByRole` scoped to the row, since the name is no longer unique. */
function joinedUniqueCountCheckboxOf(groupAlias: string): HTMLElement {
  return within(joinedUniqueCountRowOf(groupAlias)).getByRole('checkbox');
}

/**
 * A configured output control shown in the Output controls dropdown, addressed by its column
 * label — which the picker row now shares verbatim, so plain `getByText` matches both.
 */
function outputControlChipOf(label: string): HTMLElement {
  return screen.getAllByText(label).find(node => !node.closest('[data-slot="unique-count-row"]'))!;
}

/**
 * The main mart's single unavailable hint. One message for every cause on purpose — see
 * MAIN_UNIQUE_COUNT_AVAILABILITY_VALUES.
 */
const MAIN_UNAVAILABLE_HINT =
  "No Primary Key is available for reporting in this Data Mart, so unique values can't be counted.\nReach your analyst to handle it";

/**
 * A JOINED source is diagnosed on the backend from the raw schema, so it still names the cause —
 * and, since the row's own label no longer does, it names the Data Mart whose key has to be fixed.
 */
const JOINED_NO_PK_HINT = 'Primary Key is not set for Orders.\nReach your analyst to handle it';

/**
 * A hint carries a line break between its cause and its call to action, and every text query
 * collapses whitespace — so it is matched against the raw text of a leaf node instead.
 */
const hintNode =
  (hint: string) =>
  (_content: string, element: Element | null): boolean =>
    element?.textContent === hint && element.children.length === 0;

describe('ReportColumnPicker Unique Count virtual row', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const pkSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'id', type: 'INTEGER', isPrimaryKey: true },
        { name: 'name', type: 'STRING' },
      ] as unknown[],
    });

  const noPkSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'col_a', type: 'STRING' },
        { name: 'col_b', type: 'INTEGER' },
      ] as unknown[],
    });

  const baseOutputConfig: OutputConfig = {
    filterConfig: [],
    sortConfig: [],
    limitConfig: null,
    aggregationConfig: [],
    dateTruncConfig: [],
    uniqueCountConfig: [],
  };

  it('renders the Unique Count row when the schema has a PK field and outputControlsAvailable', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByText('Unique Count')).toBeInTheDocument();
  });

  it('renders the Unique Count label in the same monospace font as the native field rows', () => {
    // The native field rows (e.g. `field.name`) render in font-mono; the virtual
    // Unique Count row must not visually diverge from them (#6733.4 font fix).
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByText('Unique Count').className).toMatch(/font-mono/);
  });

  // Hidden would remove the only signal that explains WHY the metric is missing — the person
  // editing a report is rarely the one who can set a primary key.
  it('renders the Unique Count row DISABLED with a hint when the schema has no PK field', () => {
    renderPicker(noPkSchema(), ['col_a', 'col_b'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const row = uniqueCountRowOf('Unique Count');
    const checkbox = within(row).getByRole('checkbox');
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    expect(checkbox).not.toBeDisabled();
    expect(screen.getByText(hintNode(MAIN_UNAVAILABLE_HINT))).toBeInTheDocument();
  });

  // `aria-disabled` keeps the control focusable, which is why it was chosen — but @owox/ui's
  // Checkbox styles only the real `disabled` attribute, so on its own the row looks fully active
  // and a sighted user gets a dead control with no explanation. Both halves must hold.
  it('renders the disabled row with the design system’s non-interactive styling', () => {
    renderPicker(noPkSchema(), ['col_a', 'col_b'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const checkbox = screen.getByRole('checkbox', { name: 'Unique Count' });
    // The bare utilities, not the `disabled:` variants the ui-kit Checkbox always carries — those
    // never apply without the attribute this row must not use.
    expect(checkbox.classList.contains('opacity-50')).toBe(true);
    expect(checkbox.classList.contains('cursor-not-allowed')).toBe(true);
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    expect(checkbox).not.toBeDisabled();
  });

  it('leaves an available row visually interactive', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const checkbox = screen.getByRole('checkbox', { name: 'Unique Count' });
    expect(checkbox.classList.contains('opacity-50')).toBe(false);
    expect(checkbox.classList.contains('cursor-not-allowed')).toBe(false);
  });

  // The hint is the DESCRIPTION, never part of the name: inside the <label> it would be announced
  // once as the name and again as the description.
  it('names the disabled main row and describes it with the hint, without mixing the two', () => {
    renderPicker(noPkSchema(), ['col_a'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const checkbox = screen.getByRole('checkbox', { name: 'Unique Count' });
    expect(checkbox).toHaveAccessibleName('Unique Count');
    expect(checkbox).toHaveAccessibleDescription(MAIN_UNAVAILABLE_HINT);
  });

  // The assertions above resolve against the always-present sr-only description, so they would
  // still pass if the tooltip never rendered. These two pin the tooltip itself — on hover, and
  // on keyboard focus, which is the path a sighted keyboard-only user has.
  it('opens the hint tooltip on hover', async () => {
    renderPicker(noPkSchema(), ['col_a'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const trigger = screen.getByRole('button', { name: 'Unique Count' });
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip.textContent).toBe(MAIN_UNAVAILABLE_HINT);
  });

  it('opens the hint tooltip on keyboard focus, and the trigger is reachable by Tab', async () => {
    renderPicker(noPkSchema(), ['col_a'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const trigger = screen.getByRole('button', { name: 'Unique Count' });
    // A native button: in the tab order without a tabindex of its own, and not `disabled`.
    expect(trigger).not.toBeDisabled();
    expect(trigger).not.toHaveAttribute('tabindex', '-1');

    fireEvent.focusIn(trigger);

    expect((await screen.findByRole('tooltip')).textContent).toBe(MAIN_UNAVAILABLE_HINT);
  });

  it('does not toggle the main Unique Count row while it is disabled', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(noPkSchema(), ['col_a'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    const row = uniqueCountRowOf('Unique Count');
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // The main mart is governed by getReportablePrimaryKeyFields, which KEEPS a nested key — the backend
  // emits COUNT(DISTINCT user.id) for this mart today. (A joined source is governed by
  // collectPrimaryKeyRowIdentity, which rejects nested; the two rules must not be swapped.)
  const nestedPkSchema = () =>
    buildSchema({
      nativeFields: [
        {
          name: 'user',
          type: 'RECORD',
          fields: [{ name: 'id', type: 'STRING', isPrimaryKey: true }],
        },
      ] as unknown[],
    });

  it('keeps the Unique Count row ENABLED for a nested primary key', () => {
    renderPicker(nestedPkSchema(), ['user.id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const checkbox = screen.getByRole('checkbox', { name: 'Unique Count' });
    expect(checkbox).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByText(/doesn't support the nested Primary Key/)).not.toBeInTheDocument();
  });

  it('toggles on for a nested primary key', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(nestedPkSchema(), ['user.id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Unique Count' }));

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] })
    );
  });

  // Silent-data-loss guard: pruning on open must not touch a saved config whose metric still runs.
  it('does not prune a saved main Unique Count on a nested-primary-key mart', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(nestedPkSchema(), ['user.id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // getReportablePrimaryKeyFields prunes a hidden key, so the backend finds none and 400s on save —
  // offering the control would ship one the backend rejects.
  it('disables the row when the only primary key is hidden for reporting', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'id', type: 'INTEGER', isPrimaryKey: true, isHiddenForReporting: true },
        { name: 'name', type: 'STRING' },
      ] as unknown[],
    });

    renderPicker(schema, ['name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByRole('checkbox', { name: 'Unique Count' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByText(hintNode(MAIN_UNAVAILABLE_HINT))).toBeInTheDocument();
  });

  // The three ways the main mart can withhold the metric must read the SAME, because the client
  // cannot tell them apart: `BlendableSchemaDto.nativeFields` arrives with hidden top-level fields
  // already stripped, so a hidden key looks exactly like no key at all. Naming a cause here used to
  // produce "Primary Key is not set" for a hidden top-level key and "…is disconnected" for a hidden
  // NESTED one — two different wrong explanations of one cause.
  it.each([
    [
      'a key hidden at the top level, as the payload actually arrives (backend already stripped it)',
      [{ name: 'name', type: 'STRING' }],
    ],
    [
      'a key hidden inside a nested record, which survives that stripping',
      [
        {
          name: 'user',
          type: 'RECORD',
          fields: [{ name: 'id', type: 'STRING', isPrimaryKey: true, isHiddenForReporting: true }],
        },
      ],
    ],
    [
      'a DISCONNECTED key',
      [
        { name: 'id', type: 'INTEGER', isPrimaryKey: true, status: 'DISCONNECTED' },
        { name: 'name', type: 'STRING' },
      ],
    ],
  ])('gives one honest explanation for %s', (_case, nativeFields) => {
    renderPicker(buildSchema({ nativeFields: nativeFields as unknown[] }), ['name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByRole('checkbox', { name: 'Unique Count' })).toHaveAttribute(
      'aria-disabled',
      'true'
    );
    expect(screen.getByText(hintNode(MAIN_UNAVAILABLE_HINT))).toBeInTheDocument();
    expect(screen.queryByText(/Primary Key is not set/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Primary Key is disconnected/)).not.toBeInTheDocument();
  });

  it('does NOT render the Unique Count row when outputControlsAvailable is false (no onOutputConfigChange)', () => {
    renderPicker(pkSchema(), ['id', 'name']);

    expect(screen.queryByText('Unique Count')).not.toBeInTheDocument();
  });

  it('toggling the Unique Count checkbox calls onOutputConfigChange with uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE]', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    const row = uniqueCountRowOf('Unique Count');
    const checkbox = within(row).getByRole('checkbox');
    fireEvent.click(checkbox);

    expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] })
    );
  });

  it('toggling the Unique Count checkbox back calls onOutputConfigChange with uniqueCountConfig: []', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange,
    });

    const row = uniqueCountRowOf('Unique Count');
    const checkbox = within(row).getByRole('checkbox');
    fireEvent.click(checkbox);

    expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: [] })
    );
  });

  it('shows the Σ indicator (and no COUNT_DISTINCT text) when uniqueCountConfig is true', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    const row = uniqueCountRowOf('Unique Count');
    // The metric Σ icon is shown (matching the other aggregated columns): a blue indicator
    // box (text-blue-500 like the native RowAggregationIcon) containing the Sigma svg…
    const indicator = row.querySelector('.text-blue-500');
    expect(indicator).not.toBeNull();
    expect(indicator!.querySelector('svg')).not.toBeNull();
    // …but the raw COUNT_DISTINCT function token is not surfaced.
    expect(screen.queryByText('COUNT_DISTINCT')).not.toBeInTheDocument();
  });

  it('does not show the Σ indicator when uniqueCountConfig is false', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [] },
      onOutputConfigChange: vi.fn(),
    });

    const row = uniqueCountRowOf('Unique Count');
    expect(row.querySelector('.text-blue-500')).toBeNull();
  });

  it('renders the Unique Count row at the bottom of the data mart fields (after the native fields)', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    const uniqueRow = screen.getByText('Unique Count');
    const lastNativeField = screen.getByText('name');
    // Unique Count follows the native fields in DOM order (it sits at the bottom of the mart).
    expect(
      lastNativeField.compareDocumentPosition(uniqueRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('toggling Unique Count does NOT call onChange (column selection must not change)', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    const row = uniqueCountRowOf('Unique Count');
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onChange).not.toHaveBeenCalled();
    expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
  });

  it('Unique Count row does not affect the native column count (selectedNativeCount / onCountChange)', () => {
    const onCountChange = vi.fn();
    renderPicker(pkSchema(), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
      onCountChange,
    });

    // selectedNativeCount is 1 (only 'id' is selected), totalFieldsCount is 2 (id + name).
    // uniqueCountConfig:true must not inflate these counts.
    expect(onCountChange).toHaveBeenLastCalledWith({ selected: 1, total: 2 });
  });

  it('Unique Count row is NOT included in Select all', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(pkSchema(), [], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    const masterCheckbox = screen.getByRole('checkbox', { name: 'Select all fields' });
    fireEvent.click(masterCheckbox);

    expect(onChange).toHaveBeenCalledTimes(1);
    const selected = onChange.mock.calls[0][0] as string[];
    // Only real native field names, no virtual row
    expect(selected).not.toContain('Unique Count');
    expect(selected).toContain('id');
    expect(selected).toContain('name');
    // uniqueCountConfig must remain unchanged
    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // The main row is a column offer like any other: it belongs to the same search and
  // "Show selected only" filters the field rows obey, and to the same emptiness check.
  describe('row visibility', () => {
    const search = (query: string) => {
      fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
        target: { value: query },
      });
    };

    it('disappears when the search matches nothing', () => {
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange: vi.fn(),
      });

      search('zzz');

      expect(screen.queryByText('Unique Count')).not.toBeInTheDocument();
      expect(screen.getByText('No matching columns found.')).toBeInTheDocument();
    });

    it('is matchable by its own label', () => {
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange: vi.fn(),
      });

      search('unique');

      expect(screen.getByText('Unique Count')).toBeInTheDocument();
      expect(screen.queryByText('name')).not.toBeInTheDocument();
      // It is a visible column, so the empty-state message must not claim otherwise.
      expect(screen.queryByText('No matching columns found.')).not.toBeInTheDocument();
    });

    it('hides an UNCHECKED row under "Show selected only", like an unselected field', () => {
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('switch', { name: /Show selected only/i }));

      expect(screen.queryByText('Unique Count')).not.toBeInTheDocument();
    });

    it('keeps a CHECKED row under "Show selected only"', () => {
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('switch', { name: /Show selected only/i }));

      expect(screen.getByText('Unique Count')).toBeInTheDocument();
    });
  });

  it('keeps a sort by "Unique Count" connected (not disconnected) while the toggle is on', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    expect(outputControlChipOf('Unique Count')).not.toHaveClass('line-through');
    expect(screen.queryByLabelText('Column not found in schema')).not.toBeInTheDocument();
  });

  it('flags a sort by "Unique Count" as disconnected once the toggle is off', () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    expect(outputControlChipOf('Unique Count')).toHaveClass('line-through');
    expect(screen.getByLabelText('Column not found in schema')).toBeInTheDocument();
  });

  // Per-row icons reuse these accessible names, so scope to the FieldSearchPicker
  // trigger — it is the only one that opens a listbox.
  const openPicker = (name: RegExp) => {
    const trigger = screen
      .getAllByRole('button', { name })
      .find(b => b.getAttribute('aria-haspopup') === 'listbox');
    fireEvent.click(trigger!);
  };

  // Unique Count is sortable ONLY. It is not a real projected column, so a filter or an
  // aggregation on it would be rejected by backend validation — it must never be offered
  // in those pickers, even while the toggle is on.
  it('offers "Unique Count" in the Add sort by picker while the toggle is on', async () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('Unique Count')).toBeInTheDocument();
  });

  it('does NOT offer "Unique Count" in the Add filter picker while the toggle is on', async () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add filter/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('id')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  it('does NOT offer "Unique Count" in the Add aggregation picker while the toggle is on', async () => {
    renderPicker(pkSchema(), ['id', 'name'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    openPicker(/Add aggregation/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('id')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  // A real schema field can legitimately be named "Unique Count" (quoted identifiers on
  // Snowflake/Redshift/Athena allow spaces) — the backend has a dedicated
  // OUTPUT_COLUMN_NAME_COLLISION error for exactly this. The synthetic-metric special
  // cases must not hijack the name from a real field that owns it.
  const collisionSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'id', type: 'INTEGER', isPrimaryKey: true },
        { name: 'Unique Count', type: 'STRING' },
      ] as unknown[],
    });

  it('does not flag a sort on a REAL field named "Unique Count" as disconnected when the toggle is off', () => {
    renderPicker(collisionSchema(), ['id', 'Unique Count'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [],
        sortConfig: [{ column: 'Unique Count', direction: 'asc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();
  });

  // An ungrouped report may sort by an unselected column — but not by one that owns a Unique Count
  // output name: the blended builder strips that name from its CTEs when unselected, so the backend
  // refuses the rule, and the picker must neither offer it nor call it resolved.
  it('still flags a sort on an UNSELECTED real field named "Unique Count" when the toggle is off, even on an ungrouped report', async () => {
    renderPicker(collisionSchema(), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [],
        sortConfig: [{ column: 'Unique Count', direction: 'asc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('id')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  // Unchecking it leaves a sort the flat report cannot resolve (the blended builder strips the
  // name from its CTEs as if it were the synthetic alias), so the sort goes with the uncheck like
  // any rule on a column that only resolves while selected.
  it('prunes the sort on a REAL field named "Unique Count" when it is unchecked on an ungrouped report', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(collisionSchema(), ['id', 'Unique Count'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        sortConfig: [
          { column: 'id', direction: 'asc' },
          { column: 'Unique Count', direction: 'asc' },
        ],
      },
      onOutputConfigChange,
    });

    // The real field's row, not the metric's row beside it, which reads the same label.
    const row = screen
      .getAllByText('Unique Count')
      .map(node => node.closest<HTMLElement>('[data-slot="native-field-row"]'))
      .find(Boolean)!;
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onChange).toHaveBeenCalledWith(['id']);
    expect(onOutputConfigChange).toHaveBeenCalledWith({
      ...baseOutputConfig,
      sortConfig: [{ column: 'id', direction: 'asc' }],
    });
  });

  describe('turning the metric on or off re-resolves the sorts', () => {
    // A flat report may sort by an unselected column; the metric turns it into a GROUP BY, whose
    // ORDER BY resolves through the printed columns only — the sort goes with the toggle instead
    // of staying behind for the badge to flag and the save to refuse.
    it('drops a sort on an unselected column when the metric is turned on', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(pkSchema(), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          sortConfig: [
            { column: 'name', direction: 'asc' },
            { column: 'id', direction: 'desc' },
          ],
        },
        onOutputConfigChange,
      });

      fireEvent.click(within(uniqueCountRowOf('Unique Count')).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'id', direction: 'desc' }],
      });
    });

    // Resolved against the metrics the NEXT config emits: turning the toggle on is the fix for a
    // stored sort on the metric, not the edit that deletes it.
    it('keeps a stored sort on the metric when the toggle that resolves it is turned on', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
        },
        onOutputConfigChange,
      });

      expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent(
        '1'
      );
      fireEvent.click(within(uniqueCountRowOf('Unique Count')).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      });
    });

    it('drops the sort on the metric when the toggle is turned off', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(pkSchema(), ['id', 'name'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
          sortConfig: [
            { column: 'Unique Count', direction: 'desc' },
            { column: 'name', direction: 'asc' },
          ],
        },
        onOutputConfigChange,
      });

      fireEvent.click(within(uniqueCountRowOf('Unique Count')).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith({
        ...baseOutputConfig,
        sortConfig: [{ column: 'name', direction: 'asc' }],
      });
    });
  });

  it('does not offer a duplicate "Unique Count" entry when a real field already owns the name', async () => {
    renderPicker(collisionSchema(), ['id', 'Unique Count'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getAllByText('Unique Count')).toHaveLength(1);
  });

  // An UNSELECTED real field owning the name would make `ORDER BY "Unique Count"` ambiguous
  // between the outer alias and the base column, so the synthetic is suppressed there too.
  it('does not offer the synthetic when an UNSELECTED real field owns the name', async () => {
    renderPicker(collisionSchema(), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  // The badge and the sort row must agree: when the synthetic is suppressed because a real
  // field owns the name, an unselected real field's rule is genuinely broken and both the
  // struck-through row and the badge must say so.
  it('reports a sort as disconnected when the synthetic is suppressed by an UNSELECTED real field', () => {
    renderPicker(collisionSchema(), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    expect(screen.getByLabelText('Column not found in schema')).toBeInTheDocument();
  });

  // The PK-loss auto-heal must prune the stranded sort rule in the SAME update that clears
  // the flag — otherwise validateSort rejects the leftover rule on every save and run.
  it('prunes a stranded "Unique Count" sort rule when the schema loses its primary key', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(noPkSchema(), ['col_a'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [
          { column: 'col_a', direction: 'asc' },
          { column: 'Unique Count', direction: 'desc' },
        ],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: [],
        sortConfig: [{ column: 'col_a', direction: 'asc' }],
      }),
      { isRepair: true, changed: ['uniqueCountConfig', 'sortConfig'] }
    );
  });

  it('leaves a "Unique Count" sort rule alone on PK loss when a real field owns the name', () => {
    const onOutputConfigChange = vi.fn();
    const schema = buildSchema({
      nativeFields: [
        { name: 'col_a', type: 'STRING' },
        { name: 'Unique Count', type: 'STRING' },
      ] as unknown[],
    });
    renderPicker(schema, ['col_a', 'Unique Count'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange,
    });

    // The flag is still cleared (no PK), but the real field's sort rule survives.
    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: [],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      }),
      { isRepair: true, changed: ['uniqueCountConfig'] }
    );
  });
});

describe('ReportColumnPicker Unique Count per joined source', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseOutputConfig: OutputConfig = {
    filterConfig: [],
    sortConfig: [],
    limitConfig: null,
    aggregationConfig: [],
    dateTruncConfig: [],
    uniqueCountConfig: [],
  };

  const joinedSource = (
    aliasPath: string,
    displayName: string,
    uniqueCountAvailability: JoinedUniqueCountAvailability
  ) =>
    buildAvailableSource({
      aliasPath,
      title: displayName,
      defaultAlias: displayName,
      relationshipId: `rel-${aliasPath}`,
      dataMartId: `dm-${aliasPath}`,
      uniqueCountAvailability,
    });

  const joinedField = (aliasPath: string, displayName: string) =>
    buildBlendedField({
      name: `${aliasPath}__amount`,
      originalFieldName: 'amount',
      aliasPath,
      targetAlias: aliasPath,
      outputPrefix: displayName,
      sourceRelationshipId: `rel-${aliasPath}`,
      sourceDataMartId: `dm-${aliasPath}`,
      sourceDataMartTitle: displayName,
    });

  const withJoinedSource = (uniqueCountAvailability: JoinedUniqueCountAvailability) =>
    buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders', 'Orders')],
      availableSources: [joinedSource('orders', 'Orders', uniqueCountAvailability)],
    });

  const withTwoJoinedSources = (
    first: JoinedUniqueCountAvailability,
    second: JoinedUniqueCountAvailability
  ) =>
    buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders', 'Orders'), joinedField('products', 'Products')],
      availableSources: [
        joinedSource('orders', 'Orders', first),
        joinedSource('products', 'Products', second),
      ],
    });

  // A group already open (a selected field, or its Unique Count on) has no Expand button.
  const expandGroup = (name: string) => {
    const toggle = screen.queryByRole('button', { name: `Expand ${name}` });
    if (toggle) fireEvent.click(toggle);
  };

  it('shows a Unique Count row named after the source inside its joined group', () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expandGroup('Orders');

    expect(joinedUniqueCountRowOf('Orders')).toBeInTheDocument();
  });

  it('shows a disabled Unique Count row with a hint when the joined source has no primary key', () => {
    renderPicker(withJoinedSource('no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expandGroup('Orders');

    const row = joinedUniqueCountRowOf('Orders');
    const checkbox = within(row).getByRole('checkbox');
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    // NOT the `disabled` attribute: a disabled control cannot take focus, so the hint would
    // never reach the keyboard and screen-reader users who most need it.
    expect(checkbox).not.toBeDisabled();
    expect(screen.getByText(hintNode(JOINED_NO_PK_HINT))).toBeInTheDocument();
  });

  // A business user will not go and set a primary key themselves, so the row sends them nowhere.
  // The trigger stays a focusable button, which is what keeps the hint reachable without a mouse.
  it('sends the user nowhere — no Data Setup link on either row', () => {
    renderPicker(withJoinedSource('no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expandGroup('Orders');

    expect(screen.queryByRole('link')).toBeNull();
    expect(within(joinedUniqueCountRowOf('Orders')).getByRole('button')).toBeInTheDocument();
  });

  it("hints that a disconnected primary key can't be counted", () => {
    renderPicker(withJoinedSource('disconnected-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expandGroup('Orders');

    expect(
      screen.getByText(
        hintNode(
          "Part of the Primary Key of Orders is disconnected, so unique values can't be counted.\nReach your analyst to handle it"
        )
      )
    ).toBeInTheDocument();
  });

  it('hints that a nested primary key is unsupported', () => {
    renderPicker(withJoinedSource('nested-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange: vi.fn(),
    });

    expandGroup('Orders');

    expect(
      screen.getByText(
        hintNode(
          "Unique Count doesn't support the nested Primary Key of Orders.\nReach your analyst to handle it"
        )
      )
    ).toBeInTheDocument();
  });

  it('adds the source alias path to uniqueCountConfig when the row is checked', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    expandGroup('Orders');
    const row = joinedUniqueCountRowOf('Orders');
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: ['orders'] })
    );
  });

  it('removes only that source when its row is unchecked', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withTwoJoinedSources('available', 'available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders', 'products'],
      },
      onOutputConfigChange,
    });

    expandGroup('Orders');
    const row = joinedUniqueCountRowOf('Orders');
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'products'] })
    );
  });

  it('does not toggle a disabled joined Unique Count row', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    expandGroup('Orders');
    const row = joinedUniqueCountRowOf('Orders');
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // A naive "clear everything" passes the single-source case and silently wipes the rest.
  it('prunes only the source that lost its primary key', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withTwoJoinedSources('available', 'no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders', 'products'],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders'] }),
      { isRepair: true, changed: ['uniqueCountConfig'] }
    );
  });

  it('prunes a source that disappeared from the schema entirely', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders', 'deleted_source'] },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({ uniqueCountConfig: ['orders'] }),
      { isRepair: true, changed: ['uniqueCountConfig'] }
    );
  });

  // Pruning is for a source the SCHEMA lost; an exclusion is reversible, so the selection must
  // outlive it — the row keeps rendering so the user can clear it instead (see row visibility).
  it('keeps a source that is merely excluded from reporting', () => {
    const onOutputConfigChange = vi.fn();
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders', 'Orders')],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'orders',
          title: 'Orders',
          defaultAlias: 'Orders',
          relationshipId: 'rel-orders',
          dataMartId: 'dm-orders',
          isIncluded: false,
          uniqueCountAvailability: 'available',
        }),
      ],
    });

    renderPicker(schema, ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // Opening a report must not stage a deletion behind the user's back. The repair still happens —
  // a stale rule genuinely cannot run — but it is flagged, so the form applies it without marking
  // itself dirty and raising an "unsaved changes" guard on a form nobody touched.
  describe('repair is not a user edit', () => {
    it('flags a pruned source as a repair', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(withJoinedSource('no-primary-key'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [] }),
        { isRepair: true, changed: ['uniqueCountConfig'] }
      );
    });

    it('flags a pruned stranded sort rule as a repair', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(withJoinedSource('no-primary-key'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          uniqueCountConfig: ['orders'],
          sortConfig: [{ column: 'orders__unique_count', direction: 'desc' }],
        },
        onOutputConfigChange,
      });

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [], sortConfig: [] }),
        { isRepair: true, changed: ['uniqueCountConfig', 'sortConfig'] }
      );
    });

    it('does NOT flag a real toggle, so a user edit still dirties the form', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange,
      });

      expandGroup('Orders');
      const row = joinedUniqueCountRowOf('Orders');
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: ['orders'] })
      );
    });
  });

  it('leaves a fully available config alone (no update loop)', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withTwoJoinedSources('available', 'available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders', 'products'],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // A value this bundle cannot read is not evidence AGAINST the metric — it is most likely a state
  // added after the bundle shipped, and a stale cached payload is enough to serve one. Pruning on it
  // destroys a selection the user cannot get back, so only a RECOGNISED failure may remove one.
  describe('unrecognised availability', () => {
    const UNKNOWN = 'binary-primary-key' as JoinedUniqueCountAvailability;

    it('keeps a stored Unique Count whose availability value it cannot read', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(withJoinedSource(UNKNOWN), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders'],
        },
        onOutputConfigChange,
      });

      expect(onOutputConfigChange).not.toHaveBeenCalled();
    });

    // The realistic trigger: a payload cached before the field existed, replayed after a deploy.
    it('keeps a stored Unique Count when the payload omits uniqueCountAvailability entirely', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(
        withJoinedSource(undefined as unknown as JoinedUniqueCountAvailability),
        ['id'],
        {
          storageType: DataStorageType.GOOGLE_BIGQUERY,
          outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
          onOutputConfigChange,
        }
      );

      expect(onOutputConfigChange).not.toHaveBeenCalled();
    });

    it('keeps the sort rule of a source whose availability value it cannot read', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(withJoinedSource(UNKNOWN), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: {
          ...baseOutputConfig,
          uniqueCountConfig: ['orders'],
          sortConfig: [{ column: 'orders__unique_count', direction: 'desc' }],
        },
        onOutputConfigChange,
      });

      expect(onOutputConfigChange).not.toHaveBeenCalled();
    });

    // Neither an active row nor a disabled one is honest here: the client cannot promise the metric
    // will run, and cannot name a cause for withholding it. Making no offer is the only truthful
    // option — and it costs nothing, because a STORED selection still renders (next test).
    it('makes no offer on a source whose verdict it cannot read', () => {
      renderPicker(
        withJoinedSource(undefined as unknown as JoinedUniqueCountAvailability),
        ['id'],
        {
          storageType: DataStorageType.GOOGLE_BIGQUERY,
          outputConfig: { ...baseOutputConfig },
          onOutputConfigChange: vi.fn(),
        }
      );

      expandGroup('Orders');

      // By accessible name, which carries the source: the report's own Data Mart still offers its
      // own Unique Count, and that row must not be mistaken for this one.
      expect(
        screen.queryByRole('checkbox', { name: 'Unique Count (Orders)' })
      ).not.toBeInTheDocument();
      expect(screen.queryByText(hintNode(JOINED_NO_PK_HINT))).not.toBeInTheDocument();
    });

    it('still shows a stored Unique Count as checked', () => {
      renderPicker(withJoinedSource(UNKNOWN), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      expect(joinedUniqueCountCheckboxOf('Orders')).toBeChecked();
    });
  });

  // Each source's metric owns its own sort name, so losing one must not touch another's rule.
  it('keeps the main Unique Count sort rule when only a joined source is pruned', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE, 'orders'],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE],
        sortConfig: [{ column: 'Unique Count', direction: 'desc' }],
      }),
      { isRepair: true, changed: ['uniqueCountConfig'] }
    );
  });

  // Per-row icons reuse these accessible names, so scope to the FieldSearchPicker trigger —
  // it is the only one that opens a listbox.
  const openPicker = (name: RegExp) => {
    const trigger = screen
      .getAllByRole('button', { name })
      .find(b => b.getAttribute('aria-haspopup') === 'listbox');
    fireEvent.click(trigger!);
  };

  // Sort ONLY: the ORDER BY resolves to the outer SELECT alias the sleeve emits. A filter or an
  // aggregation on it has no column to bind to and the backend still rejects both.
  it('offers a joined Unique Count in the sort picker under its display label', async () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('Unique Count')).toBeInTheDocument();
  });

  it('stores the SQL-safe name, never the display label, in the sort rule', async () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    fireEvent.click(within(listbox).getByText('Unique Count'));

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sortConfig: [{ column: 'orders__unique_count', direction: 'asc' }],
      })
    );
  });

  // `a.b` and a top-level `a_b` build ONE SQL name. The backend refuses that save with
  // OUTPUT_COLUMN_NAME_COLLISION, but the picker renders first — and two entries under one
  // `key={item.value}` took FieldSearchPicker down through the error boundary before the user
  // could ever read the message.
  it('offers a colliding synthetic sort name once, not twice under the same key', async () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('a.b', 'Nested'), joinedField('a_b', 'Flat')],
      availableSources: [
        joinedSource('a.b', 'Nested', 'available'),
        joinedSource('a_b', 'Flat', 'available'),
      ],
    });
    renderPicker(schema, ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['a.b', 'a_b'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    const offered = within(listbox)
      .queryAllByText(/Unique Count$/)
      .map(n => n.textContent);
    expect(offered).toEqual(['Unique Count']);
  });

  // `getBlendableSchema` CASTS its response, so a payload missing an array reaches the picker as
  // `undefined` and an unguarded `for…of` takes the whole editor down through the error boundary.
  // Rendered through the REAL query function — the normalization lives there, and pre-seeding the
  // cache the way `renderPicker` does would skip the very code under test.
  it('renders when the payload carries no availableSources at all', async () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
    });
    delete (schema as Partial<BlendableSchema>).availableSources;
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(schema);

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ReportColumnPicker
          dataMartId={DATA_MART_ID}
          dataMartTitle='Main Data Mart'
          value={['id']}
          onChange={vi.fn()}
          storageType={DataStorageType.GOOGLE_BIGQUERY}
          outputConfig={{ ...baseOutputConfig, uniqueCountConfig: ['orders'] }}
          onOutputConfigChange={vi.fn()}
        />
      </QueryClientProvider>
    );

    expect(await screen.findByText('id')).toBeInTheDocument();
  });

  // A dotted alias path must reach SQL as underscores; the free-form display prefix must not
  // reach it at all (`GA4.Events Unique Count` is not a legal identifier anywhere).
  it('derives a NESTED source’s sort name from its alias path, not its display prefix', async () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders.items', 'GA4.Events')],
      availableSources: [joinedSource('orders.items', 'GA4.Events', 'available')],
    });
    const onOutputConfigChange = vi.fn();
    renderPicker(schema, ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders.items'] },
      onOutputConfigChange,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    fireEvent.click(within(listbox).getByText('Unique Count'));

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        sortConfig: [{ column: 'orders_items__unique_count', direction: 'asc' }],
      })
    );
  });

  // The group header already names the source, so repeating it on the row wastes the width the
  // label has. The casing stays `Unique Count` — it is the shipped main-mart metric, the SQL alias
  // and the sort chip, and renaming it would orphan saved sorts.
  describe('picker row label', () => {
    it('renders a bare Unique Count row inside the joined group', () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      expect(joinedUniqueCountRowOf('Orders')).toHaveTextContent(/^Unique Count$/);
      // Both rows — the main Data Mart's and the joined source's — under one bare label.
      expect(screen.getAllByLabelText('Unique Count')).toHaveLength(2);
    });
  });

  // Every other picker entry names its field on line 1 and its Data Mart on line 2, and carries its
  // full alias path in the hover tree. Two joins to the SAME Data Mart share a display alias, so
  // the path is the ONLY thing that tells their entries apart.
  describe('sort entry identity', () => {
    const sameDataMartTwice = () =>
      buildSchema({
        nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
        blendedFields: [joinedField('orders', 'Orders'), joinedField('refunds', 'Orders')],
        availableSources: [
          // Two joins to ONE Data Mart with one display alias: only the alias path separates them.
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders',
            defaultAlias: 'Orders',
            relationshipId: 'rel-orders',
            dataMartId: 'dm-orders',
            uniqueCountAvailability: 'available',
          }),
          buildAvailableSource({
            aliasPath: 'refunds',
            title: 'Orders',
            defaultAlias: 'Orders',
            relationshipId: 'rel-refunds',
            dataMartId: 'dm-orders',
            uniqueCountAvailability: 'available',
          }),
        ],
      });

    it('names the source Data Mart on the second line, like an ordinary joined field', async () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      openPicker(/Add sort by/);

      const listbox = await screen.findByRole('listbox');
      const entry = within(listbox).getByText('Unique Count').closest('[role="option"]')!;
      expect(within(entry as HTMLElement).getByText('Orders')).toBeInTheDocument();
    });

    it('tells two joins to the same Data Mart apart by their alias path', async () => {
      renderPicker(sameDataMartTwice(), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders', 'refunds'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      openPicker(/Add sort by/);

      const listbox = await screen.findByRole('listbox');
      // Both entries read the same two lines; only the hover tree separates them.
      const entries = within(listbox).getAllByText('Unique Count');
      expect(entries).toHaveLength(2);

      fireEvent.pointerMove(entries[1].parentElement!, { pointerType: 'mouse' });

      const tooltip = await screen.findByRole('tooltip');
      expect(tooltip).toHaveTextContent('refunds');
    });

    // A relationship saved without a display alias has no name to put on the second line; the
    // joined Data Mart's own title is what an ordinary joined field falls back to as well.
    it('falls back to the joined Data Mart title when the display alias is blank', async () => {
      const blankAlias = buildSchema({
        nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
        blendedFields: [joinedField('orders', 'Orders DM')],
        availableSources: [
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders DM',
            defaultAlias: '',
            relationshipId: 'rel-orders',
            dataMartId: 'dm-orders',
            uniqueCountAvailability: 'available',
          }),
        ],
      });

      renderPicker(blankAlias, ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      openPicker(/Add sort by/);

      const listbox = await screen.findByRole('listbox');
      const entry = within(listbox).getByText('Unique Count').closest('[role="option"]')!;
      expect(within(entry as HTMLElement).getByText('Orders DM')).toBeInTheDocument();
    });
  });

  it('shows a stored joined Unique Count sort under its display label, not as disconnected', () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: ['orders'],
        sortConfig: [{ column: 'orders__unique_count', direction: 'desc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    const sortRow = screen
      .getByRole('button', { name: 'Toggle direction (currently desc)' })
      .closest('div')!;
    expect(within(sortRow).getByText('Unique Count')).not.toHaveClass('line-through');
    expect(screen.queryByLabelText('Column not found in schema')).not.toBeInTheDocument();
  });

  it('flags a joined Unique Count sort as disconnected once its source is unticked', () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: [],
        sortConfig: [{ column: 'orders__unique_count', direction: 'desc' }],
      },
      onOutputConfigChange: vi.fn(),
    });

    expect(screen.getByLabelText('Output controls with unresolved columns')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));

    expect(screen.getByLabelText('Column not found in schema')).toBeInTheDocument();
  });

  // The backend drops an EXCLUDED source's metric before rendering the SELECT, so a sort on it
  // would order by an alias that is not there — it must not be offered.
  it('does not offer the sort for an EXCLUDED source whose Unique Count is still stored', async () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders', 'Orders')],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'orders',
          title: 'Orders',
          defaultAlias: 'Orders',
          relationshipId: 'rel-orders',
          dataMartId: 'dm-orders',
          isIncluded: false,
          uniqueCountAvailability: 'available',
        }),
      ],
    });

    renderPicker(schema, ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  it('does NOT offer a joined Unique Count in the Add filter picker', async () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add filter/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('id')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  it('does NOT offer a joined Unique Count in the Add aggregation picker', async () => {
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    openPicker(/Add aggregation/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('id')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  // `buildJoinedUniqueCountColumnName('orders')` is byte-identical to the unified name of a real
  // field called `unique_count` on `orders`; the real field owns it and the backend guards the
  // collision, so the synthetic must step aside exactly as it does for the main metric.
  it('suppresses the synthetic entry when a real field owns the source’s SQL name', async () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'orders__unique_count',
          originalFieldName: 'unique_count',
          aliasPath: 'orders',
          targetAlias: 'orders',
          outputPrefix: 'Orders',
          sourceRelationshipId: 'rel-orders',
          sourceDataMartId: 'dm-orders',
          sourceDataMartTitle: 'Orders',
        }),
      ],
      availableSources: [joinedSource('orders', 'Orders', 'available')],
    });

    renderPicker(schema, ['id', 'orders__unique_count'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('unique_count')).toBeInTheDocument();
    expect(within(listbox).queryByText('Unique Count')).not.toBeInTheDocument();
  });

  // Exclusion is reversible, and nothing downstream needs the rule gone: the validator adds every
  // CONFIGURED source to the selected set regardless of emittability, and the run path drops the
  // rule in memory per run without persisting. Pruning here would delete, on mere editor open and
  // with no dirty flag to warn anyone, a rule the user cannot restore by re-including the source.
  it('keeps the sort rule of a source that is excluded but still keyed', () => {
    const onOutputConfigChange = vi.fn();
    const schema = buildSchema({
      nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
      blendedFields: [joinedField('orders', 'Orders')],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'orders',
          title: 'Orders',
          defaultAlias: 'Orders',
          relationshipId: 'rel-orders',
          dataMartId: 'dm-orders',
          isIncluded: false,
          uniqueCountAvailability: 'available',
        }),
      ],
    });

    renderPicker(schema, ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: ['orders'],
        sortConfig: [
          { column: 'id', direction: 'asc' },
          { column: 'orders__unique_count', direction: 'desc' },
        ],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  it('prunes a stranded joined Unique Count sort rule when its source loses its primary key', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(withJoinedSource('no-primary-key'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...baseOutputConfig,
        uniqueCountConfig: ['orders'],
        sortConfig: [
          { column: 'id', direction: 'asc' },
          { column: 'orders__unique_count', direction: 'desc' },
        ],
      },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        uniqueCountConfig: [],
        sortConfig: [{ column: 'id', direction: 'asc' }],
      }),
      { isRepair: true, changed: ['uniqueCountConfig', 'sortConfig'] }
    );
  });

  it('does not count the joined Unique Count row as a selectable column', () => {
    const onCountChange = vi.fn();
    renderPicker(withJoinedSource('available'), ['id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
      onCountChange,
    });

    // native `id` selected out of native `id` + joined `orders__amount`.
    expect(onCountChange).toHaveBeenLastCalledWith({ selected: 1, total: 2 });
  });

  it('is NOT included in Select all', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(withJoinedSource('available'), [], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig },
      onOutputConfigChange,
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual(['id', 'orders__amount']);
    expect(onOutputConfigChange).not.toHaveBeenCalled();
  });

  // A brand-new report starts with columnConfig null ("all native columns"), which the blended
  // builder rejects — the report saved fine and then failed every run.
  describe('implicit column projection', () => {
    it('materializes the column list when a JOINED Unique Count is enabled on a null selection', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('available'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange,
      });

      expandGroup('Orders');
      const row = joinedUniqueCountRowOf('Orders');
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: ['orders'] })
      );
      expect(onChange).toHaveBeenCalledWith(['id']);
    });

    // The same state reaches the picker without anyone toggling anything: a report created through
    // the API or MCP with uniqueCountConfig ['orders'] and columnConfig null opens fine, and then
    // the save is refused with JOINED_UNIQUE_COUNT_REQUIRES_COLUMN_CONFIG — naming a projection the
    // user never saw and cannot produce from this editor (#6792).
    it('materializes the column list for a STORED joined Unique Count on open', async () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('available'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });

      await waitFor(() => {
        expect(onChange).toHaveBeenCalledWith(['id'], { isRepair: true });
      });
      // The repair is the projection alone — the stored selection is valid and must not be rewritten.
      expect(onOutputConfigChange).not.toHaveBeenCalled();
    });

    it('leaves a stored MAIN-only Unique Count on a null selection untouched', async () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('available'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] },
        onOutputConfigChange,
      });

      await waitFor(() => {
        expect(screen.getByText('Unique Count')).toBeInTheDocument();
      });
      expect(onChange).not.toHaveBeenCalled();
    });

    // A source pruned for losing its key takes the requirement with it: materializing a projection
    // for a metric that is about to be dropped would stage a change the report does not need.
    it('does not materialize for a stored source the repair is dropping anyway', async () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('no-primary-key'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });

      await waitFor(() => {
        expect(onOutputConfigChange).toHaveBeenCalledWith(
          expect.objectContaining({ uniqueCountConfig: [] }),
          { isRepair: true, changed: ['uniqueCountConfig'] }
        );
      });
      expect(onChange).not.toHaveBeenCalled();
    });

    it('leaves the null selection alone for the MAIN Unique Count (it needs no projection)', () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('available'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange,
      });

      const row = uniqueCountRowOf('Unique Count');
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [MAIN_UNIQUE_COUNT_SOURCE] })
      );
      expect(onChange).not.toHaveBeenCalled();
    });

    // Turning one OFF adds no projection of its own. The single `onChange` here is the repair the
    // stored source already triggered on open — a report in this state cannot be saved without it,
    // and it is flagged `isRepair`, so it neither dirties the form nor stages an edit.
    it('adds no further projection when a joined Unique Count is turned OFF', async () => {
      const onOutputConfigChange = vi.fn();
      const { onChange } = renderPicker(withJoinedSource('available'), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });
      await waitFor(() => {
        expect(onChange).toHaveBeenCalledTimes(1);
      });

      expandGroup('Orders');
      const row = joinedUniqueCountRowOf('Orders');
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [] })
      );
      expect(onChange).toHaveBeenCalledTimes(1);
      expect(onChange).toHaveBeenCalledWith(['id'], { isRepair: true });
    });
  });

  // The row belongs to the SOURCE, not to a field of it, so it must not vanish with the field list.
  describe('row visibility', () => {
    it('stays visible under "Show selected only" with no selected field from that source', () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('switch', { name: /Show selected only/i }));

      expandGroup('Orders');
      expect(joinedUniqueCountRowOf('Orders')).toBeInTheDocument();
      expect(screen.queryByText('amount')).not.toBeInTheDocument();
    });

    it('is matchable in search by its own label', () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
        target: { value: 'unique count' },
      });

      expect(joinedUniqueCountRowOf('Orders')).toBeInTheDocument();
      expect(screen.queryByText('amount')).not.toBeInTheDocument();
    });

    it('is dropped from a group the search matched by field name only', () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
        target: { value: 'amount' },
      });

      expect(screen.getByText('amount')).toBeInTheDocument();
      expect(queryJoinedUniqueCountRowOf('Orders')).toBeNull();
    });

    // An excluded source contributes no field row, so without this the stored selection has
    // nothing to clear it with while the backend silently drops the metric.
    it('renders a clearable row for an EXCLUDED source whose Unique Count is still stored', () => {
      const onOutputConfigChange = vi.fn();
      const schema = buildSchema({
        nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
        blendedFields: [joinedField('orders', 'Orders')],
        availableSources: [
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders',
            defaultAlias: 'Orders',
            relationshipId: 'rel-orders',
            dataMartId: 'dm-orders',
            isIncluded: false,
            uniqueCountAvailability: 'available',
          }),
        ],
      });

      renderPicker(schema, ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });

      const row = joinedUniqueCountRowOf('Orders');
      fireEvent.click(within(row).getByRole('checkbox'));

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [] })
      );
    });

    it('offers no row for an EXCLUDED source that has no stored Unique Count', () => {
      const schema = buildSchema({
        nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
        blendedFields: [joinedField('orders', 'Orders')],
        availableSources: [
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders',
            defaultAlias: 'Orders',
            relationshipId: 'rel-orders',
            dataMartId: 'dm-orders',
            isIncluded: false,
            uniqueCountAvailability: 'available',
          }),
        ],
      });

      renderPicker(schema, ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig },
        onOutputConfigChange: vi.fn(),
      });

      expect(queryJoinedUniqueCountRowOf('Orders')).toBeNull();
    });
  });

  // Keeping the config entry of an excluded source is deliberate (the exclusion is reversible),
  // but the backend drops its sleeve — so the row must not read as a live selection. Rendered as
  // a normal ticked row it promises a column the next scheduled run will not write.
  describe('a source whose metric is not emitted', () => {
    const NOT_EMITTED_NOTE =
      'This Data Mart is not allowed for reporting, so this column is not generated. Allow it for reporting again, or clear this row.';

    const excludedSchema = () =>
      buildSchema({
        nativeFields: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true }] as unknown[],
        blendedFields: [joinedField('orders', 'Orders')],
        availableSources: [
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders',
            defaultAlias: 'Orders',
            relationshipId: 'rel-orders',
            dataMartId: 'dm-orders',
            isIncluded: false,
            uniqueCountAvailability: 'available',
          }),
        ],
      });

    const renderExcluded = () =>
      renderPicker(excludedSchema(), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

    it('describes the checked row as not generated instead of leaving it unexplained', () => {
      renderExcluded();

      const checkbox = joinedUniqueCountCheckboxOf('Orders');
      expect(checkbox).toBeChecked();
      expect(checkbox).toHaveAccessibleDescription(NOT_EMITTED_NOTE);
    });

    it('marks the row visually instead of styling it like a live selection', () => {
      renderExcluded();

      const row = joinedUniqueCountRowOf('Orders');
      expect(row.querySelector('.text-destructive')).not.toBeNull();
      // The Σ badge claims an auto-generated column; nothing is generated here.
      expect(row.querySelector('.text-blue-500')).toBeNull();
    });

    it('explains itself on hover as well as to a screen reader', async () => {
      renderExcluded();

      const trigger = within(joinedUniqueCountRowOf('Orders')).getByRole('button');
      fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

      expect(await screen.findByRole('tooltip')).toHaveTextContent(NOT_EMITTED_NOTE);
    });

    it('stays clearable — the row is the only way out of the stored selection', () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(excludedSchema(), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange,
      });

      const row = joinedUniqueCountRowOf('Orders');
      const checkbox = within(row).getByRole('checkbox');
      expect(checkbox).not.toHaveAttribute('aria-disabled');
      fireEvent.click(checkbox);

      expect(onOutputConfigChange).toHaveBeenCalledWith(
        expect.objectContaining({ uniqueCountConfig: [] })
      );
    });

    it('leaves an INCLUDED source’s row as a normal live selection', () => {
      renderPicker(withJoinedSource('available'), ['id'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
        onOutputConfigChange: vi.fn(),
      });

      const row = joinedUniqueCountRowOf('Orders');
      expect(row.querySelector('.text-blue-500')).not.toBeNull();
      expect(row.querySelector('.text-destructive')).toBeNull();
      expect(within(row).getByRole('checkbox')).not.toHaveAccessibleDescription();
    });
  });
});

describe('ReportColumnPicker search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('selects only the visible search results when Select all is clicked', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'country', type: 'STRING' },
        { name: 'city', type: 'STRING' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'b__revenue',
          originalFieldName: 'revenue',
        }),
        buildBlendedField({
          name: 'b__sessions',
          originalFieldName: 'sessions',
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

    const { onChange } = renderPicker(schema, []);

    fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));

    fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
      target: { value: 'city' },
    });

    expect(screen.getByText('city')).toBeInTheDocument();
    expect(screen.queryByText('country')).not.toBeInTheDocument();
    expect(screen.queryByText('revenue')).not.toBeInTheDocument();
    expect(screen.queryByText('sessions')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(['city']);
  });

  it('shows a message when no columns match the search', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'country', type: 'STRING' },
        { name: 'city', type: 'STRING' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'b__revenue',
          originalFieldName: 'revenue',
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, []);

    fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));

    fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
      target: { value: 'does-not-exist' },
    });

    expect(screen.getByText('No matching columns found.')).toBeInTheDocument();

    expect(screen.queryByText('country')).not.toBeInTheDocument();
    expect(screen.queryByText('city')).not.toBeInTheDocument();
    expect(screen.queryByText('revenue')).not.toBeInTheDocument();
  });

  it('restores all columns after clearing the search', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'country', type: 'STRING' },
        { name: 'city', type: 'STRING' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'b__revenue',
          originalFieldName: 'revenue',
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, []);

    fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));

    const input = screen.getByRole('textbox', { name: 'Search columns' });

    fireEvent.change(input, {
      target: { value: 'city' },
    });

    expect(screen.queryByText('country')).not.toBeInTheDocument();

    fireEvent.change(input, {
      target: { value: '' },
    });

    expect(screen.getByText('country')).toBeInTheDocument();
    expect(screen.getByText('city')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Expand Joined DM' })).toBeInTheDocument();
  });

  it('filters blended fields by the search query', () => {
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'b__revenue',
          originalFieldName: 'revenue',
        }),
        buildBlendedField({
          name: 'b__sessions',
          originalFieldName: 'sessions',
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

    renderPicker(schema, []);

    expect(screen.getByRole('button', { name: 'Expand Joined DM' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Search columns' }));

    fireEvent.change(screen.getByRole('textbox', { name: 'Search columns' }), {
      target: { value: 'revenue' },
    });

    expect(screen.getByRole('button', { name: 'Collapse Joined DM' })).toBeInTheDocument();

    expect(screen.getByText('revenue')).toBeInTheDocument();
    expect(screen.queryByText('sessions')).not.toBeInTheDocument();
  });
});

// Both rows explain themselves the same way — the metric is the same metric, and two adjacent rows
// that behaved differently would read as two different features.
describe('ReportColumnPicker Unique Count description', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseOutputConfig: OutputConfig = {
    filterConfig: [],
    sortConfig: [],
    limitConfig: null,
    aggregationConfig: [],
    dateTruncConfig: [],
    uniqueCountConfig: [],
  };

  const schemaWithKeys = () =>
    buildSchema({
      nativeFields: [
        { name: 'user_id', type: 'STRING', isPrimaryKey: true },
        { name: 'name', type: 'STRING' },
      ] as unknown[],
      blendedFields: [
        buildBlendedField({
          name: 'orders__amount',
          originalFieldName: 'amount',
          aliasPath: 'orders',
          targetAlias: 'orders',
          outputPrefix: 'Users Fanout Demo',
          sourceRelationshipId: 'rel-orders',
          sourceDataMartId: 'dm-orders',
          sourceDataMartTitle: 'Users Fanout Demo',
        }),
      ],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'orders',
          title: 'Users Fanout Demo',
          defaultAlias: 'Users Fanout Demo',
          relationshipId: 'rel-orders',
          dataMartId: 'dm-orders',
          uniqueCountAvailability: 'available',
          uniqueCountKeyFields: ['date', 'source', 'medium', 'campaign'],
        }),
      ],
    });

  async function tooltipOf(row: HTMLElement): Promise<HTMLElement> {
    fireEvent.pointerMove(
      row.querySelector('[data-slot="unique-count-info"] [data-slot="tooltip-trigger"]')!,
      { pointerType: 'mouse' }
    );
    return screen.findByRole('tooltip');
  }

  it('names the joined Data Mart and every column of its key', async () => {
    renderPicker(schemaWithKeys(), ['user_id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...baseOutputConfig, uniqueCountConfig: ['orders'] },
      onOutputConfigChange: vi.fn(),
    });

    expect(await tooltipOf(joinedUniqueCountRowOf('Users Fanout Demo'))).toHaveTextContent(
      'Unique Users Fanout Demo records, counted by its Primary Key: date, source, medium, campaign'
    );
  });

  it('describes the main Data Mart’s row by its own key', async () => {
    renderPicker(schemaWithKeys(), ['user_id'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: vi.fn(),
    });

    expect(await tooltipOf(uniqueCountRowOf('Unique Count'))).toHaveTextContent(
      "Unique records, counted by this Data Mart's Primary Key: user_id"
    );
  });
});

describe('ReportColumnPicker calculated fields', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const baseOutputConfig: OutputConfig = {
    filterConfig: [],
    sortConfig: [],
    limitConfig: null,
    aggregationConfig: [],
    dateTruncConfig: [],
    uniqueCountConfig: [],
  };

  const calcSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'clicks', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ] as unknown[],
    });

  const blendedSchemaWith = (nativeFields: unknown[]) =>
    buildSchema({
      nativeFields,
      blendedFields: [buildBlendedField({ name: 'b__amount', originalFieldName: 'amount' })],
      availableSources: [buildAvailableSource()],
    });

  it('offers a calculated field with no aggregation control', () => {
    renderPicker(calcSchema(), ['clicks', 'ctr'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    // Sanity contrast: an ordinary numeric field on the same schema does get one.
    const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
    expect(within(clicksRow).getByRole('button', { name: /aggregation/i })).toBeInTheDocument();

    const ctrRow = screen.getByText('ctr').closest('label') as HTMLElement;
    expect(within(ctrRow).queryByRole('button', { name: /aggregation/i })).not.toBeInTheDocument();
  });

  it('shows a broken calculated field disabled, with its reason — not hidden', async () => {
    const schema = buildSchema({
      nativeFields: [
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="deleted_field"}}', level: 'metric' },
        },
      ] as unknown[],
      calculatedFieldIssues: [{ field: 'ctr', missing: ['deleted_field'] }],
    });

    renderPicker(schema, [], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    // Listed, not hidden.
    expect(screen.getByText('ctr')).toBeInTheDocument();
    const row = screen.getByText('ctr').closest<HTMLElement>('[data-slot="native-field-row"]')!;
    const checkbox = within(row).getByRole('checkbox');
    // `aria-disabled`, never the `disabled` attribute — the same reasoning `UniqueCountRow` uses:
    // `disabled` would drop the control out of the tab order and take the explanation with it.
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    expect(checkbox).not.toBeDisabled();

    const trigger = within(row).getByRole('button', { name: 'ctr' });
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('deleted_field');
    expect(tooltip).toHaveTextContent(/missing from the Data Mart, or broken/);
  });

  it('does not disable a calculated field when the backend reports no issue for it', () => {
    const schema = buildSchema({
      nativeFields: [
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ] as unknown[],
      // `calculatedFieldIssues` omitted entirely — matches a payload predating this field; must
      // fail OPEN (not read as "everything is broken"), same as an entry simply absent from it.
    });

    renderPicker(schema, ['ctr'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('ctr').closest('label') as HTMLElement;
    expect(within(row).getByRole('checkbox')).not.toHaveAttribute('aria-disabled');
    expect(within(row).getByRole('checkbox')).toBeChecked();
  });

  it('keeps an already-selected calculated field checked when the picker reopens', () => {
    renderPicker(calcSchema(), ['clicks', 'ctr']);

    const row = screen.getByText('ctr').closest('label') as HTMLElement;
    expect(within(row).getByRole('checkbox')).toBeChecked();
  });

  it('leaves a Data Mart with no calculated fields unaffected', () => {
    const schema = buildSchema({
      nativeFields: [{ name: 'clicks', type: 'INTEGER' }] as unknown[],
    });

    renderPicker(schema, ['clicks'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('clicks').closest('label') as HTMLElement;
    expect(within(row).getByRole('button', { name: /aggregation/i })).toBeInTheDocument();
    expect(within(row).getByRole('checkbox')).not.toBeDisabled();
  });

  // The backend renders a main-owner metric on the blended path too, so blending is no
  // longer a reason to hold one back from a bulk selection.
  it('Select all sweeps a calculated field in even when the selection blends', () => {
    const { onChange } = renderPicker(
      blendedSchemaWith([
        { name: 'clicks', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ]),
      []
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['clicks', 'ctr', 'b__amount']));
  });

  it('Select all preserves an already-selected calculated field on a blended report', () => {
    const { onChange } = renderPicker(
      blendedSchemaWith([
        { name: 'clicks', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ]),
      ['ctr']
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['clicks', 'ctr', 'b__amount']));
  });

  it('Select all still includes a calculated field on a Data Mart with no joined sources', () => {
    const { onChange } = renderPicker(calcSchema(), []);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['clicks', 'ctr']));
  });

  // A direct click on the row is already blocked (aria-disabled) — but `toggleField` carries no
  // such guard, and neither does the master checkbox. Without its own exclusion, "Select all"
  // sweeps a broken metric straight past the row's protection: it renders checked, no longer
  // disabled (blocking requires `!checked`), masking that it is broken until the save is rejected.
  it('Select all does not sweep an unselected BROKEN calculated field into the selection, even on an unblended report', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'clicks', type: 'INTEGER' },
        { name: 'revenue', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="deleted_field"}}', level: 'metric' },
        },
      ] as unknown[],
      calculatedFieldIssues: [{ field: 'ctr', missing: ['deleted_field'] }],
      // No blendedFields/availableSources — this Data Mart never blends, so the pre-existing
      // blend-only guard would let `ctr` straight through if brokenness weren't also checked.
      // `revenue` stays unselected going in, so the master checkbox still reads "Select all
      // fields" (not already "Deselect all") — excluding `ctr` alone would otherwise leave
      // `clicks` as the only selectable name, already fully selected.
    });

    const { onChange } = renderPicker(schema, ['clicks']);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['clicks', 'revenue']));
    expect(next).not.toContain('ctr');
  });

  it('Select all preserves an already-selected BROKEN calculated field', () => {
    const schema = buildSchema({
      nativeFields: [
        { name: 'clicks', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="deleted_field"}}', level: 'metric' },
        },
      ] as unknown[],
      calculatedFieldIssues: [{ field: 'ctr', missing: ['deleted_field'] }],
    });

    const { onChange } = renderPicker(schema, ['ctr']);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all fields' }));

    const next = onChange.mock.calls[0][0] as string[];
    expect(next).toEqual(expect.arrayContaining(['clicks', 'ctr']));
  });

  // The v1 limitation is lifted: the blended builder renders the metric from its stored
  // formula, so a report that already selects a joined field can still take one on.
  it('offers an unselected calculated field on a report that already spans a joined Data Mart', () => {
    const schema = blendedSchemaWith([
      { name: 'clicks', type: 'INTEGER' },
      {
        name: 'ctr',
        type: 'FLOAT',
        calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
      },
    ]);

    const { onChange } = renderPicker(schema, ['clicks', 'b__amount'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('ctr').closest<HTMLElement>('[data-slot="native-field-row"]')!;
    const checkbox = within(row).getByRole('checkbox');
    expect(checkbox).not.toHaveAttribute('aria-disabled');
    // No hint to explain a refusal that no longer happens, so the label is a plain one.
    expect(within(row).queryByRole('button', { name: 'ctr' })).not.toBeInTheDocument();

    fireEvent.click(checkbox);

    expect(onChange.mock.calls.at(-1)?.[0]).toContain('ctr');
  });

  it('keeps an already-selected calculated field row clickable — and clearable — on a blended report', () => {
    const schema = blendedSchemaWith([
      { name: 'clicks', type: 'INTEGER' },
      {
        name: 'ctr',
        type: 'FLOAT',
        calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
      },
    ]);

    const { onChange } = renderPicker(schema, ['clicks', 'ctr', 'b__amount'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('ctr').closest<HTMLElement>('[data-slot="native-field-row"]')!;
    const checkbox = within(row).getByRole('checkbox');
    expect(checkbox).not.toHaveAttribute('aria-disabled');

    fireEvent.click(checkbox);

    expect(onChange).toHaveBeenCalled();
    const next = onChange.mock.calls.at(-1)?.[0] as string[];
    expect(next).not.toContain('ctr');
  });

  it('does not carry a DISCONNECTED calculated field into the same hiding path as a real dropped column', () => {
    // A calculated field's `status` is a warehouse-derived artifact that means nothing for it —
    // it never came from the warehouse. Dropping it from `nativeFields` on DISCONNECTED (as an
    // ordinary field is) would demote it to a generic "Disconnected columns" fallback entry
    // instead of its own row — the one thing forbidden: a broken metric must be listed,
    // disabled, WITH ITS REASON, not folded into the same bucket as a column the schema dropped.
    const schema = buildSchema({
      nativeFields: [
        {
          name: 'ctr',
          type: 'FLOAT',
          status: 'DISCONNECTED',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ] as unknown[],
    });

    renderPicker(schema, ['ctr']);

    // Rendered as its own field row (checkbox present, selectable) — not the "Disconnected
    // columns" fallback, which the DISCONNECTED status would otherwise route it into.
    expect(screen.queryByText('Disconnected columns')).not.toBeInTheDocument();
    const row = screen.getByText('ctr').closest('[data-slot="native-field-row"]');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByRole('checkbox')).toBeChecked();
  });

  describe('an implicit "all columns" selection (value === null)', () => {
    it('does not show a calculated field ticked, even though every real native column is', () => {
      renderPicker(calcSchema(), null);

      const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
      expect(within(clicksRow).getByRole('checkbox')).toBeChecked();

      const ctrRow = screen.getByText('ctr').closest('label') as HTMLElement;
      expect(within(ctrRow).getByRole('checkbox')).not.toBeChecked();
    });

    it('does not smuggle a calculated field into columnConfig via the aggregation-materialization side effect', () => {
      const { onChange } = renderPicker(calcSchema(), null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: baseOutputConfig,
        onOutputConfigChange: () => {},
      });

      const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
      fireEvent.click(within(clicksRow).getByRole('button', { name: 'Add aggregation' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'SUM' }));
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

      // Backend's own implicit-all resolution (`implicitAllNativeColumnNames`) excludes every
      // calculated field — the materialized list here must match it exactly, not include `ctr`.
      expect(onChange).toHaveBeenCalledWith(['clicks']);
    });

    it('does not smuggle a calculated field into columnConfig via the joined-Unique-Count materialization side effect', () => {
      const schema = blendedSchemaWith([
        { name: 'clicks', type: 'INTEGER' },
        {
          name: 'ctr',
          type: 'FLOAT',
          calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
        },
      ]);

      const { onChange } = renderPicker(schema, null, {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: baseOutputConfig,
        onOutputConfigChange: () => {},
      });

      const expandToggle = screen.queryByRole('button', { name: 'Expand Joined DM' });
      if (expandToggle) fireEvent.click(expandToggle);
      const row = joinedUniqueCountRowOf('Joined DM');
      fireEvent.click(within(row).getByRole('checkbox'));

      // Materializing the implicit-all projection must mirror the backend's own
      // `implicitAllNativeColumnNames`, which leaves every calculated field out: a metric is
      // composed only when asked for BY NAME, so ticking a Unique Count must not smuggle one in.
      expect(onChange).toHaveBeenCalledWith(['clicks']);
    });
  });

  // Filtering BY a calculated field was refused on both surfaces until that disproved the
  // published reason: it described a SELECT-list ALIAS, but a predicate's left-hand side is the
  // formula itself, which every dialect resolves. Which CLAUSE the predicate lands in (WHERE for a
  // row-level formula, HAVING for an aggregate-level one) is decided by the backend from the
  // field's level — the picker offers the control at both levels and does not re-derive that.
  describe('the row offers a filter control at either level', () => {
    const aggregateLevelSchema = () =>
      buildSchema({
        nativeFields: [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: { formula: '{{ref field="clicks"}}', level: 'metric' },
          },
        ] as unknown[],
      });

    it('shows the filter icon on an aggregate-level calculated field', () => {
      renderPicker(aggregateLevelSchema(), ['clicks', 'ctr'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: baseOutputConfig,
        onOutputConfigChange: () => {},
      });

      // Sanity contrast: the ordinary INTEGER field beside it gets the same control.
      const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
      expect(within(clicksRow).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();

      const ctrRow = screen.getByText('ctr').closest('label') as HTMLElement;
      expect(within(ctrRow).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();
    });

    // The icon is only the door. This is the rule the backend actually receives, so a change that
    // renders the control but drops the field's name (or its declared type) still fails here.
    it('writes the rule an analyst applies to an aggregate-level calculated field', async () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(aggregateLevelSchema(), ['clicks', 'ctr'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: baseOutputConfig,
        onOutputConfigChange,
      });

      const ctrRow = screen.getByText('ctr').closest('label') as HTMLElement;
      fireEvent.click(within(ctrRow).getByRole('button', { name: 'Add filter' }));

      const dialog = await screen.findByRole('dialog');
      const input = dialog.querySelector('input')!;
      fireEvent.change(input, { target: { value: '0.5' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));

      const [config] = onOutputConfigChange.mock.calls.at(-1) as [OutputConfig];
      // A FLOAT declaration makes the value a JS number, not the string the input held — the
      // literal form §1.4 measured deciding between a hard error and the right answer.
      expect(config.filterConfig).toEqual([{ column: 'ctr', operator: 'eq', value: 0.5 }]);
    });

    it('offers a calculated field in the Output settings "Add filter" picker', async () => {
      renderPicker(aggregateLevelSchema(), ['clicks', 'ctr'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: baseOutputConfig,
        onOutputConfigChange: () => {},
      });

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      const trigger = screen
        .getAllByRole('button', { name: /Add filter/ })
        .find(b => b.getAttribute('aria-haspopup') === 'listbox');
      fireEvent.click(trigger!);

      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).getByText('clicks')).toBeInTheDocument();
      expect(within(listbox).getByText('ctr')).toBeInTheDocument();
    });
  });

  // ---------------------------------------------------------------------------
  // A ROW-LEVEL calculated field (`level: 'column'`), which the backend derives from a formula
  // with no aggregate call. Two overrides used to treat both levels identically, and they are
  // answers to DIFFERENT questions:
  //
  //   the LEVEL FORK      — aggregation plus the date bucket. A row-level
  //                         formula IS a dimension: a report may aggregate it AND group it by
  //                         month or week, exactly like the ordinary column beside it. An
  //                         aggregate-level one already IS an aggregate — it is not a dimension
  //                         at all, so it is offered neither, permanently.
  //   isCalculated: true  — now gates the bucket TIME ZONE only. The filter it used
  //                         to gate as well is offered at both levels since §1.1.
  // ---------------------------------------------------------------------------
  describe('a row-level calculated field', () => {
    const rowLevelSchema = (calculatedType = 'INTEGER') =>
      buildSchema({
        nativeFields: [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'doubled_clicks',
            type: calculatedType,
            calculated: { formula: '{{ref field="clicks"}} * 2', level: 'column' },
          },
        ] as unknown[],
      });

    const withOutputControls = {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: baseOutputConfig,
      onOutputConfigChange: () => {},
    };

    const openAddPicker = (name: RegExp) => {
      const trigger = screen
        .getAllByRole('button', { name })
        .find(b => b.getAttribute('aria-haspopup') === 'listbox');
      fireEvent.click(trigger!);
    };

    it('is listed, enabled and selectable like any other native field', () => {
      const { onChange } = renderPicker(rowLevelSchema(), ['clicks'], withOutputControls);

      const row = screen
        .getByText('doubled_clicks')
        .closest<HTMLElement>('[data-slot="native-field-row"]')!;
      const checkbox = within(row).getByRole('checkbox');
      expect(checkbox).not.toHaveAttribute('aria-disabled');

      fireEvent.click(checkbox);

      expect(onChange.mock.calls.at(-1)?.[0]).toContain('doubled_clicks');
    });

    // The first of the three surfaces the single override gates.
    it('gets a per-row Σ aggregation control, offering its declared type’s menu', async () => {
      renderPicker(rowLevelSchema('STRING'), ['clicks', 'doubled_clicks'], withOutputControls);

      const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
      expect(within(clicksRow).getByRole('button', { name: /aggregation/i })).toBeInTheDocument();

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));

      // STRING's governance default — byte-for-byte what a plain STRING column beside it offers,
      // because both resolve through the same `resolveFieldGovernance`.
      expect(await screen.findByRole('checkbox', { name: 'COUNT_DISTINCT' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'COUNT' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'STRING_AGG' })).toBeInTheDocument();
      // Not in STRING's default set, so offering it would mean the menu came from somewhere else.
      expect(screen.queryByRole('checkbox', { name: 'SUM' })).not.toBeInTheDocument();
    });

    it('writes the aggregation the analyst applies to it', async () => {
      const onOutputConfigChange = vi.fn();
      renderPicker(rowLevelSchema('STRING'), ['clicks', 'doubled_clicks'], {
        ...withOutputControls,
        onOutputConfigChange,
      });

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'COUNT_DISTINCT' }));
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

      expect(onOutputConfigChange).toHaveBeenCalled();
      const [config] = onOutputConfigChange.mock.calls.at(-1) as [OutputConfig];
      expect(config.aggregationConfig).toEqual([
        { column: 'doubled_clicks', function: 'COUNT_DISTINCT' },
      ]);
      // The field stops being a grouping key and becomes a metric of the query — the consequence
      // a caller cannot infer, asserted here as the config the backend is actually sent.
      expect(config.dateTruncConfig).toEqual([]);
    });

    // The second surface the same override gates.
    it('is offered in the Aggregations panel’s add picker', async () => {
      renderPicker(rowLevelSchema('STRING'), ['clicks', 'doubled_clicks'], withOutputControls);

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
      openAddPicker(/Add aggregation/);

      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).getByText('clicks')).toBeInTheDocument();
      expect(within(listbox).getByText('doubled_clicks')).toBeInTheDocument();
    });

    // The report an agent can already create over MCP, opened in the editor. Before this the
    // picker forced an empty allowed set, so this rule rendered ORPHANED — red, struck through,
    // labelled "Column not found in schema", with Edit disabled and only Remove left. The column
    // is right there and selected; the only offered fix silently turned a metric back into a
    // grouping key.
    it('renders an MCP-created aggregation on it as a live rule, not as an orphan', () => {
      renderPicker(rowLevelSchema('STRING'), ['clicks', 'doubled_clicks'], {
        ...withOutputControls,
        outputConfig: {
          ...baseOutputConfig,
          aggregationConfig: [{ column: 'doubled_clicks', function: 'COUNT_DISTINCT' }],
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));

      expect(screen.queryByLabelText('Column not found in schema')).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Edit disabled/ })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Edit aggregation' })).toBeInTheDocument();
    });

    // The THIRD surface behind the level fork, and the one the date bucket opens: a row-level formula is
    // a dimension, so a DATE-declared one groups by month or week like the ordinary DATE column
    // beside it. Until this slice the picker refused it at BOTH levels.
    it('offers a DATE-typed row-level field the date bucket beside its aggregations', async () => {
      renderPicker(rowLevelSchema('DATE'), ['clicks', 'doubled_clicks'], withOutputControls);

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));

      expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
      // The wording that exists only once a bucket is the alternative to the functions.
      expect(screen.getByText('Or aggregate by')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'MIN' })).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'MAX' })).toBeInTheDocument();
    });

    it('offers the bucket in the Aggregations panel’s add flow too', async () => {
      renderPicker(rowLevelSchema('DATE'), ['clicks', 'doubled_clicks'], withOutputControls);

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
      openAddPicker(/Add aggregation/);
      const listbox = await screen.findByRole('listbox');
      fireEvent.click(within(listbox).getByText('doubled_clicks'));

      expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'MIN' })).toBeInTheDocument();
    });

    // The bucket rule's own row, which has no allowed-set gate to hide behind: it must stay live
    // and editable here, and be refused for the aggregate level further down.
    it('lets a saved bucket rule on it be reopened and edited', async () => {
      renderPicker(rowLevelSchema('DATE'), ['clicks', 'doubled_clicks'], {
        ...withOutputControls,
        outputConfig: {
          ...baseOutputConfig,
          dateTruncConfig: [{ column: 'doubled_clicks', unit: 'MONTH' }],
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit date bucket' }));

      expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
    });

    it('offers it when an existing rule on it is edited', async () => {
      renderPicker(rowLevelSchema('DATE'), ['clicks', 'doubled_clicks'], {
        ...withOutputControls,
        outputConfig: {
          ...baseOutputConfig,
          aggregationConfig: [{ column: 'doubled_clicks', function: 'MIN' }],
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
      fireEvent.click(screen.getByRole('button', { name: 'Edit aggregation' }));

      expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
      expect(screen.getByRole('checkbox', { name: 'MIN' })).toBeInTheDocument();
    });

    // The DECLARED TYPE still decides, and it decides first: a STRING-declared formula reaches no
    // bucket control at all, so the backend's type refusal is the backstop and not the first line
    // the analyst meets.
    it('offers a STRING-declared row-level field no bucket, only its type’s functions', async () => {
      renderPicker(rowLevelSchema('STRING'), ['clicks', 'doubled_clicks'], withOutputControls);

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));

      expect(await screen.findByRole('checkbox', { name: 'COUNT_DISTINCT' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Group by bucket')).not.toBeInTheDocument();
      expect(screen.queryByText('Or aggregate by')).not.toBeInTheDocument();
      expect(screen.getByText('Aggregate by')).toBeInTheDocument();
    });

    // The contrast that keeps every assertion above honest: an ordinary DATE column on the same
    // report still gets its bucket. The suppression is about the calculated field, not about the
    // control having been removed from the product.
    it('leaves an ordinary DATE column’s bucket alone', async () => {
      const schema = buildSchema({
        nativeFields: [
          { name: 'day', type: 'DATE' },
          {
            name: 'doubled_clicks',
            type: 'DATE',
            calculated: { formula: '{{ref field="day"}}', level: 'column' },
          },
        ] as unknown[],
      });
      renderPicker(schema, ['day', 'doubled_clicks'], withOutputControls);

      const dayRow = screen.getByText('day').closest('label') as HTMLElement;
      fireEvent.click(within(dayRow).getByRole('button', { name: 'Add aggregation' }));

      expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
      expect(screen.getByText('Or aggregate by')).toBeInTheDocument();
    });

    // The level fork itself. An aggregate-level field IS an aggregate, so it is offered nothing —
    // this is what "conditional on the level" has to mean, and a mutation that lifts the override
    // for BOTH levels passes every assertion above and fails here.
    it('does not lift the refusal for an AGGREGATE-level field on the same report', async () => {
      const schema = buildSchema({
        nativeFields: [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'doubled_clicks',
            type: 'STRING',
            calculated: { formula: '{{ref field="clicks"}} * 2', level: 'column' },
          },
          {
            name: 'ctr',
            type: 'FLOAT',
            calculated: { formula: 'SUM({{ref field="clicks"}})', level: 'metric' },
          },
        ] as unknown[],
      });
      renderPicker(schema, ['clicks', 'doubled_clicks', 'ctr'], withOutputControls);

      const ctrRow = screen.getByText('ctr').closest('label') as HTMLElement;
      expect(
        within(ctrRow).queryByRole('button', { name: /aggregation/i })
      ).not.toBeInTheDocument();
      const rowLevel = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      expect(within(rowLevel).getByRole('button', { name: /aggregation/i })).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
      openAddPicker(/Add aggregation/);
      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).getByText('doubled_clicks')).toBeInTheDocument();
      expect(within(listbox).queryByText('ctr')).not.toBeInTheDocument();
    });

    // The bucket half of the same fork, at the ONLY surface where an aggregate-level field can
    // still REACH a bucket control: a stale rule, saved before the level existed or written over
    // MCP. Everywhere else the forced-empty allowed set already keeps the field away — it never
    // enters the add picker, and an aggregation rule on it renders as an orphan with the editor
    // swapped for a disabled pencil. The bucket rule had no such gate.
    it('offers a DATE-declared AGGREGATE-level field no bucket, even from a stale rule', () => {
      const schema = buildSchema({
        nativeFields: [
          { name: 'day', type: 'DATE' },
          {
            name: 'last_seen',
            type: 'DATE',
            calculated: { formula: 'MAX({{ref field="day"}})', level: 'metric' },
          },
        ] as unknown[],
      });
      renderPicker(schema, ['day', 'last_seen'], {
        ...withOutputControls,
        outputConfig: {
          ...baseOutputConfig,
          dateTruncConfig: [{ column: 'last_seen', unit: 'MONTH' }],
        },
      });

      fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));

      expect(screen.queryByRole('button', { name: 'Edit date bucket' })).not.toBeInTheDocument();
      const pencil = screen.getByRole('button', { name: /Edit disabled/ });
      fireEvent.click(pencil);
      expect(screen.queryByLabelText('Group by bucket')).not.toBeInTheDocument();
      // Still removable — the analyst's only way out of a rule that can never be saved.
      expect(screen.getByLabelText('Remove date bucket')).toBeInTheDocument();
    });

    // A field authored in this session carries no level yet — the save derives it. The aggregate
    // reading is the one that offers nothing, so an absent level must fall to it rather than
    // flashing a control the very next response could take away.
    it('offers nothing to a calculated field carrying NO level', () => {
      const schema = buildSchema({
        nativeFields: [
          { name: 'clicks', type: 'INTEGER' },
          {
            name: 'doubled_clicks',
            type: 'STRING',
            calculated: { formula: '{{ref field="clicks"}} * 2' },
          },
        ] as unknown[],
      });
      renderPicker(schema, ['clicks', 'doubled_clicks'], withOutputControls);

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      expect(within(row).queryByRole('button', { name: /aggregation/i })).not.toBeInTheDocument();
    });

    it('gets a filter control, like the ordinary column beside it', () => {
      renderPicker(rowLevelSchema(), ['clicks', 'doubled_clicks'], withOutputControls);

      const clicksRow = screen.getByText('clicks').closest('label') as HTMLElement;
      expect(within(clicksRow).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      expect(within(row).getByRole('button', { name: 'Add filter' })).toBeInTheDocument();
    });

    it('is offered in the Output settings "Add filter" picker', async () => {
      renderPicker(rowLevelSchema(), ['clicks', 'doubled_clicks'], withOutputControls);

      fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
      openAddPicker(/Add filter/);

      const listbox = await screen.findByRole('listbox');
      expect(within(listbox).getByText('clicks')).toBeInTheDocument();
      expect(within(listbox).getByText('doubled_clicks')).toBeInTheDocument();
    });

    // The operator menu comes from the DECLARED type and is NOT narrowed for a calculated
    // field, even though a MIS-declared date filters the wrong rows on Snowflake and Redshift —
    // the honest case works on all five storages, and documentation is the agreed mitigation
    //. `operatorsForType` is what turns the type into the menu (pinned in
    // output-controls-operators.test.ts), so what is left to pin here is that the picker hands the
    // editor the DECLARED type untouched: a date-typed value input is only rendered for the DATE
    // family, and the obvious way to dodge that risk — quietly passing STRING — renders
    // `type="text"` instead.
    it('hands the filter editor the declared DATE type, not a narrowed one', async () => {
      renderPicker(rowLevelSchema('DATE'), ['clicks', 'doubled_clicks'], withOutputControls);

      const row = screen.getByText('doubled_clicks').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add filter' }));

      const dialog = await screen.findByRole('dialog');
      expect(dialog.querySelector('input[type="date"]')).not.toBeNull();
    });
  });
});

// ---------------------------------------------------------------------------
// A JOINED Data Mart's calculated field. The server sends its level in `calculated.level`:
//
//   'column' — a joined row field. It reads like a real joined column: selectable, filterable,
//              sliceable, aggregatable per its post-join set, bucketable — but refused the bucket
//              TIME ZONE, as this Data Mart's own formulas are.
//   'metric' — a joined metric. It reads like this Data Mart's own metric: selectable and
//              filterable, with no Σ, no bucket and no slice.
//
// A field with `unavailableReason`, or with `isCalculated` and no level (an old server), is
// remove-only: the server refuses it on every surface, and the row says why in the server's words.
// It still renders an ALREADY-SAVED selection: nothing else prunes `columnConfig`.
// ---------------------------------------------------------------------------
describe('a joined Data Mart’s calculated field', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const withOutputControls = {
    storageType: DataStorageType.GOOGLE_BIGQUERY,
    outputConfig: {
      filterConfig: [],
      sortConfig: [],
      limitConfig: null,
      aggregationConfig: [],
      dateTruncConfig: [],
      uniqueCountConfig: [],
    } as OutputConfig,
    onOutputConfigChange: () => undefined,
  };

  const UNAVAILABLE_REASON = 'The formula of `roas_c` reads `c`, which this report does not join.';

  const joinedCalculatedSchema = () =>
    buildSchema({
      blendedFields: [
        buildBlendedField({ name: 'b__amount', originalFieldName: 'amount', type: 'FLOAT' }),
        buildBlendedField({
          name: 'b__created',
          originalFieldName: 'created',
          type: 'TIMESTAMP',
        }),
        buildBlendedField({
          name: 'b__activated_at',
          originalFieldName: 'activated_at',
          type: 'TIMESTAMP',
          isCalculated: true,
          calculated: { level: 'column' },
          postJoinAggregations: ['MIN', 'MAX'],
        }),
        buildBlendedField({
          name: 'b__roas',
          originalFieldName: 'roas',
          type: 'FLOAT',
          isCalculated: true,
          calculated: { level: 'metric' },
        }),
        buildBlendedField({
          name: 'b__last_seen',
          originalFieldName: 'last_seen',
          type: 'DATE',
          isCalculated: true,
          calculated: { level: 'metric' },
        }),
        buildBlendedField({
          name: 'b__roas_c',
          originalFieldName: 'roas_c',
          type: 'FLOAT',
          isCalculated: true,
          calculated: { level: 'metric' },
          unavailableReason: UNAVAILABLE_REASON,
        }),
        buildBlendedField({
          name: 'b__legacy',
          originalFieldName: 'legacy',
          type: 'FLOAT',
          isCalculated: true,
        }),
      ],
      availableSources: [buildAvailableSource()],
    });

  /** The group starts collapsed while nothing in it is selected. */
  const rowFor = (name: string) => {
    const expand = screen.queryByRole('button', { name: 'Expand Joined DM' });
    if (expand) fireEvent.click(expand);
    return screen.getByText(name).closest<HTMLElement>('[data-slot="blended-field-row"]')!;
  };

  const openListPicker = (name: RegExp) => {
    const trigger = screen
      .getAllByRole('button', { name })
      .find(b => b.getAttribute('aria-haspopup') === 'listbox');
    fireEvent.click(trigger!);
  };

  const SELECTED = [
    'b__amount',
    'b__created',
    'b__activated_at',
    'b__roas',
    'b__last_seen',
    'b__roas_c',
    'b__legacy',
  ];

  it.each(['activated_at', 'roas'])('lets the analyst tick %s into a report', name => {
    const { onChange } = renderPicker(joinedCalculatedSchema(), [], withOutputControls);

    const checkbox = within(rowFor(name)).getByRole('checkbox');
    expect(checkbox).not.toHaveAttribute('aria-disabled');
    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith([`b__${name}`]);
  });

  it.each(['roas_c', 'legacy'])('cannot tick the unavailable %s into a report', name => {
    const { onChange } = renderPicker(joinedCalculatedSchema(), [], withOutputControls);

    const checkbox = within(rowFor(name)).getByRole('checkbox');
    // `aria-disabled`, not `disabled`: `disabled` drops the control out of the tab order and
    // takes the explanation with it.
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(checkbox);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says why an unavailable field is refused, in the server’s words', async () => {
    renderPicker(joinedCalculatedSchema(), [], withOutputControls);

    const trigger = within(rowFor('roas_c')).getByRole('button', { name: 'roas_c' });
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(UNAVAILABLE_REASON);
  });

  // An old server sends `isCalculated` with no level and no reason.
  it('names the Data Mart when the server gives no reason', async () => {
    renderPicker(joinedCalculatedSchema(), [], withOutputControls);

    const trigger = within(rowFor('legacy')).getByRole('button', { name: 'legacy' });
    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('This report cannot use this calculated field of Joined DM.');
  });

  it('renders an already-saved unavailable selection, checked and clearable', () => {
    const { onChange } = renderPicker(
      joinedCalculatedSchema(),
      ['b__amount', 'b__roas_c'],
      withOutputControls
    );

    const checkbox = within(rowFor('roas_c')).getByRole('checkbox');
    expect(checkbox).toBeChecked();
    expect(checkbox).not.toHaveAttribute('aria-disabled');

    fireEvent.click(checkbox);
    expect(onChange).toHaveBeenCalledWith(['b__amount']);
  });

  it('leaves only the unavailable fields out of Select all', () => {
    const { onChange } = renderPicker(joinedCalculatedSchema(), [], withOutputControls);

    fireEvent.click(screen.getByRole('checkbox', { name: /Select all/i }));

    const selected = onChange.mock.calls.at(-1)?.[0] as string[];
    expect(selected).toEqual(expect.arrayContaining(['b__activated_at', 'b__roas']));
    expect(selected).not.toContain('b__roas_c');
    expect(selected).not.toContain('b__legacy');
  });

  it('offers both levels in the “Add filter” picker, and no unavailable field', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openListPicker(/Add filter/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('activated_at')).toBeInTheDocument();
    expect(within(listbox).getByText('roas')).toBeInTheDocument();
    expect(within(listbox).queryByText('roas_c')).not.toBeInTheDocument();
    expect(within(listbox).queryByText('legacy')).not.toBeInTheDocument();
  });

  it('offers both levels in the “Add sort by” picker, and no unavailable field', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openListPicker(/Add sort by/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('activated_at')).toBeInTheDocument();
    expect(within(listbox).getByText('roas')).toBeInTheDocument();
    expect(within(listbox).queryByText('roas_c')).not.toBeInTheDocument();
    expect(within(listbox).queryByText('legacy')).not.toBeInTheDocument();
  });

  // A slice filters the joined rows before the join: a row field has a value there, a metric has
  // none.
  it('offers a joined row field in the “Add slice” picker, and no metric', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(screen.getByRole('button', { name: 'Output controls' }));
    openListPicker(/Add slice/);

    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('activated_at')).toBeInTheDocument();
    expect(within(listbox).queryByText('roas')).not.toBeInTheDocument();
    expect(within(listbox).queryByText('roas_c')).not.toBeInTheDocument();
    expect(within(listbox).queryByText('legacy')).not.toBeInTheDocument();
  });

  it('offers the row’s Slice tab on a joined row field', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(within(rowFor('activated_at')).getByRole('button', { name: 'Add filter' }));

    expect(await screen.findByRole('button', { name: 'Slice' })).toBeInTheDocument();
  });

  it('offers a joined metric’s row a filter and no Slice tab', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(within(rowFor('roas')).getByRole('button', { name: 'Add filter' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Slice' })).not.toBeInTheDocument();
  });

  it('offers no filter control on an unavailable row', () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    expect(
      within(rowFor('roas_c')).queryByRole('button', { name: /filter/i })
    ).not.toBeInTheDocument();
    expect(
      within(rowFor('legacy')).queryByRole('button', { name: /filter/i })
    ).not.toBeInTheDocument();
  });

  // Remove-only, not invisible: a saved rule is the analyst's to clear, and nothing else prunes
  // `filterConfig` for them.
  it('keeps an already-saved filter rule on an unavailable field removable', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(joinedCalculatedSchema(), ['b__amount', 'b__roas_c'], {
      ...withOutputControls,
      outputConfig: {
        ...withOutputControls.outputConfig,
        filterConfig: [{ column: 'b__roas_c', operator: 'gt', value: 1 }],
      } as OutputConfig,
      onOutputConfigChange,
    });

    fireEvent.click(
      within(rowFor('roas_c')).getByRole('button', { name: 'Manage filters and slices' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove filter' }));

    const [config] = onOutputConfigChange.mock.calls.at(-1) as [OutputConfig];
    expect(config.filterConfig).toEqual([]);
  });

  it('gives a joined row field the Σ menu of its post-join set', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    fireEvent.click(
      within(rowFor('activated_at')).getByRole('button', { name: 'Add aggregation' })
    );

    expect(await screen.findByRole('checkbox', { name: 'MIN' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'MAX' })).toBeInTheDocument();
    expect(screen.getByLabelText('Group by bucket')).toBeInTheDocument();
  });

  // The server refuses a time zone on a bucket of a joined row field.
  const withMonthBuckets = {
    ...withOutputControls,
    outputConfig: {
      ...withOutputControls.outputConfig,
      dateTruncConfig: [
        { column: 'b__activated_at', unit: 'MONTH' },
        { column: 'b__created', unit: 'MONTH' },
      ],
    } as OutputConfig,
  };

  it('buckets a joined row field with no time zone', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withMonthBuckets);

    fireEvent.click(
      within(rowFor('activated_at')).getByRole('button', { name: 'Manage aggregations' })
    );

    expect(await screen.findByLabelText('Group by bucket')).toBeInTheDocument();
    expect(screen.queryByLabelText('Time zone')).not.toBeInTheDocument();
  });

  // The contrast that keeps the case above honest.
  it('still offers a time zone on a real joined TIMESTAMP column', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withMonthBuckets);

    fireEvent.click(within(rowFor('created')).getByRole('button', { name: 'Manage aggregations' }));

    expect(await screen.findByLabelText('Time zone')).toBeInTheDocument();
  });

  it('gives a joined metric no Σ and no bucket, as this Data Mart’s own metric', async () => {
    renderPicker(joinedCalculatedSchema(), SELECTED, withOutputControls);

    // Sanity contrast: the ordinary FLOAT beside it, from the same source, does get one.
    expect(
      within(rowFor('amount')).getByRole('button', { name: /aggregation/i })
    ).toBeInTheDocument();
    for (const name of ['roas', 'last_seen', 'roas_c', 'legacy']) {
      expect(
        within(rowFor(name)).queryByRole('button', { name: /aggregation/i })
      ).not.toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));
    openListPicker(/Add aggregation/);
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByText('activated_at')).toBeInTheDocument();
    expect(within(listbox).queryByText('roas')).not.toBeInTheDocument();
    // DATE-typed, so only the level keeps the bucket away.
    expect(within(listbox).queryByText('last_seen')).not.toBeInTheDocument();
  });

  // A selected joined metric groups the query, as a selected own metric does, so a sort may then
  // name only a printed column. A joined row field does not group it.
  it.each([
    ['b__roas', true],
    ['b__activated_at', false],
  ])('with %s selected, flags a sort on an unprinted column: %s', (selected, flagged) => {
    renderPicker(joinedCalculatedSchema(), ['b__amount', selected], {
      ...withOutputControls,
      outputConfig: {
        ...withOutputControls.outputConfig,
        sortConfig: [{ column: 'b__created', direction: 'asc' }],
      } as OutputConfig,
    });

    expect(Boolean(screen.queryByLabelText('Output controls with unresolved columns'))).toBe(
      flagged
    );
  });

  // A native column may own the name a joined metric folds to, and the native column wins.
  it('does not read a native column as a joined metric of the same name', () => {
    renderPicker(
      buildSchema({
        nativeFields: [
          { name: 'native_one', type: 'STRING' },
          { name: 'orders__total', type: 'FLOAT' },
        ] as unknown[],
        blendedFields: [
          buildBlendedField({
            name: 'orders__total',
            originalFieldName: 'total',
            type: 'FLOAT',
            aliasPath: 'orders',
            targetAlias: 'orders',
            isCalculated: true,
            calculated: { level: 'metric' },
          }),
        ],
        availableSources: [buildAvailableSource({ aliasPath: 'orders' })],
      }),
      ['native_one'],
      {
        ...withOutputControls,
        outputConfig: {
          ...withOutputControls.outputConfig,
          sortConfig: [{ column: 'orders__total', direction: 'asc' }],
        } as OutputConfig,
      }
    );

    expect(
      screen.queryByLabelText('Output controls with unresolved columns')
    ).not.toBeInTheDocument();
  });

  // The server leaves such a report alone: the filter already groups it.
  it('writes no automatic aggregation into a report filtered on a joined metric', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(
      { ...joinedCalculatedSchema(), nativeFields: [{ name: 'sessions', type: 'INTEGER' }] },
      ['sessions'],
      {
        ...withOutputControls,
        collapsesOnDelivery: true,
        outputConfig: {
          ...withOutputControls.outputConfig,
          filterConfig: [{ column: 'b__roas', operator: 'gt', value: 1 }],
        } as OutputConfig,
        onOutputConfigChange,
      }
    );

    expect(onOutputConfigChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ aggregationConfig: [{ column: 'sessions', function: 'SUM' }] }),
      expect.anything()
    );
  });

  // A payload cached before `isCalculated` existed carries none at all — that must read as an
  // ordinary column, not as a refusal for every joined field.
  it('treats an absent isCalculated as an ordinary column', () => {
    const { onChange } = renderPicker(
      buildSchema({
        blendedFields: [buildBlendedField({ name: 'b__amount', originalFieldName: 'amount' })],
        availableSources: [buildAvailableSource()],
      }),
      [],
      withOutputControls
    );

    fireEvent.click(within(rowFor('amount')).getByRole('checkbox'));
    expect(onChange).toHaveBeenCalledWith(['b__amount']);
  });
});

describe('ReportColumnPicker automatic aggregation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const autoSchema = () =>
    buildSchema({
      nativeFields: [
        { name: 'landing_page', type: 'STRING' },
        { name: 'sessions', type: 'INTEGER' },
      ] as unknown[],
    });

  const emptyControls: OutputConfig = {
    filterConfig: [],
    sortConfig: [],
    limitConfig: null,
    aggregationConfig: [],
    dateTruncConfig: [],
    uniqueCountConfig: [],
  };

  /** A form that applies what the picker hands back, which is what makes the rule real. */
  function renderControlled(value: string[]) {
    const onOutputConfigChange = vi.fn();
    function Host() {
      const [config, setConfig] = useState<OutputConfig>(emptyControls);
      return (
        <ReportColumnPicker
          dataMartId={DATA_MART_ID}
          dataMartTitle='Main Data Mart'
          value={value}
          onChange={() => undefined}
          collapsesOnDelivery
          storageType={DataStorageType.GOOGLE_BIGQUERY}
          outputConfig={config}
          onOutputConfigChange={(next, options) => {
            onOutputConfigChange(next, options);
            setConfig(next);
          }}
        />
      );
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData([BLENDABLE_SCHEMA_QUERY_KEY, DATA_MART_ID], autoSchema());
    vi.mocked(dataMartRelationshipService.getBlendableSchema).mockResolvedValue(autoSchema());
    render(
      <QueryClientProvider client={client}>
        <Host />
      </QueryClientProvider>
    );
    return { onOutputConfigChange };
  }

  /**
   * Removal goes through the Aggregations panel, never the row's own sigma.
   *
   * A field row is a `<label>`, and jsdom runs the label's activation behaviour for a click on any
   * descendant — so clicking the sigma there also toggles the column's checkbox, which prunes the
   * very rule the test is about. Real browsers do not: the HTML spec exempts interactive content
   * descendants, and Chrome was checked against a minimal `<label><button role=checkbox><button>`
   * page. It is a jsdom artefact, and the panel is not affected by it.
   */
  async function removeTheRuleFromThePanel() {
    fireEvent.click(await screen.findByRole('button', { name: 'Aggregations' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove aggregation' }));
  }

  it('writes the aggregation it picked into the config, as an ordinary rule', () => {
    const { onOutputConfigChange } = renderControlled(['landing_page', 'sessions']);

    // The whole point of the change: not a fourth appearance of "applied but not set", but the
    // same rule the analyst would have created by hand.
    expect(onOutputConfigChange).toHaveBeenCalledWith(
      expect.objectContaining({
        aggregationConfig: [{ column: 'sessions', function: 'SUM' }],
      }),
      // Never as the analyst's edit: opening a report must not raise an unsaved-changes guard.
      { isRepair: true, changed: ['aggregationConfig'] }
    );
  });

  it('reads as a set aggregation afterwards, not as something still to add', async () => {
    renderControlled(['landing_page', 'sessions']);

    // The row's own button is the tell: it names the action available on a column that HAS an
    // aggregation. A prediction left it at "Add aggregation" with a dimmed sigma beside it.
    expect(await screen.findByRole('button', { name: 'Manage aggregations' })).toBeInTheDocument();
    expect(screen.queryByTitle(/Automatic aggregation:/)).not.toBeInTheDocument();
  });

  it('writes once, so the analyst can take the aggregation away again', async () => {
    const { onOutputConfigChange } = renderControlled(['landing_page', 'sessions']);
    await screen.findByRole('button', { name: 'Manage aggregations' });
    expect(onOutputConfigChange).toHaveBeenCalledTimes(1);

    // Deleting it empties the config, which is exactly the state the resolver predicts from. An
    // effect guarded on "the config is empty" would put the rule straight back and the analyst
    // could never remove it at all.
    onOutputConfigChange.mockClear();
    await removeTheRuleFromThePanel();

    expect(onOutputConfigChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ aggregationConfig: [{ column: 'sessions', function: 'SUM' }] }),
      { isRepair: true, changed: ['aggregationConfig'] }
    );
  });

  it('still says which column it chose, once the rule is real', async () => {
    // The rule now sits among the analyst's own, indistinguishable by its three fields. Saying so
    // is the only thing left that separates "we picked this" from "you did".
    renderControlled(['landing_page', 'sessions']);

    fireEvent.click(await screen.findByRole('button', { name: 'Aggregations' }));

    const note = await screen.findByTestId('auto-aggregation-note');
    expect(note).toHaveTextContent('Applied automatically because this report set none');
    expect(note).toHaveTextContent('sessions');
    expect(note).toHaveTextContent('Sum');
  });

  it('records the removal as an opt-out, so delivery does not put the rule back', async () => {
    const { onOutputConfigChange } = renderControlled(['landing_page', 'sessions']);
    await screen.findByRole('button', { name: 'Manage aggregations' });
    await removeTheRuleFromThePanel();

    expect(onOutputConfigChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ aggregationConfig: [], autoAggregationOptOut: ['sessions'] }),
      undefined
    );
    // Nothing is predicted any more: the run returns the rows as they are.
    expect(screen.queryByTestId('predicted-aggregation-note')).not.toBeInTheDocument();
  });

  it('drops the opt-out of a column the analyst unchecks, as a user edit', () => {
    const onOutputConfigChange = vi.fn();
    const { onChange } = renderPicker(autoSchema(), ['landing_page', 'sessions'], {
      collapsesOnDelivery: true,
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...emptyControls, autoAggregationOptOut: ['sessions'] },
      onOutputConfigChange,
    });

    const row = screen.getByText('sessions').closest('label') as HTMLElement;
    fireEvent.click(within(row).getByRole('checkbox'));

    expect(onChange).toHaveBeenCalledWith(['landing_page']);
    expect(onOutputConfigChange).toHaveBeenCalledTimes(1);
    // One argument: the form must dirty, which a repair would not.
    expect(onOutputConfigChange.mock.calls[0]).toHaveLength(1);
    expect(onOutputConfigChange.mock.calls[0][0]).toMatchObject({ autoAggregationOptOut: [] });
  });

  it('does not fill the rule in again on a report saved with the opt-out', () => {
    const onOutputConfigChange = vi.fn();
    renderPicker(autoSchema(), ['landing_page', 'sessions'], {
      collapsesOnDelivery: true,
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: { ...emptyControls, autoAggregationOptOut: ['sessions'] },
      onOutputConfigChange,
    });

    expect(onOutputConfigChange).not.toHaveBeenCalled();
    expect(screen.queryByTestId('predicted-aggregation-note')).not.toBeInTheDocument();
  });

  it('shows no such note once the analyst set an aggregation of their own', () => {
    renderPicker(autoSchema(), ['landing_page', 'sessions'], {
      collapsesOnDelivery: true,
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...emptyControls,
        aggregationConfig: [{ column: 'sessions', function: 'AVG' }],
      },
      onOutputConfigChange: () => {},
    });

    fireEvent.click(screen.getByRole('button', { name: 'Aggregations' }));

    expect(screen.queryByTestId('auto-aggregation-note')).not.toBeInTheDocument();
  });

  it('counts it on the Aggregations button, the way a hand-written rule counts', async () => {
    renderControlled(['landing_page', 'sessions']);
    await screen.findByRole('button', { name: 'Manage aggregations' });

    // The badge reads `aggregationConfig.length`, so this passes only because the rule is really
    // in the config — the surface Ruslan named as showing nothing at "output block" level.
    const panel = screen.getByRole('button', { name: 'Aggregations' });
    expect(panel).toHaveTextContent('1');
  });

  it('marks nothing for a destination that never collapses on delivery', () => {
    // Looker Studio and Excel are pull-based: the consumer reads the projection itself, so no
    // server-side run ever collapses it. A ghost here would promise something that never happens.
    renderPicker(autoSchema(), ['landing_page', 'sessions'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: emptyControls,
      onOutputConfigChange: () => {},
      collapsesOnDelivery: false,
    });

    expect(screen.queryByTitle(/Automatic aggregation/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Automatic aggregations applied for fields/)).not.toBeInTheDocument();
  });

  it('drops the mark once the analyst picked an aggregation', () => {
    renderPicker(autoSchema(), ['landing_page', 'sessions'], {
      collapsesOnDelivery: true,
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        ...emptyControls,
        aggregationConfig: [{ column: 'sessions', function: 'AVG' }],
      },
      onOutputConfigChange: () => {},
    });

    expect(screen.queryByTitle(/Automatic aggregation/)).not.toBeInTheDocument();
  });

  it('marks nothing when the projection carries no metric', () => {
    renderPicker(
      buildSchema({
        nativeFields: [
          { name: 'landing_page', type: 'STRING' },
          { name: 'medium', type: 'STRING' },
        ] as unknown[],
      }),
      ['landing_page', 'medium'],
      {
        collapsesOnDelivery: true,
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: emptyControls,
        onOutputConfigChange: () => {},
      }
    );

    expect(screen.queryByTitle(/Automatic aggregation/)).not.toBeInTheDocument();
  });

  // Pins a deliberate gap, not an oversight: the backend may lift a row-level metric formula and
  // still collapse, but this resolver cannot replicate that distributivity check. A ghost that
  // promises a collapse the run might not perform is the harmful direction.
  it('never ghosts a row-level calculated metric, even though the backend may still lift and collapse it', () => {
    renderPicker(
      buildSchema({
        nativeFields: [
          { name: 'landing_page', type: 'STRING' },
          {
            name: 'doubled_revenue',
            type: 'INTEGER',
            calculated: { formula: 'revenue * 2', level: 'column' },
          },
        ] as unknown[],
      }),
      ['landing_page', 'doubled_revenue'],
      {
        collapsesOnDelivery: true,
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig: emptyControls,
        onOutputConfigChange: () => {},
      }
    );

    expect(screen.queryByTitle(/Automatic aggregation/)).not.toBeInTheDocument();
    const row = screen.getByText('doubled_revenue').closest('label') as HTMLElement;
    expect(within(row).getByRole('button', { name: 'Add aggregation' })).toBeInTheDocument();
  });
});

describe('ReportColumnPicker joined Count warning', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("names the report's Data Mart, the column and each joined Data Mart as the list shows them", async () => {
    // Items is joined through Orders, and the rows collapse at Orders: the warning has to name
    // that Data Mart by the alias its group header shows, not by its native title.
    const schema = buildSchema({
      blendedFields: [
        buildBlendedField({
          name: 'orders_items__sku',
          aliasPath: 'orders.items',
          targetAlias: 'items',
          originalFieldName: 'sku',
          alias: 'SKU',
          sourceDataMartTitle: 'Items',
          outputPrefix: 'Line items',
        }),
      ],
      availableSources: [
        buildAvailableSource({
          aliasPath: 'orders',
          title: 'Orders',
          defaultAlias: 'Shop orders',
          mainGrainMultiplication: 'none',
          mainGrainCollapse: 'collapses',
          mainGrainCollapsedAt: 'orders',
        }),
        buildAvailableSource({
          aliasPath: 'orders.items',
          title: 'Items',
          defaultAlias: 'Line items',
          depth: 2,
          relationshipId: 'rel-2',
          dataMartId: 'dm-2',
          mainGrainMultiplication: 'none',
          mainGrainCollapse: 'collapses',
          mainGrainCollapsedAt: 'orders',
        }),
      ],
    });

    renderPicker(schema, ['native_one', 'orders_items__sku'], {
      storageType: DataStorageType.GOOGLE_BIGQUERY,
      outputConfig: {
        filterConfig: [],
        sortConfig: [],
        limitConfig: null,
        aggregationConfig: [],
        dateTruncConfig: [],
        uniqueCountConfig: [],
      },
      onOutputConfigChange: () => {},
    });

    const row = screen.getByText('SKU').closest('label') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'COUNT' }));

    const lines = [...screen.getByTestId('joined-count-warning').querySelectorAll('p')].map(
      line => line.textContent
    );
    expect(lines).toEqual([
      'Counts Main Data Mart rows, not Line items rows',
      'Several Shop orders rows can match one Main Data Mart row, so the count can be lower than the number of Line items rows.',
      'Use Count Unique for distinct SKU values, or add Unique Count from Line items to count its rows.',
    ]);
  });
  it('links the primary-key advice to the Output Schema of the Data Mart that lacks the key', async () => {
    const outputConfig = {
      filterConfig: [],
      sortConfig: [],
      limitConfig: null,
      aggregationConfig: [],
      dateTruncConfig: [],
      uniqueCountConfig: [],
    };
    const openWarning = async (unprovenAt: string) => {
      const schema = buildSchema({
        blendedFields: [
          buildBlendedField({
            name: 'orders_items__sku',
            aliasPath: 'orders.items',
            targetAlias: 'items',
            originalFieldName: 'sku',
            alias: 'SKU',
            sourceDataMartTitle: 'Items',
            outputPrefix: 'Line items',
          }),
        ],
        availableSources: [
          buildAvailableSource({
            aliasPath: 'orders',
            title: 'Orders',
            defaultAlias: 'Orders',
            dataMartId: 'dm-orders',
          }),
          buildAvailableSource({
            aliasPath: 'orders.items',
            title: 'Items',
            defaultAlias: 'Line items',
            depth: 2,
            relationshipId: 'rel-2',
            dataMartId: 'dm-items',
            mainGrainMultiplication: 'unknown',
            mainGrainUnprovenAt: unprovenAt,
            mainGrainCollapse: 'none',
          }),
        ],
      });
      const utils = renderPicker(schema, ['native_one', 'orders_items__sku'], {
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        outputConfig,
        onOutputConfigChange: () => {},
      });
      const row = screen.getByText('SKU').closest('label') as HTMLElement;
      fireEvent.click(within(row).getByRole('button', { name: 'Add aggregation' }));
      fireEvent.click(await screen.findByRole('checkbox', { name: 'COUNT' }));
      return utils;
    };

    const atOrders = await openWarning('orders');
    expect(
      screen
        .getByRole('link', { name: 'Set a primary key on Orders (opens in a new tab)' })
        .getAttribute('href')
    ).toBe('/data-marts/dm-orders/data-setup?section=output-schema');
    atOrders.unmount();

    await openWarning('');
    expect(
      screen
        .getByRole('link', { name: 'Set a primary key on Main Data Mart (opens in a new tab)' })
        .getAttribute('href')
    ).toBe(`/data-marts/${DATA_MART_ID}/data-setup?section=output-schema`);
  });
});
