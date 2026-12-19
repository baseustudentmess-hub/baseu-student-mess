import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Eye,
  FilePlus2,
  Globe,
  Layers,
  Pencil,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  Skeleton,
  StatusBadge,
  Textarea,
  useToast,
  type BadgeTone,
} from '../design-system';
import { formatShortDate, getCurrentIstDateString } from '../domain/finance';
import {
  MEAL_CATEGORIES,
  ORDERED_WEEKDAYS,
  createMessMenuDraftAdmin,
  fetchAdminMessMenuWorkspace,
  getWeekBoundsFromIso,
  importOfficialBaseuMenuAdmin,
  parseMultiFoodItems,
  setMessMenuStatusAdmin,
  updateMessMenuEntryAdmin,
} from '../services/menuService';
import type {
  MealCategory,
  MenuScheduleVariant,
  MessMenuAuditLogRecord,
  MessMenuEntryRecord,
  MessMenuRecord,
  MessMenuStatus,
} from '../types/portal';

const MENU_STATUS_BADGE: Record<
  MessMenuStatus,
  { tone: BadgeTone; label: string }
> = {
  draft: { tone: 'pending', label: 'Draft · Admin Only' },
  published: { tone: 'approved', label: 'Published · Live' },
  archived: { tone: 'posted', label: 'Archived Version' },
};

