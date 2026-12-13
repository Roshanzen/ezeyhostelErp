import crypto from 'node:crypto';
import express, { type Response } from 'express';
import multer from 'multer';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { insertOneAndFetch, isDuplicateKeyError, updateOneAndFetch } from '../db/mysqlHelpers.ts';
import {
  branches,
  expenses,
  invoiceAdjustments,
  invoices,
  notifications,
  organizations,
  paymentProofSubmissions,
  payments,
  residentGuardianLinks,
  residentProfiles,
  secureFiles,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import {
  applyManualAdjustment,
  applyPaymentToInvoice,
  buildMonthlyRentLock,
  canVoidInvoice,
  centsToMoney,
  computeFinancialSummary,
  positiveMoneyToCents,
} from './financeRules.ts';
import { normalizeDecimalMoney } from './hostelRules.ts';
import { buildReceiptPdfBuffer, validatePaymentProofDecision } from './mobileOpsRules.ts';
import { createRateLimiter } from './rateLimit.ts';
import {
  ALLOWED_MIME_TYPES,
  MAX_FILE_SIZE_BYTES,
  generateStorageKey,
  sanitizeOriginalFileName,
  writeVaultBuffer,
} from './vault.ts';

const financeRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'finance_write',
});

const uuidSchema = z.string().uuid();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD.');
const billingMonthSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Billing month must be formatted as YYYY-MM.');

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
        code: 'DUPLICATE_FINANCIAL_RECORD',
        message:
          'A conflicting invoice, monthly billing lock, receipt number, or expense code already exists.',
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

