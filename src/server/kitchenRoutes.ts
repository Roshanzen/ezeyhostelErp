import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { insertOneAndFetch, isDuplicateKeyError, updateOneAndFetch } from '../db/mysqlHelpers.ts';
import {
  bedAllocations,
  branches,
  kitchenStockItems,
  kitchenStockMovements,
  mealMenuPlans,
  mealOptOuts,
  mealSchedules,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  residentDietaryPreferences,
  residentProfiles,
  rooms,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import { positiveMoneyToCents, centsToMoney } from './financeRules.ts';
import {
  applyManualStockMovement,
  computeDailyMealHeadcounts,
  type DietaryType,
  type MealPreferenceDecision,
  millisToQty,
  qtyToMillis,
  validateMealScheduleWindow,
} from './kitchenRules.ts';
import { createRateLimiter } from './rateLimit.ts';

const kitchenRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'kitchen_write',
});

const uuidSchema = z.string().uuid();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD.');

const MEAL_TYPES = ['breakfast', 'lunch', 'snacks', 'dinner'] as const;
const DIETARY_TYPES = [
  'standard',
  'vegetarian',
  'vegan',
  'halal',
  'jain',
  'gluten_free',
  'custom',
] as const;
const STOCK_CATEGORIES = [
  'grains_pulses',
  'vegetables_fruits',
  'dairy_eggs',
  'spices_oil',
  'meat_protein',
  'beverages',
  'fuel_packaging',
  'other',
] as const;
const MANUAL_MOVEMENT_TYPES = [
  'restock_in',
  'manual_consumption_out',
  'wastage_out',
  'audit_adjustment',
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
  if (isDuplicateKeyError(error)) {
    return res.status(409).json({
      error: {
        code: 'DUPLICATE_KITCHEN_RECORD',
        message: 'A kitchen schedule, menu slot, or stock item code with this key already exists.',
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

async function verifyBranchInOrg(orgId: string, branchId: string) {
  const [branch] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, orgId)))
    .limit(1);
  return branch ?? null;
}

async function notifyKitchenAndManagers(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    organizationId: string;
    branchId: string;
    senderUserId: string;
    title: string;
    message: string;
    priority?: 'low' | 'normal' | 'high' | 'urgent';
  }
) {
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
        inArray(organizationMemberships.role, ['organization_owner', 'manager', 'kitchen_staff'])
      )
    );

  if (memberships.length === 0) return;

  const branchScopes = await tx
    .select({
      membershipId: membershipBranchScopes.membershipId,
      branchId: membershipBranchScopes.branchId,
    })
    .from(membershipBranchScopes)
    .where(
      and(
        eq(membershipBranchScopes.organizationId, params.organizationId),
        eq(membershipBranchScopes.branchId, params.branchId)
      )
    );

  const scopedMembershipIds = new Set(branchScopes.map((s) => s.membershipId));
  const recipients = Array.from(
    new Set(
      memberships
        .filter(
          (m) => m.role === 'organization_owner' || scopedMembershipIds.has(m.membershipId)
        )
        .map((m) => m.userId)
    )
  );

  if (recipients.length === 0) return;

  await tx.insert(notifications).values(
    recipients.map((recipientUserId) => ({
      organizationId: params.organizationId,
      branchId: params.branchId,
      recipientUserId,
      senderUserId: params.senderUserId,
      category: 'operations' as const,
      priority: params.priority ?? 'high',
      title: params.title,
      message: params.message,
    }))
  );
}

