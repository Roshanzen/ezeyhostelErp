import express, { type Response } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  accommodationCategories,
  bedAllocations,
  beds,
  branches,
  buildings,
  floors,
  membershipBranchScopes,
  organizationMemberships,
  propertyInventoryItems,
  rooms,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import {
  normalizeDecimalMoney,
  resolveEffectiveMonthlyRent,
  validateBedAllocationEligibility,
  validateBedCreationCapacity,
  validateRoomCapacityResize,
} from './hostelRules.ts';
import { createRateLimiter } from './rateLimit.ts';

const hostelRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 90,
  keyPrefix: 'hostel_write',
});

const uuidSchema = z.string().uuid();

const decimalMoneySchema = z
  .union([z.string(), z.number()])
  .transform((val) => normalizeDecimalMoney(val))
  .refine((val): val is string => val !== null, {
    message: 'Amount must be a non-negative decimal with at most 2 decimal places.',
  });

function parseUuid(value: unknown, label: string, res: Response): string | null {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    res.status(400).json({
      error: { code: 'INVALID_IDENTIFIER', message: `Invalid ${label} format.` },
    });
    return null;
  }
  return parsed.data;
}

function sendValidationError(res: Response, error: z.ZodError) {
  return res.status(400).json({
    error: {
      code: 'VALIDATION_ERROR',
      message: 'One or more fields failed validation.',
      details: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    },
  });
}

function handleHostelError(res: Response, error: unknown, fallback: string) {
  console.error(fallback, error);
  const pgCode =
    (error as { code?: string; cause?: { code?: string } })?.code ||
    (error as { cause?: { code?: string } })?.cause?.code;
  if (pgCode === '23505') {
    return res.status(409).json({
      error: {
        code: 'DUPLICATE_CONFLICT',
        message: 'A duplicate record or concurrent lock conflict occurred.',
      },
    });
  }
  return res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: fallback },
  });
}

// ============================================================================
// ACCOMMODATION CATEGORIES & PRICING CONFIGURATION
// ============================================================================
hostelRouter.get('/organizations/:orgId/categories', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'property:read',
    resourceType: 'accommodation_category',
  });
  if (!decision) return;

  try {
    const rows = await db
      .select({
        id: accommodationCategories.id,
        organizationId: accommodationCategories.organizationId,
        branchId: accommodationCategories.branchId,
        branchName: branches.name,
        name: accommodationCategories.name,
        code: accommodationCategories.code,
        defaultCapacity: accommodationCategories.defaultCapacity,
        monthlyRent: accommodationCategories.monthlyRent,
        securityDeposit: accommodationCategories.securityDeposit,
        admissionFee: accommodationCategories.admissionFee,
        currency: accommodationCategories.currency,
        amenities: accommodationCategories.amenities,
        isActive: accommodationCategories.isActive,
        createdAt: accommodationCategories.createdAt,
      })
      .from(accommodationCategories)
      .leftJoin(branches, eq(accommodationCategories.branchId, branches.id))
      .where(eq(accommodationCategories.organizationId, orgId))
      .orderBy(asc(accommodationCategories.name));

    const filtered =
      decision.allowedBranchIds === 'all'
        ? rows
        : rows.filter(
            (r) => r.branchId === null || decision.allowedBranchIds.includes(r.branchId)
          );

    return res.json({ data: filtered, meta: { total: filtered.length } });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to load accommodation categories.');
  }
});

const createCategorySchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  name: z.string().trim().min(2).max(100),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,24}$/, 'Code must be 2-24 uppercase alphanumeric characters.'),
  defaultCapacity: z.number().int().min(1).max(24).default(1),
  monthlyRent: decimalMoneySchema,
  securityDeposit: decimalMoneySchema.default('0.00'),
  admissionFee: decimalMoneySchema.default('0.00'),
  currency: z.string().trim().toUpperCase().min(3).max(6).default('NPR'),
  amenities: z.array(z.string().trim().min(1).max(48)).max(20).default([]),
});

hostelRouter.post(
  '/organizations/:orgId/categories',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createCategorySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId ?? null,
      capability: 'property:manage',
      resourceType: 'accommodation_category',
    });
    if (!decision) return;

    try {
      if (parsed.data.branchId) {
        const [branchMatch] = await db
          .select({ id: branches.id })
          .from(branches)
          .where(
            and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId))
          )
          .limit(1);
        if (!branchMatch) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'Selected branch does not belong to this organization.',
            },
          });
        }
      }

      const [created] = await db
        .insert(accommodationCategories)
        .values({
          organizationId: orgId,
          branchId: parsed.data.branchId ?? null,
          name: parsed.data.name,
          code: parsed.data.code,
          defaultCapacity: parsed.data.defaultCapacity,
          monthlyRent: parsed.data.monthlyRent,
          securityDeposit: parsed.data.securityDeposit,
          admissionFee: parsed.data.admissionFee,
          currency: parsed.data.currency,
          amenities: parsed.data.amenities,
          createdByUserId: req.auth!.user.id,
        })
        .returning();

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId ?? null,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'category.create',
        resourceType: 'accommodation_category',
        resourceId: created.id,
        metadata: { code: created.code, monthlyRent: created.monthlyRent, currency: created.currency },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to create accommodation category.');
    }
  }
);

const updateCategorySchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  defaultCapacity: z.number().int().min(1).max(24).optional(),
  monthlyRent: decimalMoneySchema.optional(),
  securityDeposit: decimalMoneySchema.optional(),
  admissionFee: decimalMoneySchema.optional(),
  amenities: z.array(z.string().trim().min(1).max(48)).max(20).optional(),
  isActive: z.boolean().optional(),
});

