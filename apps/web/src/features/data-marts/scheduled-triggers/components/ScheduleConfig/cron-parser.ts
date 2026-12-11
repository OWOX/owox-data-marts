import type { ScheduleConfig } from '../../utils/schedule-utils';

export interface ParsedCron {
  minute: string;
  hour: string;
  day: string;
  month: string;
  dayOfWeek: string;
}

export function parseCronExpression(cronExpression: string): ParsedCron | null {
  const parts = cronExpression.trim().split(/\s+/);

  if (parts.length !== 5) {
    return null;
  }

  return {
    minute: parts[0],
    hour: parts[1],
    day: parts[2],
    month: parts[3],
    dayOfWeek: parts[4],
  };
}

// Only plain numbers survive the round trip back to cron; anything else stays custom.
const isPlainNumber = (value: string) => /^(0|[1-9]\d*)$/.test(value);
const plainNumbersIn = (value: string, min: number, max: number) => {
  const numbers = value.split(',').map(Number);
  return value.split(',').every(isPlainNumber) && numbers.every(n => n >= min && n <= max)
    ? numbers
    : [];
};

export function cronToScheduleConfig(cronExpression: string, timezone = 'UTC') {
  const parsed = parseCronExpression(cronExpression);

  // A new schedule has no cron yet and starts as daily; any other unreadable cron is kept as is.
  if (!parsed) {
    return {
      type: cronExpression.trim() ? ('custom' as const) : ('daily' as const),
      time: '09:00',
      weekdays: [1, 2, 3, 4, 5],
      monthDays: [1],
      customCron: cronExpression,
      intervalType: 'minutes' as const,
      intervalValue: 15,
      timezone,
    };
  }

  const { minute, hour, day, month, dayOfWeek } = parsed;

  // Check for interval patterns
  if (
    minute.startsWith('*/') &&
    hour === '*' &&
    day === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    const intervalValue = Number(minute.substring(2));
    if (isPlainNumber(minute.substring(2))) {
      return {
        type: 'interval' as const,
        time: '09:00',
        weekdays: [1, 2, 3, 4, 5],
        monthDays: [1],
        customCron: cronExpression,
        intervalType: 'minutes' as const,
        intervalValue,
        timezone,
      };
    }
  }

  if (
    minute !== '*' &&
    hour.startsWith('*/') &&
    day === '*' &&
    month === '*' &&
    dayOfWeek === '*'
  ) {
    const intervalValue = Number(hour.substring(2));
    if (isPlainNumber(hour.substring(2)) && minute === '0') {
      return {
        type: 'interval' as const,
        time: '09:00',
        weekdays: [1, 2, 3, 4, 5],
        monthDays: [1],
        customCron: cronExpression,
        intervalType: 'hours' as const,
        intervalValue,
        timezone,
      };
    }
  }

  // Parse time from minute and hour
  const minuteNum = isPlainNumber(minute) ? Number(minute) : NaN;
  const hourNum = isPlainNumber(hour) ? Number(hour) : NaN;
  const time =
    !isNaN(minuteNum) && !isNaN(hourNum)
      ? `${hourNum.toString().padStart(2, '0')}:${minuteNum.toString().padStart(2, '0')}`
      : '09:00';

  // Check for daily pattern
  if (!isNaN(minuteNum) && !isNaN(hourNum) && day === '*' && month === '*' && dayOfWeek === '*') {
    return {
      type: 'daily' as const,
      time,
      weekdays: [1, 2, 3, 4, 5],
      monthDays: [1],
      customCron: cronExpression,
      intervalType: 'minutes' as const,
      intervalValue: 15,
      timezone,
    };
  }

  // Check for weekly pattern
  if (!isNaN(minuteNum) && !isNaN(hourNum) && day === '*' && month === '*' && dayOfWeek !== '*') {
    const weekdays = plainNumbersIn(dayOfWeek, 0, 6);
    if (weekdays.length > 0) {
      return {
        type: 'weekly' as const,
        time,
        weekdays,
        monthDays: [1],
        customCron: cronExpression,
        intervalType: 'minutes' as const,
        intervalValue: 15,
        timezone,
      };
    }
  }

  // Check for monthly pattern
  if (!isNaN(minuteNum) && !isNaN(hourNum) && day !== '*' && month === '*' && dayOfWeek === '*') {
    const monthDays = plainNumbersIn(day, 1, 31);
    if (monthDays.length > 0) {
      return {
        type: 'monthly' as const,
        time,
        weekdays: [1, 2, 3, 4, 5],
        monthDays,
        customCron: cronExpression,
        intervalType: 'minutes' as const,
        intervalValue: 15,
        timezone,
      };
    }
  }

  // If we can't parse it, treat as custom
  return {
    type: 'custom' as const,
    time: '09:00',
    weekdays: [1, 2, 3, 4, 5],
    monthDays: [1],
    customCron: cronExpression,
    intervalType: 'minutes' as const,
    intervalValue: 15,
    timezone,
  };
}

export function scheduleConfigToCron(config: ScheduleConfig): string {
  const [hours, minutes] = config.time.split(':').map(Number);

  switch (config.type) {
    case 'daily':
      return `${String(minutes)} ${String(hours)} * * *`;
    case 'weekly':
      return `${String(minutes)} ${String(hours)} * * ${config.weekdays.join(',')}`;
    case 'monthly':
      return `${String(minutes)} ${String(hours)} ${config.monthDays.join(',')} * *`;
    case 'interval':
      return config.intervalType === 'minutes'
        ? `*/${String(config.intervalValue)} * * * *`
        : `0 */${String(config.intervalValue)} * * *`;
    case 'custom':
      return config.customCron;
    default:
      return `${String(minutes)} ${String(hours)} * * *`;
  }
}
