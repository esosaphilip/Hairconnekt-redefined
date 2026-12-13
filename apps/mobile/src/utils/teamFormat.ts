// apps/mobile/src/utils/teamFormat.ts
// Locale-aware formatting helpers for team mode (dates, absence ranges, working days).
import type { Lang } from '@/contexts/LanguageContext';
import type { EmailStatus } from '@/types/team';

const EN_MONTHS_SHORT = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

// Indexed by dayOfWeek (0 = Sunday … 6 = Saturday).
const DE_WEEKDAYS_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const EN_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Monday-first display order so Sunday renders last.
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

const pad2 = (value: number): string => String(value).padStart(2, '0');

const parseIsoDate = (value: string): { year: number; month: number; day: number } | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
};

// Uses UTC exclusively so a plain "YYYY-MM-DD" never shifts across timezones.
const weekdayOf = (year: number, month: number, day: number): number =>
  new Date(Date.UTC(year, month - 1, day)).getUTCDay();

/** Formats "YYYY-MM-DD" as "Mo., 14.12." (de) or "Mon, 14 Dec" (en). */
export function formatShortDate(date: string, lang: Lang): string {
  const parsed = parseIsoDate(date);
  if (!parsed) return date;
  const { year, month, day } = parsed;
  const weekday = weekdayOf(year, month, day);
  if (lang === 'en') {
    return `${EN_WEEKDAYS_SHORT[weekday]}, ${day} ${EN_MONTHS_SHORT[month - 1]}`;
  }
  return `${DE_WEEKDAYS_SHORT[weekday]}., ${pad2(day)}.${pad2(month)}.`;
}

const formatDayMonth = (date: string, lang: Lang): string => {
  const parsed = parseIsoDate(date);
  if (!parsed) return date;
  const { month, day } = parsed;
  if (lang === 'en') return `${day} ${EN_MONTHS_SHORT[month - 1]}`;
  return `${pad2(day)}.${pad2(month)}.`;
};

/** Formats an absence range, collapsing a single-day range to one date. */
export function formatAbsenceRange(
  range: { startDate: string; endDate: string },
  lang: Lang,
): string {
  const start = formatDayMonth(range.startDate, lang);
  if (range.startDate === range.endDate) return start;
  return `${start}–${formatDayMonth(range.endDate, lang)}`;
}

/** Compresses open weekdays into "Mo–Fr", "Mo, Mi, Fr", or "—" when none are open. */
export function workingDaysLabel(
  schedule: ReadonlyArray<{ dayOfWeek: number; isOpen: boolean }>,
  lang: Lang,
): string {
  const open = new Set(schedule.filter((day) => day.isOpen).map((day) => day.dayOfWeek));
  const ordered = DISPLAY_ORDER.filter((day) => open.has(day));
  if (ordered.length === 0) return '—';

  const names = lang === 'en' ? EN_WEEKDAYS_SHORT : DE_WEEKDAYS_SHORT;
  const parts: string[] = [];
  let index = 0;
  while (index < ordered.length) {
    let end = index;
    while (end + 1 < ordered.length && ordered[end + 1] === ordered[end] + 1) {
      end += 1;
    }
    if (end > index) {
      parts.push(`${names[ordered[index]]}–${names[ordered[end]]}`);
    } else {
      parts.push(names[ordered[index]]);
    }
    index = end + 1;
  }
  return parts.join(', ');
}

/** Maps an e-mail status to its translation key. */
export function emailStatusLabelKey(
  status: EmailStatus,
): 'teamEmailStatusNone' | 'teamEmailStatusActive' | 'teamEmailStatusOff' {
  if (status === 'active') return 'teamEmailStatusActive';
  if (status === 'off') return 'teamEmailStatusOff';
  return 'teamEmailStatusNone';
}
