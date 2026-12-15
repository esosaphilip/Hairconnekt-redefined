// apps/mobile/src/utils/teamOwner.ts
// Pure helpers behind the 1.0.7 M1 owner team screens (screens 1–8).
// No JSX, no I/O — everything here is unit-testable in isolation (see t26).
import type { Lang } from '@/contexts/LanguageContext';
import type {
  CreateStaffInput,
  EmailStatus,
  SetupStatus,
  Staff,
  StaffAbsence,
  StaffScheduleDay,
  StaffScheduleDayInput,
  StaffServiceRef,
  UpdateStaffInput,
} from '@/types/team';

/** Replaces `{key}` placeholders in a translated template string. */
export function fillTemplate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? String(vars[key]) : match,
  );
}

// ─── Screen 1: setup checklist ────────────────────────────────────────────────

export type ChecklistKey = 'hours' | 'services' | 'staff';

export interface ChecklistRow {
  key: ChecklistKey;
  /** True once the row's requirement is satisfied (i.e. not in `missing[]`). */
  done: boolean;
}

const CHECKLIST_ORDER: ChecklistKey[] = ['hours', 'services', 'staff'];

/** The three setup rows, each ticked when its key is absent from `missing[]`. */
export function buildSetupChecklist(status: SetupStatus): ChecklistRow[] {
  const missing = Array.isArray(status.missing) ? status.missing : [];
  return CHECKLIST_ORDER.map((key) => ({ key, done: !missing.includes(key) }));
}

// ─── Screens 3/4: the team list ───────────────────────────────────────────────

/** Services that no team member currently offers (design: „Kinderzöpfe“). */
export function servicesNobodyOffers(
  allServices: ReadonlyArray<StaffServiceRef>,
  staff: ReadonlyArray<Pick<Staff, 'services'>>,
): StaffServiceRef[] {
  const offered = new Set<string>();
  for (const member of staff) {
    for (const svc of member.services ?? []) offered.add(svc.id);
  }
  return allServices.filter((svc) => !offered.has(svc.id));
}

/** The absence block covering `today` (inclusive), or null. */
export function currentAbsence(
  staff: Pick<Staff, 'absences'>,
  today: string,
): StaffAbsence | null {
  for (const absence of staff.absences ?? []) {
    if (absence.startDate <= today && today <= absence.endDate) return absence;
  }
  return null;
}

export type StaffStatusKind = 'bookable' | 'notBookable' | 'absent';

/** The person's status chip: a current absence wins over the bookable flag. */
export function staffStatus(
  staff: Pick<Staff, 'isBookable' | 'absences'>,
  today: string,
): StaffStatusKind {
  if (currentAbsence(staff, today)) return 'absent';
  return staff.isBookable ? 'bookable' : 'notBookable';
}

// ─── Screens 5/6: working hours ───────────────────────────────────────────────

/** Copies the salon's opening hours as a member's default schedule; closed days stay closed. */
export function defaultScheduleFromSalonHours(
  salon: ReadonlyArray<Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>,
): StaffScheduleDayInput[] {
  const byDay = new Map<number, Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>();
  for (const day of salon) byDay.set(day.dayOfWeek, day);

  const result: StaffScheduleDayInput[] = [];
  for (let dayOfWeek = 0; dayOfWeek <= 6; dayOfWeek += 1) {
    const salonDay = byDay.get(dayOfWeek);
    const isOpen = Boolean(salonDay?.isOpen);
    if (isOpen) {
      result.push({
        dayOfWeek,
        isOpen: true,
        openTime: salonDay?.openTime ?? undefined,
        closeTime: salonDay?.closeTime ?? undefined,
      });
    } else {
      result.push({ dayOfWeek, isOpen: false });
    }
  }
  return result;
}

const MINUTES_PER_DAY = 24 * 60;

/**
 * Normalises a Postgres `time` value ("HH:MM:SS") — or any "H:MM[:SS]" — to a
 * zero-padded "HH:MM". Returns null for empty or unparseable input.
 */