// ============================================================================
// 1. MEAL SCHEDULES (BRANCH-LEVEL TIMINGS & CUTOFFS)
// ============================================================================
kitchenRouter.get(
  '/organizations/:orgId/kitchen/schedules',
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
      capability: 'kitchen:read',
      resourceType: 'meal_schedule',
    });
    if (!decision) return;

    try {
      const conditions = [eq(mealSchedules.organizationId, orgId)];
      if (branchIdParam) {
        conditions.push(eq(mealSchedules.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(mealSchedules.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: mealSchedules.id,
          organizationId: mealSchedules.organizationId,
          branchId: mealSchedules.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          mealType: mealSchedules.mealType,
          startTime: mealSchedules.startTime,
          endTime: mealSchedules.endTime,
          cutoffMinutesBefore: mealSchedules.cutoffMinutesBefore,
          isActive: mealSchedules.isActive,
          notes: mealSchedules.notes,
          updatedAt: mealSchedules.updatedAt,
        })
        .from(mealSchedules)
        .innerJoin(branches, eq(mealSchedules.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(asc(branches.name), asc(mealSchedules.startTime));

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load meal schedules.');
    }
  }
);

const upsertScheduleSchema = z.object({
  branchId: z.string().uuid(),
  mealType: z.enum(MEAL_TYPES),
  startTime: z.string().trim(),
  endTime: z.string().trim(),
  cutoffMinutesBefore: z.coerce.number().int().min(0).max(1440).default(60),
  isActive: z.boolean().default(true),
  notes: z.string().trim().max(300).optional().nullable(),
});

kitchenRouter.put(
  '/organizations/:orgId/kitchen/schedules',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = upsertScheduleSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'kitchen:menu_manage',
      resourceType: 'meal_schedule',
    });
    if (!decision) return;

    const timeCheck = validateMealScheduleWindow({
      startTime: parsed.data.startTime,
      endTime: parsed.data.endTime,
      cutoffMinutesBefore: parsed.data.cutoffMinutesBefore,
    });
    if (!timeCheck.valid) {
      return res.status(400).json({
        error: { code: timeCheck.code, message: timeCheck.message },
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

      await db
        .insert(mealSchedules)
        .values({
          organizationId: orgId,
          branchId: branch.id,
          mealType: parsed.data.mealType,
          startTime: parsed.data.startTime.trim(),
          endTime: parsed.data.endTime.trim(),
          cutoffMinutesBefore: parsed.data.cutoffMinutesBefore,
          isActive: parsed.data.isActive,
          notes: parsed.data.notes || null,
          updatedByUserId: req.auth!.user.id,
        })
        .onDuplicateKeyUpdate({
          set: {
            startTime: parsed.data.startTime.trim(),
            endTime: parsed.data.endTime.trim(),
            cutoffMinutesBefore: parsed.data.cutoffMinutesBefore,
            isActive: parsed.data.isActive,
            notes: parsed.data.notes || null,
            updatedByUserId: req.auth!.user.id,
            updatedAt: new Date(),
          },
        });
      const [saved] = await db
        .select()
        .from(mealSchedules)
        .where(
          and(
            eq(mealSchedules.branchId, branch.id),
            eq(mealSchedules.mealType, parsed.data.mealType)
          )
        )
        .limit(1);

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branch.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.schedule_upserted',
        resourceType: 'meal_schedule',
        resourceId: saved.id,
        metadata: {
          mealType: saved.mealType,
          startTime: saved.startTime,
          endTime: saved.endTime,
          cutoffMinutesBefore: saved.cutoffMinutesBefore,
        },
        req,
      });

      return res.json({ data: saved });
    } catch (error) {
      return handleServerError(res, error, 'Failed to save meal schedule.');
    }
  }
);

// ============================================================================
// 2. WEEKLY / DAILY MENU PLANNING
// ============================================================================
kitchenRouter.get(
  '/organizations/:orgId/kitchen/menus',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const startDate =
      typeof req.query.startDate === 'string' && req.query.startDate.trim()
        ? req.query.startDate.trim()
        : null;
    const endDate =
      typeof req.query.endDate === 'string' && req.query.endDate.trim()
        ? req.query.endDate.trim()
        : null;

    if (startDate && !isoDateSchema.safeParse(startDate).success) {
      return res.status(400).json({
        error: { code: 'INVALID_DATE', message: 'startDate must be YYYY-MM-DD.' },
      });
    }
    if (endDate && !isoDateSchema.safeParse(endDate).success) {
      return res.status(400).json({
        error: { code: 'INVALID_DATE', message: 'endDate must be YYYY-MM-DD.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'kitchen:read',
      resourceType: 'meal_menu_plan',
    });
    if (!decision) return;

    try {
      const conditions = [eq(mealMenuPlans.organizationId, orgId)];
      if (branchIdParam) {
        conditions.push(eq(mealMenuPlans.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(mealMenuPlans.branchId, decision.allowedBranchIds));
      }
      if (startDate) {
        conditions.push(gte(mealMenuPlans.menuDate, startDate));
      }
      if (endDate) {
        conditions.push(lte(mealMenuPlans.menuDate, endDate));
      }

      const rows = await db
        .select({
          id: mealMenuPlans.id,
          organizationId: mealMenuPlans.organizationId,
          branchId: mealMenuPlans.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          menuDate: mealMenuPlans.menuDate,
          mealType: mealMenuPlans.mealType,
          title: mealMenuPlans.title,
          description: mealMenuPlans.description,
          dietaryTags: mealMenuPlans.dietaryTags,
          isVegetarian: mealMenuPlans.isVegetarian,
          isSpecial: mealMenuPlans.isSpecial,
          notes: mealMenuPlans.notes,
          updatedAt: mealMenuPlans.updatedAt,
        })
        .from(mealMenuPlans)
        .innerJoin(branches, eq(mealMenuPlans.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(asc(mealMenuPlans.menuDate), asc(mealMenuPlans.mealType));

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load meal menus.');
    }
  }
);

const upsertMenuSchema = z.object({
  branchId: z.string().uuid(),
  menuDate: isoDateSchema,
  mealType: z.enum(MEAL_TYPES),
  title: z.string().trim().min(2).max(140),
  description: z.string().trim().max(500).optional().nullable(),
  dietaryTags: z.string().trim().min(2).max(160).default('standard'),
  isVegetarian: z.boolean().default(true),
  isSpecial: z.boolean().default(false),
  notes: z.string().trim().max(300).optional().nullable(),
});

kitchenRouter.put(
  '/organizations/:orgId/kitchen/menus',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = upsertMenuSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'kitchen:menu_manage',
      resourceType: 'meal_menu_plan',
    });
    if (!decision) return;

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

      const saved = await db.transaction(async (tx) => {
        await tx
          .insert(mealMenuPlans)
          .values({
            organizationId: orgId,
            branchId: branch.id,
            menuDate: parsed.data.menuDate,
            mealType: parsed.data.mealType,
            title: parsed.data.title,
            description: parsed.data.description || null,
            dietaryTags: parsed.data.dietaryTags,
            isVegetarian: parsed.data.isVegetarian,
            isSpecial: parsed.data.isSpecial,
            notes: parsed.data.notes || null,
            createdByUserId: req.auth!.user.id,
          })
          .onDuplicateKeyUpdate({
            set: {
              title: parsed.data.title,
              description: parsed.data.description || null,
              dietaryTags: parsed.data.dietaryTags,
              isVegetarian: parsed.data.isVegetarian,
              isSpecial: parsed.data.isSpecial,
              notes: parsed.data.notes || null,
              updatedAt: new Date(),
            },
          });
        const [menu] = await tx
          .select()
          .from(mealMenuPlans)
          .where(
            and(
              eq(mealMenuPlans.branchId, branch.id),
              eq(mealMenuPlans.menuDate, parsed.data.menuDate),
              eq(mealMenuPlans.mealType, parsed.data.mealType)
            )
          )
          .limit(1);

        if (parsed.data.isSpecial) {
          const activeResidents = await tx
            .select({ userId: residentProfiles.userId })
            .from(residentProfiles)
            .where(
              and(
                eq(residentProfiles.organizationId, orgId),
                eq(residentProfiles.branchId, branch.id),
                inArray(residentProfiles.status, ['active', 'notice_period'])
              )
            );

          if (activeResidents.length > 0) {
            await tx.insert(notifications).values(
              activeResidents.map((r) => ({
                organizationId: orgId,
                branchId: branch.id,
                recipientUserId: r.userId,
                senderUserId: req.auth!.user.id,
                category: 'operations' as const,
                priority: 'normal' as const,
                title: `Special ${parsed.data.mealType} menu — ${parsed.data.menuDate}`,
                message: `${branch.name}: "${parsed.data.title}" planned for ${parsed.data.menuDate}. Confirm or skip before the meal cutoff.`,
              }))
            );
          }
        }

        return menu;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branch.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.menu_upserted',
        resourceType: 'meal_menu_plan',
        resourceId: saved.id,
        metadata: {
          menuDate: saved.menuDate,
          mealType: saved.mealType,
          title: saved.title,
          isSpecial: saved.isSpecial,
        },
        req,
      });

      return res.json({ data: saved });
    } catch (error) {
      return handleServerError(res, error, 'Failed to publish meal menu.');
    }
  }
);

