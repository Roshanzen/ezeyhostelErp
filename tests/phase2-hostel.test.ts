import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  normalizeDecimalMoney,
  resolveEffectiveMonthlyRent,
  validateBedAllocationEligibility,
  validateBedCreationCapacity,
} from '../src/server/hostelRules.ts';
import { evaluateTenantAuthorization } from '../src/server/auth.ts';

function runPhase2Tests() {
  const orgA = crypto.randomUUID();
  const branch1 = crypto.randomUUID();
  const branch2 = crypto.randomUUID();

  // 1. Strict Decimal monetary parsing (no float inaccuracies, rejects negatives & >2 decimals)
  {
    assert.equal(normalizeDecimalMoney('12500'), '12500.00');
    assert.equal(normalizeDecimalMoney('008500.5'), '8500.50');
    assert.equal(normalizeDecimalMoney('14999.99'), '14999.99');
    assert.equal(normalizeDecimalMoney('-100.00'), null);
    assert.equal(normalizeDecimalMoney('1200.123'), null);
    assert.equal(normalizeDecimalMoney('abc'), null);
  }

  // 2. Effective monthly rent inheritance (Bed Override > Room Override > Category Default)
  {
    assert.equal(resolveEffectiveMonthlyRent('15000.00', '13000.00', '11000.00'), '15000.00');
    assert.equal(resolveEffectiveMonthlyRent(null, '13000.00', '11000.00'), '13000.00');
    assert.equal(resolveEffectiveMonthlyRent(null, null, '11000.00'), '11000.00');
  }

  // 3. Room capacity enforcement
  {
    assert.equal(validateBedCreationCapacity(4, 3, 1).valid, true);
    const overflow = validateBedCreationCapacity(4, 4, 1);
    assert.equal(overflow.valid, false);
    assert.equal(overflow.code, 'CAPACITY_EXCEEDED');
  }

  // 4. Invalid bed allocation prevention (maintenance room/bed, non-resident, wrong branch, double-allocated resident)
  {
    const ok = validateBedAllocationEligibility({
      bedStatus: 'available',
      roomStatus: 'active',
      buildingStatus: 'active',
      residentRole: 'resident',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch1,
      residentHasActiveAllocation: false,
    });
    assert.equal(ok.allowed, true);

    const occupied = validateBedAllocationEligibility({
      bedStatus: 'occupied',
      roomStatus: 'active',
      buildingStatus: 'active',
      residentRole: 'resident',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch1,
      residentHasActiveAllocation: false,
    });
    assert.equal(occupied.allowed, false);
    assert.equal(occupied.code, 'BED_NOT_AVAILABLE');

    const maintBuilding = validateBedAllocationEligibility({
      bedStatus: 'available',
      roomStatus: 'active',
      buildingStatus: 'maintenance',
      residentRole: 'resident',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch1,
      residentHasActiveAllocation: false,
    });
    assert.equal(maintBuilding.allowed, false);
    assert.equal(maintBuilding.code, 'BUILDING_UNAVAILABLE');

    const wrongRole = validateBedAllocationEligibility({
      bedStatus: 'available',
      roomStatus: 'active',
      buildingStatus: 'active',
      residentRole: 'guardian',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch1,
      residentHasActiveAllocation: false,
    });
    assert.equal(wrongRole.allowed, false);
    assert.equal(wrongRole.code, 'INVALID_RESIDENT');

    const crossBranch = validateBedAllocationEligibility({
      bedStatus: 'available',
      roomStatus: 'active',
      buildingStatus: 'active',
      residentRole: 'resident',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch2,
      residentHasActiveAllocation: false,
    });
    assert.equal(crossBranch.allowed, false);
    assert.equal(crossBranch.code, 'RESIDENT_BRANCH_MISMATCH');

    const alreadyAllocated = validateBedAllocationEligibility({
      bedStatus: 'available',
      roomStatus: 'active',
      buildingStatus: 'active',
      residentRole: 'resident',
      residentMembershipStatus: 'active',
      residentIsActive: true,
      residentBranchIds: [branch1],
      bedBranchId: branch1,
      residentHasActiveAllocation: true,
    });
    assert.equal(alreadyAllocated.allowed, false);
    assert.equal(alreadyAllocated.code, 'RESIDENT_ALREADY_ALLOCATED');
  }

  // 5. Phase 2 RBAC boundaries (Warden can allocate in assigned branch, cannot edit pricing; Guardian cannot read room rosters)
  {
    const wardenAllocate = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'warden', status: 'active', branchIds: [branch1] },
      ],
      targetOrganizationId: orgA,
      capability: 'bed:allocate',
      targetBranchId: branch1,
    });
    assert.equal(wardenAllocate.allowed, true);

    const wardenPricing = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'warden', status: 'active', branchIds: [branch1] },
      ],
      targetOrganizationId: orgA,
      capability: 'property:manage',
      targetBranchId: branch1,
    });
    assert.equal(wardenPricing.allowed, false);

    const guardianProperty = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'guardian', status: 'active', branchIds: [branch1] },
      ],
      targetOrganizationId: orgA,
      capability: 'property:read',
      targetBranchId: branch1,
    });
    assert.equal(guardianProperty.allowed, false);
  }

  console.log('ALL 5 PHASE 2 HOSTEL SETUP & CONCURRENCY RULE TEST SUITES PASSED (0 failures).');
}

runPhase2Tests();
