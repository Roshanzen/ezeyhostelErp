import { useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  DoorOpen,
  FileCheck2,
  Plus,
  Search,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type AccommodationCategoryRecord,
  type AdmissionApplicationRecord,
  type AvailabilityResponse,
  type BranchRecord,
  type GuardianLinkRecord,
  type LifecycleEventRecord,
  type OrganizationRecord,
  type ResidentProfileRecord,
  type SecureFileRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface AdmissionsLifecycleSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  categories: AccommodationCategoryRecord[];
  availability: AvailabilityResponse | null;
  files: SecureFileRecord[];
  admissions: AdmissionApplicationRecord[];
  residents: ResidentProfileRecord[];
  guardianLinks: GuardianLinkRecord[];
  lifecycleEvents: LifecycleEventRecord[];
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type SubTab = 'applications' | 'residents' | 'guardians' | 'timeline';

function formatShortDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function parseMoneyToCents(raw: string): bigint | null {
  const cleaned = raw.trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const [whole, frac = ''] = cleaned.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'));
}

function formatCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

function admissionStatusText(status: AdmissionApplicationRecord['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'submitted':
      return { label: 'Submitted', className: 'text-slate-700' };
    case 'under_review':
      return { label: 'Under Review', className: 'text-amber-700' };
    case 'approved':
      return { label: 'Approved', className: 'text-teal-700' };
    case 'checked_in':
      return { label: 'Checked In', className: 'text-emerald-700' };
    case 'rejected':
      return { label: 'Rejected', className: 'text-rose-700' };
    case 'withdrawn':
      return { label: 'Withdrawn', className: 'text-slate-500' };
    case 'checked_out':
      return { label: 'Checked Out', className: 'text-slate-600' };
  }
}

function residentStatusText(status: ResidentProfileRecord['status']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'active':
      return { label: 'Active Stay', className: 'text-emerald-700' };
    case 'notice_period':
      return { label: 'Notice Period', className: 'text-amber-700' };
    case 'onboarding':
      return { label: 'Onboarding', className: 'text-teal-700' };
    case 'checked_out':
      return { label: 'Checked Out', className: 'text-slate-500' };
  }
}

