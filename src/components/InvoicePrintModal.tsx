import { Printer, X } from 'lucide-react';
import type { InvoiceAdjustmentRecord } from '../lib/api.ts';

export interface PrintableInvoiceStatementData {
  organizationName: string;
  organizationSlug?: string | null;
  branchName: string;
  branchCode?: string | null;
  invoiceNumber: string;
  invoiceType: string;
  billingMonth?: string | null;
  issueDate: string;
  dueDate: string;
  residentName: string;
  residentCode: string;
  residentEmail?: string | null;
  currency: string;
  baseAmount: string;
  adjustmentAmount: string;
  totalAmount: string;
  paidAmount: string;
  balanceDue: string;
  status: 'unpaid' | 'partial' | 'paid' | 'void';
  notes?: string | null;
  voidReason?: string | null;
  adjustments?: InvoiceAdjustmentRecord[];
}

interface InvoicePrintModalProps {
  invoice: PrintableInvoiceStatementData | null;
  onClose: () => void;
}

function formatLabel(value: string): string {
  return value
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function formatDate(iso: string): string {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function InvoicePrintModal({ invoice, onClose }: InvoicePrintModalProps) {
  if (!invoice) return null;

  const adjustments = invoice.adjustments ?? [];
  const hasNonZeroAdjustment =
    invoice.adjustmentAmount !== '0.00' &&
    invoice.adjustmentAmount !== '-0.00' &&
    adjustments.length === 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between print-hide shrink-0">
          <h3 className="text-base font-semibold text-slate-900">
            Itemized Invoice & Fee Statement
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 rounded-md bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print / Save PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              aria-label="Close invoice statement preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 printable-receipt-sheet space-y-5 bg-white overflow-y-auto">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-medium text-teal-700">
                Ezeyhostel ERP · Official Fee Statement
              </p>
              <h4 className="mt-1 text-lg font-semibold text-slate-900">
                {invoice.organizationName}
              </h4>
              <p className="text-xs text-slate-500">
                Branch: {invoice.branchName}
                {invoice.branchCode ? ` (${invoice.branchCode})` : ''}
                {invoice.organizationSlug ? ` · ${invoice.organizationSlug}` : ''}
              </p>
            </div>
            <div className="text-right">
              <div className="font-mono text-sm font-semibold text-slate-900">
                {invoice.invoiceNumber}
              </div>
              <div
                className={`text-xs font-semibold uppercase tracking-wide mt-0.5 ${
                  invoice.status === 'paid'
                    ? 'text-emerald-700'
                    : invoice.status === 'void'
                      ? 'text-slate-400 line-through'
                      : 'text-amber-700'
                }`}
              >
                {invoice.status}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div>
              <p className="text-slate-500">Billed To</p>
              <p className="mt-0.5 text-sm font-medium text-slate-900">{invoice.residentName}</p>
              <p className="font-mono text-slate-500">
                {invoice.residentCode}
                {invoice.residentEmail ? ` · ${invoice.residentEmail}` : ''}
              </p>
            </div>
            <div className="text-right space-y-0.5">
              <p className="text-slate-500">
                Category:{' '}
                <span className="font-medium text-slate-900">
                  {formatLabel(invoice.invoiceType)}
                </span>
                {invoice.billingMonth ? (
                  <span className="font-mono text-slate-700"> ({invoice.billingMonth})</span>
                ) : null}
              </p>
              <p className="text-slate-500 font-mono tabular-nums">
                Issued: <span className="text-slate-800">{invoice.issueDate}</span>
              </p>
              <p className="text-slate-500 font-mono tabular-nums">
                Due: <span className="text-slate-900 font-medium">{invoice.dueDate}</span>
              </p>
            </div>
          </div>

          <div className="border border-slate-200 rounded-md overflow-hidden text-xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-medium">
                  <th className="py-2.5 px-4">Description</th>
                  <th className="py-2.5 px-4 text-right">Amount ({invoice.currency})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr>
                  <td className="py-3 px-4">
                    <div className="font-medium text-slate-900">
                      Base Charge — {formatLabel(invoice.invoiceType)}
                      {invoice.billingMonth ? ` (${invoice.billingMonth})` : ''}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-900">
                    {invoice.baseAmount}
                  </td>
                </tr>

                {adjustments.map((adj) => {
                  const isNegative = adj.signedDelta.startsWith('-');
                  return (
                    <tr key={adj.id}>
                      <td className="py-2.5 px-4">
                        <div className="text-slate-800">
                          {formatLabel(adj.adjustmentType)}: {adj.reason}
                        </div>
                        <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                          {formatDate(adj.createdAt)}
                          {adj.createdByEmail ? ` · ${adj.createdByEmail}` : ''}
                        </div>
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-mono tabular-nums ${
                          isNegative ? 'text-emerald-700' : 'text-slate-900'
                        }`}
                      >
                        {isNegative ? adj.signedDelta : `+${adj.signedDelta}`}
                      </td>
                    </tr>
                  );
                })}

                {hasNonZeroAdjustment && (
                  <tr>
                    <td className="py-2.5 px-4 text-slate-700">
                      Net Manual Ledger Adjustments
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-800">
                      {invoice.adjustmentAmount.startsWith('-')
                        ? invoice.adjustmentAmount
                        : `+${invoice.adjustmentAmount}`}
                    </td>
                  </tr>
                )}

                <tr className="bg-slate-50/70 font-medium">
                  <td className="py-2.5 px-4 text-slate-700">Total Billed Amount</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-900">
                    {invoice.currency} {invoice.totalAmount}
                  </td>
                </tr>
                <tr>
                  <td className="py-2.5 px-4 text-slate-600">Payments Applied</td>
                  <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700">
                    -{invoice.currency} {invoice.paidAmount}
                  </td>
                </tr>
                <tr className="bg-slate-50 font-semibold border-t border-slate-200">
                  <td className="py-3 px-4 text-slate-900">Balance Due</td>
                  <td className="py-3 px-4 text-right text-sm font-mono tabular-nums text-slate-900">
                    {invoice.currency} {invoice.balanceDue}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {invoice.notes && (
            <div className="text-xs text-slate-600">
              <span className="font-medium text-slate-700">Notes: </span>
              {invoice.notes}
            </div>
          )}

          {invoice.status === 'void' && invoice.voidReason && (
            <div className="p-3 rounded-md bg-slate-50 border border-slate-200 text-xs text-slate-600">
              <span className="font-medium text-slate-800">Voided Reason: </span>
              {invoice.voidReason}
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <span>Manual ledger adjustments only · Zero automated late fees</span>
            <span className="font-mono">Ezeyhostel Financial Statement</span>
          </div>
        </div>
      </div>
    </div>
  );
}