hostelRouter.patch(
  '/categories/:categoryId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const categoryId = parseUuid(req.params.categoryId, 'categoryId', res);
    if (!categoryId) return;

    const parsed = updateCategorySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(accommodationCategories)
        .where(eq(accommodationCategories.id, categoryId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Accommodation category not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'property:manage',
        resourceType: 'accommodation_category',
        resourceId: existing.id,
      });
      if (!decision) return;

      const [updated] = await db
        .update(accommodationCategories)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(accommodationCategories.id, categoryId))
        .returning();

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'category.update',
        resourceType: 'accommodation_category',
        resourceId: existing.id,
        metadata: parsed.data,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to update accommodation category.');
    }
  }
);

// ============================================================================
// BUILDINGS & FLOORS
// ============================================================================
hostelRouter.get('/organizations/:orgId/buildings', async (req: AuthenticatedRequest, res) => {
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
    capability: 'property:read',
    resourceType: 'building',
  });
  if (!decision) return;

  try {
    const conditions = [eq(buildings.organizationId, orgId)];
    if (branchIdParam) {
      conditions.push(eq(buildings.branchId, branchIdParam));
    } else if (decision.allowedBranchIds !== 'all') {
      if (decision.allowedBranchIds.length === 0) {
        return res.json({ data: [], meta: { total: 0 } });
      }
      conditions.push(inArray(buildings.branchId, decision.allowedBranchIds));
    }

    const buildingRows = await db
      .select({
        id: buildings.id,
        organizationId: buildings.organizationId,
        branchId: buildings.branchId,
        branchName: branches.name,
        branchCode: branches.code,
        name: buildings.name,
        code: buildings.code,
        genderPolicy: buildings.genderPolicy,
        totalFloors: buildings.totalFloors,
        addressNotes: buildings.addressNotes,
        status: buildings.status,
        createdAt: buildings.createdAt,
      })
      .from(buildings)
      .innerJoin(branches, eq(buildings.branchId, branches.id))
      .where(and(...conditions))
      .orderBy(asc(branches.name), asc(buildings.name));

    if (buildingRows.length === 0) {
      return res.json({ data: [], meta: { total: 0 } });
    }

    const buildingIds = buildingRows.map((b) => b.id);
    const [floorRows, roomRows, bedRows] = await Promise.all([
      db
        .select()
        .from(floors)
        .where(inArray(floors.buildingId, buildingIds))
        .orderBy(asc(floors.floorNumber)),
      db
        .select({
          id: rooms.id,
          buildingId: rooms.buildingId,
          floorId: rooms.floorId,
          capacity: rooms.capacity,
        })
        .from(rooms)
        .where(inArray(rooms.buildingId, buildingIds)),
      db
        .select({
          id: beds.id,
          roomId: beds.roomId,
          status: beds.status,
        })
        .from(beds)
        .where(eq(beds.organizationId, orgId)),
    ]);

    const roomBuildingMap = new Map(roomRows.map((r) => [r.id, r.buildingId]));
    const floorsByBuilding = new Map<string, typeof floorRows>();
    for (const fl of floorRows) {
      const list = floorsByBuilding.get(fl.buildingId) ?? [];
      list.push(fl);
      floorsByBuilding.set(fl.buildingId, list);
    }

    const roomCountByBuilding = new Map<string, number>();
    for (const r of roomRows) {
      roomCountByBuilding.set(r.buildingId, (roomCountByBuilding.get(r.buildingId) ?? 0) + 1);
    }

    const bedStatsByBuilding = new Map<
      string,
      { total: number; available: number; occupied: number }
    >();
    for (const b of bedRows) {
      const bId = roomBuildingMap.get(b.roomId);
      if (!bId) continue;
      const stats = bedStatsByBuilding.get(bId) ?? { total: 0, available: 0, occupied: 0 };
      stats.total += 1;
      if (b.status === 'available') stats.available += 1;
      if (b.status === 'occupied') stats.occupied += 1;
      bedStatsByBuilding.set(bId, stats);
    }

    const hydrated = buildingRows.map((b) => {
      const bedStats = bedStatsByBuilding.get(b.id) ?? { total: 0, available: 0, occupied: 0 };
      return {
        ...b,
        floors: floorsByBuilding.get(b.id) ?? [],
        roomCount: roomCountByBuilding.get(b.id) ?? 0,
        totalBeds: bedStats.total,
        availableBeds: bedStats.available,
        occupiedBeds: bedStats.occupied,
      };
    });

    return res.json({ data: hydrated, meta: { total: hydrated.length } });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to load buildings.');
  }
});

const createBuildingSchema = z.object({
  branchId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,24}$/, 'Building code must be 2-24 uppercase alphanumeric characters.'),
  genderPolicy: z.enum(['mixed', 'male_only', 'female_only']).default('mixed'),
  totalFloors: z.number().int().min(1).max(30).default(3),
  addressNotes: z.string().trim().max(240).optional().nullable(),
  autoCreateFloors: z.boolean().default(true),
});

hostelRouter.post(
  '/organizations/:orgId/buildings',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createBuildingSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'property:manage',
      resourceType: 'building',
    });
    if (!decision) return;

    try {
      const [branchMatch] = await db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId))
        )
        .limit(1);
      if (!branchMatch) {
        return res.status(400).json({
          error: {
            code: 'INVALID_BRANCH_SCOPE',
            message: 'Branch does not belong to this organization.',
          },
        });
      }

      const created = await db.transaction(async (tx) => {
        const [building] = await tx
          .insert(buildings)
          .values({
            organizationId: orgId,
            branchId: parsed.data.branchId,
            name: parsed.data.name,
            code: parsed.data.code,
            genderPolicy: parsed.data.genderPolicy,
            totalFloors: parsed.data.totalFloors,
            addressNotes: parsed.data.addressNotes || null,
            createdByUserId: req.auth!.user.id,
          })
          .returning();

        if (parsed.data.autoCreateFloors) {
          const floorSeeds = Array.from({ length: parsed.data.totalFloors }, (_, idx) => ({
            organizationId: orgId,
            branchId: parsed.data.branchId,
            buildingId: building.id,
            floorNumber: idx,
            label: idx === 0 ? 'Ground Floor' : `Floor ${idx}`,
          }));
          await tx.insert(floors).values(floorSeeds);
        }

        return building;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'building.create',
        resourceType: 'building',
        resourceId: created.id,
        metadata: { code: created.code, totalFloors: created.totalFloors },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to create building.');
    }
  }
);

const updateBuildingSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  genderPolicy: z.enum(['mixed', 'male_only', 'female_only']).optional(),
  status: z.enum(['active', 'maintenance', 'archived']).optional(),
  addressNotes: z.string().trim().max(240).nullable().optional(),
});

hostelRouter.patch(
  '/buildings/:buildingId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const buildingId = parseUuid(req.params.buildingId, 'buildingId', res);
    if (!buildingId) return;

    const parsed = updateBuildingSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(buildings)
        .where(eq(buildings.id, buildingId))
        .limit(1);
      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Building not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'property:manage',
        resourceType: 'building',
        resourceId: existing.id,
      });
      if (!decision) return;

      const [updated] = await db
        .update(buildings)
        .set({ ...parsed.data, updatedAt: new Date() })
        .where(eq(buildings.id, buildingId))
        .returning();

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'building.update',
        resourceType: 'building',
        resourceId: existing.id,
        metadata: parsed.data,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to update building.');
    }
  }
);

const createFloorSchema = z.object({
  floorNumber: z.number().int().min(-2).max(50),
  label: z.string().trim().min(1).max(60),
});

hostelRouter.post(
  '/buildings/:buildingId/floors',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const buildingId = parseUuid(req.params.buildingId, 'buildingId', res);
    if (!buildingId) return;

    const parsed = createFloorSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [building] = await db
        .select()
        .from(buildings)
        .where(eq(buildings.id, buildingId))
        .limit(1);
      if (!building) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Building not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: building.organizationId,
        branchId: building.branchId,
        capability: 'property:manage',
        resourceType: 'floor',
        resourceId: building.id,
      });
      if (!decision) return;

      const [created] = await db
        .insert(floors)
        .values({
          organizationId: building.organizationId,
          branchId: building.branchId,
          buildingId: building.id,
          floorNumber: parsed.data.floorNumber,
          label: parsed.data.label,
        })
        .returning();

      await recordAuditEvent({
        organizationId: building.organizationId,
        branchId: building.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'floor.create',
        resourceType: 'floor',
        resourceId: created.id,
        metadata: { buildingCode: building.code, floorNumber: created.floorNumber },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to add floor.');
    }
  }
);

// ============================================================================
// ROOMS, BEDS & TRANSACTION-SAFE BED ALLOCATION
// ============================================================================
hostelRouter.get('/organizations/:orgId/rooms', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const branchIdParam =
    typeof req.query.branchId === 'string' && req.query.branchId.trim()
      ? parseUuid(req.query.branchId, 'branchId', res)
      : null;
  if (req.query.branchId && !branchIdParam) return;

  const buildingIdParam =
    typeof req.query.buildingId === 'string' && req.query.buildingId.trim()
      ? parseUuid(req.query.buildingId, 'buildingId', res)
      : null;
  if (req.query.buildingId && !buildingIdParam) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    branchId: branchIdParam,
    capability: 'property:read',
    resourceType: 'room',
  });
  if (!decision) return;

  try {
    const conditions = [eq(rooms.organizationId, orgId)];
    if (branchIdParam) {
      conditions.push(eq(rooms.branchId, branchIdParam));
    } else if (decision.allowedBranchIds !== 'all') {
      if (decision.allowedBranchIds.length === 0) {
        return res.json({ data: [], meta: { total: 0 } });
      }
      conditions.push(inArray(rooms.branchId, decision.allowedBranchIds));
    }
    if (buildingIdParam) {
      conditions.push(eq(rooms.buildingId, buildingIdParam));
    }

    const roomRows = await db
      .select({
        id: rooms.id,
        organizationId: rooms.organizationId,
        branchId: rooms.branchId,
        branchName: branches.name,
        branchCode: branches.code,
        buildingId: rooms.buildingId,
        buildingName: buildings.name,
        buildingCode: buildings.code,
        buildingStatus: buildings.status,
        floorId: rooms.floorId,
        floorLabel: floors.label,
        floorNumber: floors.floorNumber,
        categoryId: rooms.categoryId,
        categoryName: accommodationCategories.name,
        categoryRent: accommodationCategories.monthlyRent,
        currency: accommodationCategories.currency,
        roomNumber: rooms.roomNumber,
        capacity: rooms.capacity,
        monthlyRentOverride: rooms.monthlyRentOverride,
        status: rooms.status,
        notes: rooms.notes,
        createdAt: rooms.createdAt,
      })
      .from(rooms)
      .innerJoin(branches, eq(rooms.branchId, branches.id))
      .innerJoin(buildings, eq(rooms.buildingId, buildings.id))
      .innerJoin(floors, eq(rooms.floorId, floors.id))
      .innerJoin(accommodationCategories, eq(rooms.categoryId, accommodationCategories.id))
      .where(and(...conditions))
      .orderBy(asc(buildings.name), asc(floors.floorNumber), asc(rooms.roomNumber));

    if (roomRows.length === 0) {
      return res.json({ data: [], meta: { total: 0 } });
    }

    const roomIds = roomRows.map((r) => r.id);
    const bedRows = await db
      .select({
        id: beds.id,
        roomId: beds.roomId,
        bedCode: beds.bedCode,
        monthlyRentOverride: beds.monthlyRentOverride,
        status: beds.status,
        currentOccupantUserId: beds.currentOccupantUserId,
        occupantName: users.fullName,
        occupantEmail: users.email,
        occupiedAt: beds.occupiedAt,
        notes: beds.notes,
      })
      .from(beds)
      .leftJoin(users, eq(beds.currentOccupantUserId, users.id))
      .where(inArray(beds.roomId, roomIds))
      .orderBy(asc(beds.bedCode));

    const canViewOccupants =
      decision.effectiveRole === 'platform_super_admin' ||
      decision.effectiveRole === 'organization_owner' ||
      decision.effectiveRole === 'manager' ||
      decision.effectiveRole === 'warden';

    const bedsByRoom = new Map<string, Array<Record<string, unknown>>>();
    for (const room of roomRows) {
      bedsByRoom.set(room.id, []);
    }

    const roomRentLookup = new Map(
      roomRows.map((r) => [r.id, { roomOverride: r.monthlyRentOverride, categoryRent: r.categoryRent }])
    );

    for (const b of bedRows) {
      const rentInfo = roomRentLookup.get(b.roomId)!;
      const isSelf = b.currentOccupantUserId === req.auth!.user.id;
      const list = bedsByRoom.get(b.roomId) ?? [];
      list.push({
        id: b.id,
        roomId: b.roomId,
        bedCode: b.bedCode,
        status: b.status,
        monthlyRentOverride: b.monthlyRentOverride,
        effectiveMonthlyRent: resolveEffectiveMonthlyRent(
          b.monthlyRentOverride,
          rentInfo.roomOverride,
          rentInfo.categoryRent
        ),
        currentOccupantUserId: canViewOccupants || isSelf ? b.currentOccupantUserId : null,
        occupantName: canViewOccupants || isSelf ? b.occupantName : null,
        occupantEmail: canViewOccupants ? b.occupantEmail : null,
        occupiedAt: b.occupiedAt,
        notes: b.notes,
      });
      bedsByRoom.set(b.roomId, list);
    }

    const hydrated = roomRows.map((room) => {
      const roomBeds = bedsByRoom.get(room.id) ?? [];
      const availableBeds = roomBeds.filter((b) => b.status === 'available').length;
      const occupiedBeds = roomBeds.filter((b) => b.status === 'occupied').length;
      return {
        ...room,
        effectiveMonthlyRent: resolveEffectiveMonthlyRent(
          null,
          room.monthlyRentOverride,
          room.categoryRent
        ),
        bedCount: roomBeds.length,
        availableBeds,
        occupiedBeds,
        beds: roomBeds,
      };
    });

    return res.json({ data: hydrated, meta: { total: hydrated.length } });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to load rooms and beds.');
  }
});