kitchenRouter.delete(
  '/kitchen/menus/:menuId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const menuId = parseUuid(req.params.menuId, 'menuId', res);
    if (!menuId) return;

    try {
      const [existing] = await db
        .select()
        .from(mealMenuPlans)
        .where(eq(mealMenuPlans.id, menuId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Meal menu entry not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'kitchen:menu_manage',
        resourceType: 'meal_menu_plan',
        resourceId: existing.id,
      });
      if (!decision) return;

      await db.delete(mealMenuPlans).where(eq(mealMenuPlans.id, menuId));

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.menu_deleted',
        resourceType: 'meal_menu_plan',
        resourceId: existing.id,
        metadata: { menuDate: existing.menuDate, mealType: existing.mealType, title: existing.title },
        req,
      });

      return res.json({ data: { id: existing.id, deleted: true } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to delete meal menu.');
    }
  }
);

// ============================================================================
// 3. RESIDENT DIETARY PREFERENCES & ALLERGIES (BLOCKED FOR GUARDIANS)
// ============================================================================
kitchenRouter.get(
  '/organizations/:orgId/kitchen/dietary-preferences',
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
      capability: 'kitchen:dietary_read',
      resourceType: 'resident_dietary_preference',
    });
    if (!decision) return;

    try {
      const profileConditions = [
        eq(residentProfiles.organizationId, orgId),
        inArray(residentProfiles.status, ['active', 'notice_period']),
      ];

      if (decision.effectiveRole === 'resident') {
        profileConditions.push(eq(residentProfiles.userId, req.auth!.user.id));
      } else if (branchIdParam) {
        profileConditions.push(eq(residentProfiles.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        profileConditions.push(inArray(residentProfiles.branchId, decision.allowedBranchIds));
      }

      const residentRows = await db
        .select({
          residentProfileId: residentProfiles.id,
          residentUserId: residentProfiles.userId,
          residentCode: residentProfiles.residentCode,
          residentName: users.fullName,
          residentEmail: users.email,
          residentStatus: residentProfiles.status,
          branchId: residentProfiles.branchId,
          branchName: branches.name,
          branchCode: branches.code,
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .innerJoin(branches, eq(residentProfiles.branchId, branches.id))
        .where(and(...profileConditions))
        .orderBy(asc(users.fullName));

      if (residentRows.length === 0) {
        return res.json({ data: [], meta: { total: 0 } });
      }

      const userIds = residentRows.map((r) => r.residentUserId);

      const prefRows = await db
        .select()
        .from(residentDietaryPreferences)
        .where(
          and(
            eq(residentDietaryPreferences.organizationId, orgId),
            inArray(residentDietaryPreferences.residentUserId, userIds)
          )
        );
      const prefByUser = new Map(prefRows.map((p) => [p.residentUserId, p]));

      const activeBeds = await db
        .select({
          residentUserId: bedAllocations.residentUserId,
          roomNumber: rooms.roomNumber,
        })
        .from(bedAllocations)
        .innerJoin(rooms, eq(bedAllocations.roomId, rooms.id))
        .where(
          and(
            eq(bedAllocations.organizationId, orgId),
            eq(bedAllocations.status, 'active'),
            inArray(bedAllocations.residentUserId, userIds)
          )
        );
      const roomByUser = new Map(activeBeds.map((b) => [b.residentUserId, b.roomNumber]));

      const hydrated = residentRows.map((row) => {
        const pref = prefByUser.get(row.residentUserId);
        return {
          id: pref?.id ?? null,
          organizationId: orgId,
          branchId: row.branchId,
          branchName: row.branchName,
          branchCode: row.branchCode,
          residentProfileId: row.residentProfileId,
          residentUserId: row.residentUserId,
          residentCode: row.residentCode,
          residentName: row.residentName,
          residentEmail: row.residentEmail,
          residentStatus: row.residentStatus,
          roomNumber: roomByUser.get(row.residentUserId) ?? null,
          dietaryType: (pref?.dietaryType ?? 'standard') as DietaryType,
          allergies: pref?.allergies ?? null,
          specialNotes: pref?.specialNotes ?? null,
          defaultOptIn: pref?.defaultOptIn ?? true,
          updatedAt: pref?.updatedAt ?? null,
        };
      });

      return res.json({ data: hydrated, meta: { total: hydrated.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load dietary preferences.');
    }
  }
);

const upsertDietarySchema = z.object({
  residentUserId: z.string().uuid().optional(),
  dietaryType: z.enum(DIETARY_TYPES),
  allergies: z.string().trim().max(300).optional().nullable(),
  specialNotes: z.string().trim().max(400).optional().nullable(),
  defaultOptIn: z.boolean().default(true),
});

kitchenRouter.put(
  '/organizations/:orgId/kitchen/dietary-preferences',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = upsertDietarySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'kitchen:dietary_manage',
      resourceType: 'resident_dietary_preference',
    });
    if (!decision) return;

    const targetResidentUserId =
      decision.effectiveRole === 'resident'
        ? req.auth!.user.id
        : parsed.data.residentUserId || req.auth!.user.id;

    if (
      decision.effectiveRole === 'resident' &&
      parsed.data.residentUserId &&
      parsed.data.residentUserId !== req.auth!.user.id
    ) {
      return res.status(403).json({
        error: {
          code: 'SELF_SCOPE_VIOLATION',
          message: 'Residents can only modify their own dietary preferences.',
        },
      });
    }

    try {
      const [profile] = await db
        .select()
        .from(residentProfiles)
        .where(
          and(
            eq(residentProfiles.organizationId, orgId),
            eq(residentProfiles.userId, targetResidentUserId),
            inArray(residentProfiles.status, ['active', 'notice_period'])
          )
        )
        .limit(1);

      if (!profile) {
        return res.status(404).json({
          error: {
            code: 'ACTIVE_RESIDENT_REQUIRED',
            message: 'An active or notice-period resident profile is required for dietary settings.',
          },
        });
      }

      if (
        decision.allowedBranchIds !== 'all' &&
        !decision.allowedBranchIds.includes(profile.branchId)
      ) {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Resident belongs to a branch outside your authorized scope.',
          },
        });
      }

      await db
        .insert(residentDietaryPreferences)
        .values({
          organizationId: orgId,
          branchId: profile.branchId,
          residentProfileId: profile.id,
          residentUserId: profile.userId,
          dietaryType: parsed.data.dietaryType,
          allergies: parsed.data.allergies || null,
          specialNotes: parsed.data.specialNotes || null,
          defaultOptIn: parsed.data.defaultOptIn,
          updatedByUserId: req.auth!.user.id,
        })
        .onDuplicateKeyUpdate({
          set: {
            branchId: profile.branchId,
            residentProfileId: profile.id,
            dietaryType: parsed.data.dietaryType,
            allergies: parsed.data.allergies || null,
            specialNotes: parsed.data.specialNotes || null,
            defaultOptIn: parsed.data.defaultOptIn,
            updatedByUserId: req.auth!.user.id,
            updatedAt: new Date(),
          },
        });
      const [saved] = await db
        .select()
        .from(residentDietaryPreferences)
        .where(
          and(
            eq(residentDietaryPreferences.organizationId, orgId),
            eq(residentDietaryPreferences.residentUserId, profile.userId)
          )
        )
        .limit(1);

      await recordAuditEvent({
        organizationId: orgId,
        branchId: profile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.dietary_updated',
        resourceType: 'resident_dietary_preference',
        resourceId: saved.id,
        metadata: {
          residentUserId: profile.userId,
          dietaryType: saved.dietaryType,
          defaultOptIn: saved.defaultOptIn,
          hasAllergies: Boolean(saved.allergies),
        },
        req,
      });

      return res.json({ data: saved });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update dietary preferences.');
    }
  }
);

