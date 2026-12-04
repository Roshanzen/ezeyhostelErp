import crypto from 'node:crypto';
import express, { type Response } from 'express';
import multer from 'multer';
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  auditLogs,
  branches,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  organizations,
  secureFiles,
  users,
} from '../db/schema.ts';
import {
  BRANCH_SCOPED_ROLES,
  GUARDIAN_BLOCKED_DOMAINS,
  ORG_ROLES,
  ROLE_DEFINITIONS,
  type OrgRole,
} from '../shared/rbac.ts';
import { recordAuditEvent } from './audit.ts';
import {
  type AuthenticatedRequest,
  enforceTenantAccess,
  requireAuth,
} from './auth.ts';
import { OPENAPI_V1_SPEC } from './openapi.ts';
import { createRateLimiter } from './rateLimit.ts';
import { executePhase1SecuritySuite } from './securityVerifier.ts';
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
  deleteVaultBuffer,
  evaluateFileReadAccess,
  generateStorageKey,
  readVaultBuffer,
  sanitizeOriginalFileName,
  writeVaultBuffer,
} from './vault.ts';
import hostelRouter from './hostelRoutes.ts';
import admissionRouter from './admissionRoutes.ts';
import financeRouter from './financeRoutes.ts';
import kitchenRouter from './kitchenRoutes.ts';
import attendanceRouter from './attendanceRoutes.ts';
import operationsRouter from './operationsRoutes.ts';
import { residentPortalRouter } from './residentPortalRoutes.ts';
import { validateMembershipMutation } from './governanceRules.ts';

const router = express.Router();

const readLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 240,
  keyPrefix: 'api_read',
});

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'api_write',
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

const uuidSchema = z.string().uuid();

function parseUuid(value: unknown, label: string, res: Response): string | null {
  const result = uuidSchema.safeParse(value);
  if (!result.success) {
    res.status(400).json({
      error: {
        code: 'INVALID_IDENTIFIER',
        message: `Invalid ${label} format.`,
      },
    });
    return null;
  }
  return result.data;
}

function sendValidationError(res: Response, error: z.ZodError) {
  return res.status(400).json({
    error: {
      code: 'VALIDATION_ERROR',
      message: 'One or more fields failed validation.',
      details: error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    },
  });
}

function handleServerError(res: Response, error: unknown, fallbackMessage: string) {
  console.error(fallbackMessage, error);
  const pgCode =
    (error as { code?: string; cause?: { code?: string } })?.code ||
    (error as { cause?: { code?: string } })?.cause?.code;

  if (pgCode === '23505') {
    return res.status(409).json({
      error: {
        code: 'DUPLICATE_CONFLICT',
        message: 'A record with this unique identifier already exists.',
      },
    });
  }

  return res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: fallbackMessage,
    },
  });
}

// ============================================================================
// PUBLIC HEALTH ENDPOINT
// ============================================================================
router.get('/health', (_req, res) => {
  res.json({
    data: {
      status: 'operational',
      service: 'ezeyhostel-erp-api',
      version: 'v1',
      phase: 'Phase 10 — Property Edit Controls, Printable Statements & Full API Parity',
      timestamp: new Date().toISOString(),
    },
  });
});

// All routes below require Firebase Auth + active account + valid non-revoked session
router.use(readLimiter);
router.use(requireAuth);
router.use(hostelRouter);
router.use(admissionRouter);
router.use(financeRouter);
router.use(kitchenRouter);
router.use(attendanceRouter);
router.use(operationsRouter);
router.use(residentPortalRouter);

// ============================================================================
// OPENAPI DOCUMENTATION & PERMISSION MATRIX
// ============================================================================
router.get('/docs/openapi.json', (_req, res) => {
  res.json({ data: OPENAPI_V1_SPEC });
});

router.get('/permissions/matrix', (_req, res) => {
  res.json({
    data: {
      roles: Object.values(ROLE_DEFINITIONS),
      guardianHardBlockedDomains: GUARDIAN_BLOCKED_DOMAINS,
      excludedModules: [
        'HST-055 Parcel Management (BLOCKED — awaiting PO option approval)',
        'Staff attendance tracking',
        'Automatic late fees',
        'Overnight guest management',
        'Automatic recipe-based stock deductions',
        'Resident grievance-ticket system',
      ],
    },
  });
});

// ============================================================================
// IDENTITY, PROFILE & SESSION REVOCATION
// ============================================================================
router.get('/auth/me', async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  res.json({
    data: {
      user: {
        id: auth.user.id,
        email: auth.user.email,
        fullName: auth.user.fullName,
        phone: auth.user.phone,
        avatarUrl: auth.user.avatarUrl,
        isPlatformSuperAdmin: auth.user.isPlatformSuperAdmin,
        isActive: auth.user.isActive,
        lastLoginAt: auth.user.lastLoginAt,
        tokenRevokedAfter: auth.user.tokenRevokedAfter,
      },
      memberships: auth.memberships,
    },
  });
});

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(32).nullable().optional(),
});

router.patch('/auth/profile', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const parsed = updateProfileSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  const auth = req.auth!;
  try {
    const [updated] = await db
      .update(users)
      .set({
        ...(parsed.data.fullName !== undefined ? { fullName: parsed.data.fullName } : {}),
        ...(parsed.data.phone !== undefined ? { phone: parsed.data.phone } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, auth.user.id))
      .returning();

    await recordAuditEvent({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.isPlatformSuperAdmin ? 'platform_super_admin' : 'user',
      action: 'auth.profile_update',
      resourceType: 'user',
      resourceId: auth.user.id,
      req,
    });

    return res.json({ data: updated });
  } catch (error) {
    return handleServerError(res, error, 'Failed to update user profile.');
  }
});