const createRoomSchema = z.object({
  branchId: z.string().uuid(),
  buildingId: z.string().uuid(),
  floorId: z.string().uuid(),
  categoryId: z.string().uuid(),
  roomNumber: z.string().trim().min(1).max(24),
  capacity: z.number().int().min(1).max(24),
  monthlyRentOverride: decimalMoneySchema.optional().nullable(),
  notes: z.string().trim().max(240).optional().nullable(),
  autoGenerateBeds: z.boolean().default(true),
});

hostelRouter.post(
  '/organizations/:orgId/rooms',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'property:manage',
      resourceType: 'room',
    });
    if (!decision) return;

    try {
      // Strictly verify entire parent hierarchy belongs to this orgId and branchId
      const [floorMatch] = await db
        .select({
          id: floors.id,
          buildingId: floors.buildingId,
          branchId: floors.branchId,
          organizationId: floors.organizationId,
        })
        .from(floors)
        .where(
          and(
            eq(floors.id, parsed.data.floorId),
            eq(floors.buildingId, parsed.data.buildingId),
            eq(floors.branchId, parsed.data.branchId),
            eq(floors.organizationId, orgId)
          )
        )
        .limit(1);

      if (!floorMatch) {
        return res.status(400).json({
          error: {
            code: 'INVALID_HIERARCHY',
            message: 'Selected floor, building, and branch hierarchy do not match.',
          },
        });
      }

      const [categoryMatch] = await db
        .select({ id: accommodationCategories.id })
        .from(accommodationCategories)
        .where(
          and(
            eq(accommodationCategories.id, parsed.data.categoryId),
            eq(accommodationCategories.organizationId, orgId)
          )
        )
        .limit(1);

      if (!categoryMatch) {
        return res.status(400).json({
          error: {
            code: 'INVALID_CATEGORY',
            message: 'Accommodation category does not belong to this organization.',
          },
        });
      }

      const created = await db.transaction(async (tx) => {
        const [room] = await tx
          .insert(rooms)
          .values({
            organizationId: orgId,
            branchId: parsed.data.branchId,
            buildingId: parsed.data.buildingId,
            floorId: parsed.data.floorId,
            categoryId: parsed.data.categoryId,
            roomNumber: parsed.data.roomNumber,
            capacity: parsed.data.capacity,
            monthlyRentOverride: parsed.data.monthlyRentOverride ?? null,
            notes: parsed.data.notes || null,
            createdByUserId: req.auth!.user.id,
          })
          .returning();

        if (parsed.data.autoGenerateBeds) {
          const bedValues = Array.from({ length: parsed.data.capacity }, (_, idx) => ({
            organizationId: orgId,
            branchId: parsed.data.branchId,
            roomId: room.id,
            bedCode: `B${idx + 1}`,
          }));
          await tx.insert(beds).values(bedValues);
        }

        return room;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'room.create',
        resourceType: 'room',
        resourceId: created.id,
        metadata: {
          roomNumber: created.roomNumber,
          capacity: created.capacity,
          autoGenerateBeds: parsed.data.autoGenerateBeds,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to create room.');
    }
  }
);

const updateRoomSchema = z.object({
  capacity: z.number().int().min(1).max(24).optional(),
  monthlyRentOverride: decimalMoneySchema.nullable().optional(),
  status: z.enum(['active', 'maintenance', 'inactive']).optional(),
  notes: z.string().trim().max(240).nullable().optional(),
});

hostelRouter.patch('/rooms/:roomId', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const roomId = parseUuid(req.params.roomId, 'roomId', res);
  if (!roomId) return;

  const parsed = updateRoomSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  try {
    const [existing] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Room not found.' } });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      capability: 'property:manage',
      resourceType: 'room',
      resourceId: existing.id,
    });
    if (!decision) return;

    if (parsed.data.capacity !== undefined) {
      const existingBeds = await db
        .select({ id: beds.id })
        .from(beds)
        .where(eq(beds.roomId, roomId));
      const resizeCheck = validateRoomCapacityResize(existingBeds.length, parsed.data.capacity);
      if (!resizeCheck.valid) {
        return res.status(409).json({
          error: {
            code: resizeCheck.code ?? 'CAPACITY_BELOW_EXISTING_BEDS',
            message: resizeCheck.message ?? 'Cannot reduce room capacity below existing bed count.',
          },
        });
      }
    }

    const [updated] = await db
      .update(rooms)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(rooms.id, roomId))
      .returning();

    await recordAuditEvent({
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'room.update',
      resourceType: 'room',
      resourceId: existing.id,
      metadata: parsed.data,
      req,
    });

    return res.json({ data: updated });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to update room.');
  }
});