export function toHhMm(time: string | null | undefined): string | null {
  if (time == null) return null;
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(time.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

const toMinutes = (time: string | null | undefined): number => {
  const normalised = toHhMm(time);
  if (!normalised) return Number.NaN;
  const [hours, minutes] = normalised.split(':');
  return Number(hours) * 60 + Number(minutes);
};

/** True when every open staff day sits inside that day's salon opening hours. */
export function isScheduleWithinSalonHours(
  staff: ReadonlyArray<StaffScheduleDayInput>,
  salon: ReadonlyArray<Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>,
): boolean {
  const salonByDay = new Map<number, Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>();
  for (const day of salon) salonByDay.set(day.dayOfWeek, day);

  for (const day of staff) {
    if (!day.isOpen) continue;
    const salonDay = salonByDay.get(day.dayOfWeek);
    if (!salonDay?.isOpen) return false;

    const salonOpen = toMinutes(salonDay.openTime);
    const salonClose = toMinutes(salonDay.closeTime);
    const staffOpen = toMinutes(day.openTime);
    const staffClose = toMinutes(day.closeTime);
    if ([salonOpen, salonClose, staffOpen, staffClose].some((v) => Number.isNaN(v))) return false;
    if (staffOpen < salonOpen) return false;
    if (staffClose > salonClose) return false;
    if (staffOpen >= staffClose || staffOpen < 0 || staffClose > MINUTES_PER_DAY) return false;
  }
  return true;
}

// ─── Screens 5/6: e-mail copy + consent ───────────────────────────────────────

export type EmailCopyCase = 'new' | 'unchanged' | 'changed' | 'reactivate';

export interface EmailCopyInput {
  isNew: boolean;
  originalEmail: string | null;
  originalStatus: EmailStatus;
  nextEmail: string;
}

/** The four e-mail states the add/edit form can be in. */
export function emailCopyCase(input: EmailCopyInput): EmailCopyCase {
  if (input.isNew) return 'new';
  const next = input.nextEmail.trim();
  const original = (input.originalEmail ?? '').trim();
  if (next !== original) return 'changed';
  if (input.originalStatus === 'off') return 'reactivate';
  return 'unchanged';
}

/** A GDPR tick is required for every case except an untouched, active e-mail. */
export function requiresEmailConsent(cycle: EmailCopyCase): boolean {
  return cycle !== 'unchanged';
}

/**
 * A consent tick belongs to one address: as soon as the trimmed e-mail text
 * changes, the tick resets so a tick given for address A is never sent with B.
 */
export function nextConsentOnEmailChange(
  prevEmail: string,
  nextEmail: string,
  consent: boolean,
): boolean {
  if (prevEmail.trim() !== nextEmail.trim()) return false;
  return consent;
}

// ─── Screens 5/6: form validation ─────────────────────────────────────────────

export interface StaffFormValues {
  displayName: string;
  email: string;
  emailConsent: boolean;
  serviceIds: string[];
  isOwner?: boolean;
}

export interface StaffFormContext {
  isNew?: boolean;
  isOwner?: boolean;
  originalEmail?: string | null;
  originalEmailStatus?: EmailStatus;
}

export interface StaffFormErrors {
  displayName?: 'required' | 'tooLong';
  email?: 'invalid';
  emailConsent?: 'required';
  serviceIds?: 'required';
}

const NAME_MAX_LENGTH = 60;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email.trim());
}

/** Validates the add/edit form values. The owner never has an e-mail field. */
export function validateStaffForm(
  values: StaffFormValues,
  ctx: StaffFormContext,
): StaffFormErrors {
  const errors: StaffFormErrors = {};
  const isOwner = Boolean(values.isOwner ?? ctx.isOwner);

  const name = values.displayName.trim();
  if (name.length === 0) errors.displayName = 'required';
  else if (name.length > NAME_MAX_LENGTH) errors.displayName = 'tooLong';

  if (!isOwner) {
    const email = values.email.trim();
    if (email.length > 0 && !isValidEmail(email)) errors.email = 'invalid';
    if (email.length > 0) {
      const cycle = emailCopyCase({
        isNew: Boolean(ctx.isNew),
        originalEmail: ctx.originalEmail ?? null,
        originalStatus: ctx.originalEmailStatus ?? 'none',
        nextEmail: email,
      });
      if (requiresEmailConsent(cycle) && !values.emailConsent) errors.emailConsent = 'required';
    }
  }

  if (values.serviceIds.length === 0) errors.serviceIds = 'required';

  return errors;
}

/**
 * True only when at least one error is actually set. `Object.keys` would count
 * keys cleared to `undefined`, which wrongly keeps Save disabled.
 */
export function hasErrors(errors: StaffFormErrors): boolean {
  return Object.values(errors).some((value) => value !== undefined);
}

// ─── Screens 5/6: payload building ────────────────────────────────────────────

export interface StaffEditValues extends StaffFormValues {
  schedule: StaffScheduleDayInput[];
  isBookable: boolean;
}

/** POST /providers/me/staff body: salon hours become the member's default schedule. */
export function buildCreateStaffPayload(
  values: StaffFormValues,
  salon: ReadonlyArray<Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>,
): CreateStaffInput {
  const payload: CreateStaffInput = {
    displayName: values.displayName.trim(),
    serviceIds: values.serviceIds,
    schedule: defaultScheduleFromSalonHours(salon),
  };

  if (values.isOwner) {
    payload.isOwner = true;
    return payload;
  }

  const email = values.email.trim();
  if (email.length > 0) {
    payload.email = email;
    if (values.emailConsent) payload.emailConsent = true;
  }
  return payload;
}

