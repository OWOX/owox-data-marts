import { describe, it, expect, vi } from 'vitest';
import {
  createContext,
  useContext,
  useReducer,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
} from 'react';
import { render, screen, within, fireEvent, act } from '@testing-library/react';
import { ParametersEditor } from './ParametersEditor';
import { BuilderContext } from '../../shared/model/context/context';
import { builderReducer, initialBuilderState } from '../../shared/model/context/reducer';
import {
  BuilderActionType,
  type BuilderAction,
  type BuilderState,
} from '../../shared/model/context/types';
import { createEmptyManifest, type ManifestParameter } from '../../shared/model/manifest.types';
import { addParameter } from '../parameters-test-helpers';

// Radix's DropdownMenu never opens under this environment's pointer-events, so the row
// kebab is replaced by a shim with the same open/close contract. ParameterRowActions is
// the ONLY component in this tree that uses the menu, so nothing else is affected.
// As Radix does, a closing menu calls onCloseAutoFocus one tick later and then gives focus
// back to the trigger, unless the handler prevented it.
interface MenuState {
  open: boolean;
  toggle: () => void;
  close: () => void;
  trigger: RefObject<HTMLDivElement | null>;
  closeAutoFocus: RefObject<((event: Event) => void) | undefined>;
}
const MenuCtx = createContext<MenuState | null>(null);
const useMenu = () => useContext(MenuCtx)!;

vi.mock('@owox/ui/components/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => {
    const [open, setOpen] = useState(false);
    const trigger = useRef<HTMLDivElement>(null);
    const closeAutoFocus = useRef<((event: Event) => void) | undefined>(undefined);
    const close = () => {
      setOpen(false);
      setTimeout(() => {
        const event = new Event('focusScope.autoFocusOnUnmount', { cancelable: true });
        closeAutoFocus.current?.(event);
        if (!event.defaultPrevented) trigger.current?.querySelector('button')?.focus();
      }, 0);
    };
    return (
      <MenuCtx.Provider
        value={{
          open,
          toggle: () => {
            setOpen(o => !o);
          },
          close,
          trigger,
          closeAutoFocus,
        }}
      >
        {children}
      </MenuCtx.Provider>
    );
  },
  DropdownMenuTrigger: ({ children }: { children: ReactNode; asChild?: boolean }) => {
    const { toggle, trigger } = useMenu();
    return (
      <div ref={trigger} onClick={toggle}>
        {children}
      </div>
    );
  },
  DropdownMenuContent: ({
    children,
    onCloseAutoFocus,
  }: {
    children: ReactNode;
    onCloseAutoFocus?: (event: Event) => void;
  }) => {
    const { open, closeAutoFocus } = useMenu();
    closeAutoFocus.current = onCloseAutoFocus;
    return open ? <div>{children}</div> : null;
  },
  DropdownMenuItem: ({
    children,
    onClick,
    onSelect,
  }: {
    children: ReactNode;
    onClick?: () => void;
    onSelect?: (event: Event) => void;
  }) => {
    const { close } = useMenu();
    return (
      <div
        role='menuitem'
        onClick={() => {
          onClick?.();
          onSelect?.(new Event('select'));
          close();
        }}
      >
        {children}
      </div>
    );
  },
  DropdownMenuSeparator: () => <hr />,
}));

// Snapshot of the (fake) store's state as of the most recent render, so tests can assert
// on what actually landed in `manifest.parameters` — not only on what's shown in the DOM.
// Held in an object so the Harness component below mutates a property rather than
// reassigning an outer binding, which the react-hooks lint rules forbid.
const latest: { state?: BuilderState; dispatch?: Dispatch<BuilderAction> } = {};

/** Minimal stand-in for `BuilderProvider` that lets a test seed `manifest.parameters` up
 * front — `BuilderProvider` itself always starts from `createEmptyManifest()`, with no way
 * to inject existing parameters before the first render. */
function Harness({ parameters }: { parameters: Record<string, ManifestParameter> }) {
  const [state, dispatch] = useReducer(builderReducer, {
    ...initialBuilderState,
    manifest: { ...createEmptyManifest(), parameters },
  });
  latest.state = state;
  latest.dispatch = dispatch;
  return (
    <BuilderContext.Provider value={{ state, dispatch, codeEdits: { current: null } }}>
      <ParametersEditor />
    </BuilderContext.Provider>
  );
}

function renderWithParameters(parameters: Record<string, ManifestParameter> = {}) {
  latest.state = undefined;
  return render(<Harness parameters={parameters} />);
}

