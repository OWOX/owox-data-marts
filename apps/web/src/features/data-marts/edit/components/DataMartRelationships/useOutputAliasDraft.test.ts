import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceEntry } from './source-entries';
import { useOutputAliasDraft } from './useOutputAliasDraft';

const source: SourceEntry = {
  aliasPath: 'customers',
  title: 'Customers',
  alias: 'customers',
  depth: 0,
  fieldCount: 2,
  overrideCount: 0,
  isIncluded: true,
  fields: [],
  dataMartId: 'customers-dm',
};

describe('useOutputAliasDraft', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('saves the inherited title as an Output Alias only when the user enters it', () => {
    const onAliasChange = vi.fn();
    const { result, rerender, unmount } = renderHook(
      ({ title }) =>
        useOutputAliasDraft({ ...source, alias: undefined, title }, title, onAliasChange),
      { initialProps: { title: 'Customers' } }
    );
    expect(result.current).toMatchObject({
      value: '',
      placeholder: 'Customers',
      savedValue: 'Customers',
    });
    rerender({ title: 'Partners' });
    expect(result.current).toMatchObject({
      value: '',
      placeholder: 'Partners',
      savedValue: 'Partners',
    });
    act(() => {
      result.current.onBlur();
    });
    expect(onAliasChange).not.toHaveBeenCalled();
    act(() => {
      result.current.onChange('Partners');
    });
    act(() => {
      result.current.onBlur();
    });
    unmount();
    expect(onAliasChange).toHaveBeenCalledOnce();
    expect(onAliasChange).toHaveBeenCalledWith(
      expect.objectContaining({ aliasPath: 'customers' }),
      'Partners'
    );
  });

  it('keeps the inherited alias when the user types a character and deletes it', () => {
    const onAliasChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useOutputAliasDraft({ ...source, alias: undefined }, 'Customers', onAliasChange)
    );
    const initialValue = result.current.value;
    act(() => {
      result.current.onChange(initialValue + 'x');
    });
    act(() => {
      result.current.onChange(initialValue);
    });
    act(() => {
      result.current.onBlur();
    });
    unmount();
    expect(onAliasChange).not.toHaveBeenCalled();
  });

  it('preserves new text when autosave confirms a cleared alias', () => {
    vi.useFakeTimers();
    const onAliasChange = vi.fn();
    const initialProps: Pick<SourceEntry, 'alias'> = { alias: 'Accounts' };
    const { result, rerender, unmount } = renderHook(
      ({ alias }) => useOutputAliasDraft({ ...source, alias }, 'Customers', onAliasChange),
      { initialProps }
    );
    act(() => {
      result.current.onChange('');
    });
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onAliasChange.mock.calls.map(([, value]) => value)).toEqual(['']);
    expect(result.current.value).toBe('');
    act(() => {
      result.current.onChange('B');
    });
    rerender({});
    expect(result.current.value).toBe('B');
    act(() => {
      result.current.onChange(result.current.value + 'uyers');
    });
    act(() => {
      result.current.onBlur();
    });
    unmount();
    expect(onAliasChange.mock.calls.map(([, value]) => value)).toEqual(['', 'Buyers']);
  });

  it('saves a rename still waiting for its typing pause when it unmounts', () => {
    const onAliasChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useOutputAliasDraft(source, 'Customers', onAliasChange)
    );

    act(() => {
      result.current.onChange('buyers');
    });
    expect(onAliasChange).not.toHaveBeenCalled();

    // The panel closes, with Escape, before the pause is over.
    unmount();

    expect(onAliasChange).toHaveBeenCalledOnce();
    expect(onAliasChange).toHaveBeenCalledWith(source, 'buyers');
  });

  it('sends nothing on unmount when the alias was not edited or is saved already', () => {
    const onAliasChange = vi.fn();
    const untouched = renderHook(() => useOutputAliasDraft(source, 'Customers', onAliasChange));
    untouched.unmount();

    const saved = renderHook(() => useOutputAliasDraft(source, 'Customers', onAliasChange));
    act(() => {
      saved.result.current.onChange('buyers');
    });
    act(() => {
      saved.result.current.onBlur();
    });
    saved.unmount();

    expect(onAliasChange).toHaveBeenCalledOnce();
  });
});
