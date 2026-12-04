import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  attendanceRecords,
  bedAllocations,
  beds,
  branches,
  buildings,
  expenses,
  facilityMaintenanceLogs,
  hostelNotices,
  invoices,
  kitchenStockItems,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  propertyInventoryItems,
  residentLeaveRequests,
  residentMovementLogs,
  residentProfiles,
  rooms,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import { centsToMoney, positiveMoneyToCents } from './financeRules.ts';
import {
  buildSafeCsv,
  computePantryValuationSummary,
  type MaintenanceStatus,
  type NoticeAudience,
  validateMaintenanceTransition,
  validateNoticeVisibility,
} from './operationsRules.ts';
import { createRateLimiter } from './rateLimit.ts';

const operationsRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'operations_write',
});

const uuidSchema = z.string().uuid();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD.');

const NOTICE_AUDIENCES = ['all_branch_members', 'residents_only', 'staff_only'] as const;
const NOTICE_PRIORITIES = ['normal', 'important', 'urgent'] as const;
const MAINTENANCE_CATEGORIES = [
  'electrical',
  'plumbing',
  'furniture',
  'appliance',
  'internet_wifi',
  'sanitation',
  'security_lock',
  'other',
] as const;
const MAINTENANCE_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
const MAINTENANCE_STATUSES = ['open', 'in_progress', 'resolved', 'cancelled'] as const;
const EXPORT_DATASETS = [
  'occupancy',
  'invoices',
  'expenses',
  'attendance',
  'pantry',
  'maintenance',
] as const;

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
        code: 'DUPLICATE_WORK_ORDER',
        message: 'A maintenance work order with this code already exists.',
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

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function generateWorkOrderCode(): string {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `MNT-${ym}-${rand}`;
}

async function verifyBranchInOrg(orgId: string, branchId: string) {
  const [branch] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, orgId)))
    .limit(1);
  return branch ?? null;
}

function parseNonNegativeMoneyToCents(raw: string | number | undefined | null): bigint | null {
  if (raw === undefined || raw === null) return 0n;
  const trimmed = String(raw).trim();
  if (trimmed === '' || trimmed === '0' || trimmed === '0.0' || trimmed === '0.00') {
    return 0n;
  }
  return positiveMoneyToCents(trimmed);
}

async function notifyNoticeAudience(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    organizationId: string;
    branchId: string | null;
    audience: NoticeAudience;
    priority: 'normal' | 'important' | 'urgent';
    senderUserId: string;
    title: string;
    message: string;
  }
) {
  const allowedRoles: Array<'organization_owner' | 'manager' | 'warden' | 'kitchen_staff' | 'resident'> =
    params.audience === 'staff_only'
      ? ['organization_owner', 'manager', 'warden', 'kitchen_staff']
      : params.audience === 'residents_only'
        ? ['organization_owner', 'manager', 'warden', 'resident']
        : ['organization_owner', 'manager', 'warden', 'kitchen_staff', 'resident'];

  // Strictly NEVER include Guardians in hostel notice dispatches
  const memberships = await tx
    .select({
      membershipId: organizationMemberships.id,
      userId: organizationMemberships.userId,
      role: organizationMemberships.role,
    })
    .from(organizationMemberships)
    .where(
      and(
        eq(organizationMemberships.organizationId, params.organizationId),
        eq(organizationMemberships.status, 'active'),
        inArray(organizationMemberships.role, allowedRoles)
      )
    );

  if (memberships.length === 0) return;

  let recipients: string[] = [];
  if (!params.branchId) {
    recipients = Array.from(new Set(memberships.map((m) => m.userId)));
  } else {
    const branchScopes = await tx
      .select({ membershipId: membershipBranchScopes.membershipId })
      .from(membershipBranchScopes)
      .where(
        and(
          eq(membershipBranchScopes.organizationId, params.organizationId),
          eq(membershipBranchScopes.branchId, params.branchId)
        )
      );
    const scopedSet = new Set(branchScopes.map((s) => s.membershipId));
    recipients = Array.from(
      new Set(
        memberships
          .filter((m) => m.role === 'organization_owner' || scopedSet.has(m.membershipId))
          .map((m) => m.userId)
      )
    );
  }

  if (recipients.length === 0) return;

  await tx.insert(notifications).values(
    recipients.map((recipientUserId) => ({
      organizationId: params.organizationId,
      branchId: params.branchId,
      recipientUserId,
      senderUserId: params.senderUserId,
      category: 'operations' as const,
      priority: params.priority === 'urgent' ? ('urgent' as const) : params.priority === 'important' ? ('high' as const) : ('normal' as const),
      title: params.title,
      message: params.message,
    }))
  );
}

