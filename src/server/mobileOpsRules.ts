import type { EffectiveRole } from '../shared/rbac.ts';

export const SOS_DISCLAIMER =
  'App alerts do not guarantee emergency response. Call emergency services immediately in danger.';

export type LaundryOrderStatus =
  | 'requested'
  | 'picked_up'
  | 'washing'
  | 'ready'
  | 'delivered'
  | 'cancelled';

export type SosStatus = 'open' | 'acknowledged' | 'resolved';

export function computeLaundryTotalCents(params: {
  perKgRateCents: bigint;
  heavyItemRateCents: bigint;
  washKg: number;
  jacketCount: number;
}): { ok: true; totalCents: bigint } | { ok: false; code: string; message: string } {
  if (!Number.isInteger(params.washKg) || params.washKg < 0) {
    return {
      ok: false,
      code: 'INVALID_LAUNDRY_QUANTITY',
      message: 'Wash weight must be a non-negative whole number.',
    };
  }
  if (!Number.isInteger(params.jacketCount) || params.jacketCount < 0) {
    return {
      ok: false,
      code: 'INVALID_LAUNDRY_QUANTITY',
      message: 'Heavy item count must be a non-negative whole number.',
    };
  }
  if (params.washKg === 0 && params.jacketCount === 0) {
    return {
      ok: false,
      code: 'EMPTY_LAUNDRY_ORDER',
      message: 'Select at least 1 kg wash or 1 heavy item.',
    };
  }

  const totalCents =
    params.perKgRateCents * BigInt(params.washKg) +
    params.heavyItemRateCents * BigInt(params.jacketCount);

  if (totalCents <= 0n) {
    return {
      ok: false,
      code: 'INVALID_LAUNDRY_TOTAL',
      message: 'Computed laundry order total must be positive.',
    };
  }

  return { ok: true, totalCents };
}

export function deriveLaundryPayerIdentity(effectiveRole: EffectiveRole): string {
  switch (effectiveRole) {
    case 'warden':
    case 'manager':
    case 'organization_owner':
    case 'platform_super_admin':
      return 'Staff / Hostel Bulk Linen';
    case 'guardian':
      return 'Guardian';
    default:
      return 'Resident';
  }
}

export function validateLaundryTransition(
  current: LaundryOrderStatus,
  next: LaundryOrderStatus
): { ok: true } | { ok: false; code: string; message: string } {
  if (current === next) return { ok: true };
  if (current === 'delivered' || current === 'cancelled') {
    return {
      ok: false,
      code: 'LAUNDRY_ORDER_FINALIZED',
      message: `Cannot transition laundry order from '${current}' to '${next}'.`,
    };
  }
  const allowed: Record<LaundryOrderStatus, LaundryOrderStatus[]> = {
    requested: ['picked_up', 'washing', 'cancelled'],
    picked_up: ['washing', 'ready', 'cancelled'],
    washing: ['ready', 'delivered', 'cancelled'],
    ready: ['delivered', 'cancelled'],
    delivered: [],
    cancelled: [],
  };
  if (!allowed[current].includes(next)) {
    return {
      ok: false,
      code: 'INVALID_LAUNDRY_TRANSITION',
      message: `Transition from '${current}' to '${next}' is not allowed.`,
    };
  }
  return { ok: true };
}

export function validateSosTransition(
  current: SosStatus,
  next: SosStatus
): { ok: true } | { ok: false; code: string; message: string } {
  if (current === next) return { ok: true };
  if (current === 'resolved') {
    return {
      ok: false,
      code: 'SOS_ALREADY_RESOLVED',
      message: 'Resolved SOS alerts cannot be reopened.',
    };
  }
  if (current === 'open' && (next === 'acknowledged' || next === 'resolved')) {
    return { ok: true };
  }
  if (current === 'acknowledged' && next === 'resolved') {
    return { ok: true };
  }
  return {
    ok: false,
    code: 'INVALID_SOS_TRANSITION',
    message: `Cannot transition SOS alert from '${current}' to '${next}'.`,
  };
}

export function validatePaymentProofDecision(params: {
  currentStatus: 'pending_verification' | 'approved' | 'rejected';
  decision: 'approved' | 'rejected';
  rejectionReason?: string | null;
}): { ok: true } | { ok: false; code: string; message: string } {
  if (params.currentStatus !== 'pending_verification') {
    return {
      ok: false,
      code: 'PROOF_ALREADY_REVIEWED',
      message: `Payment proof is already '${params.currentStatus}'.`,
    };
  }
  if (params.decision === 'rejected' && (!params.rejectionReason || !params.rejectionReason.trim())) {
    return {
      ok: false,
      code: 'REJECTION_REASON_REQUIRED',
      message: 'A rejection reason is required when rejecting a payment proof.',
    };
  }
  return { ok: true };
}

function escapePdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

/**
 * Generates a minimal valid single-page PDF receipt/statement without native dependencies.
 */
export function buildReceiptPdfBuffer(lines: string[]): Buffer {
  const safeLines = lines.slice(0, 32).map(escapePdfText);
  const textCommands = [
    'BT',
    '/F1 11 Tf',
    '50 760 Td',
    '16 TL',
    ...safeLines.map((line, index) => (index === 0 ? `(${line}) Tj` : `T* (${line}) Tj`)),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(textCommands, 'utf8')} >>\nstream\n${textCommands}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}
