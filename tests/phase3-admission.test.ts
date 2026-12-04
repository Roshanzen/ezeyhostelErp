import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  computeManualDepositSettlement,
  evaluateGuardianResidentAccess,
  sortIdsForDeterministicLock,
  validateAdmissionStatusTransition,
  validateBedTransferEligibility,
  validateCheckInEligibility,
} from '../src/server/admissionRules.ts';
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

// 1. Admission state machine transitions
runSuite('Admission State Machine Prevents Illegal Bypasses', () => {
  assert.equal(validateAdmissionStatusTransition('submitted', 'under_review').valid, true);
  assert.equal(validateAdmissionStatusTransition('submitted', 'approved').valid, true);
  assert.equal(validateAdmissionStatusTransition('under_review', 'rejected').valid, true);
  assert.equal(validateAdmissionStatusTransition('approved', 'withdrawn').valid, true);

  // Must NOT bypass atomic check-in or check-out endpoints via PATCH
  const directCheckIn = validateAdmissionStatusTransition('approved', 'checked_in');
  assert.equal(directCheckIn.valid, false);
  assert.equal(directCheckIn.code, 'USE_CHECKIN_ENDPOINT');

  const directCheckOut = validateAdmissionStatusTransition('checked_in', 'checked_out');
  assert.equal(directCheckOut.valid, false);
  assert.equal(directCheckOut.code, 'USE_CHECKOUT_ENDPOINT');

  // Terminal states cannot be re-opened
  assert.equal(validateAdmissionStatusTransition('rejected', 'approved').valid, false);
  assert.equal(validateAdmissionStatusTransition('checked_out', 'approved').valid, false);
  assert.equal(validateAdmissionStatusTransition('checked_in', 'rejected').valid, false);
});

// 2. Atomic check-in eligibility guards (KYC gate, branch match, bed state, double occupancy)
runSuite('Check-In Eligibility Enforces Approval, KYC, Branch & Bed Availability', () => {
  const b1 = crypto.randomUUID();
  const b2 = crypto.randomUUID();

  const ok = validateCheckInEligibility({
    admissionStatus: 'approved',
    kycStatus: 'verified',
    requireKycVerified: true,
    bedStatus: 'available',
    roomStatus: 'active',
    buildingStatus: 'active',
    admissionBranchId: b1,
    bedBranchId: b1,
    residentAlreadyHasActiveBed: false,
  });
  assert.equal(ok.allowed, true);

  const notApproved = validateCheckInEligibility({
    admissionStatus: 'submitted',
    kycStatus: 'verified',
    requireKycVerified: true,
    bedStatus: 'available',
    roomStatus: 'active',
    buildingStatus: 'active',
    admissionBranchId: b1,
    bedBranchId: b1,
    residentAlreadyHasActiveBed: false,
  });
  assert.equal(notApproved.allowed, false);
  assert.equal(notApproved.code, 'APPLICATION_NOT_APPROVED');

  const pendingKyc = validateCheckInEligibility({
    admissionStatus: 'approved',
    kycStatus: 'pending',
    requireKycVerified: true,
    bedStatus: 'available',
    roomStatus: 'active',
    buildingStatus: 'active',
    admissionBranchId: b1,
    bedBranchId: b1,
    residentAlreadyHasActiveBed: false,
  });
  assert.equal(pendingKyc.allowed, false);
  assert.equal(pendingKyc.code, 'KYC_VERIFICATION_REQUIRED');

  const wrongBranch = validateCheckInEligibility({
    admissionStatus: 'approved',
    kycStatus: 'verified',
    requireKycVerified: true,
    bedStatus: 'available',
    roomStatus: 'active',
    buildingStatus: 'active',
    admissionBranchId: b1,
    bedBranchId: b2,
    residentAlreadyHasActiveBed: false,
  });
  assert.equal(wrongBranch.allowed, false);
  assert.equal(wrongBranch.code, 'BED_BRANCH_MISMATCH');

  const doubleBed = validateCheckInEligibility({
    admissionStatus: 'approved',
    kycStatus: 'verified',
    requireKycVerified: true,
    bedStatus: 'available',
    roomStatus: 'active',
    buildingStatus: 'active',
    admissionBranchId: b1,
    bedBranchId: b1,
    residentAlreadyHasActiveBed: true,
  });
  assert.equal(doubleBed.allowed, false);
  assert.equal(doubleBed.code, 'RESIDENT_ALREADY_OCCUPYING_BED');
});

