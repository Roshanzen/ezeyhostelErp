import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  computeAttendanceSummaryCounts,
  computeMovementOverdue,
  isDateWithinRange,
  validateLeaveDateWindow,
  validateLeaveTransition,
  validateMovementDeparture,
} from '../src/server/attendanceRules.ts';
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

// 1. Leave Date Window & Transition State Machine
runSuite('Temporary Leave Date Window Validation & Role-Scoped State Machine', () => {
  const validRange = validateLeaveDateWindow({
    startDate: '2026-12-05',
    endDate: '2026-12-08',
  });
  assert.equal(validRange.valid, true);
  if (validRange.valid) {
    assert.equal(validRange.durationDays, 4);
  }

  const inverted = validateLeaveDateWindow({
    startDate: '2026-12-10',
    endDate: '2026-12-08',
  });
  assert.equal(inverted.valid, false);
  assert.equal(inverted.code, 'INVALID_LEAVE_DATES');

  assert.equal(isDateWithinRange('2026-12-06', '2026-12-05', '2026-12-08'), true);
  assert.equal(isDateWithinRange('2026-12-09', '2026-12-05', '2026-12-08'), false);

  // Resident CAN cancel own pending leave request
  const selfCancel = validateLeaveTransition({
    currentStatus: 'pending',
    nextStatus: 'cancelled',
    actorIsResidentSelfOnly: true,
  });
  assert.equal(selfCancel.valid, true);

  // Resident CANNOT self-approve, reject, or complete own leave request
  const selfApprove = validateLeaveTransition({
    currentStatus: 'pending',
    nextStatus: 'approved',
    actorIsResidentSelfOnly: true,
  });
  assert.equal(selfApprove.valid, false);
  assert.equal(selfApprove.code, 'RESIDENT_APPROVAL_FORBIDDEN');

  // Warden/Manager CAN approve pending -> approved -> completed, cannot re-open rejected
  assert.equal(
    validateLeaveTransition({
      currentStatus: 'pending',
      nextStatus: 'approved',
      actorIsResidentSelfOnly: false,
    }).valid,
    true
  );
  assert.equal(
    validateLeaveTransition({
      currentStatus: 'approved',
      nextStatus: 'completed',
      actorIsResidentSelfOnly: false,
    }).valid,
    true
  );
  const reopenRejected = validateLeaveTransition({
    currentStatus: 'rejected',
    nextStatus: 'approved',
    actorIsResidentSelfOnly: false,
  });
  assert.equal(reopenRejected.valid, false);
  assert.equal(reopenRejected.code, 'INVALID_LEAVE_TRANSITION');
});

// 2. Entry/Exit Gate Movement Validation & Overdue Detection
runSuite('Gate Movement Double-Exit Prevention & Overdue Detection', () => {
  const validExit = validateMovementDeparture({
    residentHasOpenMovement: false,
    departedAt: new Date('2026-12-03T09:00:00Z'),
    expectedReturnAt: new Date('2026-12-03T18:00:00Z'),
  });
  assert.equal(validExit.valid, true);

  const doubleExit = validateMovementDeparture({
    residentHasOpenMovement: true,
    departedAt: new Date('2026-12-03T09:00:00Z'),
    expectedReturnAt: new Date('2026-12-03T18:00:00Z'),
  });
  assert.equal(doubleExit.valid, false);
  assert.equal(doubleExit.code, 'RESIDENT_ALREADY_OUT');

  const pastReturn = validateMovementDeparture({
    residentHasOpenMovement: false,
    departedAt: new Date('2026-12-03T18:00:00Z'),
    expectedReturnAt: new Date('2026-12-03T17:59:00Z'),
  });
  assert.equal(pastReturn.valid, false);
  assert.equal(pastReturn.code, 'INVALID_RETURN_TIMESTAMP');

  // Overdue applies ONLY to currently 'out' rows past expectedReturnAt
  assert.equal(
    computeMovementOverdue(
      'out',
      new Date('2026-12-03T18:00:00Z'),
      new Date('2026-12-03T18:01:00Z')
    ),
    true
  );
  assert.equal(
    computeMovementOverdue(
      'returned',
      new Date('2026-12-03T18:00:00Z'),
      new Date('2026-12-03T19:00:00Z')
    ),
    false
  );
});

// 3. Daily Attendance Summary Calculation
runSuite('Daily Attendance Register Summary Calculation', () => {
  const summary = computeAttendanceSummaryCounts({
    totalActiveResidents: 6,
    statuses: ['present', 'present', 'late', 'absent', 'on_approved_leave'],
  });
  assert.equal(summary.totalActiveResidents, 6);
  assert.equal(summary.present, 2);
  assert.equal(summary.late, 1);
  assert.equal(summary.absent, 1);
  assert.equal(summary.onApprovedLeave, 1);
  assert.equal(summary.unmarked, 1);
});

// 4. Phase 6 RBAC Boundaries & Guardian Hard-Block
runSuite('Phase 6 RBAC Attendance/Movement/Leave Permissions, Kitchen Isolation & Guardian Block', () => {
  const orgA = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();
  const branchA2 = crypto.randomUUID();

  // Warden & Manager hold full branch-scoped operational capabilities
  for (const role of ['organization_owner', 'manager', 'warden'] as const) {
    for (const cap of [
      'attendance:read',
      'attendance:manage',
      'movement:read',
      'movement:manage',
      'leave:read',
      'leave:request',
      'leave:approve',
    ] as const) {
      assert.equal(roleHasCapability(role, cap), true);
    }
  }

  // Warden denied unassigned branch access
  const wardenCrossBranch = evaluateTenantAuthorization({
    isPlatformSuperAdmin: false,
    memberships: [
      {
        organizationId: orgA,
        role: 'warden',
        status: 'active',
        branchIds: [branchA1],
      },
    ],
    targetOrganizationId: orgA,
    capability: 'attendance:manage',
    targetBranchId: branchA2,
  });
  assert.equal(wardenCrossBranch.allowed, false);
  assert.equal(wardenCrossBranch.denyCode, 'CROSS_BRANCH_DENIED');

  // Resident has read & leave:request ONLY (cannot manage roll call, gate logs, or approve leaves)
  assert.equal(roleHasCapability('resident', 'attendance:read'), true);
  assert.equal(roleHasCapability('resident', 'movement:read'), true);
  assert.equal(roleHasCapability('resident', 'leave:read'), true);
  assert.equal(roleHasCapability('resident', 'leave:request'), true);
  assert.equal(roleHasCapability('resident', 'attendance:manage'), false);
  assert.equal(roleHasCapability('resident', 'movement:manage'), false);
  assert.equal(roleHasCapability('resident', 'leave:approve'), false);

  // Kitchen Staff has ZERO attendance, movement, or leave permissions
  for (const cap of [
    'attendance:read',
    'attendance:manage',
    'movement:read',
    'movement:manage',
    'leave:read',
    'leave:request',
    'leave:approve',
  ] as const) {
    assert.equal(roleHasCapability('kitchen_staff', cap), false);
  }

  // Guardian receives GUARDIAN_RESTRICTED across ALL Phase 6 capabilities
  for (const cap of [
    'attendance:read',
    'attendance:manage',
    'movement:read',
    'movement:manage',
    'leave:read',
    'leave:request',
    'leave:approve',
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

console.log(`ALL ${passed} PHASE 6 ATTENDANCE, MOVEMENT & LEAVE TEST SUITES PASSED (0 failures).`);
