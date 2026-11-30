import { DAYS, type Day } from '../config/schema.js';

/** Local calendar date, `YYYY-MM-DD`. */
export type LocalDate = string;
/** Local wall-clock time, `HH:MM`. */
export type LocalTime = string;

const MINUTE = 60_000;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let result = formatters.get(timeZone);
  if (!result) {
    result = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, result);
  }
  return result;
}

function wallClock(instant: Date, timeZone: string) {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(instant)) parts[part.type] = part.value;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
    second: Number(parts.second),
  };
}

/** Offset of the zone from UTC at an instant, in milliseconds. */
function offsetAt(instant: Date, timeZone: string): number {
  const { date, time, second } = wallClock(instant, timeZone);
  const asUtc = Date.parse(`${date}T${time}:${String(second).padStart(2, '0')}Z`);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** The instant at which the clocks in `timeZone` show `date` `time`. */
export function zonedToUtc(date: LocalDate, time: LocalTime, timeZone: string): Date {
  const naive = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(naive)) throw new RangeError(`invalid local date-time ${date} ${time}`);
  // Two passes settle the offset across a daylight-saving change.
  let result = naive - offsetAt(new Date(naive), timeZone);
  result = naive - offsetAt(new Date(result), timeZone);
  return new Date(result);
}

export function localDate(instant: Date, timeZone: string): LocalDate {
  return wallClock(instant, timeZone).date;
}

export function localTime(instant: Date, timeZone: string): LocalTime {
  return wallClock(instant, timeZone).time;
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const result = new Date(Date.parse(`${date}T00:00:00Z`) + days * 1440 * MINUTE);
  return result.toISOString().slice(0, 10);
}

export function dayOfWeek(date: LocalDate): Day {
  // getUTCDay: 0 is Sunday. DAYS starts on Monday.
  const index = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  return DAYS[index]!;
}

export function addMinutes(instant: Date, minutes: number): Date {
  return new Date(instant.getTime() + minutes * MINUTE);
}
