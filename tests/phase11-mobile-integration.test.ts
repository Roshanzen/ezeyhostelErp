import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { closePool, db } from '../src/db/index.ts';
import { insertOneAndFetch } from '../src/db/mysqlHelpers.ts';
import {
  accommodationCategories,
  bedAllocations,
  beds,
  branches,
  buildings,
  facilityReservations,
  facilitySlots,
  floors,
  invoices,
  laundryOrders,
  laundryVendors,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  organizations,
  paymentProofSubmissions,
  payments,
  residentGuardianLinks,
  residentLeaveRequests,
  residentProfiles,
  rooms,
  secureFiles,
  sosAlerts,
  users,
} from '../src/db/schema.ts';
import { evaluateSessionValidity, evaluateTenantAuthorization } from '../src/server/auth.ts';
import { auditServerOpenApiParity } from '../src/server/contractParity.ts';
import {
  buildReceiptPdfBuffer,
  computeLaundryTotalCents,
  deriveLaundryPayerIdentity,
  SOS_DISCLAIMER,
  validateLaundryTransition,
  validatePaymentProofDecision,
  validateSosTransition,
} from '../src/server/mobileOpsRules.ts';
import { OPENAPI_V1_SPEC } from '../src/server/openapi.ts';

async function runTests() {
  // 1. Mobile Ops Pure Business Rules
  {
    const calc = computeLaundryTotalCents({
      perKgRateCents: 12000n,
      heavyItemRateCents: 18000n,
      washKg: 3,
      jacketCount: 2,
    });
    assert.equal(calc.ok, true);
    if (calc.ok) {
      assert.equal(calc.totalCents, 72000n);
    }

    const emptyOrder = computeLaundryTotalCents({
      perKgRateCents: 12000n,
      heavyItemRateCents: 18000n,
      washKg: 0,
      jacketCount: 0,
    });
    assert.equal(emptyOrder.ok, false);

    assert.equal(deriveLaundryPayerIdentity('resident'), 'Resident');
    assert.equal(deriveLaundryPayerIdentity('warden'), 'Staff / Hostel Bulk Linen');
    assert.equal(deriveLaundryPayerIdentity('guardian'), 'Guardian');

    assert.equal(validateLaundryTransition('requested', 'washing').ok, true);
    assert.equal(validateLaundryTransition('delivered', 'cancelled').ok, false);

    assert.equal(validateSosTransition('open', 'acknowledged').ok, true);
    assert.equal(validateSosTransition('resolved', 'open').ok, false);
    assert.ok(SOS_DISCLAIMER.includes('emergency services'));

    assert.equal(
      validatePaymentProofDecision({
        currentStatus: 'pending_verification',
        decision: 'rejected',
        rejectionReason: '',
      }).ok,
      false
    );
    assert.equal(
      validatePaymentProofDecision({
        currentStatus: 'approved',
        decision: 'approved',
      }).ok,
      false
    );

    const pdf = buildReceiptPdfBuffer(['Ezeyhostel Receipt', 'Amount: NPR 12000.00']);
    assert.ok(pdf.toString('utf8').startsWith('%PDF-1.4'));
    assert.ok(pdf.toString('utf8').includes('%%EOF'));
  }

  // 2. OpenAPI 100% Route Parity (including Phase 11 mobile-aligned endpoints)
  {
    const report = auditServerOpenApiParity(OPENAPI_V1_SPEC.paths);
    assert.deepEqual(
      report.missingRoutes,
      [],
      `OpenAPI parity missing routes: ${JSON.stringify(report.missingRoutes)}`
    );
    assert.ok(report.totalLiveRoutes >= 115, `Expected >=115 live routes, got ${report.totalLiveRoutes}`);
  }

  // 3. Role, Tenant, Branch, Token Revocation & Guardian Isolation Checks
  {
    const org1 = crypto.randomUUID();
    const org2 = crypto.randomUUID();
    const branchA = crypto.randomUUID();
    const branchB = crypto.randomUUID();

    // Owner accesses all branches in Org 1, blocked in Org 2
    assert.equal(
      evaluateTenantAuthorization({
        isPlatformSuperAdmin: false,
        memberships: [{ organizationId: org1, role: 'organization_owner', status: 'active', branchIds: [] }],
        targetOrganizationId: org1,
        capability: 'report:read',
        targetBranchId: branchB,
      }).allowed,
      true
    );
    assert.equal(
      evaluateTenantAuthorization({
        isPlatformSuperAdmin: false,
        memberships: [{ organizationId: org1, role: 'organization_owner', status: 'active', branchIds: [] }],
        targetOrganizationId: org2,
        capability: 'report:read',
      }).denyCode,
      'CROSS_TENANT_DENIED'
    );

    // Warden restricted to assigned branch A, blocked on branch B
    assert.equal(
      evaluateTenantAuthorization({
        isPlatformSuperAdmin: false,
        memberships: [{ organizationId: org1, role: 'warden', status: 'active', branchIds: [branchA] }],
        targetOrganizationId: org1,
        capability: 'leave:approve',
        targetBranchId: branchB,
      }).denyCode,
      'CROSS_BRANCH_DENIED'
    );

    // Kitchen staff blocked from finance and attendance
    assert.equal(
      evaluateTenantAuthorization({
        isPlatformSuperAdmin: false,
        memberships: [{ organizationId: org1, role: 'kitchen_staff', status: 'active', branchIds: [branchA] }],
        targetOrganizationId: org1,
        capability: 'finance:read',
      }).denyCode,
      'ROLE_PERMISSION_DENIED'
    );

    // Guardian hard-blocked on attendance, leave, kitchen, maintenance
    assert.equal(
      evaluateTenantAuthorization({
        isPlatformSuperAdmin: false,
        memberships: [{ organizationId: org1, role: 'guardian', status: 'active', branchIds: [branchA] }],
        targetOrganizationId: org1,
        capability: 'leave:read',
      }).denyCode,
      'GUARDIAN_RESTRICTED'
    );

    // Revoked token & deactivated user rejected
    const nowSec = Math.floor(Date.now() / 1000);
    assert.equal(
      evaluateSessionValidity({ isActive: false, tokenRevokedAfter: null }, nowSec).reason,
      'ACCOUNT_DEACTIVATED'
    );
    assert.equal(
      evaluateSessionValidity(
        { isActive: true, tokenRevokedAfter: new Date((nowSec + 60) * 1000) },
        nowSec
      ).reason,
      'TOKEN_REVOKED'
    );
  }

  // 4. Shared PostgreSQL Cross-Platform Consistency Check (isolated & cleaned up)
  {
    const suffix = crypto.randomBytes(4).toString('hex');
    let orgId = '';
    const userIds: string[] = [];

    try {
      const ownerUser = await insertOneAndFetch(db, users, {
        uid: `test-owner-${suffix}`,
        email: `owner-${suffix}@ezeyhostel.test`,
        fullName: 'Test Owner',
        isActive: true,
      });
      const wardenUser = await insertOneAndFetch(db, users, {
        uid: `test-warden-${suffix}`,
        email: `warden-${suffix}@ezeyhostel.test`,
        fullName: 'Test Warden',
        isActive: true,
      });
      const residentUser = await insertOneAndFetch(db, users, {
        uid: `test-res-${suffix}`,
        email: `resident-${suffix}@ezeyhostel.test`,
        fullName: 'Test Resident',
        isActive: true,
      });
      userIds.push(ownerUser.id, wardenUser.id, residentUser.id);

      const org = await insertOneAndFetch(db, organizations, {
        name: `Test Org ${suffix}`,
        slug: `test-org-${suffix}`,
        createdByUserId: ownerUser.id,
      });
      orgId = org.id;

      const branch = await insertOneAndFetch(db, branches, {
        organizationId: orgId,
        name: 'Branch A',
        code: `BRA-${suffix}`,
      });

      const ownerMem = await insertOneAndFetch(db, organizationMemberships, {
        organizationId: orgId,
        userId: ownerUser.id,
        role: 'organization_owner',
        status: 'active',
      });
      const wardenMem = await insertOneAndFetch(db, organizationMemberships, {
        organizationId: orgId,
        userId: wardenUser.id,
        role: 'warden',
        status: 'active',
      });
      const resMem = await insertOneAndFetch(db, organizationMemberships, {
        organizationId: orgId,
        userId: residentUser.id,
        role: 'resident',
        status: 'active',
      });

      await db.insert(membershipBranchScopes).values([
        { organizationId: orgId, membershipId: wardenMem.id, branchId: branch.id },
        { organizationId: orgId, membershipId: resMem.id, branchId: branch.id },
      ]);

      // Owner sets up category -> building -> floor -> room -> bed -> resident allocation
      const cat = await insertOneAndFetch(db, accommodationCategories, {
        organizationId: orgId,
        branchId: branch.id,
        name: 'Standard 2-Bed',
        code: `STD-${suffix}`,
        monthlyRent: '12000.00',
        securityDeposit: '10000.00',
      });
      const bldg = await insertOneAndFetch(db, buildings, {
        organizationId: orgId,
        branchId: branch.id,
        name: 'Block A',
        code: `BLK-${suffix}`,
      });
      const flr = await insertOneAndFetch(db, floors, {
        organizationId: orgId,
        branchId: branch.id,
        buildingId: bldg.id,
        floorNumber: 1,
        label: '1st Floor',
      });
      const rm = await insertOneAndFetch(db, rooms, {
        organizationId: orgId,
        branchId: branch.id,
        buildingId: bldg.id,
        floorId: flr.id,
        categoryId: cat.id,
        roomNumber: '101',
        capacity: 2,
      });
      const bd = await insertOneAndFetch(db, beds, {
        organizationId: orgId,
        branchId: branch.id,
        roomId: rm.id,
        bedCode: '101-A',
        status: 'occupied',
      });
      const profile = await insertOneAndFetch(db, residentProfiles, {
        organizationId: orgId,
        branchId: branch.id,
        userId: residentUser.id,
        residentCode: `RES-${suffix}`,
        status: 'active',
        kycStatus: 'verified',
        emergencyContactName: 'Guardian Sharma',
        emergencyContactPhone: '+977-9800000001',
        agreedMonthlyRent: '12000.00',
        securityDepositHeld: '10000.00',
      });
      await db.insert(bedAllocations).values({
        organizationId: orgId,
        branchId: branch.id,
        bedId: bd.id,
        roomId: rm.id,
        residentUserId: residentUser.id,
        status: 'active',
        effectiveMonthlyRent: '12000.00',
        activeBedLock: bd.id,
        activeResidentLock: residentUser.id,
      });

      // Resident submits leave request -> Warden approves -> Resident reads updated status
      const leave = await insertOneAndFetch(db, residentLeaveRequests, {
        organizationId: orgId,
        branchId: branch.id,
        residentProfileId: profile.id,
        residentUserId: residentUser.id,
        leaveCode: `LVE-${suffix}`,
        leaveType: 'home_visit',
        startDate: '2026-12-10',
        endDate: '2026-12-12',
        destination: 'Pokhara',
        reason: 'Family visit',
        status: 'pending',
      });

      await db
        .update(residentLeaveRequests)
        .set({ status: 'approved', reviewedByUserId: wardenUser.id, reviewedAt: new Date() })
        .where(eq(residentLeaveRequests.id, leave.id));

      const [reloadedLeave] = await db
        .select()
        .from(residentLeaveRequests)
        .where(eq(residentLeaveRequests.id, leave.id));
      assert.equal(reloadedLeave.status, 'approved');

      // Shared Facility & Laundry records exist under same org/branch
      const slot = await insertOneAndFetch(db, facilitySlots, {
        organizationId: orgId,
        branchId: branch.id,
        facilityName: 'Study Room 1',
        slotDate: '2026-12-10',
        timeRange: '18:00 - 19:00',
        capacity: 1,
      });
      const vendor = await insertOneAndFetch(db, laundryVendors, {
        organizationId: orgId,
        branchId: branch.id,
        name: 'Sajilo Wash',
        location: 'Kathmandu',
        perKgRate: '120.00',
        heavyItemRate: '180.00',
      });
      assert.ok(slot.id);
      assert.ok(vendor.id);
      assert.ok(ownerMem.id);
    } finally {
      if (orgId) {
        await db.delete(facilityReservations).where(eq(facilityReservations.organizationId, orgId));
        await db.delete(facilitySlots).where(eq(facilitySlots.organizationId, orgId));
        await db.delete(laundryOrders).where(eq(laundryOrders.organizationId, orgId));
        await db.delete(laundryVendors).where(eq(laundryVendors.organizationId, orgId));
        await db.delete(sosAlerts).where(eq(sosAlerts.organizationId, orgId));
        await db.delete(paymentProofSubmissions).where(eq(paymentProofSubmissions.organizationId, orgId));
        await db.delete(payments).where(eq(payments.organizationId, orgId));
        await db.delete(invoices).where(eq(invoices.organizationId, orgId));
        await db.delete(residentLeaveRequests).where(eq(residentLeaveRequests.organizationId, orgId));
        await db.delete(residentGuardianLinks).where(eq(residentGuardianLinks.organizationId, orgId));
        await db.delete(bedAllocations).where(eq(bedAllocations.organizationId, orgId));
        await db.delete(residentProfiles).where(eq(residentProfiles.organizationId, orgId));
        await db.delete(beds).where(eq(beds.organizationId, orgId));
        await db.delete(rooms).where(eq(rooms.organizationId, orgId));
        await db.delete(floors).where(eq(floors.organizationId, orgId));
        await db.delete(buildings).where(eq(buildings.organizationId, orgId));
        await db.delete(accommodationCategories).where(eq(accommodationCategories.organizationId, orgId));
        await db.delete(notifications).where(eq(notifications.organizationId, orgId));
        await db.delete(secureFiles).where(eq(secureFiles.organizationId, orgId));
        await db.delete(membershipBranchScopes).where(eq(membershipBranchScopes.organizationId, orgId));
        await db.delete(organizationMemberships).where(eq(organizationMemberships.organizationId, orgId));
        await db.delete(branches).where(eq(branches.organizationId, orgId));
        await db.delete(organizations).where(eq(organizations.id, orgId));
      }
      if (userIds.length > 0) {
        await db.delete(users).where(inArray(users.id, userIds));
      }
    }
  }

  console.log('ALL PHASE 11 CROSS-PLATFORM INTEGRATION & SECURITY TESTS PASSED.');
}

runTests()
  .then(() => closePool())
  .catch(async (err) => {
    console.error('Phase 11 tests failed:', err);
    await closePool();
    process.exit(1);
  });
