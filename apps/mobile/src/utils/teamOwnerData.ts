// apps/mobile/src/utils/teamOwnerData.ts
// Thin async loaders shared by the M1 owner team screens (no business logic).
import { apiJson } from '@/services/apiClient';
import type { StaffScheduleDay } from '@/types/team';
import { toHhMm } from './teamOwner';

export interface ProviderServiceLite {
  id: string;
  name: string;
  durationMin: number;
}

/** Provider's own services (used for the assignment warning + the picker). */
export async function loadProviderServices(): Promise<ProviderServiceLite[]> {
  const res = await apiJson<any>('/providers/me/services', { auth: true });
  const list = Array.isArray(res?.data) ? res.data : Array.isArray(res) ? res : [];
  return list.map((entry: any) => ({
    id: entry.id,
    name: entry.name,
    durationMin: Number(entry.durationMin) || 0,
  }));
}

/** The salon's opening hours, used as the default schedule + the hours hint. */
export async function loadSalonSchedule(): Promise<StaffScheduleDay[]> {
  const res = await apiJson<any>('/providers/me/availability', { auth: true });
  const schedule = res?.schedule ?? res?.data?.schedule ?? [];
  if (!Array.isArray(schedule)) return [];
  // Postgres `time` comes back as "HH:MM:SS"; normalise to "HH:MM" for the UI.
  return schedule.map((row: any) => ({
    dayOfWeek: Number(row?.dayOfWeek),
    isOpen: Boolean(row?.isOpen),
    openTime: toHhMm(row?.openTime),
    closeTime: toHhMm(row?.closeTime),
  }));
}

/** Owner's first name, used to prefill "Mich selbst hinzufügen". */
export async function loadOwnerFirstName(): Promise<string> {
  try {
    const res = await apiJson<any>('/users/me', { auth: true });
    const user = res?.data ?? res;
    return String(user?.firstName ?? '').trim();
  } catch {
    return '';
  }
}

/** Today as "YYYY-MM-DD" (device-local). */
export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}