router.post('/auth/revoke-sessions', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  try {
    const revokedAt = new Date();
    await db
      .update(users)
      .set({
        tokenRevokedAfter: revokedAt,
        updatedAt: revokedAt,
      })
      .where(eq(users.id, auth.user.id));

    await recordAuditEvent({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.isPlatformSuperAdmin ? 'platform_super_admin' : 'user',
      action: 'auth.sessions_revoked',
      resourceType: 'session',
      resourceId: auth.user.id,
      metadata: { revokedAt: revokedAt.toISOString() },
      req,
    });

    return res.json({
      data: {
        revokedAt: revokedAt.toISOString(),
        message: 'All prior sessions have been revoked. Please sign in again on active devices.',
      },
    });
  } catch (error) {
    return handleServerError(res, error, 'Failed to revoke sessions.');
  }
});

// ============================================================================
// ORGANIZATIONS (MULTI-TENANT ROOT)
// ============================================================================
router.get('/organizations', async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';

  try {
    const allowedOrgIds = auth.memberships.map((m) => m.organizationId);
    if (!auth.user.isPlatformSuperAdmin && allowedOrgIds.length === 0) {
      return res.json({ data: [], meta: { total: 0 } });
    }

    const conditions = [];
    if (!auth.user.isPlatformSuperAdmin) {
      conditions.push(inArray(organizations.id, allowedOrgIds));
    }
    if (search) {
      conditions.push(
        or(
          ilike(organizations.name, `%${search}%`),
          ilike(organizations.slug, `%${search}%`),
          ilike(organizations.legalName, `%${search}%`)
        )
      );
    }
    if (status === 'active' || status === 'suspended' || status === 'archived') {
      conditions.push(eq(organizations.status, status));
    }

    const rows = await db
      .select()
      .from(organizations)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(organizations.createdAt));

    const branchCounts = await db
      .select({
        organizationId: branches.organizationId,
        count: sql<number>`count(*)::int`,
      })
      .from(branches)
      .groupBy(branches.organizationId);

    const memberCounts = await db
      .select({
        organizationId: organizationMemberships.organizationId,
        count: sql<number>`count(*)::int`,
      })
      .from(organizationMemberships)
      .where(eq(organizationMemberships.status, 'active'))
      .groupBy(organizationMemberships.organizationId);

    const branchMap = new Map(branchCounts.map((r) => [r.organizationId, r.count]));
    const memberMap = new Map(memberCounts.map((r) => [r.organizationId, r.count]));

    const enriched = rows.map((org) => {
      const membership = auth.memberships.find((m) => m.organizationId === org.id);
      return {
        ...org,
        branchCount: branchMap.get(org.id) ?? 0,
        activeMemberCount: memberMap.get(org.id) ?? 0,
        callerRole: auth.user.isPlatformSuperAdmin
          ? 'platform_super_admin'
          : membership?.role || null,
      };
    });

    return res.json({ data: enriched, meta: { total: enriched.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to load organizations.');
  }
});

const createOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Slug must be lowercase alphanumeric with hyphens.')
    .min(2)
    .max(64),
  legalName: z.string().trim().max(160).optional().nullable(),
  contactEmail: z.string().trim().email().optional().nullable(),
  contactPhone: z.string().trim().max(32).optional().nullable(),
  timezone: z.string().trim().min(2).max(64).default('Asia/Kathmandu'),
  initialBranchName: z.string().trim().min(2).max(120).optional(),
  initialBranchCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,24}$/)
    .optional(),
});

router.post('/organizations', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  if (!auth.user.isPlatformSuperAdmin) {
    await recordAuditEvent({
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: 'non_super_admin',
      action: 'org.create_denied',
      resourceType: 'organization',
      outcome: 'denied',
      req,
    });
    return res.status(403).json({
      error: {
        code: 'SUPER_ADMIN_REQUIRED',
        message: 'Only Platform Super Admins can onboard new hostel organizations.',
      },
    });
  }

  const parsed = createOrganizationSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  try {
    const result = await db.transaction(async (tx) => {
      const [org] = await tx
        .insert(organizations)
        .values({
          name: parsed.data.name,
          slug: parsed.data.slug,
          legalName: parsed.data.legalName || null,
          contactEmail: parsed.data.contactEmail || null,
          contactPhone: parsed.data.contactPhone || null,
          timezone: parsed.data.timezone,
          createdByUserId: auth.user.id,
        })
        .returning();

      let initialBranch = null;
      if (parsed.data.initialBranchName && parsed.data.initialBranchCode) {
        const [branch] = await tx
          .insert(branches)
          .values({
            organizationId: org.id,
            name: parsed.data.initialBranchName,
            code: parsed.data.initialBranchCode,
            createdByUserId: auth.user.id,
          })
          .returning();
        initialBranch = branch;
      }

      return { org, initialBranch };
    });

    await recordAuditEvent({
      organizationId: result.org.id,
      branchId: result.initialBranch?.id ?? null,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: 'platform_super_admin',
      action: 'org.create',
      resourceType: 'organization',
      resourceId: result.org.id,
      metadata: { slug: result.org.slug, initialBranchCode: result.initialBranch?.code ?? null },
      req,
    });

    return res.status(201).json({ data: result.org });
  } catch (error) {
    return handleServerError(res, error, 'Failed to create organization.');
  }
});

router.get('/organizations/:orgId', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'org:read',
    resourceType: 'organization',
    resourceId: orgId,
  });
  if (!decision) return;

  try {
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1);

    if (!org) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Organization not found.' },
      });
    }

    const [[branchStat], [memberStat]] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(branches)
        .where(eq(branches.organizationId, orgId)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, orgId),
            eq(organizationMemberships.status, 'active')
          )
        ),
    ]);

    return res.json({
      data: {
        ...org,
        branchCount: branchStat?.count ?? 0,
        activeMemberCount: memberStat?.count ?? 0,
        callerRole: decision.effectiveRole || null,
      },
    });
  } catch (error) {
    return handleServerError(res, error, 'Failed to fetch organization details.');
  }
});

const updateOrganizationSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  legalName: z.string().trim().max(160).nullable().optional(),
  contactEmail: z.string().trim().email().nullable().optional(),
  contactPhone: z.string().trim().max(32).nullable().optional(),
  timezone: z.string().trim().min(2).max(64).optional(),
  status: z.enum(['active', 'suspended', 'archived']).optional(),
});

router.patch('/organizations/:orgId', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'org:update',
    resourceType: 'organization',
    resourceId: orgId,
  });
  if (!decision) return;

  const parsed = updateOrganizationSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  if (parsed.data.status && !req.auth!.user.isPlatformSuperAdmin) {
    return res.status(403).json({
      error: {
        code: 'SUPER_ADMIN_REQUIRED',
        message: 'Only Platform Super Admins can change organization lifecycle status.',
      },
    });
  }

  try {
    const [updated] = await db
      .update(organizations)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
      })
      .where(eq(organizations.id, orgId))
      .returning();

    if (!updated) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Organization not found.' },
      });
    }

    await recordAuditEvent({
      organizationId: orgId,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'org.update',
      resourceType: 'organization',
      resourceId: orgId,
      metadata: parsed.data,
      req,
    });

    return res.json({ data: updated });
  } catch (error) {
    return handleServerError(res, error, 'Failed to update organization.');
  }
});

// ============================================================================
// BRANCHES (TENANT & BRANCH-SCOPED)
// ============================================================================
router.get('/organizations/:orgId/branches', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'branch:read',
    resourceType: 'branch',
  });
  if (!decision) return;

  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  try {
    const conditions = [eq(branches.organizationId, orgId)];
    if (decision.allowedBranchIds !== 'all') {
      if (decision.allowedBranchIds.length === 0) {
        return res.json({ data: [], meta: { total: 0 } });
      }
      conditions.push(inArray(branches.id, decision.allowedBranchIds));
    }
    if (search) {
      conditions.push(
        or(
          ilike(branches.name, `%${search}%`),
          ilike(branches.code, `%${search}%`),
          ilike(branches.city, `%${search}%`)
        )!
      );
    }

    const rows = await db
      .select()
      .from(branches)
      .where(and(...conditions))
      .orderBy(desc(branches.createdAt));

    return res.json({ data: rows, meta: { total: rows.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to load branches.');
  }
});

const createBranchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,24}$/, 'Branch code must be 2-24 uppercase alphanumeric characters.'),
  address: z.string().trim().max(240).optional().nullable(),
  city: z.string().trim().max(80).optional().nullable(),
  country: z.string().trim().max(80).default('Nepal'),
  phone: z.string().trim().max(32).optional().nullable(),
});

router.post(
  '/organizations/:orgId/branches',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'branch:create',
      resourceType: 'branch',
    });
    if (!decision) return;

    const parsed = createBranchSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [created] = await db
        .insert(branches)
        .values({
          organizationId: orgId,
          name: parsed.data.name,
          code: parsed.data.code,
          address: parsed.data.address || null,
          city: parsed.data.city || null,
          country: parsed.data.country,
          phone: parsed.data.phone || null,
          createdByUserId: req.auth!.user.id,
        })
        .returning();

      await recordAuditEvent({
        organizationId: orgId,
        branchId: created.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'branch.create',
        resourceType: 'branch',
        resourceId: created.id,
        metadata: { code: created.code, name: created.name },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create branch.');
    }
  }
);

const updateBranchSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  address: z.string().trim().max(240).nullable().optional(),
  city: z.string().trim().max(80).nullable().optional(),
  country: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  status: z.enum(['active', 'inactive', 'archived']).optional(),
});

router.patch('/branches/:branchId', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const branchId = parseUuid(req.params.branchId, 'branchId', res);
  if (!branchId) return;

  const parsed = updateBranchSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  try {
    const [existing] = await db
      .select()
      .from(branches)
      .where(eq(branches.id, branchId))
      .limit(1);

    if (!existing) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Branch not found.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: existing.organizationId,
      branchId: existing.id,
      capability: 'branch:update',
      resourceType: 'branch',
      resourceId: existing.id,
    });
    if (!decision) return;

    const [updated] = await db
      .update(branches)
      .set({
        ...parsed.data,
        updatedAt: new Date(),
      })
      .where(eq(branches.id, branchId))
      .returning();

    await recordAuditEvent({
      organizationId: existing.organizationId,
      branchId: existing.id,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'branch.update',
      resourceType: 'branch',
      resourceId: existing.id,
      metadata: parsed.data,
      req,
    });

    return res.json({ data: updated });
  } catch (error) {
    return handleServerError(res, error, 'Failed to update branch.');
  }
});

