import assert from 'node:assert/strict';
import { validateMembershipMutation } from '../src/server/governanceRules.ts';
import { OPENAPI_V1_SPEC } from '../src/server/openapi.ts';

function runTest(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (error) {
    console.error(`FAIL: ${name}`);
    throw error;
  }
}

runTest('validateMembershipMutation: blocks edits on revoked memberships', () => {
  const result = validateMembershipMutation({
    actorUserId: 'admin-1',
    actorEffectiveRole: 'organization_owner',
    actorAllowedBranchIds: 'all',
    targetUserId: 'user-2',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'revoked',
    nextStatus: 'active',
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.code, 'REVOKED_MEMBERSHIP_IMMUTABLE');
    assert.equal(result.statusCode, 409);
  }
});

runTest('validateMembershipMutation: blocks self-suspension and self-role-change', () => {
  const suspendSelf = validateMembershipMutation({
    actorUserId: 'owner-1',
    actorEffectiveRole: 'organization_owner',
    actorAllowedBranchIds: 'all',
    targetUserId: 'owner-1',
    targetCurrentRole: 'organization_owner',
    targetCurrentStatus: 'active',
    nextStatus: 'suspended',
  });
  assert.equal(suspendSelf.valid, false);
  if (!suspendSelf.valid) {
    assert.equal(suspendSelf.code, 'SELF_MODIFICATION_BLOCKED');
    assert.equal(suspendSelf.statusCode, 400);
  }

  const demoteSelf = validateMembershipMutation({
    actorUserId: 'owner-1',
    actorEffectiveRole: 'organization_owner',
    actorAllowedBranchIds: 'all',
    targetUserId: 'owner-1',
    targetCurrentRole: 'organization_owner',
    targetCurrentStatus: 'active',
    nextRole: 'warden',
  });
  assert.equal(demoteSelf.valid, false);
  if (!demoteSelf.valid) {
    assert.equal(demoteSelf.code, 'SELF_MODIFICATION_BLOCKED');
  }
});

runTest('validateMembershipMutation: prevents manager privilege escalation and peer edits', () => {
  const editOwner = validateMembershipMutation({
    actorUserId: 'mgr-1',
    actorEffectiveRole: 'manager',
    actorAllowedBranchIds: ['branch-a'],
    targetUserId: 'owner-1',
    targetCurrentRole: 'organization_owner',
    targetCurrentStatus: 'active',
    nextStatus: 'suspended',
  });
  assert.equal(editOwner.valid, false);
  if (!editOwner.valid) {
    assert.equal(editOwner.code, 'PRIVILEGE_ESCALATION_BLOCKED');
    assert.equal(editOwner.statusCode, 403);
  }

  const editPeerManager = validateMembershipMutation({
    actorUserId: 'mgr-1',
    actorEffectiveRole: 'manager',
    actorAllowedBranchIds: ['branch-a'],
    targetUserId: 'mgr-2',
    targetCurrentRole: 'manager',
    targetCurrentStatus: 'active',
    nextBranchIds: ['branch-a'],
  });
  assert.equal(editPeerManager.valid, false);
  if (!editPeerManager.valid) {
    assert.equal(editPeerManager.code, 'PRIVILEGE_ESCALATION_BLOCKED');
  }

  const promoteToManager = validateMembershipMutation({
    actorUserId: 'mgr-1',
    actorEffectiveRole: 'manager',
    actorAllowedBranchIds: ['branch-a'],
    targetUserId: 'warden-1',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'active',
    nextRole: 'manager',
    nextBranchIds: ['branch-a'],
  });
  assert.equal(promoteToManager.valid, false);
  if (!promoteToManager.valid) {
    assert.equal(promoteToManager.code, 'PRIVILEGE_ESCALATION_BLOCKED');
  }
});

