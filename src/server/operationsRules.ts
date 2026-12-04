import { centsToMoney, positiveMoneyToCents } from './financeRules.ts';
import { qtyToMillis } from './kitchenRules.ts';
import type { EffectiveRole } from '../shared/rbac.ts';

export type NoticeAudience = 'all_branch_members' | 'residents_only' | 'staff_only';
export type NoticePriority = 'normal' | 'important' | 'urgent';
export type MaintenanceCategory =
  | 'electrical'
  | 'plumbing'
  | 'furniture'
  | 'appliance'
  | 'internet_wifi'
  | 'sanitation'
  | 'security_lock'
  | 'other';
export type MaintenanceSeverity = 'low' | 'medium' | 'high' | 'critical';
export type MaintenanceStatus = 'open' | 'in_progress' | 'resolved' | 'cancelled';

const FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

export function escapeCsvCell(rawValue: unknown): string {
  const str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  // Neutralize spreadsheet formula injection payloads (=, +, -, @, tab, CR)
  const neutralized = FORMULA_PREFIX_REGEX.test(str.trimStart()) ? `'${str}` : str;
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`;
  }
  return neutralized;
}

export function buildSafeCsv(headers: string[], rows: unknown[][]): string {
  const headerLine = headers.map((h) => escapeCsvCell(h)).join(',');
  const dataLines = rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(','));
  return [headerLine, ...dataLines].join('\r\n');
}

export function validateMaintenanceTransition(
  currentStatus: MaintenanceStatus,
  nextStatus: MaintenanceStatus
):
  | { valid: true }
  | { valid: false; code: 'INVALID_MAINTENANCE_TRANSITION'; message: string } {
  if (currentStatus === nextStatus) {
    return { valid: true };
  }

  const allowed: Record<MaintenanceStatus, MaintenanceStatus[]> = {
    open: ['in_progress', 'resolved', 'cancelled'],
    in_progress: ['resolved', 'cancelled', 'open'],
    resolved: ['open'],
    cancelled: [],
  };

  if (!allowed[currentStatus].includes(nextStatus)) {
    return {
      valid: false,
      code: 'INVALID_MAINTENANCE_TRANSITION',
      message: `Cannot transition work order from '${currentStatus}' to '${nextStatus}'.`,
    };
  }

  return { valid: true };
}

export function validateNoticeVisibility(input: {
  audience: NoticeAudience;
  viewerRole: EffectiveRole;
  expiresOn: string | null;
  isArchived: boolean;
  todayIso: string;
}): boolean {
  if (input.isArchived) return false;
  if (input.viewerRole === 'guardian') return false;

  const isStaffManager =
    input.viewerRole === 'platform_super_admin' ||
    input.viewerRole === 'organization_owner' ||
    input.viewerRole === 'manager' ||
    input.viewerRole === 'warden';

  // Managers/Wardens see even recently expired notices in their board for archiving/review
  if (!isStaffManager && input.expiresOn && input.expiresOn < input.todayIso) {
    return false;
  }

  if (input.audience === 'staff_only') {
    return isStaffManager || input.viewerRole === 'kitchen_staff';
  }
  if (input.audience === 'residents_only') {
    return isStaffManager || input.viewerRole === 'resident';
  }
  return true;
}

export function computePantryValuationSummary(
  items: Array<{
    quantityOnHand: string;
    reorderLevel: string;
    lastUnitCost: string;
  }>
): {
  totalItems: number;
  lowStockItems: number;
  totalValuation: string;
} {
  let totalValuationCents = 0n;
  let lowStockItems = 0;

  for (const item of items) {
    const qtyMillis = qtyToMillis(item.quantityOnHand) ?? 0n;
    const reorderMillis = qtyToMillis(item.reorderLevel) ?? 0n;
    if (qtyMillis <= reorderMillis) {
      lowStockItems += 1;
    }

    const rawCost = String(item.lastUnitCost).trim();
    const costCents =
      rawCost === '' || rawCost === '0' || rawCost === '0.00'
        ? 0n
        : (positiveMoneyToCents(rawCost) ?? 0n);

    // qtyMillis is 10^-3 units; (qtyMillis * costCents) rounded half-up / 1000n = exact cents
    totalValuationCents += (qtyMillis * costCents + 500n) / 1000n;
  }

  return {
    totalItems: items.length,
    lowStockItems,
    totalValuation: centsToMoney(totalValuationCents),
  };
}