const createBedSchema = z.object({
  bedCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{1,16}$/, 'Bed code must be 1-16 uppercase alphanumeric characters.'),
  monthlyRentOverride: decimalMoneySchema.optional().nullable(),
  notes: z.string().trim().max(200).optional().nullable(),
});

hostelRouter.post(
  '/rooms/:roomId/beds',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const roomId = parseUuid(req.params.roomId, 'roomId', res);
    if (!roomId) return;

    const parsed = createBedSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [roomCheck] = await db.select().from(rooms).where(eq(rooms.id, roomId)).limit(1);
      if (!roomCheck) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Room not found.' } });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: roomCheck.organizationId,
        branchId: roomCheck.branchId,
        capability: 'property:manage',
        resourceType: 'bed',
        resourceId: roomCheck.id,
      });
      if (!decision) return;

      const created = await db.transaction(async (tx) => {
        // Lock room row so concurrent bed creations cannot surpass room.capacity
        const [lockedRoom] = await tx
          .select()
          .from(rooms)
          .where(eq(rooms.id, roomId))
          .for('update');

        const existingBeds = await tx
          .select({ id: beds.id })
          .from(beds)
          .where(eq(beds.roomId, roomId));

        const capCheck = validateBedCreationCapacity(
          lockedRoom.capacity,
          existingBeds.length,
          1
        );
        if (!capCheck.valid) {
          throw Object.assign(new Error(capCheck.message), {
            httpStatus: 409,
            code: capCheck.code,
          });
        }

        const [bed] = await tx
          .insert(beds)
          .values({
            organizationId: lockedRoom.organizationId,
            branchId: lockedRoom.branchId,
            roomId: lockedRoom.id,
            bedCode: parsed.data.bedCode,
            monthlyRentOverride: parsed.data.monthlyRentOverride ?? null,
            notes: parsed.data.notes || null,
          })
          .returning();
        return bed;
      });

      await recordAuditEvent({
        organizationId: roomCheck.organizationId,
        branchId: roomCheck.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'bed.create',
        resourceType: 'bed',
        resourceId: created.id,
        metadata: { roomNumber: roomCheck.roomNumber, bedCode: created.bedCode },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error: unknown) {
      const custom = error as { httpStatus?: number; code?: string; message?: string };
      if (custom?.httpStatus) {
        return res.status(custom.httpStatus).json({
          error: { code: custom.code || 'CONFLICT', message: custom.message },
        });
      }
      return handleHostelError(res, error, 'Failed to add bed.');
    }
  }
);

const updateBedSchema = z.object({
  status: z.enum(['available', 'reserved', 'maintenance', 'out_of_service']).optional(),
  monthlyRentOverride: decimalMoneySchema.nullable().optional(),
  notes: z.string().trim().max(200).nullable().optional(),
});

hostelRouter.patch('/beds/:bedId', writeLimiter, async (req: AuthenticatedRequest, res) => {
  const bedId = parseUuid(req.params.bedId, 'bedId', res);
  if (!bedId) return;

  const parsed = updateBedSchema.safeParse(req.body);
  if (!parsed.success) return sendValidationError(res, parsed.error);

  try {
    const [existing] = await db.select().from(beds).where(eq(beds.id, bedId)).limit(1);
    if (!existing) {
      return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Bed not found.' } });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      capability: 'property:manage',
      resourceType: 'bed',
      resourceId: existing.id,
    });
    if (!decision) return;

    if (existing.status === 'occupied' && parsed.data.status) {
      return res.status(409).json({
        error: {
          code: 'BED_CURRENTLY_OCCUPIED',
          message: 'Occupied beds must be released through the bed release workflow before changing status.',
        },
      });
    }

    const [updated] = await db
      .update(beds)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(beds.id, bedId))
      .returning();

    await recordAuditEvent({
      organizationId: existing.organizationId,
      branchId: existing.branchId,
      actorUserId: req.auth!.user.id,
      actorEmail: req.auth!.user.email,
      actorRole: decision.effectiveRole!,
      action: 'bed.update',
      resourceType: 'bed',
      resourceId: existing.id,
      metadata: parsed.data,
      req,
    });

    return res.json({ data: updated });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to update bed.');
  }
});

// ============================================================================
// TRANSACTION-SAFE BED ALLOCATION & RELEASE (ROW LOCK + UNIQUE DB LOCKS)
// ============================================================================
const allocateBedSchema = z.object({
  residentUserId: z.string().uuid(),
});