// ============================================================================
// 1. HOSTEL NOTICE BOARD & CIRCULARS (GUARDIAN HARD-BLOCKED)
// ============================================================================
operationsRouter.get(
  '/organizations/:orgId/notices',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'notice:read',
      resourceType: 'hostel_notice',
    });
    if (!decision) return;

    try {
      const conditions = [
        eq(hostelNotices.organizationId, orgId),
        eq(hostelNotices.isArchived, false),
      ];

      if (branchIdParam) {
        conditions.push(or(eq(hostelNotices.branchId, branchIdParam), isNull(hostelNotices.branchId))!);
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length > 0) {
          conditions.push(
            or(
              inArray(hostelNotices.branchId, decision.allowedBranchIds),
              isNull(hostelNotices.branchId)
            )!
          );
        } else {
          conditions.push(isNull(hostelNotices.branchId));
        }
      }

      const rows = await db
        .select({
          id: hostelNotices.id,
          organizationId: hostelNotices.organizationId,
          branchId: hostelNotices.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          title: hostelNotices.title,
          content: hostelNotices.content,
          audience: hostelNotices.audience,
          priority: hostelNotices.priority,
          isPinned: hostelNotices.isPinned,
          expiresOn: hostelNotices.expiresOn,
          isArchived: hostelNotices.isArchived,
          publishedByEmail: hostelNotices.publishedByEmail,
          createdAt: hostelNotices.createdAt,
        })
        .from(hostelNotices)
        .leftJoin(branches, eq(hostelNotices.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(hostelNotices.isPinned), desc(hostelNotices.createdAt))
        .limit(120);

      const today = todayIso();
      const visible = rows.filter((row) =>
        validateNoticeVisibility({
          audience: row.audience,
          viewerRole: decision.effectiveRole!,
          expiresOn: row.expiresOn,
          isArchived: row.isArchived,
          todayIso: today,
        })
      );

      return res.json({ data: visible, meta: { total: visible.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load hostel notice board.');
    }
  }
);

const createNoticeSchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  title: z.string().trim().min(3).max(160),
  content: z.string().trim().min(5).max(2000),
  audience: z.enum(NOTICE_AUDIENCES).default('all_branch_members'),
  priority: z.enum(NOTICE_PRIORITIES).default('normal'),
  isPinned: z.boolean().default(false),
  expiresOn: isoDateSchema.optional().nullable(),
  dispatchNotification: z.boolean().default(true),
});

operationsRouter.post(
  '/organizations/:orgId/notices',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createNoticeSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId ?? null,
      capability: 'notice:manage',
      resourceType: 'hostel_notice',
    });
    if (!decision) return;

    if (!parsed.data.branchId && decision.allowedBranchIds !== 'all') {
      return res.status(403).json({
        error: {
          code: 'BRANCH_SCOPE_REQUIRED',
          message: 'Branch-scoped staff must publish notices to a specific authorized branch.',
        },
      });
    }

    try {
      if (parsed.data.branchId) {
        const branch = await verifyBranchInOrg(orgId, parsed.data.branchId);
        if (!branch) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'Branch does not belong to this organization.',
            },
          });
        }
      }

      const created = await db.transaction(async (tx) => {
        const [notice] = await tx
          .insert(hostelNotices)
          .values({
            organizationId: orgId,
            branchId: parsed.data.branchId ?? null,
            title: parsed.data.title,
            content: parsed.data.content,
            audience: parsed.data.audience,
            priority: parsed.data.priority,
            isPinned: parsed.data.isPinned,
            expiresOn: parsed.data.expiresOn || null,
            publishedByUserId: req.auth!.user.id,
            publishedByEmail: req.auth!.user.email,
          })
          .returning();

        if (parsed.data.dispatchNotification) {
          await notifyNoticeAudience(tx, {
            organizationId: orgId,
            branchId: parsed.data.branchId ?? null,
            audience: parsed.data.audience,
            priority: parsed.data.priority,
            senderUserId: req.auth!.user.id,
            title: `Notice: ${parsed.data.title}`,
            message: parsed.data.content.slice(0, 240),
          });
        }

        return notice;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId ?? null,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'notice.published',
        resourceType: 'hostel_notice',
        resourceId: created.id,
        metadata: {
          audience: created.audience,
          priority: created.priority,
          isPinned: created.isPinned,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to publish hostel notice.');
    }
  }
);

const updateNoticeSchema = z.object({
  isPinned: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});

operationsRouter.patch(
  '/notices/:noticeId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const noticeId = parseUuid(req.params.noticeId, 'noticeId', res);
    if (!noticeId) return;

    const parsed = updateNoticeSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(hostelNotices)
        .where(eq(hostelNotices.id, noticeId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Notice not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'notice:manage',
        resourceType: 'hostel_notice',
        resourceId: existing.id,
      });
      if (!decision) return;

      if (!existing.branchId && decision.allowedBranchIds !== 'all') {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Only organization owners can modify organization-wide notices.',
          },
        });
      }

      const [updated] = await db
        .update(hostelNotices)
        .set({
          ...(parsed.data.isPinned !== undefined ? { isPinned: parsed.data.isPinned } : {}),
          ...(parsed.data.isArchived !== undefined ? { isArchived: parsed.data.isArchived } : {}),
          updatedAt: new Date(),
        })
        .where(eq(hostelNotices.id, existing.id))
        .returning();

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: parsed.data.isArchived ? 'notice.archived' : 'notice.updated',
        resourceType: 'hostel_notice',
        resourceId: existing.id,
        metadata: parsed.data,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update notice.');
    }
  }
);

