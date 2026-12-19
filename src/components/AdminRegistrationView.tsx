import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Mail,
  MessageSquareWarning,
  RefreshCw,
  Send,
  ShieldCheck,
  UserPlus,
  XCircle,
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
  Textarea,
  useToast,
  type BadgeTone,
  type TableColumn,
} from '../design-system';
import { formatShortDate, getApprovedEmailDomains } from '../domain/finance';
import {
  approveRegistrationAdmin,
  cancelStudentInvitationAdmin,
  createStudentInvitationAdmin,
  fetchAdminOnboardingOverview,
  fetchRegistrationStatusHistory,
  regenerateActivationAdmin,
  rejectRegistrationAdmin,
  requestCorrectionAdmin,
  resendRegistrationVerificationAdmin,
  resendStudentInvitationAdmin,
} from '../services/onboardingService';
import { fetchPaymentCollectionMetadata } from '../services/paymentCollectionService';
import type {
  BatchRecord,
  EmailDeliveryResult,
  EmailDispatchLogRecord,
  InvitationStatus,
  RegistrationRequestStatus,
  RegistrationStatusHistoryRecord,
  StudentInvitationRecord,
  StudentRegistrationRequestRecord,
} from '../types/portal';

type RegistrationCategory =
  | 'pending_verification'
  | 'pending_approval'
  | 'approved'
  | 'rejected'
  | 'invitations';

interface AdminRegistrationViewProps {
  onRefreshParent: () => Promise<void>;
  inviteModalExternalOpen?: boolean;
  onCloseInviteModalExternal?: () => void;
}

const REQUEST_STATUS_BADGE: Record<
  RegistrationRequestStatus,
  { tone: BadgeTone; label: string }
> = {
  pending_email_verification: {
    tone: 'pending',
    label: 'Pending Verification',
  },
  pending_admin_approval: {
    tone: 'pending',
    label: 'Pending Approval',
  },
  correction_requested: {
    tone: 'demo',
    label: 'Correction Requested',
  },
  approved_pending_activation: {
    tone: 'posted',
    label: 'Awaiting Activation',
  },
  active: {
    tone: 'approved',
    label: 'Active',
  },
  rejected: {
    tone: 'rejected',
    label: 'Rejected',
  },
};

function resolveInvitationEffectiveStatus(
  inv: StudentInvitationRecord
): InvitationStatus {
  if (
    inv.status === 'pending' &&
    new Date(inv.expires_at).getTime() < Date.now()
  ) {
    return 'expired';
  }
  return inv.status;
}

const INVITATION_STATUS_BADGE: Record<
  InvitationStatus,
  { tone: BadgeTone; label: string }
> = {
  pending: { tone: 'pending', label: 'Pending' },
  accepted: { tone: 'approved', label: 'Accepted' },
  expired: { tone: 'rejected', label: 'Expired' },
  cancelled: { tone: 'posted', label: 'Cancelled' },
};

