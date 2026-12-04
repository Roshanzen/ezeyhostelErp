import { type EffectiveRole } from '../shared/rbac.ts';

export interface ResolveResidentTargetInput {
  actorUserId: string;
  actorEffectiveRole: EffectiveRole;
  requestedResidentUserId?: string | null;
}

export type ResolveResidentTargetResult =
  | {
      allowed: true;
      mode: 'self' | 'staff_inspect';
      targetResidentUserId: string | null;
    }
  | {
      allowed: false;
      statusCode: 403;
      code: 'RESIDENT_SELF_ONLY';
      message: string;
    };

export function resolveResidentPortalTarget(
  input: ResolveResidentTargetInput
): ResolveResidentTargetResult {
  if (input.actorEffectiveRole === 'resident') {
    const requested = input.requestedResidentUserId?.trim() || null;
    if (requested && requested !== input.actorUserId) {
      return {
        allowed: false,
        statusCode: 403,
        code: 'RESIDENT_SELF_ONLY',
        message: 'Residents can strictly inspect their own stay, billing, meal, and attendance records.',
      };
    }
    return {
      allowed: true,
      mode: 'self',
      targetResidentUserId: input.actorUserId,
    };
  }

  return {
    allowed: true,
    mode: 'staff_inspect',
    targetResidentUserId: input.requestedResidentUserId?.trim() || null,
  };
}

export interface ResidentPortalInvoiceMetricInput {
  status: 'unpaid' | 'partial' | 'paid' | 'void';
  totalAmount: string;
  paidAmount: string;
  balanceDue: string;
  dueDate: string;
}

export interface ResidentPortalMetricsResult {
  totalBilled: string;
  totalPaid: string;
  balanceDue: string;
  overdueCount: number;
  openInvoiceCount: number;
}

function parseMoneyToCents(raw: string): bigint {
  const cleaned = raw.trim();
  const neg = cleaned.startsWith('-');
  const unsigned = neg ? cleaned.slice(1) : cleaned;
  const [wholeRaw, fracRaw = ''] = unsigned.split('.');
  const whole = /^\d+$/.test(wholeRaw) ? BigInt(wholeRaw) : 0n;
  const fracDigits = fracRaw.replace(/\D/g, '').padEnd(2, '0').slice(0, 2);
  const cents = whole * 100n + BigInt(fracDigits || '0');
  return neg ? -cents : cents;
}

function formatCents(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

export function computeResidentPortalMetrics(
  invoicesList: ResidentPortalInvoiceMetricInput[],
  todayIso: string
): ResidentPortalMetricsResult {
  let billedCents = 0n;
  let paidCents = 0n;
  let balanceCents = 0n;
  let overdueCount = 0;
  let openInvoiceCount = 0;

  for (const inv of invoicesList) {
    if (inv.status === 'void') continue;
    billedCents += parseMoneyToCents(inv.totalAmount);
    paidCents += parseMoneyToCents(inv.paidAmount);
    balanceCents += parseMoneyToCents(inv.balanceDue);
    if (inv.status === 'unpaid' || inv.status === 'partial') {
      openInvoiceCount += 1;
      if (inv.dueDate < todayIso) {
        overdueCount += 1;
      }
    }
  }

  return {
    totalBilled: formatCents(billedCents),
    totalPaid: formatCents(paidCents),
    balanceDue: formatCents(balanceCents),
    overdueCount,
    openInvoiceCount,
  };
}