// ============================================================================
// 4. DAILY MEAL HEADCOUNT (STAFF ONLY) & RESIDENT OPT-IN / SKIP PREFERENCES
// ============================================================================
kitchenRouter.get(
  '/organizations/:orgId/kitchen/headcount',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const mealDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : todayIso();
    if (!isoDateSchema.safeParse(mealDate).success) {
      return res.status(400).json({
        error: { code: 'INVALID_DATE', message: 'date must be formatted as YYYY-MM-DD.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'kitchen:dietary_read',
      resourceType: 'meal_headcount',
    });
    if (!decision) return;

    if (decision.effectiveRole === 'resident') {
      return res.status(403).json({
        error: {
          code: 'ROLE_PERMISSION_DENIED',
          message: 'Residents cannot inspect hostel-wide meal headcounts or peer allergy records.',
        },
      });
    }

    try {
      const residentConds = [
        eq(residentProfiles.organizationId, orgId),
        inArray(residentProfiles.status, ['active', 'notice_period']),
      ];
      if (branchIdParam) {
        residentConds.push(eq(residentProfiles.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: {
              mealDate,
              branchId: branchIdParam,
              totalActiveResidents: 0,
              slots: computeDailyMealHeadcounts({
                mealDate,
                activeResidents: [],
                dietaryPreferences: [],
                optOuts: [],
              }),
              overrides: [],
            },
          });
        }
        residentConds.push(inArray(residentProfiles.branchId, decision.allowedBranchIds));
      }

      const activeResidents = await db
        .select({
          residentUserId: residentProfiles.userId,
          residentName: users.fullName,
          residentCode: residentProfiles.residentCode,
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .where(and(...residentConds));

      const userIds = activeResidents.map((r) => r.residentUserId);
      const activeRooms =
        userIds.length > 0
          ? await db
              .select({
                residentUserId: bedAllocations.residentUserId,
                roomNumber: rooms.roomNumber,
              })
              .from(bedAllocations)
              .innerJoin(rooms, eq(bedAllocations.roomId, rooms.id))
              .where(
                and(
                  eq(bedAllocations.organizationId, orgId),
                  eq(bedAllocations.status, 'active'),
                  inArray(bedAllocations.residentUserId, userIds)
                )
              )
          : [];
      const roomMap = new Map(activeRooms.map((r) => [r.residentUserId, r.roomNumber]));

      const dietaryPrefs =
        userIds.length > 0
          ? await db
              .select({
                residentUserId: residentDietaryPreferences.residentUserId,
                dietaryType: residentDietaryPreferences.dietaryType,
                allergies: residentDietaryPreferences.allergies,
                specialNotes: residentDietaryPreferences.specialNotes,
                defaultOptIn: residentDietaryPreferences.defaultOptIn,
              })
              .from(residentDietaryPreferences)
              .where(
                and(
                  eq(residentDietaryPreferences.organizationId, orgId),
                  inArray(residentDietaryPreferences.residentUserId, userIds)
                )
              )
          : [];

      const optOuts =
        userIds.length > 0
          ? await db
              .select({
                id: mealOptOuts.id,
                residentUserId: mealOptOuts.residentUserId,
                mealDate: mealOptOuts.mealDate,
                mealType: mealOptOuts.mealType,
                decision: mealOptOuts.decision,
                reason: mealOptOuts.reason,
              })
              .from(mealOptOuts)
              .where(
                and(
                  eq(mealOptOuts.organizationId, orgId),
                  eq(mealOptOuts.mealDate, mealDate),
                  inArray(mealOptOuts.residentUserId, userIds)
                )
              )
          : [];

      const slots = computeDailyMealHeadcounts({
        mealDate,
        activeResidents: activeResidents.map((r) => ({
          residentUserId: r.residentUserId,
          residentName: r.residentName,
          residentCode: r.residentCode,
          roomNumber: roomMap.get(r.residentUserId) ?? null,
        })),
        dietaryPreferences: dietaryPrefs,
        optOuts,
      });

      const nameMap = new Map(activeResidents.map((r) => [r.residentUserId, r.residentName]));
      return res.json({
        data: {
          mealDate,
          branchId: branchIdParam,
          totalActiveResidents: activeResidents.length,
          slots,
          overrides: optOuts.map((o) => ({
            ...o,
            residentName: nameMap.get(o.residentUserId) ?? 'Resident',
          })),
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to compute daily meal headcounts.');
    }
  }
);

kitchenRouter.get(
  '/organizations/:orgId/kitchen/meal-preferences',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const mealDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : todayIso();
    if (!isoDateSchema.safeParse(mealDate).success) {
      return res.status(400).json({
        error: { code: 'INVALID_DATE', message: 'date must be formatted as YYYY-MM-DD.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'kitchen:read',
      resourceType: 'meal_opt_out',
    });
    if (!decision) return;

    try {
      const conditions = [
        eq(mealOptOuts.organizationId, orgId),
        eq(mealOptOuts.mealDate, mealDate),
      ];

      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(mealOptOuts.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(mealOptOuts.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: mealOptOuts.id,
          organizationId: mealOptOuts.organizationId,
          branchId: mealOptOuts.branchId,
          residentUserId: mealOptOuts.residentUserId,
          residentName: users.fullName,
          mealDate: mealOptOuts.mealDate,
          mealType: mealOptOuts.mealType,
          decision: mealOptOuts.decision,
          reason: mealOptOuts.reason,
          updatedAt: mealOptOuts.updatedAt,
        })
        .from(mealOptOuts)
        .innerJoin(users, eq(mealOptOuts.residentUserId, users.id))
        .where(and(...conditions))
        .orderBy(asc(mealOptOuts.mealType));

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load meal opt-in preferences.');
    }
  }
);

const upsertMealPrefSchema = z.object({
  residentUserId: z.string().uuid().optional(),
  mealDate: isoDateSchema,
  mealType: z.enum(MEAL_TYPES),
  decision: z.enum(['opted_in', 'skipped']),
  reason: z.string().trim().max(240).optional().nullable(),
});

kitchenRouter.put(
  '/organizations/:orgId/kitchen/meal-preferences',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = upsertMealPrefSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'kitchen:dietary_manage',
      resourceType: 'meal_opt_out',
    });
    if (!decision) return;

    const targetResidentUserId =
      decision.effectiveRole === 'resident'
        ? req.auth!.user.id
        : parsed.data.residentUserId || req.auth!.user.id;

    if (
      decision.effectiveRole === 'resident' &&
      parsed.data.residentUserId &&
      parsed.data.residentUserId !== req.auth!.user.id
    ) {
      return res.status(403).json({
        error: {
          code: 'SELF_SCOPE_VIOLATION',
          message: 'Residents can only set meal preferences for their own account.',
        },
      });
    }

    try {
      const [profile] = await db
        .select()
        .from(residentProfiles)
        .where(
          and(
            eq(residentProfiles.organizationId, orgId),
            eq(residentProfiles.userId, targetResidentUserId),
            inArray(residentProfiles.status, ['active', 'notice_period'])
          )
        )
        .limit(1);

      if (!profile) {
        return res.status(404).json({
          error: {
            code: 'ACTIVE_RESIDENT_REQUIRED',
            message: 'Only active or notice-period residents can record meal attendance choices.',
          },
        });
      }

      if (
        decision.allowedBranchIds !== 'all' &&
        !decision.allowedBranchIds.includes(profile.branchId)
      ) {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Resident belongs to an unassigned branch.',
          },
        });
      }

      await db
        .insert(mealOptOuts)
        .values({
          organizationId: orgId,
          branchId: profile.branchId,
          residentUserId: profile.userId,
          mealDate: parsed.data.mealDate,
          mealType: parsed.data.mealType,
          decision: parsed.data.decision as MealPreferenceDecision,
          reason: parsed.data.reason || null,
        })
        .onDuplicateKeyUpdate({
          set: {
            branchId: profile.branchId,
            decision: parsed.data.decision as MealPreferenceDecision,
            reason: parsed.data.reason || null,
            updatedAt: new Date(),
          },
        });
      const [saved] = await db
        .select()
        .from(mealOptOuts)
        .where(
          and(
            eq(mealOptOuts.organizationId, orgId),
            eq(mealOptOuts.residentUserId, profile.userId),
            eq(mealOptOuts.mealDate, parsed.data.mealDate),
            eq(mealOptOuts.mealType, parsed.data.mealType)
          )
        )
        .limit(1);

      await recordAuditEvent({
        organizationId: orgId,
        branchId: profile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.meal_preference_set',
        resourceType: 'meal_opt_out',
        resourceId: saved.id,
        metadata: {
          residentUserId: profile.userId,
          mealDate: saved.mealDate,
          mealType: saved.mealType,
          decision: saved.decision,
        },
        req,
      });

      return res.json({ data: saved });
    } catch (error) {
      return handleServerError(res, error, 'Failed to save meal preference.');
    }
  }
);

