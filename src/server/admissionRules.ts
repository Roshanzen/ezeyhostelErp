import { normalizeDecimalMoney } from './hostelRules.ts';

export type AdmissionStatus =
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'checked_in'
  | 'rejected'
  | 'withdrawn'
  | 'checked_out';

export type KycStatus = 'pending' | 'verified' | 'rejected';

export type ResidentStatus = 'onboarding' | 'active' | 'notice_period' | 'checked_out';

const ALLOWED_MANUAL_ADMISSION_TRANSITIONS: Record<AdmissionStatus, AdmissionStatus[]> = {
  submitted: ['under_review', 'approved', 'rejected', 'withdrawn'],
  under_review: ['approved', 'rejected', 'withdrawn'],
  approved: ['withdrawn'],
  checked_in: [],
  rejected: [],
  withdrawn: [],
  checked_out: [],
};

export function validateAdmissionStatusTransition(
  current: AdmissionStatus,
  next: AdmissionStatus
): { valid: boolean; code?: string; message?: string } {
  if (current === next) {
    return { valid: true };
  }
  if (next === 'checked_in') {
    return {
      valid: false,
      code: 'USE_CHECKIN_ENDPOINT',
      message: 'Check-in must be executed through the atomic bed check-in workflow.',
    };
  }
  if (next === 'checked_out') {
    return {
      valid: false,
      code: 'USE_CHECKOUT_ENDPOINT',
      message: 'Check-out must be executed through the atomic resident check-out workflow.',
    };
  }
  const allowed = ALLOWED_MANUAL_ADMISSION_TRANSITIONS[current] ?? [];
  if (!allowed.includes(next)) {
    return {
      valid: false,
      code: 'INVALID_ADMISSION_TRANSITION',
      message: `Cannot transition admission from '${current}' to '${next}'.`,
    };
  }
  return { valid: true };
}

export interface CheckInEligibilityInput {
  admissionStatus: AdmissionStatus;
  kycStatus: KycStatus;
  requireKycVerified: boolean;
  bedStatus: 'available' | 'reserved' | 'occupied' | 'maintenance' | 'out_of_service';
  roomStatus: 'active' | 'maintenance' | 'inactive';
  buildingStatus: 'active' | 'maintenance' | 'archived';
  admissionBranchId: string;
  bedBranchId: string;
  residentAlreadyHasActiveBed: boolean;
}

export function validateCheckInEligibility(input: CheckInEligibilityInput): {
  allowed: boolean;
  code?: string;
  message?: string;
} {
  if (input.admissionStatus !== 'approved') {
    return {
      allowed: false,
      code: 'APPLICATION_NOT_APPROVED',
      message: `Admission must be 'approved' before check-in (current status: '${input.admissionStatus}').`,
    };
  }
  if (input.requireKycVerified && input.kycStatus !== 'verified') {
    return {
      allowed: false,
      code: 'KYC_VERIFICATION_REQUIRED',
      message: 'Applicant KYC must be verified before completing check-in.',
    };
  }
  if (input.admissionBranchId !== input.bedBranchId) {
    return {
      allowed: false,
      code: 'BED_BRANCH_MISMATCH',
      message: 'Selected bed belongs to a different branch than the admission application.',
    };
  }
  if (input.buildingStatus !== 'active') {
    return {
      allowed: false,
      code: 'BUILDING_INACTIVE',
      message: 'Selected bed belongs to a building that is not active.',
    };
  }
  if (input.roomStatus !== 'active') {
    return {
      allowed: false,
      code: 'ROOM_INACTIVE',
      message: 'Selected bed belongs to a room that is not active.',
    };
  }
  if (input.bedStatus !== 'available') {
    return {
      allowed: false,
      code: 'BED_NOT_AVAILABLE',
      message: `Selected bed is '${input.bedStatus}' and cannot be used for check-in.`,
    };
  }
  if (input.residentAlreadyHasActiveBed) {
    return {
      allowed: false,
      code: 'RESIDENT_ALREADY_OCCUPYING_BED',
      message: 'Resident already holds an active bed allocation in this organization.',
    };
  }
  return { allowed: true };
}

export interface BedTransferEligibilityInput {
  residentStatus: ResidentStatus;
  sourceBedId: string | null;
  targetBedId: string;
  targetBedStatus: 'available' | 'reserved' | 'occupied' | 'maintenance' | 'out_of_service';
  targetRoomStatus: 'active' | 'maintenance' | 'inactive';
  targetBuildingStatus: 'active' | 'maintenance' | 'archived';
  sourceBranchId: string;
  targetBranchId: string;
  callerAllowedBranchIds: 'all' | string[];
}

