import { requireSupabase } from '../lib/supabase';
import type {
  AttendanceDeviceRecord,
  AttendanceIntegrationMode,
  AttendanceSyncRunRecord,
  MessAttendanceLogRecord,
  ReductionAttendanceAdjustmentRecord,
  StudentDeviceMappingRecord,
} from '../types/portal';

export interface ParsedAttendanceEntry {
  device_user_id: string;
  punch_timestamp: string;
  verification_mode?: string;
  punch_state?: string;
}

export interface AdminAttendancePayload {
  devices: AttendanceDeviceRecord[];
  mappings: StudentDeviceMappingRecord[];
  syncRuns: AttendanceSyncRunRecord[];
  logs: MessAttendanceLogRecord[];
  adjustments: ReductionAttendanceAdjustmentRecord[];
}

function normalizeIsoTimestamp(raw: string): string | null {
  const clean = raw.trim();
  if (!clean) return null;
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}(:\d{2})?$/.test(clean)) {
    const withSec = clean.length === 16 ? `${clean}:00` : clean;
    return `${withSec.replace(' ', 'T')}+05:30`;
  }
  const dt = new Date(clean);
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
}

/**
 * Parses genuine eSSL K21 Pro / eTimeTrackLite exports (.dat tab-separated ATTLOG or CSV):
 * Accepted columns: `UserID, YYYY-MM-DD HH:MM:SS [, VerificationMode] [, PunchState]`
 */
export function parseEsslAttendanceExport(
  rawText: string
): { entries: ParsedAttendanceEntry[]; invalidLines: number } {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const entries: ParsedAttendanceEntry[] = [];
  let invalidLines = 0;

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (
      lower.startsWith('user') ||
      lower.startsWith('pin') ||
      lower.startsWith('enroll')
    ) {
      continue;
    }

    const parts = (line.includes('\t') ? line.split('\t') : line.split(',')).map(
      (p) => p.replace(/^"|"$/g, '').trim()
    );
    const userId = parts[0] ?? '';
    const tsIso = normalizeIsoTimestamp(parts[1] ?? '');

    if (!userId || !tsIso) {
      invalidLines += 1;
      continue;
    }

    entries.push({
      device_user_id: userId,
      punch_timestamp: tsIso,
      verification_mode: parts[2] || 'fingerprint',
      punch_state: parts[3] || '0',
    });
  }

  return { entries, invalidLines };
}

export async function fetchAdminAttendanceData(): Promise<AdminAttendancePayload> {
  const supabase = requireSupabase();
  const [devRes, mapRes, runRes, logRes, adjRes] = await Promise.all([
    supabase
      .from('attendance_devices')
      .select('*')
      .order('created_at', { ascending: false }),
    supabase
      .from('student_device_mappings')
      .select('*')
      .order('created_at', { ascending: false }),
    supabase
      .from('attendance_sync_runs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(25),
    supabase
      .from('mess_attendance_logs')
      .select(
        `
        *,
        student:profiles!mess_attendance_logs_student_id_fkey(
          id,
          full_name,
          student_roll_no
        )
      `
      )
      .order('punch_timestamp', { ascending: false })
      .limit(100),
    supabase
      .from('reduction_attendance_adjustments')
      .select(
        `
        *,
        student:profiles!reduction_attendance_adjustments_student_id_fkey(
          id,
          full_name,
          student_roll_no
        )
      `
      )
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  const missingMigration = [devRes, mapRes, runRes, logRes, adjRes].some(
    (r) =>
      r.error &&
      (r.error.message.toLowerCase().includes('does not exist') ||
        r.error.message.toLowerCase().includes('could not find the table') ||
        r.error.code === 'PGRST205')
  );
  if (missingMigration) {
    return { devices: [], mappings: [], syncRuns: [], logs: [], adjustments: [] };
  }

  if (devRes.error) throw new Error(devRes.error.message);

  return {
    devices: (devRes.data ?? []) as AttendanceDeviceRecord[],
    mappings: (mapRes.data ?? []) as StudentDeviceMappingRecord[],
    syncRuns: (runRes.data ?? []) as AttendanceSyncRunRecord[],
    logs: (logRes.data ?? []) as MessAttendanceLogRecord[],
    adjustments: (adjRes.data ?? []) as ReductionAttendanceAdjustmentRecord[],
  };
}

export async function upsertAttendanceDeviceAdmin(params: {
  deviceName: string;
  serialNumber: string;
  location: string;
  integrationMode: AttendanceIntegrationMode;
}): Promise<AttendanceDeviceRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_upsert_attendance_device', {
    p_device_name: params.deviceName,
    p_serial_number: params.serialNumber,
    p_location: params.location,
    p_integration_mode: params.integrationMode,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Could not save attendance device.');
  }
  return data as AttendanceDeviceRecord;
}

export async function saveStudentDeviceMappingAdmin(params: {
  studentId: string;
  deviceUserId: string;
  deviceSn?: string;
}): Promise<void> {
  const supabase = requireSupabase();
  const { error } = await supabase.from('student_device_mappings').insert({
    student_id: params.studentId,
    device_user_id: params.deviceUserId.trim().toUpperCase(),
    device_sn: params.deviceSn?.trim() || null,
  });
  if (error) {
    throw new Error(error.message);
  }
}

export async function syncAttendanceBatchAdmin(params: {
  deviceSn: string;
  syncSource: 'csv_import' | 'lan_pull_bridge' | 'adms_push';
  logs?: ParsedAttendanceEntry[];
  offlineError?: string;
}): Promise<AttendanceSyncRunRecord> {
  const supabase = requireSupabase();
  const { data, error } = await supabase.rpc('admin_sync_attendance_batch', {
    p_device_sn: params.deviceSn,
    p_sync_source: params.syncSource,
    p_logs: params.logs ?? [],
    p_offline_error: params.offlineError ?? null,
  });
  if (error || !data) {
    throw new Error(error?.message || 'Attendance sync batch failed.');
  }
  return data as AttendanceSyncRunRecord;
}