// ============================================================================
// 2. STAFF FACILITY & ROOM MAINTENANCE WORK ORDERS (NO RESIDENT TICKETING)
// ============================================================================
operationsRouter.get(
  '/organizations/:orgId/maintenance',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const statusParam =
      typeof req.query.status === 'string' && req.query.status.trim()
        ? req.query.status.trim()
        : '';
    if (statusParam && !z.enum(MAINTENANCE_STATUSES).safeParse(statusParam).success) {
      return res.status(400).json({
        error: { code: 'INVALID_STATUS', message: 'Invalid maintenance status filter.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'maintenance:read',
      resourceType: 'facility_maintenance_log',
    });
    if (!decision) return;

    try {
      const conditions = [eq(facilityMaintenanceLogs.organizationId, orgId)];
      if (branchIdParam) {
        conditions.push(eq(facilityMaintenanceLogs.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: [],
            meta: { total: 0, openCount: 0, criticalCount: 0 },
          });
        }
        conditions.push(inArray(facilityMaintenanceLogs.branchId, decision.allowedBranchIds));
      }

      if (statusParam) {
        conditions.push(eq(facilityMaintenanceLogs.status, statusParam as MaintenanceStatus));
      }

      const rows = await db
        .select({
          id: facilityMaintenanceLogs.id,
          organizationId: facilityMaintenanceLogs.organizationId,
          branchId: facilityMaintenanceLogs.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          buildingId: facilityMaintenanceLogs.buildingId,
          buildingName: buildings.name,
          roomId: facilityMaintenanceLogs.roomId,
          roomNumber: rooms.roomNumber,
          bedId: facilityMaintenanceLogs.bedId,
          bedCode: beds.bedCode,
          assetItemId: facilityMaintenanceLogs.assetItemId,
          assetName: propertyInventoryItems.name,
          workOrderCode: facilityMaintenanceLogs.workOrderCode,
          category: facilityMaintenanceLogs.category,
          severity: facilityMaintenanceLogs.severity,
          title: facilityMaintenanceLogs.title,
          description: facilityMaintenanceLogs.description,
          status: facilityMaintenanceLogs.status,
          estimatedCost: facilityMaintenanceLogs.estimatedCost,
          actualCost: facilityMaintenanceLogs.actualCost,
          currency: facilityMaintenanceLogs.currency,
          assignedToName: facilityMaintenanceLogs.assignedToName,
          reportedByEmail: facilityMaintenanceLogs.reportedByEmail,
          resolvedAt: facilityMaintenanceLogs.resolvedAt,
          resolutionNotes: facilityMaintenanceLogs.resolutionNotes,
          createdAt: facilityMaintenanceLogs.createdAt,
        })
        .from(facilityMaintenanceLogs)
        .innerJoin(branches, eq(facilityMaintenanceLogs.branchId, branches.id))
        .leftJoin(buildings, eq(facilityMaintenanceLogs.buildingId, buildings.id))
        .leftJoin(rooms, eq(facilityMaintenanceLogs.roomId, rooms.id))
        .leftJoin(beds, eq(facilityMaintenanceLogs.bedId, beds.id))
        .leftJoin(
          propertyInventoryItems,
          eq(facilityMaintenanceLogs.assetItemId, propertyInventoryItems.id)
        )
        .where(and(...conditions))
        .orderBy(desc(facilityMaintenanceLogs.createdAt))
        .limit(200);

      return res.json({
        data: rows,
        meta: {
          total: rows.length,
          openCount: rows.filter((r) => r.status === 'open' || r.status === 'in_progress').length,
          criticalCount: rows.filter(
            (r) =>
              (r.status === 'open' || r.status === 'in_progress') &&
              (r.severity === 'critical' || r.severity === 'high')
          ).length,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load facility maintenance work orders.');
    }
  }
);

const createMaintenanceSchema = z.object({
  branchId: z.string().uuid(),
  buildingId: z.string().uuid().optional().nullable(),
  roomId: z.string().uuid().optional().nullable(),
  bedId: z.string().uuid().optional().nullable(),
  assetItemId: z.string().uuid().optional().nullable(),
  category: z.enum(MAINTENANCE_CATEGORIES).default('other'),
  severity: z.enum(MAINTENANCE_SEVERITIES).default('medium'),
  title: z.string().trim().min(3).max(160),
  description: z.string().trim().min(5).max(1000),
  estimatedCost: z.union([z.string(), z.number()]).default('0.00'),
  assignedToName: z.string().trim().max(120).optional().nullable(),
  markBedMaintenance: z.boolean().default(false),
});

operationsRouter.post(
  '/organizations/:orgId/maintenance',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createMaintenanceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'maintenance:manage',
      resourceType: 'facility_maintenance_log',
    });
    if (!decision) return;

    const estCents = parseNonNegativeMoneyToCents(parsed.data.estimatedCost);
    if (estCents === null) {
      return res.status(400).json({
        error: {
          code: 'INVALID_COST',
          message: 'Estimated cost must be a non-negative decimal amount.',
        },
      });
    }

    try {
      const branch = await verifyBranchInOrg(orgId, parsed.data.branchId);
      if (!branch) {
        return res.status(400).json({
          error: {
            code: 'INVALID_BRANCH_SCOPE',
            message: 'Branch does not belong to this organization.',
          },
        });
      }

      if (parsed.data.buildingId) {
        const [bld] = await db
          .select({ id: buildings.id })
          .from(buildings)
          .where(
            and(
              eq(buildings.id, parsed.data.buildingId),
              eq(buildings.organizationId, orgId),
              eq(buildings.branchId, branch.id)
            )
          )
          .limit(1);
        if (!bld) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BUILDING',
              message: 'Building does not belong to the selected branch.',
            },
          });
        }
      }

      if (parsed.data.roomId) {
        const [rm] = await db
          .select({ id: rooms.id })
          .from(rooms)
          .where(
            and(
              eq(rooms.id, parsed.data.roomId),
              eq(rooms.organizationId, orgId),
              eq(rooms.branchId, branch.id)
            )
          )
          .limit(1);
        if (!rm) {
          return res.status(400).json({
            error: {
              code: 'INVALID_ROOM',
              message: 'Room does not belong to the selected branch.',
            },
          });
        }
      }

      const created = await db.transaction(async (tx) => {
        if (parsed.data.bedId) {
          const [bedRow] = await tx
            .select()
            .from(beds)
            .where(
              and(
                eq(beds.id, parsed.data.bedId),
                eq(beds.organizationId, orgId),
                eq(beds.branchId, branch.id)
              )
            )
            .for('update')
            .limit(1);

          if (!bedRow) {
            throw new Error('INVALID_BED_REF');
          }

          if (parsed.data.markBedMaintenance && bedRow.status === 'available') {
            await tx
              .update(beds)
              .set({ status: 'maintenance', updatedAt: new Date() })
              .where(eq(beds.id, bedRow.id));
          }
        }

        const workOrderCode = generateWorkOrderCode();
        const [inserted] = await tx
          .insert(facilityMaintenanceLogs)
          .values({
            organizationId: orgId,
            branchId: branch.id,
            buildingId: parsed.data.buildingId ?? null,
            roomId: parsed.data.roomId ?? null,
            bedId: parsed.data.bedId ?? null,
            assetItemId: parsed.data.assetItemId ?? null,
            workOrderCode,
            category: parsed.data.category,
            severity: parsed.data.severity,
            title: parsed.data.title,
            description: parsed.data.description,
            status: 'open',
            estimatedCost: centsToMoney(estCents),
            assignedToName: parsed.data.assignedToName || null,
            reportedByUserId: req.auth!.user.id,
            reportedByEmail: req.auth!.user.email,
          })
          .returning();

        return inserted;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branch.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'maintenance.created',
        resourceType: 'facility_maintenance_log',
        resourceId: created.id,
        metadata: {
          workOrderCode: created.workOrderCode,
          category: created.category,
          severity: created.severity,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      if (error instanceof Error && error.message === 'INVALID_BED_REF') {
        return res.status(400).json({
          error: { code: 'INVALID_BED', message: 'Bed does not belong to the selected branch.' },
        });
      }
      return handleServerError(res, error, 'Failed to create maintenance work order.');
    }
  }
);

