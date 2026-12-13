import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { and, count, eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { db } from '../db/index.ts';
import { updateOneAndFetch } from '../db/mysqlHelpers.ts';
import {
  branches,
  membershipBranchScopes,
  organizationMemberships,
  organizations,
  users,
} from '../db/schema.ts';
import {
  BRANCH_SCOPED_ROLES,
  type Capability,
  type EffectiveRole,
  type OrgRole,
  roleHasCapability,
} from '../shared/rbac.ts';
import { recordAuditEvent } from './audit.ts';

export interface HydratedMembership {
  membershipId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  organizationStatus: string;
  role: OrgRole;
  status: 'active' | 'suspended' | 'revoked';
  branchIds: string[];
  branches: Array<{
    id: string;
    name: string;
    code: string;
    status: string;
  }>;
}

export interface AuthUserRecord {
  id: string;
  uid: string;
  email: string;
  fullName: string;
  phone: string | null;
  avatarUrl: string | null;
  isPlatformSuperAdmin: boolean;
  isActive: boolean;
  tokenRevokedAfter: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
}

export interface AuthContext {
  decodedToken: DecodedIdToken;
  user: AuthUserRecord;
  memberships: HydratedMembership[];
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthContext;
}

export interface SessionValidityResult {
  valid: boolean;
  reason?: 'ACCOUNT_DEACTIVATED' | 'TOKEN_REVOKED';
}

export function evaluateSessionValidity(
  user: Pick<AuthUserRecord, 'isActive' | 'tokenRevokedAfter'>,
  tokenAuthTimeSeconds: number
): SessionValidityResult {
  if (!user.isActive) {
    return { valid: false, reason: 'ACCOUNT_DEACTIVATED' };
  }
  if (user.tokenRevokedAfter) {
    const authTimeMs = tokenAuthTimeSeconds * 1000;
    if (authTimeMs < user.tokenRevokedAfter.getTime()) {
      return { valid: false, reason: 'TOKEN_REVOKED' };
    }
  }
  return { valid: true };
}

export interface TenantAuthorizationInput {
  isPlatformSuperAdmin: boolean;
  memberships: Array<{
    organizationId: string;
    role: OrgRole;
    status: string;
    branchIds: string[];
  }>;
  targetOrganizationId: string;
  capability: Capability;
  targetBranchId?: string | null;
}

export interface TenantAuthorizationResult {
  allowed: boolean;
  effectiveRole?: EffectiveRole;
  allowedBranchIds: string[] | 'all';
  denyCode?:
    | 'CROSS_TENANT_DENIED'
    | 'CROSS_BRANCH_DENIED'
    | 'ROLE_PERMISSION_DENIED'
    | 'GUARDIAN_RESTRICTED';
  denyMessage?: string;
}

export function evaluateTenantAuthorization(
  input: TenantAuthorizationInput
): TenantAuthorizationResult {
  if (input.isPlatformSuperAdmin) {
    return {
      allowed: true,
      effectiveRole: 'platform_super_admin',
      allowedBranchIds: 'all',
    };
  }

  const membership = input.memberships.find(
    (m) => m.organizationId === input.targetOrganizationId && m.status === 'active'
  );

  if (!membership) {
    return {
      allowed: false,
      allowedBranchIds: [],
      denyCode: 'CROSS_TENANT_DENIED',
      denyMessage: 'Access denied: you do not have an active membership in this organization.',
    };
  }

  if (
    membership.role === 'guardian' &&
    (input.capability === 'ops:restricted_resident_data' ||
      input.capability.startsWith('kitchen:') ||
      input.capability.startsWith('attendance:') ||
      input.capability.startsWith('movement:') ||
      input.capability.startsWith('leave:') ||
      input.capability.startsWith('notice:') ||
      input.capability.startsWith('maintenance:') ||
      input.capability.startsWith('report:'))
  ) {
    return {
      allowed: false,
      effectiveRole: 'guardian',
      allowedBranchIds: membership.branchIds,
      denyCode: 'GUARDIAN_RESTRICTED',
      denyMessage:
        'Guardian accounts are strictly prohibited from accessing attendance, movement, leave, meal, maintenance, or internal reporting records.',
    };
  }

  if (!roleHasCapability(membership.role, input.capability)) {
    return {
      allowed: false,
      effectiveRole: membership.role,
      allowedBranchIds:
        membership.role === 'organization_owner' ? 'all' : membership.branchIds,
      denyCode: 'ROLE_PERMISSION_DENIED',
      denyMessage: `Access denied: role '${membership.role}' does not hold capability '${input.capability}'.`,
    };
  }

  if (membership.role === 'organization_owner') {
    return {
      allowed: true,
      effectiveRole: 'organization_owner',
      allowedBranchIds: 'all',
    };
  }

  if (BRANCH_SCOPED_ROLES.has(membership.role) && input.targetBranchId) {
    if (!membership.branchIds.includes(input.targetBranchId)) {
      return {
        allowed: false,
        effectiveRole: membership.role,
        allowedBranchIds: membership.branchIds,
        denyCode: 'CROSS_BRANCH_DENIED',
        denyMessage: 'Access denied: this branch is outside your authorized branch scope.',
      };
    }
  }

  return {
    allowed: true,
    effectiveRole: membership.role,
    allowedBranchIds: membership.branchIds,
  };
}

async function syncAuthenticatedUser(decoded: DecodedIdToken): Promise<AuthUserRecord> {
  const normalizedEmail = (decoded.email || `${decoded.uid}@ezeyhostel.local`).toLowerCase();
  const displayName =
    decoded.name?.trim() || normalizedEmail.split('@')[0] || 'Ezeyhostel User';
  const avatarUrl = decoded.picture || null;

  try {
    const configuredAdminEmail = process.env.PLATFORM_SUPER_ADMIN_EMAIL?.toLowerCase().trim();
    const matchesConfiguredAdmin =
      Boolean(configuredAdminEmail) && normalizedEmail === configuredAdminEmail;

    // 1. Check if user already exists by Firebase UID
    const existingByUid = await db
      .select()
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    if (existingByUid.length > 0) {
      const updated = await updateOneAndFetch(db, users, existingByUid[0].id, {
        email: normalizedEmail,
        fullName: existingByUid[0].fullName || displayName,
        avatarUrl,
        ...(matchesConfiguredAdmin && !existingByUid[0].isPlatformSuperAdmin
          ? { isPlatformSuperAdmin: true }
          : {}),
        lastLoginAt: new Date(),
        updatedAt: new Date(),
      });
      return updated!;
    }

    // 2. Check if user was pre-invited by email (pending:<uuid> placeholder UID)
    const existingByEmail = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    if (existingByEmail.length > 0) {
      const updated = await updateOneAndFetch(db, users, existingByEmail[0].id, {
        uid: decoded.uid,
        avatarUrl,
        ...(matchesConfiguredAdmin && !existingByEmail[0].isPlatformSuperAdmin
          ? { isPlatformSuperAdmin: true }
          : {}),
        lastLoginAt: new Date(),
        updatedAt: new Date(),
      });
      return updated!;
    }

    // 3. First-run platform bootstrap: only if zero Platform Super Admins exist
    const superAdminCountResult = await db
      .select({ total: count() })
      .from(users)
      .where(eq(users.isPlatformSuperAdmin, true));
    const hasSuperAdmin = Number(superAdminCountResult[0]?.total ?? 0) > 0;
    const shouldBootstrapSuperAdmin = !hasSuperAdmin || matchesConfiguredAdmin;

    await db
      .insert(users)
      .values({
        id: randomUUID(),
        uid: decoded.uid,
        email: normalizedEmail,
        fullName: displayName,
        avatarUrl,
        isPlatformSuperAdmin: shouldBootstrapSuperAdmin,
        isActive: true,
        lastLoginAt: new Date(),
      })
      .onDuplicateKeyUpdate({
        set: {
          uid: decoded.uid,
          email: normalizedEmail,
          avatarUrl,
          ...(matchesConfiguredAdmin ? { isPlatformSuperAdmin: true } : {}),
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        },
      });

    const [inserted] = await db
      .select()
      .from(users)
      .where(eq(users.uid, decoded.uid))
      .limit(1);

    return inserted!;
  } catch (error) {
    console.error('Database query failed while syncing authenticated user:', error);
    const isDev = process.env.NODE_ENV !== 'production';
    const err = error as Error;
    throw new Error('Unable to synchronize account profile. Please try again.', {
      cause: error,
      ...(isDev && { detail: err.message }),
    });
  }
}

export async function loadUserMemberships(userId: string): Promise<HydratedMembership[]> {
  try {
    const rows = await db
      .select({
        membershipId: organizationMemberships.id,
        organizationId: organizationMemberships.organizationId,
        organizationName: organizations.name,
        organizationSlug: organizations.slug,
        organizationStatus: organizations.status,
        role: organizationMemberships.role,
        status: organizationMemberships.status,
      })
      .from(organizationMemberships)
      .innerJoin(organizations, eq(organizationMemberships.organizationId, organizations.id))
      .where(
        and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'active')
        )
      );

    if (rows.length === 0) {
      return [];
    }

    const scopes = await db
      .select({
        membershipId: membershipBranchScopes.membershipId,
        branchId: branches.id,
        branchName: branches.name,
        branchCode: branches.code,
        branchStatus: branches.status,
      })
      .from(membershipBranchScopes)
      .innerJoin(branches, eq(membershipBranchScopes.branchId, branches.id))
      .innerJoin(
        organizationMemberships,
        eq(membershipBranchScopes.membershipId, organizationMemberships.id)
      )
      .where(
        and(
          eq(organizationMemberships.userId, userId),
          eq(organizationMemberships.status, 'active')
        )
      );

    const scopesByMembership = new Map<
      string,
      Array<{ id: string; name: string; code: string; status: string }>
    >();

    for (const scope of scopes) {
      const list = scopesByMembership.get(scope.membershipId) ?? [];
      list.push({
        id: scope.branchId,
        name: scope.branchName,
        code: scope.branchCode,
        status: scope.branchStatus,
      });
      scopesByMembership.set(scope.membershipId, list);
    }

    return rows.map((row) => {
      const assignedBranches = scopesByMembership.get(row.membershipId) ?? [];
      return {
        ...row,
        branchIds: assignedBranches.map((b) => b.id),
        branches: assignedBranches,
      };
    });
  } catch (error) {
    console.error('Database query failed while loading user memberships:', error);
    const isDev = process.env.NODE_ENV !== 'production';
    const err = error as Error;
    throw new Error('Unable to verify organization memberships.', {
      cause: error,
      ...(isDev && { detail: err.message }),
    });
  }
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication required. Supply a valid Bearer token.',
      },
    });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({
      error: {
        code: 'UNAUTHORIZED',
        message: 'Authentication token is empty.',
      },
    });
  }

  let decoded: DecodedIdToken;
  try {
    decoded = await adminAuth.verifyIdToken(token);
  } catch (error) {
    if (process.env.NODE_ENV === 'development' && !process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      try {
        const payload = JSON.parse(
          Buffer.from(token.split('.')[1], 'base64url').toString('utf8')
        );
        if (!payload?.sub && !payload?.user_id) {
          throw new Error('Missing token subject');
        }
        decoded = {
          ...payload,
          uid: payload.user_id || payload.sub,
        } as DecodedIdToken;
      } catch {
        console.error('Firebase token verification failed:', error);
        return res.status(401).json({
          error: {
            code: 'INVALID_TOKEN',
            message: 'Invalid or expired authentication token.',
          },
        });
      }
    } else {
      console.error('Firebase token verification failed:', error);
      return res.status(401).json({
        error: {
          code: 'INVALID_TOKEN',
          message: 'Invalid or expired authentication token.',
        },
      });
    }
  }

  try {
    const user = await syncAuthenticatedUser(decoded);
    const validity = evaluateSessionValidity(user, decoded.auth_time || 0);

    if (!validity.valid) {
      await recordAuditEvent({
        actorUserId: user.id,
        actorEmail: user.email,
        actorRole: user.isPlatformSuperAdmin ? 'platform_super_admin' : 'authenticated_user',
        action:
          validity.reason === 'ACCOUNT_DEACTIVATED'
            ? 'auth.inactive_blocked'
            : 'auth.revoked_token_blocked',
        resourceType: 'session',
        resourceId: user.id,
        outcome: 'denied',
        metadata: { reason: validity.reason },
        req,
      });

      const statusCode = validity.reason === 'ACCOUNT_DEACTIVATED' ? 403 : 401;
      return res.status(statusCode).json({
        error: {
          code: validity.reason,
          message:
            validity.reason === 'ACCOUNT_DEACTIVATED'
              ? 'This account has been deactivated by an administrator.'
              : 'Your session has been revoked. Please sign in again.',
        },
      });
    }

    const memberships = await loadUserMemberships(user.id);
    req.auth = {
      decodedToken: decoded,
      user,
      memberships,
    };
    return next();
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Authentication service temporarily unavailable.';
    const isDev = process.env.NODE_ENV !== 'production';
    console.error('[AUTH_SYNC_FAILED]', error);
    return res.status(503).json({
      error: {
        code: 'AUTH_SYNC_FAILED',
        message,
        ...(isDev && { detail: error instanceof Error ? error.message : String(error) }),
      },
    });
  }
}

