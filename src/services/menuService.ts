import { getCurrentIstDateString } from '../domain/finance';
import {
  BASEU_4_WEEK_CYCLE,
  BASEU_MENU_FOOTER_NOTE,
} from '../domain/baseuProposedMenu';
import { requireSupabase } from '../lib/supabase';
import type {
  MealCategory,
  MenuScheduleVariant,
  MenuWeekRecord,
  MessMenuAuditLogRecord,
  MessMenuEntryRecord,
  MessMenuRecord,
  MessMenuStatus,
  UserRole,
} from '../types/portal';

export const MEAL_CATEGORIES: {
  id: MealCategory;
  label: string;
  windowLabel: string;
}[] = [
  { id: 'breakfast', label: 'Breakfast', windowLabel: '07:30 – 09:30 IST' },
  { id: 'lunch', label: 'Lunch', windowLabel: '12:30 – 14:15 IST' },
  {
    id: 'evening_snacks',
    label: 'Evening Snacks',
    windowLabel: '16:45 – 17:45 IST',
  },
  { id: 'dinner', label: 'Dinner', windowLabel: '19:30 – 21:30 IST' },
];

export const ORDERED_WEEKDAYS: { dayOfWeek: number; dayName: string }[] = [
  { dayOfWeek: 1, dayName: 'Monday' },
  { dayOfWeek: 2, dayName: 'Tuesday' },
  { dayOfWeek: 3, dayName: 'Wednesday' },
  { dayOfWeek: 4, dayName: 'Thursday' },
  { dayOfWeek: 5, dayName: 'Friday' },
  { dayOfWeek: 6, dayName: 'Saturday' },
  { dayOfWeek: 7, dayName: 'Sunday' },
];

function parseIsoDateUtc(isoDate: string): Date {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDateIso(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDayOfWeekIso(dateIso: string): number {
  const dt = parseIsoDateUtc(dateIso);
  const utcDay = dt.getUTCDay(); // 0=Sun..6=Sat
  return utcDay === 0 ? 7 : utcDay; // 1=Mon..7=Sun
}

export function getWeekBoundsFromIso(
  referenceIso: string = getCurrentIstDateString()
): { weekStart: string; weekEnd: string } {
  const dt = parseIsoDateUtc(referenceIso);
  const utcDay = dt.getUTCDay();
  const diffFromMonday = utcDay === 0 ? -6 : 1 - utcDay;
  const monday = new Date(dt);
  monday.setUTCDate(dt.getUTCDate() + diffFromMonday);
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);
  return {
    weekStart: formatUtcDateIso(monday),
    weekEnd: formatUtcDateIso(sunday),
  };
}

export function getWeekDaysIso(weekStartIso: string): {
  dayDate: string;
  dayOfWeek: number;
  dayName: string;
}[] {
  const monday = parseIsoDateUtc(getWeekBoundsFromIso(weekStartIso).weekStart);
  return ORDERED_WEEKDAYS.map((wd, idx) => {
    const dt = new Date(monday);
    dt.setUTCDate(monday.getUTCDate() + idx);
    return {
      dayDate: formatUtcDateIso(dt),
      dayOfWeek: wd.dayOfWeek,
      dayName: wd.dayName,
    };
  });
}

export function shiftWeekStartIso(
  weekStartIso: string,
  deltaWeeks: number
): { weekStart: string; weekEnd: string } {
  const dt = parseIsoDateUtc(weekStartIso);
  dt.setUTCDate(dt.getUTCDate() + deltaWeeks * 7);
  return getWeekBoundsFromIso(formatUtcDateIso(dt));
}

export function formatWeekRange(startIso: string, endIso: string): string {
  const start = parseIsoDateUtc(startIso);
  const end = parseIsoDateUtc(endIso);
  const startText = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(start);
  const endText = new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(end);
  return `${startText} – ${endText}`;
}

export function parseMultiFoodItems(rawInput: string): string[] {
  return rawInput
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part.length <= 120);
}