export const AdminMenuManagementView: React.FC = () => {
  const { showToast } = useToast();
  const currentWeekMonday = getWeekBoundsFromIso(getCurrentIstDateString()).weekStart;

  const [menus, setMenus] = useState<MessMenuRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<MessMenuAuditLogRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedMenuId, setSelectedMenuId] = useState<string>('');
  const [selectedDow, setSelectedDow] = useState<number>(1);
  const [breakfastTab, setBreakfastTab] = useState<'week_1_3' | 'week_2_4'>(
    'week_1_3'
  );

  // Modals & forms
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('BASEU Student-Run Mess — Official Menu');
  const [newEffectiveFrom, setNewEffectiveFrom] = useState(currentWeekMonday);
  const [copySourceId, setCopySourceId] = useState<string>('');

  const [importOpen, setImportOpen] = useState(false);
  const [importEffectiveFrom, setImportEffectiveFrom] =
    useState(currentWeekMonday);
  const [importPublishNow, setImportPublishNow] = useState(true);

  const [editEntryTarget, setEditEntryTarget] =
    useState<MessMenuEntryRecord | null>(null);
  const [editItemsText, setEditItemsText] = useState('');
  const [editNotesText, setEditNotesText] = useState('');
  const [editChangeNote, setEditChangeNote] = useState('');

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewBreakfast, setPreviewBreakfast] = useState<
    'week_1_3' | 'week_2_4'
  >('week_1_3');

  const [publishConfirmStatus, setPublishConfirmStatus] = useState<
    'published' | 'draft' | null
  >(null);
  const [publishEffectiveFrom, setPublishEffectiveFrom] =
    useState(currentWeekMonday);

  const [busy, setBusy] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchAdminMessMenuWorkspace();
      setMenus(data.menus);
      setAuditLogs(data.auditLogs);
      setSelectedMenuId((prev) =>
        prev && data.menus.some((m) => m.id === prev)
          ? prev
          : data.menus.find((m) => m.status === 'published')?.id ??
            data.menus[0]?.id ??
            ''
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to load Menu Management workspace.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const activeMenu: MessMenuRecord | null = useMemo(
    () => menus.find((m) => m.id === selectedMenuId) ?? menus[0] ?? null,
    [menus, selectedMenuId]
  );

  const getEntryForSlot = (
    dow: number,
    category: MealCategory,
    variant: MenuScheduleVariant
  ): MessMenuEntryRecord | null => {
    if (!activeMenu) return null;
    return (
      activeMenu.entries.find(
        (e) =>
          e.day_of_week === dow &&
          e.meal_category === category &&
          e.schedule_variant === variant
      ) ?? null
    );
  };

  const openEditModal = (entry: MessMenuEntryRecord) => {
    setEditEntryTarget(entry);
    setEditItemsText(entry.items.join('\n'));
    setEditNotesText(entry.notes ?? '');
    setEditChangeNote(entry.change_note ?? '');
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editEntryTarget) return;
    const parsedItems = parseMultiFoodItems(editItemsText);

    setBusy(true);
    try {
      await updateMessMenuEntryAdmin({
        entryId: editEntryTarget.id,
        items: parsedItems,
        notes: editNotesText,
        changeNote: editChangeNote,
      });
      setEditEntryTarget(null);
      await loadWorkspace();
      showToast({
        tone: 'success',
        title: 'Meal schedule saved',
        description:
          activeMenu?.status === 'published'
            ? 'Published meal updated and marked with an Updated indicator.'
            : 'Saved changes to draft menu.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Save failed',
        description:
          err instanceof Error ? err.message : 'Unable to save meal items.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateDraftMenu = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const created = await createMessMenuDraftAdmin({
        title: newTitle,
        effectiveFrom: newEffectiveFrom,
        copyFromMenuId: copySourceId || null,
      });
      setCreateOpen(false);
      setSelectedMenuId(created.id);
      await loadWorkspace();
      showToast({
        tone: 'success',
        title: 'Menu draft created',
        description: `Created "${created.title}" effective ${formatShortDate(
          created.effective_from
        )}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Creation failed',
        description:
          err instanceof Error ? err.message : 'Unable to create menu.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImportOfficialMenu = async () => {
    setBusy(true);
    try {
      const created = await importOfficialBaseuMenuAdmin({
        effectiveFrom: importEffectiveFrom,
        publishImmediately: importPublishNow,
      });
      setImportOpen(false);
      setSelectedMenuId(created.id);
      await loadWorkspace();
      showToast({
        tone: 'success',
        title: 'Loaded BASEU Student-Run Mess — Official Menu',
        description: importPublishNow
          ? 'Imported verbatim from Mess Menu 2.pdf and published to students.'
          : 'Imported verbatim from Mess Menu 2.pdf as a draft for review.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Import failed',
        description:
          err instanceof Error ? err.message : 'Unable to import official menu.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPublishToggle = async () => {
    if (!activeMenu || !publishConfirmStatus) return;
    setBusy(true);
    try {
      await setMessMenuStatusAdmin({
        menuId: activeMenu.id,
        status: publishConfirmStatus,
        effectiveFrom: publishEffectiveFrom,
      });
      setPublishConfirmStatus(null);
      await loadWorkspace();
      showToast({
        tone: publishConfirmStatus === 'published' ? 'success' : 'info',
        title:
          publishConfirmStatus === 'published'
            ? 'Menu published'
            : 'Menu unpublished (Draft)',
        description:
          publishConfirmStatus === 'published'
            ? 'Active students can now view this menu automatically.'
            : 'Draft menu hidden from students; previous published menus remain archived.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Publish change failed',
        description:
          err instanceof Error ? err.message : 'Unable to change status.',
      });
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Skeleton className="h-64 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-2xl bg-white border border-[#9E342D]/25 p-8 text-center max-w-xl mx-auto space-y-4">
        <AlertTriangle className="w-8 h-8 text-[#9E342D] mx-auto" />
        <h2 className="font-editorial text-2xl text-[#142238]">
          Unable to load Menu Management
        </h2>
        <p className="text-sm text-[#5F6B78]">{error}</p>
        <Button variant="primary" onClick={loadWorkspace}>
          Retry
        </Button>
      </div>
    );
  }

  const selectedDayName =
    ORDERED_WEEKDAYS.find((d) => d.dayOfWeek === selectedDow)?.dayName ??
    'Monday';

  return (
    <div className="space-y-6">
      {/* Top Toolbar & Versions Bar */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
              Menu Versions &amp; Publishing
            </p>
            <h2 className="text-lg font-semibold text-[#142238] mt-0.5">
              {activeMenu ? activeMenu.title : 'Digital Mess Menu Authoring'}
            </h2>
            {activeMenu && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-[#5F6B78]">
                <StatusBadge
                  tone={MENU_STATUS_BADGE[activeMenu.status].tone}
                  label={MENU_STATUS_BADGE[activeMenu.status].label}
                />
                <span className="tabular-nums">
                  Version {activeMenu.version_number} · Effective{' '}
                  {formatShortDate(activeMenu.effective_from)}
                </span>
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Clock className="w-3.5 h-3.5" />
                  Last Updated: {formatShortDate(activeMenu.updated_at)}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setCopySourceId(activeMenu?.id ?? '');
                setCreateOpen(true);
              }}
              leftIcon={<FilePlus2 className="w-3.5 h-3.5" />}
            >
              New Menu Version
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setImportEffectiveFrom(currentWeekMonday);
                setImportOpen(true);
              }}
              leftIcon={<Layers className="w-3.5 h-3.5" />}
            >
              Import Mess Menu 2.pdf
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={loadWorkspace}
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            >
              Refresh
            </Button>
          </div>
        </div>

        {/* Version Switcher Pills */}
        {menus.length > 0 && (
          <div className="pt-4 border-t border-[#142238]/8">
            <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium mb-2">
              All Menu Versions ({menus.length})
            </p>
            <div className="flex flex-wrap gap-2">
              {menus.map((m) => {
                const isSelected = activeMenu?.id === m.id;
                const badge = MENU_STATUS_BADGE[m.status];
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setSelectedMenuId(m.id)}
                    className={[
                      'inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs border transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[#142238] text-white border-[#142238]'
                        : 'bg-[#F7F7F3] text-[#202A36] border-[#142238]/12 hover:border-[#142238]/30',
                    ].join(' ')}
                  >
                    <span className="font-medium truncate max-w-[200px]">
                      v{m.version_number} · {formatShortDate(m.effective_from)}
                    </span>
                    <StatusBadge tone={badge.tone} label={m.status} />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Empty State or Active Schedule Editor */}
      {!activeMenu ? (
        <div className="rounded-2xl bg-white border border-[#142238]/10">
          <EmptyState
            icon={<Layers className="w-5 h-5" />}
            title="No mess menu version created yet"
            description="Import the official BASEU Student-Run Mess schedule from Mess Menu 2.pdf or create a new draft menu version."
            action={
              <Button
                variant="primary"
                onClick={() => setImportOpen(true)}
                leftIcon={<Layers className="w-4 h-4" />}
              >
                Import BASEU Official Menu
              </Button>
            }
          />
        </div>
      ) : (
        <div className="space-y-5">
          {/* Publish / Preview / Day Tabs */}
          <div className="rounded-2xl bg-white border border-[#142238]/10 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#142238]/8">
              <p className="text-xs text-[#5F6B78]">
                {activeMenu.status === 'draft'
                  ? 'Draft menu: visible to administrators only. Preview and publish when verified.'
                  : activeMenu.status === 'published'
                  ? 'Published live menu: edits highlight updated meals with a timestamp and optional explanation.'
                  : 'Archived historical menu version preserved for reference.'}
              </p>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setPreviewOpen(true)}
                  leftIcon={<Eye className="w-3.5 h-3.5" />}
                >
                  Preview
                </Button>
                {activeMenu.status !== 'published' ? (
                  <Button
                    variant="approve"
                    size="sm"
                    onClick={() => {
                      setPublishEffectiveFrom(activeMenu.effective_from);
                      setPublishConfirmStatus('published');
                    }}
                    leftIcon={<Globe className="w-3.5 h-3.5" />}
                  >
                    Publish Menu
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setPublishEffectiveFrom(activeMenu.effective_from);
                      setPublishConfirmStatus('draft');
                    }}
                  >
                    Unpublish to Draft
                  </Button>
                )}
              </div>
            </div>

            {/* Monday–Sunday Tabs */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {ORDERED_WEEKDAYS.map((wd) => {
                const active = selectedDow === wd.dayOfWeek;
                return (
                  <button
                    key={wd.dayOfWeek}
                    type="button"
                    onClick={() => setSelectedDow(wd.dayOfWeek)}
                    className={[
                      'rounded-xl px-3 py-2.5 text-center border text-xs font-semibold transition-colors cursor-pointer',
                      active
                        ? 'bg-[#142238] text-white border-[#142238]'
                        : 'bg-[#F7F7F3] text-[#202A36] border-[#142238]/10 hover:border-[#142238]/30',
                    ].join(' ')}
                  >
                    {wd.dayName}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4 Meal Schedule Cards (Breakfast toggles Week 1&3 vs Week 2&4; Lunch/Snacks/Dinner are Common) */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {MEAL_CATEGORIES.map((cat) => {
              const variant: MenuScheduleVariant =
                cat.id === 'breakfast' ? breakfastTab : 'common';
              const entry = getEntryForSlot(selectedDow, cat.id, variant);

              return (
                <section
                  key={`${cat.id}-${variant}`}
                  className={[
                    'rounded-2xl border p-5 space-y-4',
                    entry?.is_changed_after_publish
                      ? 'bg-[#FFFDF8] border-[#C8AD7F]'
                      : 'bg-white border-[#142238]/10',
                  ].join(' ')}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#142238]/8">
                    <div>
                      <h3 className="text-sm font-semibold text-[#142238]">
                        {selectedDayName} · {cat.label}
                      </h3>
                      <p className="text-[11px] text-[#5F6B78]">
                        {cat.id === 'breakfast'
                          ? breakfastTab === 'week_1_3'
                            ? 'Week 1 & 3 Alternating Breakfast'
                            : 'Week 2 & 4 Alternating Breakfast'
                          : 'Common Schedule (Weeks 1–4)'}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {entry?.is_changed_after_publish && (
                        <StatusBadge tone="demo" label="Updated" />
                      )}
                      {entry && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => openEditModal(entry)}
                          leftIcon={<Pencil className="w-3.5 h-3.5" />}
                        >
                          Edit
                        </Button>
                      )}
                    </div>
                  </div>

                  {cat.id === 'breakfast' && (
                    <div className="inline-flex rounded-lg bg-[#F7F7F3] p-1 border border-[#142238]/10">
                      <button
                        type="button"
                        onClick={() => setBreakfastTab('week_1_3')}
                        className={[
                          'px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer',
                          breakfastTab === 'week_1_3'
                            ? 'bg-[#142238] text-white'
                            : 'text-[#5F6B78]',
                        ].join(' ')}
                      >
                        Week 1 &amp; 3
                      </button>
                      <button
                        type="button"
                        onClick={() => setBreakfastTab('week_2_4')}
                        className={[
                          'px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer',
                          breakfastTab === 'week_2_4'
                            ? 'bg-[#142238] text-white'
                            : 'text-[#5F6B78]',
                        ].join(' ')}
                      >
                        Week 2 &amp; 4
                      </button>
                    </div>
                  )}

                  {!entry || entry.items.length === 0 ? (
                    <p className="text-xs text-[#5F6B78] italic">
                      No food items added for this slot yet.
                    </p>
                  ) : (
                    <ul className="space-y-1.5">
                      {entry.items.map((item, idx) => (
                        <li
                          key={idx}
                          className="flex items-baseline gap-2 text-sm text-[#202A36]"
                        >
                          <span className="text-[11px] font-mono text-[#5F6B78] w-4">
                            {idx + 1}.
                          </span>
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {entry?.change_note && (
                    <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 px-3 py-2 text-xs text-[#6F5524]">
                      <strong>Change Notice:</strong> {entry.change_note}
                    </div>
                  )}

                  {entry?.notes && (
                    <p className="text-xs text-[#5F6B78] border-t border-[#142238]/8 pt-2">
                      Note: {entry.notes}
                    </p>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      )}

      {/* Menu Audit History */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6">
        <h3 className="text-sm font-semibold text-[#142238] pb-3 border-b border-[#142238]/8">
          Menu Publication &amp; Edit Activity ({auditLogs.length})
        </h3>
        {auditLogs.length === 0 ? (
          <p className="py-6 text-center text-xs text-[#5F6B78]">
            No menu authoring actions logged yet.
          </p>
        ) : (
          <ul className="divide-y divide-[#142238]/[0.07]">
            {auditLogs.slice(0, 10).map((log) => (
              <li
                key={log.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-medium text-[#142238]">{log.summary}</p>
                  <p className="text-[#5F6B78]">
                    {log.actor?.full_name ?? 'Administrator'} ·{' '}
                    {log.action.replace(/_/g, ' ')}
                  </p>
                </div>
                <span className="text-[#5F6B78] tabular-nums shrink-0">
                  {formatShortDate(log.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Edit Meal Modal */}
      <Modal
        open={Boolean(editEntryTarget)}
        onClose={() => !busy && setEditEntryTarget(null)}
        title={
          editEntryTarget
            ? `Edit ${editEntryTarget.day_name} · ${editEntryTarget.meal_category.replace(
                '_',
                ' '
              )}`
            : 'Edit Meal'
        }
        subtitle={
          editEntryTarget
            ? editEntryTarget.schedule_variant === 'common'
              ? 'Common Weekly Schedule (Weeks 1–4)'
              : editEntryTarget.schedule_variant === 'week_1_3'
              ? 'Week 1 & 3 Breakfast Schedule'
              : 'Week 2 & 4 Breakfast Schedule'
            : undefined
        }
      >
        {editEntryTarget && (
          <form onSubmit={handleSaveEntry} className="space-y-4">
            <Textarea
              label="Food Items (one item per line, or comma-separated) *"
              rows={6}
              value={editItemsText}
              onChange={(e) => setEditItemsText(e.target.value)}
            />
            <Input
              label="Optional Note"
              placeholder="e.g., Subject to changes across the entire menu."
              value={editNotesText}
              onChange={(e) => setEditNotesText(e.target.value)}
            />
            {activeMenu?.status === 'published' && (
              <Input
                label="Menu Change Announcement (Optional)"
                placeholder="e.g., Menu changed due to ingredient availability."
                value={editChangeNote}
                onChange={(e) => setEditChangeNote(e.target.value)}
                helperText="Displayed cleanly beside an 'Updated' indicator on this meal card without spamming students."
              />
            )}
            <div className="pt-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={busy}
                onClick={() => setEditEntryTarget(null)}
              >
                <X className="w-3.5 h-3.5 mr-1" />
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={busy}>
                <Check className="w-3.5 h-3.5 mr-1" />
                Save Meal Items
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Preview Before Publishing Modal */}
      <Modal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title={`Student Preview — ${activeMenu?.title ?? ''}`}
        subtitle={`Effective from ${
          activeMenu ? formatShortDate(activeMenu.effective_from) : ''
        }`}
      >
        {activeMenu && (
          <div className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#142238]">
                {selectedDayName} Preview
              </span>
              <div className="inline-flex rounded-lg bg-[#F7F7F3] p-1 border border-[#142238]/10">
                <button
                  type="button"
                  onClick={() => setPreviewBreakfast('week_1_3')}
                  className={[
                    'px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer',
                    previewBreakfast === 'week_1_3'
                      ? 'bg-[#142238] text-white'
                      : 'text-[#5F6B78]',
                  ].join(' ')}
                >
                  Week 1 &amp; 3
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewBreakfast('week_2_4')}
                  className={[
                    'px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer',
                    previewBreakfast === 'week_2_4'
                      ? 'bg-[#142238] text-white'
                      : 'text-[#5F6B78]',
                  ].join(' ')}
                >
                  Week 2 &amp; 4
                </button>
              </div>
            </div>

            {MEAL_CATEGORIES.map((cat) => {
              const entry = getEntryForSlot(
                selectedDow,
                cat.id,
                cat.id === 'breakfast' ? previewBreakfast : 'common'
              );
              return (
                <div
                  key={cat.id}
                  className="rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5 text-xs"
                >
                  <p className="font-semibold text-[#142238]">{cat.label}</p>
                  <p className="mt-1 text-[#202A36]">
                    {entry && entry.items.length > 0
                      ? entry.items.join(', ')
                      : 'No items listed'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </Modal>

      {/* Import Official Mess Menu 2.pdf Modal */}
      <Modal
        open={importOpen}
        onClose={() => !busy && setImportOpen(false)}
        title="Import BASEU Student-Run Mess — Official Menu"
        subtitle="Creates the exact Week 1 & 3 / 2 & 4 schedule from Mess Menu 2.pdf"
        footer={
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setImportOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={handleImportOfficialMenu}
              leftIcon={<Layers className="w-4 h-4" />}
            >
              {importPublishNow ? 'Import & Publish Menu' : 'Import as Draft'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <Input
            label="Menu Effective Date (snaps to Monday)"
            type="date"
            value={importEffectiveFrom}
            onChange={(e) => setImportEffectiveFrom(e.target.value)}
            helperText={`Week 1 starts ${
              getWeekBoundsFromIso(importEffectiveFrom).weekStart
            }; Weeks 1–4 rotate continuously from this date.`}
          />

          <label className="flex items-start gap-2.5 text-xs text-[#202A36] cursor-pointer rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-3.5">
            <input
              type="checkbox"
              checked={importPublishNow}
              onChange={(e) => setImportPublishNow(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-[#142238]/30 text-[#142238]"
            />
            <span>
              <strong>Publish immediately</strong> after importing so students see
              &ldquo;BASEU Student-Run Mess — Official Menu&rdquo; right away.
            </span>
          </label>
        </div>
      </Modal>

      {/* Create New Menu Version Modal */}
      <Modal
        open={createOpen}
        onClose={() => !busy && setCreateOpen(false)}
        title="Create New Menu Version"
        subtitle="Author a future or updated menu version while preserving previous published menus"
      >
        <form onSubmit={handleCreateDraftMenu} className="space-y-4">
          <Input
            label="Menu Title *"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            required
          />
          <Input
            label="Effective From Date (Monday)"
            type="date"
            value={newEffectiveFrom}
            onChange={(e) => setNewEffectiveFrom(e.target.value)}
            required
          />
          {menus.length > 0 && (
            <div className="space-y-1.5">
              <label className="block text-[13px] font-medium text-[#202A36]">
                Copy Items From Existing Menu (Optional)
              </label>
              <select
                value={copySourceId}
                onChange={(e) => setCopySourceId(e.target.value)}
                className="w-full h-11 px-3.5 rounded-xl bg-white text-sm border border-[#142238]/14"
              >
                <option value="">Start blank schedule</option>
                {menus.map((m) => (
                  <option key={m.id} value={m.id}>
                    v{m.version_number} — {m.title} (
                    {formatShortDate(m.effective_from)})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="pt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={busy}>
              Create Draft
            </Button>
          </div>
        </form>
      </Modal>

      {/* Publish / Unpublish Confirmation Modal */}
      <Modal
        open={Boolean(publishConfirmStatus)}
        onClose={() => !busy && setPublishConfirmStatus(null)}
        title={
          publishConfirmStatus === 'published'
            ? 'Publish Official Mess Menu'
            : 'Move Menu Back to Draft'
        }
        footer={
          <>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setPublishConfirmStatus(null)}
            >
              Cancel
            </Button>
            <Button
              variant={
                publishConfirmStatus === 'published' ? 'approve' : 'primary'
              }
              loading={busy}
              onClick={handleConfirmPublishToggle}
              leftIcon={<ShieldCheck className="w-4 h-4" />}
            >
              {publishConfirmStatus === 'published'
                ? 'Confirm Publish'
                : 'Revert to Draft'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {publishConfirmStatus === 'published' && (
            <Input
              label="Effective From Date"
              type="date"
              value={publishEffectiveFrom}
              onChange={(e) => setPublishEffectiveFrom(e.target.value)}
            />
          )}
          <p className="text-xs text-[#5F6B78] leading-relaxed">
            {publishConfirmStatus === 'published'
              ? 'Publishing makes this menu visible to all active students and archives any previously active published menu for reference.'
              : 'Reverting to draft immediately hides this menu version from students.'}
          </p>
        </div>
      </Modal>
    </div>
  );
};