export const AdminRegistrationView: React.FC<AdminRegistrationViewProps> = ({
  onRefreshParent,
  inviteModalExternalOpen = false,
  onCloseInviteModalExternal,
}) => {
  const { showToast } = useToast();
  const approvedDomains = getApprovedEmailDomains();

  const [category, setCategory] =
    useState<RegistrationCategory>('pending_approval');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [requests, setRequests] = useState<StudentRegistrationRequestRecord[]>(
    []
  );
  const [invitations, setInvitations] = useState<StudentInvitationRecord[]>([]);
  const [batches, setBatches] = useState<BatchRecord[]>([]);
  const [emailLogs, setEmailLogs] = useState<EmailDispatchLogRecord[]>([]);
  const [emailConfigWarning, setEmailConfigWarning] = useState<string | null>(
    null
  );

  // Invite modal state
  const [inviteOpen, setInviteOpen] = useState(false);
  const [invName, setInvName] = useState('');
  const [invRegNo, setInvRegNo] = useState('');
  const [invEmail, setInvEmail] = useState('');
  const [invBatchId, setInvBatchId] = useState('');
  const [invProgramme, setInvProgramme] = useState('');
  const [invYear, setInvYear] = useState('');
  const [invError, setInvError] = useState<string | null>(null);
  const [invSubmitting, setInvSubmitting] = useState(false);

  // Detail & workflow action modals
  const [selectedRequest, setSelectedRequest] =
    useState<StudentRegistrationRequestRecord | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyRows, setHistoryRows] = useState<
    RegistrationStatusHistoryRecord[]
  >([]);

  const [approveTarget, setApproveTarget] =
    useState<StudentRegistrationRequestRecord | null>(null);
  const [approveConfirmed, setApproveConfirmed] = useState(false);

  const [rejectTarget, setRejectTarget] =
    useState<StudentRegistrationRequestRecord | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');

  const [correctionTarget, setCorrectionTarget] =
    useState<StudentRegistrationRequestRecord | null>(null);
  const [correctionMessage, setCorrectionMessage] = useState('');

  const [actionBusy, setActionBusy] = useState(false);

  const effectiveInviteOpen = inviteOpen || inviteModalExternalOpen;
  const closeInviteModal = () => {
    setInviteOpen(false);
    onCloseInviteModalExternal?.();
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [data, colMeta] = await Promise.all([
        fetchAdminOnboardingOverview(),
        fetchPaymentCollectionMetadata().catch(() => null),
      ]);
      setRequests(data.requests);
      setInvitations(data.invitations);
      setEmailLogs(data.emailLogs);
      setBatches(colMeta?.batches ?? []);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to load registration requests and invitations.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const notifyEmailDelivery = (
    successTitle: string,
    delivery: EmailDeliveryResult
  ) => {
    if (delivery.delivered) {
      setEmailConfigWarning(null);
      showToast({
        tone: 'success',
        title: successTitle,
        description: 'Notification email dispatched successfully.',
      });
    } else {
      const msg =
        delivery.reason ??
        'Email delivery is not configured (missing RESEND_API_KEY). Database status was updated.';
      setEmailConfigWarning(msg);
      showToast({
        tone: 'warning',
        title: `${successTitle} (email not sent)`,
        description: msg,
      });
    }
  };

  const openDetails = async (row: StudentRegistrationRequestRecord) => {
    setSelectedRequest(row);
    setHistoryLoading(true);
    try {
      const rows = await fetchRegistrationStatusHistory(row.id);
      setHistoryRows(rows);
    } catch {
      setHistoryRows([]);
    } finally {
      setHistoryLoading(false);
    }
  };

  const categoryCounts = useMemo(
    () => ({
      pending_verification: requests.filter(
        (r) => r.status === 'pending_email_verification'
      ).length,
      pending_approval: requests.filter(
        (r) =>
          r.status === 'pending_admin_approval' ||
          r.status === 'correction_requested'
      ).length,
      approved: requests.filter(
        (r) =>
          r.status === 'approved_pending_activation' || r.status === 'active'
      ).length,
      rejected: requests.filter((r) => r.status === 'rejected').length,
      invitations: invitations.length,
    }),
    [requests, invitations]
  );

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    return requests
      .filter((r) => {
        if (category === 'pending_verification') {
          return r.status === 'pending_email_verification';
        }
        if (category === 'pending_approval') {
          return (
            r.status === 'pending_admin_approval' ||
            r.status === 'correction_requested'
          );
        }
        if (category === 'approved') {
          return (
            r.status === 'approved_pending_activation' || r.status === 'active'
          );
        }
        if (category === 'rejected') {
          return r.status === 'rejected';
        }
        return false;
      })
      .filter((r) => {
        if (!q) return true;
        return (
          r.full_name.toLowerCase().includes(q) ||
          r.registration_number.toLowerCase().includes(q) ||
          r.university_email.toLowerCase().includes(q) ||
          r.programme.toLowerCase().includes(q)
        );
      });
  }, [requests, category, search]);

  const filteredInvitations = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return invitations;
    return invitations.filter(
      (i) =>
        i.student_name.toLowerCase().includes(q) ||
        i.registration_number.toLowerCase().includes(q) ||
        i.university_email.toLowerCase().includes(q)
    );
  }, [invitations, search]);

  // Actions
  const handleCreateInvitation = async (e: React.FormEvent) => {
    e.preventDefault();
    setInvError(null);
    if (
      invName.trim().length < 2 ||
      invRegNo.trim().length < 3 ||
      !invEmail.includes('@')
    ) {
      setInvError(
        'Student name, registration number, and valid university email are required.'
      );
      return;
    }

    setInvSubmitting(true);
    try {
      const selectedBatch = batches.find((b) => b.id === invBatchId);
      const res = await createStudentInvitationAdmin({
        studentName: invName,
        registrationNumber: invRegNo,
        universityEmail: invEmail,
        programme: invProgramme,
        academicYear: invYear,
        batchId: invBatchId || undefined,
        batchName: selectedBatch?.name || undefined,
      });
      closeInviteModal();
      setInvName('');
      setInvRegNo('');
      setInvEmail('');
      setInvBatchId('');
      setInvProgramme('');
      setInvYear('');
      await loadOverview();
      notifyEmailDelivery('Invitation created', res.emailDelivery);
    } catch (err) {
      setInvError(
        err instanceof Error ? err.message : 'Unable to send invitation.'
      );
    } finally {
      setInvSubmitting(false);
    }
  };

  const handleResendInvitation = async (inv: StudentInvitationRecord) => {
    setActionBusy(true);
    try {
      const res = await resendStudentInvitationAdmin(inv.id);
      await loadOverview();
      notifyEmailDelivery('Invitation resent', res.emailDelivery);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Resend failed',
        description:
          err instanceof Error ? err.message : 'Unable to resend invitation.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancelInvitation = async (inv: StudentInvitationRecord) => {
    setActionBusy(true);
    try {
      await cancelStudentInvitationAdmin(inv.id);
      await loadOverview();
      showToast({
        tone: 'info',
        title: 'Invitation cancelled',
        description: `Invitation for ${inv.registration_number} is now cancelled.`,
      });
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Cancel failed',
        description:
          err instanceof Error ? err.message : 'Unable to cancel invitation.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleApproveConfirm = async () => {
    if (!approveTarget || !approveConfirmed) return;
    setActionBusy(true);
    try {
      const res = await approveRegistrationAdmin({
        requestId: approveTarget.id,
        verifiedConfirmation: true,
      });
      setApproveTarget(null);
      setApproveConfirmed(false);
      setSelectedRequest(null);
      await Promise.all([loadOverview(), onRefreshParent()]);
      notifyEmailDelivery(
        `Approved ${res.application.full_name}`,
        res.emailDelivery
      );
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Approval failed',
        description:
          err instanceof Error ? err.message : 'Unable to approve application.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRejectConfirm = async () => {
    if (!rejectTarget) return;
    if (rejectionReason.trim().length < 5) {
      showToast({
        tone: 'warning',
        title: 'Reason required',
        description: 'Please enter at least 5 characters explaining the rejection.',
      });
      return;
    }

    setActionBusy(true);
    try {
      const res = await rejectRegistrationAdmin({
        requestId: rejectTarget.id,
        rejectionReason,
      });
      setRejectTarget(null);
      setRejectionReason('');
      setSelectedRequest(null);
      await loadOverview();
      notifyEmailDelivery('Application rejected', res.emailDelivery);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Rejection failed',
        description:
          err instanceof Error ? err.message : 'Unable to reject application.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleCorrectionConfirm = async () => {
    if (!correctionTarget) return;
    if (correctionMessage.trim().length < 5) {
      showToast({
        tone: 'warning',
        title: 'Correction details required',
        description:
          'Specify what details the student must correct (min 5 characters).',
      });
      return;
    }

    setActionBusy(true);
    try {
      const res = await requestCorrectionAdmin({
        requestId: correctionTarget.id,
        correctionMessage,
      });
      setCorrectionTarget(null);
      setCorrectionMessage('');
      setSelectedRequest(null);
      await loadOverview();
      notifyEmailDelivery('Correction requested', res.emailDelivery);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Request failed',
        description:
          err instanceof Error ? err.message : 'Unable to request correction.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleRegenerateActivation = async (
    req: StudentRegistrationRequestRecord
  ) => {
    setActionBusy(true);
    try {
      const res = await regenerateActivationAdmin(req.id);
      await loadOverview();
      notifyEmailDelivery('New activation link generated', res.emailDelivery);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Regeneration failed',
        description:
          err instanceof Error
            ? err.message
            : 'Unable to regenerate activation link.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const handleResendVerification = async (
    req: StudentRegistrationRequestRecord
  ) => {
    setActionBusy(true);
    try {
      const res = await resendRegistrationVerificationAdmin(req.id);
      await loadOverview();
      notifyEmailDelivery('Verification link reissued', res.emailDelivery);
    } catch (err) {
      showToast({
        tone: 'warning',
        title: 'Resend failed',
        description:
          err instanceof Error
            ? err.message
            : 'Unable to resend verification email.',
      });
    } finally {
      setActionBusy(false);
    }
  };

  const requestColumns: TableColumn<StudentRegistrationRequestRecord>[] = [
    {
      key: 'name',
      header: 'Student Name',
      render: (row) => (
        <span className="font-medium text-[#142238]">{row.full_name}</span>
      ),
    },
    {
      key: 'reg',
      header: 'Registration No.',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[#142238] tabular-nums">
          {row.registration_number}
        </span>
      ),
    },
    {
      key: 'email',
      header: 'University Email',
      render: (row) => (
        <span className="text-xs text-[#5F6B78]">{row.university_email}</span>
      ),
    },
    {
      key: 'programme',
      header: 'Programme',
      render: (row) => (
        <span className="text-xs text-[#202A36]">{row.programme}</span>
      ),
    },
    {
      key: 'year',
      header: 'Year',
      render: (row) => (
        <span className="text-xs text-[#5F6B78]">{row.academic_year}</span>
      ),
    },
    {
      key: 'method',
      header: 'Method',
      render: (row) => (
        <span className="text-xs text-[#34465D]">
          {row.registration_method === 'admin_invitation'
            ? 'Invitation'
            : 'Self-Reg'}
        </span>
      ),
    },
    {
      key: 'submitted',
      header: 'Submitted',
      render: (row) => (
        <span className="text-xs text-[#5F6B78] tabular-nums">
          {formatShortDate(row.created_at)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => {
        const badge = REQUEST_STATUS_BADGE[row.status];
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
            onClick={() => openDetails(row)}
            leftIcon={<Eye className="w-3.5 h-3.5" />}
          >
            Review
          </Button>
          {row.status === 'pending_admin_approval' && (
            <Button
              variant="approve"
              size="sm"
              onClick={() => {
                setApproveConfirmed(false);
                setApproveTarget(row);
              }}
            >
              Approve
            </Button>
          )}
        </div>
      ),
    },
  ];

  const invitationColumns: TableColumn<StudentInvitationRecord>[] = [
    {
      key: 'student',
      header: 'Student Name',
      render: (row) => (
        <span className="font-medium text-[#142238]">{row.student_name}</span>
      ),
    },
    {
      key: 'reg',
      header: 'Registration No.',
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[#142238]">
          {row.registration_number}
        </span>
      ),
    },
    {
      key: 'email',
      header: 'University Email',
      render: (row) => (
        <span className="text-xs text-[#5F6B78]">{row.university_email}</span>
      ),
    },
    {
      key: 'expires',
      header: 'Expires',
      render: (row) => (
        <span className="text-xs text-[#5F6B78] tabular-nums">
          {formatShortDate(row.expires_at)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (row) => {
        const effective = resolveInvitationEffectiveStatus(row);
        const badge = INVITATION_STATUS_BADGE[effective];
        return <StatusBadge tone={badge.tone} label={badge.label} />;
      },
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (row) => {
        const effective = resolveInvitationEffectiveStatus(row);
        if (effective === 'pending' || effective === 'expired') {
          return (
            <div className="inline-flex items-center gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                disabled={actionBusy}
                onClick={() => handleResendInvitation(row)}
                leftIcon={<Send className="w-3.5 h-3.5" />}
              >
                Resend
              </Button>
              {effective === 'pending' && (
                <Button
                  variant="reject"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleCancelInvitation(row)}
                >
                  Cancel
                </Button>
              )}
            </div>
          );
        }
        return <span className="text-xs text-[#5F6B78]">—</span>;
      },
    },
  ];

  const categoryTabs: { id: RegistrationCategory; label: string; count: number }[] =
    [
      {
        id: 'pending_verification',
        label: 'Pending Verification',
        count: categoryCounts.pending_verification,
      },
      {
        id: 'pending_approval',
        label: 'Pending Approval',
        count: categoryCounts.pending_approval,
      },
      {
        id: 'approved',
        label: 'Approved',
        count: categoryCounts.approved,
      },
      {
        id: 'rejected',
        label: 'Rejected',
        count: categoryCounts.rejected,
      },
      {
        id: 'invitations',
        label: 'Invitations',
        count: categoryCounts.invitations,
      },
    ];

  return (
    <div className="space-y-6">
      {emailConfigWarning && (
        <div
          role="status"
          className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 flex items-start gap-3 text-xs text-[#6F5524]"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              Email delivery is not configured on Edge Functions
            </p>
            <p className="mt-1">{emailConfigWarning}</p>
          </div>
        </div>
      )}

      <div className="rounded-2xl bg-white border border-[#142238]/10 overflow-hidden">
        {/* Top Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-[#142238]/8 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#142238]">
              Student Registration Management
            </h2>
            <p className="text-xs text-[#5F6B78] mt-0.5">
              Committee manual verification, approval, corrections, and student
              invitations.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="w-full sm:w-64">
              <SearchInput
                ariaLabel="Search applications or invitations"
                value={search}
                onChange={setSearch}
                placeholder="Search name, reg no, email..."
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={loadOverview}
              leftIcon={
                <RefreshCw
                  className={['w-3.5 h-3.5', loading ? 'animate-spin' : ''].join(
                    ' '
                  )}
                />
              }
            >
              Refresh
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setInvError(null);
                setInviteOpen(true);
              }}
              leftIcon={<UserPlus className="w-3.5 h-3.5" />}
            >
              Invite Student
            </Button>
          </div>
        </div>

        {/* Category Pills */}
        <div className="px-5 sm:px-6 py-3 bg-[#F7F7F3]/70 border-b border-[#142238]/8 flex items-center gap-1.5 overflow-x-auto">
          {categoryTabs.map((tab) => {
            const active = category === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                className={[
                  'inline-flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer',
                  active
                    ? 'bg-[#142238] text-white'
                    : 'bg-white text-[#5F6B78] hover:text-[#142238] border border-[#142238]/10',
                ].join(' ')}
              >
                <span>{tab.label}</span>
                <span
                  className={[
                    'px-1.5 py-0.5 rounded-full text-[10px] tabular-nums font-semibold',
                    active
                      ? 'bg-white/15 text-white'
                      : 'bg-[#F7F7F3] text-[#142238]',
                  ].join(' ')}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        {loading ? (
          <div className="p-8 text-center text-xs text-[#5F6B78]">
            Loading onboarding records...
          </div>
        ) : loadError ? (
          <div className="p-8 text-center space-y-3">
            <p className="text-xs text-[#9E342D] font-medium">{loadError}</p>
            <Button variant="secondary" size="sm" onClick={loadOverview}>
              Retry
            </Button>
          </div>
        ) : category === 'invitations' ? (
          <ResponsiveTable
            data={filteredInvitations}
            keyExtractor={(row) => row.id}
            columns={invitationColumns}
            emptyState={
              <EmptyState
                icon={<Mail className="w-5 h-5" />}
                title="No invitations issued yet"
                description="Use the Invite Student button to issue an institutional invitation link."
              />
            }
            renderMobileRow={(row) => {
              const effective = resolveInvitationEffectiveStatus(row);
              const badge = INVITATION_STATUS_BADGE[effective];
              return (
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[#142238]">
                        {row.student_name}
                      </p>
                      <p className="text-xs text-[#5F6B78] font-mono">
                        {row.registration_number}
                      </p>
                      <p className="text-xs text-[#5F6B78]">
                        {row.university_email}
                      </p>
                    </div>
                    <StatusBadge tone={badge.tone} label={badge.label} />
                  </div>
                  {(effective === 'pending' || effective === 'expired') && (
                    <div className="flex gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        fullWidth
                        disabled={actionBusy}
                        onClick={() => handleResendInvitation(row)}
                      >
                        Resend
                      </Button>
                      {effective === 'pending' && (
                        <Button
                          variant="reject"
                          size="sm"
                          fullWidth
                          disabled={actionBusy}
                          onClick={() => handleCancelInvitation(row)}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            }}
          />
        ) : (
          <ResponsiveTable
            data={filteredRequests}
            keyExtractor={(row) => row.id}
            columns={requestColumns}
            emptyState={
              <EmptyState
                icon={<CheckCircle2 className="w-5 h-5" />}
                title="No applications in this category"
                description="Applications matching this review stage will appear here automatically."
              />
            }
            renderMobileRow={(row) => {
              const badge = REQUEST_STATUS_BADGE[row.status];
              return (
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[#142238]">
                        {row.full_name}
                      </p>
                      <p className="text-xs font-mono text-[#5F6B78]">
                        {row.registration_number}
                      </p>
                      <p className="text-xs text-[#5F6B78]">
                        {row.programme} · {row.academic_year}
                      </p>
                    </div>
                    <StatusBadge tone={badge.tone} label={badge.label} />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      fullWidth
                      onClick={() => openDetails(row)}
                    >
                      View & Review
                    </Button>
                  </div>
                </div>
              );
            }}
          />
        )}
      </div>

      {/* Recent Onboarding Email Logs */}
      {emailLogs.length > 0 && (
        <div className="rounded-2xl bg-white border border-[#142238]/10 p-5 sm:p-6">
          <h3 className="text-sm font-semibold text-[#142238]">
            Recent Onboarding Email Dispatch Log
          </h3>
          <ul className="mt-3 divide-y divide-[#142238]/[0.07]">
            {emailLogs.slice(0, 6).map((log) => (
              <li
                key={log.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-medium text-[#142238]">
                    {log.recipient_email}
                  </span>{' '}
                  <span className="text-[#5F6B78]">· {log.subject}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge
                    tone={
                      log.delivery_status === 'sent'
                        ? 'approved'
                        : log.delivery_status === 'not_configured'
                        ? 'pending'
                        : 'rejected'
                    }
                    label={log.delivery_status.replace(/_/g, ' ')}
                  />
                  <span className="text-[#5F6B78] tabular-nums">
                    {formatShortDate(log.created_at)}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Invite Student Modal */}
      <Modal
        open={effectiveInviteOpen}
        onClose={() => !invSubmitting && closeInviteModal()}
        title="Invite Student Resident"
        subtitle="Creates a single-use invitation entering the email verification and approval workflow"
      >
        <form onSubmit={handleCreateInvitation} className="space-y-4">
          {invError && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/25 px-3.5 py-2.5 text-xs text-[#9E342D] font-medium"
            >
              {invError}
            </div>
          )}

          <Input
            label="Student Full Name *"
            placeholder="e.g., Ananya Deshmukh"
            value={invName}
            onChange={(e) => setInvName(e.target.value)}
            required
          />

          <Input
            label="University Registration Number *"
            placeholder="e.g., BASE2026042"
            value={invRegNo}
            onChange={(e) => setInvRegNo(e.target.value)}
            required
          />

          <Input
            label="Email Address *"
            type="email"
            placeholder={
              approvedDomains.length > 0
                ? `name.surname@${approvedDomains[0]}`
                : 'student@university.edu'
            }
            value={invEmail}
            onChange={(e) => setInvEmail(e.target.value)}
            helperText={
              approvedDomains.length > 0
                ? `Allowed domain(s): @${approvedDomains.join(', @')}`
                : 'Any valid email format accepted until official university domain is configured.'
            }
            required
          />

          {batches.length > 0 && (
            <Select
              label="Assign Batch (Optional)"
              value={invBatchId}
              onChange={(e) => setInvBatchId(e.target.value)}
            >
              <option value="">Unassigned / Auto-detect later</option>
              {batches
                .filter((b) => b.is_active)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
            </Select>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Programme (Optional)"
              placeholder="B.Sc. (Hons.) Economics"
              value={invProgramme}
              onChange={(e) => setInvProgramme(e.target.value)}
            />
            <Input
              label="Academic Year (Optional)"
              placeholder="1st Year"
              value={invYear}
              onChange={(e) => setInvYear(e.target.value)}
            />
          </div>

          <div className="pt-2 flex justify-end gap-2.5">
            <Button
              type="button"
              variant="secondary"
              disabled={invSubmitting}
              onClick={closeInviteModal}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={invSubmitting}>
              Create & Send Invitation
            </Button>
          </div>
        </form>
      </Modal>

      {/* Full Application Detail Modal */}
      <Modal
        open={Boolean(selectedRequest)}
        onClose={() => !actionBusy && setSelectedRequest(null)}
        title={selectedRequest?.full_name ?? 'Student Application'}
        subtitle={
          selectedRequest
            ? `${selectedRequest.registration_number} · ${selectedRequest.university_email}`
            : undefined
        }
      >
        {selectedRequest && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#F7F7F3] border border-[#142238]/10 p-4 text-xs">
              <div>
                <p className="text-[#5F6B78]">Programme</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {selectedRequest.programme}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Academic Year</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {selectedRequest.academic_year}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Batch</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {selectedRequest.batch_name ?? 'Standard / Unassigned'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Method</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {selectedRequest.registration_method === 'admin_invitation'
                    ? 'Admin Invitation'
                    : 'Student Self-Registration'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Mobile</p>
                <p className="font-medium text-[#142238] mt-0.5">
                  {selectedRequest.mobile_number ?? 'Not provided'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Email Verified At</p>
                <p className="font-medium text-[#142238] mt-0.5 tabular-nums">
                  {selectedRequest.email_verified_at
                    ? formatShortDate(selectedRequest.email_verified_at)
                    : 'Not yet verified'}
                </p>
              </div>
              <div>
                <p className="text-[#5F6B78]">Current Status</p>
                <div className="mt-1">
                  <StatusBadge
                    tone={REQUEST_STATUS_BADGE[selectedRequest.status].tone}
                    label={REQUEST_STATUS_BADGE[selectedRequest.status].label}
                  />
                </div>
              </div>
            </div>

            {selectedRequest.rejection_reason && (
              <div className="rounded-xl bg-[#FDF2F1] border border-[#9E342D]/20 p-3.5 text-xs text-[#9E342D]">
                <p className="font-semibold">Rejection Reason</p>
                <p className="mt-1">{selectedRequest.rejection_reason}</p>
              </div>
            )}

            {selectedRequest.correction_message && (
              <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/50 p-3.5 text-xs text-[#6F5524]">
                <p className="font-semibold">Correction Message</p>
                <p className="mt-1">{selectedRequest.correction_message}</p>
              </div>
            )}

            {/* Status History Timeline */}
            <div>
              <p className="text-xs font-semibold text-[#142238] uppercase tracking-wider mb-2">
                Application Audit History
              </p>
              {historyLoading ? (
                <p className="text-xs text-[#5F6B78]">Loading timeline...</p>
              ) : historyRows.length === 0 ? (
                <p className="text-xs text-[#5F6B78]">No history entries recorded.</p>
              ) : (
                <ul className="space-y-2 max-h-40 overflow-y-auto pr-1">
                  {historyRows.map((h) => (
                    <li
                      key={h.id}
                      className="rounded-lg bg-[#F7F7F3] border border-[#142238]/8 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-[#142238]">
                          {h.from_status ? `${h.from_status} → ` : ''}
                          {h.to_status}
                        </span>
                        <span className="text-[#5F6B78] tabular-nums">
                          {formatShortDate(h.created_at)}
                        </span>
                      </div>
                      {h.note && (
                        <p className="text-[#5F6B78] mt-1">{h.note}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Action Bar */}
            <div className="pt-2 border-t border-[#142238]/10 flex flex-wrap justify-end gap-2">
              {selectedRequest.status === 'pending_email_verification' && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleResendVerification(selectedRequest)}
                  leftIcon={<Mail className="w-3.5 h-3.5" />}
                >
                  Resend Verification Email
                </Button>
              )}

              {(selectedRequest.status === 'pending_admin_approval' ||
                selectedRequest.status === 'correction_requested') && (
                <>
                  <Button
                    variant="reject"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() => {
                      setRejectionReason('');
                      setRejectTarget(selectedRequest);
                    }}
                    leftIcon={<XCircle className="w-3.5 h-3.5" />}
                  >
                    Reject
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() => {
                      setCorrectionMessage('');
                      setCorrectionTarget(selectedRequest);
                    }}
                    leftIcon={<MessageSquareWarning className="w-3.5 h-3.5" />}
                  >
                    Request Correction
                  </Button>
                  <Button
                    variant="approve"
                    size="sm"
                    disabled={actionBusy}
                    onClick={() => {
                      setApproveConfirmed(false);
                      setApproveTarget(selectedRequest);
                    }}
                    leftIcon={<CheckCircle2 className="w-3.5 h-3.5" />}
                  >
                    Verify & Approve
                  </Button>
                </>
              )}

              {selectedRequest.status === 'approved_pending_activation' && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={actionBusy}
                  onClick={() => handleRegenerateActivation(selectedRequest)}
                  leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
                >
                  Regenerate Activation Link
                </Button>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Manual Verification Confirmation Dialog before Approval */}
      <Modal
        open={Boolean(approveTarget)}
        onClose={() => !actionBusy && setApproveTarget(null)}
        title="Manual Registration Verification"
        subtitle={
          approveTarget
            ? `${approveTarget.full_name} · ${approveTarget.registration_number}`
            : undefined
        }
        footer={
          approveTarget && (
            <>
              <Button
                variant="secondary"
                disabled={actionBusy}
                onClick={() => setApproveTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant="approve"
                loading={actionBusy}
                disabled={!approveConfirmed}
                onClick={handleApproveConfirm}
                leftIcon={<ShieldCheck className="w-4 h-4" />}
              >
                Confirm Approval & Send Activation Link
              </Button>
            </>
          )
        }
      >
        {approveTarget && (
          <div className="space-y-4">
            <div className="rounded-xl bg-[#F9F3E6] border border-[#C8AD7F]/60 p-4 text-xs text-[#6F5524] space-y-1.5">
              <p className="font-semibold text-sm text-[#142238]">
                Have you verified this student&apos;s university registration
                details?
              </p>
              <p className="leading-relaxed">
                Approving creates a single-use expiring activation link for{' '}
                <span className="font-semibold">
                  {approveTarget.university_email}
                </span>
                . Your administrator ID and timestamp will be logged.
              </p>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#202A36] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={approveConfirmed}
                onChange={(e) => setApproveConfirmed(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-[#142238]/30 text-[#142238] focus:ring-[#142238]"
              />
              <span>
                Yes — I have verified{' '}
                <strong>{approveTarget.registration_number}</strong> (
                {approveTarget.programme}, {approveTarget.academic_year})
                against BASE University records.
              </span>
            </label>
          </div>
        )}
      </Modal>

      {/* Reject Modal */}
      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => !actionBusy && setRejectTarget(null)}
        title="Reject Registration Application"
        subtitle={
          rejectTarget
            ? `${rejectTarget.full_name} (${rejectTarget.registration_number})`
            : undefined
        }
        footer={
          rejectTarget && (
            <>
              <Button
                variant="secondary"
                disabled={actionBusy}
                onClick={() => setRejectTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant="reject"
                loading={actionBusy}
                onClick={handleRejectConfirm}
              >
                Confirm Rejection
              </Button>
            </>
          )
        }
      >
        <Textarea
          label="Rejection Reason *"
          rows={3}
          placeholder="Specify clearly why this registration request is rejected..."
          value={rejectionReason}
          onChange={(e) => setRejectionReason(e.target.value)}
        />
      </Modal>

      {/* Request Correction Modal */}
      <Modal
        open={Boolean(correctionTarget)}
        onClose={() => !actionBusy && setCorrectionTarget(null)}
        title="Request Application Correction"
        subtitle={
          correctionTarget
            ? `${correctionTarget.full_name} (${correctionTarget.registration_number})`
            : undefined
        }
        footer={
          correctionTarget && (
            <>
              <Button
                variant="secondary"
                disabled={actionBusy}
                onClick={() => setCorrectionTarget(null)}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                loading={actionBusy}
                onClick={handleCorrectionConfirm}
              >
                Send Correction Request
              </Button>
            </>
          )
        }
      >
        <Textarea
          label="Correction Instructions *"
          rows={3}
          placeholder="e.g., Please update your registration number to match your BASE ID card..."
          value={correctionMessage}
          onChange={(e) => setCorrectionMessage(e.target.value)}
        />
      </Modal>
    </div>
  );
};