/**
 * Resolves the 4-week cycle number (1..4) and alternating breakfast schedule
 * (`week_1_3` vs `week_2_4`) for any calendar date given a menu's `effective_from`.
 */
export function resolveCycleWeekAndVariant(
  targetDateIso: string,
  effectiveFromIso: string
): {
  cycleWeek: 1 | 2 | 3 | 4;
  breakfastVariant: 'week_1_3' | 'week_2_4';
  breakfastScheduleLabel: string;
} {
  const targetMonday = parseIsoDateUtc(
    getWeekBoundsFromIso(targetDateIso).weekStart
  );
  const baseMonday = parseIsoDateUtc(
    getWeekBoundsFromIso(effectiveFromIso).weekStart
  );
  const diffWeeks = Math.round(
    (targetMonday.getTime() - baseMonday.getTime()) / (7 * 86_400_000)
  );
  const zeroIndexed = ((diffWeeks % 4) + 4) % 4;
  const cycleWeek = (zeroIndexed + 1) as 1 | 2 | 3 | 4;
  const breakfastVariant =
    cycleWeek === 1 || cycleWeek === 3 ? 'week_1_3' : 'week_2_4';

  return {
    cycleWeek,
    breakfastVariant,
    breakfastScheduleLabel:
      breakfastVariant === 'week_1_3'
        ? 'Week 1 & 3 Breakfast Schedule'
        : 'Week 2 & 4 Breakfast Schedule',
  };
}

export function resolveVisibleMenusForRole(
  menus: MessMenuRecord[],
  role: UserRole
): MessMenuRecord[] {
  if (role === 'admin') return menus;
  return menus.filter((m) => m.status !== 'draft');
}

export function filterVisibleMenuWeeksForRole(
  weeks: MenuWeekRecord[],
  role: UserRole
): MenuWeekRecord[] {
  if (role === 'admin') return weeks;
  return weeks.filter((w) => w.status === 'published');
}

export function selectActiveMenuForDate(
  menus: MessMenuRecord[],
  targetDateIso: string
): MessMenuRecord | null {
  const visible = menus.filter((m) => m.status === 'published' || m.status === 'archived');
  if (visible.length === 0) return null;

  // Prefer published menus whose effective_from <= targetDateIso
  const published = visible
    .filter((m) => m.status === 'published')
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from));

  const publishedCovering = published.find(
    (m) => m.effective_from <= targetDateIso
  );
  if (publishedCovering) return publishedCovering;

  // Check archived historic menus if inspecting a past effective window
  const archivedCovering = visible
    .filter(
      (m) =>
        m.status === 'archived' &&
        m.effective_from <= targetDateIso &&
        (!m.effective_to || m.effective_to >= targetDateIso)
    )
    .sort((a, b) => b.effective_from.localeCompare(a.effective_from))[0];

  return archivedCovering ?? published[0] ?? null;
}

export function getDayMealsForDateFromMenu(
  menu: MessMenuRecord,
  targetDateIso: string
): {
  dayOfWeek: number;
  dayName: string;
  cycleWeek: 1 | 2 | 3 | 4;
  breakfastVariant: 'week_1_3' | 'week_2_4';
  breakfastScheduleLabel: string;
  meals: Record<MealCategory, MessMenuEntryRecord | null>;
} {
  const dow = getDayOfWeekIso(targetDateIso);
  const dayName =
    ORDERED_WEEKDAYS.find((d) => d.dayOfWeek === dow)?.dayName ?? 'Monday';
  const cycle = resolveCycleWeekAndVariant(targetDateIso, menu.effective_from);

  const findEntry = (
    cat: MealCategory,
    variant: MenuScheduleVariant
  ): MessMenuEntryRecord | null =>
    menu.entries.find(
      (e) =>
        e.day_of_week === dow &&
        e.meal_category === cat &&
        e.schedule_variant === variant
    ) ?? null;

  return {
    dayOfWeek: dow,
    dayName,
    cycleWeek: cycle.cycleWeek,
    breakfastVariant: cycle.breakfastVariant,
    breakfastScheduleLabel: cycle.breakfastScheduleLabel,
    meals: {
      breakfast: findEntry('breakfast', cycle.breakfastVariant),
      lunch: findEntry('lunch', 'common'),
      evening_snacks: findEntry('evening_snacks', 'common'),
      dinner: findEntry('dinner', 'common'),
    },
  };
}

