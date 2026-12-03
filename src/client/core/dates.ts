// Calendar days as "YYYY-MM-DD" in local time, and the en-GB formats the app shows them in.
export { isCalendarDate } from "../../shared/decode.ts";

export const dayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
export const shortDayFormatter = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
export const weekdayFormatter = new Intl.DateTimeFormat("en-GB", { weekday: "short" });
export const timeFormatter = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

/** Formats a local Date as YYYY-MM-DD; callers pass `clock.date()` for today. */
export function localDay(date: Date): string {
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function calendarDate(day: string, offset = 0): Date {
  const [year = NaN, month = NaN, date = NaN] = day.split("-").map(Number);
  return new Date(year, month - 1, date + offset);
}
