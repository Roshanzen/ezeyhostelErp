import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  evaluateSessionValidity,
  evaluateTenantAuthorization,
} from '../src/server/auth.ts';
import {
  evaluateFileReadAccess,
  resolveConfinedVaultPath,
  sanitizeOriginalFileName,
} from '../src/server/vault.ts';

function runTests() {
  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();
  const branchA2 = crypto.randomUUID();
  const branchB1 = crypto.randomUUID();
  const userA = crypto.randomUUID();
  const userB = crypto.randomUUID();

  // 1. Cross-tenant isolation: Org A Owner cannot access Org B
  {
    const res = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'organization_owner', status: 'active', branchIds: [] },
      ],
      targetOrganizationId: orgB,
      capability: 'org:read',
    });
    assert.equal(res.allowed, false);
    assert.equal(res.denyCode, 'CROSS_TENANT_DENIED');
  }

  // 2. Cross-branch isolation: Branch 1 Manager allowed on Branch 1, blocked on Branch 2
  {
    const ok = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'manager', status: 'active', branchIds: [branchA1] },
      ],
      targetOrganizationId: orgA,
      capability: 'branch:read',
      targetBranchId: branchA1,
    });
    assert.equal(ok.allowed, true);

    const denied = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'manager', status: 'active', branchIds: [branchA1] },
      ],
      targetOrganizationId: orgA,
      capability: 'branch:read',
      targetBranchId: branchA2,
    });
    assert.equal(denied.allowed, false);
    assert.equal(denied.denyCode, 'CROSS_BRANCH_DENIED');
  }

  // 3. Revoked membership ignored immediately
  {
    const res = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'warden', status: 'revoked', branchIds: [branchA1] },
      ],
      targetOrganizationId: orgA,
      capability: 'branch:read',
      targetBranchId: branchA1,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.denyCode, 'CROSS_TENANT_DENIED');
  }

  // 4. Deactivated user & revoked token timestamps rejected
  {
    const nowSec = Math.floor(Date.now() / 1000);
    assert.deepEqual(
      evaluateSessionValidity({ isActive: false, tokenRevokedAfter: null }, nowSec),
      { valid: false, reason: 'ACCOUNT_DEACTIVATED' }
    );
    assert.deepEqual(
      evaluateSessionValidity(
        { isActive: true, tokenRevokedAfter: new Date((nowSec + 10) * 1000) },
        nowSec
      ),
      { valid: false, reason: 'TOKEN_REVOKED' }
    );
    assert.deepEqual(
      evaluateSessionValidity(
        { isActive: true, tokenRevokedAfter: new Date((nowSec - 10) * 1000) },
        nowSec
      ),
      { valid: true }
    );
  }

  // 5. Guardian hard-restriction on attendance/movement/leave/meal operational data
  {
    const res = evaluateTenantAuthorization({
      isPlatformSuperAdmin: false,
      memberships: [
        { organizationId: orgA, role: 'guardian', status: 'active', branchIds: [branchA1] },
      ],
      targetOrganizationId: orgA,
      capability: 'ops:restricted_resident_data',
      targetBranchId: branchA1,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.denyCode, 'GUARDIAN_RESTRICTED');
  }

  // 6. Private vault path traversal blocked & cross-tenant download denied
  {
    assert.throws(() => resolveConfinedVaultPath('../../etc/passwd'));
    assert.throws(() => resolveConfinedVaultPath('../server.ts'));
    assert.equal(sanitizeOriginalFileName('../../secret<id>.pdf'), 'secret_id_.pdf');

    const crossTenantDownload = evaluateFileReadAccess({
      effectiveRole: 'organization_owner',
      actorUserId: userA,
      actorOrganizationId: orgA,
      allowedBranchIds: 'all',
      file: {
        organizationId: orgB,
        branchId: branchB1,
        uploadedByUserId: userB,
        subjectUserId: null,
        visibilityScope: 'branch_staff',
      },
    });
    assert.equal(crossTenantDownload, false);

    const guardianNonBilling = evaluateFileReadAccess({
      effectiveRole: 'guardian',
      actorUserId: userA,
      actorOrganizationId: orgA,
      allowedBranchIds: [branchA1],
      file: {
        organizationId: orgA,
        branchId: branchA1,
        uploadedByUserId: userB,
        subjectUserId: userA,
        visibilityScope: 'resident_private',
      },
    });
    assert.equal(guardianNonBilling, false);

    const guardianBilling = evaluateFileReadAccess({
      effectiveRole: 'guardian',
      actorUserId: userA,
      actorOrganizationId: orgA,
      allowedBranchIds: [branchA1],
      file: {
        organizationId: orgA,
        branchId: branchA1,
        uploadedByUserId: userB,
        subjectUserId: userA,
        visibilityScope: 'guardian_billing',
      },
    });
    assert.equal(guardianBilling, true);
  }

  console.log('ALL 6 PHASE 1 SECURITY TEST SUITES PASSED (0 failures).');
}

runTests();