// ============================================================================
// USERS, MEMBERSHIPS & BRANCH-LEVEL RBAC
// ============================================================================
router.get('/organizations/:orgId/memberships', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'membership:read',
    resourceType: 'membership',
  });
  if (!decision) return;

  try {
    const rows = await db
      .select({
        membershipId: organizationMemberships.id,
        organizationId: organizationMemberships.organizationId,
        role: organizationMemberships.role,
        status: organizationMemberships.status,
        revokedAt: organizationMemberships.revokedAt,
        createdAt: organizationMemberships.createdAt,
        userId: users.id,
        email: users.email,
        fullName: users.fullName,
        phone: users.phone,
        isActive: users.isActive,
        isPlatformSuperAdmin: users.isPlatformSuperAdmin,
        lastLoginAt: users.lastLoginAt,
      })
      .from(organizationMemberships)
      .innerJoin(users, eq(organizationMemberships.userId, users.id))
      .where(eq(organizationMemberships.organizationId, orgId))
      .orderBy(desc(organizationMemberships.createdAt));

    const scopes = await db
      .select({
        membershipId: membershipBranchScopes.membershipId,
        branchId: branches.id,
        branchName: branches.name,
        branchCode: branches.code,
      })
      .from(membershipBranchScopes)
      .innerJoin(branches, eq(membershipBranchScopes.branchId, branches.id))
      .where(eq(membershipBranchScopes.organizationId, orgId));

    const scopesMap = new Map<string, Array<{ id: string; name: string; code: string }>>();
    for (const s of scopes) {
      const arr = scopesMap.get(s.membershipId) ?? [];
      arr.push({ id: s.branchId, name: s.branchName, code: s.branchCode });
      scopesMap.set(s.membershipId, arr);
    }

    let hydrated = rows.map((row) => ({
      ...row,
      branches: scopesMap.get(row.membershipId) ?? [],
    }));

    // Branch-scoped callers only see members overlapping their authorized branches
    if (decision.allowedBranchIds !== 'all') {
      const allowedSet = new Set(decision.allowedBranchIds);
      hydrated = hydrated.filter(
        (m) =>
          m.role === 'organization_owner' ||
          m.branches.some((b) => allowedSet.has(b.id))
      );
    }

    return res.json({ data: hydrated, meta: { total: hydrated.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to load organization memberships.');
  }
});

const grantMembershipSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  fullName: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(32).optional().nullable(),
  role: z.enum(ORG_ROLES as [OrgRole, ...OrgRole[]]),
  branchIds: z.array(z.string().uuid()).default([]),
});

router.post(
  '/organizations/:orgId/memberships',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'membership:manage',
      resourceType: 'membership',
    });
    if (!decision) return;

    const parsed = grantMembershipSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    // Prevent privilege escalation: Managers cannot assign Organization Owner or Manager roles
    if (
      decision.effectiveRole === 'manager' &&
      (parsed.data.role === 'organization_owner' || parsed.data.role === 'manager')
    ) {
      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole,
        action: 'security.privilege_escalation_denied',
        resourceType: 'membership',
        outcome: 'denied',
        metadata: { attemptedRole: parsed.data.role },
        req,
      });
      return res.status(403).json({
        error: {
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message: 'Managers cannot grant Organization Owner or Manager roles.',
        },
      });
    }

    if (BRANCH_SCOPED_ROLES.has(parsed.data.role) && parsed.data.branchIds.length === 0) {
      return res.status(400).json({
        error: {
          code: 'BRANCH_SCOPE_REQUIRED',
          message: `Role '${parsed.data.role}' must be assigned to at least one branch.`,
        },
      });
    }

    try {
      // Verify all requested branchIds actually belong to orgId (prevent cross-tenant ID injection)
      if (parsed.data.branchIds.length > 0) {
        const validBranches = await db
          .select({ id: branches.id })
          .from(branches)
          .where(
            and(
              eq(branches.organizationId, orgId),
              inArray(branches.id, parsed.data.branchIds)
            )
          );

        if (validBranches.length !== new Set(parsed.data.branchIds).size) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'One or more branches do not belong to this organization.',
            },
          });
        }

        if (decision.allowedBranchIds !== 'all') {
          const allowedSet = new Set(decision.allowedBranchIds);
          const unauthorizedBranch = parsed.data.branchIds.find((id) => !allowedSet.has(id));
          if (unauthorizedBranch) {
            return res.status(403).json({
              error: {
                code: 'CROSS_BRANCH_DENIED',
                message: 'You can only assign users to branches within your own branch scope.',
              },
            });
          }
        }
      }

      const membership = await db.transaction(async (tx) => {
        let [targetUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, parsed.data.email))
          .limit(1);

        if (!targetUser) {
          [targetUser] = await tx
            .insert(users)
            .values({
              uid: `pending:${crypto.randomUUID()}`,
              email: parsed.data.email,
              fullName: parsed.data.fullName,
              phone: parsed.data.phone || null,
              isActive: true,
            })
            .returning();
        }

        const [createdMembership] = await tx
          .insert(organizationMemberships)
          .values({
            organizationId: orgId,
            userId: targetUser.id,
            role: parsed.data.role,
            status: 'active',
            grantedByUserId: req.auth!.user.id,
          })
          .onConflictDoUpdate({
            target: [organizationMemberships.organizationId, organizationMemberships.userId],
            set: {
              role: parsed.data.role,
              status: 'active',
              revokedAt: null,
              grantedByUserId: req.auth!.user.id,
              updatedAt: new Date(),
            },
          })
          .returning();

        await tx
          .delete(membershipBranchScopes)
          .where(eq(membershipBranchScopes.membershipId, createdMembership.id));

        if (parsed.data.role !== 'organization_owner' && parsed.data.branchIds.length > 0) {
          const uniqueBranchIds = Array.from(new Set(parsed.data.branchIds));
          await tx.insert(membershipBranchScopes).values(
            uniqueBranchIds.map((branchId) => ({
              organizationId: orgId,
              membershipId: createdMembership.id,
              branchId,
              grantedByUserId: req.auth!.user.id,
            }))
          );
        }

        return { createdMembership, targetUser };
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'membership.grant',
        resourceType: 'membership',
        resourceId: membership.createdMembership.id,
        metadata: {
          targetEmail: parsed.data.email,
          role: parsed.data.role,
          branchCount: parsed.data.branchIds.length,
        },
        req,
      });

      return res.status(201).json({ data: membership.createdMembership });
    } catch (error) {
      return handleServerError(res, error, 'Failed to grant membership.');
    }
  }
);

const updateMembershipSchema = z.object({
  role: z.enum(ORG_ROLES as [OrgRole, ...OrgRole[]]).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  branchIds: z.array(z.string().uuid()).optional(),
});