const updateMaintenanceSchema = z.object({
  status: z.enum(MAINTENANCE_STATUSES),
  assignedToName: z.string().trim().max(120).optional().nullable(),
  actualCost: z.union([z.string(), z.number()]).optional().nullable(),
  resolutionNotes: z.string().trim().max(500).optional().nullable(),
  restoreBedAvailable: z.boolean().default(false),
});

operationsRouter.patch(
  '/maintenance/:workOrderId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const workOrderId = parseUuid(req.params.workOrderId, 'workOrderId', res);
    if (!workOrderId) return;

    const parsed = updateMaintenanceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    let normalizedActualCost: string | null | undefined = undefined;
    if (parsed.data.actualCost !== undefined) {
      if (parsed.data.actualCost === null || String(parsed.data.actualCost).trim() === '') {
        normalizedActualCost = null;
      } else {
        const cents = parseNonNegativeMoneyToCents(parsed.data.actualCost);
        if (cents === null) {
          return res.status(400).json({
            error: { code: 'INVALID_COST', message: 'Actual cost must be a non-negative decimal.' },
          });
        }
        normalizedActualCost = centsToMoney(cents);
      }
    }

    try {
      const [lookup] = await db
        .select()
        .from(facilityMaintenanceLogs)
        .where(eq(facilityMaintenanceLogs.id, workOrderId))
        .limit(1);

      if (!lookup) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Maintenance work order not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: lookup.organizationId,
        branchId: lookup.branchId,
        capability: 'maintenance:manage',
        resourceType: 'facility_maintenance_log',
        resourceId: lookup.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(facilityMaintenanceLogs)
          .where(eq(facilityMaintenanceLogs.id, workOrderId))
          .for('update')
          .limit(1);

        if (!locked) {
          return {
            status: 404 as const,
            error: { code: 'NOT_FOUND', message: 'Maintenance work order not found.' },
          };
        }

        const transition = validateMaintenanceTransition(
          locked.status as MaintenanceStatus,
          parsed.data.status
        );
        if (!transition.valid) {
          return {
            status: 409 as const,
            error: { code: transition.code, message: transition.message },
          };
        }

        const now = new Date();
        const isResolving = parsed.data.status === 'resolved';
        const [updated] = await tx
          .update(facilityMaintenanceLogs)
          .set({
            status: parsed.data.status,
            ...(parsed.data.assignedToName !== undefined
              ? { assignedToName: parsed.data.assignedToName || null }
              : {}),
            ...(normalizedActualCost !== undefined ? { actualCost: normalizedActualCost } : {}),
            ...(parsed.data.resolutionNotes !== undefined
              ? { resolutionNotes: parsed.data.resolutionNotes || null }
              : {}),
            ...(isResolving
              ? { resolvedByUserId: req.auth!.user.id, resolvedAt: now }
              : parsed.data.status === 'open'
                ? { resolvedByUserId: null, resolvedAt: null }
                : {}),
            updatedAt: now,
          })
          .where(eq(facilityMaintenanceLogs.id, locked.id))
          .returning();

        if (isResolving && parsed.data.restoreBedAvailable && locked.bedId) {
          const [activeAlloc] = await tx
            .select({ id: bedAllocations.id })
            .from(bedAllocations)
            .where(and(eq(bedAllocations.bedId, locked.bedId), eq(bedAllocations.status, 'active')))
            .limit(1);

          if (!activeAlloc) {
            await tx
              .update(beds)
              .set({ status: 'available', updatedAt: now })
              .where(and(eq(beds.id, locked.bedId), eq(beds.status, 'maintenance')));
          }
        }

        return { status: 200 as const, data: updated };
      });

      if ('error' in result) {
        return res.status(result.status).json({ error: result.error });
      }

      await recordAuditEvent({
        organizationId: lookup.organizationId,
        branchId: lookup.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: `maintenance.${parsed.data.status}`,
        resourceType: 'facility_maintenance_log',
        resourceId: result.data.id,
        metadata: {
          workOrderCode: result.data.workOrderCode,
          previousStatus: lookup.status,
          nextStatus: parsed.data.status,
          actualCost: result.data.actualCost,
        },
        req,
      });

      return res.json({ data: result.data });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update maintenance work order.');
    }
  }
);

