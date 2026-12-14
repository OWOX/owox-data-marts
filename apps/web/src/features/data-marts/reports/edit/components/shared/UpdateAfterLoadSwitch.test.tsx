import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { DataDestinationType } from '../../../../../data-destination/shared/enums';
import { DataMartDefinitionType } from '../../../../shared';
import { UpdateAfterLoadSwitch } from './UpdateAfterLoadSwitch';

function renderSwitch(props: Partial<Parameters<typeof UpdateAfterLoadSwitch>[0]> = {}) {
  return render(
    <UpdateAfterLoadSwitch
      dataMartType={DataMartDefinitionType.CONNECTOR}
      destinationType={DataDestinationType.GOOGLE_SHEETS}
      value={false}
      onChange={vi.fn()}
      {...props}
    />
  );
}

describe('UpdateAfterLoadSwitch', () => {
  it.each([
    DataDestinationType.GOOGLE_SHEETS,
    DataDestinationType.EMAIL,
    DataDestinationType.SLACK,
  ])('is shown for a connector Data Mart and %s', destinationType => {
    renderSwitch({ destinationType });

    expect(screen.getByRole('switch', { name: 'Update after each data load' })).toBeInTheDocument();
  });

  it('is hidden for a Data Mart that is not a connector', () => {
    renderSwitch({ dataMartType: DataMartDefinitionType.SQL });

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it('is hidden while the Data Mart type is unknown', () => {
    renderSwitch({ dataMartType: null });

    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
  });

  it.each([DataDestinationType.LOOKER_STUDIO, DataDestinationType.EXCEL])(
    'is hidden for the pull-based %s',
    destinationType => {
      renderSwitch({ destinationType });

      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    }
  );

  it('reports the new value on toggle', () => {
    const onChange = vi.fn();
    renderSwitch({ onChange });

    fireEvent.click(screen.getByRole('switch'));

    expect(onChange).toHaveBeenCalledWith(true);
  });

  const openDetails = () => {
    fireEvent.click(screen.getByRole('button', { name: 'When does the report run?' }));
  };

  it('explains what runs in a collapsed section', () => {
    renderSwitch();
    expect(screen.queryByText(/including partial loads, manual runs/)).not.toBeInTheDocument();

    openDetails();

    expect(screen.getByText(/including partial loads, manual runs/)).toBeInTheDocument();
    expect(screen.getByText(/the report runs once more after/)).toBeInTheDocument();
  });

  it('mentions the Send always option only where a send condition exists', () => {
    const { unmount } = renderSwitch({ hasSendCondition: true });
    openDetails();
    expect(screen.getByText(/With 'Send always', each run posts a message/)).toBeInTheDocument();
    unmount();

    renderSwitch();
    openDetails();
    expect(screen.queryByText(/Send always/)).not.toBeInTheDocument();
  });
});