router.patch(
  '/memberships/:membershipId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const membershipId = parseUuid(req.params.membershipId, 'membershipId', res);
    if (!membershipId) return;

    const parsed = updateMembershipSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(organizationMemberships)
        .where(eq(organizationMemberships.id, membershipId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Membership not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        capability: 'membership:manage',
        resourceType: 'membership',
        resourceId: existing.id,
      });
      if (!decision) return;

      const validation = validateMembershipMutation({
        actorUserId: req.auth!.user.id,
        actorEffectiveRole: decision.effectiveRole!,
        actorAllowedBranchIds: decision.allowedBranchIds,
        targetUserId: existing.userId,
        targetCurrentRole: existing.role,
        targetCurrentStatus: existing.status,
        nextRole: parsed.data.role,
        nextStatus: parsed.data.status,
        nextBranchIds: parsed.data.branchIds,
      });

      if (!validation.valid) {
        if (validation.code === 'PRIVILEGE_ESCALATION_BLOCKED') {
          await recordAuditEvent({
            organizationId: existing.organizationId,
            actorUserId: req.auth!.user.id,
            actorEmail: req.auth!.user.email,
            actorRole: decision.effectiveRole!,
            action: 'security.privilege_escalation_denied',
            resourceType: 'membership',
            resourceId: existing.id,
            outcome: 'denied',
            metadata: { attemptedRole: parsed.data.role ?? existing.role },
            req,
          });
        }
        return res.status(validation.statusCode).json({
          error: { code: validation.code, message: validation.message },
        });
      }

      if (parsed.data.branchIds && parsed.data.branchIds.length > 0) {
        const uniqueIds = Array.from(new Set(parsed.data.branchIds));
        const validBranches = await db
          .select({ id: branches.id })
          .from(branches)
          .where(
            and(
              eq(branches.organizationId, existing.organizationId),
              inArray(branches.id, uniqueIds)
            )
          );
        if (validBranches.length !== uniqueIds.length) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'One or more branches do not belong to this organization.',
            },
          });
        }
      }

      const now = new Date();
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(organizationMemberships)
          .set({
            role: validation.effectiveRole,
            status: validation.effectiveStatus,
            updatedAt: now,
          })
          .where(eq(organizationMemberships.id, existing.id))
          .returning();

        if (validation.effectiveRole === 'organization_owner') {
          await tx
            .delete(membershipBranchScopes)
            .where(eq(membershipBranchScopes.membershipId, existing.id));
        } else if (parsed.data.branchIds !== undefined) {
          await tx
            .delete(membershipBranchScopes)
            .where(eq(membershipBranchScopes.membershipId, existing.id));
          const uniqueBranchIds = Array.from(new Set(parsed.data.branchIds));
          if (uniqueBranchIds.length > 0) {
            await tx.insert(membershipBranchScopes).values(
              uniqueBranchIds.map((branchId) => ({
                organizationId: existing.organizationId,
                membershipId: existing.id,
                branchId,
                grantedByUserId: req.auth!.user.id,
              }))
            );
          }
        }

        if (validation.effectiveStatus === 'suspended') {
          await tx
            .update(users)
            .set({ tokenRevokedAfter: now, updatedAt: now })
            .where(eq(users.id, existing.userId));
        }

        return row;
      });

      await recordAuditEvent({
        organizationId: existing.organizationId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'membership.update',
        resourceType: 'membership',
        resourceId: existing.id,
        metadata: {
          previousRole: existing.role,
          nextRole: validation.effectiveRole,
          previousStatus: existing.status,
          nextStatus: validation.effectiveStatus,
          branchIdsUpdated: parsed.data.branchIds !== undefined,
        },
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update membership.');
    }
  }
);

router.post(
  '/memberships/:membershipId/revoke',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const membershipId = parseUuid(req.params.membershipId, 'membershipId', res);
    if (!membershipId) return;

    try {
      const [existing] = await db
        .select()
        .from(organizationMemberships)
        .where(eq(organizationMemberships.id, membershipId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Membership not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        capability: 'membership:revoke',
        resourceType: 'membership',
        resourceId: existing.id,
      });
      if (!decision) return;

      const revokedAt = new Date();
      await db.transaction(async (tx) => {
        await tx
          .update(organizationMemberships)
          .set({
            status: 'revoked',
            revokedAt,
            updatedAt: revokedAt,
          })
          .where(eq(organizationMemberships.id, membershipId));

        await tx
          .delete(membershipBranchScopes)
          .where(eq(membershipBranchScopes.membershipId, membershipId));

        // Immediately invalidate active tokens of the revoked user (especially critical for guardians/staff)
        await tx
          .update(users)
          .set({
            tokenRevokedAfter: revokedAt,
            updatedAt: revokedAt,
          })
          .where(eq(users.id, existing.userId));
      });

      await recordAuditEvent({
        organizationId: existing.organizationId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'membership.revoke',
        resourceType: 'membership',
        resourceId: membershipId,
        metadata: { revokedUserId: existing.userId, formerRole: existing.role },
        req,
      });

      return res.json({
        data: {
          membershipId,
          status: 'revoked',
          revokedAt: revokedAt.toISOString(),
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to revoke membership.');
    }
  }
);

const toggleUserStatusSchema = z.object({
  organizationId: z.string().uuid(),
  isActive: z.boolean(),
});

router.post(
  '/users/:userId/status',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const targetUserId = parseUuid(req.params.userId, 'userId', res);
    if (!targetUserId) return;

    const parsed = toggleUserStatusSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: parsed.data.organizationId,
      capability: 'user:toggle_active',
      resourceType: 'user',
      resourceId: targetUserId,
    });
    if (!decision) return;

    if (targetUserId === req.auth!.user.id && !parsed.data.isActive) {
      return res.status(400).json({
        error: {
          code: 'SELF_DEACTIVATION_BLOCKED',
          message: 'You cannot deactivate your own active administrator account.',
        },
      });
    }

    try {
      // Ensure target user actually belongs to this organization unless caller is Super Admin
      if (!req.auth!.user.isPlatformSuperAdmin) {
        const [member] = await db
          .select()
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, parsed.data.organizationId),
              eq(organizationMemberships.userId, targetUserId)
            )
          )
          .limit(1);
        if (!member) {
          return res.status(403).json({
            error: {
              code: 'CROSS_TENANT_DENIED',
              message: 'Target user does not belong to your organization.',
            },
          });
        }
      }

      const now = new Date();
      const [updated] = await db
        .update(users)
        .set({
          isActive: parsed.data.isActive,
          ...(parsed.data.isActive ? {} : { tokenRevokedAfter: now }),
          updatedAt: now,
        })
        .where(eq(users.id, targetUserId))
        .returning();

      if (!updated) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'User account not found.' },
        });
      }

      await recordAuditEvent({
        organizationId: parsed.data.organizationId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: parsed.data.isActive ? 'user.activate' : 'user.deactivate',
        resourceType: 'user',
        resourceId: targetUserId,
        metadata: { targetEmail: updated.email, isActive: parsed.data.isActive },
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update account status.');
    }
  }
);