hostelRouter.post(
  '/beds/:bedId/allocate',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const bedId = parseUuid(req.params.bedId, 'bedId', res);
    if (!bedId) return;

    const parsed = allocateBedSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [bedPreview] = await db.select().from(beds).where(eq(beds.id, bedId)).limit(1);
      if (!bedPreview) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Bed not found.' } });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: bedPreview.organizationId,
        branchId: bedPreview.branchId,
        capability: 'bed:allocate',
        resourceType: 'bed_allocation',
        resourceId: bedPreview.id,
      });
      if (!decision) return;

      const allocation = await db.transaction(async (tx) => {
        // 1. Acquire PostgreSQL row-level exclusive lock on the target bed
        const [lockedBed] = await tx
          .select()
          .from(beds)
          .where(eq(beds.id, bedId))
          .for('update');

        if (!lockedBed) {
          throw Object.assign(new Error('Bed no longer exists.'), {
            httpStatus: 404,
            code: 'NOT_FOUND',
          });
        }

        const [roomRow] = await tx
          .select({
            id: rooms.id,
            status: rooms.status,
            buildingId: rooms.buildingId,
            monthlyRentOverride: rooms.monthlyRentOverride,
            categoryRent: accommodationCategories.monthlyRent,
          })
          .from(rooms)
          .innerJoin(
            accommodationCategories,
            eq(rooms.categoryId, accommodationCategories.id)
          )
          .where(eq(rooms.id, lockedBed.roomId))
          .limit(1);

        const [buildingRow] = await tx
          .select({ id: buildings.id, status: buildings.status })
          .from(buildings)
          .where(eq(buildings.id, roomRow.buildingId))
          .limit(1);

        // 2. Verify target resident belongs to the same org, has role 'resident', is active, and is scoped to this branch
        const [residentMembership] = await tx
          .select({
            membershipId: organizationMemberships.id,
            role: organizationMemberships.role,
            status: organizationMemberships.status,
            isActive: users.isActive,
          })
          .from(organizationMemberships)
          .innerJoin(users, eq(organizationMemberships.userId, users.id))
          .where(
            and(
              eq(organizationMemberships.organizationId, lockedBed.organizationId),
              eq(organizationMemberships.userId, parsed.data.residentUserId)
            )
          )
          .limit(1);

        const residentBranchRows = residentMembership
          ? await tx
              .select({ branchId: membershipBranchScopes.branchId })
              .from(membershipBranchScopes)
              .where(eq(membershipBranchScopes.membershipId, residentMembership.membershipId))
          : [];

        const existingResidentAlloc = await tx
          .select({ id: bedAllocations.id })
          .from(bedAllocations)
          .where(
            and(
              eq(bedAllocations.organizationId, lockedBed.organizationId),
              eq(bedAllocations.residentUserId, parsed.data.residentUserId),
              eq(bedAllocations.status, 'active')
            )
          )
          .limit(1);

        const eligibility = validateBedAllocationEligibility({
          bedStatus: lockedBed.status,
          roomStatus: roomRow.status,
          buildingStatus: buildingRow.status,
          residentRole: residentMembership?.role ?? null,
          residentMembershipStatus: residentMembership?.status ?? null,
          residentIsActive: residentMembership?.isActive ?? false,
          residentBranchIds: residentBranchRows.map((b) => b.branchId),
          bedBranchId: lockedBed.branchId,
          residentHasActiveAllocation: existingResidentAlloc.length > 0,
        });

        if (!eligibility.allowed) {
          throw Object.assign(new Error(eligibility.message), {
            httpStatus: 409,
            code: eligibility.code,
          });
        }

        const effectiveMonthlyRent = resolveEffectiveMonthlyRent(
          lockedBed.monthlyRentOverride,
          roomRow.monthlyRentOverride,
          roomRow.categoryRent
        );

        const now = new Date();
        const [createdAlloc] = await tx
          .insert(bedAllocations)
          .values({
            organizationId: lockedBed.organizationId,
            branchId: lockedBed.branchId,
            bedId: lockedBed.id,
            roomId: lockedBed.roomId,
            residentUserId: parsed.data.residentUserId,
            allocatedByUserId: req.auth!.user.id,
            status: 'active',
            activeBedLock: lockedBed.id,
            activeResidentLock: `${lockedBed.organizationId}:${parsed.data.residentUserId}`,
            effectiveMonthlyRent,
            startedAt: now,
          })
          .returning();

        await tx
          .update(beds)
          .set({
            status: 'occupied',
            currentOccupantUserId: parsed.data.residentUserId,
            occupiedAt: now,
            updatedAt: now,
          })
          .where(eq(beds.id, lockedBed.id));

        return createdAlloc;
      });

      await recordAuditEvent({
        organizationId: bedPreview.organizationId,
        branchId: bedPreview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'bed.allocate',
        resourceType: 'bed_allocation',
        resourceId: allocation.id,
        metadata: {
          bedId: bedPreview.id,
          bedCode: bedPreview.bedCode,
          residentUserId: parsed.data.residentUserId,
          effectiveMonthlyRent: allocation.effectiveMonthlyRent,
        },
        req,
      });

      return res.status(201).json({ data: allocation });
    } catch (error: unknown) {
      const custom = error as { httpStatus?: number; code?: string; message?: string };
      if (custom?.httpStatus) {
        return res.status(custom.httpStatus).json({
          error: { code: custom.code || 'ALLOCATION_CONFLICT', message: custom.message },
        });
      }
      return handleHostelError(res, error, 'Failed to allocate bed.');
    }
  }
);

const releaseBedSchema = z.object({
  reason: z.string().trim().min(2).max(200).default('Checkout / reassignment'),
  nextStatus: z.enum(['available', 'maintenance']).default('available'),
});