// ============================================================================
// 3. CONSOLIDATED EXECUTIVE REPORTS & SAFE CSV EXPORT (STAFF ONLY)
// ============================================================================
operationsRouter.get(
  '/organizations/:orgId/reports/executive',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'report:read',
      resourceType: 'executive_report',
    });
    if (!decision) return;

    try {
      const branchConds = [eq(branches.organizationId, orgId)];
      if (branchIdParam) {
        branchConds.push(eq(branches.id, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: {
              generatedAt: new Date().toISOString(),
              todayDate: todayIso(),
              occupancy: {
                totalBeds: 0,
                occupiedBeds: 0,
                availableBeds: 0,
                maintenanceBeds: 0,
                occupancyRatePct: '0.0',
                activeResidents: 0,
                noticeResidents: 0,
              },
              finance: {
                totalInvoiced: '0.00',
                totalCollected: '0.00',
                totalReceivables: '0.00',
                overdueBalance: '0.00',
                overdueCount: 0,
                totalExpenses: '0.00',
                netSurplus: '0.00',
              },
              attendanceAndGate: {
                todayRecordedCount: 0,
                todayPresentOrLeaveCount: 0,
                currentlyOutAtGate: 0,
                overdueGateReturns: 0,
                pendingLeaves: 0,
              },
              kitchenAndMaintenance: {
                pantryItems: 0,
                lowStockItems: 0,
                pantryValuation: '0.00',
                openWorkOrders: 0,
                criticalWorkOrders: 0,
                maintenanceEstimatedSpend: '0.00',
              },
              branchBreakdown: [],
            },
          });
        }
        branchConds.push(inArray(branches.id, decision.allowedBranchIds));
      }

      const branchList = await db
        .select({ id: branches.id, name: branches.name, code: branches.code })
        .from(branches)
        .where(and(...branchConds));

      const scopedBranchIds = branchList.map((b) => b.id);
      if (scopedBranchIds.length === 0) {
        return res.json({
          data: {
            generatedAt: new Date().toISOString(),
            todayDate: todayIso(),
            occupancy: {
              totalBeds: 0,
              occupiedBeds: 0,
              availableBeds: 0,
              maintenanceBeds: 0,
              occupancyRatePct: '0.0',
              activeResidents: 0,
              noticeResidents: 0,
            },
            finance: {
              totalInvoiced: '0.00',
              totalCollected: '0.00',
              totalReceivables: '0.00',
              overdueBalance: '0.00',
              overdueCount: 0,
              totalExpenses: '0.00',
              netSurplus: '0.00',
            },
            attendanceAndGate: {
              todayRecordedCount: 0,
              todayPresentOrLeaveCount: 0,
              currentlyOutAtGate: 0,
              overdueGateReturns: 0,
              pendingLeaves: 0,
            },
            kitchenAndMaintenance: {
              pantryItems: 0,
              lowStockItems: 0,
              pantryValuation: '0.00',
              openWorkOrders: 0,
              criticalWorkOrders: 0,
              maintenanceEstimatedSpend: '0.00',
            },
            branchBreakdown: [],
          },
        });
      }

      const today = todayIso();
      const [
        bedRows,
        residentRows,
        invoiceRows,
        expenseRows,
        attendanceRows,
        openMovements,
        pendingLeaves,
        stockRows,
        maintRows,
      ] = await Promise.all([
        db
          .select({ branchId: beds.branchId, status: beds.status })
          .from(beds)
          .where(and(eq(beds.organizationId, orgId), inArray(beds.branchId, scopedBranchIds))),
        db
          .select({ branchId: residentProfiles.branchId, status: residentProfiles.status })
          .from(residentProfiles)
          .where(
            and(
              eq(residentProfiles.organizationId, orgId),
              inArray(residentProfiles.branchId, scopedBranchIds),
              inArray(residentProfiles.status, ['active', 'notice_period'])
            )
          ),
        db
          .select({
            branchId: invoices.branchId,
            status: invoices.status,
            dueDate: invoices.dueDate,
            totalAmount: invoices.totalAmount,
            paidAmount: invoices.paidAmount,
            balanceDue: invoices.balanceDue,
          })
          .from(invoices)
          .where(
            and(
              eq(invoices.organizationId, orgId),
              inArray(invoices.branchId, scopedBranchIds)
            )
          ),
        db
          .select({
            branchId: expenses.branchId,
            status: expenses.status,
            amount: expenses.amount,
          })
          .from(expenses)
          .where(
            and(
              eq(expenses.organizationId, orgId),
              inArray(expenses.branchId, scopedBranchIds)
            )
          ),
        db
          .select({
            branchId: attendanceRecords.branchId,
            status: attendanceRecords.status,
          })
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.organizationId, orgId),
              eq(attendanceRecords.attendanceDate, today),
              inArray(attendanceRecords.branchId, scopedBranchIds)
            )
          ),
        db
          .select({
            branchId: residentMovementLogs.branchId,
            expectedReturnAt: residentMovementLogs.expectedReturnAt,
          })
          .from(residentMovementLogs)
          .where(
            and(
              eq(residentMovementLogs.organizationId, orgId),
              eq(residentMovementLogs.status, 'out'),
              inArray(residentMovementLogs.branchId, scopedBranchIds)
            )
          ),
        db
          .select({ branchId: residentLeaveRequests.branchId })
          .from(residentLeaveRequests)
          .where(
            and(
              eq(residentLeaveRequests.organizationId, orgId),
              eq(residentLeaveRequests.status, 'pending'),
              inArray(residentLeaveRequests.branchId, scopedBranchIds)
            )
          ),
        db
          .select({
            branchId: kitchenStockItems.branchId,
            quantityOnHand: kitchenStockItems.quantityOnHand,
            reorderLevel: kitchenStockItems.reorderLevel,
            lastUnitCost: kitchenStockItems.lastUnitCost,
          })
          .from(kitchenStockItems)
          .where(
            and(
              eq(kitchenStockItems.organizationId, orgId),
              inArray(kitchenStockItems.branchId, scopedBranchIds)
            )
          ),
        db
          .select({
            branchId: facilityMaintenanceLogs.branchId,
            status: facilityMaintenanceLogs.status,
            severity: facilityMaintenanceLogs.severity,
            estimatedCost: facilityMaintenanceLogs.estimatedCost,
            actualCost: facilityMaintenanceLogs.actualCost,
          })
          .from(facilityMaintenanceLogs)
          .where(
            and(
              eq(facilityMaintenanceLogs.organizationId, orgId),
              inArray(facilityMaintenanceLogs.branchId, scopedBranchIds)
            )
          ),
      ]);

      const now = new Date();

      const occupiedBeds = bedRows.filter((b) => b.status === 'occupied').length;
      const availableBeds = bedRows.filter((b) => b.status === 'available').length;
      const maintenanceBeds = bedRows.filter((b) => b.status === 'maintenance').length;
      const occupancyRatePct =
        bedRows.length > 0 ? ((occupiedBeds / bedRows.length) * 100).toFixed(1) : '0.0';

      let totalInvoicedCents = 0n;
      let totalCollectedCents = 0n;
      let totalReceivablesCents = 0n;
      let overdueBalanceCents = 0n;
      let overdueCount = 0;

      for (const inv of invoiceRows) {
        if (inv.status === 'void') continue;
        totalInvoicedCents += positiveMoneyToCents(inv.totalAmount) ?? 0n;
        totalCollectedCents += positiveMoneyToCents(inv.paidAmount) ?? 0n;
        const bal = positiveMoneyToCents(inv.balanceDue) ?? 0n;
        totalReceivablesCents += bal;
        if (bal > 0n && inv.dueDate < today) {
          overdueBalanceCents += bal;
          overdueCount += 1;
        }
      }

      let totalExpensesCents = 0n;
      for (const exp of expenseRows) {
        if (exp.status === 'voided') continue;
        totalExpensesCents += positiveMoneyToCents(exp.amount) ?? 0n;
      }

      const pantrySummary = computePantryValuationSummary(stockRows);

      let maintSpendCents = 0n;
      let openWorkOrders = 0;
      let criticalWorkOrders = 0;
      for (const m of maintRows) {
        if (m.status === 'cancelled') continue;
        const costStr = m.actualCost ?? m.estimatedCost;
        maintSpendCents += positiveMoneyToCents(costStr) ?? 0n;
        if (m.status === 'open' || m.status === 'in_progress') {
          openWorkOrders += 1;
          if (m.severity === 'critical' || m.severity === 'high') {
            criticalWorkOrders += 1;
          }
        }
      }

      const branchBreakdown = branchList.map((branch) => {
        const bBeds = bedRows.filter((b) => b.branchId === branch.id);
        const bOcc = bBeds.filter((b) => b.status === 'occupied').length;
        const bInvoices = invoiceRows.filter(
          (i) => i.branchId === branch.id && i.status !== 'void'
        );
        const bCollected = bInvoices.reduce(
          (acc, i) => acc + (positiveMoneyToCents(i.paidAmount) ?? 0n),
          0n
        );
        const bReceivable = bInvoices.reduce(
          (acc, i) => acc + (positiveMoneyToCents(i.balanceDue) ?? 0n),
          0n
        );
        const bOpenMaint = maintRows.filter(
          (m) => m.branchId === branch.id && (m.status === 'open' || m.status === 'in_progress')
        ).length;
        const bOutGate = openMovements.filter((m) => m.branchId === branch.id).length;

        return {
          branchId: branch.id,
          branchName: branch.name,
          branchCode: branch.code,
          totalBeds: bBeds.length,
          occupiedBeds: bOcc,
          occupancyRatePct: bBeds.length > 0 ? ((bOcc / bBeds.length) * 100).toFixed(1) : '0.0',
          activeResidents: residentRows.filter((r) => r.branchId === branch.id).length,
          collectedRevenue: centsToMoney(bCollected),
          outstandingReceivables: centsToMoney(bReceivable),
          currentlyOutAtGate: bOutGate,
          openWorkOrders: bOpenMaint,
        };
      });

      return res.json({
        data: {
          generatedAt: now.toISOString(),
          todayDate: today,
          occupancy: {
            totalBeds: bedRows.length,
            occupiedBeds,
            availableBeds,
            maintenanceBeds,
            occupancyRatePct,
            activeResidents: residentRows.filter((r) => r.status === 'active').length,
            noticeResidents: residentRows.filter((r) => r.status === 'notice_period').length,
          },
          finance: {
            totalInvoiced: centsToMoney(totalInvoicedCents),
            totalCollected: centsToMoney(totalCollectedCents),
            totalReceivables: centsToMoney(totalReceivablesCents),
            overdueBalance: centsToMoney(overdueBalanceCents),
            overdueCount,
            totalExpenses: centsToMoney(totalExpensesCents),
            netSurplus: centsToMoney(totalCollectedCents - totalExpensesCents),
          },
          attendanceAndGate: {
            todayRecordedCount: attendanceRows.length,
            todayPresentOrLeaveCount: attendanceRows.filter(
              (a) => a.status === 'present' || a.status === 'on_approved_leave'
            ).length,
            currentlyOutAtGate: openMovements.length,
            overdueGateReturns: openMovements.filter(
              (m) => m.expectedReturnAt.getTime() < now.getTime()
            ).length,
            pendingLeaves: pendingLeaves.length,
          },
          kitchenAndMaintenance: {
            pantryItems: pantrySummary.totalItems,
            lowStockItems: pantrySummary.lowStockItems,
            pantryValuation: pantrySummary.totalValuation,
            openWorkOrders,
            criticalWorkOrders,
            maintenanceEstimatedSpend: centsToMoney(maintSpendCents),
          },
          branchBreakdown,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to generate consolidated executive report.');
    }
  }
);