// ============================================================================
// PRIVATE DOCUMENT VAULT (SERVER-CONFINED, AUTHORIZED STREAMING)
// ============================================================================
router.get('/files', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.query.organizationId, 'organizationId', res);
  if (!orgId) return;

  const branchIdParam =
    typeof req.query.branchId === 'string' && req.query.branchId.trim()
      ? parseUuid(req.query.branchId, 'branchId', res)
      : null;
  if (req.query.branchId && !branchIdParam) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    branchId: branchIdParam,
    capability: 'file:read',
    resourceType: 'secure_file',
  });
  if (!decision) return;

  try {
    const conditions = [
      eq(secureFiles.organizationId, orgId),
      eq(secureFiles.isArchived, false),
    ];
    if (branchIdParam) {
      conditions.push(eq(secureFiles.branchId, branchIdParam));
    }

    const rows = await db
      .select({
        id: secureFiles.id,
        organizationId: secureFiles.organizationId,
        branchId: secureFiles.branchId,
        branchName: branches.name,
        uploadedByUserId: secureFiles.uploadedByUserId,
        uploaderName: users.fullName,
        subjectUserId: secureFiles.subjectUserId,
        originalName: secureFiles.originalName,
        mimeType: secureFiles.mimeType,
        sizeBytes: secureFiles.sizeBytes,
        category: secureFiles.category,
        visibilityScope: secureFiles.visibilityScope,
        createdAt: secureFiles.createdAt,
      })
      .from(secureFiles)
      .leftJoin(branches, eq(secureFiles.branchId, branches.id))
      .innerJoin(users, eq(secureFiles.uploadedByUserId, users.id))
      .where(and(...conditions))
      .orderBy(desc(secureFiles.createdAt));

    const visible = rows.filter((file) =>
      evaluateFileReadAccess({
        effectiveRole: decision.effectiveRole!,
        actorUserId: req.auth!.user.id,
        actorOrganizationId: orgId,
        allowedBranchIds: decision.allowedBranchIds,
        file,
      })
    );

    return res.json({ data: visible, meta: { total: visible.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to list private vault documents.');
  }
});

const uploadFileMetaSchema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  category: z
    .enum([
      'identity_document',
      'admission_record',
      'billing_document',
      'policy_document',
      'branch_operation',
    ])
    .default('identity_document'),
  visibilityScope: z
    .enum(['org_admin', 'branch_staff', 'resident_private', 'guardian_billing'])
    .default('branch_staff'),
});

router.post(
  '/files',
  writeLimiter,
  upload.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({
        error: { code: 'FILE_REQUIRED', message: 'Select a file to upload.' },
      });
    }

    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      return res.status(400).json({
        error: {
          code: 'UNSUPPORTED_FILE_TYPE',
          message: 'Allowed file types are PDF, PNG, JPEG, WEBP, TXT, and CSV.',
        },
      });
    }

    const parsed = uploadFileMetaSchema.safeParse({
      organizationId: req.body.organizationId,
      branchId: req.body.branchId || null,
      category: req.body.category || 'identity_document',
      visibilityScope: req.body.visibilityScope || 'branch_staff',
    });
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: parsed.data.organizationId,
      branchId: parsed.data.branchId,
      capability: 'file:upload',
      resourceType: 'secure_file',
    });
    if (!decision) return;

    try {
      if (parsed.data.branchId) {
        const [branchMatch] = await db
          .select({ id: branches.id })
          .from(branches)
          .where(
            and(
              eq(branches.id, parsed.data.branchId),
              eq(branches.organizationId, parsed.data.organizationId)
            )
          )
          .limit(1);
        if (!branchMatch) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'Branch does not belong to the specified organization.',
            },
          });
        }
      }

      const storageKey = generateStorageKey();
      const safeName = sanitizeOriginalFileName(file.originalname);
      await writeVaultBuffer(storageKey, file.buffer);

      const effectiveVisibility =
        decision.effectiveRole === 'resident'
          ? 'resident_private'
          : parsed.data.visibilityScope;

      const [record] = await db
        .insert(secureFiles)
        .values({
          organizationId: parsed.data.organizationId,
          branchId: parsed.data.branchId || null,
          uploadedByUserId: req.auth!.user.id,
          subjectUserId: decision.effectiveRole === 'resident' ? req.auth!.user.id : null,
          originalName: safeName,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          storageKey,
          category: parsed.data.category,
          visibilityScope: effectiveVisibility,
        })
        .returning();

      await recordAuditEvent({
        organizationId: parsed.data.organizationId,
        branchId: parsed.data.branchId || null,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'file.upload',
        resourceType: 'secure_file',
        resourceId: record.id,
        metadata: {
          originalName: safeName,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          visibilityScope: effectiveVisibility,
        },
        req,
      });

      return res.status(201).json({ data: record });
    } catch (error) {
      return handleServerError(res, error, 'Failed to store private document.');
    }
  }
);

