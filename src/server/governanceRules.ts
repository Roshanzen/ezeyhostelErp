import { BRANCH_SCOPED_ROLES, type EffectiveRole, type OrgRole } from '../shared/rbac.ts';

export type EditableMembershipStatus = 'active' | 'suspended';

export interface ValidateMembershipMutationInput {
  actorUserId: string;
  actorEffectiveRole: EffectiveRole;
  actorAllowedBranchIds: string[] | 'all';
  targetUserId: string;
  targetCurrentRole: OrgRole;
  targetCurrentStatus: 'active' | 'suspended' | 'revoked';
  nextRole?: OrgRole;
  nextStatus?: EditableMembershipStatus;
  nextBranchIds?: string[];
}

export type ValidateMembershipMutationResult =
  | { valid: true; effectiveRole: OrgRole; effectiveStatus: EditableMembershipStatus }
  | {
      valid: false;
      statusCode: 400 | 403 | 409;
      code:
        | 'REVOKED_MEMBERSHIP_IMMUTABLE'
        | 'PRIVILEGE_ESCALATION_BLOCKED'
        | 'SELF_MODIFICATION_BLOCKED'
        | 'BRANCH_SCOPE_REQUIRED'
        | 'CROSS_BRANCH_DENIED';
      message: string;
    };

export function validateMembershipMutation(
  input: ValidateMembershipMutationInput
): ValidateMembershipMutationResult {
  if (input.targetCurrentStatus === 'revoked') {
    return {
      valid: false,
      statusCode: 409,
      code: 'REVOKED_MEMBERSHIP_IMMUTABLE',
      message: 'Revoked memberships must be re-granted via membership grant rather than edited.',
    };
  }

  const effectiveRole = input.nextRole ?? input.targetCurrentRole;
  const effectiveStatus: EditableMembershipStatus =
    input.nextStatus ?? (input.targetCurrentStatus === 'suspended' ? 'suspended' : 'active');

  if (
    input.actorUserId === input.targetUserId &&
    (effectiveStatus !== 'active' || effectiveRole !== input.targetCurrentRole)
  ) {
    return {
      valid: false,
      statusCode: 400,
      code: 'SELF_MODIFICATION_BLOCKED',
      message: 'You cannot suspend or downgrade your own active organization membership.',
    };
  }

  if (input.actorEffectiveRole === 'manager') {
    if (
      input.targetCurrentRole === 'organization_owner' ||
      input.targetCurrentRole === 'manager'
    ) {
      return {
        valid: false,
        statusCode: 403,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: 'Managers cannot modify Organization Owner or peer Manager memberships.',
      };
    }

    if (effectiveRole === 'organization_owner' || effectiveRole === 'manager') {
      return {
        valid: false,
        statusCode: 403,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: 'Managers cannot promote members to Organization Owner or Manager.',
      };
    }
  }

  if (input.nextBranchIds !== undefined) {
    if (BRANCH_SCOPED_ROLES.has(effectiveRole) && input.nextBranchIds.length === 0) {
      return {
        valid: false,
        statusCode: 400,
        code: 'BRANCH_SCOPE_REQUIRED',
        message: `Role '${effectiveRole}' must remain assigned to at least one authorized branch.`,
      };
    }

    if (input.actorAllowedBranchIds !== 'all') {
      const allowedSet = new Set(input.actorAllowedBranchIds);
      const unauthorized = input.nextBranchIds.find((id) => !allowedSet.has(id));
      if (unauthorized) {
        return {
          valid: false,
          statusCode: 403,
          code: 'CROSS_BRANCH_DENIED',
          message: 'You can only assign users to branches within your own branch scope.',
        };
      }
    }
  }

  return {
    valid: true,
    effectiveRole,
    effectiveStatus,
  };
}
