import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarCheck,
  CheckCircle2,
  DoorOpen,
  FileCheck2,
  LogIn,
  Plus,
  Search,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type AttendanceRosterResponse,
  type AttendanceSession,
  type AttendanceStatus,
  type BranchRecord,
  type LeaveStatus,
  type LeaveType,
  type OrganizationRecord,
  type ResidentLeaveRequestRecord,
  type ResidentMovementRecord,
  type ResidentProfileRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface AttendanceSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  residents: ResidentProfileRecord[];
  initialAttendance: AttendanceRosterResponse | null;
  movements: ResidentMovementRecord[];
  leaves: ResidentLeaveRequestRecord[];
  effectiveRole: EffectiveRole | null;
  currentUserId: string;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type AttendanceTab = 'roll_call' | 'movements' | 'leaves';
type MovementFilter = 'all' | 'out' | 'overdue' | 'returned';

const ATTENDANCE_STATUS_OPTIONS: Array<{ value: AttendanceStatus; label: string }> = [
  { value: 'present', label: 'Present' },
  { value: 'late', label: 'Late' },
  { value: 'absent', label: 'Absent' },
  { value: 'on_approved_leave', label: 'On Leave' },
];

const LEAVE_TYPE_OPTIONS: Array<{ value: LeaveType; label: string }> = [
  { value: 'home_visit', label: 'Home Visit' },
  { value: 'medical', label: 'Medical' },
  { value: 'academic_official', label: 'Academic / Official' },
  { value: 'personal', label: 'Personal' },
  { value: 'emergency', label: 'Emergency' },
];

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatEnumLabel(value: string): string {
  return value
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function defaultReturnInputValue(): string {
  const dt = new Date(Date.now() + 4 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function AttendanceSection({
  activeOrg,
  branches,
  residents,
  initialAttendance,
  movements,
  leaves,
  effectiveRole,
  currentUserId,
  loading,
  onRefresh,
}: AttendanceSectionProps) {
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const isResident = effectiveRole === 'resident';
  const canManageAttendance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'attendance:manage')
  );
  const canManageMovements = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'movement:manage')
  );
  const canApproveLeaves = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'leave:approve')
  );
  const canRequestLeave = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'leave:request')
  );

  const [tab, setTab] = useState<AttendanceTab>('roll_call');
  const [selectedDate, setSelectedDate] = useState<string>(
    initialAttendance?.attendanceDate || todayIso
  );
  const [selectedSession, setSelectedSession] = useState<AttendanceSession>(
    initialAttendance?.session || 'night_roll_call'
  );
  const [selectedBranchId, setSelectedBranchId] = useState<string>(branches[0]?.id || '');

  const [rosterData, setRosterData] = useState<AttendanceRosterResponse | null>(
    initialAttendance
  );
  const [loadingRoster, setLoadingRoster] = useState(false);

  // Draft roll-call map: residentUserId -> { status, remarks }
  const [draftStatuses, setDraftStatuses] = useState<
    Record<string, { status: AttendanceStatus | ''; remarks: string }>
  >({});
  const [savingRollCall, setSavingRollCall] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [movementFilter, setMovementFilter] = useState<MovementFilter>('all');
  const [leaveStatusFilter, setLeaveStatusFilter] = useState<'all' | LeaveStatus>('all');

  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  // Departure Drawer State
  const [showDepartModal, setShowDepartModal] = useState(false);
  const [departResidentUserId, setDepartResidentUserId] = useState('');
  const [departLeaveId, setDepartLeaveId] = useState('');
  const [departDestination, setDepartDestination] = useState('');
  const [departPurpose, setDepartPurpose] = useState('');
  const [departExpectedReturn, setDepartExpectedReturn] = useState(defaultReturnInputValue());
  const [departNotes, setDepartNotes] = useState('');
  const [submittingDepart, setSubmittingDepart] = useState(false);
  const [returningMovementId, setReturningMovementId] = useState<string | null>(null);

  // Leave Apply Drawer State
  const [showLeaveModal, setShowLeaveModal] = useState(false);
  const [leaveResidentUserId, setLeaveResidentUserId] = useState(currentUserId);
  const [leaveType, setLeaveType] = useState<LeaveType>('home_visit');
  const [leaveStartDate, setLeaveStartDate] = useState(todayIso);
  const [leaveEndDate, setLeaveEndDate] = useState(todayIso);
  const [leaveDestination, setLeaveDestination] = useState('');
  const [leaveReason, setLeaveReason] = useState('');
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // Staff Leave Review Drawer State
  const [reviewingLeave, setReviewingLeave] = useState<ResidentLeaveRequestRecord | null>(null);
  const [reviewDecision, setReviewDecision] = useState<'approved' | 'rejected' | 'completed'>(
    'approved'
  );
  const [reviewNotes, setReviewNotes] = useState('');
  const [submittingDecision, setSubmittingDecision] = useState(false);

  useEffect(() => {
    if (!selectedBranchId && branches.length > 0) {
      setSelectedBranchId(branches[0].id);
    }
  }, [branches, selectedBranchId]);

  useEffect(() => {
    if (initialAttendance) {
      setRosterData(initialAttendance);
    }
  }, [initialAttendance]);

  // Synchronize draftStatuses whenever rosterData changes
  useEffect(() => {
    if (!rosterData) return;
    const nextDraft: Record<string, { status: AttendanceStatus | ''; remarks: string }> = {};
    for (const row of rosterData.roster) {
      nextDraft[row.residentUserId] = {
        status: row.status ?? (row.hasApprovedLeave ? 'on_approved_leave' : ''),
        remarks: row.remarks ?? '',
      };
    }
    setDraftStatuses(nextDraft);
  }, [rosterData]);

  const fetchAttendanceRoster = useCallback(
    async (dateVal: string, sessionVal: AttendanceSession, branchVal: string) => {
      if (!activeOrg) return;
      setLoadingRoster(true);
      try {
        const params = new URLSearchParams({
          date: dateVal,
          session: sessionVal,
        });
        if (!isResident && branchVal) {
          params.set('branchId', branchVal);
        }
        const res = await apiRequest<AttendanceRosterResponse>(
          `/organizations/${activeOrg.id}/attendance?${params.toString()}`
        );
        setRosterData(res.data);
      } catch (err) {
        setFeedback({
          type: 'error',
          message:
            err instanceof ApiError ? err.message : 'Unable to load daily attendance roster.',
        });
      } finally {
        setLoadingRoster(false);
      }
    },
    [activeOrg, isResident]
  );

  useEffect(() => {
    if (activeOrg) {
      fetchAttendanceRoster(selectedDate, selectedSession, selectedBranchId);
    }
  }, [activeOrg, selectedDate, selectedSession, selectedBranchId, fetchAttendanceRoster]);

  const eligibleResidents = useMemo(() => {
    return residents.filter(
      (r) =>
        (r.status === 'active' || r.status === 'notice_period') &&
        (!selectedBranchId || isResident || r.branchId === selectedBranchId)
    );
  }, [residents, selectedBranchId, isResident]);

  const openMovementResidentIds = useMemo(
    () => new Set(movements.filter((m) => m.status === 'out').map((m) => m.residentUserId)),
    [movements]
  );

  const approvedLeavesForSelectedResident = useMemo(
    () =>
      leaves.filter(
        (l) => l.status === 'approved' && (!departResidentUserId || l.residentUserId === departResidentUserId)
      ),
    [leaves, departResidentUserId]
  );

  const currentlyOutCount = useMemo(
    () => movements.filter((m) => m.status === 'out').length,
    [movements]
  );
  const overdueCount = useMemo(
    () => movements.filter((m) => m.isOverdue).length,
    [movements]
  );
  const pendingLeaveCount = useMemo(
    () => leaves.filter((l) => l.status === 'pending').length,
    [leaves]
  );

  const filteredRoster = useMemo(() => {
    const rows = rosterData?.roster ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.residentName.toLowerCase().includes(q) ||
        r.residentCode.toLowerCase().includes(q) ||
        (r.roomNumber && r.roomNumber.toLowerCase().includes(q))
    );
  }, [rosterData, searchQuery]);

  const filteredMovements = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return movements.filter((m) => {
      if (movementFilter === 'out' && m.status !== 'out') return false;
      if (movementFilter === 'overdue' && !m.isOverdue) return false;
      if (movementFilter === 'returned' && m.status !== 'returned') return false;
      if (!q) return true;
      return (
        m.residentName.toLowerCase().includes(q) ||
        m.residentCode.toLowerCase().includes(q) ||
        m.destination.toLowerCase().includes(q) ||
        m.purpose.toLowerCase().includes(q)
      );
    });
  }, [movements, movementFilter, searchQuery]);

  const filteredLeaves = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return leaves.filter((l) => {
      if (leaveStatusFilter !== 'all' && l.status !== leaveStatusFilter) return false;
      if (!q) return true;
      return (
        l.residentName.toLowerCase().includes(q) ||
        l.leaveCode.toLowerCase().includes(q) ||
        l.destination.toLowerCase().includes(q) ||
        l.reason.toLowerCase().includes(q)
      );
    });
  }, [leaves, leaveStatusFilter, searchQuery]);

  const handleSetRowStatus = (residentUserId: string, status: AttendanceStatus) => {
    setDraftStatuses((prev) => ({
      ...prev,
      [residentUserId]: {
        status,
        remarks: prev[residentUserId]?.remarks ?? '',
      },
    }));
  };

  const handleSetRowRemarks = (residentUserId: string, remarks: string) => {
    setDraftStatuses((prev) => ({
      ...prev,
      [residentUserId]: {
        status: prev[residentUserId]?.status ?? '',
        remarks,
      },
    }));
  };

  const handleMarkRemainingPresent = () => {
    if (!rosterData) return;
    setDraftStatuses((prev) => {
      const next = { ...prev };
      for (const row of rosterData.roster) {
        const existing = next[row.residentUserId]?.status;
        if (!existing) {
          next[row.residentUserId] = {
            status: row.hasApprovedLeave ? 'on_approved_leave' : 'present',
            remarks: next[row.residentUserId]?.remarks ?? '',
          };
        }
      }
      return next;
    });
  };

  const handleSaveRollCall = async () => {
    if (!activeOrg || !rosterData) return;
    const branchId = selectedBranchId || rosterData.roster[0]?.branchId;
    if (!branchId) {
      setFeedback({ type: 'error', message: 'Select a branch to save roll-call attendance.' });
      return;
    }

    const entries = rosterData.roster
      .map((row) => {
        const draft = draftStatuses[row.residentUserId];
        if (!draft?.status) return null;
        return {
          residentUserId: row.residentUserId,
          status: draft.status,
          remarks: draft.remarks.trim() || null,
        };
      })
      .filter((e): e is NonNullable<typeof e> => Boolean(e));

    if (entries.length === 0) {
      setFeedback({
        type: 'error',
        message: 'Mark at least one resident status before saving roll call.',
      });
      return;
    }

    setSavingRollCall(true);
    setFeedback(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/attendance`, {
        method: 'PUT',
        body: {
          branchId,
          attendanceDate: selectedDate,
          session: selectedSession,
          entries,
        },
      });
      setFeedback({
        type: 'success',
        message: `Saved ${entries.length} resident attendance entries for ${selectedDate} (${formatEnumLabel(selectedSession)}).`,
      });
      await Promise.all([
        fetchAttendanceRoster(selectedDate, selectedSession, branchId),
        onRefresh(),
      ]);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to save attendance roll call.',
      });
    } finally {
      setSavingRollCall(false);
    }
  };

  const handleOpenDepartModal = () => {
    const firstAvailable = eligibleResidents.find(
      (r) => !openMovementResidentIds.has(r.userId)
    );
    setDepartResidentUserId(firstAvailable?.userId || eligibleResidents[0]?.userId || '');
    setDepartLeaveId('');
    setDepartDestination('');
    setDepartPurpose('');
    setDepartExpectedReturn(defaultReturnInputValue());
    setDepartNotes('');
    setShowDepartModal(true);
  };

  const handleSelectDepartLeave = (leaveId: string) => {
    setDepartLeaveId(leaveId);
    if (!leaveId) return;
    const found = leaves.find((l) => l.id === leaveId);
    if (found) {
      setDepartDestination(found.destination);
      setDepartPurpose(found.reason);
      setDepartExpectedReturn(`${found.endDate}T20:00`);
    }
  };

  const handleSubmitDeparture = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmittingDepart(true);
    setFeedback(null);
    try {
      const expectedIso = new Date(departExpectedReturn).toISOString();
      await apiRequest(`/organizations/${activeOrg.id}/movements/depart`, {
        method: 'POST',
        body: {
          residentUserId: departResidentUserId,
          destination: departDestination.trim(),
          purpose: departPurpose.trim(),
          expectedReturnAt: expectedIso,
          leaveRequestId: departLeaveId || null,
          notes: departNotes.trim() || null,
        },
      });
      setShowDepartModal(false);
      setFeedback({
        type: 'success',
        message: 'Gate departure logged for resident.',
      });
      await Promise.all([
        fetchAttendanceRoster(selectedDate, selectedSession, selectedBranchId),
        onRefresh(),
      ]);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to log gate departure.',
      });
    } finally {
      setSubmittingDepart(false);
    }
  };

  const handleLogReturn = async (movementId: string) => {
    setReturningMovementId(movementId);
    setFeedback(null);
    try {
      await apiRequest(`/movements/${movementId}/return`, {
        method: 'POST',
        body: {},
      });
      setFeedback({
        type: 'success',
        message: 'Resident return confirmed at gate.',
      });
      await Promise.all([
        fetchAttendanceRoster(selectedDate, selectedSession, selectedBranchId),
        onRefresh(),
      ]);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to log resident return.',
      });
    } finally {
      setReturningMovementId(null);
    }
  };

  const handleOpenLeaveModal = () => {
    setLeaveResidentUserId(isResident ? currentUserId : eligibleResidents[0]?.userId || currentUserId);
    setLeaveType('home_visit');
    setLeaveStartDate(todayIso);
    setLeaveEndDate(todayIso);
    setLeaveDestination('');
    setLeaveReason('');
    setShowLeaveModal(true);
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmittingLeave(true);
    setFeedback(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/leaves`, {
        method: 'POST',
        body: {
          ...(isResident ? {} : { residentUserId: leaveResidentUserId }),
          leaveType,
          startDate: leaveStartDate,
          endDate: leaveEndDate,
          destination: leaveDestination.trim(),
          reason: leaveReason.trim(),
        },
      });
      setShowLeaveModal(false);
      setFeedback({
        type: 'success',
        message: 'Temporary leave request submitted.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Failed to submit leave request.',
      });
    } finally {
      setSubmittingLeave(false);
    }
  };

  const handleResidentCancelLeave = async (leaveId: string) => {
    setFeedback(null);
    try {
      await apiRequest(`/leaves/${leaveId}/decision`, {
        method: 'POST',
        body: { status: 'cancelled', reviewNotes: 'Cancelled by resident' },
      });
      setFeedback({ type: 'success', message: 'Leave request cancelled.' });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to cancel leave request.',
      });
    }
  };

  const handleSubmitLeaveDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewingLeave) return;
    setSubmittingDecision(true);
    setFeedback(null);
    try {
      await apiRequest(`/leaves/${reviewingLeave.id}/decision`, {
        method: 'POST',
        body: {
          status: reviewDecision,
          reviewNotes: reviewNotes.trim() || null,
        },
      });
      setReviewingLeave(null);
      setReviewNotes('');
      setFeedback({
        type: 'success',
        message: `Leave request ${reviewingLeave.leaveCode} marked ${reviewDecision}.`,
      });
      await Promise.all([
        fetchAttendanceRoster(selectedDate, selectedSession, selectedBranchId),
        onRefresh(),
      ]);
    } catch (err) {
      setFeedback({
        type: 'error',
        message: err instanceof ApiError ? err.message : 'Unable to process leave decision.',
      });
    } finally {
      setSubmittingDecision(false);
    }
  };

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-base font-medium text-slate-900">No active organization selected</p>
        <p className="mt-1 text-sm text-slate-500">
          Select an organization to manage resident attendance, gate entry/exit movement, and leaves.
        </p>
      </div>
    );
  }

  const summary = rosterData?.summary ?? {
    totalActiveResidents: 0,
    present: 0,
    absent: 0,
    late: 0,
    onApprovedLeave: 0,
    unmarked: 0,
  };

  return (
    <div className="space-y-6">
      {/* Header & Primary Action */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Resident-Only Operations · Morning/Night Roll Call · Gate Movement · Leave Approvals
          </p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
            {isResident ? 'My Attendance, Gate Log & Leave Requests' : 'Resident Attendance, Movement & Leave'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            Strictly confined to verified hostel residents. Guardian accounts and external overnight guests are excluded.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canManageMovements && (
            <button
              type="button"
              onClick={handleOpenDepartModal}
              className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <DoorOpen className="w-3.5 h-3.5 text-teal-700" />
              <span>Log Gate Departure</span>
            </button>
          )}
          {canRequestLeave && (
            <button
              type="button"
              onClick={handleOpenLeaveModal}
              className="h-9 px-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{isResident ? 'Apply for Leave' : 'Submit Leave Request'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-4 rounded-lg border text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2.5">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs font-medium underline shrink-0 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* 5-KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Present + On Leave</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading || loadingRoster
              ? '—'
              : `${summary.present + summary.onApprovedLeave}/${summary.totalActiveResidents}`}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {summary.present} present · {summary.onApprovedLeave} leave
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Absent / Late / Unmarked</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading || loadingRoster ? '—' : `${summary.absent} / ${summary.late} / ${summary.unmarked}`}
          </p>
          <p className="mt-1 text-xs text-slate-500">{formatEnumLabel(selectedSession)}</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Currently Out at Gate</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : currentlyOutCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Active exit passes</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Overdue Returns</p>
          <p
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              overdueCount > 0 ? 'text-rose-700' : 'text-slate-900'
            }`}
          >
            {loading ? '—' : overdueCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Past expected return time</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4 col-span-2 sm:col-span-1">
          <p className="text-xs font-medium text-slate-500">Pending Leave Requests</p>
          <p
            className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
              pendingLeaveCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {loading ? '—' : pendingLeaveCount}
          </p>
          <p className="mt-1 text-xs text-slate-500">Awaiting review</p>
        </div>
      </div>

      {/* Tab Bar + Search Controls */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {[
            { id: 'roll_call' as AttendanceTab, label: 'Daily Roll Call', icon: CalendarCheck },
            { id: 'movements' as AttendanceTab, label: `Gate Register (${movements.length})`, icon: DoorOpen },
            { id: 'leaves' as AttendanceTab, label: `Leave Requests (${leaves.length})`, icon: FileCheck2 },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3.5 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
                  tab === item.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search resident, room, leave or destination..."
            className="w-full h-9 pl-9 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
          />
        </div>
      </div>

      {/* =================================================================== */}
      {/* TAB 1: DAILY RESIDENT ROLL CALL                                     */}
      {/* =================================================================== */}
      {tab === 'roll_call' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">
                    Roll-Call Date
                  </label>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="h-9 px-2.5 rounded-md border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:border-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-500 mb-1">
                    Session
                  </label>
                  <div className="flex items-center border border-slate-300 rounded-md overflow-hidden bg-white h-9">
                    {(
                      [
                        { value: 'morning', label: 'Morning' },
                        { value: 'night_roll_call', label: 'Night Roll Call' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSelectedSession(opt.value)}
                        className={`px-3 h-full text-xs font-medium transition-colors cursor-pointer ${
                          selectedSession === opt.value
                            ? 'bg-teal-700 text-white'
                            : 'text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {!isResident && branches.length > 0 && (
                  <div>
                    <label className="block text-xs font-medium text-slate-500 mb-1">
                      Branch Scope
                    </label>
                    <select
                      value={selectedBranchId}
                      onChange={(e) => setSelectedBranchId(e.target.value)}
                      className="h-9 px-2.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-900 focus:outline-none focus:border-teal-600"
                    >
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.code})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {canManageAttendance && filteredRoster.length > 0 && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleMarkRemainingPresent}
                    className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                  >
                    Auto-Fill Remaining Present
                  </button>
                  <button
                    type="button"
                    disabled={savingRollCall}
                    onClick={handleSaveRollCall}
                    className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                  >
                    {savingRollCall ? 'Saving...' : 'Save Roll Call'}
                  </button>
                </div>
              )}
            </div>

            {loadingRoster ? (
              <div className="p-6 space-y-3">
                {[1, 2, 3, 4].map((n) => (
                  <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : filteredRoster.length === 0 ? (
              <div className="p-12 text-center">
                <p className="text-sm font-medium text-slate-900">
                  No active residents found for roll call
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Only checked-in active or notice-period residents assigned to this branch appear in the roll call register.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Resident</th>
                      <th className="py-3 px-4">Room / Bed</th>
                      <th className="py-3 px-4">Gate / Leave Context</th>
                      <th className="py-3 px-4">Attendance Status</th>
                      <th className="py-3 px-6">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredRoster.map((row) => {
                      const draft = draftStatuses[row.residentUserId] ?? {
                        status: row.status ?? '',
                        remarks: row.remarks ?? '',
                      };
                      return (
                        <tr key={row.residentUserId} className="hover:bg-slate-50/60">
                          <td className="py-3.5 px-6">
                            <p className="font-medium text-slate-900">{row.residentName}</p>
                            <p className="text-xs text-slate-500 font-mono">
                              {row.residentCode} · {row.branchCode}
                            </p>
                          </td>
                          <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                            {row.roomNumber ? `Rm ${row.roomNumber} / ${row.bedCode}` : 'Unassigned'}
                          </td>
                          <td className="py-3.5 px-4 text-xs">
                            {row.hasApprovedLeave && (
                              <div className="text-teal-700 font-medium">
                                Approved Leave · {row.approvedLeaveCode} ({row.approvedLeaveDestination})
                              </div>
                            )}
                            {row.isCurrentlyOutAtGate && (
                              <div className="text-amber-700 font-medium">
                                Out at Gate · {row.gateDestination} (Exp. {formatDateTime(row.gateExpectedReturnAt)})
                              </div>
                            )}
                            {!row.hasApprovedLeave && !row.isCurrentlyOutAtGate && (
                              <span className="text-slate-400">In hostel / normal</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {canManageAttendance ? (
                              <div className="inline-flex border border-slate-200 rounded-md overflow-hidden bg-white">
                                {ATTENDANCE_STATUS_OPTIONS.map((opt) => {
                                  const active = draft.status === opt.value;
                                  return (
                                    <button
                                      key={opt.value}
                                      type="button"
                                      onClick={() =>
                                        handleSetRowStatus(row.residentUserId, opt.value)
                                      }
                                      className={`px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                                        active
                                          ? opt.value === 'present'
                                            ? 'bg-emerald-700 text-white'
                                            : opt.value === 'absent'
                                              ? 'bg-rose-700 text-white'
                                              : opt.value === 'late'
                                                ? 'bg-amber-600 text-white'
                                                : 'bg-teal-700 text-white'
                                          : 'text-slate-600 hover:bg-slate-50'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <span
                                className={`text-xs font-semibold ${
                                  row.status === 'present'
                                    ? 'text-emerald-700'
                                    : row.status === 'absent'
                                      ? 'text-rose-700'
                                      : row.status === 'late'
                                        ? 'text-amber-700'
                                        : row.status === 'on_approved_leave'
                                          ? 'text-teal-700'
                                          : 'text-slate-400'
                                }`}
                              >
                                {row.status ? formatEnumLabel(row.status) : 'Not Recorded'}
                              </span>
                            )}
                          </td>
                          <td className="py-3.5 px-6">
                            {canManageAttendance ? (
                              <input
                                type="text"
                                value={draft.remarks}
                                onChange={(e) =>
                                  handleSetRowRemarks(row.residentUserId, e.target.value)
                                }
                                placeholder="Optional note..."
                                className="w-full min-w-[140px] h-8 px-2.5 rounded border border-slate-200 text-xs text-slate-900 focus:outline-none focus:border-teal-600"
                              />
                            ) : (
                              <span className="text-xs text-slate-600">{row.remarks || '—'}</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Resident Personal Attendance History */}
          {isResident && (rosterData?.personalHistory?.length ?? 0) > 0 && (
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200">
                <h2 className="text-base font-semibold text-slate-900">
                  Recent Personal Roll-Call History
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-6">Date</th>
                      <th className="py-2.5 px-4">Session</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4">Recorded By</th>
                      <th className="py-2.5 px-6">Remarks</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {rosterData!.personalHistory.map((item) => (
                      <tr key={item.id}>
                        <td className="py-3 px-6 font-mono text-xs text-slate-900 tabular-nums">
                          {item.attendanceDate}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">
                          {formatEnumLabel(item.session)}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          <span
                            className={
                              item.status === 'present'
                                ? 'text-emerald-700'
                                : item.status === 'absent'
                                  ? 'text-rose-700'
                                  : item.status === 'late'
                                    ? 'text-amber-700'
                                    : 'text-teal-700'
                            }
                          >
                            {formatEnumLabel(item.status)}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-500">
                          {item.recordedByEmail || 'Warden'}
                        </td>
                        <td className="py-3 px-6 text-xs text-slate-600">{item.remarks || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 2: ENTRY / EXIT GATE MOVEMENT REGISTER                          */}
      {/* =================================================================== */}
      {tab === 'movements' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All Movements' },
                  { id: 'out', label: `Currently Out (${currentlyOutCount})` },
                  { id: 'overdue', label: `Overdue (${overdueCount})` },
                  { id: 'returned', label: 'Returned' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setMovementFilter(f.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                    movementFilter === f.id
                      ? 'bg-teal-50 text-teal-800 border border-teal-200'
                      : 'text-slate-600 hover:bg-slate-50 border border-transparent'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500">
              Verified hostel residents only (no overnight guest tracking)
            </p>
          </div>

          {filteredMovements.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No gate movement logs match this filter</p>
              <p className="mt-1 text-xs text-slate-500">
                Departures and returns recorded at the hostel gate appear here in real time.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Resident</th>
                    <th className="py-3 px-4">Destination & Purpose</th>
                    <th className="py-3 px-4">Departed</th>
                    <th className="py-3 px-4">Expected / Returned</th>
                    <th className="py-3 px-4">Status</th>
                    {canManageMovements && <th className="py-3 px-6 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredMovements.map((mov) => (
                    <tr key={mov.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6">
                        <p className="font-medium text-slate-900">{mov.residentName}</p>
                        <p className="text-xs text-slate-500 font-mono">
                          {mov.residentCode}
                          {mov.roomNumber ? ` · Rm ${mov.roomNumber}` : ''}
                          {mov.leaveCode ? ` · ${mov.leaveCode}` : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="text-xs font-medium text-slate-900">{mov.destination}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{mov.purpose}</p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {formatDateTime(mov.departedAt)}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs tabular-nums whitespace-nowrap">
                        <div className={mov.isOverdue ? 'text-rose-700 font-semibold' : 'text-slate-700'}>
                          Exp: {formatDateTime(mov.expectedReturnAt)}
                        </div>
                        {mov.returnedAt && (
                          <div className="text-emerald-700 mt-0.5">
                            In: {formatDateTime(mov.returnedAt)}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-semibold whitespace-nowrap">
                        {mov.isOverdue ? (
                          <span className="text-rose-700">Out · Overdue</span>
                        ) : mov.status === 'out' ? (
                          <span className="text-amber-700">Currently Out</span>
                        ) : (
                          <span className="text-emerald-700">Returned</span>
                        )}
                      </td>
                      {canManageMovements && (
                        <td className="py-3.5 px-6 text-right whitespace-nowrap">
                          {mov.status === 'out' ? (
                            <button
                              type="button"
                              disabled={returningMovementId === mov.id}
                              onClick={() => handleLogReturn(mov.id)}
                              className="h-8 px-3 rounded-md bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              <LogIn className="w-3.5 h-3.5" />
                              <span>
                                {returningMovementId === mov.id ? 'Logging...' : 'Log Return'}
                              </span>
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">Closed</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* TAB 3: TEMPORARY LEAVE REQUESTS & APPROVALS                         */}
      {/* =================================================================== */}
      {tab === 'leaves' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(['all', 'pending', 'approved', 'rejected', 'cancelled', 'completed'] as const).map(
                (st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setLeaveStatusFilter(st)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
                      leaveStatusFilter === st
                        ? 'bg-teal-50 text-teal-800 border border-teal-200'
                        : 'text-slate-600 hover:bg-slate-50 border border-transparent'
                    }`}
                  >
                    {st === 'all' ? 'All Leaves' : formatEnumLabel(st)}
                  </button>
                )
              )}
            </div>
            <p className="text-xs text-slate-500">
              Leave notifications route solely to residents & branch staff (never Guardians)
            </p>
          </div>

          {filteredLeaves.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No leave requests found</p>
              <p className="mt-1 text-xs text-slate-500">
                Residents can submit temporary leave requests for warden or manager review.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Leave & Resident</th>
                    <th className="py-3 px-4">Window</th>
                    <th className="py-3 px-4">Destination & Reason</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredLeaves.map((leave) => (
                    <tr key={leave.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6">
                        <p className="font-medium text-slate-900">{leave.residentName}</p>
                        <p className="text-xs text-slate-500 font-mono">
                          {leave.leaveCode} · {formatEnumLabel(leave.leaveType)}
                          {leave.roomNumber ? ` · Rm ${leave.roomNumber}` : ''}
                        </p>
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {leave.startDate} → {leave.endDate}
                      </td>
                      <td className="py-3.5 px-4">
                        <p className="text-xs font-medium text-slate-900">{leave.destination}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{leave.reason}</p>
                        {leave.reviewNotes && (
                          <p className="text-xs text-slate-400 mt-0.5">
                            Note: {leave.reviewNotes}
                          </p>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-semibold whitespace-nowrap">
                        <span
                          className={
                            leave.status === 'approved' || leave.status === 'completed'
                              ? 'text-emerald-700'
                              : leave.status === 'rejected'
                                ? 'text-rose-700'
                                : leave.status === 'pending'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                          }
                        >
                          {formatEnumLabel(leave.status)}
                        </span>
                      </td>
                      <td className="py-3.5 px-6 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {canApproveLeaves && leave.status === 'pending' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewingLeave(leave);
                                  setReviewDecision('approved');
                                  setReviewNotes('');
                                }}
                                className="h-8 px-2.5 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewingLeave(leave);
                                  setReviewDecision('rejected');
                                  setReviewNotes('');
                                }}
                                className="h-8 px-2.5 rounded-md border border-rose-300 text-rose-700 hover:bg-rose-50 text-xs font-medium cursor-pointer"
                              >
                                Reject
                              </button>
                            </>
                          )}
                          {canApproveLeaves && leave.status === 'approved' && (
                            <button
                              type="button"
                              onClick={() => {
                                setReviewingLeave(leave);
                                setReviewDecision('completed');
                                setReviewNotes('Resident returned from leave');
                              }}
                              className="h-8 px-2.5 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                            >
                              Complete
                            </button>
                          )}
                          {isResident &&
                            leave.status === 'pending' &&
                            leave.residentUserId === currentUserId && (
                              <button
                                type="button"
                                onClick={() => handleResidentCancelLeave(leave.id)}
                                className="h-8 px-2.5 rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 text-xs font-medium cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                          {leave.status !== 'pending' &&
                            !(canApproveLeaves && leave.status === 'approved') && (
                              <span className="text-xs text-slate-400">
                                {leave.reviewedByEmail ? `By ${leave.reviewedByEmail}` : 'Closed'}
                              </span>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 1: LOG GATE DEPARTURE                                         */}
      {/* =================================================================== */}
      {showDepartModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Log Resident Gate Departure</h3>
              <button
                type="button"
                onClick={() => setShowDepartModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitDeparture} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Active / Notice Resident
                </label>
                <select
                  required
                  value={departResidentUserId}
                  onChange={(e) => {
                    setDepartResidentUserId(e.target.value);
                    setDepartLeaveId('');
                  }}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                >
                  <option value="">Select resident...</option>
                  {eligibleResidents.map((r) => (
                    <option
                      key={r.userId}
                      value={r.userId}
                      disabled={openMovementResidentIds.has(r.userId)}
                    >
                      {r.fullName} ({r.residentCode})
                      {openMovementResidentIds.has(r.userId) ? ' — Already Out' : ''}
                    </option>
                  ))}
                </select>
              </div>

              {approvedLeavesForSelectedResident.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Link Approved Leave (Optional)
                  </label>
                  <select
                    value={departLeaveId}
                    onChange={(e) => handleSelectDepartLeave(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                  >
                    <option value="">No leave link (regular day pass / outing)</option>
                    {approvedLeavesForSelectedResident.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.leaveCode} · {l.destination} ({l.startDate} to {l.endDate})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Destination
                </label>
                <input
                  type="text"
                  required
                  value={departDestination}
                  onChange={(e) => setDepartDestination(e.target.value)}
                  placeholder="e.g., Pulchowk Campus, Family Home Pokhara"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Purpose</label>
                <input
                  type="text"
                  required
                  value={departPurpose}
                  onChange={(e) => setDepartPurpose(e.target.value)}
                  placeholder="e.g., Evening lab class, Approved home visit"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Expected Return Date & Time
                </label>
                <input
                  type="datetime-local"
                  required
                  value={departExpectedReturn}
                  onChange={(e) => setDepartExpectedReturn(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Gate Notes (Optional)
                </label>
                <input
                  type="text"
                  value={departNotes}
                  onChange={(e) => setDepartNotes(e.target.value)}
                  placeholder="Guard desk remarks..."
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowDepartModal(false)}
                  className="h-9 px-4 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingDepart}
                  className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submittingDepart ? 'Logging Exit...' : 'Confirm Departure'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 2: SUBMIT TEMPORARY LEAVE REQUEST                             */}
      {/* =================================================================== */}
      {showLeaveModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Submit Temporary Leave Request</h3>
              <button
                type="button"
                onClick={() => setShowLeaveModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitLeave} className="p-6 space-y-4">
              {!isResident && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Resident</label>
                  <select
                    required
                    value={leaveResidentUserId}
                    onChange={(e) => setLeaveResidentUserId(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                  >
                    <option value="">Select resident...</option>
                    {eligibleResidents.map((r) => (
                      <option key={r.userId} value={r.userId}>
                        {r.fullName} ({r.residentCode})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Leave Type</label>
                <select
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value as LeaveType)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                >
                  {LEAVE_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Start Date
                  </label>
                  <input
                    type="date"
                    required
                    value={leaveStartDate}
                    onChange={(e) => setLeaveStartDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono text-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    End Date
                  </label>
                  <input
                    type="date"
                    required
                    value={leaveEndDate}
                    onChange={(e) => setLeaveEndDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono text-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Destination</label>
                <input
                  type="text"
                  required
                  value={leaveDestination}
                  onChange={(e) => setLeaveDestination(e.target.value)}
                  placeholder="e.g., Chitwan Home"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Reason</label>
                <textarea
                  required
                  rows={3}
                  value={leaveReason}
                  onChange={(e) => setLeaveReason(e.target.value)}
                  placeholder="Explain reason for temporary absence..."
                  className="w-full p-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowLeaveModal(false)}
                  className="h-9 px-4 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingLeave}
                  className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submittingLeave ? 'Submitting...' : 'Submit Leave'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =================================================================== */}
      {/* MODAL 3: STAFF LEAVE REVIEW DECISION                                */}
      {/* =================================================================== */}
      {reviewingLeave && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Review Leave · {reviewingLeave.leaveCode}
              </h3>
              <button
                type="button"
                onClick={() => setReviewingLeave(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSubmitLeaveDecision} className="p-6 space-y-4">
              <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                <p>
                  <span className="font-medium text-slate-900">{reviewingLeave.residentName}</span>{' '}
                  ({reviewingLeave.residentCode})
                </p>
                <p className="font-mono">
                  {reviewingLeave.startDate} → {reviewingLeave.endDate} · {reviewingLeave.destination}
                </p>
                <p>{reviewingLeave.reason}</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Decision</label>
                <select
                  value={reviewDecision}
                  onChange={(e) =>
                    setReviewDecision(e.target.value as 'approved' | 'rejected' | 'completed')
                  }
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                >
                  {reviewingLeave.status === 'pending' && (
                    <>
                      <option value="approved">Approve Leave Request</option>
                      <option value="rejected">Reject Leave Request</option>
                    </>
                  )}
                  {reviewingLeave.status === 'approved' && (
                    <option value="completed">Mark Leave Completed (Returned)</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Review Notes (Optional — visible only to resident & staff)
                </label>
                <input
                  type="text"
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Approval instructions or remarks..."
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm text-slate-900"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setReviewingLeave(null)}
                  className="h-9 px-4 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingDecision}
                  className={`h-9 px-4 rounded-lg text-white text-xs font-medium cursor-pointer disabled:opacity-60 ${
                    reviewDecision === 'rejected'
                      ? 'bg-rose-700 hover:bg-rose-800'
                      : 'bg-teal-700 hover:bg-teal-800'
                  }`}
                >
                  {submittingDecision ? 'Saving...' : `Confirm ${formatEnumLabel(reviewDecision)}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
