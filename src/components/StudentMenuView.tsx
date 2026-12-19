import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Coffee,
  Info,
  Moon,
  RefreshCw,
  Sun,
  UtensilsCrossed,
} from 'lucide-react';
import { Button, EmptyState, Skeleton, StatusBadge } from '../design-system';
import { formatShortDate, getCurrentIstDateString } from '../domain/finance';
import {
  MEAL_CATEGORIES,
  fetchPublishedMessMenus,
  formatWeekRange,
  getDayMealsForDateFromMenu,
  getWeekBoundsFromIso,
  getWeekDaysIso,
  selectActiveMenuForDate,
  shiftWeekStartIso,
} from '../services/menuService';
import type {
  MealCategory,
  MessMenuEntryRecord,
  MessMenuRecord,
} from '../types/portal';

const MEAL_ICONS: Record<MealCategory, React.ReactNode> = {
  breakfast: <Sun className="w-4 h-4 text-[#8A6727]" />,
  lunch: <UtensilsCrossed className="w-4 h-4 text-[#142238]" />,
  evening_snacks: <Coffee className="w-4 h-4 text-[#34465D]" />,
  dinner: <Moon className="w-4 h-4 text-[#142238]" />,
};

export const StudentMenuView: React.FC = () => {
  const todayIst = getCurrentIstDateString();
  const currentWeekBounds = useMemo(
    () => getWeekBoundsFromIso(todayIst),
    [todayIst]
  );

  const [viewMode, setViewMode] = useState<'today' | 'weekly'>('today');
  const [selectedWeekStart, setSelectedWeekStart] = useState<string>(
    currentWeekBounds.weekStart
  );
  const [selectedDayDate, setSelectedDayDate] = useState<string>(todayIst);

  const [menus, setMenus] = useState<MessMenuRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMenus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchPublishedMessMenus();
      setMenus(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to load official mess menu.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMenus();
  }, [loadMenus]);

  const activeWeekBounds = useMemo(
    () => getWeekBoundsFromIso(selectedWeekStart),
    [selectedWeekStart]
  );
  const activeWeekDays = useMemo(
    () => getWeekDaysIso(activeWeekBounds.weekStart),
    [activeWeekBounds.weekStart]
  );

  // Sync selectedDayDate when shifting weeks
  useEffect(() => {
    const match = activeWeekDays.some((d) => d.dayDate === selectedDayDate);
    if (!match && activeWeekDays.length > 0) {
      const hasToday = activeWeekDays.find((d) => d.dayDate === todayIst);
      setSelectedDayDate(
        hasToday ? hasToday.dayDate : activeWeekDays[0].dayDate
      );
    }
  }, [activeWeekDays, selectedDayDate, todayIst]);

  const targetDateIso =
    viewMode === 'today' ? todayIst : selectedDayDate || todayIst;

  const activeMenu = useMemo(
    () => selectActiveMenuForDate(menus, targetDateIso),
    [menus, targetDateIso]
  );

  const daySchedule = useMemo(() => {
    if (!activeMenu) return null;
    return getDayMealsForDateFromMenu(activeMenu, targetDateIso);
  }, [activeMenu, targetDateIso]);

  const renderMealCards = (
    mealsMap: Record<MealCategory, MessMenuEntryRecord | null>,
    breakfastScheduleLabel: string
  ) => {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {MEAL_CATEGORIES.map((cat) => {
          const entry = mealsMap[cat.id];
          const items = entry?.items ?? [];
          const isUpdated = Boolean(entry?.is_changed_after_publish);

          return (
            <article
              key={cat.id}
              className={[
                'rounded-2xl border p-5 sm:p-6 flex flex-col justify-between gap-4 transition-colors',
                isUpdated
                  ? 'bg-[#FFFDF8] border-[#C8AD7F]'
                  : 'bg-white border-[#142238]/10',
              ].join(' ')}
            >
              <div>
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#142238]/8">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-[#F7F7F3] border border-[#142238]/10 flex items-center justify-center shrink-0">
                      {MEAL_ICONS[cat.id]}
                    </div>
                    <div>
                      <h3 className="text-sm font-semibold text-[#142238]">
                        {cat.label}
                      </h3>
                      <p className="text-[11px] text-[#5F6B78] tabular-nums">
                        {cat.id === 'breakfast'
                          ? `${cat.windowLabel} · ${breakfastScheduleLabel}`
                          : cat.windowLabel}
                      </p>
                    </div>
                  </div>

                  {isUpdated ? (
                    <StatusBadge tone="demo" label="Updated" />
                  ) : (
                    <StatusBadge tone="approved" label="Published" />
                  )}
                </div>

                {items.length === 0 ? (
                  <p className="mt-4 text-xs text-[#5F6B78] italic">
                    No food items published for {cat.label.toLowerCase()}.
                  </p>
                ) : (
                  <ul className="mt-4 space-y-2">
                    {items.map((item, idx) => (
                      <li
                        key={`${cat.id}-${idx}`}
                        className="flex items-baseline gap-2.5 text-sm text-[#202A36]"
                      >
                        <span className="text-[11px] font-mono text-[#5F6B78] tabular-nums w-4 shrink-0">
                          {String(idx + 1).padStart(2, '0')}
                        </span>
                        <span className="leading-snug">{item}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                {isUpdated && (
                  <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 px-3.5 py-2.5 text-xs text-[#6F5524] leading-relaxed">
                    <p className="font-semibold">
                      Updated{' '}
                      {entry?.last_changed_at
                        ? `on ${formatShortDate(entry.last_changed_at)}`
                        : 'after publication'}
                    </p>
                    {entry?.change_note && (
                      <p className="mt-0.5">{entry.change_note}</p>
                    )}
                  </div>
                )}

                {entry?.notes && (
                  <div className="rounded-xl bg-[#F7F7F3] border border-[#142238]/8 px-3.5 py-2 text-xs text-[#5F6B78]">
                    {entry.notes}
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>
    );
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-14 w-full" />
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-52 w-full" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
        <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
        <h2 className="font-editorial text-2xl text-[#142238]">
          Unable to load digital mess menu
        </h2>
        <p className="text-sm text-[#5F6B78]">{error}</p>
        <Button variant="primary" onClick={loadMenus}>
          Retry
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top View Switcher & Metadata Bar */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="inline-flex rounded-xl bg-[#F7F7F3] p-1 border border-[#142238]/10 self-start">
          <button
            type="button"
            onClick={() => setViewMode('today')}
            className={[
              'px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer',
              viewMode === 'today'
                ? 'bg-[#142238] text-white'
                : 'text-[#5F6B78] hover:text-[#142238]',
            ].join(' ')}
          >
            Today&apos;s Menu
          </button>
          <button
            type="button"
            onClick={() => setViewMode('weekly')}
            className={[
              'px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer',
              viewMode === 'weekly'
                ? 'bg-[#142238] text-white'
                : 'text-[#5F6B78] hover:text-[#142238]',
            ].join(' ')}
          >
            Weekly Menu
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-[#5F6B78]">
          {activeMenu && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Clock className="w-3.5 h-3.5 text-[#34465D]" />
              <span>
                Last Updated: {formatShortDate(activeMenu.updated_at)}
              </span>
            </span>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={loadMenus}
            leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {!activeMenu || !daySchedule ? (
        <div className="rounded-2xl bg-white border border-[#142238]/10">
          <EmptyState
            icon={<CalendarDays className="w-5 h-5" />}
            title="No official mess menu published yet"
            description="Draft menus are only visible to the Mess Committee. Once the official BASEU menu is published, today's meals and the weekly schedule will appear here."
          />
        </div>
      ) : viewMode === 'today' ? (
        <div className="space-y-5">
          {/* Today's Prominent Hero Card */}
          <div className="rounded-2xl bg-[#142238] text-white p-5 sm:p-7 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div>
              <p className="text-[11px] uppercase tracking-[0.12em] text-[#C8AD7F] font-semibold">
                {activeMenu.title}
              </p>
              <h2 className="mt-1.5 font-editorial text-2xl sm:text-3xl font-normal tracking-[-0.02em]">
                {daySchedule.dayName} · {formatShortDate(todayIst)}
              </h2>
              <p className="mt-1.5 text-xs text-white/75">
                Week {daySchedule.cycleWeek} of 4 ·{' '}
                <span className="text-[#9DBBA5] font-medium">
                  {daySchedule.breakfastScheduleLabel}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge
                tone="approved"
                label={`Effective ${formatShortDate(activeMenu.effective_from)}`}
              />
            </div>
          </div>

          {renderMealCards(
            daySchedule.meals,
            daySchedule.breakfastScheduleLabel
          )}

          {activeMenu.footer_note && (
            <div className="rounded-xl bg-white border border-[#142238]/10 px-4 py-3 flex items-center gap-2 text-xs text-[#5F6B78]">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>*{activeMenu.footer_note}</span>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Weekly Navigation + Monday-Sunday Tabs */}
          <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
                  {activeMenu.title} · Week {daySchedule.cycleWeek} of 4 (
                  {daySchedule.breakfastScheduleLabel})
                </p>
                <h2 className="text-base sm:text-lg font-semibold text-[#142238] tabular-nums mt-0.5">
                  {formatWeekRange(
                    activeWeekBounds.weekStart,
                    activeWeekBounds.weekEnd
                  )}
                </h2>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setSelectedWeekStart(
                      shiftWeekStartIso(activeWeekBounds.weekStart, -1).weekStart
                    )
                  }
                  leftIcon={<ChevronLeft className="w-3.5 h-3.5" />}
                >
                  Prev Week
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setSelectedWeekStart(currentWeekBounds.weekStart)
                  }
                >
                  This Week
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setSelectedWeekStart(
                      shiftWeekStartIso(activeWeekBounds.weekStart, 1).weekStart
                    )
                  }
                  rightIcon={<ChevronRight className="w-3.5 h-3.5" />}
                >
                  Next Week
                </Button>
              </div>
            </div>

            <div
              className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2"
              role="tablist"
              aria-label="Days of the week"
            >
              {activeWeekDays.map((day) => {
                const isToday = day.dayDate === todayIst;
                const isSelected = targetDateIso === day.dayDate;
                return (
                  <button
                    key={day.dayDate}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedDayDate(day.dayDate)}
                    className={[
                      'rounded-xl px-3 py-2.5 text-left border transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[#142238] text-white border-[#142238]'
                        : isToday
                        ? 'bg-[#EEF4EF] text-[#245235] border-[#9DBBA5]'
                        : 'bg-[#F7F7F3] text-[#202A36] border-[#142238]/10 hover:border-[#142238]/25',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold truncate">
                        {day.dayName.slice(0, 3)}
                      </span>
                      {isToday && (
                        <span
                          className={[
                            'text-[10px] font-semibold px-1.5 py-0.5 rounded-full',
                            isSelected
                              ? 'bg-[#C8AD7F] text-[#142238]'
                              : 'bg-[#245235] text-white',
                          ].join(' ')}
                        >
                          Today
                        </span>
                      )}
                    </div>
                    <p
                      className={[
                        'mt-0.5 text-[11px] tabular-nums',
                        isSelected ? 'text-white/75' : 'text-[#5F6B78]',
                      ].join(' ')}
                    >
                      {formatShortDate(day.dayDate)}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {renderMealCards(
            daySchedule.meals,
            daySchedule.breakfastScheduleLabel
          )}

          {activeMenu.footer_note && (
            <div className="rounded-xl bg-white border border-[#142238]/10 px-4 py-3 flex items-center gap-2 text-xs text-[#5F6B78]">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>*{activeMenu.footer_note}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
