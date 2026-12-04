import { normalizeDecimalMoney } from './hostelRules.ts';

export type InvoiceStatus = 'unpaid' | 'partial' | 'paid' | 'void';
export type ManualAdjustmentType = 'manual_charge' | 'manual_discount' | 'manual_credit';

const SIGNED_DECIMAL_REGEX = /^-?\d{1,10}(?:\.\d{1,2})?$/;

export function positiveMoneyToCents(raw: string | number): bigint | null {
  const norm = normalizeDecimalMoney(raw);
  if (!norm) return null;
  const [whole, frac = '00'] = norm.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
}

export function signedMoneyToCents(raw: string | number): bigint | null {
  const str = typeof raw === 'number' ? raw.toFixed(2) : raw.trim();
  if (!SIGNED_DECIMAL_REGEX.test(str)) return null;
  const neg = str.startsWith('-');
  const unsigned = neg ? str.slice(1) : str;
  const [whole, frac = ''] = unsigned.split('.');
  const cents = BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
  return neg ? -cents : cents;
}

export function centsToMoney(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function buildMonthlyRentLock(
  organizationId: string,
  residentUserId: string,
  billingMonth: string
): string {
  return `${organizationId}:${residentUserId}:${billingMonth}`;
}

export function applyManualAdjustment(input: {
  invoiceStatus: InvoiceStatus;
  baseAmount: string;
  currentAdjustmentAmount: string;
  paidAmount: string;
  adjustmentType: ManualAdjustmentType;
  amount: string | number;
}): {
  valid: boolean;
  code?: string;
  message?: string;
  normalizedAmount?: string;
  signedDelta?: string;
  newAdjustmentAmount?: string;
  newTotalAmount?: string;
  newBalanceDue?: string;
  newStatus?: InvoiceStatus;
} {
  if (input.invoiceStatus === 'void') {
    return {
      valid: false,
      code: 'INVOICE_VOIDED',
      message: 'Cannot apply adjustments to a voided invoice.',
    };
  }

  const adjCents = positiveMoneyToCents(input.amount);
  if (adjCents === null || adjCents <= 0n) {
    return {
      valid: false,
      code: 'INVALID_ADJUSTMENT_AMOUNT',
      message: 'Adjustment amount must be a positive decimal greater than 0.00.',
    };
  }

  const baseCents = positiveMoneyToCents(input.baseAmount);
  const currentAdjCents = signedMoneyToCents(input.currentAdjustmentAmount);
  const paidCents = positiveMoneyToCents(input.paidAmount);
  if (baseCents === null || currentAdjCents === null || paidCents === null) {
    return {
      valid: false,
      code: 'INVALID_INVOICE_AMOUNTS',
      message: 'Invoice contains invalid monetary figures.',
    };
  }

  const deltaCents = input.adjustmentType === 'manual_charge' ? adjCents : -adjCents;
  const newAdjCents = currentAdjCents + deltaCents;
  const newTotalCents = baseCents + newAdjCents;

  if (newTotalCents < 0n) {
    return {
      valid: false,
      code: 'NEGATIVE_INVOICE_TOTAL',
      message: 'Manual discount or credit cannot reduce the invoice total below 0.00.',
    };
  }

  if (newTotalCents < paidCents) {
    return {
      valid: false,
      code: 'ADJUSTMENT_BELOW_PAID_AMOUNT',
      message: 'Adjustment cannot reduce the invoice total below the amount already paid.',
    };
  }

  const newBalanceCents = newTotalCents - paidCents;
  const newStatus: InvoiceStatus =
    newBalanceCents === 0n ? 'paid' : paidCents > 0n ? 'partial' : 'unpaid';

  return {
    valid: true,
    normalizedAmount: centsToMoney(adjCents),
    signedDelta: centsToMoney(deltaCents),
    newAdjustmentAmount: centsToMoney(newAdjCents),
    newTotalAmount: centsToMoney(newTotalCents),
    newBalanceDue: centsToMoney(newBalanceCents),
    newStatus,
  };
}

export function applyPaymentToInvoice(input: {
  invoiceStatus: InvoiceStatus;
  totalAmount: string;
  currentPaidAmount: string;
  paymentAmount: string | number;
}): {
  valid: boolean;
  code?: string;
  message?: string;
  normalizedPayment?: string;
  newPaidAmount?: string;
  newBalanceDue?: string;
  newStatus?: InvoiceStatus;
} {
  if (input.invoiceStatus === 'void') {
    return {
      valid: false,
      code: 'INVOICE_VOIDED',
      message: 'Cannot record payment against a voided invoice.',
    };
  }
  if (input.invoiceStatus === 'paid') {
    return {
      valid: false,
      code: 'INVOICE_ALREADY_PAID',
      message: 'This invoice is already fully settled.',
    };
  }

  const payCents = positiveMoneyToCents(input.paymentAmount);
  if (payCents === null || payCents <= 0n) {
    return {
      valid: false,
      code: 'INVALID_PAYMENT_AMOUNT',
      message: 'Payment amount must be a positive decimal greater than 0.00.',
    };
  }

  const totalCents = positiveMoneyToCents(input.totalAmount);
  const paidCents = positiveMoneyToCents(input.currentPaidAmount);
  if (totalCents === null || paidCents === null) {
    return {
      valid: false,
      code: 'INVALID_INVOICE_AMOUNTS',
      message: 'Invoice contains invalid monetary figures.',
    };
  }

  const currentBalanceCents = totalCents - paidCents;
  if (payCents > currentBalanceCents) {
    return {
      valid: false,
      code: 'PAYMENT_EXCEEDS_BALANCE',
      message: `Payment amount (${centsToMoney(payCents)}) exceeds remaining balance due (${centsToMoney(currentBalanceCents)}).`,
    };
  }

  const newPaidCents = paidCents + payCents;
  const newBalanceCents = totalCents - newPaidCents;
  const newStatus: InvoiceStatus = newBalanceCents === 0n ? 'paid' : 'partial';

  return {
    valid: true,
    normalizedPayment: centsToMoney(payCents),
    newPaidAmount: centsToMoney(newPaidCents),
    newBalanceDue: centsToMoney(newBalanceCents),
    newStatus,
  };
}

export function canVoidInvoice(input: {
  invoiceStatus: InvoiceStatus;
  paidAmount: string;
}): { allowed: boolean; code?: string; message?: string } {
  if (input.invoiceStatus === 'void') {
    return {
      allowed: false,
      code: 'ALREADY_VOID',
      message: 'Invoice has already been voided.',
    };
  }
  const paidCents = positiveMoneyToCents(input.paidAmount) ?? 0n;
  if (paidCents > 0n) {
    return {
      allowed: false,
      code: 'CANNOT_VOID_PAID_INVOICE',
      message: 'Invoices with recorded payments cannot be voided; issue a manual credit adjustment instead.',
    };
  }
  return { allowed: true };
}

export interface FinancialSummaryOutput {
  totalInvoiced: string;
  totalCollected: string;
  totalReceivables: string;
  overdueBalance: string;
  overdueInvoiceCount: number;
  totalExpenses: string;
  netOperatingSurplus: string;
  activeInvoiceCount: number;
  paidInvoiceCount: number;
  expenseCount: number;
}

export function computeFinancialSummary(
  invoiceRows: Array<{
    status: InvoiceStatus;
    dueDate: string;
    totalAmount: string;
    paidAmount: string;
    balanceDue: string;
  }>,
  expenseRows: Array<{
    status: 'recorded' | 'approved' | 'voided';
    amount: string;
  }>,
  todayIso: string
): FinancialSummaryOutput {
  let invoiced = 0n;
  let collected = 0n;
  let receivables = 0n;
  let overdue = 0n;
  let overdueCount = 0;
  let activeCount = 0;
  let paidCount = 0;

  for (const inv of invoiceRows) {
    if (inv.status === 'void') continue;
    activeCount += 1;
    if (inv.status === 'paid') paidCount += 1;
    const tot = positiveMoneyToCents(inv.totalAmount) ?? 0n;
    const paid = positiveMoneyToCents(inv.paidAmount) ?? 0n;
    const bal = positiveMoneyToCents(inv.balanceDue) ?? 0n;
    invoiced += tot;
    collected += paid;
    receivables += bal;
    if (bal > 0n && inv.dueDate < todayIso) {
      overdue += bal;
      overdueCount += 1;
    }
  }

  let expenseTotal = 0n;
  let expenseCount = 0;
  for (const exp of expenseRows) {
    if (exp.status === 'voided') continue;
    expenseCount += 1;
    expenseTotal += positiveMoneyToCents(exp.amount) ?? 0n;
  }

  return {
    totalInvoiced: centsToMoney(invoiced),
    totalCollected: centsToMoney(collected),
    totalReceivables: centsToMoney(receivables),
    overdueBalance: centsToMoney(overdue),
    overdueInvoiceCount: overdueCount,
    totalExpenses: centsToMoney(expenseTotal),
    netOperatingSurplus: centsToMoney(collected - expenseTotal),
    activeInvoiceCount: activeCount,
    paidInvoiceCount: paidCount,
    expenseCount,
  };
}
