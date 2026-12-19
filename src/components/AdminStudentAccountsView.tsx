import React, { useEffect, useMemo, useState } from 'react';
import {
  Edit3,
  Eye,
  History,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  UserX,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  Input,
  Modal,
  ResponsiveTable,
  SearchInput,
  Select,
  StatusBadge,
  useToast,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import { formatShortDate } from '../domain/finance';
import {
  updateStudentAccountStatusAdmin,
  updateStudentProfileAdmin,
} from '../services/adminService';
import { fetchPaymentCollectionMetadata } from '../services/paymentCollectionService';
import type {
  AccountStatus,
  AdminAuditLogRecord,
  BatchRecord,
  ProfileRecord,
} from '../types/portal';
import { AdminMessRepRosterStrip } from './AdminMessRepRosterStrip';
import { AdminStudentRepresentativePanel } from './AdminStudentRepresentativePanel';

interface AdminStudentAccountsViewProps {
  students: ProfileRecord[];
  auditLogs?: AdminAuditLogRecord[];
  onRefresh: () => Promise<void>;
}

const ACCOUNT_STATUS_BADGE: Record<
  AccountStatus,
  { tone: BadgeTone; label: string }
> = {
  active: { tone: 'approved', label: 'Active' },
  pending: { tone: 'pending', label: 'Pending' },
  invited: { tone: 'posted', label: 'Invited' },
  suspended: { tone: 'rejected', label: 'Suspended' },
  deactivated: { tone: 'compulsory', label: 'Deactivated' },
};

export const AdminStudentAccountsView: React.FC<
  AdminStudentAccountsViewProps
> = ({ students, auditLogs = [], onRefresh }) => {
  const { showToast } = useToast();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | AccountStatus>('all');
  const [batchFilter, setBatchFilter] = useState<'all' | string>('all');
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [detailStudent, setDetailStudent] = useState<ProfileRecord | null>(
    null
  );

  // Edit / Correct student details modal state
  const [editTarget, setEditTarget] = useState<ProfileRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editRollNo, setEditRollNo] = useState('');
  const [editProgram, setEditProgram] = useState('');
  const [editAcademicYear, setEditAcademicYear] = useState('');
  const [editHostelBlock, setEditHostelBlock] = useState('');
  const [editMobile, setEditMobile] = useState('');
  const [editBatchId, setEditBatchId] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  const [statusTarget, setStatusTarget] = useState<{
    student: ProfileRecord;
    nextStatus: Extract<AccountStatus, 'active' | 'suspended' | 'deactivated'>;
  } | null>(null);
  const [statusSubmitting, setStatusSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    fetchPaymentCollectionMetadata()
      .then((meta) => {
        if (active) setBatches(meta.batches);
      })
      .catch(() => {
        // Non-blocking fallback
      });
    return () => {
      active = false;
    };
  }, []);

  const batchMap = useMemo(
    () => new Map(batches.map((b) => [b.id, b])),
    [batches]
  );

  const studentActivityLogs = useMemo(
    () =>
      auditLogs.filter(
        (l) =>
          l.target_table === 'profiles' ||
          l.target_table === 'student_registration_requests' ||
          l.target_table === 'student_invitations' ||
          l.target_table === 'mess_representatives'
      ),
    [auditLogs]
  );

  const openEditModal = (student: ProfileRecord) => {
    setEditTarget(student);
    setEditName(student.full_name);
    setEditRollNo(student.student_roll_no ?? '');
    setEditProgram(student.program ?? '');
    setEditAcademicYear(student.academic_year ?? '');
    setEditHostelBlock(student.hostel_block ?? '');
    setEditMobile(student.mobile_number ?? '');
    setEditBatchId(student.batch_id ?? '');
  };

  const handleSaveProfileEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setEditSaving(true);
    try {
      await updateStudentProfileAdmin({
        studentId: editTarget.id,
        fullName: editName,
        studentRollNo: editRollNo,
        program: editProgram,
        academicYear: editAcademicYear,
        hostelBlock: editHostelBlock,
        mobileNumber: editMobile,
        batchId: editBatchId || null,
      });
      setEditTarget(null);
      setDetailStudent(null);
      await onRefresh();
      showToast({
        tone: 'success',
        title: 'Student profile updated',
        description: `Updated records for ${editName.trim()} and logged to audit history.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Profile update failed',
        description:
          err instanceof Error ? err.message : 'Unable to save student changes.',
      });
    } finally {
      setEditSaving(false);
    }
  };

  const summary = useMemo(() => {
    return {
      total: students.length,
      active: students.filter((s) => s.account_status === 'active').length,
      suspended: students.filter((s) => s.account_status === 'suspended').length,
      deactivated: students.filter((s) => s.account_status === 'deactivated')
        .length,
    };
  }, [students]);

  const filteredStudents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return students
      .filter((s) =>
        statusFilter === 'all' ? true : s.account_status === statusFilter
      )
      .filter((s) => {
        if (batchFilter === 'all') return true;
        if (batchFilter === 'unassigned') return !s.batch_id;
        return s.batch_id === batchFilter;
      })
      .filter((s) => {
        if (!q) return true;
        return (
          s.full_name.toLowerCase().includes(q) ||
          (s.student_roll_no ?? '').toLowerCase().includes(q) ||
          s.university_email.toLowerCase().includes(q)
        );
      });
  }, [students, search, statusFilter, batchFilter]);

  const handleConfirmStatusChange = async () => {
    if (!statusTarget) return;
    setStatusSubmitting(true);
    try {
      await updateStudentAccountStatusAdmin({
        studentId: statusTarget.student.id,
        newStatus: statusTarget.nextStatus,
      });
      const updatedName = statusTarget.student.full_name;
      const updatedStatus = statusTarget.nextStatus;
      setStatusTarget(null);
      setDetailStudent(null);
      await onRefresh();
      showToast({
        tone: updatedStatus === 'active' ? 'success' : 'warning',
        title: `Student account ${updatedStatus}`,
        description: `${updatedName}'s account is now ${updatedStatus}. Financial ledger records remain preserved.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Status update failed',
        description:
          err instanceof Error ? err.message : 'Unable to update student account.',
      });
    } finally {
      setStatusSubmitting(false);
    }
  };

  const columns: TableColumn<ProfileRecord>[] = [
    {
      key: 'student',
      header: 'Student',
      render: (row) => (
        <div>
          <p className="font-medium text-[#142238]">{row.full_name}</p>
          <p className="text-xs text-[#5F6B78]">{row.university_email}</p>
        </div>
      ),
    },
    {
      key: 'reg',
      header: 'Registration No.',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[#142238] tabular-nums">
          {row.student_roll_no ?? '—'}
        </span>
      ),
    },
    {
      key: 'academic',
      header: 'Batch, Programme & Year',
      render: (row) => {
        const batch = row.batch_id ? batchMap.get(row.batch_id) : null;
        return (
          <div className="text-xs text-[#5F6B78]">
            <p className="text-[#202A36] font-medium">
              {batch ? `${batch.code} · ` : ''}
              {row.program ?? '—'}
            </p>
            <p>
              {row.academic_year ?? '—'}
              {row.hostel_block ? ` · ${row.hostel_block}` : ''}
            </p>
          </div>
        );
      },
    },
    {
      key: 'dates',
      header: 'Created & Last Login',
      render: (row) => (
        <div className="text-xs text-[#5F6B78] tabular-nums">
          <p>Created: {formatShortDate(row.created_at)}</p>
          <p>
            Login:{' '}
            {row.last_login_at
              ? formatShortDate(row.last_login_at)
              : 'Not recorded'}
          </p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Account Status',
      render: (row) => {
        const badge =
          ACCOUNT_STATUS_BADGE[row.account_status] ?? ACCOUNT_STATUS_BADGE.pending;
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => (
        <div className="inline-flex items-center justify-end gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setDetailStudent(row)}
            leftIcon={<Eye className="w-3.5 h-3.5" />}
          >
            Details
          </Button>
          {row.account_status === 'active' && (
            <Button
              variant="reject"
              size="sm"
              onClick={() =>
                setStatusTarget({ student: row, nextStatus: 'suspended' })
              }
            >
              Suspend
            </Button>
          )}
          {(row.account_status === 'suspended' ||
            row.account_status === 'deactivated') && (
            <Button
              variant="approve"
              size="sm"
              onClick={() =>
                setStatusTarget({ student: row, nextStatus: 'active' })
              }
            >
              Reactivate
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Compact Account Summary Bar */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Total Student Accounts
          </p>
          <p className="mt-1.5 font-editorial text-2xl text-[#142238] tabular-nums">
            {summary.total}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Active
          </p>
          <p className="mt-1.5 font-editorial text-2xl text-[#245235] tabular-nums">
            {summary.active}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Suspended
          </p>
          <p className="mt-1.5 font-editorial text-2xl text-[#9E342D] tabular-nums">
            {summary.suspended}
          </p>
        </div>
        <div className="rounded-xl bg-white border border-[#142238]/10 p-4">
          <p className="text-[11px] uppercase tracking-[0.08em] text-[#5F6B78] font-medium">
            Deactivated
          </p>
          <p className="mt-1.5 font-editorial text-2xl text-[#34465D] tabular-nums">
            {summary.deactivated}
          </p>
        </div>
      </div>

      {/* Active Mess Representatives Overview Strip */}
      <AdminMessRepRosterStrip
        students={students}
        onOpenStudent={(st) => setDetailStudent(st)}
      />

      {/* Main Directory Table */}
      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Student Accounts ({filteredStudents.length})
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Search resident scholars, inspect account status, and manage
              access lifecycle.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="w-full sm:w-56">
              <SearchInput
                ariaLabel="Search students by name or registration number"
                value={search}
                onChange={setSearch}
                placeholder="Name, reg no., email..."
              />
            </div>
            {batches.length > 0 && (
              <div className="w-full sm:w-44">
                <Select
                  compact
                  aria-label="Filter by batch"
                  value={batchFilter}
                  onChange={(e) => setBatchFilter(e.target.value)}
                >
                  <option value="all">All batches</option>
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.code} — {b.name}
                    </option>
                  ))}
                  <option value="unassigned">Unassigned batch</option>
                </Select>
              </div>
            )}
            <div className="w-full sm:w-40">
              <Select
                compact
                aria-label="Filter by account status"
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as 'all' | AccountStatus)
                }
              >
                <option value="all">All statuses</option>
                <option value="active">Active</option>
                <option value="pending">Pending</option>
                <option value="invited">Invited</option>
                <option value="suspended">Suspended</option>
                <option value="deactivated">Deactivated</option>
              </Select>
            </div>
          </div>
        </div>

        <ResponsiveTable
          data={filteredStudents}
          keyExtractor={(row) => row.id}
          columns={columns}
          emptyState={
            <EmptyState
              icon={<Users className="w-5 h-5" />}
              title="No matching student accounts"
              description="Adjust your search query or status filter to locate a student record."
            />
          }
          renderMobileRow={(row) => {
            const badge =
              ACCOUNT_STATUS_BADGE[row.account_status] ??
              ACCOUNT_STATUS_BADGE.pending;
            return (
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#142238]">
                      {row.full_name}
                    </p>
                    <p className="text-xs font-mono text-[#5F6B78] tabular-nums">
                      {row.student_roll_no ?? '—'} · {row.university_email}
                    </p>
                    <p className="text-xs text-[#5F6B78] mt-0.5">
                      Created: {formatShortDate(row.created_at)} · Login:{' '}
                      {row.last_login_at
                        ? formatShortDate(row.last_login_at)
                        : 'Not recorded'}
                    </p>
                  </div>
                  <StatusBadge tone={badge.tone} label={badge.label} />
                </div>

                <div className="flex gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    fullWidth
                    onClick={() => setDetailStudent(row)}
                  >
                    Account Details
                  </Button>
                  {row.account_status === 'active' && (
                    <Button
                      variant="reject"
                      size="sm"
                      fullWidth
                      onClick={() =>
                        setStatusTarget({
                          student: row,
                          nextStatus: 'suspended',
                        })
                      }
                    >
                      Suspend
                    </Button>
                  )}
                  {(row.account_status === 'suspended' ||
                    row.account_status === 'deactivated') && (
                    <Button
                      variant="approve"
                      size="sm"
                      fullWidth
                      onClick={() =>
                        setStatusTarget({ student: row, nextStatus: 'active' })
                      }
                    >
                      Reactivate
                    </Button>
                  )}
                </div>
              </div>
            );
          }}
        />
      </div>

      {/* Account Detail Modal */}
      <Modal
        open={Boolean(detailStudent)}
        onClose={() => setDetailStudent(null)}
        title={detailStudent?.full_name ?? 'Student Account'}
        subtitle={
          detailStudent
            ? `${detailStudent.student_roll_no ?? 'Unassigned ID'} · ${
                detailStudent.university_email
              }`
            : undefined
        }
      >
        {detailStudent && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 text-xs">
              <div>
                <p className="text-[#5F6B78]">Account Status</p>
                <div className="mt-1">
                  <StatusBadge
                    tone={
                      (
                        ACCOUNT_STATUS_BADGE[detailStudent.account_status] ??
                        ACCOUNT_STATUS_BADGE.pending
                      ).tone
                    }
                    label={
                      (
                        ACCOUNT_STATUS_BADGE[detailStudent.account_status] ??
                        ACCOUNT_STATUS_BADGE.pending
                      ).label
                    }
                  />
                </div>
              </div>
              <div>
                <p className="text-[#5F6B78]">Programme</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {detailStudent.program ?? '—'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Academic Year</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {detailStudent.academic_year ?? '—'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Mobile</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {detailStudent.mobile_number ?? 'Not recorded'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Account Created</p>
                <p className="font-medium text-[#142238] mt-0.5 tabular-nums">
                  {formatShortDate(detailStudent.created_at)}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Last Login</p>
                <p className="font-medium text-[#142238] mt-0.5 tabular-nums">
                  {detailStudent.last_login_at
                    ? formatShortDate(detailStudent.last_login_at)
                    : 'Not recorded'}
                </p>
              </div>
            </div>

            <AdminStudentRepresentativePanel
              student={detailStudent}
              onRefreshParent={onRefresh}
            />

            <div className="rounded-xl bg-[#EEF4EF] border border-[#9DBBA5]/50 p-3.5 text-xs text-[#245235] leading-relaxed">
              Financial ledger records, monthly fee accounts, payment receipts,
              and wallet transactions are permanently retained even if an
              account is suspended or deactivated.
            </div>

            <div className="pt-2 border-t border-[#142238]/10 flex flex-wrap justify-between gap-2">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openEditModal(detailStudent)}
                leftIcon={<Edit3 className="w-3.5 h-3.5" />}
              >
                Correct Details
              </Button>
              <div className="flex flex-wrap justify-end gap-2">
              {detailStudent.account_status !== 'active' && (
                <Button
                  variant="approve"
                  size="sm"
                  onClick={() =>
                    setStatusTarget({
                      student: detailStudent,
                      nextStatus: 'active',
                    })
                  }
                  leftIcon={<UserCheck className="w-3.5 h-3.5" />}
                >
                  Reactivate Account
                </Button>
              )}
              {detailStudent.account_status === 'active' && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setStatusTarget({
                      student: detailStudent,
                      nextStatus: 'suspended',
                    })
                  }
                  leftIcon={<ShieldAlert className="w-3.5 h-3.5" />}
                >
                  Suspend Account
                </Button>
              )}
              {detailStudent.account_status !== 'deactivated' && (
                <Button
                  variant="reject"
                  size="sm"
                  onClick={() =>
                    setStatusTarget({
                      student: detailStudent,
                      nextStatus: 'deactivated',
                    })
                  }
                  leftIcon={<UserX className="w-3.5 h-3.5" />}
                >
                  Deactivate Account
                </Button>
              )}
              </div>
            </div>
          </div>
        )}
      </Modal>

      {/* Confirm Status Lifecycle Change */}
      <Modal
        open={Boolean(statusTarget)}
        onClose={() => !statusSubmitting && setStatusTarget(null)}
        title={
          statusTarget?.nextStatus === 'active'
            ? 'Reactivate Student Account'
            : statusTarget?.nextStatus === 'suspended'
            ? 'Suspend Student Account'
            : 'Deactivate Student Account'
        }
        subtitle={
          statusTarget
            ? `${statusTarget.student.full_name} · ${
                statusTarget.student.student_roll_no ??
                statusTarget.student.university_email
              }`
            : undefined
        }
        footer={
          statusTarget && (
            <>
              <Button
                variant="secondary"
                disabled={statusSubmitting}
                onClick={() => setStatusTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant={
                  statusTarget.nextStatus === 'active' ? 'approve' : 'reject'
                }
                loading={statusSubmitting}
                onClick={handleConfirmStatusChange}
                leftIcon={
                  statusTarget.nextStatus === 'active' ? (
                    <ShieldCheck className="w-4 h-4" />
                  ) : (
                    <ShieldAlert className="w-4 h-4" />
                  )
                }
              >
                Confirm {statusTarget.nextStatus}
              </Button>
            </>
          )
        }
      >
        {statusTarget && (
          <div className="space-y-3 text-sm text-[#202A36]">
            <p>
              Are you sure you want to change{' '}
              <strong>{statusTarget.student.full_name}</strong>&apos;s status to{' '}
              <strong className="capitalize">{statusTarget.nextStatus}</strong>?
            </p>
            <p className="text-xs text-[#5F6B78] leading-relaxed">
              {statusTarget.nextStatus === 'active'
                ? 'This student will immediately regain access to protected student portal routes and mess services.'
                : 'This student will be immediately blocked from accessing protected student portal routes, wallet records, and mess reduction submissions. Financial history and transactions will NOT be deleted.'}
            </p>
          </div>
        )}
      </Modal>

      {/* Edit / Correct Student Details Modal */}
      <Modal
        open={Boolean(editTarget)}
        onClose={() => !editSaving && setEditTarget(null)}
        title="Correct Student Information"
        subtitle={
          editTarget
            ? `${editTarget.university_email} · Financial ledger history remains unchanged`
            : undefined
        }
      >
        {editTarget && (
          <form onSubmit={handleSaveProfileEdit} className="space-y-4">
            <Input
              label="Full Name *"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              required
            />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                label="Registration No. *"
                value={editRollNo}
                onChange={(e) => setEditRollNo(e.target.value)}
                required
              />
              <Input
                label="Mobile Number"
                value={editMobile}
                onChange={(e) => setEditMobile(e.target.value)}
              />
            </div>
            {batches.length > 0 && (
              <Select
                label="Batch"
                value={editBatchId}
                onChange={(e) => setEditBatchId(e.target.value)}
              >
                <option value="">Unassigned</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </Select>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Input
                label="Programme"
                value={editProgram}
                onChange={(e) => setEditProgram(e.target.value)}
              />
              <Input
                label="Academic Year"
                value={editAcademicYear}
                onChange={(e) => setEditAcademicYear(e.target.value)}
              />
              <Input
                label="Hostel Block"
                value={editHostelBlock}
                onChange={(e) => setEditHostelBlock(e.target.value)}
              />
            </div>
            <div className="pt-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={editSaving}
                onClick={() => setEditTarget(null)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={editSaving}>
                Save Corrections
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Administrative Activity History */}
      <section className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#142238]" />
            <div>
              <h3 className="text-sm font-semibold text-[#142238]">
                Administrative Activity History ({studentActivityLogs.length})
              </h3>
              <p className="text-xs text-[#5F6B78]">
                Immutable audit trail of student approvals, profile corrections, status changes, and Mess Representative updates.
              </p>
            </div>
          </div>
        </div>
        {studentActivityLogs.length === 0 ? (
          <div className="p-6 text-xs text-[#5F6B78]">
            No student account or onboarding audit entries recorded yet.
          </div>
        ) : (
          <ul className="divide-y divide-[#142238]/[0.06] max-h-80 overflow-y-auto">
            {studentActivityLogs.slice(0, 30).map((log) => (
              <li
                key={log.id}
                className="px-5 sm:px-6 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <p className="font-medium text-[#142238]">
                    <span className="capitalize">
                      {log.action.replace(/_/g, ' ')}
                    </span>{' '}
                    <span className="text-[#5F6B78] font-normal">
                      by {log.actor?.full_name ?? 'Administrator'}
                    </span>
                  </p>
                  <p className="text-[#5F6B78] mt-0.5 tabular-nums">
                    {log.target_table}
                    {log.target_id ? ` · ${log.target_id}` : ''}
                  </p>
                </div>
                <span className="text-[#5F6B78] tabular-nums shrink-0">
                  {formatShortDate(log.created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
