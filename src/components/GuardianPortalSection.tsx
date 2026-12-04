import { useState } from 'react';
import { Printer, ShieldCheck } from 'lucide-react';
import type {
  GuardianPortalResponse,
  InvoiceRecord,
  OrganizationRecord,
  PaymentReceiptRecord,
} from '../lib/api.ts';
import { ReceiptPrintModal, type PrintableReceiptData } from './ReceiptPrintModal.tsx';
import {
  InvoicePrintModal,
  type PrintableInvoiceStatementData,
} from './InvoicePrintModal.tsx';

interface GuardianPortalSectionProps {
  activeOrg: OrganizationRecord | null;
  portalData: GuardianPortalResponse | null;
  invoices: InvoiceRecord[];
  payments: PaymentReceiptRecord[];
  loading: boolean;
}

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function formatLabel(value: string): string {
  return value
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

export function GuardianPortalSection({
  activeOrg,
  portalData,
  invoices,
  payments,
  loading,
}: GuardianPortalSectionProps) {
  const [selectedReceipt, setSelectedReceipt] = useState<PrintableReceiptData | null>(null);
  const [selectedStatement, setSelectedStatement] =
    useState<PrintableInvoiceStatementData | null>(null);
  const linked = portalData?.linkedResidents ?? [];
  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-teal-700 shrink-0 mt-0.5" />
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Guardian Stay & Billing Summary
            </h1>
            <p className="mt-1 text-xs text-slate-600 leading-relaxed max-w-2xl">
              Showing only explicitly linked resident accounts inside{' '}
              <strong className="font-medium text-slate-800">
                {activeOrg?.name || 'your organization'}
              </strong>
              . By hostel privacy policy, resident attendance logs, entry/exit movement registers,
              leave records, meal logs, and internal hostel operating expenses are strictly excluded
              from Guardian access.
            </p>
          </div>
        </div>
      </div>

      {loading ? (
        <div className="bg-white border border-slate-200 rounded-lg p-8 space-y-3">
          <div className="h-6 bg-slate-100 rounded animate-pulse w-1/3" />
          <div className="h-24 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : linked.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
          <p className="text-sm font-medium text-slate-900">No active resident links found</p>
          <p className="mt-1 text-xs text-slate-500">
            Contact the hostel manager or organization owner to link your account to your ward’s
            resident profile.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {linked.map((res) => {
            const wardInvoices = invoices.filter((inv) => inv.residentUserId === res.userId);
            const wardPayments = payments.filter((p) => p.residentUserId === res.userId);

            return (
              <div
                key={res.profileId}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden"
              >
                <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-mono text-slate-500">
                      {res.residentCode} · {res.relationshipType}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900">{res.fullName}</h2>
                  </div>
                  <div className="text-xs font-medium text-teal-700">
                    {res.branchName} ·{' '}
                    <span className="capitalize">{res.status.replace('_', ' ')}</span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200">
                  <div className="p-4">
                    <p className="text-xs text-slate-500">Agreed Monthly Rent</p>
                    <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                      {res.currency} {res.agreedMonthlyRent}
                    </p>
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500">Security Deposit Held</p>
                    <p className="mt-1 text-base font-semibold font-mono tabular-nums text-slate-900">
                      {res.currency} {res.securityDepositHeld}
                    </p>
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500">Check-In Date</p>
                    <p className="mt-1 text-sm font-medium font-mono tabular-nums text-slate-800">
                      {formatDate(res.checkInDate)}
                    </p>
                  </div>
                  <div className="p-4">
                    <p className="text-xs text-slate-500">
                      {res.depositRefundedAmount !== null
                        ? 'Deposit Refunded'
                        : 'Expected Check-Out'}
                    </p>
                    <p className="mt-1 text-sm font-medium font-mono tabular-nums text-slate-800">
                      {res.depositRefundedAmount !== null
                        ? `${res.currency} ${res.depositRefundedAmount}`
                        : res.expectedCheckOutDate || 'Ongoing Stay'}
                    </p>
                  </div>
                </div>

                {/* Linked Resident Invoices */}
                <div className="p-6 border-b border-slate-200">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Invoices & Dues
                    </h3>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {wardInvoices.length} invoice{wardInvoices.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {wardInvoices.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">
                      No invoices issued for this resident yet.
                    </p>
                  ) : (
                    <div className="mt-3 overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                            <th className="py-2 pr-4">Invoice #</th>
                            <th className="py-2 px-3">Type / Period</th>
                            <th className="py-2 px-3">Due Date</th>
                            <th className="py-2 px-3 text-right">Total</th>
                            <th className="py-2 px-3 text-right">Balance Due</th>
                            <th className="py-2 px-3 text-right">Status</th>
                            <th className="py-2 pl-3 text-right">Document</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 text-xs">
                          {wardInvoices.map((inv) => {
                            const isOverdue =
                              (inv.status === 'unpaid' || inv.status === 'partial') &&
                              inv.dueDate < todayIso;
                            return (
                              <tr key={inv.id} className="hover:bg-slate-50/60">
                                <td className="py-2.5 pr-4 font-mono text-slate-900 whitespace-nowrap">
                                  {inv.invoiceNumber}
                                </td>
                                <td className="py-2.5 px-3 text-slate-700 whitespace-nowrap">
                                  {formatLabel(inv.invoiceType)}
                                  {inv.billingMonth ? ` · ${inv.billingMonth}` : ''}
                                </td>
                                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                                  {inv.dueDate}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                                  {inv.currency} {inv.totalAmount}
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                                  {inv.currency} {inv.balanceDue}
                                </td>
                                <td className="py-2.5 px-3 text-right font-medium whitespace-nowrap">
                                  <span
                                    className={
                                      inv.status === 'paid'
                                        ? 'text-emerald-700'
                                        : inv.status === 'void'
                                          ? 'text-slate-400 line-through'
                                          : isOverdue
                                            ? 'text-rose-700'
                                            : 'text-amber-700'
                                    }
                                  >
                                    {inv.status === 'void'
                                      ? 'Void'
                                      : inv.status === 'paid'
                                        ? 'Paid'
                                        : isOverdue
                                          ? `${formatLabel(inv.status)} · Overdue`
                                          : formatLabel(inv.status)}
                                  </span>
                                </td>
                                <td className="py-2.5 pl-3 text-right whitespace-nowrap">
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
                                    className="font-sans text-xs font-medium text-teal-700 hover:text-teal-900 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                    <span>Statement</span>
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

                {/* Linked Resident Payment Receipts */}
                <div className="p-6 border-b border-slate-200">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      Payment Receipts
                    </h3>
                    <span className="text-xs font-mono text-slate-500 tabular-nums">
                      {wardPayments.length} receipt{wardPayments.length === 1 ? '' : 's'}
                    </span>
                  </div>
                  {wardPayments.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">No payment receipts recorded yet.</p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100">
                      {wardPayments.map((rcp) => {
                        const matchedInvoice = wardInvoices.find((inv) => inv.id === rcp.invoiceId);
                        return (
                          <div
                            key={rcp.id}
                            className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono font-medium text-slate-900">
                                {rcp.receiptNumber}
                              </span>
                              <span className="text-slate-400 mx-1.5">·</span>
                              <span className="font-mono text-slate-600">{rcp.invoiceNumber}</span>
                              <span className="text-slate-400 mx-1.5">·</span>
                              <span className="text-slate-600">
                                {formatLabel(rcp.paymentMethod)}
                                {rcp.referenceNumber ? ` (${rcp.referenceNumber})` : ''}
                              </span>
                            </div>
                            <div className="flex items-center gap-4 shrink-0 font-mono tabular-nums">
                              <span className="font-semibold text-emerald-700">
                                {rcp.currency} {rcp.amount}
                              </span>
                              <span className="text-slate-500">{formatDate(rcp.paidAt)}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedReceipt({
                                    organizationName: activeOrg?.name || 'Ezeyhostel',
                                    organizationSlug: activeOrg?.slug,
                                    branchName: res.branchName,
                                    receiptNumber: rcp.receiptNumber,
                                    invoiceNumber: rcp.invoiceNumber,
                                    billingMonth: matchedInvoice?.billingMonth,
                                    residentName: res.fullName,
                                    residentCode: res.residentCode,
                                    paymentMethod: rcp.paymentMethod,
                                    referenceNumber: rcp.referenceNumber,
                                    amount: rcp.amount,
                                    currency: rcp.currency,
                                    paidAt: rcp.paidAt,
                                    recordedByEmail: rcp.recordedByEmail,
                                    invoiceBalanceDue: matchedInvoice?.balanceDue,
                                    notes: rcp.notes,
                                  })
                                }
                                className="font-sans text-xs font-medium text-teal-700 hover:text-teal-900 inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Printer className="w-3.5 h-3.5" />
                                <span>Receipt</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Stay Milestones */}
                <div className="p-6">
                  <h3 className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    Stay Milestones
                  </h3>
                  {res.milestones.length === 0 ? (
                    <p className="mt-2 text-xs text-slate-500">No stay milestones recorded yet.</p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100">
                      {res.milestones.map((m) => (
                        <div
                          key={m.id}
                          className="py-2.5 flex items-start justify-between gap-4 text-xs"
                        >
                          <span className="text-slate-800">{m.summary}</span>
                          <span className="font-mono text-slate-500 tabular-nums shrink-0">
                            {formatDate(m.createdAt)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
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