router.get('/files/:fileId/download', async (req: AuthenticatedRequest, res) => {
  const fileId = parseUuid(req.params.fileId, 'fileId', res);
  if (!fileId) return;

  try {
    const [record] = await db
      .select()
      .from(secureFiles)
      .where(and(eq(secureFiles.id, fileId), eq(secureFiles.isArchived, false)))
      .limit(1);

    if (!record) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Document not found.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: record.organizationId,
      branchId: record.branchId,
      capability: 'file:read',
      resourceType: 'secure_file',
      resourceId: record.id,
    });
    if (!decision) return;

    const permitted = evaluateFileReadAccess({
      effectiveRole: decision.effectiveRole!,
      actorUserId: req.auth!.user.id,
      actorOrganizationId: record.organizationId,
      allowedBranchIds: decision.allowedBranchIds,
      file: record,
    });

    if (!permitted) {
      await recordAuditEvent({
        organizationId: record.organizationId,
        branchId: record.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'file.download_denied',
        resourceType: 'secure_file',
        resourceId: record.id,
        outcome: 'denied',
        req,
      });
      return res.status(403).json({
        error: {
          code: 'FILE_ACCESS_DENIED',
          message: 'You do not have permission to download this document.',
        },
      });
    }

    const buffer = await readVaultBuffer(record.storageKey);

    await recordAuditEvent({
      organizationId: record.organizationId,
      branchId: record.branchId,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'file.download',
      resourceType: 'secure_file',
      resourceId: record.id,
      metadata: { originalName: record.originalName },
      req,
    });

    res.setHeader('Content-Type', record.mimeType);
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${sanitizeOriginalFileName(record.originalName)}"`
    );
    res.setHeader('Cache-Control', 'no-store');
    return res.send(buffer);
  } catch (error) {
    return handleServerError(res, error, 'Failed to download private document.');
  }
});

router.delete('/files/:fileId', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const fileId = parseUuid(req.params.fileId, 'fileId', res);
  if (!fileId) return;

  try {
    const [record] = await db
      .select()
      .from(secureFiles)
      .where(and(eq(secureFiles.id, fileId), eq(secureFiles.isArchived, false)))
      .limit(1);

    if (!record) {
      return res.status(404).json({
        error: { code: 'NOT_FOUND', message: 'Document not found.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: record.organizationId,
      branchId: record.branchId,
      capability: 'file:delete',
      resourceType: 'secure_file',
      resourceId: record.id,
    });
    if (!decision) return;

    await db
      .update(secureFiles)
      .set({ isArchived: true })
      .where(eq(secureFiles.id, record.id));
    await deleteVaultBuffer(record.storageKey);

    await recordAuditEvent({
      organizationId: record.organizationId,
      branchId: record.branchId,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'file.delete',
      resourceType: 'secure_file',
      resourceId: record.id,
      metadata: { originalName: record.originalName },
      req,
    });

    return res.json({ data: { id: record.id, archived: true } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to remove document.');
  }
});

// ============================================================================
// NOTIFICATIONS INFRASTRUCTURE
// ============================================================================
router.get('/notifications', async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  const orgIdParam =
    typeof req.query.organizationId === 'string' && req.query.organizationId.trim()
      ? parseUuid(req.query.organizationId, 'organizationId', res)
      : null;
  if (req.query.organizationId && !orgIdParam) return;

  try {
    const conditions = [eq(notifications.recipientUserId, auth.user.id)];
    if (orgIdParam) {
      conditions.push(eq(notifications.organizationId, orgIdParam));
    }

    const rows = await db
      .select({
        id: notifications.id,
        organizationId: notifications.organizationId,
        branchId: notifications.branchId,
        branchName: branches.name,
        category: notifications.category,
        priority: notifications.priority,
        title: notifications.title,
        message: notifications.message,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(branches, eq(notifications.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(desc(notifications.createdAt))
      .limit(100);

    const unreadCount = rows.filter((r) => !r.readAt).length;
    return res.json({ data: rows, meta: { total: rows.length, unreadCount } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to fetch notifications.');
  }
});

const sendNotificationSchema = z.object({
  organizationId: z.string().uuid(),
  branchId: z.string().uuid().optional().nullable(),
  category: z
    .enum(['system', 'security', 'governance', 'billing', 'operations'])
    .default('governance'),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).default('normal'),
  title: z.string().trim().min(3).max(140),
  message: z.string().trim().min(5).max(1200),
});

router.post('/notifications', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const parsed = sendNotificationSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  const decision = await enforceTenantAccess(req, res, {
    organizationId: parsed.data.organizationId,
    branchId: parsed.data.branchId,
    capability: 'notification:send',
    resourceType: 'notification',
  });
  if (!decision) return;

  try {
    // Resolve recipients strictly inside organization (and branch if provided)
    let recipientIds: string[] = [];

    if (parsed.data.branchId) {
      const scopedRows = await db
        .select({ userId: organizationMemberships.userId })
        .from(membershipBranchScopes)
        .innerJoin(
          organizationMemberships,
          eq(membershipBranchScopes.membershipId, organizationMemberships.id)
        )
        .where(
          and(
            eq(membershipBranchScopes.organizationId, parsed.data.organizationId),
            eq(membershipBranchScopes.branchId, parsed.data.branchId),
            eq(organizationMemberships.status, 'active')
          )
        );
      recipientIds = scopedRows.map((r) => r.userId);
    } else {
      const orgRows = await db
        .select({ userId: organizationMemberships.userId })
        .from(organizationMemberships)
        .where(
          and(
            eq(organizationMemberships.organizationId, parsed.data.organizationId),
            eq(organizationMemberships.status, 'active')
          )
        );
      recipientIds = orgRows.map((r) => r.userId);
    }

    // Always include sender so Super Admin / Owner receives confirmation copy
    const uniqueRecipients = Array.from(new Set([...recipientIds, req.auth!.user.id]));

    const inserted = await db
      .insert(notifications)
      .values(
        uniqueRecipients.map((recipientUserId) => ({
          organizationId: parsed.data.organizationId,
          branchId: parsed.data.branchId || null,
          recipientUserId,
          senderUserId: req.auth!.user.id,
          category: parsed.data.category,
          priority: parsed.data.priority,
          title: parsed.data.title,
          message: parsed.data.message,
        }))
      )
      .returning();

    await recordAuditEvent({
      organizationId: parsed.data.organizationId,
      branchId: parsed.data.branchId || null,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'notification.dispatch',
      resourceType: 'notification',
      metadata: {
        recipientCount: inserted.length,
        category: parsed.data.category,
        priority: parsed.data.priority,
      },
      req,
    });

    return res.status(201).json({
      data: {
        dispatchedCount: inserted.length,
        title: parsed.data.title,
      },
    });
  } catch (error) {
    return handleServerError(res, error, 'Failed to dispatch notifications.');
  }
});

router.patch(
  '/notifications/:notificationId/read',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const notificationId = parseUuid(req.params.notificationId, 'notificationId', res);
    if (!notificationId) return;

    try {
      const [updated] = await db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.id, notificationId),
            eq(notifications.recipientUserId, req.auth!.user.id)
          )
        )
        .returning();

      if (!updated) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Notification not found.' },
        });
      }

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to mark notification as read.');
    }
  }
);