runTest('validateMembershipMutation: enforces branch requirement and caller branch boundary', () => {
  const missingBranch = validateMembershipMutation({
    actorUserId: 'owner-1',
    actorEffectiveRole: 'organization_owner',
    actorAllowedBranchIds: 'all',
    targetUserId: 'warden-1',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'active',
    nextRole: 'kitchen_staff',
    nextBranchIds: [],
  });
  assert.equal(missingBranch.valid, false);
  if (!missingBranch.valid) {
    assert.equal(missingBranch.code, 'BRANCH_SCOPE_REQUIRED');
    assert.equal(missingBranch.statusCode, 400);
  }

  const crossBranchAssign = validateMembershipMutation({
    actorUserId: 'mgr-1',
    actorEffectiveRole: 'manager',
    actorAllowedBranchIds: ['branch-a'],
    targetUserId: 'warden-1',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'active',
    nextBranchIds: ['branch-b'],
  });
  assert.equal(crossBranchAssign.valid, false);
  if (!crossBranchAssign.valid) {
    assert.equal(crossBranchAssign.code, 'CROSS_BRANCH_DENIED');
    assert.equal(crossBranchAssign.statusCode, 403);
  }
});

runTest('validateMembershipMutation: allows authorized owner/manager updates within scope', () => {
  const managerScopedUpdate = validateMembershipMutation({
    actorUserId: 'mgr-1',
    actorEffectiveRole: 'manager',
    actorAllowedBranchIds: ['branch-a', 'branch-b'],
    targetUserId: 'warden-1',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'active',
    nextRole: 'kitchen_staff',
    nextStatus: 'suspended',
    nextBranchIds: ['branch-a'],
  });
  assert.equal(managerScopedUpdate.valid, true);
  if (managerScopedUpdate.valid) {
    assert.equal(managerScopedUpdate.effectiveRole, 'kitchen_staff');
    assert.equal(managerScopedUpdate.effectiveStatus, 'suspended');
  }

  const ownerReactivateAndPromote = validateMembershipMutation({
    actorUserId: 'owner-1',
    actorEffectiveRole: 'organization_owner',
    actorAllowedBranchIds: 'all',
    targetUserId: 'warden-1',
    targetCurrentRole: 'warden',
    targetCurrentStatus: 'suspended',
    nextRole: 'manager',
    nextStatus: 'active',
    nextBranchIds: ['branch-a', 'branch-b'],
  });
  assert.equal(ownerReactivateAndPromote.valid, true);
  if (ownerReactivateAndPromote.valid) {
    assert.equal(ownerReactivateAndPromote.effectiveRole, 'manager');
    assert.equal(ownerReactivateAndPromote.effectiveStatus, 'active');
  }
});

runTest('OpenAPI v1.8.0+ contract parity includes all Phase 8 governance endpoints', () => {
  assert.equal(OPENAPI_V1_SPEC.openapi, '3.1.0');
  assert.ok(OPENAPI_V1_SPEC.info.version.startsWith('1.'), 'OpenAPI major version must remain v1');

  const paths = OPENAPI_V1_SPEC.paths as Record<string, Record<string, unknown>>;
  assert.ok(paths['/auth/profile']?.patch, 'PATCH /auth/profile must be documented');
  assert.ok(paths['/organizations/{orgId}']?.get, 'GET /organizations/{orgId} must be documented');
  assert.ok(paths['/organizations/{orgId}']?.patch, 'PATCH /organizations/{orgId} must be documented');
  assert.ok(paths['/branches/{branchId}']?.patch, 'PATCH /branches/{branchId} must be documented');
  assert.ok(paths['/memberships/{membershipId}']?.patch, 'PATCH /memberships/{membershipId} must be documented');
  assert.ok(paths['/memberships/{membershipId}/revoke']?.post, 'POST /memberships/{membershipId}/revoke must be documented');
  assert.ok(paths['/notifications/read-all']?.post, 'POST /notifications/read-all must be documented');
  assert.ok(paths['/organizations/{orgId}/reports/export']?.get, 'GET /organizations/{orgId}/reports/export must be documented');
});

console.log('\nAll Phase 8 governance & contract verification tests passed.');
