import { useEffect } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BuilderProvider } from '../shared/model/context/BuilderProvider';
import { useBuilder } from '../shared/model/hooks/useBuilder';
import { createEmptyManifest, type BuilderManifest } from '../shared/model/manifest.types';
import { GeneralEditor } from './components/GeneralEditor';

const WARNING =
  'Requests to this address are not encrypted: others on the network can read the keys and the data. Use https:// if the API supports it.';

function Seed({ baseUrl }: { baseUrl: unknown }) {
  const { setManifest } = useBuilder();
  useEffect(() => {
    setManifest({ ...createEmptyManifest(), baseUrl } as BuilderManifest);
  }, [setManifest, baseUrl]);
  return null;
}

const renderEditor = (baseUrl: unknown = '') =>
  render(
    <BuilderProvider>
      <Seed baseUrl={baseUrl} />
      <GeneralEditor />
    </BuilderProvider>
  );
const baseUrlInput = () => screen.getByRole('textbox', { name: 'Base URL' });
const typeBaseUrl = (value: string) => {
  fireEvent.change(baseUrlInput(), { target: { value } });
};

describe('GeneralEditor', () => {
  it('warns under a Base URL that uses plain HTTP and reads the warning out with the input', () => {
    renderEditor();
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();

    typeBaseUrl('http://tracker.example.com');

    expect(screen.getByRole('status')).toHaveTextContent(WARNING);
    // The name stays "Base URL": the warning is a description, not a part of the label.
    expect(baseUrlInput()).toHaveAccessibleDescription(WARNING);
  });

  it('takes the warning away when the Base URL uses HTTPS', () => {
    renderEditor();
    typeBaseUrl('http://tracker.example.com');
    typeBaseUrl('https://tracker.example.com');

    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-describedby');
  });

  // Import JSON and Code mode let any JSON through.
  it('renders a manifest whose Base URL is not a string, without a warning', () => {
    renderEditor(42);

    expect(baseUrlInput()).toHaveValue('42');
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
  });
});
