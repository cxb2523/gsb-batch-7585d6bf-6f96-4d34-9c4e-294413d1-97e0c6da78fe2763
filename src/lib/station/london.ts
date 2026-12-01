const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const LONDON = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
  hour: 'numeric',
  hourCycle: 'h23'
});

/** The day it is in London, Monday first, and the hour */
export function londonNow(at?: number) {
  const parts = Object.fromEntries(LONDON.formatToParts(at).map((p) => [p.type, p.value]));
  return { day: DAYS.indexOf(parts.weekday), hour: Number(parts.hour) };
}

/** The day whose timetable London's on, as TfL files a night's late trains under the day before */
export function timetableDay(at?: number) {
  const { day, hour } = londonNow(at);
  return hour < 4 ? (day + 6) % 7 : day;
}
