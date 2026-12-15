import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorSpecificationResponseApiDto } from '../../../../../../shared/api/types';
import type { ConnectorFieldOptionsState } from '../../../../../../shared/model/hooks/useConnectorFieldOptions';
import { ConfigurationDynamicOptionsField, type DynamicOptionsAction } from './index';

// The form loads every list and hands each field its state.
const fieldOptions = { state: null as unknown as ConnectorFieldOptionsState };

const specification = {
  name: 'SpreadsheetId',
  title: 'Spreadsheet ID or URL',
  optionsDependsOn: ['AuthType'],
} as ConnectorSpecificationResponseApiDto;

const reload = vi.fn();
const DENIED =
  'Google denied access to the spreadsheet list. Reconnect the Credential and try again.';

function setState(state: Partial<ConnectorFieldOptionsState>) {
  fieldOptions.state = {
    status: 'loaded',
    options: [],
    truncated: false,
    error: null,
    errorKind: null,
    loadedKey: null,
    reload,
    ...state,
  };
}

function renderField(
  props: {
    value?: string;
    action?: DynamicOptionsAction;
    onLabelChange?: (label: string | undefined) => void;
  } = {}
) {
  return render(
    <ConfigurationDynamicOptionsField
      specification={specification}
      configuration={{ SpreadsheetId: props.value ?? '' }}
      onValueChange={vi.fn()}
      state={fieldOptions.state}
      action={props.action}
      onLabelChange={props.onLabelChange}
    />
  );
}