// The engine auto-injects these two into every manifest at parse time (see
// AdvancedParametersEditor.tsx's own doc comment); the Advanced Parameters card is their
// sole editor, so representative values are enough — the exact shape isn't under test here.
const REIMPORT_PARAM: ManifestParameter = {
  requiredType: 'number',
  isRequired: true,
  default: 2,
  label: 'Reimport Lookback Window',
  attributes: ['ADVANCED'],
};
const CREATE_EMPTY_PARAM: ManifestParameter = {
  requiredType: 'boolean',
  isRequired: false,
  default: true,
  label: 'Create Empty Tables',
  attributes: ['ADVANCED'],
};

describe('ParametersEditor — engine-managed advanced params stay out of the generic table', () => {
  it('does not render ReimportLookbackWindow/CreateEmptyTables as rows, but still renders a normal custom param', () => {
    renderWithParameters({
      ReimportLookbackWindow: REIMPORT_PARAM,
      CreateEmptyTables: CREATE_EMPTY_PARAM,
      VsCurrency: { requiredType: 'string', isRequired: false, default: 'usd' },
    });

    const editor = screen.getByTestId('parameters-editor');
    expect(within(editor).queryByTestId('param-ReimportLookbackWindow')).toBeNull();
    expect(within(editor).queryByTestId('param-CreateEmptyTables')).toBeNull();
    expect(within(editor).getByTestId('param-VsCurrency')).toBeInTheDocument();
  });

  it('shows the empty-table state when the two managed params are the only entries in manifest.parameters', () => {
    renderWithParameters({
      ReimportLookbackWindow: REIMPORT_PARAM,
      CreateEmptyTables: CREATE_EMPTY_PARAM,
    });
    expect(screen.getByText('No parameters yet — add one above.')).toBeInTheDocument();
  });

  it('keeps both params out of the table after they are written via the Advanced Parameters card', () => {
    renderWithParameters({});
    // The Advanced Parameters card writes parameters.ReimportLookbackWindow /
    // .CreateEmptyTables directly on edit (see AdvancedParametersEditor.tsx) — this must
    // not surface them as rows in the generic table above.
    fireEvent.change(screen.getByLabelText('Reimport Lookback Window'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Create Empty Tables' }));

    expect(latest.state?.manifest.parameters.ReimportLookbackWindow.default).toBe(5);
    expect(latest.state?.manifest.parameters.CreateEmptyTables.default).toBe(false);

    const editor = screen.getByTestId('parameters-editor');
    expect(within(editor).queryByTestId('param-ReimportLookbackWindow')).toBeNull();
    expect(within(editor).queryByTestId('param-CreateEmptyTables')).toBeNull();
  });

  it('editing an unrelated custom param does not drop the two managed params from manifest.parameters', () => {
    // Regression guard: the generic table's commit() rebuilds the whole `parameters`
    // record from its own rows, which by design never include the two managed keys — so
    // it must carry their current values forward rather than silently wiping them out.
    renderWithParameters({
      ReimportLookbackWindow: REIMPORT_PARAM,
      CreateEmptyTables: CREATE_EMPTY_PARAM,
      VsCurrency: { requiredType: 'string', isRequired: false, default: 'usd' },
    });

    fireEvent.click(screen.getByRole('checkbox', { name: 'VsCurrency required' }));

    expect(latest.state?.manifest.parameters.ReimportLookbackWindow).toEqual(REIMPORT_PARAM);
    expect(latest.state?.manifest.parameters.CreateEmptyTables).toEqual(CREATE_EMPTY_PARAM);
    expect(latest.state?.manifest.parameters.VsCurrency.isRequired).toBe(true);
  });
});

describe('ParametersEditor — duplicate names', () => {
  // `commit` keys the manifest by name, so two rows called the same thing collapse to one
  // entry and the first row's whole configuration is gone. The row survives in local state,
  // so the table keeps showing both until a reload — the author has to be told which rows
  // are colliding rather than discovering the loss later.
  it('flags every row in a duplicate-name group', () => {
    renderWithParameters({});
    addParameter('VsCurrency');
    addParameter('VsCurrency');
    addParameter('Unique');

    expect(screen.getAllByLabelText('Duplicate parameter name')).toHaveLength(2);
  });

  it('counts duplicate rows in the toolbar invalid count, alongside blank names', () => {
    renderWithParameters({});
    addParameter('VsCurrency');
    addParameter('VsCurrency');
    // A third, still-unnamed row: the count has to cover both kinds of invalid row.
    fireEvent.click(screen.getAllByRole('button', { name: /add parameter/i })[0]);

    const editor = screen.getByTestId('parameters-editor');
    expect(within(editor).getByText('3')).toBeInTheDocument();
  });

  it('does not flag a name that appears only once', () => {
    renderWithParameters({
      VsCurrency: { requiredType: 'string', isRequired: false },
      Days: { requiredType: 'number', isRequired: false },
    });
    expect(screen.queryByLabelText('Duplicate parameter name')).toBeNull();
  });

  it('clears the flag once one of the colliding rows is renamed', () => {
    renderWithParameters({});
    addParameter('VsCurrency');
    addParameter('VsCurrency');
    expect(screen.getAllByLabelText('Duplicate parameter name')).toHaveLength(2);

    // Both rows show the same text, so drive the second one's cell directly.
    fireEvent.click(screen.getAllByText('VsCurrency')[1]);
    const textarea = screen.getAllByRole('textbox').find(el => el.tagName === 'TEXTAREA');
    if (!textarea) throw new Error('EditableText textarea not found');
    fireEvent.change(textarea, { target: { value: 'Days' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));

    expect(screen.queryByLabelText('Duplicate parameter name')).toBeNull();
    expect(Object.keys(latest.state?.manifest.parameters ?? {})).toEqual(['VsCurrency', 'Days']);
  });
});

describe('ParametersEditor — names the engine refuses', () => {
  // The engine accepts only letters, digits and underscores, starting with a letter; until
  // the table said so, such a name surfaced only as a refused test run.
  it('flags the row with the rule and a fixed name, and counts it', () => {
    renderWithParameters({});
    addParameter('Api Key');
    addParameter('Days');

    const flag = screen.getByLabelText('Invalid parameter name');
    expect(flag.closest('[title]')?.getAttribute('title')).toContain('Api_Key');
    expect(within(screen.getByTestId('parameters-editor')).getByText('1')).toBeInTheDocument();
  });

  it('does not flag a valid name', () => {
    renderWithParameters({ ApiKey: { requiredType: 'string', isRequired: false } });
    expect(screen.queryByLabelText('Invalid parameter name')).toBeNull();
  });
});

// A parameter is a template token: {{ parameters.X }} may be referenced from request URLs,
// headers, query params and the auth block, and nothing rewrites or flags those references
// when it disappears. The old control was a bare trash icon that deleted on one click.
describe('ParametersEditor — row actions', () => {
  const paramNames = () => Object.keys(latest.state?.manifest.parameters ?? {});

  function openRowMenu(name: string) {
    fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete parameter/i }));
  }

  it('deletes through the kebab menu once the deletion is confirmed', () => {
    renderWithParameters({});
    addParameter('VsCurrency');
    addParameter('Days');

    openRowMenu('VsCurrency');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect(paramNames()).toEqual(['Days']);
  });

  it('keeps the parameter while the confirmation is still open', () => {
    renderWithParameters({});
    addParameter('VsCurrency');

    openRowMenu('VsCurrency');

    expect(screen.getByText(/will stop resolving/i)).toBeInTheDocument();
    expect(paramNames()).toEqual(['VsCurrency']);
  });

  it('keeps the parameter when the confirmation is cancelled', () => {
    renderWithParameters({});
    addParameter('VsCurrency');

    openRowMenu('VsCurrency');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(paramNames()).toEqual(['VsCurrency']);
  });
});