operationsRouter.get(
  '/organizations/:orgId/reports/export',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsedDataset = z.enum(EXPORT_DATASETS).safeParse(req.query.dataset);
    if (!parsedDataset.success) {
      return res.status(400).json({
        error: {
          code: 'INVALID_DATASET',
          message:
            'dataset must be one of: occupancy, invoices, expenses, attendance, pantry, maintenance.',
        },
      });
    }

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'report:export',
      resourceType: 'executive_export',
    });
    if (!decision) return;

    try {
      const dataset = parsedDataset.data;
      const scopeBranches = async () => {
        if (branchIdParam) return [branchIdParam];
        if (decision.allowedBranchIds !== 'all') return decision.allowedBranchIds;
        const allB = await db
          .select({ id: branches.id })
          .from(branches)
          .where(eq(branches.organizationId, orgId));
        return allB.map((b) => b.id);
      };

      const scopedBranchIds = await scopeBranches();
      let csvContent = '';

      if (scopedBranchIds.length === 0) {
        csvContent = buildSafeCsv(['Notice'], [['No authorized branches in scope']]);
      } else if (dataset === 'occupancy') {
        const rows = await db
          .select({
            branchCode: branches.code,
            branchName: branches.name,
            roomNumber: rooms.roomNumber,
            bedCode: beds.bedCode,
            bedStatus: beds.status,
            residentName: users.fullName,
            residentCode: residentProfiles.residentCode,
            effectiveMonthlyRent: bedAllocations.effectiveMonthlyRent,
          })
          .from(beds)
          .innerJoin(branches, eq(beds.branchId, branches.id))
          .innerJoin(rooms, eq(beds.roomId, rooms.id))
          .leftJoin(
            bedAllocations,
            and(eq(bedAllocations.bedId, beds.id), eq(bedAllocations.status, 'active'))
          )
          .leftJoin(users, eq(bedAllocations.residentUserId, users.id))
          .leftJoin(
            residentProfiles,
            and(
              eq(residentProfiles.organizationId, orgId),
              eq(residentProfiles.userId, bedAllocations.residentUserId)
            )
          )
          .where(and(eq(beds.organizationId, orgId), inArray(beds.branchId, scopedBranchIds)));

        csvContent = buildSafeCsv(
          ['Branch Code', 'Branch Name', 'Room', 'Bed Code', 'Status', 'Resident Name', 'Resident Code', 'Monthly Rent'],
          rows.map((r) => [
            r.branchCode,
            r.branchName,
            r.roomNumber,
            r.bedCode,
            r.bedStatus,
            r.residentName ?? '',
            r.residentCode ?? '',
            r.effectiveMonthlyRent ?? '',
          ])
        );
      } else if (dataset === 'invoices') {
        const rows = await db
          .select({
            invoiceNumber: invoices.invoiceNumber,
            branchCode: branches.code,
            residentName: users.fullName,
            invoiceType: invoices.invoiceType,
            billingMonth: invoices.billingMonth,
            issueDate: invoices.issueDate,
            dueDate: invoices.dueDate,
            totalAmount: invoices.totalAmount,
            paidAmount: invoices.paidAmount,
            balanceDue: invoices.balanceDue,
            status: invoices.status,
          })
          .from(invoices)
          .innerJoin(branches, eq(invoices.branchId, branches.id))
          .innerJoin(users, eq(invoices.residentUserId, users.id))
          .where(and(eq(invoices.organizationId, orgId), inArray(invoices.branchId, scopedBranchIds)))
          .orderBy(desc(invoices.createdAt));

        csvContent = buildSafeCsv(
          ['Invoice #', 'Branch', 'Resident', 'Type', 'Month', 'Issue Date', 'Due Date', 'Total', 'Paid', 'Balance Due', 'Status'],
          rows.map((r) => [
            r.invoiceNumber,
            r.branchCode,
            r.residentName,
            r.invoiceType,
            r.billingMonth ?? '',
            r.issueDate,
            r.dueDate,
            r.totalAmount,
            r.paidAmount,
            r.balanceDue,
            r.status,
          ])
        );
      } else if (dataset === 'expenses') {
        const rows = await db
          .select({
            expenseCode: expenses.expenseCode,
            branchCode: branches.code,
            category: expenses.category,
            title: expenses.title,
            vendorName: expenses.vendorName,
            expenseDate: expenses.expenseDate,
            amount: expenses.amount,
            paymentMethod: expenses.paymentMethod,
            status: expenses.status,
          })
          .from(expenses)
          .innerJoin(branches, eq(expenses.branchId, branches.id))
          .where(and(eq(expenses.organizationId, orgId), inArray(expenses.branchId, scopedBranchIds)))
          .orderBy(desc(expenses.expenseDate));

        csvContent = buildSafeCsv(
          ['Expense Code', 'Branch', 'Category', 'Title', 'Vendor', 'Date', 'Amount', 'Method', 'Status'],
          rows.map((r) => [
            r.expenseCode,
            r.branchCode,
            r.category,
            r.title,
            r.vendorName ?? '',
            r.expenseDate,
            r.amount,
            r.paymentMethod,
            r.status,
          ])
        );
      } else if (dataset === 'attendance') {
        const rows = await db
          .select({
            attendanceDate: attendanceRecords.attendanceDate,
            session: attendanceRecords.session,
            branchCode: branches.code,
            residentCode: residentProfiles.residentCode,
            residentName: users.fullName,
            status: attendanceRecords.status,
            remarks: attendanceRecords.remarks,
            recordedByEmail: attendanceRecords.recordedByEmail,
          })
          .from(attendanceRecords)
          .innerJoin(branches, eq(attendanceRecords.branchId, branches.id))
          .innerJoin(residentProfiles, eq(attendanceRecords.residentProfileId, residentProfiles.id))
          .innerJoin(users, eq(attendanceRecords.residentUserId, users.id))
          .where(
            and(
              eq(attendanceRecords.organizationId, orgId),
              inArray(attendanceRecords.branchId, scopedBranchIds)
            )
          )
          .orderBy(desc(attendanceRecords.attendanceDate))
          .limit(500);

        csvContent = buildSafeCsv(
          ['Date', 'Session', 'Branch', 'Resident Code', 'Resident Name', 'Status', 'Remarks', 'Recorded By'],
          rows.map((r) => [
            r.attendanceDate,
            r.session,
            r.branchCode,
            r.residentCode,
            r.residentName,
            r.status,
            r.remarks ?? '',
            r.recordedByEmail ?? '',
          ])
        );
      } else if (dataset === 'pantry') {
        const rows = await db
          .select({
            itemCode: kitchenStockItems.itemCode,
            branchCode: branches.code,
            name: kitchenStockItems.name,
            category: kitchenStockItems.category,
            unit: kitchenStockItems.unit,
            quantityOnHand: kitchenStockItems.quantityOnHand,
            reorderLevel: kitchenStockItems.reorderLevel,
            lastUnitCost: kitchenStockItems.lastUnitCost,
            storageLocation: kitchenStockItems.storageLocation,
          })
          .from(kitchenStockItems)
          .innerJoin(branches, eq(kitchenStockItems.branchId, branches.id))
          .where(
            and(
              eq(kitchenStockItems.organizationId, orgId),
              inArray(kitchenStockItems.branchId, scopedBranchIds)
            )
          );

        csvContent = buildSafeCsv(
          ['Item Code', 'Branch', 'Item Name', 'Category', 'Unit', 'Qty On Hand', 'Reorder Level', 'Last Unit Cost', 'Location'],
          rows.map((r) => [
            r.itemCode,
            r.branchCode,
            r.name,
            r.category,
            r.unit,
            r.quantityOnHand,
            r.reorderLevel,
            r.lastUnitCost,
            r.storageLocation ?? '',
          ])
        );
      } else {
        const rows = await db
          .select({
            workOrderCode: facilityMaintenanceLogs.workOrderCode,
            branchCode: branches.code,
            category: facilityMaintenanceLogs.category,
            severity: facilityMaintenanceLogs.severity,
            title: facilityMaintenanceLogs.title,
            status: facilityMaintenanceLogs.status,
            estimatedCost: facilityMaintenanceLogs.estimatedCost,
            actualCost: facilityMaintenanceLogs.actualCost,
            assignedToName: facilityMaintenanceLogs.assignedToName,
          })
          .from(facilityMaintenanceLogs)
          .innerJoin(branches, eq(facilityMaintenanceLogs.branchId, branches.id))
          .where(
            and(
              eq(facilityMaintenanceLogs.organizationId, orgId),
              inArray(facilityMaintenanceLogs.branchId, scopedBranchIds)
            )
          )
          .orderBy(desc(facilityMaintenanceLogs.createdAt));

        csvContent = buildSafeCsv(
          ['Work Order', 'Branch', 'Category', 'Severity', 'Title', 'Status', 'Estimated Cost', 'Actual Cost', 'Assigned To'],
          rows.map((r) => [
            r.workOrderCode,
            r.branchCode,
            r.category,
            r.severity,
            r.title,
            r.status,
            r.estimatedCost,
            r.actualCost ?? '',
            r.assignedToName ?? '',
          ])
        );
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branchIdParam,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'report.csv_exported',
        resourceType: 'executive_export',
        metadata: { dataset },
        req,
      });

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="ezeyhostel-${dataset}-${todayIso()}.csv"`
      );
      res.setHeader('Cache-Control', 'no-store');
      return res.send(csvContent);
    } catch (error) {
      return handleServerError(res, error, 'Failed to export report dataset.');
    }
  }
);

export default operationsRouter;
