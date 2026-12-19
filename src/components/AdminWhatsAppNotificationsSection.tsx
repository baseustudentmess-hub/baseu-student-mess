import React, { useMemo, useState } from 'react';
import { Bell, Mail, MessageSquare, Send, ShieldCheck } from 'lucide-react';
import {
  Button,
  Input,
  Select,
  StatusBadge,
  useToast,
} from '../design-system';
import {
  COMMITTEE_NAME,
  formatBillingMonth,
  formatShortDate,
} from '../domain/finance';
import {
  sendWhatsappRemindersAdmin,
  updateNotificationSettingsAdmin,
} from '../services/adminService';
import type {
  NotificationLogRecord,
  PortalSettingsRecord,
  ProfileRecord,
} from '../types/portal';

interface AdminWhatsAppNotificationsSectionProps {
  students: ProfileRecord[];
  selectedMonth: string;
  portalSettings: PortalSettingsRecord | null;
  notificationLogs: NotificationLogRecord[];
  onRefresh: () => Promise<void>;
}

export const AdminWhatsAppNotificationsSection: React.FC<
  AdminWhatsAppNotificationsSectionProps
> = ({
  students,
  selectedMonth,
  portalSettings,
  notificationLogs,
  onRefresh,
}) => {
  const { showToast } = useToast();
  const [waMode, setWaMode] = useState<'disabled' | 'simulation' | 'cloud_api'>(
    portalSettings?.whatsapp_mode ?? 'simulation'
  );
  const [schedule, setSchedule] = useState(
    portalSettings?.whatsapp_reminder_schedule ?? 'monthly_10th'
  );
  const [frequency, setFrequency] = useState<'once' | 'every_3_days' | 'weekly'>(
    portalSettings?.whatsapp_reminder_frequency ?? 'every_3_days'
  );
  const [sendTime, setSendTime] = useState(
    portalSettings?.whatsapp_reminder_time ?? '10:00'
  );
  const [emailEnabled, setEmailEnabled] = useState(
    Boolean(portalSettings?.email_notifications_enabled)
  );
  const [excludedIds, setExcludedIds] = useState<string[]>(
    portalSettings?.whatsapp_excluded_student_ids ?? []
  );
  const [savingRules, setSavingRules] = useState(false);
  const [sendingReminders, setSendingReminders] = useState(false);
  const [channelFilter, setChannelFilter] = useState<'all' | 'whatsapp' | 'email'>(
    'all'
  );

  const studentNameMap = useMemo(
    () =>
      new Map(
        students.map((s) => [
          s.id,
          `${s.full_name} (${s.student_roll_no ?? 'RESIDENT'})`,
        ])
      ),
    [students]
  );

  const activeStudents = useMemo(
    () => students.filter((s) => s.account_status === 'active'),
    [students]
  );

  const filteredLogs = useMemo(
    () =>
      notificationLogs.filter(
        (n) => channelFilter === 'all' || n.channel === channelFilter
      ),
    [notificationLogs, channelFilter]
  );

  const toggleExcluded = (id: string) => {
    setExcludedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      await updateNotificationSettingsAdmin({
        whatsappMode: waMode,
        reminderSchedule: schedule,
        reminderFrequency: frequency,
        reminderTime: sendTime,
        excludedStudentIds: excludedIds,
        emailEnabled,
      });
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Notification & reminder controls saved',
        description:
          waMode === 'simulation'
            ? 'WhatsApp reminders run strictly in Simulation Mode (zero live outbound messages).'
            : 'Notification preferences saved.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Could not save settings',
        description: err instanceof Error ? err.message : 'Database error.',
      });
    } finally {
      setSavingRules(false);
    }
  };

  const handleTriggerReminders = async () => {
    setSendingReminders(true);
    try {
      const res = await sendWhatsappRemindersAdmin({
        billingMonth: selectedMonth,
      });
      await onRefresh();
      showToast({
        tone: 'info',
        title: `Simulated ${res.sent_count} WhatsApp reminder(s)`,
        description: `For ${formatBillingMonth(res.billing_month)} (${res.skipped_pending_verification} skipped awaiting verification). Mode: ${res.mode}.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Reminder dispatch failed',
        description: err instanceof Error ? err.message : 'Server error.',
      });
    } finally {
      setSendingReminders(false);
    }
  };

  return (
    <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
      <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <MessageSquare className="w-4 h-4 text-[#142238]" />
            <h3 className="text-base font-semibold text-[#142238]">
              WhatsApp Simulation &amp; Email Payment Notifications
            </h3>
            <StatusBadge
              tone={waMode === 'simulation' ? 'demo' : waMode === 'disabled' ? 'rejected' : 'pending'}
              label={
                waMode === 'simulation'
                  ? 'WhatsApp Simulation Mode'
                  : waMode === 'cloud_api'
                  ? 'WABA Cloud API (Awaiting Keys)'
                  : 'Disabled'
              }
            />
          </div>
          <p className="text-xs text-[#5F6B78] mt-0.5">
            Controls unpaid fee reminders, verification alerts, refunds &amp; fee
            revision broadcasts for {COMMITTEE_NAME}.
          </p>
        </div>

        <Button
          variant="primary"
          size="sm"
          loading={sendingReminders}
          onClick={handleTriggerReminders}
          leftIcon={<Send className="w-3.5 h-3.5" />}
        >
          Simulate Unpaid Reminders ({formatBillingMonth(selectedMonth)})
        </Button>
      </div>

      <div className="p-5 sm:p-6 space-y-6">
        <div className="rounded-xl bg-[#F9F3E6]/70 border border-[#C8AD7F]/50 px-4 py-3 flex items-start gap-2.5 text-xs text-[#6F5524]">
          <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#8A6727]" />
          <span>
            <strong>Strict Simulation Safeguard:</strong> No WhatsApp Business
            Cloud API phone number is connected yet. Simulated logs are archived
            below cleanly without unofficial automation. Students with{' '}
            <strong>Paid</strong> or <strong>Pending Verification</strong>{' '}
            status are excluded from unpaid reminders automatically.
          </span>
        </div>

        <form onSubmit={handleSaveRules} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <Select
              label="WhatsApp Delivery Mode"
              value={waMode}
              onChange={(e) =>
                setWaMode(
                  e.target.value as 'disabled' | 'simulation' | 'cloud_api'
                )
              }
            >
              <option value="simulation">Simulation Mode (Recommended)</option>
              <option value="cloud_api">Official WABA Cloud API (Pending Keys)</option>
              <option value="disabled">Disabled</option>
            </Select>

            <Select
              label="Automated Reminder Schedule"
              value={schedule}
              onChange={(e) => setSchedule(e.target.value)}
            >
              <option value="monthly_5th">5th of Billing Month</option>
              <option value="monthly_10th">10th of Billing Month</option>
              <option value="due_minus_3">3 Days Before Due Date</option>
            </Select>

            <Select
              label="Follow-up Frequency"
              value={frequency}
              onChange={(e) =>
                setFrequency(
                  e.target.value as 'once' | 'every_3_days' | 'weekly'
                )
              }
            >
              <option value="once">Single Reminder</option>
              <option value="every_3_days">Every 3 Days Until Paid</option>
              <option value="weekly">Weekly</option>
            </Select>

            <Input
              label="Sending Time (IST)"
              type="time"
              value={sendTime}
              onChange={(e) => setSendTime(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
            <div className="rounded-xl border border-[#142238]/10 p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#142238]">
                  Individual Student Exclusions ({excludedIds.length} excluded)
                </span>
                {excludedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setExcludedIds([])}
                    className="text-[11px] text-[#34465D] underline cursor-pointer"
                  >
                    Clear All
                  </button>
                )}
              </div>
              <div className="max-h-32 overflow-y-auto divide-y divide-[#142238]/6 text-xs">
                {activeStudents.slice(0, 50).map((s) => {
                  const checked = excludedIds.includes(s.id);
                  return (
                    <label
                      key={s.id}
                      className="flex items-center justify-between py-1.5 cursor-pointer"
                    >
                      <span className="text-[#202A36] truncate pr-2">
                        {s.full_name}{' '}
                        <span className="text-[#5F6B78] font-mono">
                          ({s.student_roll_no ?? '—'})
                        </span>
                      </span>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleExcluded(s.id)}
                        className="rounded border-[#142238]/30 text-[#142238]"
                      />
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="rounded-xl border border-[#142238]/10 p-3.5 space-y-3 text-xs">
              <div className="flex items-start gap-2.5">
                <Mail className="w-4 h-4 text-[#142238] shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-semibold text-[#142238]">
                    Email Payment Confirmations (Resend API)
                  </p>
                  <p className="text-[#5F6B78]">
                    Requires <span className="font-mono">RESEND_API_KEY</span>{' '}
                    &amp; <span className="font-mono">PORTAL_FROM_EMAIL</span> in
                    Supabase Edge secrets. Skipped safely when unconfigured.
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 font-medium text-[#142238] cursor-pointer">
                <input
                  type="checkbox"
                  checked={emailEnabled}
                  onChange={(e) => setEmailEnabled(e.target.checked)}
                />
                Enable payment confirmation &amp; receipt emails when configured
              </label>
              <div>
                <Button type="submit" variant="secondary" size="sm" loading={savingRules}>
                  Save Notification Rules
                </Button>
              </div>
            </div>
          </div>
        </form>

        {/* Notification Dispatch History */}
        <div className="space-y-3 pt-2 border-t border-[#142238]/8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[#142238] inline-flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5" />
              Notification Dispatch History ({filteredLogs.length})
            </p>
            <div className="w-40">
              <Select
                compact
                aria-label="Filter notification logs"
                value={channelFilter}
                onChange={(e) =>
                  setChannelFilter(
                    e.target.value as 'all' | 'whatsapp' | 'email'
                  )
                }
              >
                <option value="all">All Channels</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="email">Email</option>
              </Select>
            </div>
          </div>

          {filteredLogs.length === 0 ? (
            <p className="text-xs text-[#5F6B78] py-4 text-center bg-[#F7F7F3] rounded-xl">
              No WhatsApp or Email notification logs recorded yet. Simulate
              reminders or verify a payment to inspect entries.
            </p>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-[#142238]/8 rounded-xl border border-[#142238]/10">
              {filteredLogs.slice(0, 40).map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-[#142238]">
                      <span className="uppercase text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#F7F7F3] mr-1.5">
                        {log.channel}
                      </span>
                      {studentNameMap.get(log.student_id) ?? log.recipient ?? 'Student'} ·{' '}
                      <span className="text-[#5F6B78] capitalize">
                        {log.event_type.replace(/_/g, ' ')}
                      </span>
                    </p>
                    <p className="text-[#5F6B78] mt-0.5 truncate">
                      {log.message_body}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge
                      tone={
                        log.delivery_status === 'sent'
                          ? 'approved'
                          : log.delivery_status === 'simulated'
                          ? 'demo'
                          : log.delivery_status === 'failed'
                          ? 'rejected'
                          : 'posted'
                      }
                      label={log.delivery_status.replace(/_/g, ' ')}
                    />
                    <span className="text-[11px] text-[#5F6B78] tabular-nums">
                      {formatShortDate(log.created_at)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
