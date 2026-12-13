import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Ban,
  CalendarRange,
  CheckCircle2,
  CreditCard,
  Plus,
  Receipt,
  Search,
  SlidersHorizontal,
  Printer,
  X,
} from 'lucide-react';
import { ReceiptPrintModal, type PrintableReceiptData } from './ReceiptPrintModal.tsx';
import {
  InvoicePrintModal,
  type PrintableInvoiceStatementData,
} from './InvoicePrintModal.tsx';
import {
  apiRequest,
  ApiError,
  downloadSecureFile,
  type BranchRecord,
  type ExpenseRecord,
  type FinanceSummaryResponse,
  type InvoiceRecord,
  type OrganizationRecord,
  type PaymentProofRecord,
  type PaymentReceiptRecord,
  type ResidentProfileRecord,
  type SecureFileRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface FinanceSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  residents: ResidentProfileRecord[];
  files: SecureFileRecord[];
  invoices: InvoiceRecord[];
  payments: PaymentReceiptRecord[];
  paymentProofs: PaymentProofRecord[];
  expenses: ExpenseRecord[];
  financeSummary: FinanceSummaryResponse | null;
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type FinanceTab = 'invoices' | 'payments' | 'proofs' | 'expenses' | 'reports';

const PAYMENT_METHODS: Array<{
  value: PaymentReceiptRecord['paymentMethod'];
  label: string;
}> = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank Transfer' },
  { value: 'esewa', label: 'eSewa' },
  { value: 'khalti', label: 'Khalti' },
  { value: 'fonepay', label: 'Fonepay' },
  { value: 'card', label: 'Card' },
  { value: 'cheque', label: 'Cheque' },
];

