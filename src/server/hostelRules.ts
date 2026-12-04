const DECIMAL_MONEY_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

export function normalizeDecimalMoney(raw: string | number): string | null {
  const str = typeof raw === 'number' ? raw.toFixed(2) : raw.trim();
  if (!DECIMAL_MONEY_REGEX.test(str)) {
    return null;
  }
  const [wholePart, fracPart = ''] = str.split('.');
  const cleanWhole = wholePart.replace(/^0+(?=\d)/, '') || '0';
  const paddedFrac = (fracPart + '00').slice(0, 2);
  return `${cleanWhole}.${paddedFrac}`;
}

export function resolveEffectiveMonthlyRent(
  bedOverride: string | null | undefined,
  roomOverride: string | null | undefined,
  categoryRent: string
): string {
  return bedOverride ?? roomOverride ?? categoryRent;
}

export interface CapacityValidationResult {
  valid: boolean;
  code?: 'CAPACITY_EXCEEDED' | 'INVALID_COUNT';
  message?: string;
}

export function validateBedCreationCapacity(
  roomCapacity: number,
  existingBedCount: number,
  bedsToAdd: number
): CapacityValidationResult {
  if (!Number.isInteger(bedsToAdd) || bedsToAdd < 1) {
    return {
      valid: false,
      code: 'INVALID_COUNT',
      message: 'At least one bed must be specified.',
    };
  }
  if (existingBedCount + bedsToAdd > roomCapacity) {
    return {
      valid: false,
      code: 'CAPACITY_EXCEEDED',
      message: `Cannot exceed room capacity (${roomCapacity}). Currently ${existingBedCount} bed(s) exist.`,
    };
  }
  return { valid: true };
}

export interface AllocationEligibilityInput {
  bedStatus: 'available' | 'reserved' | 'occupied' | 'maintenance' | 'out_of_service';
  roomStatus: 'active' | 'maintenance' | 'inactive';
  buildingStatus: 'active' | 'maintenance' | 'archived';
  residentRole: string | null;
  residentMembershipStatus: string | null;
  residentIsActive: boolean;
  residentBranchIds: string[];
  bedBranchId: string;
  residentHasActiveAllocation: boolean;
}

export interface AllocationEligibilityResult {
  allowed: boolean;
  code?:
    | 'BUILDING_UNAVAILABLE'
    | 'ROOM_UNAVAILABLE'
    | 'BED_NOT_AVAILABLE'
    | 'INVALID_RESIDENT'
    | 'RESIDENT_BRANCH_MISMATCH'
    | 'RESIDENT_ALREADY_ALLOCATED';
  message?: string;
}

export function validateBedAllocationEligibility(
  input: AllocationEligibilityInput
): AllocationEligibilityResult {
  if (input.buildingStatus !== 'active') {
    return {
      allowed: false,
      code: 'BUILDING_UNAVAILABLE',
      message: 'Cannot assign a bed inside a building that is under maintenance or archived.',
    };
  }
  if (input.roomStatus !== 'active') {
    return {
      allowed: false,
      code: 'ROOM_UNAVAILABLE',
      message: 'Cannot assign a bed inside a room that is inactive or under maintenance.',
    };
  }
  if (input.bedStatus !== 'available') {
    return {
      allowed: false,
      code: 'BED_NOT_AVAILABLE',
      message: `Bed is currently '${input.bedStatus}' and cannot be allocated.`,
    };
  }
  if (
    !input.residentIsActive ||
    input.residentMembershipStatus !== 'active' ||
    input.residentRole !== 'resident'
  ) {
    return {
      allowed: false,
      code: 'INVALID_RESIDENT',
      message: 'Target user must hold an active Resident membership in this organization.',
    };
  }
  if (!input.residentBranchIds.includes(input.bedBranchId)) {
    return {
      allowed: false,
      code: 'RESIDENT_BRANCH_MISMATCH',
      message: 'Resident is not assigned to the branch containing this bed.',
    };
  }
  if (input.residentHasActiveAllocation) {
    return {
      allowed: false,
      code: 'RESIDENT_ALREADY_ALLOCATED',
      message: 'Resident already occupies an active bed in this organization. Release it first.',
    };
  }
  return { allowed: true };
}

export interface RoomResizeValidationResult {
  valid: boolean;
  code?: 'CAPACITY_BELOW_EXISTING_BEDS' | 'INVALID_CAPACITY';
  message?: string;
}

export function validateRoomCapacityResize(
  existingBedCount: number,
  nextCapacity: number
): RoomResizeValidationResult {
  if (!Number.isInteger(nextCapacity) || nextCapacity < 1 || nextCapacity > 24) {
    return {
      valid: false,
      code: 'INVALID_CAPACITY',
      message: 'Room capacity must be an integer between 1 and 24 beds.',
    };
  }
  if (nextCapacity < existingBedCount) {
    return {
      valid: false,
      code: 'CAPACITY_BELOW_EXISTING_BEDS',
      message: `Cannot reduce room capacity to ${nextCapacity} because ${existingBedCount} beds already exist.`,
    };
  }
  return { valid: true };
}