export function normalizeMenuRpcError(err: unknown): string {
  const msg =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object'
      ? [
          (err as { code?: unknown }).code,
          (err as { message?: unknown }).message,
          (err as { details?: unknown }).details,
        ]
          .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
          .join(' — ')
      : typeof err === 'string'
      ? err
      : '';
  const lower = msg.toLowerCase();
  if (lower.includes('42501') || lower.includes('unauthorized')) {
    return 'Only authorized Mess Office administrators can manage or publish menus.';
  }
  if (lower.includes('empty menu')) {
    return 'Add food items before publishing this menu.';
  }
  if (
    lower.includes('does not exist') ||
    lower.includes('could not find the table') ||
    lower.includes('42p01') ||
    lower.includes('pgrst205')
  ) {
    return 'Official Mess Menu tables are not yet deployed. Apply Supabase migration 0007 first.';
  }
  return msg || 'Unable to complete menu operation.';
}

const MENU_SELECT_WITH_ENTRIES = `
  *,
  entries:mess_menu_entries (*)
`;

function sortMenuRecord(raw: Record<string, unknown>): MessMenuRecord {
  const entries = Array.isArray(raw.entries)
    ? ([...(raw.entries as MessMenuEntryRecord[])].sort(
        (a, b) =>
          a.day_of_week - b.day_of_week ||
          a.meal_category.localeCompare(b.meal_category)
      ))
    : [];

  return {
    ...(raw as unknown as MessMenuRecord),
    entries,
  };
}

export async function fetchPublishedMessMenus(): Promise<MessMenuRecord[]> {
  const supabase = requireSupabase();
  const { data, error } = await supabase
    .from('mess_menus')
    .select(MENU_SELECT_WITH_ENTRIES)
    .in('status', ['published', 'archived'])
    .order('effective_from', { ascending: false });

  if (error) {
    throw new Error(normalizeMenuRpcError(error));
  }

  return ((data ?? []) as Record<string, unknown>[]).map(sortMenuRecord);
}

export async function fetchAdminMessMenuWorkspace(): Promise<{
  menus: MessMenuRecord[];
  auditLogs: MessMenuAuditLogRecord[];
}> {
  const supabase = requireSupabase();

  const [menusRes, logsRes] = await Promise.all([
    supabase
      .from('mess_menus')
      .select(MENU_SELECT_WITH_ENTRIES)
      .order('effective_from', { ascending: false })
      .order('version_number', { ascending: false }),
    supabase
      .from('mess_menu_audit_logs')
      .select(
        `
        *,
        actor:profiles!mess_menu_audit_logs_acting_admin_id_fkey (
          full_name,
          university_email
        )
      `
      )
      .order('created_at', { ascending: false })
      .limit(30),
  ]);

  if (menusRes.error) throw new Error(normalizeMenuRpcError(menusRes.error));
  if (logsRes.error) throw new Error(normalizeMenuRpcError(logsRes.error));

  return {
    menus: ((menusRes.data ?? []) as Record<string, unknown>[]).map(
      sortMenuRecord
    ),
    auditLogs: (logsRes.data ?? []) as MessMenuAuditLogRecord[],
  };
}

export async function createMessMenuDraftAdmin(params: {
  title: string;
  effectiveFrom: string;
  footerNote?: string;
  copyFromMenuId?: string | null;
}): Promise<MessMenuRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_create_mess_menu', {
    p_title: params.title.trim(),
    p_effective_from: params.effectiveFrom,
    p_footer_note: params.footerNote?.trim() || BASEU_MENU_FOOTER_NOTE,
    p_copy_from_menu_id: params.copyFromMenuId ?? null,
  });

  if (error || !data) {
    throw new Error(normalizeMenuRpcError(error));
  }

  return { ...(data as MessMenuRecord), entries: [] };
}

