import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Fingerprint,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ResponsiveTable,
  Select,
  Skeleton,
  StatusBadge,
  Textarea,
  useToast,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import { formatINR, formatShortDate } from '../domain/finance';
import {
  fetchAdminAttendanceData,
  parseEsslAttendanceExport,
  saveStudentDeviceMappingAdmin,
  syncAttendanceBatchAdmin,
  upsertAttendanceDeviceAdmin,
  type AdminAttendancePayload,
} from '../services/attendanceService';
import type {
  AttendanceDeviceRecord,
  AttendanceIntegrationMode,
  AttendanceSyncRunRecord,
  ProfileRecord,
  ReductionAttendanceAdjustmentRecord,
} from '../types/portal';

interface AdminAttendanceViewProps {
  students: ProfileRecord[];
  onRefreshParent: () => Promise<void>;
}

function deviceStatusTone(status: string): { tone: BadgeTone; label: string } {
  switch (status) {
    case 'success':
      return { tone: 'approved', label: 'Synced' };
    case 'offline':
    case 'failed':
      return { tone: 'rejected', label: status === 'offline' ? 'Offline' : 'Failed' };
    case 'partial':
      return { tone: 'demo', label: 'Partial' };
    default:
      return { tone: 'pending', label: 'Awaiting Device' };
  }
}