router.post('/notifications/read-all', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const orgIdParam =
    typeof req.body?.organizationId === 'string' && req.body.organizationId.trim()
      ? parseUuid(req.body.organizationId, 'organizationId', res)
      : null;
  if (req.body?.organizationId && !orgIdParam) return;

  try {
    const conditions = [
      eq(notifications.recipientUserId, req.auth!.user.id),
      isNull(notifications.readAt),
    ];
    if (orgIdParam) {
      conditions.push(eq(notifications.organizationId, orgIdParam));
    }

    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(...conditions))
      .returning({ id: notifications.id });

    return res.json({ data: { updatedCount: updated.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to mark notifications as read.');
  }
});

// ============================================================================
// IMMUTABLE AUDIT LOGS (READ-ONLY)
// ============================================================================
router.get('/audit-logs', async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  const orgIdParam =
    typeof req.query.organizationId === 'string' && req.query.organizationId.trim()
      ? parseUuid(req.query.organizationId, 'organizationId', res)
      : null;
  if (req.query.organizationId && !orgIdParam) return;

  const outcome = typeof req.query.outcome === 'string' ? req.query.outcome.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

  try {
    const conditions = [];

    if (orgIdParam) {
      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgIdParam,
        capability: 'audit:read',
        resourceType: 'audit_log',
      });
      if (!decision) return;

      conditions.push(eq(auditLogs.organizationId, orgIdParam));
      if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(auditLogs.branchId, decision.allowedBranchIds));
      }
    } else if (!auth.user.isPlatformSuperAdmin) {
      // Non-super-admin without orgId filter can only view their own authentication audit trail
      conditions.push(eq(auditLogs.actorUserId, auth.user.id));
    }

    if (outcome === 'allowed' || outcome === 'denied' || outcome === 'error') {
      conditions.push(eq(auditLogs.outcome, outcome));
    }

    if (search) {
      conditions.push(
        or(
          ilike(auditLogs.action, `%${search}%`),
          ilike(auditLogs.actorEmail, `%${search}%`),
          ilike(auditLogs.resourceType, `%${search}%`)
        )!
      );
    }

    const rows = await db
      .select()
      .from(auditLogs)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(auditLogs.createdAt))
      .limit(150);

    return res.json({ data: rows, meta: { total: rows.length } });
  } catch (error) {
    return handleServerError(res, error, 'Failed to load audit logs.');
  }
});

// ============================================================================
// GUARDIAN RESTRICTION PROBE & PHASE 1 SECURITY VERIFICATION SUITE
// ============================================================================
router.get('/restricted-ops/probe', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.query.organizationId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'ops:restricted_resident_data',
    resourceType: 'restricted_ops',
  });
  if (!decision) return;

  return res.json({
    data: {
      authorized: true,
      effectiveRole: decision.effectiveRole,
      protectedDomains: GUARDIAN_BLOCKED_DOMAINS,
    },
  });
});

router.post('/security/verify-phase1', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const auth = req.auth!;
  const orgIdParam =
    typeof req.body?.organizationId === 'string' && req.body.organizationId.trim()
      ? parseUuid(req.body.organizationId, 'organizationId', res)
      : null;
  if (req.body?.organizationId && !orgIdParam) return;

  if (!auth.user.isPlatformSuperAdmin) {
    if (!orgIdParam) {
      return res.status(403).json({
        error: {
          code: 'FORBIDDEN',
          message: 'Select an organization where you are an Owner to run security checks.',
        },
      });
    }
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgIdParam,
      capability: 'security:verify',
      resourceType: 'security_verification',
    });
    if (!decision) return;
  }

  try {
    const report = await executePhase1SecuritySuite();

    await recordAuditEvent({
      organizationId: orgIdParam,
      actorUserId: auth.user.id,
      actorEmail: auth.user.email,
      actorRole: auth.user.isPlatformSuperAdmin ? 'platform_super_admin' : 'organization_owner',
      action: 'security.phase1_verification_run',
      resourceType: 'security_verification',
      outcome: report.allPassed ? 'allowed' : 'error',
      metadata: {
        totalChecks: report.totalChecks,
        passedChecks: report.passedChecks,
        failedChecks: report.failedChecks,
      },
      req,
    });

    return res.json({ data: report });
  } catch (error) {
    return handleServerError(res, error, 'Failed to run Phase 1 security verification.');
  }
});

export default router;
