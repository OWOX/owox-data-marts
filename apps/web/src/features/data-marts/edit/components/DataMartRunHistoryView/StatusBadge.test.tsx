// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusBadge } from './StatusBadge';
import { DataMartRunStatus, DataMartRunType } from '../../../shared';

describe('StatusBadge', () => {
  it('renders a live pulse on the running badge', () => {
    const { container } = render(
      <StatusBadge status={DataMartRunStatus.RUNNING} type={DataMartRunType.CONNECTOR} />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(container.querySelector('.animate-ping')).not.toBeNull();
  });

  it('does not render a pulse on a finished badge', () => {
    const { container } = render(
      <StatusBadge status={DataMartRunStatus.SUCCESS} type={DataMartRunType.CONNECTOR} />
    );
    expect(screen.getByText('Success')).toBeInTheDocument();
    expect(container.querySelector('.animate-ping')).toBeNull();
  });

  it('shows an interrupted connector run as Running', () => {
    const { container } = render(
      <StatusBadge status={DataMartRunStatus.INTERRUPTED} type={DataMartRunType.CONNECTOR} />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('Interrupted')).toBeNull();
    expect(container.querySelector('.animate-ping')).not.toBeNull();
  });

  it('shows a resumed connector run that waits for a worker as Running', () => {
    render(
      <StatusBadge
        status={DataMartRunStatus.PENDING}
        type={DataMartRunType.CONNECTOR}
        startedAt={new Date()}
      />
    );
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('keeps Pending for a connector run that has not started', () => {
    render(<StatusBadge status={DataMartRunStatus.PENDING} type={DataMartRunType.CONNECTOR} />);
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });

  it('keeps the Interrupted badge for other run types', () => {
    render(<StatusBadge status={DataMartRunStatus.INTERRUPTED} type={DataMartRunType.HTTP_DATA} />);
    expect(screen.getByText('Interrupted')).toBeInTheDocument();
  });
});