hostelRouter.post(
  '/beds/:bedId/release',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const bedId = parseUuid(req.params.bedId, 'bedId', res);
    if (!bedId) return;

    const parsed = releaseBedSchema.safeParse(req.body ?? {});
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [bedPreview] = await db.select().from(beds).where(eq(beds.id, bedId)).limit(1);
      if (!bedPreview) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Bed not found.' } });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: bedPreview.organizationId,
        branchId: bedPreview.branchId,
        capability: 'bed:allocate',
        resourceType: 'bed_allocation',
        resourceId: bedPreview.id,
      });
      if (!decision) return;

      const released = await db.transaction(async (tx) => {
        const [lockedBed] = await tx
          .select()
          .from(beds)
          .where(eq(beds.id, bedId))
          .for('update');

        if (lockedBed.status !== 'occupied') {
          throw Object.assign(new Error('Bed is not currently occupied.'), {
            httpStatus: 409,
            code: 'BED_NOT_OCCUPIED',
          });
        }

        const now = new Date();
        await tx
          .update(bedAllocations)
          .set({
            status: 'released',
            activeBedLock: null,
            activeResidentLock: null,
            releasedAt: now,
            releaseReason: parsed.data.reason,
          })
          .where(and(eq(bedAllocations.bedId, bedId), eq(bedAllocations.status, 'active')));

        const [updatedBed] = await tx
          .update(beds)
          .set({
            status: parsed.data.nextStatus,
            currentOccupantUserId: null,
            occupiedAt: null,
            updatedAt: now,
          })
          .where(eq(beds.id, bedId))
          .returning();

        return updatedBed;
      });

      await recordAuditEvent({
        organizationId: bedPreview.organizationId,
        branchId: bedPreview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'bed.release',
        resourceType: 'bed',
        resourceId: bedPreview.id,
        metadata: {
          reason: parsed.data.reason,
          nextStatus: parsed.data.nextStatus,
        },
        req,
      });

      return res.json({ data: released });
    } catch (error: unknown) {
      const custom = error as { httpStatus?: number; code?: string; message?: string };
      if (custom?.httpStatus) {
        return res.status(custom.httpStatus).json({
          error: { code: custom.code || 'RELEASE_CONFLICT', message: custom.message },
        });
      }
      return handleHostelError(res, error, 'Failed to release bed.');
    }
  }
);

// ============================================================================
// REAL-TIME BED AVAILABILITY SUMMARY
// ============================================================================
hostelRouter.get(
  '/organizations/:orgId/availability',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'property:read',
      resourceType: 'bed_availability',
    });
    if (!decision) return;

    try {
      const conditions = [eq(beds.organizationId, orgId)];
      if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: {
              summary: {
                totalBeds: 0,
                available: 0,
                occupied: 0,
                reserved: 0,
                maintenance: 0,
                outOfService: 0,
                occupancyRatePct: '0.0',
              },
              availableBeds: [],
            },
          });
        }
        conditions.push(inArray(beds.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          bedId: beds.id,
          bedCode: beds.bedCode,
          bedStatus: beds.status,
          bedRentOverride: beds.monthlyRentOverride,
          roomId: rooms.id,
          roomNumber: rooms.roomNumber,
          roomStatus: rooms.status,
          roomRentOverride: rooms.monthlyRentOverride,
          buildingName: buildings.name,
          buildingCode: buildings.code,
          buildingStatus: buildings.status,
          genderPolicy: buildings.genderPolicy,
          floorLabel: floors.label,
          branchId: branches.id,
          branchName: branches.name,
          categoryName: accommodationCategories.name,
          categoryRent: accommodationCategories.monthlyRent,
          currency: accommodationCategories.currency,
        })
        .from(beds)
        .innerJoin(rooms, eq(beds.roomId, rooms.id))
        .innerJoin(buildings, eq(rooms.buildingId, buildings.id))
        .innerJoin(floors, eq(rooms.floorId, floors.id))
        .innerJoin(branches, eq(beds.branchId, branches.id))
        .innerJoin(accommodationCategories, eq(rooms.categoryId, accommodationCategories.id))
        .where(and(...conditions))
        .orderBy(asc(branches.name), asc(buildings.name), asc(rooms.roomNumber), asc(beds.bedCode));

      const counts = {
        totalBeds: rows.length,
        available: 0,
        occupied: 0,
        reserved: 0,
        maintenance: 0,
        outOfService: 0,
      };

      const availableBeds = [];
      for (const r of rows) {
        if (r.bedStatus === 'available') counts.available += 1;
        else if (r.bedStatus === 'occupied') counts.occupied += 1;
        else if (r.bedStatus === 'reserved') counts.reserved += 1;
        else if (r.bedStatus === 'maintenance') counts.maintenance += 1;
        else if (r.bedStatus === 'out_of_service') counts.outOfService += 1;

        if (
          r.bedStatus === 'available' &&
          r.roomStatus === 'active' &&
          r.buildingStatus === 'active'
        ) {
          availableBeds.push({
            bedId: r.bedId,
            bedCode: r.bedCode,
            roomId: r.roomId,
            roomNumber: r.roomNumber,
            buildingName: r.buildingName,
            buildingCode: r.buildingCode,
            genderPolicy: r.genderPolicy,
            floorLabel: r.floorLabel,
            branchId: r.branchId,
            branchName: r.branchName,
            categoryName: r.categoryName,
            currency: r.currency,
            effectiveMonthlyRent: resolveEffectiveMonthlyRent(
              r.bedRentOverride,
              r.roomRentOverride,
              r.categoryRent
            ),
          });
        }
      }

      const occupancyRatePct =
        counts.totalBeds > 0
          ? ((counts.occupied / counts.totalBeds) * 100).toFixed(1)
          : '0.0';

      return res.json({
        data: {
          summary: {
            ...counts,
            occupancyRatePct,
          },
          availableBeds,
        },
      });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to compute bed availability.');
    }
  }
);

