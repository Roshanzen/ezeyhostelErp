import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildSafeCsv,
  computePantryValuationSummary,
  escapeCsvCell,
  validateMaintenanceTransition,
  validateNoticeVisibility,
} from '../src/server/operationsRules.ts';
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

// 1. Spreadsheet Formula Injection Neutralization & RFC-4180 CSV Escaping
runSuite('Formula-Safe CSV Escaping & Injection Neutralization', () => {
  assert.equal(escapeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(escapeCsvCell('  +SUM(A1:A5)'), "'  +SUM(A1:A5)");
  assert.equal(escapeCsvCell('-10+5'), "'-10+5");
  assert.equal(escapeCsvCell('@SUM(1,2)'), `"'@SUM(1,2)"`);
  assert.equal(escapeCsvCell('Room 101, Wing "A"'), '"Room 101, Wing ""A"""');

  const csv = buildSafeCsv(
    ['Name', 'Amount', 'FormulaNote'],
    [
      ['Aarav', '12500.50', '=HYPERLINK("http://bad")'],
      ['Sita, B', '0.00', 'Normal remark\nLine 2'],
    ]
  );

  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Name,Amount,FormulaNote');
  assert.equal(lines[1], `Aarav,12500.50,"'=HYPERLINK(""http://bad"")"`);
  assert.ok(lines[2].startsWith('"Sita, B",0.00,"Normal remark'));
});

// 2. Staff Facility Maintenance State Machine Transitions
runSuite('Facility Maintenance Work Order State Machine', () => {
  assert.equal(validateMaintenanceTransition('open', 'in_progress').valid, true);
  assert.equal(validateMaintenanceTransition('open', 'resolved').valid, true);
  assert.equal(validateMaintenanceTransition('in_progress', 'resolved').valid, true);
  assert.equal(validateMaintenanceTransition('resolved', 'open').valid, true);

  const reopenCancelled = validateMaintenanceTransition('cancelled', 'open');
  assert.equal(reopenCancelled.valid, false);
  if (!reopenCancelled.valid) {
    assert.equal(reopenCancelled.code, 'INVALID_MAINTENANCE_TRANSITION');
  }
});

// 3. Hostel Notice Audience Filtering, Expiry & Guardian Exclusion
runSuite('Notice Board Audience Filtering & Expiry Rules', () => {
  // staff_only visible to staff & kitchen_staff, hidden from resident & guardian
  assert.equal(
    validateNoticeVisibility({
      audience: 'staff_only',
      viewerRole: 'kitchen_staff',
      expiresOn: null,
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    true
  );
  assert.equal(
    validateNoticeVisibility({
      audience: 'staff_only',
      viewerRole: 'resident',
      expiresOn: null,
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    false
  );
  // residents_only hidden from kitchen_staff, visible to resident & warden
  assert.equal(
    validateNoticeVisibility({
      audience: 'residents_only',
      viewerRole: 'kitchen_staff',
      expiresOn: null,
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    false
  );
  assert.equal(
    validateNoticeVisibility({
      audience: 'residents_only',
      viewerRole: 'resident',
      expiresOn: '2026-12-05',
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    true
  );
  // Expired notice hidden from resident but still reviewable by warden/manager
  assert.equal(
    validateNoticeVisibility({
      audience: 'all_branch_members',
      viewerRole: 'resident',
      expiresOn: '2026-12-01',
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    false
  );
  assert.equal(
    validateNoticeVisibility({
      audience: 'all_branch_members',
      viewerRole: 'warden',
      expiresOn: '2026-12-01',
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    true
  );
  // Guardian NEVER sees hostel notices
  assert.equal(
    validateNoticeVisibility({
      audience: 'all_branch_members',
      viewerRole: 'guardian',
      expiresOn: null,
      isArchived: false,
      todayIso: '2026-12-03',
    }),
    false
  );
});

// 4. Exact BigInt Pantry Valuation & Low-Stock Summary
runSuite('Exact BigInt Pantry Valuation & Low-Stock Count', () => {
  const summary = computePantryValuationSummary([
    { quantityOnHand: '12.500', reorderLevel: '5.000', lastUnitCost: '120.00' }, // 1500.00
    { quantityOnHand: '2.000', reorderLevel: '3.000', lastUnitCost: '50.25' }, // 100.50 (low stock)
    { quantityOnHand: '3.333', reorderLevel: '3.333', lastUnitCost: '10.00' }, // 33.33 (low stock)
  ]);

  assert.equal(summary.totalItems, 3);
  assert.equal(summary.lowStockItems, 2);
  assert.equal(summary.totalValuation, '1633.83');
});

// 5. Phase 7 RBAC Boundaries, No Resident Ticketing & Guardian Hard-Block
runSuite('Phase 7 RBAC Boundaries (Resident No Ticketing, Warden No Export, Guardian Hard-Block)', () => {
  const orgA = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();

  // Owner & Manager hold all 6 Phase 7 capabilities
  for (const role of ['organization_owner', 'manager'] as const) {
    for (const cap of [
      'notice:read',
      'notice:manage',
      'maintenance:read',
      'maintenance:manage',
      'report:read',
      'report:export',
    ] as const) {
      assert.equal(roleHasCapability(role, cap), true);
    }
  }

  // Warden can read/manage notices & maintenance and read reports, but CANNOT export CSV
  assert.equal(roleHasCapability('warden', 'notice:manage'), true);
  assert.equal(roleHasCapability('warden', 'maintenance:manage'), true);
  assert.equal(roleHasCapability('warden', 'report:read'), true);
  assert.equal(roleHasCapability('warden', 'report:export'), false);

  // Resident can read notices ONLY (strictly zero grievance ticketing / maintenance / executive reports)
  assert.equal(roleHasCapability('resident', 'notice:read'), true);
  assert.equal(roleHasCapability('resident', 'notice:manage'), false);
  assert.equal(roleHasCapability('resident', 'maintenance:read'), false);
  assert.equal(roleHasCapability('resident', 'maintenance:manage'), false);
  assert.equal(roleHasCapability('resident', 'report:read'), false);
  assert.equal(roleHasCapability('resident', 'report:export'), false);

  // Guardian hard-blocked with GUARDIAN_RESTRICTED across all Phase 7 domains
  for (const cap of [
    'notice:read',
    'notice:manage',
    'maintenance:read',
    'maintenance:manage',
    'report:read',
    'report:export',
  ] as const) {
    const decision = evaluateTenantAuthorization({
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
    assert.equal(decision.allowed, false);
    assert.equal(decision.denyCode, 'GUARDIAN_RESTRICTED');
  }
});

console.log(
  `ALL ${passed} PHASE 7 NOTICES, MAINTENANCE & EXECUTIVE REPORTING TEST SUITES PASSED (0 failures).`
);