const EXPENSE_CATEGORIES: Array<{
  value: ExpenseRecord['category'];
  label: string;
}> = [
  { value: 'utilities', label: 'Utilities (Electricity / Water)' },
  { value: 'maintenance', label: 'Repairs & Maintenance' },
  { value: 'kitchen_supplies', label: 'Kitchen & Mess Supplies' },
  { value: 'staff_salary', label: 'Staff Salaries' },
  { value: 'rent_lease', label: 'Property Lease / Rent' },
  { value: 'housekeeping', label: 'Housekeeping & Laundry' },
  { value: 'security', label: 'Security Services' },
  { value: 'internet', label: 'Internet & Telecom' },
  { value: 'other', label: 'Other Operating Expense' },
];

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatMethodLabel(method: string): string {
  return method
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function invoiceStatusMeta(inv: InvoiceRecord, todayIso: string): {
  label: string;
  className: string;
} {
  if (inv.status === 'void') return { label: 'Void', className: 'text-slate-400 line-through' };
  if (inv.status === 'paid') return { label: 'Paid', className: 'text-emerald-700' };
  const isOverdue = inv.dueDate < todayIso;
  if (inv.status === 'partial') {
    return {
      label: isOverdue ? 'Partial · Overdue' : 'Partial',
      className: isOverdue ? 'text-rose-700' : 'text-amber-700',
    };
  }
  return {
    label: isOverdue ? 'Overdue' : 'Unpaid',
    className: isOverdue ? 'text-rose-700' : 'text-slate-700',
  };
}

export function FinanceSection({
  activeOrg,
  branches,
  residents,
  files,
  invoices,
  payments,
  paymentProofs,
  expenses,
  financeSummary,
  effectiveRole,
  loading,
  onRefresh,
}: FinanceSectionProps) {
  const [tab, setTab] = useState<FinanceTab>('invoices');
  const [branchFilter, setBranchFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Slide-over drawer state
  const [monthlyOpen, setMonthlyOpen] = useState(false);
  const [customInvOpen, setCustomInvOpen] = useState(false);
  const [paymentTarget, setPaymentTarget] = useState<InvoiceRecord | null>(null);
  const [adjustTarget, setAdjustTarget] = useState<InvoiceRecord | null>(null);
  const [voidTarget, setVoidTarget] = useState<InvoiceRecord | null>(null);
  const [expenseOpen, setExpenseOpen] = useState(false);

  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const currentMonth = useMemo(() => new Date().toISOString().slice(0, 7), []);

  // Generate Monthly Form
  const [genMonth, setGenMonth] = useState(currentMonth);
  const [genBranchId, setGenBranchId] = useState('');
  const [genDueDate, setGenDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 10);
    return d.toISOString().slice(0, 10);
  });
  const [genNotes, setGenNotes] = useState('');

  // Custom Invoice Form
  const [invResidentId, setInvResidentId] = useState('');
  const [invType, setInvType] = useState<InvoiceRecord['invoiceType']>('utility');
  const [invBillingMonth, setInvBillingMonth] = useState('');
  const [invDueDate, setInvDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return d.toISOString().slice(0, 10);
  });
  const [invAmount, setInvAmount] = useState('');
  const [invNotes, setInvNotes] = useState('');

  // Payment Form
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentReceiptRecord['paymentMethod']>('cash');
  const [payRef, setPayRef] = useState('');
  const [payNotes, setPayNotes] = useState('');

  // Manual Adjustment Form
  const [adjType, setAdjType] = useState<'manual_charge' | 'manual_discount' | 'manual_credit'>(
    'manual_discount'
  );
  const [adjAmount, setAdjAmount] = useState('');
  const [adjReason, setAdjReason] = useState('');

  // Void Form
  const [voidReason, setVoidReason] = useState('');

  // Expense Form
  const [expBranchId, setExpBranchId] = useState('');
  const [expCategory, setExpCategory] = useState<ExpenseRecord['category']>('utilities');
  const [expTitle, setExpTitle] = useState('');
  const [expVendor, setExpVendor] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expCurrency, setExpCurrency] = useState('NPR');
  const [expDate, setExpDate] = useState(todayIso);
  const [expMethod, setExpMethod] = useState<ExpenseRecord['paymentMethod']>('bank_transfer');
  const [expReceiptFileId, setExpReceiptFileId] = useState('');
  const [expNotes, setExpNotes] = useState('');
  const [selectedReceipt, setSelectedReceipt] = useState<PrintableReceiptData | null>(null);
  const [selectedStatement, setSelectedStatement] =
    useState<PrintableInvoiceStatementData | null>(null);

  const canManageFinance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'finance:manage')
  );
  const canRecordPayments = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'payment:record')
  );
  const canReadExpenses = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'expense:read')
  );
  const canManageExpenses = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'expense:manage')
  );

  const pendingProofCount = useMemo(
    () => paymentProofs.filter((p) => p.status === 'pending_verification').length,
    [paymentProofs]
  );

  const handleProofDecision = async (
    proofId: string,
    decision: 'approved' | 'rejected'
  ) => {
    if (!activeOrg) return;
    let rejectionReason: string | null = null;
    if (decision === 'rejected') {
      const entered = window.prompt('Enter rejection reason for this bank proof:');
      if (!entered || !entered.trim()) return;
      rejectionReason = entered.trim();
    }
    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/payment-proofs/${proofId}/decision`, {
        method: 'POST',
        body: { decision, rejectionReason },
      });
      setSuccessMsg(
        decision === 'approved'
          ? 'Bank proof verified and payment receipt recorded.'
          : 'Bank proof rejected.'
      );
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to review bank proof.');
    } finally {
      setSubmitting(false);
    }
  };

  const activeBranches = useMemo(
    () => branches.filter((b) => b.status === 'active'),
    [branches]
  );

  const filteredInvoices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return invoices.filter((inv) => {
      if (branchFilter !== 'all' && inv.branchId !== branchFilter) return false;
      if (statusFilter === 'overdue') {
        if (inv.status === 'paid' || inv.status === 'void' || inv.dueDate >= todayIso) {
          return false;
        }
      } else if (statusFilter !== 'all' && inv.status !== statusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        inv.invoiceNumber.toLowerCase().includes(q) ||
        inv.residentName.toLowerCase().includes(q) ||
        inv.residentCode.toLowerCase().includes(q)
      );
    });
  }, [invoices, branchFilter, statusFilter, searchQuery, todayIso]);

  const filteredPayments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return payments.filter((p) => {
      if (branchFilter !== 'all' && p.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        p.receiptNumber.toLowerCase().includes(q) ||
        p.invoiceNumber.toLowerCase().includes(q) ||
        p.residentName.toLowerCase().includes(q) ||
        (p.referenceNumber || '').toLowerCase().includes(q)
      );
    });
  }, [payments, branchFilter, searchQuery]);

  const filteredExpenses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return expenses.filter((e) => {
      if (branchFilter !== 'all' && e.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        e.expenseCode.toLowerCase().includes(q) ||
        e.title.toLowerCase().includes(q) ||
        (e.vendorName || '').toLowerCase().includes(q) ||
        e.category.toLowerCase().includes(q)
      );
    });
  }, [expenses, branchFilter, searchQuery]);

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-base font-medium text-slate-900">Select an organization first</p>
        <p className="mt-1 text-sm text-slate-500">
          Choose an active hostel organization to manage invoicing, payments, and expenses.
        </p>
      </div>
    );
  }

  const summary = financeSummary?.summary;
  const currency = invoices[0]?.currency || expenses[0]?.currency || 'NPR';

  const handleGenerateMonthly = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        billingMonth: string;
        eligibleResidents: number;
        createdCount: number;
        skippedCount: number;
      }>(`/organizations/${activeOrg.id}/invoices/generate-monthly`, {
        method: 'POST',
        body: {
          billingMonth: genMonth,
          dueDate: genDueDate,
          branchId: genBranchId || null,
          notes: genNotes || null,
        },
      });
      setSuccessMsg(
        `Monthly billing for ${res.data.billingMonth}: issued ${res.data.createdCount} invoice(s), skipped ${res.data.skippedCount} already billed.`
      );
      setMonthlyOpen(false);
      setGenNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to generate monthly invoices.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateCustomInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/invoices`, {
        method: 'POST',
        body: {
          residentProfileId: invResidentId,
          invoiceType: invType,
          billingMonth: invBillingMonth.trim() || null,
          dueDate: invDueDate,
          baseAmount: invAmount,
          notes: invNotes || null,
        },
      });
      setSuccessMsg('Invoice issued and resident/guardians notified.');
      setCustomInvOpen(false);
      setInvAmount('');
      setInvNotes('');
      setInvBillingMonth('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ payment: { receiptNumber: string } }>(
        `/invoices/${paymentTarget.id}/payments`,
        {
          method: 'POST',
          body: {
            amount: payAmount,
            paymentMethod: payMethod,
            referenceNumber: payRef || null,
            notes: payNotes || null,
          },
        }
      );
      setSuccessMsg(
        `Payment recorded (${res.data.payment.receiptNumber}) for ${paymentTarget.invoiceNumber}.`
      );
      setPaymentTarget(null);
      setPayAmount('');
      setPayRef('');
      setPayNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to record payment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApplyAdjustment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/invoices/${adjustTarget.id}/adjustments`, {
        method: 'POST',
        body: {
          adjustmentType: adjType,
          amount: adjAmount,
          reason: adjReason,
        },
      });
      setSuccessMsg(`Manual adjustment applied to ${adjustTarget.invoiceNumber}.`);
      setAdjustTarget(null);
      setAdjAmount('');
      setAdjReason('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to apply adjustment.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVoidInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!voidTarget) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/invoices/${voidTarget.id}/void`, {
        method: 'POST',
        body: { reason: voidReason },
      });
      setSuccessMsg(`Voided invoice ${voidTarget.invoiceNumber}.`);
      setVoidTarget(null);
      setVoidReason('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to void invoice.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/expenses`, {
        method: 'POST',
        body: {
          branchId: expBranchId || activeBranches[0]?.id,
          category: expCategory,
          title: expTitle,
          vendorName: expVendor || null,
          amount: expAmount,
          currency: expCurrency,
          expenseDate: expDate,
          paymentMethod: expMethod,
          receiptFileId: expReceiptFileId || null,
          notes: expNotes || null,
        },
      });
      setSuccessMsg(`Recorded operating expense "${expTitle}".`);
      setExpenseOpen(false);
      setExpTitle('');
      setExpVendor('');
      setExpAmount('');
      setExpReceiptFileId('');
      setExpNotes('');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to record expense.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateExpenseStatus = async (
    expenseId: string,
    status: 'approved' | 'voided',
    code: string
  ) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/expenses/${expenseId}`, {
        method: 'PATCH',
        body: { status },
      });
      setSuccessMsg(`Expense ${code} marked as ${status}.`);
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update expense.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Financial KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Total Invoiced</p>
          <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {loading ? '—' : `${currency} ${summary?.totalInvoiced ?? '0.00'}`}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {summary?.activeInvoiceCount ?? 0} active invoices
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Collected Revenue</p>
          <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-emerald-700">
            {loading ? '—' : `${currency} ${summary?.totalCollected ?? '0.00'}`}
          </p>
          <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
            {payments.length} receipts issued
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5">
          <p className="text-xs font-medium text-slate-500">Receivables Due</p>
          <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-amber-700">
            {loading ? '—' : `${currency} ${summary?.totalReceivables ?? '0.00'}`}
          </p>
          <p className="mt-1 text-xs text-rose-700 font-mono tabular-nums">
            Overdue: {currency} {summary?.overdueBalance ?? '0.00'} ({summary?.overdueInvoiceCount ?? 0})
          </p>
        </div>

        {canReadExpenses ? (
          <>
            <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5">
              <p className="text-xs font-medium text-slate-500">Operating Expenses</p>
              <p className="mt-1.5 text-xl font-semibold font-mono tabular-nums text-rose-700">
                {loading ? '—' : `${currency} ${summary?.totalExpenses ?? '0.00'}`}
              </p>
              <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                {summary?.expenseCount ?? 0} active records
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5">
              <p className="text-xs font-medium text-slate-500">Net Operating Surplus</p>
              <p
                className={`mt-1.5 text-xl font-semibold font-mono tabular-nums ${
                  (summary?.netOperatingSurplus ?? '0.00').startsWith('-')
                    ? 'text-rose-700'
                    : 'text-teal-700'
                }`}
              >
                {loading ? '—' : `${currency} ${summary?.netOperatingSurplus ?? '0.00'}`}
              </p>
              <p className="mt-1 text-xs text-slate-500">Collected minus expenses</p>
            </div>
          </>
        ) : (
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3.5 col-span-2">
            <p className="text-xs font-medium text-slate-500">Billing Policy</p>
            <p className="mt-1.5 text-sm font-medium text-slate-900">
              Zero Automatic Late Fees
            </p>
            <p className="mt-1 text-xs text-slate-500">
              All invoice adjustments are recorded manually with an auditable reason.
            </p>
          </div>
        )}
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

      {/* Tabs & Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setTab('invoices')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'invoices' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Invoices ({invoices.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('payments')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'payments' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Receipts ({payments.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('proofs')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'proofs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Bank Proofs ({pendingProofCount > 0 ? `${pendingProofCount} pending` : paymentProofs.length})
          </button>
          {canReadExpenses && (
            <button
              type="button"
              onClick={() => setTab('expenses')}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                tab === 'expenses' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Expenses ({expenses.length})
            </button>
          )}
          <button
            type="button"
            onClick={() => setTab('reports')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              tab === 'reports' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Branch Report
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {tab !== 'reports' && (
            <>
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search #, resident, vendor..."
                  className="h-9 pl-9 pr-3 w-48 rounded-md border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:border-teal-600"
                />
              </div>

              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                className="h-9 px-3 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700"
              >
                <option value="all">All Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </>
          )}

          {tab === 'invoices' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="h-9 px-3 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700"
            >
              <option value="all">All Statuses</option>
              <option value="unpaid">Unpaid</option>
              <option value="partial">Partial</option>
              <option value="overdue">Overdue</option>
              <option value="paid">Paid</option>
              <option value="void">Void</option>
            </select>
          )}

          {tab === 'invoices' && canManageFinance && (
            <>
              <button
                type="button"
                onClick={() => setMonthlyOpen(true)}
                className="h-9 px-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <CalendarRange className="w-3.5 h-3.5" />
                <span>Generate Monthly Rent</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setInvResidentId(residents[0]?.id ?? '');
                  setCustomInvOpen(true);
                }}
                className="h-9 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Custom Invoice</span>
              </button>
            </>
          )}

          {tab === 'expenses' && canManageExpenses && (
            <button
              type="button"
              onClick={() => {
                setExpBranchId(activeBranches[0]?.id ?? '');
                setExpenseOpen(true);
              }}
              className="h-9 px-3.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Record Expense</span>
            </button>
          )}
        </div>
      </div>

      {/* TAB 1: INVOICES */}
      {tab === 'invoices' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Resident Invoices & Receivables</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Idempotent monthly billing, exact decimal accounting, manual-only adjustments, and row-locked payment recording
            </p>
          </div>
          {filteredInvoices.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No invoices match your filter</p>
              <p className="mt-1 text-xs text-slate-500">
                Use Generate Monthly Rent to bill active residents or issue a custom invoice.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Invoice / Resident</th>
                    <th className="py-3 px-4">Type & Due Date</th>
                    <th className="py-3 px-4 text-right">Total</th>
                    <th className="py-3 px-4 text-right">Paid</th>
                    <th className="py-3 px-4 text-right">Balance Due</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredInvoices.map((inv) => {
                    const st = invoiceStatusMeta(inv, todayIso);
                    return (
                      <tr key={inv.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-6">
                          <div className="font-mono text-xs text-slate-500">{inv.invoiceNumber}</div>
                          <div className="font-medium text-slate-900">{inv.residentName}</div>
                          <div className="text-xs text-slate-500">
                            {inv.residentCode} · {inv.branchName}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          <div className="font-medium text-slate-800">
                            {formatMethodLabel(inv.invoiceType)}
                            {inv.billingMonth ? ` (${inv.billingMonth})` : ''}
                          </div>
                          <div className="font-mono tabular-nums text-slate-500 mt-0.5">
                            Due {inv.dueDate}
                          </div>
                          {inv.adjustments.length > 0 && (
                            <div className="text-teal-700 mt-0.5 font-mono tabular-nums">
                              Adj: {inv.adjustmentAmount} ({inv.adjustments.length})
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                          {inv.currency} {inv.totalAmount}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-emerald-700 whitespace-nowrap">
                          {inv.currency} {inv.paidAmount}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                          {inv.currency} {inv.balanceDue}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                          <span className={st.className}>{st.label}</span>
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedStatement({
                                organizationName: activeOrg?.name || 'Ezeyhostel',
                                organizationSlug: activeOrg?.slug,
                                branchName: inv.branchName,
                                branchCode: inv.branchCode,
                                invoiceNumber: inv.invoiceNumber,
                                invoiceType: inv.invoiceType,
                                billingMonth: inv.billingMonth,
                                issueDate: inv.issueDate,
                                dueDate: inv.dueDate,
                                residentName: inv.residentName,
                                residentCode: inv.residentCode,
                                residentEmail: inv.residentEmail,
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
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>Statement</span>
                          </button>
                          {canRecordPayments && (inv.status === 'unpaid' || inv.status === 'partial') && (
                            <button
                              type="button"
                              onClick={() => {
                                setPaymentTarget(inv);
                                setPayAmount(inv.balanceDue);
                                setPayMethod('cash');
                                setPayRef('');
                                setPayNotes('');
                              }}
                              className="px-2.5 py-1 rounded bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                              <span>Pay</span>
                            </button>
                          )}
                          {canManageFinance && inv.status !== 'void' && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustTarget(inv);
                                setAdjType('manual_discount');
                                setAdjAmount('');
                                setAdjReason('');
                              }}
                              className="text-xs font-medium text-teal-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" />
                              <span>Adjust</span>
                            </button>
                          )}
                          {canManageFinance && inv.status === 'unpaid' && inv.paidAmount === '0.00' && (
                            <button
                              type="button"
                              onClick={() => {
                                setVoidTarget(inv);
                                setVoidReason('');
                              }}
                              className="text-xs font-medium text-rose-700 hover:underline inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>Void</span>
                            </button>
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
      )}

      {/* TAB 2: PAYMENT RECEIPTS */}
      {tab === 'payments' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Payment Receipts Ledger</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immutable record of all partial and full resident payments across cash, bank, and digital channels
            </p>
          </div>
          {filteredPayments.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No payment receipts recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Receipt / Invoice</th>
                    <th className="py-3 px-4">Resident & Branch</th>
                    <th className="py-3 px-4">Method & Ref</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4 text-right">Paid At</th>
                    <th className="py-3 px-6 text-right">Document</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredPayments.map((p) => {
                    const matchedInvoice = invoices.find((inv) => inv.id === p.invoiceId);
                    return (
                      <tr key={p.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-6">
                          <div className="font-mono text-xs font-semibold text-teal-800 flex items-center gap-1.5">
                            <Receipt className="w-3.5 h-3.5 text-teal-600" />
                            <span>{p.receiptNumber}</span>
                          </div>
                          <div className="font-mono text-xs text-slate-500 mt-0.5">
                            {p.invoiceNumber}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          <div className="font-medium text-slate-900">{p.residentName}</div>
                          <div className="text-slate-500">{p.branchName}</div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          <div className="font-medium text-slate-800">
                            {formatMethodLabel(p.paymentMethod)}
                          </div>
                          {p.referenceNumber && (
                            <div className="font-mono text-slate-500">{p.referenceNumber}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs font-semibold tabular-nums text-emerald-700 whitespace-nowrap">
                          {p.currency} {p.amount}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                          <div>{formatDateTime(p.paidAt)}</div>
                          {p.recordedByEmail && (
                            <div className="text-[11px] text-slate-400">{p.recordedByEmail}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedReceipt({
                                organizationName: activeOrg?.name || 'Ezeyhostel',
                                organizationSlug: activeOrg?.slug,
                                branchName: p.branchName,
                                receiptNumber: p.receiptNumber,
                                invoiceNumber: p.invoiceNumber,
                                billingMonth: matchedInvoice?.billingMonth,
                                residentName: p.residentName,
                                residentCode: matchedInvoice?.residentCode || 'Resident',
                                paymentMethod: p.paymentMethod,
                                referenceNumber: p.referenceNumber,
                                amount: p.amount,
                                currency: p.currency,
                                paidAt: p.paidAt,
                                recordedByEmail: p.recordedByEmail,
                                invoiceBalanceDue: matchedInvoice?.balanceDue,
                                notes: p.notes,
                              })
                            }
                            className="inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                            <span>Receipt</span>
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: OPERATING EXPENSES */}
      {tab === 'expenses' && canReadExpenses && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">Operating Expense Ledger</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Branch-scoped operational costs with private-vault receipt links and approval controls
            </p>
          </div>
          {filteredExpenses.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No operating expenses recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Expense</th>
                    <th className="py-3 px-4">Category & Branch</th>
                    <th className="py-3 px-4">Date & Method</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Status</th>
                    {canManageExpenses && <th className="py-3 px-6 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredExpenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6">
                        <div className="font-mono text-xs text-slate-500">{exp.expenseCode}</div>
                        <div className="font-medium text-slate-900">{exp.title}</div>
                        {exp.vendorName && (
                          <div className="text-xs text-slate-500">Vendor: {exp.vendorName}</div>
                        )}
                        {exp.receiptFileName && (
                          <div className="text-xs text-teal-700">Vault: {exp.receiptFileName}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        <div className="font-medium text-slate-800">
                          {formatMethodLabel(exp.category)}
                        </div>
                        <div className="text-slate-500">{exp.branchName}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        <div className="font-mono tabular-nums">{exp.expenseDate}</div>
                        <div className="text-slate-500">{formatMethodLabel(exp.paymentMethod)}</div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                        {exp.currency} {exp.amount}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium">
                        <span
                          className={
                            exp.status === 'approved'
                              ? 'text-emerald-700'
                              : exp.status === 'voided'
                                ? 'text-slate-400 line-through'
                                : 'text-amber-700'
                          }
                        >
                          {exp.status === 'approved'
                            ? 'Approved'
                            : exp.status === 'voided'
                              ? 'Voided'
                              : 'Recorded'}
                        </span>
                      </td>
                      {canManageExpenses && (
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                          {exp.status === 'recorded' && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() =>
                                handleUpdateExpenseStatus(exp.id, 'approved', exp.expenseCode)
                              }
                              className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
                            >
                              Approve
                            </button>
                          )}
                          {exp.status !== 'voided' && (
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() =>
                                handleUpdateExpenseStatus(exp.id, 'voided', exp.expenseCode)
                              }
                              className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
                            >
                              Void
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

      {/* TAB 2.5: BANK TRANSFER PROOF VERIFICATION (MOBILE + PORTAL SUBMISSIONS) */}
      {tab === 'proofs' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Bank Payment Proof Submissions
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Verify resident &amp; guardian bank transfer proofs submitted via Mobile/Portal. Approval atomically records a receipt with FOR UPDATE invoice locking.
            </p>
          </div>
          {paymentProofs.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No bank payment proofs submitted yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Reference &amp; Invoice</th>
                    <th className="py-3 px-4">Resident / Payer</th>
                    <th className="py-3 px-4 text-right">Amount</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {paymentProofs.map((proof) => (
                    <tr key={proof.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6">
                        <div className="font-mono font-semibold text-slate-900">{proof.referenceId}</div>
                        <div className="text-slate-500">
                          {proof.invoiceNumber} · {proof.branchName}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-slate-900">{proof.residentName}</div>
                        <div className="text-slate-500">{proof.payerLabel}</div>
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono font-medium text-slate-900 whitespace-nowrap">
                        {proof.currency} {proof.amount}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            proof.status === 'approved'
                              ? 'bg-emerald-50 text-emerald-700'
                              : proof.status === 'rejected'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-amber-50 text-amber-700'
                          }`}
                        >
                          {proof.status}
                        </span>
                        {proof.rejectionReason && (
                          <div className="text-[11px] text-rose-600 mt-0.5">{proof.rejectionReason}</div>
                        )}
                      </td>
                      <td className="py-3.5 px-6 text-right space-x-3 whitespace-nowrap">
                        {proof.secureFileId && (
                          <button
                            type="button"
                            onClick={() =>
                              void downloadSecureFile(
                                proof.secureFileId!,
                                `${proof.referenceId}-proof`
                              )
                            }
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            View Slip
                          </button>
                        )}
                        {canRecordPayments && proof.status === 'pending_verification' && (
                          <>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => void handleProofDecision(proof.id, 'approved')}
                              className="text-xs font-medium text-emerald-700 hover:underline cursor-pointer"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              disabled={submitting}
                              onClick={() => void handleProofDecision(proof.id, 'rejected')}
                              className="text-xs font-medium text-rose-700 hover:underline cursor-pointer"
                            >
                              Reject
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: BRANCH FINANCIAL REPORT */}
      {tab === 'reports' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Branch-Level Financial Performance Report
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Exact cent-precision reconciliation of billed rent, cash collections, overdue receivables, and operating surplus
            </p>
          </div>
          {!financeSummary || financeSummary.byBranch.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No branch financial data available yet.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Branch</th>
                    <th className="py-3 px-4 text-right">Invoiced</th>
                    <th className="py-3 px-4 text-right">Collected</th>
                    <th className="py-3 px-4 text-right">Rate</th>
                    <th className="py-3 px-4 text-right">Receivables</th>
                    <th className="py-3 px-4 text-right">Overdue</th>
                    {financeSummary.includeExpenses && (
                      <>
                        <th className="py-3 px-4 text-right">Expenses</th>
                        <th className="py-3 px-6 text-right">Net Surplus</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs font-mono tabular-nums">
                  {financeSummary.byBranch.map((row) => (
                    <tr key={row.branchId} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-6 font-sans">
                        <div className="font-medium text-slate-900 text-sm">{row.branchName}</div>
                        <div className="font-mono text-xs text-slate-500">{row.branchCode}</div>
                      </td>
                      <td className="py-3.5 px-4 text-right text-slate-800 whitespace-nowrap">
                        {currency} {row.totalInvoiced}
                      </td>
                      <td className="py-3.5 px-4 text-right text-emerald-700 font-medium whitespace-nowrap">
                        {currency} {row.totalCollected}
                      </td>
                      <td className="py-3.5 px-4 text-right text-slate-700 whitespace-nowrap">
                        {row.collectionRatePct}%
                      </td>
                      <td className="py-3.5 px-4 text-right text-amber-700 whitespace-nowrap">
                        {currency} {row.totalReceivables}
                      </td>
                      <td className="py-3.5 px-4 text-right text-rose-700 whitespace-nowrap">
                        {currency} {row.overdueBalance}
                      </td>
                      {financeSummary.includeExpenses && (
                        <>
                          <td className="py-3.5 px-4 text-right text-slate-700 whitespace-nowrap">
                            {currency} {row.totalExpenses}
                          </td>
                          <td
                            className={`py-3.5 px-6 text-right font-semibold whitespace-nowrap ${
                              row.netOperatingSurplus.startsWith('-')
                                ? 'text-rose-700'
                                : 'text-teal-700'
                            }`}
                          >
                            {currency} {row.netOperatingSurplus}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SLIDE-OVER 1: GENERATE MONTHLY RENT */}
      {monthlyOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Generate Monthly Rent Invoices
              </h3>
              <button
                type="button"
                onClick={() => setMonthlyOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleGenerateMonthly} className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Idempotent billing run: creates monthly rent invoices for active and notice-period
                residents using their agreed monthly rent. Any resident already invoiced for this
                billing month is automatically skipped by the database uniqueness lock.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Billing Month (YYYY-MM)
                  </label>
                  <input
                    type="month"
                    required
                    value={genMonth}
                    onChange={(e) => setGenMonth(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Due Date</label>
                  <input
                    type="date"
                    required
                    value={genDueDate}
                    onChange={(e) => setGenDueDate(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Branch Scope (Optional)
                </label>
                <select
                  value={genBranchId}
                  onChange={(e) => setGenBranchId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="">All Authorized Branches</option>
                  {activeBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Invoice Memo (Optional)
                </label>
                <input
                  type="text"
                  value={genNotes}
                  onChange={(e) => setGenNotes(e.target.value)}
                  placeholder="Monthly hostel accommodation fee"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setMonthlyOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Generating...' : 'Run Monthly Billing'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 2: CUSTOM INVOICE */}
      {customInvOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Issue Custom Invoice</h3>
              <button
                type="button"
                onClick={() => setCustomInvOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomInvoice} className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Resident</label>
                {residents.length === 0 ? (
                  <p className="text-xs text-rose-700">Check in a resident first.</p>
                ) : (
                  <select
                    required
                    value={invResidentId}
                    onChange={(e) => setInvResidentId(e.target.value)}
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
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Invoice Type
                  </label>
                  <select
                    value={invType}
                    onChange={(e) => setInvType(e.target.value as InvoiceRecord['invoiceType'])}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="admission_fee">Admission Fee</option>
                    <option value="security_deposit">Security Deposit</option>
                    <option value="utility">Utility Charge</option>
                    <option value="monthly_rent">Monthly Rent</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Due Date</label>
                  <input
                    type="date"
                    required
                    value={invDueDate}
                    onChange={(e) => setInvDueDate(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amount ({currency})
                  </label>
                  <input
                    type="text"
                    required
                    value={invAmount}
                    onChange={(e) => setInvAmount(e.target.value)}
                    placeholder="2500.00"
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Billing Month (Optional)
                  </label>
                  <input
                    type="month"
                    value={invBillingMonth}
                    onChange={(e) => setInvBillingMonth(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={invNotes}
                  onChange={(e) => setInvNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setCustomInvOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || residents.length === 0}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Issuing...' : 'Issue Invoice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 3: RECORD PAYMENT */}
      {paymentTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Record Payment</h3>
              <button
                type="button"
                onClick={() => setPaymentTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="p-6 space-y-4">
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">
                  {paymentTarget.invoiceNumber} · {paymentTarget.residentName}
                </div>
                <div className="font-mono tabular-nums text-slate-700">
                  Balance Due: {paymentTarget.currency} {paymentTarget.balanceDue}
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Payment Amount ({paymentTarget.currency}) — Partial or Full
                </label>
                <input
                  type="text"
                  required
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Payment Method
                  </label>
                  <select
                    value={payMethod}
                    onChange={(e) =>
                      setPayMethod(e.target.value as PaymentReceiptRecord['paymentMethod'])
                    }
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Reference / Txn ID
                  </label>
                  <input
                    type="text"
                    value={payRef}
                    onChange={(e) => setPayRef(e.target.value)}
                    placeholder="Optional"
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setPaymentTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Recording...' : 'Confirm Payment & Issue Receipt'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 4: MANUAL ADJUSTMENT */}
      {adjustTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Manual Invoice Adjustment</h3>
              <button
                type="button"
                onClick={() => setAdjustTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleApplyAdjustment} className="p-6 space-y-4">
              <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1">
                <div className="font-semibold text-slate-900">{adjustTarget.invoiceNumber}</div>
                <div className="font-mono tabular-nums text-slate-700">
                  Total: {adjustTarget.currency} {adjustTarget.totalAmount} · Paid:{' '}
                  {adjustTarget.paidAmount} · Due: {adjustTarget.balanceDue}
                </div>
                <p className="text-slate-500 pt-1">
                  Adjustments are strictly manual with an immutable audit trail (no automatic late
                  fees).
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Adjustment Type
                </label>
                <select
                  value={adjType}
                  onChange={(e) =>
                    setAdjType(
                      e.target.value as 'manual_charge' | 'manual_discount' | 'manual_credit'
                    )
                  }
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="manual_discount">Manual Discount (reduces balance)</option>
                  <option value="manual_credit">Manual Credit (reduces balance)</option>
                  <option value="manual_charge">Manual Charge (increases balance)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Amount ({adjustTarget.currency})
                </label>
                <input
                  type="text"
                  required
                  value={adjAmount}
                  onChange={(e) => setAdjAmount(e.target.value)}
                  placeholder="500.00"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Justification Reason
                </label>
                <textarea
                  required
                  minLength={3}
                  rows={2}
                  value={adjReason}
                  onChange={(e) => setAdjReason(e.target.value)}
                  placeholder="Approved sibling discount / utility adjustment..."
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setAdjustTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Applying...' : 'Apply Manual Adjustment'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 5: VOID INVOICE */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Void Unpaid Invoice</h3>
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleVoidInvoice} className="p-6 space-y-4">
              <p className="text-xs text-slate-600">
                Voiding <strong className="text-slate-900">{voidTarget.invoiceNumber}</strong> sets
                balance due to 0.00 and frees any monthly rent lock for re-billing.
              </p>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Reason for Voiding
                </label>
                <textarea
                  required
                  minLength={3}
                  rows={2}
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="Issued under wrong room category..."
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setVoidTarget(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Voiding...' : 'Confirm Void'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER 6: RECORD EXPENSE */}
      {expenseOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full overflow-y-auto border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Record Operating Expense</h3>
              <button
                type="button"
                onClick={() => setExpenseOpen(false)}
                className="p-1 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateExpense} className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    required
                    value={expBranchId}
                    onChange={(e) => setExpBranchId(e.target.value)}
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
                  <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={expDate}
                    onChange={(e) => setExpDate(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                <select
                  value={expCategory}
                  onChange={(e) => setExpCategory(e.target.value as ExpenseRecord['category'])}
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
                <input
                  type="text"
                  required
                  value={expTitle}
                  onChange={(e) => setExpTitle(e.target.value)}
                  placeholder="December Electricity Bill — Block A"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amount ({expCurrency})
                  </label>
                  <input
                    type="text"
                    required
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="18500.00"
                    className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Method</label>
                  <select
                    value={expMethod}
                    onChange={(e) =>
                      setExpMethod(e.target.value as ExpenseRecord['paymentMethod'])
                    }
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Vendor / Payee (Optional)
                </label>
                <input
                  type="text"
                  value={expVendor}
                  onChange={(e) => setExpVendor(e.target.value)}
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Attach Private Vault Receipt (Optional)
                </label>
                <select
                  value={expReceiptFileId}
                  onChange={(e) => setExpReceiptFileId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="">None</option>
                  {files.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.originalName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={expNotes}
                  onChange={(e) => setExpNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setExpenseOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save Expense'}
                </button>
              </div>
            </form>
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
