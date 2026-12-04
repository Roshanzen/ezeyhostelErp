export type MealType = 'breakfast' | 'lunch' | 'snacks' | 'dinner';

export type DietaryType =
  | 'standard'
  | 'vegetarian'
  | 'vegan'
  | 'halal'
  | 'jain'
  | 'gluten_free'
  | 'custom';

export type MealPreferenceDecision = 'opted_in' | 'skipped';

export type ManualStockMovementType =
  | 'restock_in'
  | 'manual_consumption_out'
  | 'wastage_out'
  | 'audit_adjustment';

const MILLI_SCALE = 1000n;
const QTY_REGEX = /^\d+(?:\.\d{1,3})?$/;
const SIGNED_QTY_REGEX = /^[+-]?\d+(?:\.\d{1,3})?$/;
const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function qtyToMillis(value: string | number): bigint | null {
  const raw = typeof value === 'number' ? value.toFixed(3) : String(value).trim();
  if (!QTY_REGEX.test(raw)) return null;
  const [wholePart, fracPart = ''] = raw.split('.');
  const paddedFrac = (fracPart + '000').slice(0, 3);
  return BigInt(wholePart) * MILLI_SCALE + BigInt(paddedFrac);
}

export function positiveQtyToMillis(value: string | number): bigint | null {
  const parsed = qtyToMillis(value);
  if (parsed === null || parsed <= 0n) return null;
  return parsed;
}

export function signedQtyToMillis(value: string | number): bigint | null {
  const raw = typeof value === 'number' ? value.toFixed(3) : String(value).trim();
  if (!SIGNED_QTY_REGEX.test(raw)) return null;
  const sign = raw.startsWith('-') ? -1n : 1n;
  const unsigned = raw.replace(/^[+-]/, '');
  const millis = qtyToMillis(unsigned);
  if (millis === null) return null;
  return sign * millis;
}