/** Picks the menu entry; the section opens once the menu has closed. */
async function openOptionsFrom(name: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: /options from api/i }));
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe('ParametersEditor — Options from API', () => {
  it('writes the section to parameters.X.optionsFrom and keeps the row', async () => {
    renderWithParameters({ Account: { requiredType: 'string', isRequired: false } });
    const cell = screen.getByTestId('param-Account');

    await openOptionsFrom('Account');
    expect(screen.getByTestId('options-from-section')).toBeInTheDocument();
    expect(latest.state?.manifest.parameters.Account.optionsFrom).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText('/v1/items'), {
      target: { value: '/v1/accounts' },
    });
    fireEvent.change(screen.getByLabelText('Option value'), {
      target: { value: '{{ record.id }}' },
    });
    fireEvent.change(screen.getByLabelText('Option label'), {
      target: { value: '{{ record.name }}' },
    });

    const optionsFrom = latest.state?.manifest.parameters.Account.optionsFrom;
    expect(optionsFrom?.request.path).toBe('/v1/accounts');
    expect(optionsFrom?.value).toBe('{{ record.id }}');
    expect(optionsFrom?.label).toBe('{{ record.name }}');
    // Same DOM node: the row was not rebuilt under a new id by the outside write.
    expect(screen.getByTestId('param-Account')).toBe(cell);
    expect(screen.getByTestId('options-from-section')).toBeInTheDocument();
  });

  it('keeps a table edit made after a section edit', async () => {
    renderWithParameters({ Account: { requiredType: 'string', isRequired: false } });
    await openOptionsFrom('Account');
    fireEvent.change(screen.getByLabelText('Option value'), {
      target: { value: '{{ record.id }}' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Account required' }));
    expect(latest.state?.manifest.parameters.Account.optionsFrom?.value).toBe('{{ record.id }}');
    expect(latest.state?.manifest.parameters.Account.isRequired).toBe(true);
  });

  it('removes the section from the manifest', async () => {
    renderWithParameters({
      Account: {
        requiredType: 'string',
        isRequired: false,
        optionsFrom: { request: { method: 'GET', path: '/a' }, value: '{{ record.id }}' },
      },
    });
    await openOptionsFrom('Account');
    fireEvent.click(screen.getByRole('button', { name: /remove options from api/i }));
    expect(latest.state?.manifest.parameters.Account.optionsFrom).toBeUndefined();
  });
});

describe('ParametersEditor — rows the manifest cannot hold', () => {
  it('keeps a blank row and both rows of a duplicate name when the section writes', async () => {
    renderWithParameters({ Account: { requiredType: 'string', isRequired: false } });
    addParameter('Days');
    addParameter('Days');
    fireEvent.click(screen.getAllByRole('button', { name: /add parameter/i })[0]);
    await openOptionsFrom('Account');

    fireEvent.change(screen.getByLabelText('Option value'), {
      target: { value: '{{ record.id }}' },
    });

    expect(latest.state?.manifest.parameters.Account.optionsFrom?.value).toBe('{{ record.id }}');
    expect(screen.getAllByLabelText('Duplicate parameter name')).toHaveLength(2);
    expect(screen.getByText('Parameter name')).toBeInTheDocument();
    expect(within(screen.getByTestId('parameters-editor')).getByText('3')).toBeInTheDocument();
  });
});

describe('ParametersEditor — writes from outside the table', () => {
  it('drops both rows of a duplicate name that the write removes', () => {
    renderWithParameters({});
    addParameter('A');
    addParameter('A');

    // As Code mode or an AI apply replaces the parameters.
    act(() => {
      latest.dispatch?.({
        type: BuilderActionType.SET_PATH,
        payload: {
          path: ['parameters'],
          value: { B: { requiredType: 'string', isRequired: false } },
        },
      });
    });

    expect(screen.queryByText('A')).toBeNull();
    expect(screen.getByText('B')).toBeInTheDocument();
    expect(screen.queryByLabelText('Duplicate parameter name')).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'B required' }));
    expect(latest.state?.manifest.parameters).toEqual({
      B: { requiredType: 'string', isRequired: true },
    });
  });
});