export async function enforceTenantAccess(
  req: AuthenticatedRequest,
  res: Response,
  options: {
    organizationId: string;
    capability: Capability;
    branchId?: string | null;
    resourceType: string;
    resourceId?: string | null;
  }
): Promise<TenantAuthorizationResult | null> {
  const auth = req.auth;
  if (!auth) {
    res.status(401).json({
      error: { code: 'UNAUTHORIZED', message: 'Authentication required.' },
    });
    return null;
  }

  const decision = evaluateTenantAuthorization({
    isPlatformSuperAdmin: auth.user.isPlatformSuperAdmin,
    memberships: auth.memberships,
    targetOrganizationId: options.organizationId,
    capability: options.capability,
    targetBranchId: options.branchId,
  });

  if (!decision.allowed) {
    await recordAuditEvent({
      organizationId: options.organizationId,
      branchId: options.branchId ?? null,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: decision.effectiveRole || 'unscoped_user',
      action: `security.${(decision.denyCode || 'access_denied').toLowerCase()}`,
      resourceType: options.resourceType,
      resourceId: options.resourceId ?? null,
      outcome: 'denied',
      metadata: {
        capability: options.capability,
        denyCode: decision.denyCode,
      },
      req,
    });

    res.status(403).json({
      error: {
        code: decision.denyCode || 'FORBIDDEN',
        message: decision.denyMessage || 'You are not authorized to perform this action.',
      },
    });
    return null;
  }

  return decision;
}