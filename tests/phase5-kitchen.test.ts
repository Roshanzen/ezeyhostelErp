import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  applyManualStockMovement,
  computeDailyMealHeadcounts,
  millisToQty,
  positiveQtyToMillis,
  qtyToMillis,
  signedQtyToMillis,
  validateMealScheduleWindow,
} from '../src/server/kitchenRules.ts';
import { evaluateTenantAuthorization } from '../src/server/auth.ts';
import { roleHasCapability } from '../src/shared/rbac.ts';

let passed = 0;

function runSuite(name: string, fn: () => void) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    console.error(`FAIL [${name}]:`, err);
    process.exitCode = 1;
    throw err;
  }
}

// 1. Exact BigInt milli-unit kitchen stock arithmetic & negative balance rejection
runSuite('Exact BigInt Milli-Unit Stock Arithmetic & Manual Movement Rules', () => {
  // Floating-point avoidance: 0.100 + 0.200 === 0.300 exact
  assert.equal(
    millisToQty((positiveQtyToMillis('0.100') ?? 0n) + (positiveQtyToMillis('0.200') ?? 0n)),
    '0.300'
  );
  assert.equal(qtyToMillis('12.5'), 12500n);
  assert.equal(signedQtyToMillis('-1.250'), -1250n);

  // Manual restock increases balance cleanly
  const restock = applyManualStockMovement({
    currentQuantity: '10.000',
    reorderLevel: '5.000',
    movementType: 'restock_in',
    quantity: '15.250',
    reason: 'Weekly wholesale grain supplier delivery',
  });
  assert.equal(restock.valid, true);
  assert.equal(restock.quantityDelta, '15.250');
  assert.equal(restock.balanceAfter, '25.250');
  assert.equal(restock.isLowStock, false);

  // Manual consumption deducts and triggers low-stock crossing alert
  const consumption = applyManualStockMovement({
    currentQuantity: '8.500',
    reorderLevel: '5.000',
    movementType: 'manual_consumption_out',
    quantity: '4.250',
    reason: 'Evening dinner cooking batch',
  });
  assert.equal(consumption.valid, true);
  assert.equal(consumption.quantityDelta, '-4.250');
  assert.equal(consumption.balanceAfter, '4.250');
  assert.equal(consumption.isLowStock, true);
  assert.equal(consumption.crossedIntoLowStock, true);

  // Physical audit adjustment accepts signed positive or negative adjustments
  const auditAdj = applyManualStockMovement({
    currentQuantity: '4.250',
    reorderLevel: '5.000',
    movementType: 'audit_adjustment',
    quantity: '-0.750',
    reason: 'Physical pantry scale count variance',
  });
  assert.equal(auditAdj.valid, true);
  assert.equal(auditAdj.quantityDelta, '-0.750');
  assert.equal(auditAdj.balanceAfter, '3.500');

  // Cannot deduct below zero stock
  const negative = applyManualStockMovement({
    currentQuantity: '3.500',
    reorderLevel: '5.000',
    movementType: 'wastage_out',
    quantity: '3.501',
    reason: 'Spoilage write-off',
  });
  assert.equal(negative.valid, false);
  assert.equal(negative.code, 'INSUFFICIENT_KITCHEN_STOCK');

  // Reason is strictly mandatory
  const missingReason = applyManualStockMovement({
    currentQuantity: '10.000',
    reorderLevel: '2.000',
    movementType: 'manual_consumption_out',
    quantity: '1.000',
    reason: ' ',
  });
  assert.equal(missingReason.valid, false);
  assert.equal(missingReason.code, 'INVALID_MOVEMENT_REASON');

  // Automatic recipe deduction movement types are strictly forbidden
  const autoRecipe = applyManualStockMovement({
    currentQuantity: '10.000',
    reorderLevel: '2.000',
    movementType: 'auto_recipe_deduction',
    quantity: '1.000',
    reason: 'Automated menu deduction',
  });
  assert.equal(autoRecipe.valid, false);
  assert.equal(autoRecipe.code, 'AUTO_DEDUCTION_FORBIDDEN');
});

// 2. Meal schedule serving window & cutoff validation
runSuite('Branch Meal Schedule Time Window & Cutoff Validation', () => {
  const validWindow = validateMealScheduleWindow({
    startTime: '07:30',
    endTime: '09:30',
    cutoffMinutesBefore: 60,
  });
  assert.equal(validWindow.valid, true);

  const invertedWindow = validateMealScheduleWindow({
    startTime: '14:00',
    endTime: '12:00',
    cutoffMinutesBefore: 60,
  });
  assert.equal(invertedWindow.valid, false);
  assert.equal(invertedWindow.code, 'INVALID_TIME_WINDOW');

  const badFormat = validateMealScheduleWindow({
    startTime: '7:30am',
    endTime: '09:30',
    cutoffMinutesBefore: 60,
  });
  assert.equal(badFormat.valid, false);

  const badCutoff = validateMealScheduleWindow({
    startTime: '07:30',
    endTime: '09:30',
    cutoffMinutesBefore: -5,
  });
  assert.equal(badCutoff.valid, false);
  assert.equal(badCutoff.code, 'INVALID_CUTOFF');
});