export function validateBedTransferEligibility(input: BedTransferEligibilityInput): {
  allowed: boolean;
  code?: string;
  message?: string;
} {
  if (input.residentStatus !== 'active' && input.residentStatus !== 'notice_period') {
    return {
      allowed: false,
      code: 'RESIDENT_NOT_ACTIVE',
      message: `Only active residents can be transferred (current status: '${input.residentStatus}').`,
    };
  }
  if (!input.sourceBedId) {
    return {
      allowed: false,
      code: 'NO_ACTIVE_BED',
      message: 'Resident does not currently hold an active bed to transfer from.',
    };
  }
  if (input.sourceBedId === input.targetBedId) {
    return {
      allowed: false,
      code: 'SAME_BED_TRANSFER',
      message: 'Target bed must be different from the resident’s current bed.',
    };
  }
  if (
    input.callerAllowedBranchIds !== 'all' &&
    (!input.callerAllowedBranchIds.includes(input.sourceBranchId) ||
      !input.callerAllowedBranchIds.includes(input.targetBranchId))
  ) {
    return {
      allowed: false,
      code: 'CROSS_BRANCH_TRANSFER_DENIED',
      message: 'You are not authorized to transfer residents outside your assigned branch scope.',
    };
  }
  if (input.targetBuildingStatus !== 'active') {
    return {
      allowed: false,
      code: 'TARGET_BUILDING_INACTIVE',
      message: 'Target building is not active.',
    };
  }
  if (input.targetRoomStatus !== 'active') {
    return {
      allowed: false,
      code: 'TARGET_ROOM_INACTIVE',
      message: 'Target room is not active.',
    };
  }
  if (input.targetBedStatus !== 'available') {
    return {
      allowed: false,
      code: 'TARGET_BED_UNAVAILABLE',
      message: `Target bed is '${input.targetBedStatus}' and cannot receive a transfer.`,
    };
  }
  return { allowed: true };
}

function moneyToCents(normalized: string): bigint {
  const [whole, frac = '00'] = normalized.split('.');
  return BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0').slice(0, 2));
}

function centsToMoney(cents: bigint): string {
  const sign = cents < 0n ? '-' : '';
  const abs = cents < 0n ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${sign}${whole}.${frac}`;
}

/**
 * Computes manual security deposit refund at check-out using exact BigInt cents.
 * SRS compliance: Zero automatic late fees; any deduction must be explicitly entered and justified.
 */
export function computeManualDepositSettlement(input: {
  securityDepositHeld: string;
  manualDeductionAmount: string;
}): {
  valid: boolean;
  code?: string;
  message?: string;
  held?: string;
  manualDeduction?: string;
  refundAmount?: string;
} {
  const heldNorm = normalizeDecimalMoney(input.securityDepositHeld);
  const deductNorm = normalizeDecimalMoney(input.manualDeductionAmount);

  if (!heldNorm || !deductNorm) {
    return {
      valid: false,
      code: 'INVALID_MONETARY_AMOUNT',
      message: 'Deposit and manual deduction must be valid non-negative decimal amounts.',
    };
  }

  const heldCents = moneyToCents(heldNorm);
  const deductCents = moneyToCents(deductNorm);

  if (deductCents > heldCents) {
    return {
      valid: false,
      code: 'DEDUCTION_EXCEEDS_DEPOSIT',
      message: 'Manual deduction cannot exceed the security deposit held.',
    };
  }

  const refundCents = heldCents - deductCents;
  return {
    valid: true,
    held: heldNorm,
    manualDeduction: deductNorm,
    refundAmount: centsToMoney(refundCents),
  };
}

/**
 * Deterministic UUID sort order to prevent PostgreSQL deadlocks when locking two beds with FOR UPDATE.
 */
export function sortIdsForDeterministicLock(idA: string, idB: string): [string, string] {
  return idA < idB ? [idA, idB] : [idB, idA];
}

/**
 * Guardian linked-resident guard: Guardians may ONLY inspect residents with an active link.
 */
export function evaluateGuardianResidentAccess(params: {
  guardianUserId: string;
  targetResidentUserId: string;
  organizationId: string;
  links: Array<{
    organizationId: string;
    guardianUserId: string;
    residentUserId: string;
    status: 'active' | 'revoked';
  }>;
}): boolean {
  return params.links.some(
    (link) =>
      link.organizationId === params.organizationId &&
      link.guardianUserId === params.guardianUserId &&
      link.residentUserId === params.targetResidentUserId &&
      link.status === 'active'
  );
}
