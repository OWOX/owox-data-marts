import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AwsRegionCombobox } from './AwsRegionCombobox';

describe('AwsRegionCombobox', () => {
  it('picks a region from the list', async () => {
    const onValueChange = vi.fn();
    render(<AwsRegionCombobox value='' onValueChange={onValueChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.click(await screen.findByRole('option', { name: /eu-north-1/ }));
    expect(onValueChange).toHaveBeenCalledWith('eu-north-1');
  });

  it('normalizes a typed region', async () => {
    const onValueChange = vi.fn();
    render(<AwsRegionCombobox value='' onValueChange={onValueChange} />);
    fireEvent.click(screen.getByRole('combobox'));
    fireEvent.change(await screen.findByPlaceholderText('Search or enter a region'), {
      target: { value: 'EU-WEST-9 ' },
    });
    fireEvent.click(await screen.findByRole('option', { name: 'Use "EU-WEST-9"' }));
    expect(onValueChange).toHaveBeenCalledWith('eu-west-9');
  });

  it('shows a saved region that is not in the list', () => {
    render(<AwsRegionCombobox value='cn-north-1' onValueChange={vi.fn()} />);
    expect(screen.getByRole('combobox')).toHaveTextContent('cn-north-1');
  });
});