// 3. Daily meal headcount & allergy aggregation
runSuite('Daily Meal Headcount Calculation, Opt-Outs & Allergy Callouts', () => {
  const slots = computeDailyMealHeadcounts({
    mealDate: '2026-12-03',
    activeResidents: [
      { residentUserId: 'u1', residentName: 'Aarav Shrestha', residentCode: 'RES-101', roomNumber: '101' },
      { residentUserId: 'u2', residentName: 'Mina Tamang', residentCode: 'RES-102', roomNumber: '102' },
      { residentUserId: 'u3', residentName: 'Rohan Thapa', residentCode: 'RES-103', roomNumber: '103' },
    ],
    dietaryPreferences: [
      {
        residentUserId: 'u1',
        dietaryType: 'vegetarian',
        allergies: 'Peanuts',
        specialNotes: null,
        defaultOptIn: true,
      },
      {
        residentUserId: 'u2',
        dietaryType: 'jain',
        allergies: null,
        specialNotes: 'No onion/garlic',
        defaultOptIn: true,
      },
      {
        residentUserId: 'u3',
        dietaryType: 'standard',
        allergies: 'Shellfish',
        specialNotes: null,
        defaultOptIn: false,
      },
    ],
    optOuts: [
      // u2 skips lunch
      {
        residentUserId: 'u2',
        mealDate: '2026-12-03',
        mealType: 'lunch',
        decision: 'skipped',
        reason: 'Lab session',
      },
      // u3 (defaultOptIn: false) explicitly opts IN for dinner
      {
        residentUserId: 'u3',
        mealDate: '2026-12-03',
        mealType: 'dinner',
        decision: 'opted_in',
        reason: 'Back at hostel',
      },
    ],
  });

  const lunch = slots.find((s) => s.mealType === 'lunch')!;
  assert.equal(lunch.totalActiveResidents, 3);
  assert.equal(lunch.optedInCount, 1); // u1 eating; u2 skipped; u3 defaultOptIn=false
  assert.equal(lunch.skippedCount, 2);
  assert.equal(lunch.dietaryBreakdown.vegetarian, 1);
  assert.equal(lunch.dietaryBreakdown.jain, 0);
  assert.equal(lunch.allergyCallouts.length, 1);
  assert.equal(lunch.allergyCallouts[0].residentName, 'Aarav Shrestha');

  const dinner = slots.find((s) => s.mealType === 'dinner')!;
  assert.equal(dinner.optedInCount, 3); // u1, u2 default; u3 opted_in override
  assert.equal(dinner.skippedCount, 0);
  assert.equal(dinner.dietaryBreakdown.vegetarian, 1);
  assert.equal(dinner.dietaryBreakdown.jain, 1);
  assert.equal(dinner.dietaryBreakdown.standard, 1);
  assert.equal(dinner.allergyCallouts.length, 3);
});

// 4. Phase 5 RBAC boundaries & Guardian hard-block
runSuite('Phase 5 RBAC Kitchen Staff Isolation, Resident Self Scope & Guardian Hard-Block', () => {
  const orgA = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();
  const branchA2 = crypto.randomUUID();

  // Kitchen Staff has full Phase 5 kitchen permissions in assigned branch only
  for (const cap of [
    'kitchen:read',
    'kitchen:menu_manage',
    'kitchen:stock_read',
    'kitchen:stock_manage',
    'kitchen:dietary_read',
    'kitchen:dietary_manage',
  ] as const) {
    assert.equal(roleHasCapability('kitchen_staff', cap), true);
  }
  // Kitchen Staff remains denied billing, admissions, RBAC, audit logs
  assert.equal(roleHasCapability('kitchen_staff', 'finance:read'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'admission:read'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'membership:manage'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'audit:read'), false);

  // Kitchen Staff blocked from unassigned branch
  const crossBranchKitchen = evaluateTenantAuthorization({
    isPlatformSuperAdmin: false,
    memberships: [
      {
        organizationId: orgA,
        role: 'kitchen_staff',
        status: 'active',
        branchIds: [branchA1],
      },
    ],
    targetOrganizationId: orgA,
    capability: 'kitchen:stock_manage',
    targetBranchId: branchA2,
  });
  assert.equal(crossBranchKitchen.allowed, false);
  assert.equal(crossBranchKitchen.denyCode, 'CROSS_BRANCH_DENIED');

  // Resident can view menus & manage own dietary/opt-ins, but CANNOT view stock ledger
  assert.equal(roleHasCapability('resident', 'kitchen:read'), true);
  assert.equal(roleHasCapability('resident', 'kitchen:dietary_read'), true);
  assert.equal(roleHasCapability('resident', 'kitchen:dietary_manage'), true);
  assert.equal(roleHasCapability('resident', 'kitchen:menu_manage'), false);
  assert.equal(roleHasCapability('resident', 'kitchen:stock_read'), false);
  assert.equal(roleHasCapability('resident', 'kitchen:stock_manage'), false);

  // Warden has read oversight across kitchen schedules, dietary notes, and stock
  assert.equal(roleHasCapability('warden', 'kitchen:read'), true);
  assert.equal(roleHasCapability('warden', 'kitchen:dietary_read'), true);
  assert.equal(roleHasCapability('warden', 'kitchen:stock_read'), true);
  assert.equal(roleHasCapability('warden', 'kitchen:stock_manage'), false);

  // Guardian receives GUARDIAN_RESTRICTED on ALL kitchen capabilities
  for (const cap of [
    'kitchen:read',
    'kitchen:menu_manage',
    'kitchen:stock_read',
    'kitchen:dietary_read',
    'kitchen:dietary_manage',
  ] as const) {
    const guardianDecision = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        {
          organizationId: orgA,
          role: 'guardian',
          status: 'active',
          branchIds: [branchA1],
        },
      ],
      targetOrganizationId: orgA,
      capability: cap,
      targetBranchId: branchA1,
    });
    assert.equal(guardianDecision.allowed, false);
    assert.equal(guardianDecision.denyCode, 'GUARDIAN_RESTRICTED');
  }
});

console.log(`ALL ${passed} PHASE 5 KITCHEN & MEAL OPERATIONS TEST SUITES PASSED (0 failures).`);
