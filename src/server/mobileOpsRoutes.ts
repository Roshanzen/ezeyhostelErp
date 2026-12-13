import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { insertOneAndFetch, updateOneAndFetch } from '../db/mysqlHelpers.ts';
import {
  branches,
  facilityReservations,
  facilitySlots,
  laundryOrders,
  laundryVendors,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  residentProfiles,
  sosAlerts,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import { centsToMoney, positiveMoneyToCents } from './financeRules.ts';
import {
  SOS_DISCLAIMER,
  computeLaundryTotalCents,
  deriveLaundryPayerIdentity,
  validateLaundryTransition,
  validateSosTransition,
  type LaundryOrderStatus,
  type SosStatus,
} from './mobileOpsRules.ts';
import { createRateLimiter } from './rateLimit.ts';

const mobileOpsRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'mobile_ops_write',
});

const uuidSchema = z.string().uuid();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD.');

function parseUuid(value: unknown, label: string, res: Response): string | null {
  const result = uuidSchema.safeParse(value);
  if (!result.success) {
    res.status(400).json({
      error: { code: 'INVALID_IDENTIFIER', message: `Invalid ${label} format.` },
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
  return res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: fallbackMessage },
  });
}

function generateOrderCode(prefix: string): string {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rand}`;
}

function denyGuardian(res: Response) {
  return res.status(403).json({
    error: {
      code: 'GUARDIAN_RESTRICTED',
      message: 'Guardian accounts are restricted to linked billing and stay summary only.',
    },
  });
}

// ============================================================================
// 1. SHARED FACILITY SLOTS & RESERVATIONS (FOR UPDATE LOCKING)
// ============================================================================
mobileOpsRouter.get(
  '/organizations/:orgId/facilities/slots',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdQuery =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId.trim(), 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdQuery) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdQuery,
      capability: 'property:read',
      resourceType: 'facility_slot',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const conditions = [
        eq(facilitySlots.organizationId, orgId),
        eq(facilitySlots.status, 'active'),
      ];
      if (branchIdQuery) {
        conditions.push(eq(facilitySlots.branchId, branchIdQuery));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(facilitySlots.branchId, decision.allowedBranchIds));
      }

      const slots = await db
        .select({
          id: facilitySlots.id,
          organizationId: facilitySlots.organizationId,
          branchId: facilitySlots.branchId,
          branchName: branches.name,
          facilityName: facilitySlots.facilityName,
          slotDate: facilitySlots.slotDate,
          timeRange: facilitySlots.timeRange,
          capacity: facilitySlots.capacity,
          cancellableUntilIso: facilitySlots.cancellableUntilIso,
          status: facilitySlots.status,
        })
        .from(facilitySlots)
        .innerJoin(branches, eq(facilitySlots.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(facilitySlots.slotDate, facilitySlots.timeRange);

      const slotIds = slots.map((s) => s.id);
      const activeReservations =
        slotIds.length > 0
          ? await db
              .select()
              .from(facilityReservations)
              .where(
                and(
                  inArray(facilityReservations.slotId, slotIds),
                  eq(facilityReservations.status, 'reserved')
                )
              )
          : [];

      const enriched = slots.map((slot) => {
        const slotRes = activeReservations.filter((r) => r.slotId === slot.id);
        const reservedByMe = slotRes.some((r) => r.residentUserId === req.auth!.user.id);
        const slotStatus = reservedByMe
          ? 'RESERVED_BY_ME'
          : slotRes.length >= slot.capacity
            ? 'BOOKED'
            : 'AVAILABLE';
        return {
          ...slot,
          activeBookingsCount: slotRes.length,
          reservationStatus: slotStatus,
        };
      });

      return res.json({ data: enriched, meta: { total: enriched.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load facility slots.');
    }
  }
);

const createFacilitySlotSchema = z.object({
  branchId: z.string().uuid(),
  facilityName: z.string().trim().min(2).max(120),
  slotDate: isoDateSchema,
  timeRange: z.string().trim().min(3).max(80),
  capacity: z.number().int().min(1).max(100).default(1),
  cancellableUntilIso: z.string().trim().max(64).optional().nullable(),
});

mobileOpsRouter.post(
  '/organizations/:orgId/facilities/slots',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createFacilitySlotSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'property:manage',
      resourceType: 'facility_slot',
    });
    if (!decision) return;

    try {
      const [branch] = await db
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId)))
        .limit(1);
      if (!branch) {
        return res.status(404).json({
          error: { code: 'BRANCH_NOT_FOUND', message: 'Branch not found in organization.' },
        });
      }

      const created = await insertOneAndFetch(db, facilitySlots, {
        organizationId: orgId,
        branchId: parsed.data.branchId,
        facilityName: parsed.data.facilityName,
        slotDate: parsed.data.slotDate,
        timeRange: parsed.data.timeRange,
        capacity: parsed.data.capacity,
        cancellableUntilIso: parsed.data.cancellableUntilIso || null,
        createdByUserId: req.auth!.user.id,
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'facility.slot_created',
        resourceType: 'facility_slot',
        resourceId: created.id,
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create facility slot.');
    }
  }
);

mobileOpsRouter.post(
  '/organizations/:orgId/facilities/slots/:slotId/reserve',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const slotId = parseUuid(req.params.slotId, 'slotId', res);
    if (!slotId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'property:read',
      resourceType: 'facility_reservation',
      resourceId: slotId,
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const result = await db.transaction(async (tx) => {
        const [lockedSlot] = await tx
          .select()
          .from(facilitySlots)
          .where(and(eq(facilitySlots.id, slotId), eq(facilitySlots.organizationId, orgId)))
          .for('update');

        if (!lockedSlot || lockedSlot.status !== 'active') {
          return { ok: false as const, status: 404, code: 'SLOT_NOT_FOUND', message: 'Facility slot not found.' };
        }

        if (
          decision.allowedBranchIds !== 'all' &&
          !decision.allowedBranchIds.includes(lockedSlot.branchId)
        ) {
          return {
            ok: false as const,
            status: 403,
            code: 'CROSS_BRANCH_DENIED',
            message: 'Facility slot is outside your authorized branch scope.',
          };
        }

        const currentBookings = await tx
          .select()
          .from(facilityReservations)
          .where(
            and(
              eq(facilityReservations.slotId, slotId),
              eq(facilityReservations.status, 'reserved')
            )
          );

        if (currentBookings.some((b) => b.residentUserId === req.auth!.user.id)) {
          return {
            ok: false as const,
            status: 409,
            code: 'ALREADY_RESERVED',
            message: 'You already hold an active reservation for this slot.',
          };
        }

        if (currentBookings.length >= lockedSlot.capacity) {
          return {
            ok: false as const,
            status: 409,
            code: 'SLOT_FULL',
            message: 'This facility slot is already booked.',
          };
        }

        const reservation = await insertOneAndFetch(tx, facilityReservations, {
          organizationId: orgId,
          branchId: lockedSlot.branchId,
          slotId: lockedSlot.id,
          residentUserId: req.auth!.user.id,
          status: 'reserved',
          activeUserSlotLock: `${lockedSlot.id}:${req.auth!.user.id}`,
        });

        return { ok: true as const, slot: lockedSlot, reservation };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: result.slot.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'facility.slot_reserved',
        resourceType: 'facility_reservation',
        resourceId: result.reservation.id,
        metadata: { slotId },
        req,
      });

      return res.json({
        data: {
          ...result.slot,
          reservationStatus: 'RESERVED_BY_ME',
          reservationId: result.reservation.id,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to reserve facility slot.');
    }
  }
);

mobileOpsRouter.post(
  '/organizations/:orgId/facilities/slots/:slotId/cancel',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const slotId = parseUuid(req.params.slotId, 'slotId', res);
    if (!slotId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'property:read',
      resourceType: 'facility_reservation',
      resourceId: slotId,
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const result = await db.transaction(async (tx) => {
        const [lockedSlot] = await tx
          .select()
          .from(facilitySlots)
          .where(and(eq(facilitySlots.id, slotId), eq(facilitySlots.organizationId, orgId)))
          .for('update');

        if (!lockedSlot) {
          return { ok: false as const, status: 404, code: 'SLOT_NOT_FOUND', message: 'Facility slot not found.' };
        }

        const [existing] = await tx
          .select()
          .from(facilityReservations)
          .where(
            and(
              eq(facilityReservations.slotId, slotId),
              eq(facilityReservations.residentUserId, req.auth!.user.id),
              eq(facilityReservations.status, 'reserved')
            )
          )
          .for('update');

        if (!existing) {
          return {
            ok: false as const,
            status: 404,
            code: 'RESERVATION_NOT_FOUND',
            message: 'No active reservation found for your account on this slot.',
          };
        }

        await tx
          .update(facilityReservations)
          .set({
            status: 'cancelled',
            cancelledAt: new Date(),
            activeUserSlotLock: null,
          })
          .where(eq(facilityReservations.id, existing.id));

        return { ok: true as const, slot: lockedSlot, reservationId: existing.id };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: result.slot.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'facility.slot_cancelled',
        resourceType: 'facility_reservation',
        resourceId: result.reservationId,
        metadata: { slotId },
        req,
      });

      return res.json({
        data: {
          ...result.slot,
          reservationStatus: 'AVAILABLE',
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to cancel facility reservation.');
    }
  }
);

// ============================================================================
// 2. LAUNDRY VENDORS & ORDERS
// ============================================================================
mobileOpsRouter.get(
  '/organizations/:orgId/laundry/vendors',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdQuery =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId.trim(), 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdQuery) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdQuery,
      capability: 'property:read',
      resourceType: 'laundry_vendor',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const conditions = [
        eq(laundryVendors.organizationId, orgId),
        eq(laundryVendors.isActive, true),
      ];
      if (branchIdQuery) {
        conditions.push(eq(laundryVendors.branchId, branchIdQuery));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(laundryVendors.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select()
        .from(laundryVendors)
        .where(and(...conditions))
        .orderBy(laundryVendors.name);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load laundry vendors.');
    }
  }
);

const createLaundryVendorSchema = z.object({
  branchId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  location: z.string().trim().min(2).max(160),
  turnaroundLabel: z.string().trim().min(2).max(60).default('24 Hours'),
  perKgRate: z.union([z.string(), z.number()]),
  heavyItemRate: z.union([z.string(), z.number()]),
});

mobileOpsRouter.post(
  '/organizations/:orgId/laundry/vendors',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createLaundryVendorSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'property:manage',
      resourceType: 'laundry_vendor',
    });
    if (!decision) return;

    const perKgCents = positiveMoneyToCents(parsed.data.perKgRate);
    const heavyCents = positiveMoneyToCents(parsed.data.heavyItemRate);
    if (perKgCents === null || heavyCents === null) {
      return res.status(400).json({
        error: { code: 'INVALID_RATE', message: 'Vendor rates must be positive amounts.' },
      });
    }

    try {
      const created = await insertOneAndFetch(db, laundryVendors, {
        organizationId: orgId,
        branchId: parsed.data.branchId,
        name: parsed.data.name,
        location: parsed.data.location,
        turnaroundLabel: parsed.data.turnaroundLabel,
        perKgRate: centsToMoney(perKgCents),
        heavyItemRate: centsToMoney(heavyCents),
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create laundry vendor.');
    }
  }
);

mobileOpsRouter.get(
  '/organizations/:orgId/laundry/orders',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'property:read',
      resourceType: 'laundry_order',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const conditions = [eq(laundryOrders.organizationId, orgId)];
      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(laundryOrders.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(laundryOrders.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: laundryOrders.id,
          organizationId: laundryOrders.organizationId,
          branchId: laundryOrders.branchId,
          vendorId: laundryOrders.vendorId,
          vendorName: laundryVendors.name,
          residentUserId: laundryOrders.residentUserId,
          residentName: users.fullName,
          orderCode: laundryOrders.orderCode,
          washKg: laundryOrders.washKg,
          jacketCount: laundryOrders.jacketCount,
          totalAmount: laundryOrders.totalAmount,
          currency: laundryOrders.currency,
          payerIdentity: laundryOrders.payerIdentity,
          pickupHandover: laundryOrders.pickupHandover,
          status: laundryOrders.status,
          createdAt: laundryOrders.createdAt,
        })
        .from(laundryOrders)
        .innerJoin(laundryVendors, eq(laundryOrders.vendorId, laundryVendors.id))
        .innerJoin(users, eq(laundryOrders.residentUserId, users.id))
        .where(and(...conditions))
        .orderBy(desc(laundryOrders.createdAt))
        .limit(150);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load laundry orders.');
    }
  }
);

const createLaundryOrderSchema = z.object({
  vendorId: z.string().uuid(),
  washKg: z.number().int().min(0).max(200),
  jacketCount: z.number().int().min(0).max(100),
  pickupSlot: z.string().trim().min(2).max(100),
});

mobileOpsRouter.post(
  '/organizations/:orgId/laundry/orders',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createLaundryOrderSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'property:read',
      resourceType: 'laundry_order',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const [vendor] = await db
        .select()
        .from(laundryVendors)
        .where(
          and(
            eq(laundryVendors.id, parsed.data.vendorId),
            eq(laundryVendors.organizationId, orgId),
            eq(laundryVendors.isActive, true)
          )
        )
        .limit(1);

      if (!vendor) {
        return res.status(404).json({
          error: { code: 'VENDOR_NOT_FOUND', message: 'Active laundry vendor not found.' },
        });
      }

      if (
        decision.allowedBranchIds !== 'all' &&
        !decision.allowedBranchIds.includes(vendor.branchId)
      ) {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Laundry vendor belongs to a branch outside your scope.',
          },
        });
      }

      const perKgCents = positiveMoneyToCents(vendor.perKgRate) ?? 0n;
      const heavyCents = positiveMoneyToCents(vendor.heavyItemRate) ?? 0n;
      const calc = computeLaundryTotalCents({
        perKgRateCents: perKgCents,
        heavyItemRateCents: heavyCents,
        washKg: parsed.data.washKg,
        jacketCount: parsed.data.jacketCount,
      });

      if (!calc.ok) {
        return res.status(400).json({ error: { code: calc.code, message: calc.message } });
      }

      const payerIdentity = deriveLaundryPayerIdentity(decision.effectiveRole!);
      const order = await insertOneAndFetch(db, laundryOrders, {
        organizationId: orgId,
        branchId: vendor.branchId,
        vendorId: vendor.id,
        residentUserId: req.auth!.user.id,
        orderedByUserId: req.auth!.user.id,
        orderCode: generateOrderCode('LND'),
        washKg: parsed.data.washKg,
        jacketCount: parsed.data.jacketCount,
        totalAmount: centsToMoney(calc.totalCents),
        currency: vendor.currency,
        payerIdentity,
        pickupHandover: parsed.data.pickupSlot,
        status: 'requested',
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: vendor.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'laundry.order_created',
        resourceType: 'laundry_order',
        resourceId: order.id,
        metadata: { totalAmount: order.totalAmount, payerIdentity },
        req,
      });

      return res.status(201).json({
        data: {
          ...order,
          vendorName: vendor.name,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create laundry order.');
    }
  }
);

const updateLaundryStatusSchema = z.object({
  status: z.enum(['requested', 'picked_up', 'washing', 'ready', 'delivered', 'cancelled']),
});

mobileOpsRouter.patch(
  '/organizations/:orgId/laundry/orders/:orderId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const orderId = parseUuid(req.params.orderId, 'orderId', res);
    if (!orderId) return;

    const parsed = updateLaundryStatusSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(laundryOrders)
        .where(and(eq(laundryOrders.id, orderId), eq(laundryOrders.organizationId, orgId)))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Laundry order not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgId,
        branchId: existing.branchId,
        capability: 'property:manage',
        resourceType: 'laundry_order',
        resourceId: orderId,
      });
      if (!decision) return;

      const check = validateLaundryTransition(
        existing.status as LaundryOrderStatus,
        parsed.data.status
      );
      if (!check.ok) {
        return res.status(409).json({ error: { code: check.code, message: check.message } });
      }

      const updated = await updateOneAndFetch(db, laundryOrders, orderId, {
        status: parsed.data.status,
        updatedAt: new Date(),
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update laundry order.');
    }
  }
);

// ============================================================================
// 3. EMERGENCY CONTACTS & SOS ALERTS
// ============================================================================
mobileOpsRouter.get(
  '/organizations/:orgId/emergency/contacts',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdQuery =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId.trim(), 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdQuery) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdQuery,
      capability: 'org:read',
      resourceType: 'emergency_contacts',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const branchConditions = [eq(branches.organizationId, orgId)];
      if (branchIdQuery) {
        branchConditions.push(eq(branches.id, branchIdQuery));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { disclaimer: SOS_DISCLAIMER } });
        }
        branchConditions.push(inArray(branches.id, decision.allowedBranchIds));
      }

      const branchRows = await db
        .select({
          id: branches.id,
          name: branches.name,
          phone: branches.phone,
        })
        .from(branches)
        .where(and(...branchConditions));

      const staffRows = await db
        .select({
          userId: users.id,
          fullName: users.fullName,
          phone: users.phone,
          role: organizationMemberships.role,
          branchId: membershipBranchScopes.branchId,
        })
        .from(organizationMemberships)
        .innerJoin(users, eq(organizationMemberships.userId, users.id))
        .leftJoin(
          membershipBranchScopes,
          eq(membershipBranchScopes.membershipId, organizationMemberships.id)
        )
        .where(
          and(
            eq(organizationMemberships.organizationId, orgId),
            eq(organizationMemberships.status, 'active'),
            inArray(organizationMemberships.role, ['organization_owner', 'manager', 'warden'])
          )
        );

      const contacts: Array<{
        id: string;
        label: string;
        phoneNumber: string;
        isLocalEmergencyService: boolean;
      }> = [];

      for (const b of branchRows) {
        if (b.phone) {
          contacts.push({
            id: `branch-${b.id}`,
            label: `${b.name} Reception`,
            phoneNumber: b.phone,
            isLocalEmergencyService: false,
          });
        }
      }

      const seenUsers = new Set<string>();
      for (const staff of staffRows) {
        if (!staff.phone || seenUsers.has(staff.userId)) continue;
        if (
          branchIdQuery &&
          staff.role !== 'organization_owner' &&
          staff.branchId !== branchIdQuery
        ) {
          continue;
        }
        seenUsers.add(staff.userId);
        contacts.push({
          id: `staff-${staff.userId}`,
          label: `${staff.fullName} (${staff.role.replace('_', ' ')})`,
          phoneNumber: staff.phone,
          isLocalEmergencyService: false,
        });
      }

      contacts.push(
        { id: 'local-police', label: 'Nepal Police Emergency', phoneNumber: '100', isLocalEmergencyService: true },
        { id: 'local-fire', label: 'Fire Brigade', phoneNumber: '101', isLocalEmergencyService: true },
        { id: 'local-ambulance', label: 'Ambulance Service', phoneNumber: '102', isLocalEmergencyService: true }
      );

      return res.json({ data: contacts, meta: { disclaimer: SOS_DISCLAIMER } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load emergency contacts.');
    }
  }
);

mobileOpsRouter.get(
  '/organizations/:orgId/emergency/sos',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'org:read',
      resourceType: 'sos_alert',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      const conditions = [eq(sosAlerts.organizationId, orgId)];
      if (decision.effectiveRole === 'resident' || decision.effectiveRole === 'kitchen_staff') {
        conditions.push(eq(sosAlerts.triggeredByUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(sosAlerts.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: sosAlerts.id,
          organizationId: sosAlerts.organizationId,
          branchId: sosAlerts.branchId,
          branchName: branches.name,
          triggeredByUserId: sosAlerts.triggeredByUserId,
          triggeredByName: users.fullName,
          category: sosAlerts.category,
          notes: sosAlerts.notes,
          status: sosAlerts.status,
          acknowledgedAt: sosAlerts.acknowledgedAt,
          resolvedAt: sosAlerts.resolvedAt,
          createdAt: sosAlerts.createdAt,
        })
        .from(sosAlerts)
        .innerJoin(branches, eq(sosAlerts.branchId, branches.id))
        .innerJoin(users, eq(sosAlerts.triggeredByUserId, users.id))
        .where(and(...conditions))
        .orderBy(desc(sosAlerts.createdAt))
        .limit(100);

      return res.json({ data: rows, meta: { total: rows.length, disclaimer: SOS_DISCLAIMER } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load SOS alerts.');
    }
  }
);

const triggerSosSchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  category: z.enum(['medical', 'fire', 'security_threat', 'other']),
  notes: z.string().trim().max(400).optional().nullable(),
});

mobileOpsRouter.post(
  '/organizations/:orgId/emergency/sos',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = triggerSosSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId ?? null,
      capability: 'org:read',
      resourceType: 'sos_alert',
    });
    if (!decision) return;
    if (decision.effectiveRole === 'guardian') return denyGuardian(res);

    try {
      let targetBranchId = parsed.data.branchId ?? null;
      if (!targetBranchId) {
        const [profile] = await db
          .select({ branchId: residentProfiles.branchId })
          .from(residentProfiles)
          .where(
            and(
              eq(residentProfiles.organizationId, orgId),
              eq(residentProfiles.userId, req.auth!.user.id)
            )
          )
          .limit(1);
        targetBranchId =
          profile?.branchId ??
          (decision.allowedBranchIds !== 'all' ? decision.allowedBranchIds[0] : null) ??
          null;
      }

      if (!targetBranchId) {
        const [firstBranch] = await db
          .select({ id: branches.id })
          .from(branches)
          .where(eq(branches.organizationId, orgId))
          .limit(1);
        targetBranchId = firstBranch?.id ?? null;
      }

      if (!targetBranchId) {
        return res.status(400).json({
          error: { code: 'BRANCH_REQUIRED', message: 'A branch is required to dispatch an SOS alert.' },
        });
      }

      const created = await db.transaction(async (tx) => {
        const alert = await insertOneAndFetch(tx, sosAlerts, {
          organizationId: orgId,
          branchId: targetBranchId,
          triggeredByUserId: req.auth!.user.id,
          residentUserId: decision.effectiveRole === 'resident' ? req.auth!.user.id : null,
          category: parsed.data.category,
          notes: parsed.data.notes || null,
          status: 'open',
        });

        const staffRecipients = await tx
          .select({ userId: organizationMemberships.userId })
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, orgId),
              eq(organizationMemberships.status, 'active'),
              inArray(organizationMemberships.role, ['organization_owner', 'manager', 'warden'])
            )
          );

        const uniqueRecipients = Array.from(new Set(staffRecipients.map((s) => s.userId)));
        if (uniqueRecipients.length > 0) {
          await tx.insert(notifications).values(
            uniqueRecipients.map((recipientUserId) => ({
              organizationId: orgId,
              branchId: targetBranchId,
              recipientUserId,
              senderUserId: req.auth!.user.id,
              category: 'operations' as const,
              priority: 'urgent' as const,
              title: `SOS Alert: ${parsed.data.category.toUpperCase()}`,
              message: `${req.auth!.user.fullName} triggered an SOS alert.${parsed.data.notes ? ` Note: ${parsed.data.notes}` : ''}`,
            }))
          );
        }

        return alert;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: targetBranchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'emergency.sos_triggered',
        resourceType: 'sos_alert',
        resourceId: created.id,
        metadata: { category: created.category },
        req,
      });

      return res.status(201).json({
        data: {
          alertId: created.id,
          category: created.category,
          dispatchedAt: created.createdAt.toISOString(),
          statusMessage: SOS_DISCLAIMER,
          status: created.status,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to dispatch SOS alert.');
    }
  }
);

const updateSosSchema = z.object({
  status: z.enum(['acknowledged', 'resolved']),
});

mobileOpsRouter.patch(
  '/organizations/:orgId/emergency/sos/:alertId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const alertId = parseUuid(req.params.alertId, 'alertId', res);
    if (!alertId) return;

    const parsed = updateSosSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(sosAlerts)
        .where(and(eq(sosAlerts.id, alertId), eq(sosAlerts.organizationId, orgId)))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'SOS alert not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgId,
        branchId: existing.branchId,
        capability: 'resident:manage',
        resourceType: 'sos_alert',
        resourceId: alertId,
      });
      if (!decision) return;

      const transition = validateSosTransition(existing.status as SosStatus, parsed.data.status);
      if (!transition.ok) {
        return res.status(409).json({
          error: { code: transition.code, message: transition.message },
        });
      }

      const now = new Date();
      const updated = await updateOneAndFetch(db, sosAlerts, alertId, {
        status: parsed.data.status,
        ...(parsed.data.status === 'acknowledged'
          ? { acknowledgedByUserId: req.auth!.user.id, acknowledgedAt: now }
          : { resolvedByUserId: req.auth!.user.id, resolvedAt: now }),
        updatedAt: now,
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: `emergency.sos_${parsed.data.status}`,
        resourceType: 'sos_alert',
        resourceId: alertId,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update SOS alert.');
    }
  }
);

export default mobileOpsRouter;
