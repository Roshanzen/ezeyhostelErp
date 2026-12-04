import { useState } from 'react';
import {
  AlertCircle,
  BedDouble,
  Bell,
  CalendarCheck,
  Check,
  Printer,
  ShieldCheck,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type OrganizationRecord,
  type ResidentPortalResponse,
} from '../lib/api.ts';
import type { EffectiveRole } from '../shared/rbac.ts';
import type { NavSection } from './OverviewSection.tsx';
import { ReceiptPrintModal, type PrintableReceiptData } from './ReceiptPrintModal.tsx';
import {
  InvoicePrintModal,
  type PrintableInvoiceStatementData,
} from './InvoicePrintModal.tsx';

interface ResidentPortalSectionProps {
  activeOrg: OrganizationRecord | null;
  portalData: ResidentPortalResponse | null;
  selectedInspectUserId: string;
  onSelectInspectUserId: (userId: string) => void;
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, {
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

function formatLabel(value: string): string {
  return value
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

export function ResidentPortalSection({
  activeOrg,
  portalData,
  selectedInspectUserId,
  onSelectInspectUserId,
  effectiveRole,
  loading,
  onRefresh,
  onNavigate,
}: ResidentPortalSectionProps) {
  const [updatingMeal, setUpdatingMeal] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedReceipt, setSelectedReceipt] = useState<PrintableReceiptData | null>(null);
  const [selectedStatement, setSelectedStatement] =
    useState<PrintableInvoiceStatementData | null>(null);

  const res = portalData?.resident ?? null;
  const inspectList = portalData?.inspectableResidents ?? [];
  const isResidentSelf = effectiveRole === 'resident';
  const todayIso = portalData?.todayDate || new Date().toISOString().slice(0, 10);

  const handleToggleMeal = async (
    mealType: 'breakfast' | 'lunch' | 'snacks' | 'dinner',
    decision: 'opted_in' | 'skipped'
  ) => {
    if (!activeOrg || !res) return;
    setErrorMsg(null);
    setUpdatingMeal(mealType);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/meal-preferences`, {
        method: 'PUT',
        body: {
          branchId: res.branch.id,
          mealDate: todayIso,
          mealType,
          decision,
          reason: decision === 'skipped' ? 'Updated via My Stay portal' : null,
        },
      });
      await onRefresh();
    } catch (error) {
      setErrorMsg(
        error instanceof ApiError ? error.message : 'Unable to update today meal preference.'
      );
    } finally {
      setUpdatingMeal(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Staff Inspect Selector */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Resident 360° Self-Service · {activeOrg?.name || 'Organization'}
          </p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
            {isResidentSelf ? 'My Hostel Stay & Daily Services' : 'Resident Stay Sheet Inspector'}
          </h1>
          <p className="mt-1 text-xs text-slate-500">
            {isResidentSelf
              ? 'Consolidated view of your room allocation, fee ledger, official receipts, daily meals, roll call, gate status, and notices.'
              : 'Staff read-only stay summary across branch-scoped active residents.'}
          </p>
        </div>

        {!isResidentSelf && inspectList.length > 0 && (
          <div className="w-full lg:w-80 shrink-0">
            <label
              htmlFor="resident-portal-selector"
              className="block text-xs font-medium text-slate-500 mb-1"
            >
              Inspect Resident Profile
            </label>
            <select
              id="resident-portal-selector"
              value={selectedInspectUserId || res?.userId || ''}
              onChange={(e) => onSelectInspectUserId(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 focus:outline-none focus:border-teal-600"
            >
              {inspectList.map((item) => (
                <option key={item.profileId} value={item.userId}>
                  {item.residentCode} · {item.fullName} ({item.branchCode})
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-4">
          <div className="h-6 bg-slate-100 rounded animate-pulse w-1/3" />
          <div className="h-24 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : !res ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <p className="text-base font-medium text-slate-900">No resident stay profile active</p>
          <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
            Your account does not have an active or checked-in resident profile in this organization
            yet. Contact your hostel warden or branch manager to complete check-in.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Primary Bed, Rent, Deposit & Balance Strip */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <div className="text-xs font-mono text-slate-500">
                  {res.residentCode} · {res.branch.name} ({res.branch.code})
                </div>
                <h2 className="text-base font-semibold text-slate-900">{res.fullName}</h2>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-600">
                <span className="font-medium text-teal-700 capitalize">
                  {res.status.replace('_', ' ')}
                </span>
                <span aria-hidden="true">·</span>
                <span>KYC {formatLabel(res.kycStatus)}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Checked In {formatDate(res.checkInDate)}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
              <div className="p-5">
                <p className="text-xs text-slate-500 flex items-center gap-1.5">
                  <BedDouble className="w-3.5 h-3.5 text-teal-700" />
                  <span>Assigned Room & Bed</span>
                </p>
                {res.activeBed ? (
                  <>
                    <p className="mt-1.5 text-base font-semibold font-mono text-slate-900">
                      Rm {res.activeBed.roomNumber} · Bed {res.activeBed.bedCode}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {res.activeBed.buildingName} · {res.activeBed.floorLabel} ·{' '}
                      {res.activeBed.categoryName}
                    </p>
                  </>
                ) : (
                  <p className="mt-1.5 text-sm font-medium text-slate-500">No active bed locked</p>
                )}
              </div>

              <div className="p-5">
                <p className="text-xs text-slate-500">Agreed Monthly Rent</p>
                <p className="mt-1.5 text-base font-semibold font-mono tabular-nums text-slate-900">
                  {res.currency} {res.agreedMonthlyRent}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">
                  {res.expectedCheckOutDate
                    ? `Notice exit: ${res.expectedCheckOutDate}`
                    : 'Ongoing stay'}
                </p>
              </div>

              <div className="p-5">
                <p className="text-xs text-slate-500">Security Deposit Held</p>
                <p className="mt-1.5 text-base font-semibold font-mono tabular-nums text-slate-900">
                  {res.currency} {res.securityDepositHeld}
                </p>
                <p className="mt-0.5 text-xs text-slate-500">Manual settlement upon check-out</p>
              </div>

              <div className="p-5">
                <p className="text-xs text-slate-500">Outstanding Balance Due</p>
                <p
                  className={`mt-1.5 text-base font-semibold font-mono tabular-nums ${
                    res.billing.balanceDue === '0.00' ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  {res.billing.currency} {res.billing.balanceDue}
                </p>
                <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                  Paid: {res.billing.currency} {res.billing.totalPaid}
                  {res.billing.overdueCount > 0 ? ` · ${res.billing.overdueCount} overdue` : ''}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Left Column: Meals + Attendance & Gate */}
            <div className="xl:col-span-6 space-y-6">
              {/* Today's Meals & Quick Opt-In */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <UtensilsCrossed className="w-4 h-4 text-teal-700" />
                      <span>Today’s Meals ({todayIso})</span>
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {res.dietary
                        ? `${formatLabel(res.dietary.dietaryType)}${
                            res.dietary.allergies ? ` · Allergy: ${res.dietary.allergies}` : ''
                          }`
                        : 'Standard hostel dietary default'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('kitchen')}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    Full Menu & Diet
                  </button>
                </div>

                <div className="divide-y divide-slate-100">
                  {res.todayMeals.map((slot) => {
                    const isOptedIn = slot.effectiveDecision === 'opted_in';
                    const isBusy = updatingMeal === slot.mealType;
                    return (
                      <div
                        key={slot.mealType}
                        className="px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 text-xs">
                            <span className="font-semibold text-slate-900">
                              {formatLabel(slot.mealType)}
                            </span>
                            {slot.startTime && slot.endTime && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className="font-mono text-slate-500 tabular-nums">
                                  {slot.startTime}–{slot.endTime}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span
                              className={
                                isOptedIn ? 'text-emerald-700 font-medium' : 'text-slate-500'
                              }
                            >
                              {isOptedIn ? 'Confirmed' : 'Skipped'}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-600 truncate">
                            {slot.menuTitle
                              ? `${slot.menuTitle}${slot.menuItems ? ` (${slot.menuItems})` : ''}`
                              : 'Menu not yet published for today'}
                          </p>
                        </div>

                        {isResidentSelf && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              disabled={isBusy || isOptedIn}
                              onClick={() => handleToggleMeal(slot.mealType, 'opted_in')}
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                                isOptedIn
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-default'
                                  : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <Check className="w-3 h-3" />
                              <span>Confirm</span>
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !isOptedIn}
                              onClick={() => handleToggleMeal(slot.mealType, 'skipped')}
                              className={`px-2.5 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1 cursor-pointer ${
                                !isOptedIn
                                  ? 'bg-slate-100 text-slate-600 border border-slate-200 cursor-default'
                                  : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                              }`}
                            >
                              <X className="w-3 h-3" />
                              <span>Skip</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Attendance, Gate Movement & Leave */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                      <CalendarCheck className="w-4 h-4 text-teal-700" />
                      <span>Attendance, Gate & Leave (Last 30 Days)</span>
                    </h3>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('attendance')}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    Open Attendance & Leave
                  </button>
                </div>

                <div className="grid grid-cols-4 divide-x divide-slate-200 border-b border-slate-200 text-center">
                  <div className="p-3.5">
                    <div className="text-lg font-semibold font-mono tabular-nums text-emerald-700">
                      {res.attendanceSummary.present}
                    </div>
                    <div className="text-[11px] text-slate-500">Present</div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-lg font-semibold font-mono tabular-nums text-amber-700">
                      {res.attendanceSummary.late}
                    </div>
                    <div className="text-[11px] text-slate-500">Late</div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-lg font-semibold font-mono tabular-nums text-rose-700">
                      {res.attendanceSummary.absent}
                    </div>
                    <div className="text-[11px] text-slate-500">Absent</div>
                  </div>
                  <div className="p-3.5">
                    <div className="text-lg font-semibold font-mono tabular-nums text-teal-700">
                      {res.attendanceSummary.onApprovedLeave}
                    </div>
                    <div className="text-[11px] text-slate-500">On Leave</div>
                  </div>
                </div>

                <div className="p-5 space-y-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">Current Gate Register Status</span>
                    {res.openMovement ? (
                      <span
                        className={`font-medium ${
                          res.openMovement.isOverdue ? 'text-rose-700' : 'text-amber-700'
                        }`}
                      >
                        Out ({res.openMovement.destination}) · Return by{' '}
                        <span className="font-mono tabular-nums">
                          {formatDateTime(res.openMovement.expectedReturnAt)}
                        </span>
                        {res.openMovement.isOverdue ? ' · OVERDUE' : ''}
                      </span>
                    ) : (
                      <span className="font-medium text-emerald-700">Checked Inside Hostel</span>
                    )}
                  </div>

                  {res.recentLeaves.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 space-y-1.5">
                      <p className="text-slate-500 font-medium">Recent Leave Requests</p>
                      {res.recentLeaves.slice(0, 3).map((lv) => (
                        <div key={lv.id} className="flex items-center justify-between gap-3">
                          <span className="text-slate-800 truncate">
                            <span className="font-mono text-slate-500 mr-1.5">{lv.leaveCode}</span>
                            {lv.destination} ({lv.startDate} to {lv.endDate})
                          </span>
                          <span
                            className={`font-medium shrink-0 capitalize ${
                              lv.status === 'approved'
                                ? 'text-emerald-700'
                                : lv.status === 'rejected'
                                  ? 'text-rose-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {lv.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Right Column: Billing, Official Receipts, Guardians & Notices */}
            <div className="xl:col-span-6 space-y-6">
              {/* Invoices & Printable Receipts */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      Invoices & Official Receipts
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                      Billed: {res.billing.currency} {res.billing.totalBilled} · Open:{' '}
                      {res.billing.openInvoiceCount}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onNavigate('finance')}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    Full Fee Ledger
                  </button>
                </div>

                {res.billing.payments.length === 0 && res.billing.invoices.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">
                    No invoices or payment receipts recorded yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {res.billing.invoices.slice(0, 5).map((inv) => {
                      const isOverdue =
                        (inv.status === 'unpaid' || inv.status === 'partial') &&
                        inv.dueDate < todayIso;
                      return (
                        <div
                          key={inv.id}
                          className="px-6 py-3 flex items-center justify-between gap-4 text-xs"
                        >
                          <div>
                            <div className="font-mono font-medium text-slate-900">
                              {inv.invoiceNumber}
                              {inv.billingMonth ? ` (${inv.billingMonth})` : ''}
                            </div>
                            <div className="text-slate-500 mt-0.5 font-mono tabular-nums">
                              Due {inv.dueDate} · Total {inv.currency} {inv.totalAmount}
                            </div>
                          </div>
                          <div className="flex items-center gap-4 shrink-0">
                            <div className="text-right font-mono tabular-nums">
                              <div className="font-semibold text-slate-900">
                                Bal: {inv.currency} {inv.balanceDue}
                              </div>
                              <div
                                className={`font-sans font-medium ${
                                  inv.status === 'paid'
                                    ? 'text-emerald-700'
                                    : isOverdue
                                      ? 'text-rose-700'
                                      : inv.status === 'void'
                                        ? 'text-slate-400'
                                        : 'text-amber-700'
                                }`}
                              >
                                {isOverdue
                                  ? `${formatLabel(inv.status)} · Overdue`
                                  : formatLabel(inv.status)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setSelectedStatement({
                                  organizationName: activeOrg?.name || 'Ezeyhostel',
                                  organizationSlug: activeOrg?.slug,
                                  branchName: res.branch.name,
                                  branchCode: res.branch.code,
                                  invoiceNumber: inv.invoiceNumber,
                                  invoiceType: inv.invoiceType,
                                  billingMonth: inv.billingMonth,
                                  issueDate: inv.issueDate,
                                  dueDate: inv.dueDate,
                                  residentName: res.fullName,
                                  residentCode: res.residentCode,
                                  residentEmail: res.email,
                                  currency: inv.currency,
                                  baseAmount: inv.baseAmount,
                                  adjustmentAmount: inv.adjustmentAmount,
                                  totalAmount: inv.totalAmount,
                                  paidAmount: inv.paidAmount,
                                  balanceDue: inv.balanceDue,
                                  status: inv.status,
                                  notes: inv.notes,
                                  voidReason: inv.voidReason,
                                  adjustments: inv.adjustments,
                                })
                              }
                              className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>Statement</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {res.billing.payments.length > 0 && (
                      <div className="px-6 py-3 bg-slate-50/70">
                        <p className="text-xs font-medium text-slate-700 mb-2">
                          Payment Receipts ({res.billing.payments.length})
                        </p>
                        <div className="space-y-2">
                          {res.billing.payments.slice(0, 6).map((rcp) => {
                            const matchedInvoice = res.billing.invoices.find(
                              (inv) => inv.id === rcp.invoiceId
                            );
                            return (
                              <div
                                key={rcp.id}
                                className="flex flex-wrap items-center justify-between gap-2 text-xs"
                              >
                                <div className="min-w-0">
                                  <span className="font-mono font-medium text-teal-800">
                                    {rcp.receiptNumber}
                                  </span>
                                  <span className="text-slate-400 mx-1.5">·</span>
                                  <span className="text-slate-600">
                                    {formatLabel(rcp.paymentMethod)}
                                  </span>
                                  <span className="text-slate-400 mx-1.5">·</span>
                                  <span className="font-mono text-emerald-700 tabular-nums font-semibold">
                                    {rcp.currency} {rcp.amount}
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedReceipt({
                                      organizationName: activeOrg?.name || 'Ezeyhostel',
                                      organizationSlug: activeOrg?.slug,
                                      branchName: res.branch.name,
                                      receiptNumber: rcp.receiptNumber,
                                      invoiceNumber: rcp.invoiceNumber,
                                      billingMonth: rcp.billingMonth,
                                      residentName: res.fullName,
                                      residentCode: res.residentCode,
                                      paymentMethod: rcp.paymentMethod,
                                      referenceNumber: rcp.referenceNumber,
                                      amount: rcp.amount,
                                      currency: rcp.currency,
                                      paidAt: rcp.paidAt,
                                      invoiceBalanceDue: matchedInvoice?.balanceDue,
                                      notes: rcp.notes,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                                >
                                  <Printer className="w-3.5 h-3.5" />
                                  <span>Receipt</span>
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Hostel Notices */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <Bell className="w-4 h-4 text-teal-700" />
                    <span>Active Hostel Notices</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('reports_ops')}
                    className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                  >
                    Notice Board
                  </button>
                </div>
                {res.notices.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">No active hostel circulars.</div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {res.notices.map((n) => (
                      <div key={n.id} className="px-6 py-3.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`font-medium capitalize ${
                              n.priority === 'urgent'
                                ? 'text-rose-700'
                                : n.priority === 'important'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {n.priority}
                            {n.isPinned ? ' · Pinned' : ''}
                          </span>
                          <span className="font-mono text-slate-400 tabular-nums">
                            {formatDate(n.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1 text-sm font-medium text-slate-900">{n.title}</p>
                        <p className="mt-0.5 text-xs text-slate-600 leading-relaxed">{n.content}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Linked Guardians */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200">
                  <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-teal-700" />
                    <span>Authorized Linked Guardians</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Guardians can view stay milestones, invoices, and receipts only (strictly blocked
                    from attendance, gate logs, leaves, and meal history).
                  </p>
                </div>
                {res.linkedGuardians.length === 0 ? (
                  <div className="p-5 text-xs text-slate-500">
                    No guardian accounts linked to this profile.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {res.linkedGuardians.map((g) => (
                      <div
                        key={g.id}
                        className="px-6 py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <p className="font-medium text-slate-900">{g.fullName}</p>
                          <p className="text-slate-500">{g.email}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-slate-700 font-medium">{g.relationshipType}</p>
                          {g.phone && (
                            <p className="font-mono text-slate-500 tabular-nums">{g.phone}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <ReceiptPrintModal
        receipt={selectedReceipt}
        onClose={() => setSelectedReceipt(null)}
      />
      <InvoicePrintModal
        invoice={selectedStatement}
        onClose={() => setSelectedStatement(null)}
      />
    </div>
  );
}