// ============================================================================
// 5. MANUAL KITCHEN STOCK ITEMS & MOVEMENT LEDGER (ZERO AUTO DEDUCTIONS)
// ============================================================================
kitchenRouter.get(
  '/organizations/:orgId/kitchen/stock',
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
      capability: 'kitchen:stock_read',
      resourceType: 'kitchen_stock_item',
    });
    if (!decision) return;

    try {
      const conditions = [eq(kitchenStockItems.organizationId, orgId)];
      if (branchIdParam) {
        conditions.push(eq(kitchenStockItems.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0, lowStockCount: 0 } });
        }
        conditions.push(inArray(kitchenStockItems.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: kitchenStockItems.id,
          organizationId: kitchenStockItems.organizationId,
          branchId: kitchenStockItems.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          itemCode: kitchenStockItems.itemCode,
          name: kitchenStockItems.name,
          category: kitchenStockItems.category,
          unit: kitchenStockItems.unit,
          quantityOnHand: kitchenStockItems.quantityOnHand,
          reorderLevel: kitchenStockItems.reorderLevel,
          lastUnitCost: kitchenStockItems.lastUnitCost,
          currency: kitchenStockItems.currency,
          storageLocation: kitchenStockItems.storageLocation,
          notes: kitchenStockItems.notes,
          updatedAt: kitchenStockItems.updatedAt,
        })
        .from(kitchenStockItems)
        .innerJoin(branches, eq(kitchenStockItems.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(asc(kitchenStockItems.name));

      const enriched = rows.map((row) => {
        const qty = qtyToMillis(row.quantityOnHand) ?? 0n;
        const reorder = qtyToMillis(row.reorderLevel) ?? 0n;
        return {
          ...row,
          isLowStock: qty <= reorder,
        };
      });

      return res.json({
        data: enriched,
        meta: {
          total: enriched.length,
          lowStockCount: enriched.filter((r) => r.isLowStock).length,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load kitchen stock items.');
    }
  }
);

const createStockItemSchema = z.object({
  branchId: z.string().uuid(),
  itemCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,24}$/, 'Item code must be 2-24 uppercase alphanumeric characters.')
    .optional(),
  name: z.string().trim().min(2).max(120),
  category: z.enum(STOCK_CATEGORIES).default('other'),
  unit: z.string().trim().min(1).max(24).default('kg'),
  initialQuantity: z.union([z.string(), z.number()]).default('0.000'),
  reorderLevel: z.union([z.string(), z.number()]).default('5.000'),
  lastUnitCost: z.union([z.string(), z.number()]).default('0.00'),
  storageLocation: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

kitchenRouter.post(
  '/organizations/:orgId/kitchen/stock',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createStockItemSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'kitchen:stock_manage',
      resourceType: 'kitchen_stock_item',
    });
    if (!decision) return;

    const initialMillis = qtyToMillis(parsed.data.initialQuantity);
    const reorderMillis = qtyToMillis(parsed.data.reorderLevel);
    if (initialMillis === null || reorderMillis === null) {
      return res.status(400).json({
        error: {
          code: 'INVALID_QUANTITY',
          message: 'Initial quantity and reorder level must be non-negative numbers (up to 3 decimals).',
        },
      });
    }

    const rawCost = String(parsed.data.lastUnitCost).trim();
    let normalizedCost = '0.00';
    if (rawCost !== '0' && rawCost !== '0.00' && rawCost !== '') {
      const costCents = positiveMoneyToCents(rawCost);
      if (costCents === null) {
        return res.status(400).json({
          error: {
            code: 'INVALID_COST',
            message: 'Last unit cost must be a valid decimal amount.',
          },
        });
      }
      normalizedCost = centsToMoney(costCents);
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

      const itemCode =
        parsed.data.itemCode ||
        `KS-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

      const created = await db.transaction(async (tx) => {
        const item = await insertOneAndFetch(tx, kitchenStockItems, {
          organizationId: orgId,
          branchId: branch.id,
          itemCode,
          name: parsed.data.name,
          category: parsed.data.category,
          unit: parsed.data.unit,
          quantityOnHand: millisToQty(initialMillis),
          reorderLevel: millisToQty(reorderMillis),
          lastUnitCost: normalizedCost,
          storageLocation: parsed.data.storageLocation || null,
          notes: parsed.data.notes || null,
        });

        if (initialMillis > 0n) {
          await tx.insert(kitchenStockMovements).values({
            organizationId: orgId,
            branchId: branch.id,
            stockItemId: item.id,
            movementType: 'restock_in',
            quantityDelta: millisToQty(initialMillis),
            balanceAfter: millisToQty(initialMillis),
            unitCost: normalizedCost !== '0.00' ? normalizedCost : null,
            reason: 'Initial opening stock balance',
            recordedByUserId: req.auth!.user.id,
            recordedByEmail: req.auth!.user.email,
          });
        }

        return item;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branch.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'kitchen.stock_item_created',
        resourceType: 'kitchen_stock_item',
        resourceId: created.id,
        metadata: {
          itemCode: created.itemCode,
          name: created.name,
          initialQuantity: created.quantityOnHand,
          unit: created.unit,
        },
        req,
      });

      return res.status(201).json({
        data: {
          ...created,
          isLowStock: initialMillis <= reorderMillis,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to register kitchen stock item.');
    }
  }
);

const adjustStockSchema = z.object({
  movementType: z.enum(MANUAL_MOVEMENT_TYPES),
  quantity: z.union([z.string(), z.number()]),
  unitCost: z.union([z.string(), z.number()]).optional().nullable(),
  reason: z.string().trim().min(3).max(300),
});

kitchenRouter.post(
  '/kitchen/stock/:itemId/adjust',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const itemId = parseUuid(req.params.itemId, 'itemId', res);
    if (!itemId) return;

    const parsed = adjustStockSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    let normalizedUnitCost: string | null = null;
    if (
      parsed.data.unitCost !== undefined &&
      parsed.data.unitCost !== null &&
      String(parsed.data.unitCost).trim() !== ''
    ) {
      const costCents = positiveMoneyToCents(parsed.data.unitCost);
      if (costCents === null) {
        return res.status(400).json({
          error: {
            code: 'INVALID_COST',
            message: 'Unit cost must be greater than zero.',
          },
        });
      }
      normalizedUnitCost = centsToMoney(costCents);
    }

    try {
      const [precheck] = await db
        .select({
          id: kitchenStockItems.id,
          organizationId: kitchenStockItems.organizationId,
          branchId: kitchenStockItems.branchId,
        })
        .from(kitchenStockItems)
        .where(eq(kitchenStockItems.id, itemId))
        .limit(1);

      if (!precheck) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Kitchen stock item not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: precheck.organizationId,
        branchId: precheck.branchId,
        capability: 'kitchen:stock_manage',
        resourceType: 'kitchen_stock_item',
        resourceId: precheck.id,
      });
      if (!decision) return;

      const txResult = await db.transaction(async (tx) => {
        const [lockedItem] = await tx
          .select()
          .from(kitchenStockItems)
          .where(eq(kitchenStockItems.id, itemId))
          .for('update');

        if (!lockedItem) {
          return { ok: false as const, status: 404, code: 'NOT_FOUND', message: 'Stock item not found.' };
        }

        const movement = applyManualStockMovement({
          currentQuantity: lockedItem.quantityOnHand,
          reorderLevel: lockedItem.reorderLevel,
          movementType: parsed.data.movementType,
          quantity: parsed.data.quantity,
          reason: parsed.data.reason,
        });

        if (!movement.valid) {
          return {
            ok: false as const,
            status: 409,
            code: movement.code,
            message: movement.message,
          };
        }

        const updatedItem = (await updateOneAndFetch(tx, kitchenStockItems, lockedItem.id, {
          quantityOnHand: movement.balanceAfter,
          ...(normalizedUnitCost ? { lastUnitCost: normalizedUnitCost } : {}),
          updatedAt: new Date(),
        }))!;

        const movementRow = await insertOneAndFetch(tx, kitchenStockMovements, {
          organizationId: lockedItem.organizationId,
          branchId: lockedItem.branchId,
          stockItemId: lockedItem.id,
          movementType: parsed.data.movementType,
          quantityDelta: movement.quantityDelta,
          balanceAfter: movement.balanceAfter,
          unitCost: normalizedUnitCost,
          reason: parsed.data.reason.trim(),
          recordedByUserId: req.auth!.user.id,
          recordedByEmail: req.auth!.user.email,
        });

        if (movement.crossedIntoLowStock) {
          await notifyKitchenAndManagers(tx, {
            organizationId: lockedItem.organizationId,
            branchId: lockedItem.branchId,
            senderUserId: req.auth!.user.id,
            title: `Low kitchen stock: ${lockedItem.name}`,
            message: `${lockedItem.name} (${lockedItem.itemCode}) dropped to ${movement.balanceAfter} ${lockedItem.unit} (reorder threshold ${lockedItem.reorderLevel} ${lockedItem.unit}).`,
            priority: 'high',
          });
        }

        return {
          ok: true as const,
          item: { ...updatedItem, isLowStock: movement.isLowStock },
          movement: movementRow,
        };
      });

      if (!txResult.ok) {
        return res.status(txResult.status).json({
          error: { code: txResult.code, message: txResult.message },
        });
      }

      await recordAuditEvent({
        organizationId: precheck.organizationId,
        branchId: precheck.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: `kitchen.stock_${parsed.data.movementType}`,
        resourceType: 'kitchen_stock_movement',
        resourceId: txResult.movement.id,
        metadata: {
          stockItemId: precheck.id,
          quantityDelta: txResult.movement.quantityDelta,
          balanceAfter: txResult.movement.balanceAfter,
          reason: txResult.movement.reason,
        },
        req,
      });

      return res.status(201).json({ data: txResult });
    } catch (error) {
      return handleServerError(res, error, 'Failed to record manual kitchen stock movement.');
    }
  }
);

kitchenRouter.get(
  '/organizations/:orgId/kitchen/stock-movements',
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
      capability: 'kitchen:stock_read',
      resourceType: 'kitchen_stock_movement',
    });
    if (!decision) return;

    try {
      const conditions = [eq(kitchenStockMovements.organizationId, orgId)];
      if (branchIdParam) {
        conditions.push(eq(kitchenStockMovements.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(kitchenStockMovements.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: kitchenStockMovements.id,
          organizationId: kitchenStockMovements.organizationId,
          branchId: kitchenStockMovements.branchId,
          branchName: branches.name,
          stockItemId: kitchenStockMovements.stockItemId,
          itemCode: kitchenStockItems.itemCode,
          itemName: kitchenStockItems.name,
          unit: kitchenStockItems.unit,
          movementType: kitchenStockMovements.movementType,
          quantityDelta: kitchenStockMovements.quantityDelta,
          balanceAfter: kitchenStockMovements.balanceAfter,
          unitCost: kitchenStockMovements.unitCost,
          reason: kitchenStockMovements.reason,
          recordedByEmail: kitchenStockMovements.recordedByEmail,
          createdAt: kitchenStockMovements.createdAt,
        })
        .from(kitchenStockMovements)
        .innerJoin(kitchenStockItems, eq(kitchenStockMovements.stockItemId, kitchenStockItems.id))
        .innerJoin(branches, eq(kitchenStockMovements.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(kitchenStockMovements.createdAt))
        .limit(120);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load kitchen stock movements.');
    }
  }
);

export default kitchenRouter;
