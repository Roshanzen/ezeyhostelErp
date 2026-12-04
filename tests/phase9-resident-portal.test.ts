import assert from 'node:assert/strict';
import { evaluateTenantAuthorization } from '../src/server/auth.ts';
import { OPENAPI_V1_SPEC } from '../src/server/openapi.ts';
import {
  computeResidentPortalMetrics,
  resolveResidentPortalTarget,
} from '../src/server/residentPortalRules.ts';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('resolveResidentPortalTarget: enforces strict horizontal isolation for residents', () => {
  const selfOmitted = resolveResidentPortalTarget({
    actorUserId: 'res-1',
    actorEffectiveRole: 'resident',
  });
  assert.equal(selfOmitted.allowed, true);
  if (selfOmitted.allowed) {
    assert.equal(selfOmitted.mode, 'self');
    assert.equal(selfOmitted.targetResidentUserId, 'res-1');
  }

  const selfExplicit = resolveResidentPortalTarget({
    actorUserId: 'res-1',
    actorEffectiveRole: 'resident',
    requestedResidentUserId: 'res-1',
  });
  assert.equal(selfExplicit.allowed, true);

  const horizontalBlocked = resolveResidentPortalTarget({
    actorUserId: 'res-1',
    actorEffectiveRole: 'resident',
    requestedResidentUserId: 'res-2',
  });
  assert.equal(horizontalBlocked.allowed, false);
  if (!horizontalBlocked.allowed) {
    assert.equal(horizontalBlocked.statusCode, 403);
    assert.equal(horizontalBlocked.code, 'RESIDENT_SELF_ONLY');
  }
});

runTest('resolveResidentPortalTarget: allows staff stay-sheet inspection while Guardian remains hard-blocked', () => {
  const staffInspect = resolveResidentPortalTarget({
    actorUserId: 'warden-1',
    actorEffectiveRole: 'warden',
    requestedResidentUserId: 'res-2',
  });
  assert.equal(staffInspect.allowed, true);
  if (staffInspect.allowed) {
    assert.equal(staffInspect.mode, 'staff_inspect');
    assert.equal(staffInspect.targetResidentUserId, 'res-2');
  }

  const guardianDecision = evaluateTenantAuthorization({
    isPlatformSuperAdmin: false,
    memberships: [
      {
        organizationId: 'org-1',
        role: 'guardian',
        status: 'active',
        branchIds: ['branch-1'],
      },
    ],
    targetOrganizationId: 'org-1',
    capability: 'resident:read',
    targetBranchId: 'branch-1',
  });
  assert.equal(guardianDecision.allowed, false);
  assert.equal(guardianDecision.denyCode, 'ROLE_PERMISSION_DENIED');

  const guardianRestrictedDomain = evaluateTenantAuthorization({
    isPlatformSuperAdmin: false,
    memberships: [
      {
        organizationId: 'org-1',
        role: 'guardian',
        status: 'active',
        branchIds: ['branch-1'],
      },
    ],
    targetOrganizationId: 'org-1',
    capability: 'attendance:read',
    targetBranchId: 'branch-1',
  });
  assert.equal(guardianRestrictedDomain.allowed, false);
  assert.equal(guardianRestrictedDomain.denyCode, 'GUARDIAN_RESTRICTED');
});

runTest('computeResidentPortalMetrics: calculates exact BigInt cents excluding voided invoices', () => {
  const summary = computeResidentPortalMetrics(
    [
      {
        status: 'paid',
        totalAmount: '12000.50',
        paidAmount: '12000.50',
        balanceDue: '0.00',
        dueDate: '2026-10-10',
      },
      {
        status: 'partial',
        totalAmount: '12000.50',
        paidAmount: '4500.25',
        balanceDue: '7500.25',
        dueDate: '2026-11-10',
      },
      {
        status: 'unpaid',
        totalAmount: '1500.00',
        paidAmount: '0.00',
        balanceDue: '1500.00',
        dueDate: '2026-12-20',
      },
      {
        status: 'void',
        totalAmount: '9999.00',
        paidAmount: '0.00',
        balanceDue: '9999.00',
        dueDate: '2026-10-01',
      },
    ],
    '2026-12-03'
  );

  assert.equal(summary.totalBilled, '25501.00');
  assert.equal(summary.totalPaid, '16500.75');
  assert.equal(summary.balanceDue, '9000.25');
  assert.equal(summary.openInvoiceCount, 2);
  assert.equal(summary.overdueCount, 1);
});

runTest('OpenAPI v1.9.0+ contract includes /organizations/{orgId}/resident-portal', () => {
  assert.ok(
    OPENAPI_V1_SPEC.info.version.startsWith('1.') &&
      Number(OPENAPI_V1_SPEC.info.version.split('.')[1]) >= 9,
    'OpenAPI version must be v1.9.0+'
  );
  const paths = OPENAPI_V1_SPEC.paths as Record<string, Record<string, unknown>>;
  assert.ok(
    paths['/organizations/{orgId}/resident-portal']?.get,
    'GET /organizations/{orgId}/resident-portal must be documented'
  );
});

console.log('\nAll Phase 9 resident self-service & receipt portal tests passed.');
