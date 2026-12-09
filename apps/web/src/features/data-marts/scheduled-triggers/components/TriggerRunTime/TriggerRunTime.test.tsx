import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TriggerRunTime } from './TriggerRunTime';

const DATE = '2026-12-14T06:00:00.000Z';

describe('TriggerRunTime', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-08T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const hintOf = async (container: HTMLElement) => {
    fireEvent.focus(container.querySelector('[data-slot="tooltip-trigger"]')!);
    return screen.findByRole('tooltip');
  };

  it("reads the time in the trigger's zone", () => {
    render(<TriggerRunTime date={DATE} timeZone='Europe/Paris' />);

    expect(screen.getByText('This Monday at 7:00 AM')).toBeInTheDocument();
  });

  it("names the trigger's zone in the hint, with no native title", async () => {
    const { container } = render(<TriggerRunTime date={DATE} timeZone='Europe/Paris' />);

    expect((await hintOf(container)).textContent).toBe('Dec 14, 2026, 07:00 AM GMT+1');
    expect(container.querySelector('[title]')).toBeNull();
    expect(container.querySelector('[data-slot="tooltip-trigger"]')).toHaveAttribute(
      'tabindex',
      '0'
    );
  });

  it("takes the weekday from the trigger's zone", () => {
    render(<TriggerRunTime date={DATE} timeZone='America/Los_Angeles' />);

    expect(screen.getByText('This Sunday at 10:00 PM')).toBeInTheDocument();
  });

  it('reads the same as before when the zone is UTC', () => {
    render(<TriggerRunTime date={DATE} timeZone='Etc/UTC' />);

    expect(screen.getByText('This Monday at 6:00 AM')).toBeInTheDocument();
  });

  it('falls back without breaking for a zone Intl refuses', async () => {
    const { container } = render(<TriggerRunTime date={DATE} timeZone='Mars/Phobos' />);

    expect(container.textContent).toMatch(/^This (Sunday|Monday) at /);
    expect((await hintOf(container)).textContent).toMatch(/^Dec 1[34], 2026, \d{2}:\d{2} [AP]M$/);
  });
});