function generateFinanceCode(prefix: string): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rand}`;
}

async function notifyBillingParties(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    organizationId: string;
    branchId: string;
    residentUserId: string;
    senderUserId: string;
    title: string;
    message: string;
    priority?: 'low' | 'normal' | 'high' | 'urgent';
  }
) {
  const activeGuardians = await tx
    .select({ guardianUserId: residentGuardianLinks.guardianUserId })
    .from(residentGuardianLinks)
    .where(
      and(
        eq(residentGuardianLinks.organizationId, params.organizationId),
        eq(residentGuardianLinks.residentUserId, params.residentUserId),
        eq(residentGuardianLinks.status, 'active')
      )
    );

  const recipients = Array.from(
    new Set([params.residentUserId, ...activeGuardians.map((g) => g.guardianUserId)])
  );
  if (recipients.length === 0) return;

  await tx.insert(notifications).values(
    recipients.map((recipientUserId) => ({
      organizationId: params.organizationId,
      branchId: params.branchId,
      recipientUserId,
      senderUserId: params.senderUserId,
      category: 'billing' as const,
      priority: params.priority ?? 'normal',
      title: params.title,
      message: params.message,
    }))
  );
}

function isCallerGuardianForOrg(req: AuthenticatedRequest, orgId: string): boolean {
  if (req.auth!.user.isPlatformSuperAdmin) return false;
  const m = req.auth!.memberships.find(
    (item) => item.organizationId === orgId && item.status === 'active'
  );
  return m?.role === 'guardian';
}

// ============================================================================
// 1. INVOICES (LIST, IDEMPOTENT MONTHLY GENERATION, CUSTOM INVOICE)
// ============================================================================
financeRouter.get(
  '/organizations/:orgId/invoices',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'invoice',
    });
    if (!decision) return;

    try {
      const conditions = [eq(invoices.organizationId, orgId)];

      if (decision.effectiveRole === 'guardian') {
        const myLinks = await db
          .select({ residentUserId: residentGuardianLinks.residentUserId })
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
              eq(residentGuardianLinks.status, 'active')
            )
          );
        const linkedIds = myLinks.map((l) => l.residentUserId);
        if (linkedIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(invoices.residentUserId, linkedIds));
      } else if (decision.effectiveRole === 'resident') {
        conditions.push(eq(invoices.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(invoices.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: invoices.id,
          organizationId: invoices.organizationId,
          branchId: invoices.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          invoiceNumber: invoices.invoiceNumber,
          residentProfileId: invoices.residentProfileId,
          residentUserId: invoices.residentUserId,
          residentCode: residentProfiles.residentCode,
          residentName: users.fullName,
          residentEmail: users.email,
          invoiceType: invoices.invoiceType,
          billingMonth: invoices.billingMonth,
          issueDate: invoices.issueDate,
          dueDate: invoices.dueDate,
          currency: invoices.currency,
          baseAmount: invoices.baseAmount,
          adjustmentAmount: invoices.adjustmentAmount,
          totalAmount: invoices.totalAmount,
          paidAmount: invoices.paidAmount,
          balanceDue: invoices.balanceDue,
          status: invoices.status,
          notes: invoices.notes,
          voidedAt: invoices.voidedAt,
          voidReason: invoices.voidReason,
          createdAt: invoices.createdAt,
        })
        .from(invoices)
        .innerJoin(branches, eq(invoices.branchId, branches.id))
        .innerJoin(residentProfiles, eq(invoices.residentProfileId, residentProfiles.id))
        .innerJoin(users, eq(invoices.residentUserId, users.id))
        .where(and(...conditions))
        .orderBy(desc(invoices.createdAt))
        .limit(250);

      const invoiceIds = rows.map((r) => r.id);
      const adjRows =
        invoiceIds.length > 0
          ? await db
              .select()
              .from(invoiceAdjustments)
              .where(inArray(invoiceAdjustments.invoiceId, invoiceIds))
              .orderBy(desc(invoiceAdjustments.createdAt))
          : [];

      const adjMap = new Map<string, typeof adjRows>();
      for (const adj of adjRows) {
        const arr = adjMap.get(adj.invoiceId) ?? [];
        arr.push(adj);
        adjMap.set(adj.invoiceId, arr);
      }

      const hydrated = rows.map((inv) => ({
        ...inv,
        adjustments: adjMap.get(inv.id) ?? [],
      }));

      return res.json({ data: hydrated, meta: { total: hydrated.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load invoices.');
    }
  }
);

const generateMonthlySchema = z.object({
  billingMonth: billingMonthSchema,
  dueDate: isoDateSchema,
  branchId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

financeRouter.post(
  '/organizations/:orgId/invoices/generate-monthly',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = generateMonthlySchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId ?? null,
      capability: 'finance:manage',
      resourceType: 'invoice',
    });
    if (!decision) return;

    try {
      const residentConditions = [
        eq(residentProfiles.organizationId, orgId),
        inArray(residentProfiles.status, ['active', 'notice_period']),
      ];

      if (parsed.data.branchId) {
        const [branchMatch] = await db
          .select({ id: branches.id })
          .from(branches)
          .where(and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId)))
          .limit(1);
        if (!branchMatch) {
          return res.status(400).json({
            error: {
              code: 'INVALID_BRANCH_SCOPE',
              message: 'Selected branch does not belong to this organization.',
            },
          });
        }
        residentConditions.push(eq(residentProfiles.branchId, parsed.data.branchId));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.status(200).json({
            data: {
              billingMonth: parsed.data.billingMonth,
              eligibleResidents: 0,
              createdCount: 0,
              skippedCount: 0,
            },
          });
        }
        residentConditions.push(inArray(residentProfiles.branchId, decision.allowedBranchIds));
      }

      const eligible = await db
        .select({
          profileId: residentProfiles.id,
          userId: residentProfiles.userId,
          branchId: residentProfiles.branchId,
          residentCode: residentProfiles.residentCode,
          agreedMonthlyRent: residentProfiles.agreedMonthlyRent,
          currency: residentProfiles.currency,
          fullName: users.fullName,
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .where(and(...residentConditions));

      const billable = eligible.filter((r) => {
        const cents = positiveMoneyToCents(r.agreedMonthlyRent);
        return cents !== null && cents > 0n;
      });

      const issueDate = new Date().toISOString().slice(0, 10);

      const result = await db.transaction(async (tx) => {
        let createdCount = 0;
        let skippedCount = 0;
        const createdIds: string[] = [];

        for (const r of billable) {
          const lockKey = buildMonthlyRentLock(orgId, r.userId, parsed.data.billingMonth);
          const [existingInvoice] = await tx
            .select({ id: invoices.id })
            .from(invoices)
            .where(eq(invoices.monthlyRentLock, lockKey))
            .limit(1);

          if (existingInvoice) {
            skippedCount += 1;
            continue;
          }

          const invId = crypto.randomUUID();
          const invNumber = generateFinanceCode('INV');

          await tx.insert(invoices).values({
            id: invId,
            organizationId: orgId,
            branchId: r.branchId,
            invoiceNumber: invNumber,
            residentProfileId: r.profileId,
            residentUserId: r.userId,
            invoiceType: 'monthly_rent',
            billingMonth: parsed.data.billingMonth,
            monthlyRentLock: lockKey,
            issueDate,
            dueDate: parsed.data.dueDate,
            currency: r.currency,
            baseAmount: r.agreedMonthlyRent,
            adjustmentAmount: '0.00',
            totalAmount: r.agreedMonthlyRent,
            paidAmount: '0.00',
            balanceDue: r.agreedMonthlyRent,
            status: 'unpaid',
            notes:
              parsed.data.notes ||
              `Monthly hostel rent for ${parsed.data.billingMonth} (${r.residentCode}).`,
            createdByUserId: req.auth!.user.id,
          });

          createdCount += 1;
          createdIds.push(invId);

          await notifyBillingParties(tx, {
            organizationId: orgId,
            branchId: r.branchId,
            residentUserId: r.userId,
            senderUserId: req.auth!.user.id,
            title: `Monthly Rent Invoice Issued (${parsed.data.billingMonth})`,
            message: `Invoice ${invNumber} for ${r.currency} ${r.agreedMonthlyRent} is due on ${parsed.data.dueDate}.`,
          });
        }

        return {
          billingMonth: parsed.data.billingMonth,
          eligibleResidents: billable.length,
          createdCount,
          skippedCount,
          createdIds,
        };
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId ?? null,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.generate_monthly_invoices',
        resourceType: 'invoice',
        metadata: {
          billingMonth: parsed.data.billingMonth,
          createdCount: result.createdCount,
          skippedCount: result.skippedCount,
        },
        req,
      });

      return res.status(201).json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to generate monthly invoices.');
    }
  }
);

const createInvoiceSchema = z.object({
  residentProfileId: z.string().uuid(),
  invoiceType: z
    .enum(['monthly_rent', 'admission_fee', 'security_deposit', 'utility', 'other'])
    .default('other'),
  billingMonth: billingMonthSchema.optional().nullable(),
  dueDate: isoDateSchema,
  baseAmount: z.union([z.string(), z.number()]),
  notes: z.string().trim().max(400).optional().nullable(),
});

financeRouter.post(
  '/organizations/:orgId/invoices',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createInvoiceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const amountNorm = normalizeDecimalMoney(parsed.data.baseAmount);
    const amountCents = amountNorm ? positiveMoneyToCents(amountNorm) : null;
    if (!amountNorm || !amountCents || amountCents <= 0n) {
      return res.status(400).json({
        error: {
          code: 'INVALID_MONETARY_AMOUNT',
          message: 'Invoice base amount must be a positive decimal greater than 0.00.',
        },
      });
    }

    try {
      const [profile] = await db
        .select()
        .from(residentProfiles)
        .where(
          and(
            eq(residentProfiles.id, parsed.data.residentProfileId),
            eq(residentProfiles.organizationId, orgId)
          )
        )
        .limit(1);

      if (!profile) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Resident profile not found in this organization.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgId,
        branchId: profile.branchId,
        capability: 'finance:manage',
        resourceType: 'invoice',
      });
      if (!decision) return;

      const monthlyLock =
        parsed.data.invoiceType === 'monthly_rent' && parsed.data.billingMonth
          ? buildMonthlyRentLock(orgId, profile.userId, parsed.data.billingMonth)
          : null;

      const issueDate = new Date().toISOString().slice(0, 10);
      const invoiceNumber = generateFinanceCode('INV');

      const created = await db.transaction(async (tx) => {
        const inv = await insertOneAndFetch(tx, invoices, {
          organizationId: orgId,
          branchId: profile.branchId,
          invoiceNumber,
          residentProfileId: profile.id,
          residentUserId: profile.userId,
          invoiceType: parsed.data.invoiceType,
          billingMonth: parsed.data.billingMonth || null,
          monthlyRentLock: monthlyLock,
          issueDate,
          dueDate: parsed.data.dueDate,
          currency: profile.currency,
          baseAmount: amountNorm,
          adjustmentAmount: '0.00',
          totalAmount: amountNorm,
          paidAmount: '0.00',
          balanceDue: amountNorm,
          status: 'unpaid',
          notes: parsed.data.notes || null,
          createdByUserId: req.auth!.user.id,
        });

        await notifyBillingParties(tx, {
          organizationId: orgId,
          branchId: profile.branchId,
          residentUserId: profile.userId,
          senderUserId: req.auth!.user.id,
          title: `New Invoice Issued (${invoiceNumber})`,
          message: `Invoice ${invoiceNumber} for ${profile.currency} ${amountNorm} (${parsed.data.invoiceType.replace('_', ' ')}) is due on ${parsed.data.dueDate}.`,
        });

        return inv;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: profile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.invoice_create',
        resourceType: 'invoice',
        resourceId: created.id,
        metadata: {
          invoiceNumber,
          invoiceType: parsed.data.invoiceType,
          totalAmount: amountNorm,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create invoice.');
    }
  }
);

// ============================================================================
// 2. MANUAL ADJUSTMENTS (STRICTLY MANUAL — ZERO AUTOMATIC LATE FEES) & VOID
// ============================================================================
const adjustmentSchema = z.object({
  adjustmentType: z.enum(['manual_charge', 'manual_discount', 'manual_credit']),
  amount: z.union([z.string(), z.number()]),
  reason: z.string().trim().min(3).max(300),
});

financeRouter.post(
  '/invoices/:invoiceId/adjustments',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const invoiceId = parseUuid(req.params.invoiceId, 'invoiceId', res);
    if (!invoiceId) return;

    const parsed = adjustmentSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [preview] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .limit(1);

      if (!preview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Invoice not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        capability: 'finance:manage',
        resourceType: 'invoice',
        resourceId: preview.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.id, invoiceId))
          .for('update');

        const calc = applyManualAdjustment({
          invoiceStatus: locked.status,
          baseAmount: locked.baseAmount,
          currentAdjustmentAmount: locked.adjustmentAmount,
          paidAmount: locked.paidAmount,
          adjustmentType: parsed.data.adjustmentType,
          amount: parsed.data.amount,
        });

        if (!calc.valid) {
          return {
            ok: false as const,
            status: 409,
            code: calc.code || 'ADJUSTMENT_REJECTED',
            message: calc.message || 'Invalid adjustment.',
          };
        }

        const adj = await insertOneAndFetch(tx, invoiceAdjustments, {
          organizationId: locked.organizationId,
          branchId: locked.branchId,
          invoiceId: locked.id,
          adjustmentType: parsed.data.adjustmentType,
          amount: calc.normalizedAmount!,
          signedDelta: calc.signedDelta!,
          reason: parsed.data.reason,
          createdByUserId: req.auth!.user.id,
          createdByEmail: req.auth!.user.email,
        });

        const updatedInvoice = (await updateOneAndFetch(tx, invoices, locked.id, {
          adjustmentAmount: calc.newAdjustmentAmount!,
          totalAmount: calc.newTotalAmount!,
          balanceDue: calc.newBalanceDue!,
          status: calc.newStatus!,
          updatedAt: new Date(),
        }))!;

        await notifyBillingParties(tx, {
          organizationId: locked.organizationId,
          branchId: locked.branchId,
          residentUserId: locked.residentUserId,
          senderUserId: req.auth!.user.id,
          title: `Invoice Adjustment Recorded (${locked.invoiceNumber})`,
          message: `${parsed.data.adjustmentType.replace('_', ' ')} of ${locked.currency} ${calc.normalizedAmount} applied (${parsed.data.reason}). Updated balance due: ${locked.currency} ${calc.newBalanceDue}.`,
        });

        return { ok: true as const, adjustment: adj, invoice: updatedInvoice };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.invoice_adjustment',
        resourceType: 'invoice',
        resourceId: preview.id,
        metadata: {
          adjustmentType: parsed.data.adjustmentType,
          signedDelta: result.adjustment.signedDelta,
          reason: parsed.data.reason,
          newBalanceDue: result.invoice.balanceDue,
        },
        req,
      });

      return res.status(201).json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to apply invoice adjustment.');
    }
  }
);

const voidInvoiceSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});

financeRouter.post(
  '/invoices/:invoiceId/void',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const invoiceId = parseUuid(req.params.invoiceId, 'invoiceId', res);
    if (!invoiceId) return;

    const parsed = voidInvoiceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [preview] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .limit(1);

      if (!preview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Invoice not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        capability: 'finance:manage',
        resourceType: 'invoice',
        resourceId: preview.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.id, invoiceId))
          .for('update');

        const check = canVoidInvoice({
          invoiceStatus: locked.status,
          paidAmount: locked.paidAmount,
        });
        if (!check.allowed) {
          return {
            ok: false as const,
            status: 409,
            code: check.code || 'VOID_REJECTED',
            message: check.message || 'Cannot void invoice.',
          };
        }

        const now = new Date();
        const updated = (await updateOneAndFetch(tx, invoices, locked.id, {
          status: 'void',
          balanceDue: '0.00',
          monthlyRentLock: null, // Free lock so corrected monthly invoice may be issued
          voidedAt: now,
          voidReason: parsed.data.reason,
          updatedAt: now,
        }))!;

        return { ok: true as const, invoice: updated };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.invoice_void',
        resourceType: 'invoice',
        resourceId: preview.id,
        metadata: { invoiceNumber: preview.invoiceNumber, reason: parsed.data.reason },
        req,
      });

      return res.json({ data: result.invoice });
    } catch (error) {
      return handleServerError(res, error, 'Failed to void invoice.');
    }
  }
);

// ============================================================================
// 3. TRANSACTION-SAFE PAYMENTS & RECEIPTS (FOR UPDATE OVERPAYMENT PREVENTION)
// ============================================================================
financeRouter.get(
  '/organizations/:orgId/payments',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'payment',
    });
    if (!decision) return;

    try {
      const conditions = [eq(payments.organizationId, orgId)];

      if (decision.effectiveRole === 'guardian') {
        const myLinks = await db
          .select({ residentUserId: residentGuardianLinks.residentUserId })
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
              eq(residentGuardianLinks.status, 'active')
            )
          );
        const linkedIds = myLinks.map((l) => l.residentUserId);
        if (linkedIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(payments.residentUserId, linkedIds));
      } else if (decision.effectiveRole === 'resident') {
        conditions.push(eq(payments.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(payments.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: payments.id,
          organizationId: payments.organizationId,
          branchId: payments.branchId,
          branchName: branches.name,
          invoiceId: payments.invoiceId,
          invoiceNumber: invoices.invoiceNumber,
          residentUserId: payments.residentUserId,
          residentName: users.fullName,
          receiptNumber: payments.receiptNumber,
          amount: payments.amount,
          currency: payments.currency,
          paymentMethod: payments.paymentMethod,
          referenceNumber: payments.referenceNumber,
          paidAt: payments.paidAt,
          notes: payments.notes,
          recordedByEmail: payments.recordedByEmail,
          createdAt: payments.createdAt,
        })
        .from(payments)
        .innerJoin(branches, eq(payments.branchId, branches.id))
        .innerJoin(invoices, eq(payments.invoiceId, invoices.id))
        .innerJoin(users, eq(payments.residentUserId, users.id))
        .where(and(...conditions))
        .orderBy(desc(payments.paidAt))
        .limit(250);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load payment receipts.');
    }
  }
);

const recordPaymentSchema = z.object({
  amount: z.union([z.string(), z.number()]),
  paymentMethod: z
    .enum(['cash', 'bank_transfer', 'esewa', 'khalti', 'fonepay', 'card', 'cheque'])
    .default('cash'),
  referenceNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

financeRouter.post(
  '/invoices/:invoiceId/payments',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const invoiceId = parseUuid(req.params.invoiceId, 'invoiceId', res);
    if (!invoiceId) return;

    const parsed = recordPaymentSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [preview] = await db
        .select()
        .from(invoices)
        .where(eq(invoices.id, invoiceId))
        .limit(1);

      if (!preview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Invoice not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        capability: 'payment:record',
        resourceType: 'payment',
        resourceId: preview.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        // Row-level FOR UPDATE lock prevents concurrent overpayments
        const [locked] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.id, invoiceId))
          .for('update');

        const calc = applyPaymentToInvoice({
          invoiceStatus: locked.status,
          totalAmount: locked.totalAmount,
          currentPaidAmount: locked.paidAmount,
          paymentAmount: parsed.data.amount,
        });

        if (!calc.valid) {
          return {
            ok: false as const,
            status: 409,
            code: calc.code || 'PAYMENT_REJECTED',
            message: calc.message || 'Payment rejected.',
          };
        }

        const now = new Date();
        const receiptNumber = generateFinanceCode('RCP');

        const payment = await insertOneAndFetch(tx, payments, {
          organizationId: locked.organizationId,
          branchId: locked.branchId,
          invoiceId: locked.id,
          residentUserId: locked.residentUserId,
          receiptNumber,
          amount: calc.normalizedPayment!,
          currency: locked.currency,
          paymentMethod: parsed.data.paymentMethod,
          referenceNumber: parsed.data.referenceNumber || null,
          paidAt: now,
          notes: parsed.data.notes || null,
          recordedByUserId: req.auth!.user.id,
          recordedByEmail: req.auth!.user.email,
        });

        const updatedInvoice = (await updateOneAndFetch(tx, invoices, locked.id, {
          paidAmount: calc.newPaidAmount!,
          balanceDue: calc.newBalanceDue!,
          status: calc.newStatus!,
          updatedAt: now,
        }))!;

        await notifyBillingParties(tx, {
          organizationId: locked.organizationId,
          branchId: locked.branchId,
          residentUserId: locked.residentUserId,
          senderUserId: req.auth!.user.id,
          title: `Payment Receipt Issued (${receiptNumber})`,
          message: `Received ${locked.currency} ${calc.normalizedPayment} via ${parsed.data.paymentMethod.replace('_', ' ')} for invoice ${locked.invoiceNumber}. Remaining balance: ${locked.currency} ${calc.newBalanceDue}.`,
        });

        return { ok: true as const, payment, invoice: updatedInvoice };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: preview.organizationId,
        branchId: preview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.payment_record',
        resourceType: 'payment',
        resourceId: result.payment.id,
        metadata: {
          receiptNumber: result.payment.receiptNumber,
          invoiceId: preview.id,
          amount: result.payment.amount,
          paymentMethod: parsed.data.paymentMethod,
          newStatus: result.invoice.status,
        },
        req,
      });

      return res.status(201).json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to record payment.');
    }
  }
);

// ============================================================================
// 4. OPERATING EXPENSE LEDGER (STRICTLY MANAGER / OWNER / SUPER ADMIN)
// ============================================================================
financeRouter.get(
  '/organizations/:orgId/expenses',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'expense:read',
      resourceType: 'expense',
    });
    if (!decision) return;

    try {
      const conditions = [eq(expenses.organizationId, orgId)];
      if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(expenses.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: expenses.id,
          organizationId: expenses.organizationId,
          branchId: expenses.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          expenseCode: expenses.expenseCode,
          category: expenses.category,
          title: expenses.title,
          vendorName: expenses.vendorName,
          amount: expenses.amount,
          currency: expenses.currency,
          expenseDate: expenses.expenseDate,
          paymentMethod: expenses.paymentMethod,
          receiptFileId: expenses.receiptFileId,
          receiptFileName: secureFiles.originalName,
          status: expenses.status,
          notes: expenses.notes,
          recordedByEmail: expenses.recordedByEmail,
          createdAt: expenses.createdAt,
        })
        .from(expenses)
        .innerJoin(branches, eq(expenses.branchId, branches.id))
        .leftJoin(secureFiles, eq(expenses.receiptFileId, secureFiles.id))
        .where(and(...conditions))
        .orderBy(desc(expenses.expenseDate), desc(expenses.createdAt))
        .limit(250);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load expenses.');
    }
  }
);

const createExpenseSchema = z.object({
  branchId: z.string().uuid(),
  category: z.enum([
    'utilities',
    'maintenance',
    'kitchen_supplies',
    'staff_salary',
    'rent_lease',
    'housekeeping',
    'security',
    'internet',
    'other',
  ]),
  title: z.string().trim().min(2).max(160),
  vendorName: z.string().trim().max(120).optional().nullable(),
  amount: z.union([z.string(), z.number()]),
  currency: z.string().trim().toUpperCase().min(3).max(8).default('NPR'),
  expenseDate: isoDateSchema,
  paymentMethod: z
    .enum(['cash', 'bank_transfer', 'esewa', 'khalti', 'fonepay', 'card', 'cheque'])
    .default('cash'),
  receiptFileId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
});

financeRouter.post(
  '/organizations/:orgId/expenses',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createExpenseSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'expense:manage',
      resourceType: 'expense',
    });
    if (!decision) return;

    const amountNorm = normalizeDecimalMoney(parsed.data.amount);
    const cents = amountNorm ? positiveMoneyToCents(amountNorm) : null;
    if (!amountNorm || !cents || cents <= 0n) {
      return res.status(400).json({
        error: {
          code: 'INVALID_MONETARY_AMOUNT',
          message: 'Expense amount must be a positive decimal greater than 0.00.',
        },
      });
    }

    try {
      const [branch] = await db
        .select({ id: branches.id })
        .from(branches)
        .where(and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId)))
        .limit(1);
      if (!branch) {
        return res.status(400).json({
          error: { code: 'INVALID_BRANCH_SCOPE', message: 'Branch does not belong to this organization.' },
        });
      }

      if (parsed.data.receiptFileId) {
        const [vaultFile] = await db
          .select({ id: secureFiles.id })
          .from(secureFiles)
          .where(
            and(
              eq(secureFiles.id, parsed.data.receiptFileId),
              eq(secureFiles.organizationId, orgId),
              eq(secureFiles.isArchived, false)
            )
          )
          .limit(1);
        if (!vaultFile) {
          return res.status(400).json({
            error: {
              code: 'INVALID_RECEIPT_FILE',
              message: 'Receipt document does not belong to this organization’s private vault.',
            },
          });
        }
      }

      const expenseCode = generateFinanceCode('EXP');
      const created = await insertOneAndFetch(db, expenses, {
        organizationId: orgId,
        branchId: parsed.data.branchId,
        expenseCode,
        category: parsed.data.category,
        title: parsed.data.title,
        vendorName: parsed.data.vendorName || null,
        amount: amountNorm,
        currency: parsed.data.currency,
        expenseDate: parsed.data.expenseDate,
        paymentMethod: parsed.data.paymentMethod,
        receiptFileId: parsed.data.receiptFileId || null,
        status: 'recorded',
        notes: parsed.data.notes || null,
        recordedByUserId: req.auth!.user.id,
        recordedByEmail: req.auth!.user.email,
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.expense_create',
        resourceType: 'expense',
        resourceId: created.id,
        metadata: {
          expenseCode,
          category: parsed.data.category,
          amount: amountNorm,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to record expense.');
    }
  }
);

const updateExpenseSchema = z.object({
  status: z.enum(['recorded', 'approved', 'voided']),
  notes: z.string().trim().max(400).nullable().optional(),
});

financeRouter.patch(
  '/expenses/:expenseId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const expenseId = parseUuid(req.params.expenseId, 'expenseId', res);
    if (!expenseId) return;

    const parsed = updateExpenseSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(expenses)
        .where(eq(expenses.id, expenseId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Expense record not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'expense:manage',
        resourceType: 'expense',
        resourceId: existing.id,
      });
      if (!decision) return;

      const updated = (await updateOneAndFetch(db, expenses, expenseId, {
        status: parsed.data.status,
        ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
        updatedAt: new Date(),
      }))!;

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.expense_status_update',
        resourceType: 'expense',
        resourceId: existing.id,
        metadata: { previousStatus: existing.status, nextStatus: parsed.data.status },
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update expense.');
    }
  }
);

// ============================================================================
// 5. FINANCIAL SUMMARY & BRANCH REPORT (EXACT BIGINT CENT ARITHMETIC)
// ============================================================================
financeRouter.get(
  '/organizations/:orgId/finance/summary',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'finance:read',
      resourceType: 'financial_summary',
    });
    if (!decision) return;

    try {
      const invConditions = [eq(invoices.organizationId, orgId)];
      const expConditions = [eq(expenses.organizationId, orgId)];

      if (decision.effectiveRole === 'resident') {
        invConditions.push(eq(invoices.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: {
              summary: computeFinancialSummary([], [], new Date().toISOString().slice(0, 10)),
              byBranch: [],
            },
          });
        }
        invConditions.push(inArray(invoices.branchId, decision.allowedBranchIds));
        expConditions.push(inArray(expenses.branchId, decision.allowedBranchIds));
      }

      const includeExpenses =
        decision.effectiveRole === 'platform_super_admin' ||
        decision.effectiveRole === 'organization_owner' ||
        decision.effectiveRole === 'manager';

      const [invRows, expRows, branchRows] = await Promise.all([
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
          .where(and(...invConditions)),
        includeExpenses
          ? db
              .select({
                branchId: expenses.branchId,
                status: expenses.status,
                amount: expenses.amount,
              })
              .from(expenses)
              .where(and(...expConditions))
          : Promise.resolve([]),
        db
          .select({ id: branches.id, name: branches.name, code: branches.code })
          .from(branches)
          .where(eq(branches.organizationId, orgId)),
      ]);

      const todayIso = new Date().toISOString().slice(0, 10);
      const summary = computeFinancialSummary(invRows, expRows, todayIso);

      const byBranch = branchRows
        .filter(
          (b) =>
            decision.allowedBranchIds === 'all' || decision.allowedBranchIds.includes(b.id)
        )
        .map((b) => {
          const bInv = invRows.filter((i) => i.branchId === b.id);
          const bExp = expRows.filter((e) => e.branchId === b.id);
          const calc = computeFinancialSummary(bInv, bExp, todayIso);
          const collectedCents = positiveMoneyToCents(calc.totalCollected) ?? 0n;
          const invoicedCents = positiveMoneyToCents(calc.totalInvoiced) ?? 0n;
          const collectionRatePct =
            invoicedCents > 0n
              ? centsToMoney((collectedCents * 10000n) / invoicedCents)
              : '0.00';
          return {
            branchId: b.id,
            branchName: b.name,
            branchCode: b.code,
            ...calc,
            collectionRatePct,
          };
        });

      return res.json({ data: { summary, byBranch, includeExpenses } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to compute financial summary.');
    }
  }
);

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

const proofDecisionSchema = z.object({
  decision: z.enum(['approved', 'rejected']),
  rejectionReason: z.string().trim().max(300).optional().nullable(),
});

// ============================================================================
// 5. RESIDENT / GUARDIAN BANK PROOFS, PDF RECEIPTS & GATEWAY-GATED DYNAMIC QR
// ============================================================================
financeRouter.get(
  '/organizations/:orgId/payment-proofs',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'payment_proof',
    });
    if (!decision) return;

    try {
      const conditions = [eq(paymentProofSubmissions.organizationId, orgId)];

      if (decision.effectiveRole === 'guardian') {
        const myLinks = await db
          .select({ residentUserId: residentGuardianLinks.residentUserId })
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
              eq(residentGuardianLinks.status, 'active')
            )
          );
        const linkedIds = myLinks.map((l) => l.residentUserId);
        if (linkedIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(paymentProofSubmissions.residentUserId, linkedIds));
      } else if (decision.effectiveRole === 'resident') {
        conditions.push(eq(paymentProofSubmissions.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(paymentProofSubmissions.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: paymentProofSubmissions.id,
          organizationId: paymentProofSubmissions.organizationId,
          branchId: paymentProofSubmissions.branchId,
          branchName: branches.name,
          invoiceId: paymentProofSubmissions.invoiceId,
          invoiceNumber: invoices.invoiceNumber,
          residentUserId: paymentProofSubmissions.residentUserId,
          residentName: users.fullName,
          submittedByUserId: paymentProofSubmissions.submittedByUserId,
          payerLabel: paymentProofSubmissions.payerLabel,
          referenceId: paymentProofSubmissions.referenceId,
          amount: paymentProofSubmissions.amount,
          currency: paymentProofSubmissions.currency,
          secureFileId: paymentProofSubmissions.secureFileId,
          status: paymentProofSubmissions.status,
          rejectionReason: paymentProofSubmissions.rejectionReason,
          reviewedAt: paymentProofSubmissions.reviewedAt,
          paymentId: paymentProofSubmissions.paymentId,
          createdAt: paymentProofSubmissions.createdAt,
        })
        .from(paymentProofSubmissions)
        .innerJoin(branches, eq(paymentProofSubmissions.branchId, branches.id))
        .innerJoin(invoices, eq(paymentProofSubmissions.invoiceId, invoices.id))
        .innerJoin(users, eq(paymentProofSubmissions.residentUserId, users.id))
        .where(and(...conditions))
        .orderBy(desc(paymentProofSubmissions.createdAt))
        .limit(200);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load payment proof submissions.');
    }
  }
);

financeRouter.post(
  '/organizations/:orgId/invoices/:invoiceId/bank-proofs',
  writeLimiter,
  proofUpload.single('receiptImage'),
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const invoiceId = parseUuid(req.params.invoiceId, 'invoiceId', res);
    if (!invoiceId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'payment_proof',
      resourceId: invoiceId,
    });
    if (!decision) return;

    const file = req.file;
    if (!file) {
      return res.status(400).json({
        error: { code: 'FILE_REQUIRED', message: 'Receipt image or PDF proof is required.' },
      });
    }
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      return res.status(400).json({
        error: {
          code: 'UNSUPPORTED_FILE_TYPE',
          message: 'Allowed receipt types are PNG, JPEG, WEBP, and PDF.',
        },
      });
    }

    const referenceId = String(req.body?.referenceId ?? '').trim();
    const rawAmount = req.body?.amount ?? req.body?.amountNpr;
    if (referenceId.length < 3 || referenceId.length > 120) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Bank transaction referenceId (3-120 chars) is required.',
        },
      });
    }

    const amountCents = positiveMoneyToCents(rawAmount);
    if (amountCents === null) {
      return res.status(400).json({
        error: {
          code: 'INVALID_AMOUNT',
          message: 'Payment proof amount must be a positive number.',
        },
      });
    }

    try {
      const [invoice] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, orgId)))
        .limit(1);

      if (!invoice) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Invoice not found.' },
        });
      }
      if (invoice.status === 'void' || invoice.status === 'paid') {
        return res.status(409).json({
          error: {
            code: 'INVOICE_NOT_PAYABLE',
            message: `Cannot submit payment proof for an invoice in '${invoice.status}' state.`,
          },
        });
      }

      if (decision.effectiveRole === 'resident' && invoice.residentUserId !== req.auth!.user.id) {
        return res.status(403).json({
          error: {
            code: 'RESIDENT_SELF_ONLY',
            message: 'Residents can only submit payment proofs for their own invoices.',
          },
        });
      }

      if (decision.effectiveRole === 'guardian') {
        const [link] = await db
          .select({ id: residentGuardianLinks.id })
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
              eq(residentGuardianLinks.residentUserId, invoice.residentUserId),
              eq(residentGuardianLinks.status, 'active')
            )
          )
          .limit(1);
        if (!link) {
          return res.status(403).json({
            error: {
              code: 'GUARDIAN_UNLINKED_RESIDENT',
              message: 'You are not actively linked to this resident.',
            },
          });
        }
      } else if (
        decision.allowedBranchIds !== 'all' &&
        !decision.allowedBranchIds.includes(invoice.branchId)
      ) {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Invoice branch is outside your authorized branch scope.',
          },
        });
      }

      const storageKey = generateStorageKey();
      const safeOriginal = sanitizeOriginalFileName(file.originalname || 'bank-proof.jpg');
      await writeVaultBuffer(storageKey, file.buffer);

      const normalizedAmount = centsToMoney(amountCents);
      const payerLabel =
        decision.effectiveRole === 'guardian'
          ? 'Guardian'
          : decision.effectiveRole === 'resident'
            ? 'Resident'
            : 'Staff';

      const created = await db.transaction(async (tx) => {
        const vaultFile = await insertOneAndFetch(tx, secureFiles, {
          organizationId: orgId,
          branchId: invoice.branchId,
          uploadedByUserId: req.auth!.user.id,
          subjectUserId: invoice.residentUserId,
          originalName: safeOriginal,
          storageKey,
          mimeType: file.mimetype,
          sizeBytes: file.size,
          category: 'billing_document',
          visibilityScope: 'guardian_billing',
        });

        const proof = await insertOneAndFetch(tx, paymentProofSubmissions, {
          organizationId: orgId,
          branchId: invoice.branchId,
          invoiceId: invoice.id,
          residentUserId: invoice.residentUserId,
          submittedByUserId: req.auth!.user.id,
          payerLabel,
          referenceId,
          amount: normalizedAmount,
          currency: invoice.currency,
          secureFileId: vaultFile.id,
          status: 'pending_verification',
        });

        return proof;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: invoice.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'finance.bank_proof_submitted',
        resourceType: 'payment_proof',
        resourceId: created.id,
        metadata: { invoiceId: invoice.id, referenceId, amount: normalizedAmount },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to submit bank payment proof.');
    }
  }
);

financeRouter.post(
  '/organizations/:orgId/payment-proofs/:proofId/decision',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const proofId = parseUuid(req.params.proofId, 'proofId', res);
    if (!proofId) return;

    const parsed = proofDecisionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [preview] = await db
        .select()
        .from(paymentProofSubmissions)
        .where(
          and(
            eq(paymentProofSubmissions.id, proofId),
            eq(paymentProofSubmissions.organizationId, orgId)
          )
        )
        .limit(1);

      if (!preview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Payment proof submission not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgId,
        branchId: preview.branchId,
        capability: 'payment:record',
        resourceType: 'payment_proof',
        resourceId: proofId,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [lockedProof] = await tx
          .select()
          .from(paymentProofSubmissions)
          .where(eq(paymentProofSubmissions.id, proofId))
          .for('update');

        const decisionCheck = validatePaymentProofDecision({
          currentStatus: lockedProof.status,
          decision: parsed.data.decision,
          rejectionReason: parsed.data.rejectionReason,
        });
        if (!decisionCheck.ok) {
          return { ok: false as const, status: 409, code: decisionCheck.code, message: decisionCheck.message };
        }

        const now = new Date();
        if (parsed.data.decision === 'rejected') {
          const rejected = (await updateOneAndFetch(tx, paymentProofSubmissions, proofId, {
            status: 'rejected',
            rejectionReason: parsed.data.rejectionReason!.trim(),
            reviewedByUserId: req.auth!.user.id,
            reviewedAt: now,
            updatedAt: now,
          }))!;
          return { ok: true as const, proof: rejected, payment: null };
        }

        const [lockedInvoice] = await tx
          .select()
          .from(invoices)
          .where(eq(invoices.id, lockedProof.invoiceId))
          .for('update');

        const calc = applyPaymentToInvoice({
          invoiceStatus: lockedInvoice.status,
          totalAmount: lockedInvoice.totalAmount,
          currentPaidAmount: lockedInvoice.paidAmount,
          paymentAmount: lockedProof.amount,
        });

        if (!calc.valid) {
          return {
            ok: false as const,
            status: 409,
            code: calc.code || 'PAYMENT_REJECTED',
            message: calc.message || 'Invoice cannot accept this payment amount.',
          };
        }

        const receiptNumber = generateFinanceCode('RCP');
        const payment = await insertOneAndFetch(tx, payments, {
          organizationId: lockedInvoice.organizationId,
          branchId: lockedInvoice.branchId,
          invoiceId: lockedInvoice.id,
          residentUserId: lockedInvoice.residentUserId,
          receiptNumber,
          amount: calc.normalizedPayment!,
          currency: lockedInvoice.currency,
          paymentMethod: 'bank_transfer',
          referenceNumber: lockedProof.referenceId,
          paidAt: now,
          notes: `Verified bank proof (${lockedProof.payerLabel})`,
          recordedByUserId: req.auth!.user.id,
          recordedByEmail: req.auth!.user.email,
        });

        await tx
          .update(invoices)
          .set({
            paidAmount: calc.newPaidAmount!,
            balanceDue: calc.newBalanceDue!,
            status: calc.newStatus!,
            updatedAt: now,
          })
          .where(eq(invoices.id, lockedInvoice.id));

        const approved = (await updateOneAndFetch(tx, paymentProofSubmissions, proofId, {
          status: 'approved',
          reviewedByUserId: req.auth!.user.id,
          reviewedAt: now,
          paymentId: payment.id,
          updatedAt: now,
        }))!;

        await notifyBillingParties(tx, {
          organizationId: lockedInvoice.organizationId,
          branchId: lockedInvoice.branchId,
          residentUserId: lockedInvoice.residentUserId,
          senderUserId: req.auth!.user.id,
          title: `Bank Proof Verified: ${receiptNumber}`,
          message: `Payment of ${lockedInvoice.currency} ${calc.normalizedPayment} for ${lockedInvoice.invoiceNumber} has been verified.`,
        });

        return { ok: true as const, proof: approved, payment };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: preview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: `finance.bank_proof_${parsed.data.decision}`,
        resourceType: 'payment_proof',
        resourceId: proofId,
        metadata: { invoiceId: preview.invoiceId, paymentId: result.payment?.id ?? null },
        req,
      });

      return res.json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to process bank payment proof decision.');
    }
  }
);

financeRouter.get(
  '/organizations/:orgId/invoices/:invoiceId/receipt.pdf',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;
    const invoiceId = parseUuid(req.params.invoiceId, 'invoiceId', res);
    if (!invoiceId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'invoice_receipt',
      resourceId: invoiceId,
    });
    if (!decision) return;

    try {
      const [row] = await db
        .select({
          invoice: invoices,
          orgName: organizations.name,
          branchName: branches.name,
          residentName: users.fullName,
          residentEmail: users.email,
        })
        .from(invoices)
        .innerJoin(organizations, eq(invoices.organizationId, organizations.id))
        .innerJoin(branches, eq(invoices.branchId, branches.id))
        .innerJoin(users, eq(invoices.residentUserId, users.id))
        .where(and(eq(invoices.id, invoiceId), eq(invoices.organizationId, orgId)))
        .limit(1);

      if (!row) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Invoice not found.' },
        });
      }

      if (decision.effectiveRole === 'resident' && row.invoice.residentUserId !== req.auth!.user.id) {
        return res.status(403).json({
          error: { code: 'RESIDENT_SELF_ONLY', message: 'Access denied to another resident invoice.' },
        });
      }

      if (decision.effectiveRole === 'guardian') {
        const [link] = await db
          .select({ id: residentGuardianLinks.id })
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
              eq(residentGuardianLinks.residentUserId, row.invoice.residentUserId),
              eq(residentGuardianLinks.status, 'active')
            )
          )
          .limit(1);
        if (!link) {
          return res.status(403).json({
            error: { code: 'GUARDIAN_UNLINKED_RESIDENT', message: 'Resident is not linked to your guardian account.' },
          });
        }
      } else if (
        decision.allowedBranchIds !== 'all' &&
        !decision.allowedBranchIds.includes(row.invoice.branchId)
      ) {
        return res.status(403).json({
          error: { code: 'CROSS_BRANCH_DENIED', message: 'Invoice is outside your authorized branch scope.' },
        });
      }

      const invoicePayments = await db
        .select()
        .from(payments)
        .where(eq(payments.invoiceId, invoiceId))
        .orderBy(desc(payments.paidAt));

      const lines = [
        `${row.orgName} - Official Fee Statement & Receipt`,
        `Branch: ${row.branchName}`,
        `Invoice: ${row.invoice.invoiceNumber} (${row.invoice.billingMonth})`,
        `Resident: ${row.residentName} (${row.residentEmail})`,
        `Status: ${row.invoice.status.toUpperCase()}`,
        `Issue Date: ${row.invoice.issueDate}   Due Date: ${row.invoice.dueDate}`,
        `Base Amount: ${row.invoice.currency} ${row.invoice.baseAmount}`,
        `Adjustments: ${row.invoice.currency} ${row.invoice.adjustmentAmount}`,
        `Total Amount: ${row.invoice.currency} ${row.invoice.totalAmount}`,
        `Paid Amount: ${row.invoice.currency} ${row.invoice.paidAmount}`,
        `Balance Due: ${row.invoice.currency} ${row.invoice.balanceDue}`,
        '--- Payments Recorded ---',
        ...(invoicePayments.length > 0
          ? invoicePayments.map(
              (p) =>
                `${p.receiptNumber} | ${p.paymentMethod} | ${p.currency} ${p.amount} | ${p.paidAt.toISOString().slice(0, 10)}`
            )
          : ['No verified payments recorded yet.']),
      ];

      const pdfBuffer = buildReceiptPdfBuffer(lines);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${row.invoice.invoiceNumber}-receipt.pdf"`
      );
      return res.send(pdfBuffer);
    } catch (error) {
      return handleServerError(res, error, 'Failed to generate receipt PDF.');
    }
  }
);

financeRouter.post(
  '/organizations/:orgId/payments/dynamic-qr',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const callerIsGuardian = isCallerGuardianForOrg(req, orgId);
    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: callerIsGuardian ? 'finance:guardian_read' : 'finance:read',
      resourceType: 'dynamic_qr',
    });
    if (!decision) return;

    if (!process.env.PAYMENT_GATEWAY_PROVIDER) {
      return res.status(501).json({
        error: {
          code: 'PAYMENT_GATEWAY_NOT_CONFIGURED',
          message:
            'Dynamic QR payment gateway credentials are not configured. Submit a verified bank transfer proof instead.',
        },
      });
    }

    return res.status(501).json({
      error: {
        code: 'PAYMENT_GATEWAY_NOT_IMPLEMENTED',
        message: 'Live merchant QR signing requires gateway adapter configuration.',
      },
    });
  }
);

export default financeRouter;