describe('ConfigurationDynamicOptionsField', () => {
  beforeEach(() => {
    reload.mockReset();
  });

  it('shows one sentence for a list that cannot load', () => {
    setState({ status: 'error', error: DENIED });
    renderField();

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe(`Could not load the list of spreadsheets. ${DENIED}`);
    expect(alert.textContent).not.toMatch(/\.\./);
    expect(alert.textContent).not.toMatch(/Enter the value manually/);
    expect(screen.getByRole('textbox')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ends a source message without a full stop with one', () => {
    setState({ status: 'error', error: 'Network down' });
    renderField();

    expect(screen.getByRole('alert').textContent).toBe(
      'Could not load the list of spreadsheets. Network down.'
    );
  });

  it('offers the action as the last list item and reloads the list after it', async () => {
    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    const onSelect = vi.fn().mockResolvedValue(undefined);
    renderField({ action: { label: '+ Add spreadsheet', onSelect } });

    fireEvent.click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    expect(options.map(option => option.textContent)).toEqual(['Budget 2026', '+ Add spreadsheet']);

    fireEvent.click(options[1]);

    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps the action reachable when the list fails or is empty', async () => {
    const onSelect = vi.fn().mockResolvedValue(undefined);
    const action = { label: '+ Add spreadsheet', onSelect };

    setState({ status: 'error', error: DENIED });
    const { unmount } = renderField({ action });
    fireEvent.click(screen.getByRole('button', { name: '+ Add spreadsheet' }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(1);
    });
    unmount();

    setState({ status: 'loaded', options: [] });
    renderField({ action });
    expect(screen.getByRole('button', { name: '+ Add spreadsheet' })).toBeEnabled();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('ignores clicks on the action while it runs', async () => {
    setState({ status: 'loaded', options: [] });
    let finish!: () => void;
    const onSelect = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve;
        })
    );
    renderField({ action: { label: '+ Add spreadsheet', onSelect } });
    const button = screen.getByRole('button', { name: '+ Add spreadsheet' });

    // One act for both clicks: the disabled state renders only after them, so only the ref stops the second.
    act(() => {
      button.click();
      button.click();
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    finish();
    await waitFor(() => {
      expect(button).toBeEnabled();
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('cannot pick the action from the list again while it runs', async () => {
    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    const onSelect = vi.fn(() => new Promise<void>(() => undefined));
    renderField({ action: { label: '+ Add spreadsheet', onSelect } });

    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click((await screen.findAllByRole('option'))[1]);
    fireEvent.click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    fireEvent.click(options[options.length - 1]);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(options[options.length - 1]).toHaveAttribute('aria-disabled', 'true');
  });

  it('shows a disabled action with its hint', () => {
    setState({ status: 'loaded', options: [] });
    const hint = 'Reconnect this Credential to add spreadsheets.';
    renderField({
      action: { label: '+ Add spreadsheet', onSelect: vi.fn(), disabled: true, hint },
    });

    const button = screen.getByRole('button', { name: '+ Add spreadsheet' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(hint);
    expect(screen.getByText(hint)).toBeVisible();
  });

  it('shows the hint under a disabled action in the list, which cannot be picked', async () => {
    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    const onSelect = vi.fn();
    const hint = 'Reconnect this Credential to add spreadsheets.';
    renderField({ action: { label: '+ Add spreadsheet', onSelect, disabled: true, hint } });

    fireEvent.click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    const item = options[options.length - 1];
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item.textContent).toBe(`+ Add spreadsheet${hint}`);

    fireEvent.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('keeps Retry a ghost button on its own row under the text', () => {
    setState({ status: 'error', error: DENIED });
    renderField({ action: { label: '+ Add spreadsheet', onSelect: vi.fn() } });

    const retry = screen.getByRole('button', { name: 'Retry' });
    // Ghost is the only variant without a border or a background.
    expect(retry.className).not.toMatch(/(^|\s)border(\s|$)|bg-background/);
    expect(screen.getByRole('alert')).not.toContainElement(retry);
  });

  it('describes the combobox with the hint of a disabled action', () => {
    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    const hint = 'Reconnect this Credential to add spreadsheets.';
    renderField({
      action: { label: '+ Add spreadsheet', onSelect: vi.fn(), disabled: true, hint },
    });

    expect(screen.getByText(hint)).toBeVisible();
    expect(screen.getByRole('combobox')).toHaveAccessibleDescription(hint);
  });

  it('reports the label of the selected option once the list loads', () => {
    const onLabelChange = vi.fn();
    setState({ status: 'loading' });
    const { rerender } = renderField({ value: 'id-1', onLabelChange });
    expect(onLabelChange).not.toHaveBeenCalled();

    const renderWith = (value: string) => {
      rerender(
        <ConfigurationDynamicOptionsField
          specification={specification}
          configuration={{ SpreadsheetId: value }}
          onValueChange={vi.fn()}
          state={fieldOptions.state}
          onLabelChange={onLabelChange}
        />
      );
    };

    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    renderWith('id-1');
    expect(onLabelChange).toHaveBeenLastCalledWith('Budget 2026');

    renderWith('unknown');
    expect(onLabelChange).toHaveBeenLastCalledWith(undefined);
  });
});

const accountIds = {
  name: 'AccountIDs',
  title: 'Account IDs',
  attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'],
} as ConnectorSpecificationResponseApiDto;

const accounts = [
  { value: '1', label: 'Alpha' },
  { value: '2', label: 'Beta' },
];

const manyOptions = Array.from({ length: 2000 }, (_, index) => ({
  value: String(index),
  label: `Account ${String(index)}`,
}));

function renderList({
  spec = accountIds,
  value = '',
  custom,
  hint,
  warning,
}: {
  spec?: ConnectorSpecificationResponseApiDto;
  value?: string;
  custom?: boolean;
  hint?: string;
  warning?: string;
} = {}) {
  const onValueChange = vi.fn();
  const view = render(
    <>
      <label htmlFor={spec.name}>{spec.title}</label>
      <ConfigurationDynamicOptionsField
        specification={spec}
        configuration={{ [spec.name]: value }}
        onValueChange={onValueChange}
        state={fieldOptions.state}
        custom={custom}
        hint={hint}
        warning={warning}
      />
    </>
  );
  return { ...view, onValueChange };
}

const listbox = () => screen.findAllByRole('option');

// The chips combobox opens on mouse down, as in a browser.
const openList = (input: HTMLElement) => fireEvent.mouseDown(input);

function typeInto(input: HTMLElement, text: string) {
  openList(input);
  fireEvent.change(input, { target: { value: text } });
}

describe('ConfigurationDynamicOptionsField: single fields', () => {
  beforeEach(() => {
    reload.mockReset();
  });

  it('keeps the Google Sheets field without a typed value and disabled while it loads', async () => {
    setState({ status: 'loading' });
    const { unmount } = renderField();
    expect(screen.getByRole('combobox')).toBeDisabled();
    unmount();

    setState({ options: [{ value: 'id-1', label: 'Budget 2026' }] });
    renderField();
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'new' } });
    expect(screen.queryByText('Use "new"')).not.toBeInTheDocument();
  });

  it('says that the Google Sheets list shows only its first values', () => {
    setState({ options: manyOptions, truncated: true });
    renderField();

    expect(screen.getByText('Shows the first 2,000.')).toBeInTheDocument();
  });

  it('saves a typed value in a custom connector field, also before the list can load', async () => {
    const spec = {
      name: 'Account',
      title: 'Account',
      attributes: ['DYNAMIC_OPTIONS'],
    } as ConnectorSpecificationResponseApiDto;

    for (const status of ['waiting', 'loaded'] as const) {
      setState({ status, options: status === 'loaded' ? accounts : [] });
      const { onValueChange, unmount } = renderList({ spec, custom: true });

      const combobox = screen.getByRole('combobox', { name: 'Account' });
      expect(combobox).toBeEnabled();
      fireEvent.click(combobox);
      fireEvent.change(screen.getByPlaceholderText('Search...'), { target: { value: 'acc-9' } });
      fireEvent.click(await screen.findByText('Use "acc-9"'));

      expect(onValueChange).toHaveBeenCalledWith('Account', 'acc-9');
      unmount();
    }
  });

  it('offers no option of the previous Credential while the new list loads', async () => {
    // The hook keeps the previous options while it loads the list of a new Credential.
    setState({ status: 'loading', options: accounts });
    renderList({
      spec: { name: 'Account', title: 'Account', attributes: ['DYNAMIC_OPTIONS'] },
      value: '1',
      custom: true,
    });

    const combobox = screen.getByRole('combobox', { name: 'Account' });
    expect(combobox).toHaveTextContent('Alpha');
    fireEvent.click(combobox);
    expect((await listbox()).map(option => option.textContent)).toEqual(['Alpha (1)']);
    expect(screen.queryByRole('option', { name: /Beta/ })).not.toBeInTheDocument();
  });

  it('clears an optional custom connector field, and shows no clear control on a required one', () => {
    setState({ options: accounts });
    const account = { name: 'Account', title: 'Account', attributes: ['DYNAMIC_OPTIONS'] };

    const { onValueChange, unmount } = renderList({ spec: account, value: '1', custom: true });
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onValueChange).toHaveBeenCalledWith('Account', '');
    unmount();

    renderList({ spec: { ...account, required: true }, value: '1', custom: true });
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('names the values of a custom connector options', () => {
    setState({ options: accounts });
    renderList({
      spec: { name: 'AccountIDs', title: 'Account IDs', attributes: ['DYNAMIC_OPTIONS'] },
      value: 'x',
      custom: true,
    });

    expect(screen.getByRole('alert').textContent).toMatch(
      /^"x" was not found among the available options\./
    );
  });
});

describe('ConfigurationDynamicOptionsField: MULTIPLE fields', () => {
  beforeEach(() => {
    reload.mockReset();
  });

  it('adds a picked value as a chip and saves the comma-joined value', async () => {
    setState({ options: accounts });
    const { onValueChange } = renderList({ value: '1' });

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    openList(screen.getByRole('combobox', { name: 'Account IDs' }));
    const beta = (await listbox()).find(option => option.textContent.startsWith('Beta'));
    fireEvent.click(beta!);

    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '1,2');
  });

  it('removes a chip with its button and with the keyboard', () => {
    setState({ options: accounts });
    const { onValueChange } = renderList({ value: '1, 2' });

    fireEvent.click(screen.getByRole('button', { name: 'Remove Alpha' }));
    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '2');

    const input = screen.getByRole('combobox', { name: 'Account IDs' });
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '1');
  });

  it('finds a value by its label and by itself', async () => {
    setState({ options: accounts });
    renderList();
    const input = screen.getByRole('combobox', { name: 'Account IDs' });

    typeInto(input, 'alp');
    expect((await listbox()).map(option => option.textContent)).toEqual(['Alpha (1)', 'Use "alp"']);

    typeInto(input, '2');
    expect((await listbox()).map(option => option.textContent)).toEqual(['Beta (2)']);
  });

  it('shows the label of a row and the value in muted text when it is different', async () => {
    setState({
      options: [
        { value: '1', label: 'Alpha' },
        { value: '7', label: '7' },
      ],
    });
    renderList();

    openList(screen.getByRole('combobox', { name: 'Account IDs' }));
    const [alpha, seven] = await listbox();
    expect(alpha.textContent).toBe('Alpha (1)');
    expect(screen.getByText('(1)')).toHaveClass('text-muted-foreground');
    expect(seven.textContent).toBe('7');
  });

  it('adds typed text as chips, split on commas and semicolons', async () => {
    setState({ options: accounts });
    const { onValueChange } = renderList({ value: '1' });

    typeInto(screen.getByRole('combobox', { name: 'Account IDs' }), '99');
    fireEvent.click(await screen.findByText('Use "99"'));
    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '1,99');

    // The picked 1 is not added twice.
    typeInto(screen.getByRole('combobox', { name: 'Account IDs' }), '1, 2;3');
    fireEvent.click(await screen.findByText('Use "1, 2;3"'));
    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '1,2,3');
  });

  it.each([
    ['waits for a Credential', { status: 'waiting', options: [] }],
    ['loads, with the old options kept', { status: 'loading', options: accounts }],
    ['failed', { status: 'error', options: [], error: 'Failed' }],
    ['is empty', { status: 'loaded', options: [] }],
  ] as const)(
    'keeps typed text as chips when the member leaves the field while the list %s',
    async (_, state) => {
      setState({ ...state, options: [...state.options] });
      const { onValueChange } = renderList({ value: '1' });
      const input = screen.getByRole('combobox', { name: 'Account IDs' });

      typeInto(input, '99; 2');
      fireEvent.blur(input);
      expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '1,99,2');
      await waitFor(() => {
        expect(input).toHaveValue('');
      });

      onValueChange.mockClear();
      typeInto(input, '1');
      fireEvent.blur(input);
      expect(onValueChange).not.toHaveBeenCalled();
    }
  );

  it('reads typed text as a search in a loaded list, so leaving the field adds no chip', () => {
    setState({ options: accounts });
    const { onValueChange } = renderList({ value: '1' });
    const input = screen.getByRole('combobox', { name: 'Account IDs' });

    typeInto(input, 'Shop');
    fireEvent.blur(input);

    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Remove Shop' })).not.toBeInTheDocument();
  });

  it('shows a stored value that the list does not hold, with the missing alert', () => {
    setState({ options: accounts });
    renderList({ value: '1,77' });

    expect(screen.getByText('77')).toBeInTheDocument();
    expect(screen.getByRole('alert').textContent).toBe(
      '"77" was not found among the available accounts. Pick another one or check the settings above.'
    );
  });

  it('reads a saved value split by semicolons as separate chips', () => {
    setState({ options: accounts });
    renderList({ value: '1;2' });

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('matches stored values with the field parse rule', async () => {
    setState({ options: [{ value: '1234567890', label: 'Main customer' }] });
    const googleAds = {
      name: 'CustomerId',
      title: 'Customer ID',
      attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'],
      parse: { strip: '-' },
    } as ConnectorSpecificationResponseApiDto;
    const { unmount, onValueChange } = renderList({ spec: googleAds, value: '123-456-7890' });
    expect(screen.getByText('Main customer')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The matching row is the picked value, so a click on it removes the value.
    openList(screen.getByRole('combobox', { name: 'Customer ID' }));
    const [row] = await listbox();
    expect(row).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(row);
    expect(onValueChange).toHaveBeenLastCalledWith('CustomerId', '');
    unmount();

    setState({ options: [{ value: '5', label: 'Ads account' }] });
    const linkedIn = {
      name: 'AccountURNs',
      title: 'Account URNs',
      attributes: ['DYNAMIC_OPTIONS', 'MULTIPLE'],
      parse: { prefix: 'urn:li:sponsoredAccount:' },
    } as ConnectorSpecificationResponseApiDto;
    const second = renderList({ spec: linkedIn, value: 'urn:li:sponsoredAccount:5' });
    expect(screen.getByText('Ads account')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    second.unmount();

    renderList({ value: 'act_5' });
    expect(screen.getByText('act_5')).toBeInTheDocument();
    expect(screen.getByRole('alert').textContent).toMatch(/^"act_5" was not found/);
  });

  it('says that the list shows only its first values and a value can be typed', () => {
    setState({ options: manyOptions, truncated: true });
    const { unmount } = renderList();
    expect(
      screen.getByText('Shows the first 2,000. Type a value that is not in the list.')
    ).toBeInTheDocument();
    unmount();

    setState({ options: manyOptions, truncated: false });
    renderList();
    expect(screen.queryByText(/Shows the first/)).not.toBeInTheDocument();
  });

  it('does not flag a saved value as not found when the list is cut', () => {
    setState({ options: manyOptions, truncated: true });
    const { unmount } = renderList({ value: '1,9999' });
    expect(screen.getByText('9999')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Account IDs' })).not.toHaveAttribute(
      'aria-invalid',
      'true'
    );
    unmount();

    const custom = {
      name: 'Account',
      title: 'Account',
      attributes: ['DYNAMIC_OPTIONS'],
    } as ConnectorSpecificationResponseApiDto;
    const second = renderList({ spec: custom, value: '9999', custom: true });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    second.unmount();

    // The Google Sheets field keeps its display.
    renderField({ value: 'past-the-cut' });
    expect(screen.getByRole('alert').textContent).toMatch(/^"past-the-cut" was not found/);
  });

  it('asks to try again after a refusal that a moment can clear, and keeps typing open', async () => {
    setState({ status: 'error', error: 'Busy', errorKind: 'retryable' });
    const { onValueChange } = renderList();

    expect(screen.getByRole('alert').textContent).toBe('Could not load the list. Try again.');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(reload).toHaveBeenCalledTimes(1);

    typeInto(screen.getByRole('combobox', { name: 'Account IDs' }), '5');
    fireEvent.click(await screen.findByText('Use "5"'));
    expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '5');
  });

  it('keeps the line of any other error', () => {
    setState({ status: 'error', error: 'Network down', errorKind: 'other' });
    renderList();

    expect(screen.getByRole('alert').textContent).toBe(
      'Could not load the list of accounts. Network down.'
    );
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('names the chips with the previous list but offers none of it while the new list loads', async () => {
    // The hook keeps the previous options while it loads the list of a new Credential.
    setState({ status: 'loading', options: accounts });
    const { onValueChange } = renderList({ value: '1' });

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    const input = screen.getByRole('combobox', { name: 'Account IDs' });
    openList(input);
    expect(await screen.findByText('Loading accounts...')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Beta/ })).not.toBeInTheDocument();

    typeInto(input, '2');
    expect((await listbox()).map(option => option.textContent)).toEqual(['Use "2"']);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('takes a typed value while the list waits or loads', async () => {
    for (const status of ['waiting', 'loading'] as const) {
      setState({ status });
      const { onValueChange, unmount } = renderList();

      const input = screen.getByRole('combobox', { name: 'Account IDs' });
      expect(input).toBeEnabled();
      typeInto(input, '42');
      fireEvent.click(await screen.findByText('Use "42"'));
      expect(onValueChange).toHaveBeenLastCalledWith('AccountIDs', '42');
      unmount();
    }
  });
});

describe('ConfigurationDynamicOptionsField: fill-in lines', () => {
  const hint = 'Only account available.';
  const warning = 'Pick accounts of one customer. The connector reads one Customer ID.';

  it('describes a single and a MULTIPLE field with the fill-in hint and the warning', () => {
    setState({ options: accounts });
    const single = { name: 'Account', title: 'Account', attributes: ['DYNAMIC_OPTIONS'] };
    for (const spec of [single as ConnectorSpecificationResponseApiDto, accountIds]) {
      const { unmount } = renderList({ spec, value: '1', hint, warning });

      expect(screen.getByText(warning)).toHaveClass('text-warning');
      // A warning that appears after a pick is read out without moving focus.
      expect(screen.getByText(warning)).toHaveAttribute('role', 'status');
      expect(screen.getByRole('combobox', { name: spec.title })).toHaveAccessibleDescription(
        `${hint} ${warning}`
      );
      unmount();
    }
  });
});