export function AdmissionsLifecycleSection({
  activeOrg,
  branches,
  categories,
  availability,
  files,
  admissions,
  residents,
  guardianLinks,
  lifecycleEvents,
  effectiveRole,
  loading,
  onRefresh,
}: AdmissionsLifecycleSectionProps) {
  const [subTab, setSubTab] = useState<SubTab>('applications');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Slide-over drawer states
  const [newAdmissionOpen, setNewAdmissionOpen] = useState(false);
  const [checkInTarget, setCheckInTarget] = useState<AdmissionApplicationRecord | null>(null);
  const [transferTarget, setTransferTarget] = useState<ResidentProfileRecord | null>(null);
  const [noticeTarget, setNoticeTarget] = useState<ResidentProfileRecord | null>(null);
  const [checkOutTarget, setCheckOutTarget] = useState<ResidentProfileRecord | null>(null);
  const [linkGuardianOpen, setLinkGuardianOpen] = useState(false);

  // New Admission Form State
  const [admBranchId, setAdmBranchId] = useState('');
  const [admName, setAdmName] = useState('');
  const [admEmail, setAdmEmail] = useState('');
  const [admPhone, setAdmPhone] = useState('');
  const [admGender, setAdmGender] = useState<'male' | 'female' | 'other' | 'unspecified'>(
    'unspecified'
  );
  const [admInstitution, setAdmInstitution] = useState('');
  const [admEmergencyName, setAdmEmergencyName] = useState('');
  const [admEmergencyPhone, setAdmEmergencyPhone] = useState('');
  const [admCategoryId, setAdmCategoryId] = useState('');
  const [admMoveInDate, setAdmMoveInDate] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [admMonthlyRent, setAdmMonthlyRent] = useState('12000.00');
  const [admDeposit, setAdmDeposit] = useState('10000.00');
  const [admFee, setAdmFee] = useState('1000.00');
  const [admCurrency, setAdmCurrency] = useState('NPR');
  const [admKycDocType, setAdmKycDocType] = useState('Citizenship / National ID');
  const [admKycDocRef, setAdmKycDocRef] = useState('');
  const [admKycFileId, setAdmKycFileId] = useState('');
  const [admNotes, setAdmNotes] = useState('');

  // Check-In Form State
  const [checkInBedId, setCheckInBedId] = useState('');
  const [checkInOverrideKyc, setCheckInOverrideKyc] = useState(false);
  const [checkInNotes, setCheckInNotes] = useState('');

  // Transfer Form State
  const [transferBedId, setTransferBedId] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferRentOverride, setTransferRentOverride] = useState('');

  // Notice Form State
  const [noticeExpectedDate, setNoticeExpectedDate] = useState('');
  const [noticeNotes, setNoticeNotes] = useState('');

  // Check-Out Form State
  const [checkOutDeduction, setCheckOutDeduction] = useState('0.00');
  const [checkOutBedStatus, setCheckOutBedStatus] = useState<'available' | 'maintenance'>(
    'available'
  );
  const [checkOutNotes, setCheckOutNotes] = useState('');

  // Link Guardian Form State
  const [guardianResidentProfileId, setGuardianResidentProfileId] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [guardianEmail, setGuardianEmail] = useState('');
  const [guardianPhone, setGuardianPhone] = useState('');
  const [guardianRelationship, setGuardianRelationship] = useState('Father');
  const [guardianPrimary, setGuardianPrimary] = useState(true);
  const [guardianNotes, setGuardianNotes] = useState('');

  const canManageAdmissions = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'admission:manage')
  );
  const canManageResidents = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'resident:manage')
  );
  const canManageGuardians = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'guardian_link:manage')
  );
  const canOverrideKyc =
    effectiveRole === 'platform_super_admin' ||
    effectiveRole === 'organization_owner' ||
    effectiveRole === 'manager';

  const activeBranches = useMemo(
    () => branches.filter((b) => b.status === 'active'),
    [branches]
  );

  const availableBeds = availability?.availableBeds ?? [];

  const filteredAdmissions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return admissions.filter((a) => {
      if (branchFilter !== 'all' && a.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        a.applicantName.toLowerCase().includes(q) ||
        a.applicantEmail.toLowerCase().includes(q) ||
        a.applicationCode.toLowerCase().includes(q)
      );
    });
  }, [admissions, branchFilter, searchQuery]);

  const filteredResidents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return residents.filter((r) => {
      if (branchFilter !== 'all' && r.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        r.fullName.toLowerCase().includes(q) ||
        r.email.toLowerCase().includes(q) ||
        r.residentCode.toLowerCase().includes(q)
      );
    });
  }, [residents, branchFilter, searchQuery]);

  const filteredGuardianLinks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return guardianLinks.filter((l) => {
      if (branchFilter !== 'all' && l.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        l.residentName.toLowerCase().includes(q) ||
        l.guardianName.toLowerCase().includes(q) ||
        l.guardianEmail.toLowerCase().includes(q)
      );
    });
  }, [guardianLinks, branchFilter, searchQuery]);

  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return lifecycleEvents.filter((e) => {
      if (branchFilter !== 'all' && e.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        e.summary.toLowerCase().includes(q) ||
        e.eventType.toLowerCase().includes(q) ||
        (e.actorEmail || '').toLowerCase().includes(q)
      );
    });
  }, [lifecycleEvents, branchFilter, searchQuery]);

  // Summary KPIs
  const pendingReviewCount = admissions.filter(
    (a) => a.status === 'submitted' || a.status === 'under_review'
  ).length;
  const approvedReadyCount = admissions.filter((a) => a.status === 'approved').length;
  const activeResidentCount = residents.filter((r) => r.status === 'active').length;
  const noticeResidentCount = residents.filter((r) => r.status === 'notice_period').length;
  const activeGuardianLinksCount = guardianLinks.filter((g) => g.status === 'active').length;

  const checkInBranchBeds = useMemo(() => {
    if (!checkInTarget) return [];
    return availableBeds.filter((b) => b.branchId === checkInTarget.branchId);
  }, [availableBeds, checkInTarget]);

  const transferCandidateBeds = useMemo(() => {
    if (!transferTarget) return [];
    return availableBeds.filter((b) => b.bedId !== transferTarget.activeBed?.bedId);
  }, [availableBeds, transferTarget]);

  const liveDepositRefund = useMemo(() => {
    if (!checkOutTarget) return null;
    const heldCents = parseMoneyToCents(checkOutTarget.securityDepositHeld);
    const dedCents = parseMoneyToCents(checkOutDeduction || '0.00');
    if (heldCents === null || dedCents === null) return { error: 'Enter valid decimal amount' };
    if (dedCents > heldCents) return { error: 'Deduction exceeds held deposit' };
    return { refund: formatCents(heldCents - dedCents) };
  }, [checkOutTarget, checkOutDeduction]);

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-base font-medium text-slate-900">Select an organization first</p>
        <p className="mt-1 text-sm text-slate-500">
          Onboard or choose an active hostel organization to manage admissions and resident stays.
        </p>
      </div>
    );
  }

  const handleCategoryChange = (categoryId: string) => {
    setAdmCategoryId(categoryId);
    const cat = categories.find((c) => c.id === categoryId);
    if (cat) {
      setAdmMonthlyRent(cat.monthlyRent);
      setAdmDeposit(cat.securityDeposit);
      setAdmFee(cat.admissionFee);
      setAdmCurrency(cat.currency);
    }
  };

  const handleCreateAdmission = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/admissions`, {
        method: 'POST',
        body: {
          branchId: admBranchId || activeBranches[0]?.id,
          applicantName: admName,
          applicantEmail: admEmail,
          applicantPhone: admPhone || null,
          gender: admGender,
          institutionOrEmployer: admInstitution || null,
          emergencyContactName: admEmergencyName,
          emergencyContactPhone: admEmergencyPhone,
          preferredCategoryId: admCategoryId || null,
          plannedMoveInDate: admMoveInDate,
          agreedMonthlyRent: admMonthlyRent,
          securityDeposit: admDeposit,
          admissionFee: admFee,
          currency: admCurrency,
          kycDocumentType: admKycDocType || null,
          kycDocumentRef: admKycDocRef || null,
          kycFileId: admKycFileId || null,
          reviewNotes: admNotes || null,
        },
      });
      setSuccessMsg(`Admission application submitted for ${admName}.`);
      setNewAdmissionOpen(false);
      setAdmName('');
      setAdmEmail('');
      setAdmPhone('');
      setAdmInstitution('');
      setAdmEmergencyName('');
      setAdmEmergencyPhone('');
      setAdmKycDocRef('');
      setAdmKycFileId('');
      setAdmNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to submit application.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateAdmission = async (
    admissionId: string,
    payload: {
      status?: AdmissionApplicationRecord['status'];
      kycStatus?: AdmissionApplicationRecord['kycStatus'];
    },
    feedback: string
  ) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/admissions/${admissionId}`, {
        method: 'PATCH',
        body: payload,
      });
      setSuccessMsg(feedback);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update application.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkInTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/admissions/${checkInTarget.id}/check-in`, {
        method: 'POST',
        body: {
          bedId: checkInBedId,
          overrideKycCheck: checkInOverrideKyc,
          notes: checkInNotes || null,
        },
      });
      setSuccessMsg(
        `${checkInTarget.applicantName} checked in and bed allocation locked atomically.`
      );
      setCheckInTarget(null);
      setCheckInBedId('');
      setCheckInOverrideKyc(false);
      setCheckInNotes('');
      setSubTab('residents');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Check-in failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!transferTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/residents/${transferTarget.id}/transfer`, {
        method: 'POST',
        body: {
          targetBedId: transferBedId,
          reason: transferReason,
          monthlyRentOverride: transferRentOverride.trim() || null,
        },
      });
      setSuccessMsg(`Bed transfer completed for ${transferTarget.fullName}.`);
      setTransferTarget(null);
      setTransferBedId('');
      setTransferReason('');
      setTransferRentOverride('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Bed transfer failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!noticeTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/residents/${noticeTarget.id}/notice`, {
        method: 'POST',
        body: {
          expectedCheckOutDate: noticeExpectedDate,
          notes: noticeNotes || null,
        },
      });
      setSuccessMsg(`Move-out notice recorded for ${noticeTarget.fullName}.`);
      setNoticeTarget(null);
      setNoticeExpectedDate('');
      setNoticeNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to record notice.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmCheckOut = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkOutTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/residents/${checkOutTarget.id}/check-out`, {
        method: 'POST',
        body: {
          manualDeductionAmount: checkOutDeduction || '0.00',
          postCheckOutBedStatus: checkOutBedStatus,
          checkOutNotes,
        },
      });
      setSuccessMsg(
        `${checkOutTarget.fullName} checked out and bed allocation released cleanly.`
      );
      setCheckOutTarget(null);
      setCheckOutDeduction('0.00');
      setCheckOutBedStatus('available');
      setCheckOutNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Check-out failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateGuardianLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/guardian-links`, {
        method: 'POST',
        body: {
          residentProfileId: guardianResidentProfileId,
          guardianName,
          guardianEmail,
          guardianPhone: guardianPhone || null,
          relationshipType: guardianRelationship,
          isPrimary: guardianPrimary,
          notes: guardianNotes || null,
        },
      });
      setSuccessMsg(`Linked guardian ${guardianName} (${guardianRelationship}).`);
      setLinkGuardianOpen(false);
      setGuardianName('');
      setGuardianEmail('');
      setGuardianPhone('');
      setGuardianNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to link guardian.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevokeGuardianLink = async (linkId: string, guardianLabel: string) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/guardian-links/${linkId}/revoke`, { method: 'POST' });
      setSuccessMsg(`Revoked guardian access for ${guardianLabel}.`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to revoke guardian link.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
        {[
          { label: 'Pending Review', value: pendingReviewCount, tone: 'text-amber-700' },
          { label: 'Ready for Check-In', value: approvedReadyCount, tone: 'text-teal-700' },
          { label: 'Active Residents', value: activeResidentCount, tone: 'text-emerald-700' },
          { label: 'Notice Period', value: noticeResidentCount, tone: 'text-amber-700' },
          { label: 'Linked Guardians', value: activeGuardianLinksCount, tone: 'text-slate-900' },
        ].map((stat) => (
          <div
            key={stat.label}
            className="bg-white border border-slate-200 rounded-lg px-4 py-3.5"
          >
            <p className="text-xs font-medium text-slate-500">{stat.label}</p>
            <p className={`mt-1.5 text-2xl font-semibold font-mono tabular-nums ${stat.tone}`}>
              {loading ? '—' : stat.value}
            </p>
          </div>
        ))}
      </div>

      {errorMsg && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {successMsg && (
        <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-Navigation & Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              { id: 'applications', label: `Applications (${admissions.length})` },
              { id: 'residents', label: `Residents (${residents.length})` },
              { id: 'guardians', label: `Guardian Links (${guardianLinks.length})` },
              { id: 'timeline', label: 'Lifecycle Timeline' },
            ] as Array<{ id: SubTab; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, email, code..."
              className="h-9 pl-9 pr-3 w-52 rounded-md border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-teal-600"
            />
          </div>

          <select
            value={branchFilter}
            onChange={(e) => setBranchFilter(e.target.value)}
            className="h-9 px-3 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 focus:outline-none focus:border-teal-600"
          >
            <option value="all">All Authorized Branches</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.code})
              </option>
            ))}
          </select>

          {subTab === 'applications' && canManageAdmissions && (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setAdmBranchId(activeBranches[0]?.id ?? '');
                setNewAdmissionOpen(true);
              }}
              className="h-9 px-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Admission</span>
            </button>
          )}

          {subTab === 'guardians' && canManageGuardians && (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setGuardianResidentProfileId(residents[0]?.id ?? '');
                setLinkGuardianOpen(true);
              }}
              className="h-9 px-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>Link Guardian</span>
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: ADMISSION APPLICATIONS */}
      {subTab === 'applications' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Admission Pipeline</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Intake applications, KYC verification against private vault files, approval, and atomic bed check-in
              </p>
            </div>
          </div>

          {filteredAdmissions.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No admission applications found</p>
              <p className="mt-1 text-xs text-slate-500">
                Submit a new resident admission application to begin onboarding and KYC review.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Application / Applicant</th>
                    <th className="py-3 px-4">Branch & Move-In</th>
                    <th className="py-3 px-4">Agreed Terms</th>
                    <th className="py-3 px-4">KYC Status</th>
                    <th className="py-3 px-4">Stage</th>
                    {canManageAdmissions && <th className="py-3 px-6 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredAdmissions.map((app) => {
                    const st = admissionStatusText(app.status);
                    return (
                      <tr key={app.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-6">
                          <div className="font-mono text-xs text-slate-500">
                            {app.applicationCode}
                          </div>
                          <div className="font-medium text-slate-900">{app.applicantName}</div>
                          <div className="text-xs text-slate-500">{app.applicantEmail}</div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          <div className="font-medium text-slate-800">{app.branchName}</div>
                          <div className="mt-0.5 font-mono tabular-nums text-slate-500">
                            Move-in {app.plannedMoveInDate}
                          </div>
                          {app.preferredCategoryName && (
                            <div className="text-slate-500">{app.preferredCategoryName}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-800">
                          <div>
                            {app.currency} {app.agreedMonthlyRent}/mo
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            Dep: {app.currency} {app.securityDeposit}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          <div
                            className={`font-medium ${
                              app.kycStatus === 'verified'
                                ? 'text-emerald-700'
                                : app.kycStatus === 'rejected'
                                  ? 'text-rose-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {app.kycStatus === 'verified'
                              ? 'Verified'
                              : app.kycStatus === 'rejected'
                                ? 'Rejected'
                                : 'Pending'}
                          </div>
                          {app.kycDocumentType && (
                            <div className="text-slate-500 truncate max-w-[160px]">
                              {app.kycDocumentType}
                            </div>
                          )}
                          {app.kycFileName && (
                            <div className="text-teal-700 truncate max-w-[160px]">
                              Vault: {app.kycFileName}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                          <span className={st.className}>{st.label}</span>
                        </td>
                        {canManageAdmissions && (
                          <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-2">
                            {app.kycStatus !== 'verified' &&
                              app.status !== 'checked_in' &&
                              app.status !== 'checked_out' &&
                              app.status !== 'rejected' && (
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() =>
                                    handleUpdateAdmission(
                                      app.id,
                                      { kycStatus: 'verified' },
                                      `KYC verified for ${app.applicantName}.`
                                    )
                                  }
                                  className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                                >
                                  Verify KYC
                                </button>
                              )}

                            {(app.status === 'submitted' || app.status === 'under_review') && (
                              <>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() =>
                                    handleUpdateAdmission(
                                      app.id,
                                      { status: 'approved' },
                                      `Approved application ${app.applicationCode}.`
                                    )
                                  }
                                  className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() =>
                                    handleUpdateAdmission(
                                      app.id,
                                      { status: 'rejected' },
                                      `Rejected application ${app.applicationCode}.`
                                    )
                                  }
                                  className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
                                >
                                  Reject
                                </button>
                              </>
                            )}

                            {app.status === 'approved' && (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => {
                                  const branchBeds = availableBeds.filter(
                                    (b) => b.branchId === app.branchId
                                  );
                                  setErrorMsg(null);
                                  setCheckInTarget(app);
                                  setCheckInBedId(branchBeds[0]?.bedId ?? '');
                                  setCheckInOverrideKyc(false);
                                  setCheckInNotes('');
                                }}
                                className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                              >
                                <UserCheck className="w-3.5 h-3.5" />
                                <span>Check In</span>
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: RESIDENTS ROSTER */}
      {subTab === 'residents' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Resident Directory & Stays</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Active stays, assigned beds, deadlock-safe room transfers, notice tracking, and manual deposit check-out
            </p>
          </div>

          {filteredResidents.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No residents onboarded yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Approve an admission application and complete check-in to activate a resident stay.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Resident</th>
                    <th className="py-3 px-4">Accommodation</th>
                    <th className="py-3 px-4">Rent & Deposit</th>
                    <th className="py-3 px-4">Guardians</th>
                    <th className="py-3 px-4">Stay Status</th>
                    {canManageResidents && <th className="py-3 px-6 text-right">Lifecycle Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredResidents.map((res) => {
                    const st = residentStatusText(res.status);
                    return (
                      <tr key={res.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-6">
                          <div className="font-mono text-xs text-slate-500">{res.residentCode}</div>
                          <div className="font-medium text-slate-900">{res.fullName}</div>
                          <div className="text-xs text-slate-500">{res.email}</div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          <div className="font-medium text-slate-800">{res.branchName}</div>
                          {res.activeBed ? (
                            <div className="mt-0.5 font-mono text-slate-700">
                              {res.activeBed.buildingCode} · Rm {res.activeBed.roomNumber} · Bed{' '}
                              {res.activeBed.bedCode}
                            </div>
                          ) : (
                            <div className="mt-0.5 text-slate-400">No active bed</div>
                          )}
                          <div className="text-slate-400 mt-0.5">
                            In: {formatShortDate(res.checkInDate)}
                            {res.expectedCheckOutDate
                              ? ` · Notice Out: ${res.expectedCheckOutDate}`
                              : ''}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-xs tabular-nums text-slate-800">
                          <div>
                            {res.currency} {res.agreedMonthlyRent}/mo
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            Held: {res.currency} {res.securityDepositHeld}
                          </div>
                          {res.depositRefundedAmount !== null && (
                            <div className="text-emerald-700 mt-0.5">
                              Refunded: {res.currency} {res.depositRefundedAmount}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          {res.guardians.length === 0 ? (
                            <span className="text-slate-400">None linked</span>
                          ) : (
                            res.guardians.map((g) => (
                              <div key={g.linkId} className="truncate max-w-[170px]">
                                <span className="font-medium text-slate-800">{g.guardianName}</span>{' '}
                                <span className="text-slate-500">({g.relationshipType})</span>
                              </div>
                            ))
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                          <span className={st.className}>{st.label}</span>
                        </td>
                        {canManageResidents && (
                          <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                            {(res.status === 'active' || res.status === 'notice_period') && (
                              <>
                                {res.activeBed && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setErrorMsg(null);
                                      setTransferTarget(res);
                                      const nextBed = availableBeds.find(
                                        (b) => b.bedId !== res.activeBed?.bedId
                                      );
                                      setTransferBedId(nextBed?.bedId ?? '');
                                      setTransferReason('');
                                      setTransferRentOverride('');
                                    }}
                                    className="text-xs font-medium text-teal-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <ArrowRightLeft className="w-3.5 h-3.5" />
                                    <span>Transfer</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setErrorMsg(null);
                                    setNoticeTarget(res);
                                    setNoticeExpectedDate(
                                      res.expectedCheckOutDate ||
                                        new Date(Date.now() + 14 * 86400000)
                                          .toISOString()
                                          .slice(0, 10)
                                    );
                                    setNoticeNotes(res.checkOutNotes || '');
                                  }}
                                  className="text-xs font-medium text-amber-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <CalendarClock className="w-3.5 h-3.5" />
                                  <span>Notice</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setErrorMsg(null);
                                    setCheckOutTarget(res);
                                    setCheckOutDeduction('0.00');
                                    setCheckOutBedStatus('available');
                                    setCheckOutNotes('');
                                  }}
                                  className="text-xs font-medium text-rose-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <DoorOpen className="w-3.5 h-3.5" />
                                  <span>Check Out</span>
                                </button>
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: GUARDIAN LINKS */}
      {subTab === 'guardians' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Verified Resident–Guardian Relationships
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Guardians can only access the bounded Guardian Portal for their explicitly linked active residents
            </p>
          </div>

          {filteredGuardianLinks.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No guardian links configured</p>
              <p className="mt-1 text-xs text-slate-500">
                Link a parent or sponsor to an active resident to enable bounded stay and billing updates.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Resident</th>
                    <th className="py-3 px-4">Guardian</th>
                    <th className="py-3 px-4">Relationship</th>
                    <th className="py-3 px-4">Branch</th>
                    <th className="py-3 px-4">Status</th>
                    {canManageGuardians && <th className="py-3 px-6 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredGuardianLinks.map((link) => (
                    <tr key={link.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-slate-900">{link.residentName}</div>
                        <div className="text-xs text-slate-500">{link.residentEmail}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-slate-900">{link.guardianName}</div>
                        <div className="text-xs text-slate-500">{link.guardianEmail}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-700">
                        {link.relationshipType}
                        {link.isPrimary ? ' · Primary' : ''}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">{link.branchName}</td>
                      <td className="py-3.5 px-4 text-xs font-medium">
                        <span
                          className={
                            link.status === 'active' ? 'text-emerald-700' : 'text-rose-700'
                          }
                        >
                          {link.status === 'active' ? 'Active' : 'Revoked'}
                        </span>
                      </td>
                      {canManageGuardians && (
                        <td className="py-3.5 px-6 text-right">
                          {link.status === 'active' && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => handleRevokeGuardianLink(link.id, link.guardianName)}
                              className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
                            >
                              Revoke Link
                            </button>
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

      {/* TAB 4: LIFECYCLE TIMELINE */}
      {subTab === 'timeline' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Immutable Resident Lifecycle Timeline
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Chronological ledger of admissions, KYC reviews, check-ins, room transfers, notices, check-outs, and guardian links
            </p>
          </div>
          {filteredEvents.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No lifecycle events recorded yet.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="px-6 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-3 hover:bg-slate-50/60"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                      <span className="font-mono font-medium text-teal-700">{ev.eventType}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ev.branchName}</span>
                      {ev.actorEmail && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>by {ev.actorEmail}</span>
                        </>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-slate-900">{ev.summary}</p>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                    {formatDateTime(ev.createdAt)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SLIDE-OVER 1: NEW ADMISSION APPLICATION */}
      {newAdmissionOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-lg bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between sticky top-0 bg-white">
              <h3 className="text-base font-semibold text-slate-900">
                New Admission Application
              </h3>
              <button
                type="button"
                onClick={() => setNewAdmissionOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateAdmission} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    required
                    value={admBranchId}
                    onChange={(e) => setAdmBranchId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {activeBranches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Planned Move-In Date
                  </label>
                  <input
                    type="date"
                    required
                    value={admMoveInDate}
                    onChange={(e) => setAdmMoveInDate(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Applicant Full Name
                  </label>
                  <input
                    type="text"
                    required
                    value={admName}
                    onChange={(e) => setAdmName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Applicant Email
                  </label>
                  <input
                    type="email"
                    required
                    value={admEmail}
                    onChange={(e) => setAdmEmail(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={admPhone}
                    onChange={(e) => setAdmPhone(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Gender</label>
                  <select
                    value={admGender}
                    onChange={(e) =>
                      setAdmGender(
                        e.target.value as 'male' | 'female' | 'other' | 'unspecified'
                      )
                    }
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="unspecified">Unspecified</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  College / University / Employer
                </label>
                <input
                  type="text"
                  value={admInstitution}
                  onChange={(e) => setAdmInstitution(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Emergency Contact Name
                  </label>
                  <input
                    type="text"
                    required
                    value={admEmergencyName}
                    onChange={(e) => setAdmEmergencyName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Emergency Contact Phone
                  </label>
                  <input
                    type="text"
                    required
                    value={admEmergencyPhone}
                    onChange={(e) => setAdmEmergencyPhone(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Preferred Accommodation Category (Auto-fills Pricing)
                </label>
                <select
                  value={admCategoryId}
                  onChange={(e) => handleCategoryChange(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="">Custom Pricing</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.currency} {c.monthlyRent}/mo)
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Monthly Rent ({admCurrency})
                  </label>
                  <input
                    type="text"
                    required
                    value={admMonthlyRent}
                    onChange={(e) => setAdmMonthlyRent(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Security Deposit
                  </label>
                  <input
                    type="text"
                    required
                    value={admDeposit}
                    onChange={(e) => setAdmDeposit(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Admission Fee
                  </label>
                  <input
                    type="text"
                    required
                    value={admFee}
                    onChange={(e) => setAdmFee(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200 space-y-3">
                <p className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                  <FileCheck2 className="w-3.5 h-3.5 text-teal-700" />
                  <span>KYC Identity Record (Private Vault)</span>
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      ID Document Type
                    </label>
                    <input
                      type="text"
                      value={admKycDocType}
                      onChange={(e) => setAdmKycDocType(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Document Ref / Last 4
                    </label>
                    <input
                      type="text"
                      value={admKycDocRef}
                      onChange={(e) => setAdmKycDocRef(e.target.value)}
                      placeholder="e.g. ****-4821"
                      className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Attach Private Vault KYC Document (Optional)
                  </label>
                  <select
                    value={admKycFileId}
                    onChange={(e) => setAdmKycFileId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="">Attach later</option>
                    {files.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.originalName} ({f.category})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Admission Notes
                </label>
                <textarea
                  rows={2}
                  value={admNotes}
                  onChange={(e) => setAdmNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setNewAdmissionOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Submitting...' : 'Submit Application'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 2: ATOMIC CHECK-IN */}
      {checkInTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Atomic Resident Check-In
              </h3>
              <button
                type="button"
                onClick={() => setCheckInTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmCheckIn} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">
                  {checkInTarget.applicantName} ({checkInTarget.applicationCode})
                </div>
                <div className="text-slate-600">Branch: {checkInTarget.branchName}</div>
                <div className="font-mono text-slate-700">
                  Agreed Rent: {checkInTarget.currency} {checkInTarget.agreedMonthlyRent}/mo ·
                  Deposit: {checkInTarget.currency} {checkInTarget.securityDeposit}
                </div>
                <div>
                  KYC Status:{' '}
                  <span
                    className={
                      checkInTarget.kycStatus === 'verified'
                        ? 'text-emerald-700 font-semibold'
                        : 'text-amber-700 font-semibold'
                    }
                  >
                    {checkInTarget.kycStatus}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Assign Available Bed (Branch: {checkInTarget.branchName})
                </label>
                {checkInBranchBeds.length === 0 ? (
                  <p className="text-xs text-rose-700">
                    No available beds in {checkInTarget.branchName}. Add beds in Hostel Properties
                    first.
                  </p>
                ) : (
                  <select
                    required
                    value={checkInBedId}
                    onChange={(e) => setCheckInBedId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {checkInBranchBeds.map((b) => (
                      <option key={b.bedId} value={b.bedId}>
                        {b.buildingCode} · Room {b.roomNumber} · Bed {b.bedCode} ({b.currency}{' '}
                        {b.effectiveMonthlyRent}/mo)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {checkInTarget.kycStatus !== 'verified' && canOverrideKyc && (
                <label className="flex items-start gap-2.5 text-xs text-slate-700 p-3 rounded-md bg-amber-50 border border-amber-200">
                  <input
                    type="checkbox"
                    checked={checkInOverrideKyc}
                    onChange={(e) => setCheckInOverrideKyc(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Manager/Owner override: Allow check-in while KYC is still pending (audited in
                    lifecycle ledger).
                  </span>
                </label>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Check-In Handover Notes
                </label>
                <textarea
                  rows={2}
                  value={checkInNotes}
                  onChange={(e) => setCheckInNotes(e.target.value)}
                  placeholder="Room key issued, bedding verified..."
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCheckInTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || checkInBranchBeds.length === 0}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Checking In...' : 'Confirm Check-In & Lock Bed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 3: DEADLOCK-SAFE BED TRANSFER */}
      {transferTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Transfer Resident Bed</h3>
              <button
                type="button"
                onClick={() => setTransferTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmTransfer} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">
                  {transferTarget.fullName} ({transferTarget.residentCode})
                </div>
                {transferTarget.activeBed && (
                  <div className="font-mono text-slate-700">
                    Current: {transferTarget.activeBed.buildingCode} · Rm{' '}
                    {transferTarget.activeBed.roomNumber} · Bed {transferTarget.activeBed.bedCode}
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Target Available Bed
                </label>
                {transferCandidateBeds.length === 0 ? (
                  <p className="text-xs text-rose-700">No other available beds found.</p>
                ) : (
                  <select
                    required
                    value={transferBedId}
                    onChange={(e) => setTransferBedId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {transferCandidateBeds.map((b) => (
                      <option key={b.bedId} value={b.bedId}>
                        {b.branchName} · {b.buildingCode} · Rm {b.roomNumber} · Bed {b.bedCode} (
                        {b.currency} {b.effectiveMonthlyRent}/mo)
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Optional Monthly Rent Override (blank inherits target bed rate)
                </label>
                <input
                  type="text"
                  value={transferRentOverride}
                  onChange={(e) => setTransferRentOverride(e.target.value)}
                  placeholder="e.g. 14000.00"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Transfer Reason
                </label>
                <textarea
                  required
                  minLength={3}
                  rows={2}
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder="Resident requested single room upgrade..."
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setTransferTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || transferCandidateBeds.length === 0}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Transferring...' : 'Execute Atomic Transfer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 4: RECORD MOVE-OUT NOTICE */}
      {noticeTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Record Move-Out Notice</h3>
              <button
                type="button"
                onClick={() => setNoticeTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmNotice} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <p className="text-xs text-slate-600">
                Recording notice for{' '}
                <strong className="text-slate-900">{noticeTarget.fullName}</strong> (
                {noticeTarget.residentCode}).
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Expected Check-Out Date
                </label>
                <input
                  type="date"
                  required
                  value={noticeExpectedDate}
                  onChange={(e) => setNoticeExpectedDate(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={noticeNotes}
                  onChange={(e) => setNoticeNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setNoticeTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Record Notice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 5: CHECK-OUT & MANUAL DEPOSIT SETTLEMENT */}
      {checkOutTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Resident Check-Out & Settlement
              </h3>
              <button
                type="button"
                onClick={() => setCheckOutTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleConfirmCheckOut} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">
                  {checkOutTarget.fullName} ({checkOutTarget.residentCode})
                </div>
                <div className="font-mono text-slate-700 tabular-nums">
                  Security Deposit Held: {checkOutTarget.currency}{' '}
                  {checkOutTarget.securityDepositHeld}
                </div>
                <p className="text-slate-500 pt-1">
                  Policy: No automatic late fees are applied. Any deduction must be entered manually
                  with inspection notes.
                </p>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Manual Deduction Amount ({checkOutTarget.currency})
                </label>
                <input
                  type="text"
                  required
                  value={checkOutDeduction}
                  onChange={(e) => setCheckOutDeduction(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                />
                {liveDepositRefund && (
                  <p className="mt-1.5 text-xs font-mono tabular-nums">
                    {'error' in liveDepositRefund ? (
                      <span className="text-rose-700">{liveDepositRefund.error}</span>
                    ) : (
                      <span className="text-emerald-700 font-semibold">
                        Computed Deposit Refund: {checkOutTarget.currency}{' '}
                        {liveDepositRefund.refund}
                      </span>
                    )}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Post-Check-Out Bed Status
                </label>
                <select
                  value={checkOutBedStatus}
                  onChange={(e) =>
                    setCheckOutBedStatus(e.target.value as 'available' | 'maintenance')
                  }
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="available">Available immediately</option>
                  <option value="maintenance">Maintenance / Housekeeping turnover</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Room Inspection & Check-Out Notes
                </label>
                <textarea
                  required
                  minLength={3}
                  rows={3}
                  value={checkOutNotes}
                  onChange={(e) => setCheckOutNotes(e.target.value)}
                  placeholder="Room inspected, key returned, no fixture damage..."
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCheckOutTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || Boolean(liveDepositRefund && 'error' in liveDepositRefund)}
                  className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Completing...' : 'Complete Check-Out & Release Bed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 6: LINK GUARDIAN */}
      {linkGuardianOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Link Guardian to Resident
              </h3>
              <button
                type="button"
                onClick={() => setLinkGuardianOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateGuardianLink} className="p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Resident</label>
                {residents.length === 0 ? (
                  <p className="text-xs text-rose-700">
                    Check in a resident first before linking a guardian.
                  </p>
                ) : (
                  <select
                    required
                    value={guardianResidentProfileId}
                    onChange={(e) => setGuardianResidentProfileId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {residents.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.fullName} ({r.residentCode} · {r.branchName})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Guardian Full Name
                </label>
                <input
                  type="text"
                  required
                  value={guardianName}
                  onChange={(e) => setGuardianName(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Guardian Email (Google Sign-In Account)
                </label>
                <input
                  type="email"
                  required
                  value={guardianEmail}
                  onChange={(e) => setGuardianEmail(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    value={guardianPhone}
                    onChange={(e) => setGuardianPhone(e.target.value)}
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Relationship
                  </label>
                  <input
                    type="text"
                    required
                    value={guardianRelationship}
                    onChange={(e) => setGuardianRelationship(e.target.value)}
                    placeholder="Father / Mother / Sponsor"
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={guardianPrimary}
                  onChange={(e) => setGuardianPrimary(e.target.checked)}
                />
                <span>Designate as primary guardian contact</span>
              </label>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={guardianNotes}
                  onChange={(e) => setGuardianNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setLinkGuardianOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || residents.length === 0}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Linking...' : 'Save Guardian Link'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