describe('ParametersEditor — Options from API visibility', () => {
  const withOptions: ManifestParameter = {
    requiredType: 'string',
    isRequired: false,
    optionsFrom: { request: { method: 'GET', path: '/a' }, value: '{{ record.id }}' },
  };

  it('marks only the rows that have optionsFrom', () => {
    renderWithParameters({ A: withOptions, B: { requiredType: 'string', isRequired: false } });
    expect(within(screen.getByTestId('param-A')).getByLabelText('Options from API')).toBeTruthy();
    expect(within(screen.getByTestId('param-B')).queryByLabelText('Options from API')).toBeNull();
  });

  it('offers Options from API only for a string row that is not SECRET and has no static list', () => {
    const rows: [ManifestParameter, number][] = [
      [{ requiredType: 'string', isRequired: false }, 1],
      [{ requiredType: 'number', isRequired: false }, 0],
      [{ requiredType: 'string', isRequired: false, attributes: ['SECRET'] }, 0],
      [{ requiredType: 'string', isRequired: false, options: ['eu', 'us'] }, 0],
    ];
    for (const [param, offered] of rows) {
      const { unmount } = renderWithParameters({ P: param });
      fireEvent.click(screen.getByRole('button', { name: 'Actions for P' }));
      expect(screen.queryAllByRole('menuitem', { name: 'Options from API' })).toHaveLength(offered);
      unmount();
    }
  });

  it('keeps Edit options from API on a row whose block the engine refuses, so it can be removed', () => {
    renderWithParameters({ N: { ...withOptions, requiredType: 'number' } });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for N' }));
    expect(screen.getByRole('menuitem', { name: 'Edit options from API' })).toBeTruthy();
  });

  it('labels the menu entry by whether the row has optionsFrom', () => {
    renderWithParameters({ A: withOptions, B: { requiredType: 'string', isRequired: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for A' }));
    expect(screen.getByRole('menuitem', { name: 'Edit options from API' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Actions for B' }));
    expect(screen.getByRole('menuitem', { name: 'Options from API' })).toBeTruthy();
  });

  it('names the parameter in the card heading and keeps focus on the card after the menu closes', async () => {
    vi.useFakeTimers();
    try {
      renderWithParameters({ A: withOptions });
      fireEvent.click(screen.getByRole('button', { name: 'Actions for A' }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Edit options from API' }));
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      const card = screen.getByRole('region', { name: 'Options from API: A' });
      expect(document.activeElement).toBe(card);
    } finally {
      vi.useRealTimers();
    }
  });
});