export const AdminAttendanceView: React.FC<AdminAttendanceViewProps> = ({
  students,
  onRefreshParent,
}) => {
  const { showToast } = useToast();
  const [data, setData] = useState<AdminAttendancePayload>({
    devices: [],
    mappings: [],
    syncRuns: [],
    logs: [],
    adjustments: [],
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Device registration modal
  const [deviceModalOpen, setDeviceModalOpen] = useState(false);
  const [deviceName, setDeviceName] = useState('Main Dining Hall K21 Pro');
  const [serialNumber, setSerialNumber] = useState('');
  const [location, setLocation] = useState('Main Dining Hall Entrance');
  const [integrationMode, setIntegrationMode] =
    useState<AttendanceIntegrationMode>('adms_push');
  const [savingDevice, setSavingDevice] = useState(false);

  // CSV / eSSL export sync modal
  const [syncModalOpen, setSyncModalOpen] = useState(false);
  const [selectedDeviceSn, setSelectedDeviceSn] = useState('');
  const [rawImportText, setRawImportText] = useState('');
  const [offlineNote, setOfflineNote] = useState('');
  const [syncing, setSyncing] = useState(false);

  // Biometric PIN mapping modal
  const [mapModalOpen, setMapModalOpen] = useState(false);
  const [mapStudentId, setMapStudentId] = useState('');
  const [mapPin, setMapPin] = useState('');
  const [savingMap, setSavingMap] = useState(false);

  const loadAttendance = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await fetchAdminAttendanceData();
      setData(payload);
      if (payload.devices.length > 0 && !selectedDeviceSn) {
        setSelectedDeviceSn(payload.devices[0].serial_number);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Could not load biometric attendance records.'
      );
    } finally {
      setLoading(false);
    }
  }, [selectedDeviceSn]);

  useEffect(() => {
    void loadAttendance();
  }, [loadAttendance]);

  const parsedPreview = parseEsslAttendanceExport(rawImportText);

  const handleSaveDevice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!serialNumber.trim()) {
      showToast({
        tone: 'warning',
        title: 'Serial Number Required',
        description: 'Enter the hardware Serial Number printed on the eSSL K21 Pro.',
      });
      return;
    }
    setSavingDevice(true);
    try {
      const saved = await upsertAttendanceDeviceAdmin({
        deviceName,
        serialNumber,
        location,
        integrationMode,
      });
      setDeviceModalOpen(false);
      setSerialNumber('');
      setSelectedDeviceSn(saved.serial_number);
      await loadAttendance();
      showToast({
        tone: 'success',
        title: 'eSSL Device Registered',
        description: `${saved.device_name} (${saved.serial_number}) ready for sync.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Device registration failed',
        description: err instanceof Error ? err.message : 'Unable to save device.',
      });
    } finally {
      setSavingDevice(false);
    }
  };

  const handleSyncImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDeviceSn.trim()) {
      showToast({
        tone: 'warning',
        title: 'Select eSSL Device',
        description: 'Register or select the eSSL K21 Pro serial number first.',
      });
      return;
    }
    if (!offlineNote.trim() && parsedPreview.entries.length === 0) {
      showToast({
        tone: 'warning',
        title: 'No valid log entries found',
        description:
          'Upload a genuine eSSL K21 Pro .dat/.csv export or record an offline status note.',
      });
      return;
    }

    setSyncing(true);
    try {
      const run = await syncAttendanceBatchAdmin({
        deviceSn: selectedDeviceSn,
        syncSource: 'csv_import',
        logs: offlineNote.trim() ? [] : parsedPreview.entries,
        offlineError: offlineNote.trim() || undefined,
      });
      setSyncModalOpen(false);
      setRawImportText('');
      setOfflineNote('');
      await Promise.all([loadAttendance(), onRefreshParent()]);
      showToast({
        tone: run.status === 'offline' ? 'warning' : 'success',
        title:
          run.status === 'offline'
            ? 'Device offline logged'
            : `Synced ${run.new_records} new attendance punch(es)`,
        description:
          run.status === 'offline'
            ? run.error_message ?? undefined
            : `${run.duplicate_records} duplicate(s) skipped · ${run.reduction_conflicts_found} reduction conflict(s) adjusted.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Sync failed',
        description: err instanceof Error ? err.message : 'Could not sync batch.',
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveMapping = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mapStudentId || !mapPin.trim()) return;
    setSavingMap(true);
    try {
      await saveStudentDeviceMappingAdmin({
        studentId: mapStudentId,
        deviceUserId: mapPin,
        deviceSn: selectedDeviceSn || undefined,
      });
      setMapModalOpen(false);
      setMapPin('');
      await loadAttendance();
      showToast({
        tone: 'success',
        title: 'Biometric ID mapped',
        description: 'Future punches from this device PIN will resolve automatically.',
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Mapping failed',
        description: err instanceof Error ? err.message : 'Duplicate or invalid PIN.',
      });
    } finally {
      setSavingMap(false);
    }
  };

  const handleFileUpload = async (file: File) => {
    const text = await file.text();
    setRawImportText(text);
  };

  const adjustmentColumns: TableColumn<ReductionAttendanceAdjustmentRecord>[] = [
    {
      key: 'student',
      header: 'Student',
      render: (row) => (
        <div>
          <p className="font-medium text-[#142238]">
            {row.student?.full_name ?? 'Student'}
          </p>
          <p className="text-xs font-mono text-[#5F6B78]">
            {row.student?.student_roll_no ?? '—'}
          </p>
        </div>
      ),
    },
    {
      key: 'date',
      header: 'Consumed On Approved Date',
      render: (row) => (
        <span className="text-xs font-medium text-[#142238] tabular-nums">
          {formatShortDate(row.attendance_date)}
        </span>
      ),
    },
    {
      key: 'type',
      header: 'Reconciliation Action',
      render: (row) => (
        <div>
          <StatusBadge
            tone="rejected"
            label={
              row.adjustment_type === 'fixed_credit_disqualification'
                ? 'Fixed Credit Disqualified'
                : 'Wallet Credit Reversed'
            }
          />
          <p className="text-xs text-[#5F6B78] mt-1">{row.note}</p>
        </div>
      ),
    },
    {
      key: 'amount',
      header: 'Credit Reversed',
      align: 'right',
      render: (row) => (
        <span className="font-semibold text-[#9E342D] tabular-nums">
          −{formatINR(row.amount_paise)}
        </span>
      ),
    },
  ];

  const syncColumns: TableColumn<AttendanceSyncRunRecord>[] = [
    {
      key: 'time',
      header: 'Sync Timestamp',
      render: (row) => (
        <span className="text-xs text-[#5F6B78] tabular-nums">
          {formatShortDate(row.created_at)}
        </span>
      ),
    },
    {
      key: 'source',
      header: 'Device & Method',
      render: (row) => (
        <div className="text-xs">
          <p className="font-mono font-medium text-[#142238]">
            {row.device_sn ?? '—'}
          </p>
          <p className="text-[#5F6B78] uppercase">{row.sync_source.replace(/_/g, ' ')}</p>
        </div>
      ),
    },
    {
      key: 'counts',
      header: 'Records',
      render: (row) => (
        <span className="text-xs text-[#202A36] tabular-nums">
          {row.new_records} new · {row.duplicate_records} duplicate ·{' '}
          <strong>{row.reduction_conflicts_found}</strong> conflict(s)
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      align: 'right',
      render: (row) => {
        const badge = deviceStatusTone(row.status);
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
  ];

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Verified Hardware Capabilities Notice */}
      <div className="rounded-2xl bg-[#142238] text-white p-6 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <Fingerprint className="w-6 h-6 text-[#C8AD7F] shrink-0 mt-0.5" />
            <div>
              <h2 className="font-editorial text-2xl font-medium">
                eSSL K21 Pro Attendance &amp; Reduction Reconciliation
              </h2>
              <p className="text-xs text-white/75 mt-1 max-w-2xl leading-relaxed">
                Verified integration capabilities for <strong>eSSL K21 Pro</strong>{' '}
                (ZKTeco firmware): supports <strong>ADMS / iClock HTTP Push</strong>{' '}
                (<span className="font-mono">/iclock/cdata</span>), local{' '}
                <strong>TCP/IP Pull SDK (port 4370)</strong> via eTimeTrackLite,
                and <strong>USB/CSV ATTLOG export</strong>. Punches are matched
                against registration numbers and approved reduction dates with
                strict duplicate protection.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadAttendance()}
              leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
            >
              Refresh
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDeviceModalOpen(true)}
              leftIcon={<Plus className="w-3.5 h-3.5" />}
            >
              Register K21 Pro
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setSyncModalOpen(true)}
              leftIcon={<Upload className="w-3.5 h-3.5" />}
            >
              Import / Sync Device Logs
            </Button>
          </div>
        </div>

        <div className="rounded-xl bg-white/[0.06] border border-white/10 p-3.5 text-xs text-white/80 flex flex-wrap items-center justify-between gap-3">
          <span>
            <strong className="text-[#C8AD7F]">ADMS Cloud Server Endpoint:</strong>{' '}
            <span className="font-mono break-all">
              {`${import.meta.env.VITE_SUPABASE_URL ?? 'https://<project>.supabase.co'}/functions/v1/essl-attendance-sync`}
            </span>
          </span>
          <span className="text-white/65">
            Requires live K21 Pro ADMS push or exported ATTLOG CSV/DAT import
          </span>
        </div>
      </div>

      {error && (
        <div className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 p-4 text-xs text-[#9E342D] flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Registered Devices & PIN Mapping Strip */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-8 rounded-2xl bg-white border border-[#142238]/10 p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#142238] flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[#34465D]" />
              Registered Attendance Terminals ({data.devices.length})
            </h3>
          </div>

          {data.devices.length === 0 ? (
            <EmptyState
              icon={<Fingerprint className="w-5 h-5" />}
              title="No eSSL K21 Pro device registered yet"
              description="Register your mess hall K21 Pro serial number to enable ADMS push authentication or CSV/DAT log import."
              action={
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => setDeviceModalOpen(true)}
                >
                  Register Device
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {data.devices.map((dev: AttendanceDeviceRecord) => {
                const tone = deviceStatusTone(dev.last_sync_status);
                return (
                  <div
                    key={dev.id}
                    className="rounded-xl border border-[#142238]/10 bg-[#F7F7F3]/60 p-3.5 text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#142238]">
                        {dev.device_name}
                      </span>
                      <StatusBadge tone={tone.tone} label={tone.label} />
                    </div>
                    <p className="font-mono text-[#5F6B78]">
                      SN: {dev.serial_number} · {dev.integration_mode.toUpperCase()}
                    </p>
                    <p className="text-[#5F6B78]">
                      {dev.location} · Last sync:{' '}
                      {dev.last_sync_at ? formatShortDate(dev.last_sync_at) : 'Never'}
                    </p>
                    {dev.last_error && (
                      <p className="text-[#9E342D]">{dev.last_error}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-4 rounded-2xl bg-white border border-[#142238]/10 p-5 flex flex-col justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#142238] flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[#34465D]" />
              Biometric PIN Mapping
            </h3>
            <p className="text-xs text-[#5F6B78] mt-1 leading-relaxed">
              Punches match verified <strong>University Registration Numbers</strong>{' '}
              automatically. Add custom numeric PIN mappings if the K21 Pro uses
              separate enroll IDs.
            </p>
            <p className="mt-3 text-xs font-medium text-[#142238] tabular-nums">
              Active custom mappings: {data.mappings.length} · Recorded punches:{' '}
              {data.logs.length}
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setMapModalOpen(true)}
            leftIcon={<Plus className="w-3.5 h-3.5" />}
          >
            Map Device PIN to Student
          </Button>
        </div>
      </div>

      {/* Flagged Consumption on Approved Reduction Dates */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-[#142238]">
              Reduction Credits Adjusted Due to Meal Consumption (
              {data.adjustments.length})
            </h3>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Immutable audit log of approved reduction dates automatically
              disqualified after verified biometric attendance.
            </p>
          </div>
          <AlertTriangle className="w-4 h-4 text-[#C8AD7F] shrink-0" />
        </div>
        <ResponsiveTable
          data={data.adjustments}
          keyExtractor={(r) => r.id}
          columns={adjustmentColumns}
          emptyState={
            <EmptyState
              icon={<CheckCircle2 className="w-5 h-5" />}
              title="No attendance vs. reduction conflicts"
              description="No synced biometric meal punches conflict with approved reduction dates."
            />
          }
          renderMobileRow={(row) => (
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="font-semibold text-[#142238]">
                  {row.student?.full_name ?? 'Student'} (
                  {formatShortDate(row.attendance_date)})
                </span>
                <span className="font-semibold text-[#9E342D] tabular-nums">
                  −{formatINR(row.amount_paise)}
                </span>
              </div>
              <p className="text-[#5F6B78]">{row.note}</p>
            </div>
          )}
        />
      </div>

      {/* Sync Run History */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8">
          <h3 className="text-base font-semibold text-[#142238]">
            Synchronization History ({data.syncRuns.length})
          </h3>
        </div>
        <ResponsiveTable
          data={data.syncRuns}
          keyExtractor={(r) => r.id}
          columns={syncColumns}
          emptyState={
            <EmptyState
              icon={<Cpu className="w-5 h-5" />}
              title="No synchronization runs recorded yet"
              description="ADMS pushes and manual CSV/DAT imports from the eSSL K21 Pro appear here."
            />
          }
          renderMobileRow={(row) => (
            <div className="flex items-center justify-between text-xs">
              <div>
                <p className="font-mono font-medium text-[#142238]">
                  {row.device_sn ?? '—'} · {formatShortDate(row.created_at)}
                </p>
                <p className="text-[#5F6B78] tabular-nums">
                  {row.new_records} new · {row.duplicate_records} dup ·{' '}
                  {row.reduction_conflicts_found} adjusted
                </p>
              </div>
              <StatusBadge
                tone={deviceStatusTone(row.status).tone}
                label={deviceStatusTone(row.status).label}
              />
            </div>
          )}
        />
      </div>

      {/* Modal: Register K21 Pro Device */}
      <Modal
        open={deviceModalOpen}
        onClose={() => !savingDevice && setDeviceModalOpen(false)}
        title="Register eSSL K21 Pro Terminal"
        subtitle="Configure hardware serial number for ADMS push or export imports"
      >
        <form onSubmit={handleSaveDevice} className="space-y-4">
          <Input
            label="Terminal Name *"
            value={deviceName}
            onChange={(e) => setDeviceName(e.target.value)}
            required
          />
          <Input
            label="Hardware Serial Number (SN) *"
            placeholder="e.g., ESSLK21PRO001"
            value={serialNumber}
            onChange={(e) => setSerialNumber(e.target.value)}
            required
          />
          <Input
            label="Campus Location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
          <Select
            label="Supported Integration Mode"
            value={integrationMode}
            onChange={(e) =>
              setIntegrationMode(e.target.value as AttendanceIntegrationMode)
            }
          >
            <option value="adms_push">
              ADMS / iClock HTTP Push (Real-time or scheduled)
            </option>
            <option value="lan_pull_bridge">
              Campus LAN Pull SDK Bridge (Port 4370 / eTimeTrackLite)
            </option>
            <option value="usb_csv_import">USB / CSV Export Manual Sync</option>
          </Select>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDeviceModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={savingDevice}>
              Save Terminal
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Import / Sync eSSL Logs */}
      <Modal
        open={syncModalOpen}
        onClose={() => !syncing && setSyncModalOpen(false)}
        title="Import eSSL K21 Pro Attendance Logs"
        subtitle="Supports genuine ATTLOG .dat/.csv exports; duplicates are safely ignored"
      >
        <form onSubmit={handleSyncImport} className="space-y-4">
          <Input
            label="Device Serial Number *"
            placeholder="Registered K21 Pro SN"
            value={selectedDeviceSn}
            onChange={(e) => setSelectedDeviceSn(e.target.value)}
            required
          />

          <div className="space-y-1.5">
            <label
              htmlFor="essl-file-upload"
              className="block text-[13px] font-medium text-[#202A36]"
            >
              Upload Genuine Device Export (.dat / .csv / .txt)
            </label>
            <input
              id="essl-file-upload"
              type="file"
              accept=".dat,.csv,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleFileUpload(file);
              }}
              className="block w-full text-xs text-[#5F6B78]"
            />
          </div>

          <Textarea
            label="Or Paste Exported Lines (PIN, YYYY-MM-DD HH:MM:SS)"
            rows={4}
            placeholder="252PGF001, 2027-01-15 08:35:12, Fingerprint, 0"
            value={rawImportText}
            onChange={(e) => setRawImportText(e.target.value)}
            helperText={`Parsed ${parsedPreview.entries.length} valid punch row(s)${
              parsedPreview.invalidLines > 0
                ? ` · ${parsedPreview.invalidLines} malformed line(s) skipped`
                : ''
            }.`}
          />

          <Input
            label="Device Offline Error (Leave blank for normal import)"
            placeholder="Optional: log if K21 Pro was unreachable on LAN"
            value={offlineNote}
            onChange={(e) => setOfflineNote(e.target.value)}
          />

          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setSyncModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={syncing}>
              Process &amp; Reconcile
            </Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Map PIN to Student */}
      <Modal
        open={mapModalOpen}
        onClose={() => !savingMap && setMapModalOpen(false)}
        title="Map Biometric Device PIN to Student"
        subtitle="Only needed when K21 Pro enroll ID differs from University Reg. No."
      >
        <form onSubmit={handleSaveMapping} className="space-y-4">
          <Select
            label="Student *"
            value={mapStudentId}
            onChange={(e) => setMapStudentId(e.target.value)}
            required
          >
            <option value="">Select active resident...</option>
            {students.map((st) => (
              <option key={st.id} value={st.id}>
                {st.full_name} ({st.student_roll_no ?? st.university_email})
              </option>
            ))}
          </Select>
          <Input
            label="eSSL Device User ID / PIN *"
            placeholder="e.g., 1042"
            value={mapPin}
            onChange={(e) => setMapPin(e.target.value)}
            required
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setMapModalOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={savingMap}>
              Save Mapping
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