export async function updateMessMenuEntryAdmin(params: {
  entryId: string;
  items: string[];
  notes?: string;
  changeNote?: string;
}): Promise<MessMenuEntryRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_update_mess_menu_entry', {
    p_entry_id: params.entryId,
    p_items: params.items,
    p_notes: params.notes?.trim() || null,
    p_change_note: params.changeNote?.trim() || null,
  });

  if (error || !data) {
    throw new Error(normalizeMenuRpcError(error));
  }

  return data as MessMenuEntryRecord;
}

export async function setMessMenuStatusAdmin(params: {
  menuId: string;
  status: MessMenuStatus;
  effectiveFrom?: string;
}): Promise<MessMenuRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_set_mess_menu_status', {
    p_menu_id: params.menuId,
    p_status: params.status,
    p_effective_from: params.effectiveFrom ?? null,
  });

  if (error || !data) {
    throw new Error(normalizeMenuRpcError(error));
  }

  return { ...(data as MessMenuRecord), entries: [] };
}

/**
 * Creates a menu draft populated verbatim from "Mess Menu 2.pdf"
 * (`BASEU Student-Run Mess — Official Menu`) with Week 1 & 3 / Week 2 & 4
 * alternating Breakfast schedules and common Lunch, Evening Snacks & Dinner.
 */
export async function importOfficialBaseuMenuAdmin(params: {
  effectiveFrom: string;
  publishImmediately: boolean;
  title?: string;
}): Promise<MessMenuRecord> {
  const supabase = requireSupabase();
  const created = await createMessMenuDraftAdmin({
    title: params.title?.trim() || 'BASEU Student-Run Mess — Official Menu',
    effectiveFrom: params.effectiveFrom,
    footerNote: BASEU_MENU_FOOTER_NOTE,
  });

  const { data: fullRaw, error: fetchErr } = await supabase
    .from('mess_menus')
    .select(MENU_SELECT_WITH_ENTRIES)
    .eq('id', created.id)
    .single();

  if (fetchErr || !fullRaw) {
    throw new Error(normalizeMenuRpcError(fetchErr));
  }

  const fullMenu = sortMenuRecord(fullRaw as Record<string, unknown>);
  const week1 = BASEU_4_WEEK_CYCLE[0].days;
  const week2 = BASEU_4_WEEK_CYCLE[1].days;

  for (const entry of fullMenu.entries) {
    const w1Day = week1.find((d) => d.dayOfWeek === entry.day_of_week);
    const w2Day = week2.find((d) => d.dayOfWeek === entry.day_of_week);
    if (!w1Day || !w2Day) continue;

    let items: string[] = [];
    let notes: string | null = null;

    if (entry.meal_category === 'breakfast') {
      const source =
        entry.schedule_variant === 'week_1_3'
          ? w1Day.meals.breakfast
          : w2Day.meals.breakfast;
      items = source.items;
      notes = source.notes ?? null;
    } else if (entry.meal_category === 'lunch') {
      items = w1Day.meals.lunch.items;
    } else if (entry.meal_category === 'evening_snacks') {
      items = w1Day.meals.evening_snacks.items;
      notes = w1Day.meals.evening_snacks.notes ?? null;
    } else if (entry.meal_category === 'dinner') {
      items = w1Day.meals.dinner.items;
      notes = w1Day.meals.dinner.notes ?? null;
    }

    await supabase
      .from('mess_menu_entries')
      .update({ items, notes })
      .eq('id', entry.id);
  }

  if (params.publishImmediately) {
    await setMessMenuStatusAdmin({
      menuId: created.id,
      status: 'published',
    });
  }

  return fullMenu;
}