export function millisToQty(millis: bigint): string {
  const negative = millis < 0n;
  const abs = negative ? -millis : millis;
  const whole = abs / MILLI_SCALE;
  const frac = (abs % MILLI_SCALE).toString().padStart(3, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function validateMealScheduleWindow(input: {
  startTime: string;
  endTime: string;
  cutoffMinutesBefore: number;
}): { valid: true; startMinutes: number; endMinutes: number } | { valid: false; code: string; message: string } {
  const startMatch = TIME_24H_REGEX.exec(input.startTime.trim());
  const endMatch = TIME_24H_REGEX.exec(input.endTime.trim());

  if (!startMatch || !endMatch) {
    return {
      valid: false,
      code: 'INVALID_TIME_WINDOW',
      message: 'Meal serving times must use 24-hour HH:MM format (e.g., 07:30).',
    };
  }

  const startMinutes = Number(startMatch[1]) * 60 + Number(startMatch[2]);
  const endMinutes = Number(endMatch[1]) * 60 + Number(endMatch[2]);

  if (endMinutes <= startMinutes) {
    return {
      valid: false,
      code: 'INVALID_TIME_WINDOW',
      message: 'Meal end time must be strictly after the start time.',
    };
  }

  if (
    !Number.isInteger(input.cutoffMinutesBefore) ||
    input.cutoffMinutesBefore < 0 ||
    input.cutoffMinutesBefore > 1440
  ) {
    return {
      valid: false,
      code: 'INVALID_CUTOFF',
      message: 'Opt-out cutoff minutes must be an integer between 0 and 1440.',
    };
  }

  return { valid: true, startMinutes, endMinutes };
}

export interface ManualStockMovementInput {
  currentQuantity: string;
  reorderLevel: string;
  movementType: ManualStockMovementType | string;
  quantity: string | number;
  reason: string;
}

export type ManualStockMovementResult =
  | {
      valid: true;
      quantityDelta: string;
      balanceAfter: string;
      isLowStock: boolean;
      crossedIntoLowStock: boolean;
    }
  | {
      valid: false;
      code:
        | 'AUTO_DEDUCTION_FORBIDDEN'
        | 'INVALID_MOVEMENT_REASON'
        | 'INVALID_QUANTITY'
        | 'INSUFFICIENT_KITCHEN_STOCK';
      message: string;
    };

export function applyManualStockMovement(
  input: ManualStockMovementInput
): ManualStockMovementResult {
  const allowedTypes: ReadonlySet<string> = new Set([
    'restock_in',
    'manual_consumption_out',
    'wastage_out',
    'audit_adjustment',
  ]);

  if (!allowedTypes.has(input.movementType)) {
    return {
      valid: false,
      code: 'AUTO_DEDUCTION_FORBIDDEN',
      message:
        'Only manual stock movements (restock_in, manual_consumption_out, wastage_out, audit_adjustment) are permitted. Automatic recipe-based deductions are excluded.',
    };
  }

  const trimmedReason = input.reason.trim();
  if (trimmedReason.length < 3) {
    return {
      valid: false,
      code: 'INVALID_MOVEMENT_REASON',
      message: 'A clear audit reason (minimum 3 characters) is required for every manual stock entry.',
    };
  }

  const currentMillis = qtyToMillis(input.currentQuantity);
  const reorderMillis = qtyToMillis(input.reorderLevel);
  if (currentMillis === null || reorderMillis === null) {
    return {
      valid: false,
      code: 'INVALID_QUANTITY',
      message: 'Existing stock balance or reorder threshold is invalid.',
    };
  }

  let deltaMillis: bigint | null = null;
  if (input.movementType === 'restock_in') {
    const qty = positiveQtyToMillis(input.quantity);
    if (qty === null) {
      return {
        valid: false,
        code: 'INVALID_QUANTITY',
        message: 'Restock quantity must be greater than zero (up to 3 decimal places).',
      };
    }
    deltaMillis = qty;
  } else if (
    input.movementType === 'manual_consumption_out' ||
    input.movementType === 'wastage_out'
  ) {
    const qty = positiveQtyToMillis(input.quantity);
    if (qty === null) {
      return {
        valid: false,
        code: 'INVALID_QUANTITY',
        message: 'Deduction quantity must be greater than zero (up to 3 decimal places).',
      };
    }
    deltaMillis = -qty;
  } else {
    const signed = signedQtyToMillis(input.quantity);
    if (signed === null || signed === 0n) {
      return {
        valid: false,
        code: 'INVALID_QUANTITY',
        message: 'Audit adjustment delta must be a non-zero number (e.g. -1.500 or 2.000).',
      };
    }
    deltaMillis = signed;
  }

  const balanceAfterMillis = currentMillis + deltaMillis;
  if (balanceAfterMillis < 0n) {
    return {
      valid: false,
      code: 'INSUFFICIENT_KITCHEN_STOCK',
      message: `Manual deduction (${millisToQty(deltaMillis)}) exceeds quantity on hand (${millisToQty(currentMillis)}).`,
    };
  }

  const isLowStock = balanceAfterMillis <= reorderMillis;
  const crossedIntoLowStock = currentMillis > reorderMillis && isLowStock;

  return {
    valid: true,
    quantityDelta: millisToQty(deltaMillis),
    balanceAfter: millisToQty(balanceAfterMillis),
    isLowStock,
    crossedIntoLowStock,
  };
}

export interface HeadcountResidentInput {
  residentUserId: string;
  residentName: string;
  residentCode: string;
  roomNumber?: string | null;
}

export interface HeadcountDietaryInput {
  residentUserId: string;
  dietaryType: DietaryType;
  allergies: string | null;
  specialNotes: string | null;
  defaultOptIn: boolean;
}

export interface HeadcountOptOutInput {
  residentUserId: string;
  mealDate: string;
  mealType: MealType;
  decision: MealPreferenceDecision;
  reason: string | null;
}

export interface MealSlotHeadcountSummary {
  mealType: MealType;
  totalActiveResidents: number;
  optedInCount: number;
  skippedCount: number;
  dietaryBreakdown: Record<DietaryType, number>;
  allergyCallouts: Array<{
    residentUserId: string;
    residentName: string;
    residentCode: string;
    roomNumber: string | null;
    dietaryType: DietaryType;
    allergies: string | null;
    specialNotes: string | null;
  }>;
}

const MEAL_ORDER: MealType[] = ['breakfast', 'lunch', 'snacks', 'dinner'];

export function computeDailyMealHeadcounts(params: {
  mealDate: string;
  activeResidents: HeadcountResidentInput[];
  dietaryPreferences: HeadcountDietaryInput[];
  optOuts: HeadcountOptOutInput[];
}): MealSlotHeadcountSummary[] {
  const dietaryByUser = new Map<string, HeadcountDietaryInput>();
  for (const pref of params.dietaryPreferences) {
    dietaryByUser.set(pref.residentUserId, pref);
  }

  const decisionMap = new Map<string, HeadcountOptOutInput>();
  for (const item of params.optOuts) {
    if (item.mealDate === params.mealDate) {
      decisionMap.set(`${item.residentUserId}:${item.mealType}`, item);
    }
  }

  return MEAL_ORDER.map((mealType) => {
    let optedInCount = 0;
    let skippedCount = 0;

    const dietaryBreakdown: Record<DietaryType, number> = {
      standard: 0,
      vegetarian: 0,
      vegan: 0,
      halal: 0,
      jain: 0,
      gluten_free: 0,
      custom: 0,
    };

    const allergyCallouts: MealSlotHeadcountSummary['allergyCallouts'] = [];

    for (const resident of params.activeResidents) {
      const pref = dietaryByUser.get(resident.residentUserId);
      const override = decisionMap.get(`${resident.residentUserId}:${mealType}`);
      const defaultOptIn = pref ? pref.defaultOptIn : true;
      const decision: MealPreferenceDecision = override
        ? override.decision
        : defaultOptIn
          ? 'opted_in'
          : 'skipped';

      if (decision === 'skipped') {
        skippedCount += 1;
        continue;
      }

      optedInCount += 1;
      const dType: DietaryType = pref?.dietaryType ?? 'standard';
      dietaryBreakdown[dType] = (dietaryBreakdown[dType] ?? 0) + 1;

      if (pref?.allergies?.trim() || pref?.specialNotes?.trim()) {
        allergyCallouts.push({
          residentUserId: resident.residentUserId,
          residentName: resident.residentName,
          residentCode: resident.residentCode,
          roomNumber: resident.roomNumber ?? null,
          dietaryType: dType,
          allergies: pref.allergies?.trim() || null,
          specialNotes: pref.specialNotes?.trim() || null,
        });
      }
    }

    return {
      mealType,
      totalActiveResidents: params.activeResidents.length,
      optedInCount,
      skippedCount,
      dietaryBreakdown,
      allergyCallouts,
    };
  });
}