// ============================================================================
// HOSTEL & ROOM ASSET INVENTORY
// ============================================================================
hostelRouter.get('/organizations/:orgId/inventory', async (req: AuthenticatedRequest, res) => {
  const orgId = parseUuid(req.params.orgId, 'organizationId', res);
  if (!orgId) return;

  const decision = await enforceTenantAccess(req, res, {
    organizationId: orgId,
    capability: 'property:read',
    resourceType: 'property_inventory',
  });
  if (!decision) return;

  try {
    const conditions = [eq(propertyInventoryItems.organizationId, orgId)];
    if (decision.allowedBranchIds !== 'all') {
      if (decision.allowedBranchIds.length === 0) {
        return res.json({ data: [], meta: { total: 0 } });
      }
      conditions.push(inArray(propertyInventoryItems.branchId, decision.allowedBranchIds));
    }

    const rows = await db
      .select({
        id: propertyInventoryItems.id,
        organizationId: propertyInventoryItems.organizationId,
        branchId: propertyInventoryItems.branchId,
        branchName: branches.name,
        buildingId: propertyInventoryItems.buildingId,
        buildingName: buildings.name,
        roomId: propertyInventoryItems.roomId,
        roomNumber: rooms.roomNumber,
        assetTag: propertyInventoryItems.assetTag,
        name: propertyInventoryItems.name,
        category: propertyInventoryItems.category,
        quantity: propertyInventoryItems.quantity,
        unitCost: propertyInventoryItems.unitCost,
        condition: propertyInventoryItems.condition,
        notes: propertyInventoryItems.notes,
        updatedAt: propertyInventoryItems.updatedAt,
      })
      .from(propertyInventoryItems)
      .innerJoin(branches, eq(propertyInventoryItems.branchId, branches.id))
      .leftJoin(buildings, eq(propertyInventoryItems.buildingId, buildings.id))
      .leftJoin(rooms, eq(propertyInventoryItems.roomId, rooms.id))
      .where(and(...conditions))
      .orderBy(desc(propertyInventoryItems.updatedAt));

    return res.json({ data: rows, meta: { total: rows.length } });
  } catch (error) {
    return handleHostelError(res, error, 'Failed to load property inventory.');
  }
});

const createInventorySchema = z.object({
  branchId: z.string().uuid(),
  buildingId: z.string().uuid().optional().nullable(),
  roomId: z.string().uuid().optional().nullable(),
  assetTag: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9_-]{2,32}$/, 'Asset tag must be 2-32 uppercase alphanumeric characters.'),
  name: z.string().trim().min(2).max(120),
  category: z.string().trim().min(2).max(60),
  quantity: z.number().int().min(1).max(10000).default(1),
  unitCost: decimalMoneySchema.default('0.00'),
  condition: z.enum(['new', 'good', 'fair', 'damaged', 'retired']).default('good'),
  notes: z.string().trim().max(240).optional().nullable(),
});

hostelRouter.post(
  '/organizations/:orgId/inventory',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createInventorySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'inventory:manage',
      resourceType: 'property_inventory',
    });
    if (!decision) return;

    try {
      const [branchMatch] = await db
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId))
        )
        .limit(1);
      if (!branchMatch) {
        return res.status(400).json({
          error: { code: 'INVALID_BRANCH_SCOPE', message: 'Branch does not belong to this organization.' },
        });
      }

      if (parsed.data.roomId) {
        const [roomMatch] = await db
          .select({ id: rooms.id })
          .from(rooms)
          .where(
            and(
              eq(rooms.id, parsed.data.roomId),
              eq(rooms.branchId, parsed.data.branchId),
              eq(rooms.organizationId, orgId)
            )
          )
          .limit(1);
        if (!roomMatch) {
          return res.status(400).json({
            error: { code: 'INVALID_ROOM_SCOPE', message: 'Room does not belong to the selected branch.' },
          });
        }
      }

      const [created] = await db
        .insert(propertyInventoryItems)
        .values({
          organizationId: orgId,
          branchId: parsed.data.branchId,
          buildingId: parsed.data.buildingId || null,
          roomId: parsed.data.roomId || null,
          assetTag: parsed.data.assetTag,
          name: parsed.data.name,
          category: parsed.data.category,
          quantity: parsed.data.quantity,
          unitCost: parsed.data.unitCost,
          condition: parsed.data.condition,
          notes: parsed.data.notes || null,
          updatedByUserId: req.auth!.user.id,
        })
        .returning();

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'inventory.create',
        resourceType: 'property_inventory',
        resourceId: created.id,
        metadata: { assetTag: created.assetTag, quantity: created.quantity, unitCost: created.unitCost },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to add inventory asset.');
    }
  }
);

const updateInventorySchema = z.object({
  quantity: z.number().int().min(0).max(10000).optional(),
  condition: z.enum(['new', 'good', 'fair', 'damaged', 'retired']).optional(),
  unitCost: decimalMoneySchema.optional(),
  notes: z.string().trim().max(240).nullable().optional(),
});

hostelRouter.patch(
  '/inventory/:itemId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const itemId = parseUuid(req.params.itemId, 'itemId', res);
    if (!itemId) return;

    const parsed = updateInventorySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(propertyInventoryItems)
        .where(eq(propertyInventoryItems.id, itemId))
        .limit(1);
      if (!existing) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Asset not found.' } });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'inventory:manage',
        resourceType: 'property_inventory',
        resourceId: existing.id,
      });
      if (!decision) return;

      const [updated] = await db
        .update(propertyInventoryItems)
        .set({
          ...parsed.data,
          updatedByUserId: req.auth!.user.id,
          updatedAt: new Date(),
        })
        .where(eq(propertyInventoryItems.id, itemId))
        .returning();

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'inventory.update',
        resourceType: 'property_inventory',
        resourceId: existing.id,
        metadata: parsed.data,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleHostelError(res, error, 'Failed to update inventory asset.');
    }
  }
);

export default hostelRouter;
