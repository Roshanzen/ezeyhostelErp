import { Printer, X } from 'lucide-react';

export interface PrintableReceiptData {
  organizationName: string;
  organizationSlug?: string | null;
  branchName: string;
  receiptNumber: string;
  invoiceNumber: string;
  billingMonth?: string | null;
  residentName: string;
  residentCode: string;
  paymentMethod: string;
  referenceNumber?: string | null;
  amount: string;
  currency: string;
  paidAt: string;
  recordedByEmail?: string | null;
  invoiceBalanceDue?: string | null;
  notes?: string | null;
}

interface ReceiptPrintModalProps {
  receipt: PrintableReceiptData | null;
  onClose: () => void;
}

function formatMethodLabel(method: string): string {
  return method
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ReceiptPrintModal({ receipt, onClose }: ReceiptPrintModalProps) {
  if (!receipt) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-4">
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between print-hide">
          <h3 className="text-base font-semibold text-slate-900">Official Payment Receipt</h3>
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
              aria-label="Close receipt preview"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-6 printable-receipt-sheet space-y-5 bg-white">
          <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
            <div>
              <p className="text-xs font-medium text-teal-700">Ezeyhostel ERP · Payment Receipt</p>
              <h4 className="mt-1 text-lg font-semibold text-slate-900">
                {receipt.organizationName}
              </h4>
              <p className="text-xs text-slate-500">
                Branch: {receipt.branchName}
                {receipt.organizationSlug ? ` · ${receipt.organizationSlug}` : ''}
              </p>
            </div>
            <div className="text-right font-mono">
              <div className="text-sm font-semibold text-slate-900">{receipt.receiptNumber}</div>
              <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                {formatDateTime(receipt.paidAt)}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4 text-xs">
            <div>
              <p className="text-slate-500">Received From</p>
              <p className="mt-0.5 text-sm font-medium text-slate-900">{receipt.residentName}</p>
              <p className="font-mono text-slate-500">{receipt.residentCode}</p>
            </div>
            <div className="text-right">
              <p className="text-slate-500">Applied Against Invoice</p>
              <p className="mt-0.5 text-sm font-mono font-medium text-slate-900">
                {receipt.invoiceNumber}
              </p>
              {receipt.billingMonth && (
                <p className="font-mono text-slate-500">Period: {receipt.billingMonth}</p>
              )}
            </div>
          </div>

          <div className="border border-slate-200 rounded-md divide-y divide-slate-100 text-xs">
            <div className="px-4 py-3 flex items-center justify-between">
              <span className="text-slate-600">Payment Method</span>
              <span className="font-medium text-slate-900">
                {formatMethodLabel(receipt.paymentMethod)}
              </span>
            </div>
            {receipt.referenceNumber && (
              <div className="px-4 py-3 flex items-center justify-between">
                <span className="text-slate-600">Transaction Reference</span>
                <span className="font-mono text-slate-900">{receipt.referenceNumber}</span>
              </div>
            )}
            <div className="px-4 py-3.5 bg-slate-50/80 flex items-center justify-between">
              <span className="font-semibold text-slate-900">Amount Paid</span>
              <span className="text-base font-semibold font-mono tabular-nums text-emerald-700">
                {receipt.currency} {receipt.amount}
              </span>
            </div>
            {receipt.invoiceBalanceDue !== undefined && receipt.invoiceBalanceDue !== null && (
              <div className="px-4 py-3 flex items-center justify-between">
                <span className="text-slate-600">Remaining Invoice Balance</span>
                <span className="font-mono tabular-nums font-medium text-slate-900">
                  {receipt.currency} {receipt.invoiceBalanceDue}
                </span>
              </div>
            )}
          </div>

          {receipt.notes && (
            <div className="text-xs text-slate-600">
              <span className="font-medium text-slate-700">Remarks: </span>
              {receipt.notes}
            </div>
          )}

          <div className="pt-3 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Recorded by: {receipt.recordedByEmail || 'Authorized Hostel Accounts'}
            </span>
            <span className="font-mono">Verified Ledger Record</span>
          </div>
        </div>
      </div>
    </div>
  );
}