const sameIdSet = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean => {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
};

type LooseScheduleDay = {
  dayOfWeek: number;
  isOpen: boolean;
  openTime?: string | null;
  closeTime?: string | null;
};

const scheduleSignature = (days: ReadonlyArray<LooseScheduleDay>): Map<number, string> => {
  const map = new Map<number, string>();
  for (const day of days) {
    map.set(day.dayOfWeek, `${day.isOpen ? '1' : '0'}|${day.openTime ?? ''}|${day.closeTime ?? ''}`);
  }
  return map;
};

const schedulesEqual = (
  a: ReadonlyArray<LooseScheduleDay>,
  b: ReadonlyArray<LooseScheduleDay>,
): boolean => {
  const left = scheduleSignature(a);
  const right = scheduleSignature(b);
  if (left.size !== right.size) return false;
  for (const [dayOfWeek, signature] of left) {
    if (right.get(dayOfWeek) !== signature) return false;
  }
  return true;
};

/** PATCH /providers/me/staff/:id body — only the fields that actually changed. */
export function buildUpdateStaffPayload(original: Staff, values: StaffEditValues): UpdateStaffInput {
  const payload: UpdateStaffInput = {};

  const name = values.displayName.trim();
  if (name !== original.displayName) payload.displayName = name;

  if (!original.isOwner) {
    const email = values.email.trim();
    const originalEmail = (original.email ?? '').trim();
    if (email !== originalEmail) payload.email = email.length > 0 ? email : null;

    const cycle = emailCopyCase({
      isNew: false,
      originalEmail: original.email,
      originalStatus: original.emailStatus,
      nextEmail: email,
    });
    if (email.length > 0 && requiresEmailConsent(cycle) && values.emailConsent) {
      payload.emailConsent = true;
      // Reactivation only crosses the wire inside `if (dto.email !== undefined)`,
      // so resend the (unchanged) existing address alongside the consent.
      if (cycle === 'reactivate') payload.email = email;
    }
  }

  if (!sameIdSet(original.services.map((svc) => svc.id), values.serviceIds)) {
    payload.serviceIds = values.serviceIds;
  }
  if (!schedulesEqual(original.schedule, values.schedule)) payload.schedule = values.schedule;
  if (values.isBookable !== original.isBookable) payload.isBookable = values.isBookable;

  return payload;
}

// ─── Screen 6: the salon-hours summary shown in the hint line ─────────────────

const DE_WEEKDAYS_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const EN_WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DISPLAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/**
 * Compresses the salon's week into one line, e.g.
 * "Mo 10–18 Uhr, Di–Sa 10–20 Uhr, So geschlossen".
 */
export function weeklyHoursSummary(
  schedule: ReadonlyArray<Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>,
  lang: Lang,
): string {
  const byDay = new Map<number, Pick<StaffScheduleDay, 'dayOfWeek' | 'isOpen' | 'openTime' | 'closeTime'>>();
  for (const day of schedule) byDay.set(day.dayOfWeek, day);

  const names = lang === 'en' ? EN_WEEKDAYS_SHORT : DE_WEEKDAYS_SHORT;
  const closedWord = lang === 'en' ? 'closed' : 'geschlossen';
  const oClock = lang === 'en' ? '' : ' Uhr';

  interface Group {
    days: number[];
    signature: string;
    open: boolean;
    openTime: string | null;
    closeTime: string | null;
  }

  const groups: Group[] = [];
  for (const dayOfWeek of DISPLAY_ORDER) {
    const day = byDay.get(dayOfWeek);
    const open = Boolean(day?.isOpen);
    const openTime = day?.openTime ?? null;
    const closeTime = day?.closeTime ?? null;
    const signature = `${open ? '1' : '0'}|${open ? openTime : ''}|${open ? closeTime : ''}`;
    const previous = groups[groups.length - 1];
    if (previous && previous.signature === signature) previous.days.push(dayOfWeek);
    else groups.push({ days: [dayOfWeek], signature, open, openTime, closeTime });
  }

  const shortTime = (time: string | null): string =>
    (time ?? '').replace(/:00$/, '');

  return groups
    .map((group) => {
      if (!group.open) {
        return `${group.days.map((d) => names[d]).join(', ')} ${closedWord}`;
      }
      const first = names[group.days[0]];
      const last = names[group.days[group.days.length - 1]];
      const dayPart = group.days.length > 1 ? `${first}–${last}` : first;
      return `${dayPart} ${shortTime(group.openTime)}–${shortTime(group.closeTime)}${oClock}`;
    })
    .join(', ');
}

/** Initials for the avatar (e.g. "Nala" → "N", "Anna K." → "AK"); "?" when empty. */
export function initialsOf(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].charAt(0).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}