// 3. Deadlock-safe transfer eligibility & deterministic lock ordering
runSuite('Bed Transfer Eligibility & Deterministic Lock Ordering', () => {
  const b1 = crypto.randomUUID();
  const b2 = crypto.randomUUID();
  const bedA = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const bedB = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

  assert.deepEqual(sortIdsForDeterministicLock(bedB, bedA), [bedA, bedB]);
  assert.deepEqual(sortIdsForDeterministicLock(bedA, bedB), [bedA, bedB]);

  const sameBed = validateBedTransferEligibility({
    residentStatus: 'active',
    sourceBedId: bedA,
    targetBedId: bedA,
    targetBedStatus: 'available',
    targetRoomStatus: 'active',
    targetBuildingStatus: 'active',
    sourceBranchId: b1,
    targetBranchId: b1,
    callerAllowedBranchIds: 'all',
  });
  assert.equal(sameBed.allowed, false);
  assert.equal(sameBed.code, 'SAME_BED_TRANSFER');

  const crossBranchDenied = validateBedTransferEligibility({
    residentStatus: 'active',
    sourceBedId: bedA,
    targetBedId: bedB,
    targetBedStatus: 'available',
    targetRoomStatus: 'active',
    targetBuildingStatus: 'active',
    sourceBranchId: b1,
    targetBranchId: b2,
    callerAllowedBranchIds: [b1],
  });
  assert.equal(crossBranchDenied.allowed, false);
  assert.equal(crossBranchDenied.code, 'CROSS_BRANCH_TRANSFER_DENIED');

  const validTransfer = validateBedTransferEligibility({
    residentStatus: 'notice_period',
    sourceBedId: bedA,
    targetBedId: bedB,
    targetBedStatus: 'available',
    targetRoomStatus: 'active',
    targetBuildingStatus: 'active',
    sourceBranchId: b1,
    targetBranchId: b1,
    callerAllowedBranchIds: [b1],
  });
  assert.equal(validTransfer.allowed, true);
});

// 4. Exact BigInt manual deposit settlement (zero float drift, zero automatic late fees)
runSuite('Manual Deposit Settlement Precision & Deduction Caps', () => {
  const exact = computeManualDepositSettlement({
    securityDepositHeld: '10000.00',
    manualDeductionAmount: '1234.55',
  });
  assert.equal(exact.valid, true);
  assert.equal(exact.refundAmount, '8765.45');

  const fullRefund = computeManualDepositSettlement({
    securityDepositHeld: '15000.00',
    manualDeductionAmount: '0',
  });
  assert.equal(fullRefund.valid, true);
  assert.equal(fullRefund.refundAmount, '15000.00');

  const overDeduction = computeManualDepositSettlement({
    securityDepositHeld: '5000.00',
    manualDeductionAmount: '5000.01',
  });
  assert.equal(overDeduction.valid, false);
  assert.equal(overDeduction.code, 'DEDUCTION_EXCEEDS_DEPOSIT');

  const negative = computeManualDepositSettlement({
    securityDepositHeld: '5000.00',
    manualDeductionAmount: '-100.00',
  });
  assert.equal(negative.valid, false);
});

// 5. Guardian linked-resident strict isolation & Phase 3 RBAC boundaries
runSuite('Guardian Linked-Resident Isolation & Phase 3 RBAC Matrix', () => {
  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();
  const guardianId = crypto.randomUUID();
  const linkedRes = crypto.randomUUID();
  const revokedRes = crypto.randomUUID();
  const otherRes = crypto.randomUUID();

  const links = [
    {
      organizationId: orgA,
      guardianUserId: guardianId,
      residentUserId: linkedRes,
      status: 'active' as const,
    },
    {
      organizationId: orgA,
      guardianUserId: guardianId,
      residentUserId: revokedRes,
      status: 'revoked' as const,
    },
  ];

  assert.equal(
    evaluateGuardianResidentAccess({
      guardianUserId: guardianId,
      targetResidentUserId: linkedRes,
      organizationId: orgA,
      links,
    }),
    true
  );
  assert.equal(
    evaluateGuardianResidentAccess({
      guardianUserId: guardianId,
      targetResidentUserId: revokedRes,
      organizationId: orgA,
      links,
    }),
    false
  );
  assert.equal(
    evaluateGuardianResidentAccess({
      guardianUserId: guardianId,
      targetResidentUserId: otherRes,
      organizationId: orgA,
      links,
    }),
    false
  );
  assert.equal(
    evaluateGuardianResidentAccess({
      guardianUserId: guardianId,
      targetResidentUserId: linkedRes,
      organizationId: orgB,
      links,
    }),
    false
  );

  // RBAC capabilities check
  assert.equal(roleHasCapability('guardian', 'guardian:portal_read'), true);
  assert.equal(roleHasCapability('guardian', 'admission:read'), false);
  assert.equal(roleHasCapability('guardian', 'resident:read'), false);
  assert.equal(roleHasCapability('guardian', 'guardian_link:manage'), false);

  assert.equal(roleHasCapability('warden', 'admission:manage'), true);
  assert.equal(roleHasCapability('warden', 'resident:manage'), true);
  assert.equal(roleHasCapability('warden', 'guardian_link:manage'), false);

  assert.equal(roleHasCapability('kitchen_staff', 'admission:read'), false);
  assert.equal(roleHasCapability('kitchen_staff', 'resident:read'), false);

  const guardianAdmAttempt = evaluateTenantAuthorization({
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
    capability: 'admission:read',
    targetBranchId: branchA1,
  });
  assert.equal(guardianAdmAttempt.allowed, false);
});

console.log(`ALL ${passed} PHASE 3 ADMISSION LIFECYCLE & GUARDIAN ISOLATION TEST SUITES PASSED (0 failures).`);
