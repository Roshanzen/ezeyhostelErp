import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import { insertOneAndFetch, isDuplicateKeyError, updateOneAndFetch } from '../db/mysqlHelpers.ts';
import {
  accommodationCategories,
  admissionApplications,
  bedAllocations,
  beds,
  branches,
  buildings,
  floors,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  residentGuardianLinks,
  residentLifecycleEvents,
  residentProfiles,
  rooms,
  secureFiles,
  users,
} from '../db/schema.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import {
  computeManualDepositSettlement,
  sortIdsForDeterministicLock,
  validateAdmissionStatusTransition,
  validateBedTransferEligibility,
  validateCheckInEligibility,
} from './admissionRules.ts';
import { normalizeDecimalMoney, resolveEffectiveMonthlyRent } from './hostelRules.ts';
import { createRateLimiter } from './rateLimit.ts';

const admissionRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'admission_write',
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
        code: 'CONCURRENCY_OR_DUPLICATE_CONFLICT',
        message:
          'A conflicting active record already exists (for example, the bed or resident already has an active allocation).',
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

function generateBusinessCode(prefix: string): string {
  const now = new Date();
  const ym = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `${prefix}-${ym}-${rand}`;
}

async function notifyResidentAndGuardians(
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
      category: 'operations' as const,
      priority: params.priority ?? 'normal',
      title: params.title,
      message: params.message,
    }))
  );
}

// ============================================================================
// 1. ADMISSION APPLICATIONS
// ============================================================================
admissionRouter.get(
  '/organizations/:orgId/admissions',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'admission:read',
      resourceType: 'admission_application',
    });
    if (!decision) return;

    try {
      const conditions = [eq(admissionApplications.organizationId, orgId)];

      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(admissionApplications.applicantEmail, req.auth!.user.email.toLowerCase()));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(admissionApplications.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: admissionApplications.id,
          organizationId: admissionApplications.organizationId,
          branchId: admissionApplications.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          applicationCode: admissionApplications.applicationCode,
          applicantUserId: admissionApplications.applicantUserId,
          applicantName: admissionApplications.applicantName,
          applicantEmail: admissionApplications.applicantEmail,
          applicantPhone: admissionApplications.applicantPhone,
          gender: admissionApplications.gender,
          institutionOrEmployer: admissionApplications.institutionOrEmployer,
          emergencyContactName: admissionApplications.emergencyContactName,
          emergencyContactPhone: admissionApplications.emergencyContactPhone,
          preferredCategoryId: admissionApplications.preferredCategoryId,
          preferredCategoryName: accommodationCategories.name,
          plannedMoveInDate: admissionApplications.plannedMoveInDate,
          agreedMonthlyRent: admissionApplications.agreedMonthlyRent,
          securityDeposit: admissionApplications.securityDeposit,
          admissionFee: admissionApplications.admissionFee,
          currency: admissionApplications.currency,
          kycDocumentType: admissionApplications.kycDocumentType,
          kycDocumentRef: admissionApplications.kycDocumentRef,
          kycFileId: admissionApplications.kycFileId,
          kycFileName: secureFiles.originalName,
          kycStatus: admissionApplications.kycStatus,
          kycVerifiedAt: admissionApplications.kycVerifiedAt,
          status: admissionApplications.status,
          reviewNotes: admissionApplications.reviewNotes,
          reviewedAt: admissionApplications.reviewedAt,
          checkedInAt: admissionApplications.checkedInAt,
          checkedInBedId: admissionApplications.checkedInBedId,
          createdAt: admissionApplications.createdAt,
          updatedAt: admissionApplications.updatedAt,
        })
        .from(admissionApplications)
        .innerJoin(branches, eq(admissionApplications.branchId, branches.id))
        .leftJoin(
          accommodationCategories,
          eq(admissionApplications.preferredCategoryId, accommodationCategories.id)
        )
        .leftJoin(secureFiles, eq(admissionApplications.kycFileId, secureFiles.id))
        .where(and(...conditions))
        .orderBy(desc(admissionApplications.createdAt));

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load admission applications.');
    }
  }
);

const createAdmissionSchema = z.object({
  branchId: z.string().uuid(),
  applicantName: z.string().trim().min(2).max(120),
  applicantEmail: z.string().trim().email().toLowerCase(),
  applicantPhone: z.string().trim().max(32).optional().nullable(),
  gender: z.enum(['male', 'female', 'other', 'unspecified']).default('unspecified'),
  institutionOrEmployer: z.string().trim().max(160).optional().nullable(),
  emergencyContactName: z.string().trim().min(2).max(120),
  emergencyContactPhone: z.string().trim().min(5).max(32),
  preferredCategoryId: z.string().uuid().optional().nullable(),
  plannedMoveInDate: isoDateSchema,
  agreedMonthlyRent: z.union([z.string(), z.number()]),
  securityDeposit: z.union([z.string(), z.number()]).optional().default('0.00'),
  admissionFee: z.union([z.string(), z.number()]).optional().default('0.00'),
  currency: z.string().trim().toUpperCase().min(3).max(8).default('NPR'),
  kycDocumentType: z.string().trim().max(60).optional().nullable(),
  kycDocumentRef: z.string().trim().max(80).optional().nullable(),
  kycFileId: z.string().uuid().optional().nullable(),
  reviewNotes: z.string().trim().max(500).optional().nullable(),
});

admissionRouter.post(
  '/organizations/:orgId/admissions',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createAdmissionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'admission:manage',
      resourceType: 'admission_application',
    });
    if (!decision) return;

    const rent = normalizeDecimalMoney(parsed.data.agreedMonthlyRent);
    const deposit = normalizeDecimalMoney(parsed.data.securityDeposit);
    const admFee = normalizeDecimalMoney(parsed.data.admissionFee);
    if (!rent || !deposit || !admFee) {
      return res.status(400).json({
        error: {
          code: 'INVALID_MONETARY_AMOUNT',
          message: 'Monthly rent, security deposit, and admission fee must be valid non-negative decimal amounts.',
        },
      });
    }

    try {
      const [branch] = await db
        .select()
        .from(branches)
        .where(and(eq(branches.id, parsed.data.branchId), eq(branches.organizationId, orgId)))
        .limit(1);
      if (!branch) {
        return res.status(400).json({
          error: { code: 'INVALID_BRANCH_SCOPE', message: 'Branch does not belong to this organization.' },
        });
      }

      if (parsed.data.preferredCategoryId) {
        const [cat] = await db
          .select({ id: accommodationCategories.id })
          .from(accommodationCategories)
          .where(
            and(
              eq(accommodationCategories.id, parsed.data.preferredCategoryId),
              eq(accommodationCategories.organizationId, orgId)
            )
          )
          .limit(1);
        if (!cat) {
          return res.status(400).json({
            error: {
              code: 'INVALID_CATEGORY',
              message: 'Selected accommodation category does not belong to this organization.',
            },
          });
        }
      }

      if (parsed.data.kycFileId) {
        const [kycFile] = await db
          .select({ id: secureFiles.id })
          .from(secureFiles)
          .where(
            and(
              eq(secureFiles.id, parsed.data.kycFileId),
              eq(secureFiles.organizationId, orgId),
              eq(secureFiles.isArchived, false)
            )
          )
          .limit(1);
        if (!kycFile) {
          return res.status(400).json({
            error: {
              code: 'INVALID_KYC_FILE',
              message: 'Attached KYC document was not found in this organization’s private vault.',
            },
          });
        }
      }

      const [existingUser] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, parsed.data.applicantEmail))
        .limit(1);

      const applicationCode = generateBusinessCode('ADM');

      const created = await db.transaction(async (tx) => {
        const app = await insertOneAndFetch(tx, admissionApplications, {
          organizationId: orgId,
          branchId: parsed.data.branchId,
          applicationCode,
          applicantUserId: existingUser?.id ?? null,
          applicantName: parsed.data.applicantName,
          applicantEmail: parsed.data.applicantEmail,
          applicantPhone: parsed.data.applicantPhone || null,
          gender: parsed.data.gender,
          institutionOrEmployer: parsed.data.institutionOrEmployer || null,
          emergencyContactName: parsed.data.emergencyContactName,
          emergencyContactPhone: parsed.data.emergencyContactPhone,
          preferredCategoryId: parsed.data.preferredCategoryId || null,
          plannedMoveInDate: parsed.data.plannedMoveInDate,
          agreedMonthlyRent: rent,
          securityDeposit: deposit,
          admissionFee: admFee,
          currency: parsed.data.currency,
          kycDocumentType: parsed.data.kycDocumentType || null,
          kycDocumentRef: parsed.data.kycDocumentRef || null,
          kycFileId: parsed.data.kycFileId || null,
          kycStatus: 'pending',
          status: 'submitted',
          reviewNotes: parsed.data.reviewNotes || null,
          createdByUserId: req.auth!.user.id,
        });

        await tx.insert(residentLifecycleEvents).values({
          organizationId: orgId,
          branchId: parsed.data.branchId,
          residentUserId: existingUser?.id ?? null,
          admissionApplicationId: app.id,
          eventType: 'application_submitted',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Admission application ${applicationCode} submitted for ${parsed.data.applicantName} (${branch.name}).`,
          metadata: {
            applicationCode,
            plannedMoveInDate: parsed.data.plannedMoveInDate,
            agreedMonthlyRent: rent,
            securityDeposit: deposit,
          },
        });

        return app;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: parsed.data.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'admission.create',
        resourceType: 'admission_application',
        resourceId: created.id,
        metadata: { applicationCode, applicantEmail: parsed.data.applicantEmail },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to create admission application.');
    }
  }
);

const updateAdmissionSchema = z.object({
  status: z
    .enum(['submitted', 'under_review', 'approved', 'checked_in', 'rejected', 'withdrawn', 'checked_out'])
    .optional(),
  kycStatus: z.enum(['pending', 'verified', 'rejected']).optional(),
  kycDocumentType: z.string().trim().max(60).nullable().optional(),
  kycDocumentRef: z.string().trim().max(80).nullable().optional(),
  kycFileId: z.string().uuid().nullable().optional(),
  reviewNotes: z.string().trim().max(500).nullable().optional(),
});

admissionRouter.patch(
  '/admissions/:admissionId',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const admissionId = parseUuid(req.params.admissionId, 'admissionId', res);
    if (!admissionId) return;

    const parsed = updateAdmissionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(admissionApplications)
        .where(eq(admissionApplications.id, admissionId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Admission application not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'admission:manage',
        resourceType: 'admission_application',
        resourceId: existing.id,
      });
      if (!decision) return;

      if (parsed.data.status) {
        const transition = validateAdmissionStatusTransition(existing.status, parsed.data.status);
        if (!transition.valid) {
          return res.status(409).json({
            error: {
              code: transition.code || 'INVALID_ADMISSION_TRANSITION',
              message: transition.message || 'Invalid admission status transition.',
            },
          });
        }
      }

      if (parsed.data.kycFileId) {
        const [kycFile] = await db
          .select({ id: secureFiles.id })
          .from(secureFiles)
          .where(
            and(
              eq(secureFiles.id, parsed.data.kycFileId),
              eq(secureFiles.organizationId, existing.organizationId),
              eq(secureFiles.isArchived, false)
            )
          )
          .limit(1);
        if (!kycFile) {
          return res.status(400).json({
            error: {
              code: 'INVALID_KYC_FILE',
              message: 'KYC document does not belong to this organization’s private vault.',
            },
          });
        }
      }

      const now = new Date();
      const updated = await db.transaction(async (tx) => {
        const row = (await updateOneAndFetch(tx, admissionApplications, admissionId, {
          ...(parsed.data.status !== undefined
            ? {
                status: parsed.data.status,
                reviewedByUserId: req.auth!.user.id,
                reviewedAt: now,
              }
            : {}),
          ...(parsed.data.kycStatus !== undefined
            ? {
                kycStatus: parsed.data.kycStatus,
                kycVerifiedByUserId:
                  parsed.data.kycStatus === 'verified' ? req.auth!.user.id : existing.kycVerifiedByUserId,
                kycVerifiedAt:
                  parsed.data.kycStatus === 'verified' ? now : existing.kycVerifiedAt,
              }
            : {}),
          ...(parsed.data.kycDocumentType !== undefined
            ? { kycDocumentType: parsed.data.kycDocumentType }
            : {}),
          ...(parsed.data.kycDocumentRef !== undefined
            ? { kycDocumentRef: parsed.data.kycDocumentRef }
            : {}),
          ...(parsed.data.kycFileId !== undefined ? { kycFileId: parsed.data.kycFileId } : {}),
          ...(parsed.data.reviewNotes !== undefined
            ? { reviewNotes: parsed.data.reviewNotes }
            : {}),
          updatedAt: now,
        }))!;

        if (parsed.data.kycStatus && parsed.data.kycStatus !== existing.kycStatus) {
          await tx.insert(residentLifecycleEvents).values({
            organizationId: existing.organizationId,
            branchId: existing.branchId,
            residentUserId: existing.applicantUserId,
            admissionApplicationId: existing.id,
            eventType: 'kyc_updated',
            actorUserId: req.auth!.user.id,
            actorEmail: req.auth!.user.email,
            summary: `KYC verification marked '${parsed.data.kycStatus}' for ${existing.applicantName} (${existing.applicationCode}).`,
            metadata: { previousKyc: existing.kycStatus, nextKyc: parsed.data.kycStatus },
          });
        }

        if (parsed.data.status && parsed.data.status !== existing.status) {
          const eventType =
            parsed.data.status === 'approved'
              ? 'application_approved'
              : parsed.data.status === 'rejected'
                ? 'application_rejected'
                : parsed.data.status === 'withdrawn'
                  ? 'application_withdrawn'
                  : 'kyc_updated';

          await tx.insert(residentLifecycleEvents).values({
            organizationId: existing.organizationId,
            branchId: existing.branchId,
            residentUserId: existing.applicantUserId,
            admissionApplicationId: existing.id,
            eventType,
            actorUserId: req.auth!.user.id,
            actorEmail: req.auth!.user.email,
            summary: `Application ${existing.applicationCode} transitioned from '${existing.status}' to '${parsed.data.status}'.`,
            metadata: {
              previousStatus: existing.status,
              nextStatus: parsed.data.status,
              reviewNotes: parsed.data.reviewNotes ?? null,
            },
          });
        }

        return row;
      });

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'admission.update',
        resourceType: 'admission_application',
        resourceId: existing.id,
        metadata: parsed.data,
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to update admission application.');
    }
  }
);

// ============================================================================
// 2. TRANSACTION-SAFE CHECK-IN (APPLICATION + PROFILE + LOCKED BED ALLOCATION)
// ============================================================================
const checkInSchema = z.object({
  bedId: z.string().uuid(),
  overrideKycCheck: z.boolean().optional().default(false),
  notes: z.string().trim().max(400).optional().nullable(),
});

admissionRouter.post(
  '/admissions/:admissionId/check-in',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const admissionId = parseUuid(req.params.admissionId, 'admissionId', res);
    if (!admissionId) return;

    const parsed = checkInSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [appPreview] = await db
        .select()
        .from(admissionApplications)
        .where(eq(admissionApplications.id, admissionId))
        .limit(1);

      if (!appPreview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Admission application not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: appPreview.organizationId,
        branchId: appPreview.branchId,
        capability: 'admission:manage',
        resourceType: 'admission_application',
        resourceId: appPreview.id,
      });
      if (!decision) return;

      const canOverrideKyc =
        decision.effectiveRole === 'platform_super_admin' ||
        decision.effectiveRole === 'organization_owner' ||
        decision.effectiveRole === 'manager';

      if (parsed.data.overrideKycCheck && !canOverrideKyc) {
        return res.status(403).json({
          error: {
            code: 'KYC_OVERRIDE_DENIED',
            message: 'Only Managers or Organization Owners may override pending KYC during check-in.',
          },
        });
      }

      const result = await db.transaction(async (tx) => {
        // Lock admission row first, then target bed row
        const [lockedApp] = await tx
          .select()
          .from(admissionApplications)
          .where(eq(admissionApplications.id, admissionId))
          .for('update');

        if (!lockedApp) {
          return {
            ok: false as const,
            status: 404,
            code: 'NOT_FOUND',
            message: 'Admission application not found.',
          };
        }

        const [lockedBed] = await tx
          .select()
          .from(beds)
          .where(
            and(
              eq(beds.id, parsed.data.bedId),
              eq(beds.organizationId, lockedApp.organizationId)
            )
          )
          .for('update');

        if (!lockedBed) {
          return {
            ok: false as const,
            status: 404,
            code: 'BED_NOT_FOUND',
            message: 'Selected bed was not found in this organization.',
          };
        }

        const [room] = await tx
          .select()
          .from(rooms)
          .where(eq(rooms.id, lockedBed.roomId))
          .limit(1);
        const [building] = room
          ? await tx
              .select()
              .from(buildings)
              .where(eq(buildings.id, room.buildingId))
              .limit(1)
          : [];
        const [category] = room
          ? await tx
              .select()
              .from(accommodationCategories)
              .where(eq(accommodationCategories.id, room.categoryId))
              .limit(1)
          : [];

        if (!room || !building || !category) {
          return {
            ok: false as const,
            status: 409,
            code: 'INVALID_BED_HIERARCHY',
            message: 'Selected bed is missing a valid room, building, or pricing category.',
          };
        }

        // Resolve or create resident user
        let [residentUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, lockedApp.applicantEmail.toLowerCase()))
          .limit(1);

        if (!residentUser) {
          residentUser = await insertOneAndFetch(tx, users, {
            uid: `pending:${crypto.randomUUID()}`,
            email: lockedApp.applicantEmail.toLowerCase(),
            fullName: lockedApp.applicantName,
            phone: lockedApp.applicantPhone || null,
            isActive: true,
          });
        } else if (!residentUser.isActive) {
          return {
            ok: false as const,
            status: 409,
            code: 'RESIDENT_ACCOUNT_INACTIVE',
            message: 'Applicant user account is deactivated and cannot be checked in.',
          };
        }

        // Check existing org membership — never downgrade staff/owner to resident
        const [existingMembership] = await tx
          .select()
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, lockedApp.organizationId),
              eq(organizationMemberships.userId, residentUser.id)
            )
          )
          .limit(1);

        if (
          existingMembership &&
          existingMembership.status !== 'revoked' &&
          existingMembership.role !== 'resident'
        ) {
          return {
            ok: false as const,
            status: 409,
            code: 'APPLICANT_HAS_NON_RESIDENT_ROLE',
            message: `Email '${lockedApp.applicantEmail}' is currently assigned the '${existingMembership.role}' role in this organization.`,
          };
        }

        const [existingActiveAlloc] = await tx
          .select({ id: bedAllocations.id })
          .from(bedAllocations)
          .where(
            and(
              eq(bedAllocations.organizationId, lockedApp.organizationId),
              eq(bedAllocations.residentUserId, residentUser.id),
              eq(bedAllocations.status, 'active')
            )
          )
          .limit(1);

        const eligibility = validateCheckInEligibility({
          admissionStatus: lockedApp.status,
          kycStatus: lockedApp.kycStatus,
          requireKycVerified: !parsed.data.overrideKycCheck,
          bedStatus: lockedBed.status,
          roomStatus: room.status,
          buildingStatus: building.status,
          admissionBranchId: lockedApp.branchId,
          bedBranchId: lockedBed.branchId,
          residentAlreadyHasActiveBed: Boolean(existingActiveAlloc),
        });

        if (!eligibility.allowed) {
          return {
            ok: false as const,
            status: 409,
            code: eligibility.code || 'CHECKIN_REJECTED',
            message: eligibility.message || 'Check-in rejected.',
          };
        }

        const now = new Date();

        // Ensure active resident membership + branch scope
        await tx
          .insert(organizationMemberships)
          .values({
            organizationId: lockedApp.organizationId,
            userId: residentUser.id,
            role: 'resident',
            status: 'active',
            grantedByUserId: req.auth!.user.id,
          })
          .onDuplicateKeyUpdate({
            set: {
              role: 'resident',
              status: 'active',
              revokedAt: null,
              updatedAt: now,
            },
          });

        const [membership] = await tx
          .select()
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, lockedApp.organizationId),
              eq(organizationMemberships.userId, residentUser.id)
            )
          )
          .limit(1);

        await tx
          .insert(membershipBranchScopes)
          .ignore()
          .values({
            organizationId: lockedApp.organizationId,
            membershipId: membership!.id,
            branchId: lockedApp.branchId,
            grantedByUserId: req.auth!.user.id,
          });

        const effectiveRent =
          lockedApp.agreedMonthlyRent && Number(lockedApp.agreedMonthlyRent) > 0
            ? lockedApp.agreedMonthlyRent
            : resolveEffectiveMonthlyRent(
                lockedBed.monthlyRentOverride,
                room.monthlyRentOverride,
                category.monthlyRent
              );

        // Create locked bed allocation (unique activeBedLock + activeResidentLock)
        const allocation = await insertOneAndFetch(tx, bedAllocations, {
          organizationId: lockedApp.organizationId,
          branchId: lockedApp.branchId,
          bedId: lockedBed.id,
          roomId: lockedBed.roomId,
          residentUserId: residentUser.id,
          allocatedByUserId: req.auth!.user.id,
          status: 'active',
          activeBedLock: lockedBed.id,
          activeResidentLock: `${lockedApp.organizationId}:${residentUser.id}`,
          effectiveMonthlyRent: effectiveRent,
          startedAt: now,
        });

        await tx
          .update(beds)
          .set({
            status: 'occupied',
            currentOccupantUserId: residentUser.id,
            occupiedAt: now,
            updatedAt: now,
          })
          .where(eq(beds.id, lockedBed.id));

        const residentCode = generateBusinessCode('RES');
        await tx
          .insert(residentProfiles)
          .values({
            organizationId: lockedApp.organizationId,
            branchId: lockedApp.branchId,
            userId: residentUser.id,
            residentCode,
            admissionApplicationId: lockedApp.id,
            status: 'active',
            gender: lockedApp.gender,
            institutionOrEmployer: lockedApp.institutionOrEmployer,
            emergencyContactName: lockedApp.emergencyContactName,
            emergencyContactPhone: lockedApp.emergencyContactPhone,
            idDocumentType: lockedApp.kycDocumentType,
            idDocumentRef: lockedApp.kycDocumentRef,
            kycStatus: lockedApp.kycStatus,
            kycFileId: lockedApp.kycFileId,
            checkInDate: now,
            agreedMonthlyRent: effectiveRent,
            securityDepositHeld: lockedApp.securityDeposit,
            currency: lockedApp.currency,
          })
          .onDuplicateKeyUpdate({
            set: {
              branchId: lockedApp.branchId,
              admissionApplicationId: lockedApp.id,
              status: 'active',
              gender: lockedApp.gender,
              institutionOrEmployer: lockedApp.institutionOrEmployer,
              emergencyContactName: lockedApp.emergencyContactName,
              emergencyContactPhone: lockedApp.emergencyContactPhone,
              idDocumentType: lockedApp.kycDocumentType,
              idDocumentRef: lockedApp.kycDocumentRef,
              kycStatus: lockedApp.kycStatus,
              kycFileId: lockedApp.kycFileId,
              checkInDate: now,
              noticeDate: null,
              expectedCheckOutDate: null,
              checkedOutAt: null,
              depositRefundedAmount: null,
              manualDeductionAmount: null,
              checkOutNotes: null,
              agreedMonthlyRent: effectiveRent,
              securityDepositHeld: lockedApp.securityDeposit,
              currency: lockedApp.currency,
              updatedAt: now,
            },
          });

        const [profile] = await tx
          .select()
          .from(residentProfiles)
          .where(
            and(
              eq(residentProfiles.organizationId, lockedApp.organizationId),
              eq(residentProfiles.userId, residentUser.id)
            )
          )
          .limit(1);

        await tx
          .update(admissionApplications)
          .set({
            applicantUserId: residentUser.id,
            status: 'checked_in',
            checkedInAt: now,
            checkedInBedId: lockedBed.id,
            updatedAt: now,
          })
          .where(eq(admissionApplications.id, lockedApp.id));

        await tx.insert(residentLifecycleEvents).values({
          organizationId: lockedApp.organizationId,
          branchId: lockedApp.branchId,
          residentUserId: residentUser.id,
          admissionApplicationId: lockedApp.id,
          eventType: 'checked_in',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `${lockedApp.applicantName} checked into ${building.code} · Room ${room.roomNumber} · Bed ${lockedBed.bedCode}.`,
          metadata: {
            residentCode: profile.residentCode,
            bedId: lockedBed.id,
            roomNumber: room.roomNumber,
            bedCode: lockedBed.bedCode,
            effectiveMonthlyRent: effectiveRent,
            kycOverridden: parsed.data.overrideKycCheck,
            notes: parsed.data.notes ?? null,
          },
        });

        await notifyResidentAndGuardians(tx, {
          organizationId: lockedApp.organizationId,
          branchId: lockedApp.branchId,
          residentUserId: residentUser.id,
          senderUserId: req.auth!.user.id,
          title: 'Resident Check-In Confirmed',
          message: `${lockedApp.applicantName} has been checked into Room ${room.roomNumber}, Bed ${lockedBed.bedCode} at ${lockedApp.currency} ${effectiveRent}/mo.`,
          priority: 'normal',
        });

        return { ok: true as const, profile, allocation };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: appPreview.organizationId,
        branchId: appPreview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'admission.check_in',
        resourceType: 'resident_profile',
        resourceId: result.profile.id,
        metadata: {
          admissionId,
          bedId: parsed.data.bedId,
          allocationId: result.allocation.id,
          kycOverridden: parsed.data.overrideKycCheck,
        },
        req,
      });

      return res.status(201).json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to complete resident check-in.');
    }
  }
);

// ============================================================================
// 3. RESIDENT ROSTER, NOTICE, DEADLOCK-SAFE BED TRANSFER & CHECK-OUT
// ============================================================================
admissionRouter.get(
  '/organizations/:orgId/residents',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'resident:read',
      resourceType: 'resident_profile',
    });
    if (!decision) return;

    try {
      const conditions = [eq(residentProfiles.organizationId, orgId)];

      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(residentProfiles.userId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(residentProfiles.branchId, decision.allowedBranchIds));
      }

      const profiles = await db
        .select({
          id: residentProfiles.id,
          organizationId: residentProfiles.organizationId,
          branchId: residentProfiles.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          userId: residentProfiles.userId,
          fullName: users.fullName,
          email: users.email,
          phone: users.phone,
          residentCode: residentProfiles.residentCode,
          admissionApplicationId: residentProfiles.admissionApplicationId,
          status: residentProfiles.status,
          gender: residentProfiles.gender,
          institutionOrEmployer: residentProfiles.institutionOrEmployer,
          emergencyContactName: residentProfiles.emergencyContactName,
          emergencyContactPhone: residentProfiles.emergencyContactPhone,
          idDocumentType: residentProfiles.idDocumentType,
          idDocumentRef: residentProfiles.idDocumentRef,
          kycStatus: residentProfiles.kycStatus,
          kycFileId: residentProfiles.kycFileId,
          checkInDate: residentProfiles.checkInDate,
          noticeDate: residentProfiles.noticeDate,
          expectedCheckOutDate: residentProfiles.expectedCheckOutDate,
          checkedOutAt: residentProfiles.checkedOutAt,
          agreedMonthlyRent: residentProfiles.agreedMonthlyRent,
          securityDepositHeld: residentProfiles.securityDepositHeld,
          depositRefundedAmount: residentProfiles.depositRefundedAmount,
          manualDeductionAmount: residentProfiles.manualDeductionAmount,
          currency: residentProfiles.currency,
          checkOutNotes: residentProfiles.checkOutNotes,
          createdAt: residentProfiles.createdAt,
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .innerJoin(branches, eq(residentProfiles.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(residentProfiles.createdAt));

      const userIds = profiles.map((p) => p.userId);
      const activeAllocRows =
        userIds.length > 0
          ? await db
              .select({
                residentUserId: bedAllocations.residentUserId,
                allocationId: bedAllocations.id,
                bedId: beds.id,
                bedCode: beds.bedCode,
                roomId: rooms.id,
                roomNumber: rooms.roomNumber,
                buildingName: buildings.name,
                buildingCode: buildings.code,
                floorLabel: floors.label,
                effectiveMonthlyRent: bedAllocations.effectiveMonthlyRent,
              })
              .from(bedAllocations)
              .innerJoin(beds, eq(bedAllocations.bedId, beds.id))
              .innerJoin(rooms, eq(beds.roomId, rooms.id))
              .innerJoin(buildings, eq(rooms.buildingId, buildings.id))
              .innerJoin(floors, eq(rooms.floorId, floors.id))
              .where(
                and(
                  eq(bedAllocations.organizationId, orgId),
                  eq(bedAllocations.status, 'active'),
                  inArray(bedAllocations.residentUserId, userIds)
                )
              )
          : [];

      const guardianRows =
        userIds.length > 0
          ? await db
              .select({
                linkId: residentGuardianLinks.id,
                residentUserId: residentGuardianLinks.residentUserId,
                guardianUserId: residentGuardianLinks.guardianUserId,
                guardianName: users.fullName,
                guardianEmail: users.email,
                guardianPhone: users.phone,
                relationshipType: residentGuardianLinks.relationshipType,
                isPrimary: residentGuardianLinks.isPrimary,
                status: residentGuardianLinks.status,
              })
              .from(residentGuardianLinks)
              .innerJoin(users, eq(residentGuardianLinks.guardianUserId, users.id))
              .where(
                and(
                  eq(residentGuardianLinks.organizationId, orgId),
                  eq(residentGuardianLinks.status, 'active'),
                  inArray(residentGuardianLinks.residentUserId, userIds)
                )
              )
          : [];

      const allocByUser = new Map(activeAllocRows.map((a) => [a.residentUserId, a]));
      const guardiansByUser = new Map<string, typeof guardianRows>();
      for (const g of guardianRows) {
        const list = guardiansByUser.get(g.residentUserId) ?? [];
        list.push(g);
        guardiansByUser.set(g.residentUserId, list);
      }

      const hydrated = profiles.map((p) => ({
        ...p,
        activeBed: allocByUser.get(p.userId) ?? null,
        guardians: guardiansByUser.get(p.userId) ?? [],
      }));

      return res.json({ data: hydrated, meta: { total: hydrated.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load residents.');
    }
  }
);

const noticeSchema = z.object({
  expectedCheckOutDate: isoDateSchema,
  notes: z.string().trim().max(400).optional().nullable(),
});

admissionRouter.post(
  '/residents/:residentProfileId/notice',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const residentProfileId = parseUuid(req.params.residentProfileId, 'residentProfileId', res);
    if (!residentProfileId) return;

    const parsed = noticeSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [existing] = await db
        .select()
        .from(residentProfiles)
        .where(eq(residentProfiles.id, residentProfileId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Resident profile not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'resident:manage',
        resourceType: 'resident_profile',
        resourceId: existing.id,
      });
      if (!decision) return;

      if (existing.status !== 'active' && existing.status !== 'notice_period') {
        return res.status(409).json({
          error: {
            code: 'INVALID_RESIDENT_STATUS',
            message: 'Notice period can only be recorded for active residents.',
          },
        });
      }

      const now = new Date();
      const updated = await db.transaction(async (tx) => {
        const row = (await updateOneAndFetch(tx, residentProfiles, residentProfileId, {
          status: 'notice_period',
          noticeDate: existing.noticeDate ?? now,
          expectedCheckOutDate: parsed.data.expectedCheckOutDate,
          checkOutNotes: parsed.data.notes ?? existing.checkOutNotes,
          updatedAt: now,
        }))!;

        await tx.insert(residentLifecycleEvents).values({
          organizationId: existing.organizationId,
          branchId: existing.branchId,
          residentUserId: existing.userId,
          admissionApplicationId: existing.admissionApplicationId,
          eventType: 'notice_recorded',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Move-out notice recorded for ${existing.residentCode} (expected check-out ${parsed.data.expectedCheckOutDate}).`,
          metadata: {
            expectedCheckOutDate: parsed.data.expectedCheckOutDate,
            notes: parsed.data.notes ?? null,
          },
        });

        await notifyResidentAndGuardians(tx, {
          organizationId: existing.organizationId,
          branchId: existing.branchId,
          residentUserId: existing.userId,
          senderUserId: req.auth!.user.id,
          title: 'Move-Out Notice Recorded',
          message: `Expected check-out date has been recorded as ${parsed.data.expectedCheckOutDate} for resident ${existing.residentCode}.`,
        });

        return row;
      });

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'resident.notice_recorded',
        resourceType: 'resident_profile',
        resourceId: existing.id,
        metadata: { expectedCheckOutDate: parsed.data.expectedCheckOutDate },
        req,
      });

      return res.json({ data: updated });
    } catch (error) {
      return handleServerError(res, error, 'Failed to record move-out notice.');
    }
  }
);

const transferSchema = z.object({
  targetBedId: z.string().uuid(),
  reason: z.string().trim().min(3).max(300),
  monthlyRentOverride: z.union([z.string(), z.number()]).optional().nullable(),
});

admissionRouter.post(
  '/residents/:residentProfileId/transfer',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const residentProfileId = parseUuid(req.params.residentProfileId, 'residentProfileId', res);
    if (!residentProfileId) return;

    const parsed = transferSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    let normalizedOverride: string | null = null;
    if (parsed.data.monthlyRentOverride !== undefined && parsed.data.monthlyRentOverride !== null && parsed.data.monthlyRentOverride !== '') {
      normalizedOverride = normalizeDecimalMoney(parsed.data.monthlyRentOverride);
      if (!normalizedOverride) {
        return res.status(400).json({
          error: {
            code: 'INVALID_MONETARY_AMOUNT',
            message: 'Monthly rent override must be a valid non-negative decimal amount.',
          },
        });
      }
    }

    try {
      const [profilePreview] = await db
        .select()
        .from(residentProfiles)
        .where(eq(residentProfiles.id, residentProfileId))
        .limit(1);

      if (!profilePreview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Resident profile not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: profilePreview.organizationId,
        branchId: profilePreview.branchId,
        capability: 'resident:manage',
        resourceType: 'resident_profile',
        resourceId: profilePreview.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [lockedProfile] = await tx
          .select()
          .from(residentProfiles)
          .where(eq(residentProfiles.id, residentProfileId))
          .for('update');

        const [currentAlloc] = await tx
          .select()
          .from(bedAllocations)
          .where(
            and(
              eq(bedAllocations.organizationId, lockedProfile.organizationId),
              eq(bedAllocations.residentUserId, lockedProfile.userId),
              eq(bedAllocations.status, 'active')
            )
          )
          .for('update');

        if (!currentAlloc) {
          return {
            ok: false as const,
            status: 409,
            code: 'NO_ACTIVE_BED',
            message: 'Resident has no active bed allocation to transfer from.',
          };
        }

        // Lock both source and target beds in deterministic UUID order to prevent PostgreSQL deadlocks
        const [firstId, secondId] = sortIdsForDeterministicLock(
          currentAlloc.bedId,
          parsed.data.targetBedId
        );
        const lockedBeds = await tx
          .select()
          .from(beds)
          .where(
            and(
              eq(beds.organizationId, lockedProfile.organizationId),
              inArray(beds.id, [firstId, secondId])
            )
          )
          .orderBy(asc(beds.id))
          .for('update');

        const sourceBed = lockedBeds.find((b) => b.id === currentAlloc.bedId);
        const targetBed = lockedBeds.find((b) => b.id === parsed.data.targetBedId);

        if (!sourceBed || !targetBed) {
          return {
            ok: false as const,
            status: 404,
            code: 'TARGET_BED_NOT_FOUND',
            message: 'Target bed was not found in this organization.',
          };
        }

        const [targetRoom] = await tx
          .select()
          .from(rooms)
          .where(eq(rooms.id, targetBed.roomId))
          .limit(1);
        const [targetBuilding] = await tx
          .select()
          .from(buildings)
          .where(eq(buildings.id, targetRoom.buildingId))
          .limit(1);
        const [targetCategory] = await tx
          .select()
          .from(accommodationCategories)
          .where(eq(accommodationCategories.id, targetRoom.categoryId))
          .limit(1);

        const eligibility = validateBedTransferEligibility({
          residentStatus: lockedProfile.status,
          sourceBedId: sourceBed.id,
          targetBedId: targetBed.id,
          targetBedStatus: targetBed.status,
          targetRoomStatus: targetRoom.status,
          targetBuildingStatus: targetBuilding.status,
          sourceBranchId: sourceBed.branchId,
          targetBranchId: targetBed.branchId,
          callerAllowedBranchIds: decision.allowedBranchIds,
        });

        if (!eligibility.allowed) {
          return {
            ok: false as const,
            status: eligibility.code === 'CROSS_BRANCH_TRANSFER_DENIED' ? 403 : 409,
            code: eligibility.code || 'TRANSFER_REJECTED',
            message: eligibility.message || 'Bed transfer rejected.',
          };
        }

        const now = new Date();
        const newRent =
          normalizedOverride ??
          resolveEffectiveMonthlyRent(
            targetBed.monthlyRentOverride,
            targetRoom.monthlyRentOverride,
            targetCategory.monthlyRent
          );

        // 1. Release source bed & allocation locks
        await tx
          .update(bedAllocations)
          .set({
            status: 'released',
            activeBedLock: null,
            activeResidentLock: null,
            releasedAt: now,
            releaseReason: `Transferred: ${parsed.data.reason}`,
          })
          .where(eq(bedAllocations.id, currentAlloc.id));

        await tx
          .update(beds)
          .set({
            status: 'available',
            currentOccupantUserId: null,
            occupiedAt: null,
            updatedAt: now,
          })
          .where(eq(beds.id, sourceBed.id));

        // 2. Allocate target bed atomically
        const newAlloc = await insertOneAndFetch(tx, bedAllocations, {
          organizationId: lockedProfile.organizationId,
          branchId: targetBed.branchId,
          bedId: targetBed.id,
          roomId: targetBed.roomId,
          residentUserId: lockedProfile.userId,
          allocatedByUserId: req.auth!.user.id,
          status: 'active',
          activeBedLock: targetBed.id,
          activeResidentLock: `${lockedProfile.organizationId}:${lockedProfile.userId}`,
          effectiveMonthlyRent: newRent,
          startedAt: now,
        });

        await tx
          .update(beds)
          .set({
            status: 'occupied',
            currentOccupantUserId: lockedProfile.userId,
            occupiedAt: now,
            updatedAt: now,
          })
          .where(eq(beds.id, targetBed.id));

        // 3. Update resident profile & branch scope if transferred across branches
        const updatedProfile = (await updateOneAndFetch(tx, residentProfiles, lockedProfile.id, {
          branchId: targetBed.branchId,
          agreedMonthlyRent: newRent,
          updatedAt: now,
        }))!;

        if (targetBed.branchId !== sourceBed.branchId) {
          const [membership] = await tx
            .select({ id: organizationMemberships.id })
            .from(organizationMemberships)
            .where(
              and(
                eq(organizationMemberships.organizationId, lockedProfile.organizationId),
                eq(organizationMemberships.userId, lockedProfile.userId)
              )
            )
            .limit(1);
          if (membership) {
            await tx
              .delete(membershipBranchScopes)
              .where(eq(membershipBranchScopes.membershipId, membership.id));
            await tx.insert(membershipBranchScopes).values({
              organizationId: lockedProfile.organizationId,
              membershipId: membership.id,
              branchId: targetBed.branchId,
              grantedByUserId: req.auth!.user.id,
            });
          }
        }

        await tx.insert(residentLifecycleEvents).values({
          organizationId: lockedProfile.organizationId,
          branchId: targetBed.branchId,
          residentUserId: lockedProfile.userId,
          admissionApplicationId: lockedProfile.admissionApplicationId,
          eventType: 'bed_transferred',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Resident ${lockedProfile.residentCode} transferred from bed ${sourceBed.bedCode} to ${targetBuilding.code} · Room ${targetRoom.roomNumber} · Bed ${targetBed.bedCode}.`,
          metadata: {
            fromBedId: sourceBed.id,
            toBedId: targetBed.id,
            previousRent: lockedProfile.agreedMonthlyRent,
            newRent,
            reason: parsed.data.reason,
          },
        });

        await notifyResidentAndGuardians(tx, {
          organizationId: lockedProfile.organizationId,
          branchId: targetBed.branchId,
          residentUserId: lockedProfile.userId,
          senderUserId: req.auth!.user.id,
          title: 'Room / Bed Transfer Completed',
          message: `Resident ${lockedProfile.residentCode} has been moved to Room ${targetRoom.roomNumber}, Bed ${targetBed.bedCode} (${lockedProfile.currency} ${newRent}/mo).`,
        });

        return { ok: true as const, profile: updatedProfile, allocation: newAlloc };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: profilePreview.organizationId,
        branchId: result.profile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'resident.bed_transfer',
        resourceType: 'resident_profile',
        resourceId: profilePreview.id,
        metadata: {
          targetBedId: parsed.data.targetBedId,
          reason: parsed.data.reason,
          newAllocationId: result.allocation.id,
        },
        req,
      });

      return res.json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to complete resident bed transfer.');
    }
  }
);

const checkOutSchema = z.object({
  manualDeductionAmount: z.union([z.string(), z.number()]).optional().default('0.00'),
  postCheckOutBedStatus: z.enum(['available', 'maintenance']).default('available'),
  checkOutNotes: z.string().trim().min(3).max(500),
});

admissionRouter.post(
  '/residents/:residentProfileId/check-out',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const residentProfileId = parseUuid(req.params.residentProfileId, 'residentProfileId', res);
    if (!residentProfileId) return;

    const parsed = checkOutSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [profilePreview] = await db
        .select()
        .from(residentProfiles)
        .where(eq(residentProfiles.id, residentProfileId))
        .limit(1);

      if (!profilePreview) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Resident profile not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: profilePreview.organizationId,
        branchId: profilePreview.branchId,
        capability: 'resident:manage',
        resourceType: 'resident_profile',
        resourceId: profilePreview.id,
      });
      if (!decision) return;

      const settlement = computeManualDepositSettlement({
        securityDepositHeld: profilePreview.securityDepositHeld,
        manualDeductionAmount: String(parsed.data.manualDeductionAmount),
      });

      if (!settlement.valid) {
        return res.status(400).json({
          error: {
            code: settlement.code || 'INVALID_SETTLEMENT',
            message: settlement.message || 'Invalid deposit settlement.',
          },
        });
      }

      const result = await db.transaction(async (tx) => {
        const [lockedProfile] = await tx
          .select()
          .from(residentProfiles)
          .where(eq(residentProfiles.id, residentProfileId))
          .for('update');

        if (lockedProfile.status === 'checked_out') {
          return {
            ok: false as const,
            status: 409,
            code: 'ALREADY_CHECKED_OUT',
            message: 'Resident has already completed check-out.',
          };
        }

        const now = new Date();

        // Release any active bed allocation atomically
        const [activeAlloc] = await tx
          .select()
          .from(bedAllocations)
          .where(
            and(
              eq(bedAllocations.organizationId, lockedProfile.organizationId),
              eq(bedAllocations.residentUserId, lockedProfile.userId),
              eq(bedAllocations.status, 'active')
            )
          )
          .for('update');

        if (activeAlloc) {
          await tx
            .update(bedAllocations)
            .set({
              status: 'released',
              activeBedLock: null,
              activeResidentLock: null,
              releasedAt: now,
              releaseReason: `Check-out: ${parsed.data.checkOutNotes}`,
            })
            .where(eq(bedAllocations.id, activeAlloc.id));

          await tx
            .update(beds)
            .set({
              status: parsed.data.postCheckOutBedStatus,
              currentOccupantUserId: null,
              occupiedAt: null,
              updatedAt: now,
            })
            .where(eq(beds.id, activeAlloc.bedId));
        }

        const updatedProfile = (await updateOneAndFetch(tx, residentProfiles, lockedProfile.id, {
          status: 'checked_out',
          checkedOutAt: now,
          manualDeductionAmount: settlement.manualDeduction!,
          depositRefundedAmount: settlement.refundAmount!,
          checkOutNotes: parsed.data.checkOutNotes,
          updatedAt: now,
        }))!;

        if (lockedProfile.admissionApplicationId) {
          await tx
            .update(admissionApplications)
            .set({
              status: 'checked_out',
              updatedAt: now,
            })
            .where(eq(admissionApplications.id, lockedProfile.admissionApplicationId));
        }

        await tx.insert(residentLifecycleEvents).values({
          organizationId: lockedProfile.organizationId,
          branchId: lockedProfile.branchId,
          residentUserId: lockedProfile.userId,
          admissionApplicationId: lockedProfile.admissionApplicationId,
          eventType: 'checked_out',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Resident ${lockedProfile.residentCode} checked out. Deposit refund: ${lockedProfile.currency} ${settlement.refundAmount} (manual deduction: ${settlement.manualDeduction}).`,
          metadata: {
            releasedBedId: activeAlloc?.bedId ?? null,
            postCheckOutBedStatus: parsed.data.postCheckOutBedStatus,
            securityDepositHeld: settlement.held,
            manualDeductionAmount: settlement.manualDeduction,
            depositRefundedAmount: settlement.refundAmount,
            checkOutNotes: parsed.data.checkOutNotes,
          },
        });

        await notifyResidentAndGuardians(tx, {
          organizationId: lockedProfile.organizationId,
          branchId: lockedProfile.branchId,
          residentUserId: lockedProfile.userId,
          senderUserId: req.auth!.user.id,
          title: 'Resident Check-Out Completed',
          message: `Check-out completed for ${lockedProfile.residentCode}. Security deposit refund: ${lockedProfile.currency} ${settlement.refundAmount}.`,
          priority: 'high',
        });

        return { ok: true as const, profile: updatedProfile, settlement };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: profilePreview.organizationId,
        branchId: profilePreview.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'resident.check_out',
        resourceType: 'resident_profile',
        resourceId: profilePreview.id,
        metadata: {
          depositRefundedAmount: settlement.refundAmount,
          manualDeductionAmount: settlement.manualDeduction,
          postCheckOutBedStatus: parsed.data.postCheckOutBedStatus,
        },
        req,
      });

      return res.json({ data: result });
    } catch (error) {
      return handleServerError(res, error, 'Failed to complete resident check-out.');
    }
  }
);

// ============================================================================
// 4. GUARDIAN RELATIONSHIPS & STRICTLY BOUNDED GUARDIAN PORTAL
// ============================================================================
admissionRouter.get(
  '/organizations/:orgId/guardian-links',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'resident:read',
      resourceType: 'resident_guardian_link',
    });
    if (!decision) return;

    try {
      const conditions = [eq(residentGuardianLinks.organizationId, orgId)];
      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(residentGuardianLinks.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(residentGuardianLinks.branchId, decision.allowedBranchIds));
      }

      const links = await db
        .select()
        .from(residentGuardianLinks)
        .where(and(...conditions))
        .orderBy(desc(residentGuardianLinks.createdAt));

      const allUserIds = Array.from(
        new Set(links.flatMap((l) => [l.residentUserId, l.guardianUserId]))
      );
      const userRows =
        allUserIds.length > 0
          ? await db
              .select({
                id: users.id,
                fullName: users.fullName,
                email: users.email,
                phone: users.phone,
              })
              .from(users)
              .where(inArray(users.id, allUserIds))
          : [];
      const userMap = new Map(userRows.map((u) => [u.id, u]));

      const branchRows = await db
        .select({ id: branches.id, name: branches.name })
        .from(branches)
        .where(eq(branches.organizationId, orgId));
      const branchMap = new Map(branchRows.map((b) => [b.id, b.name]));

      const hydrated = links.map((l) => {
        const resident = userMap.get(l.residentUserId);
        const guardian = userMap.get(l.guardianUserId);
        return {
          ...l,
          branchName: branchMap.get(l.branchId) ?? 'Unknown Branch',
          residentName: resident?.fullName ?? 'Unknown Resident',
          residentEmail: resident?.email ?? '',
          guardianName: guardian?.fullName ?? 'Unknown Guardian',
          guardianEmail: guardian?.email ?? '',
          guardianPhone: guardian?.phone ?? null,
        };
      });

      return res.json({ data: hydrated, meta: { total: hydrated.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load guardian links.');
    }
  }
);

const createGuardianLinkSchema = z.object({
  residentProfileId: z.string().uuid(),
  guardianName: z.string().trim().min(2).max(120),
  guardianEmail: z.string().trim().email().toLowerCase(),
  guardianPhone: z.string().trim().max(32).optional().nullable(),
  relationshipType: z.string().trim().min(2).max(60),
  isPrimary: z.boolean().default(true),
  notes: z.string().trim().max(300).optional().nullable(),
});

admissionRouter.post(
  '/organizations/:orgId/guardian-links',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createGuardianLinkSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [residentProfile] = await db
        .select()
        .from(residentProfiles)
        .where(
          and(
            eq(residentProfiles.id, parsed.data.residentProfileId),
            eq(residentProfiles.organizationId, orgId)
          )
        )
        .limit(1);

      if (!residentProfile) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Resident profile not found in this organization.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: orgId,
        branchId: residentProfile.branchId,
        capability: 'guardian_link:manage',
        resourceType: 'resident_guardian_link',
        resourceId: residentProfile.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        let [guardianUser] = await tx
          .select()
          .from(users)
          .where(eq(users.email, parsed.data.guardianEmail))
          .limit(1);

        if (!guardianUser) {
          guardianUser = await insertOneAndFetch(tx, users, {
            uid: `pending:${crypto.randomUUID()}`,
            email: parsed.data.guardianEmail,
            fullName: parsed.data.guardianName,
            phone: parsed.data.guardianPhone || null,
            isActive: true,
          });
        }

        if (guardianUser.id === residentProfile.userId) {
          return {
            ok: false as const,
            status: 400,
            code: 'SELF_GUARDIAN_FORBIDDEN',
            message: 'A resident cannot be linked as their own guardian.',
          };
        }

        const [existingMembership] = await tx
          .select()
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, orgId),
              eq(organizationMemberships.userId, guardianUser.id)
            )
          )
          .limit(1);

        if (
          existingMembership &&
          existingMembership.status === 'active' &&
          existingMembership.role !== 'guardian'
        ) {
          return {
            ok: false as const,
            status: 409,
            code: 'GUARDIAN_EMAIL_CONFLICT',
            message: `Email '${parsed.data.guardianEmail}' already holds the '${existingMembership.role}' role in this organization.`,
          };
        }

        const now = new Date();
        await tx
          .insert(organizationMemberships)
          .values({
            organizationId: orgId,
            userId: guardianUser.id,
            role: 'guardian',
            status: 'active',
            grantedByUserId: req.auth!.user.id,
          })
          .onDuplicateKeyUpdate({
            set: {
              role: 'guardian',
              status: 'active',
              revokedAt: null,
              updatedAt: now,
            },
          });

        const [membership] = await tx
          .select()
          .from(organizationMemberships)
          .where(
            and(
              eq(organizationMemberships.organizationId, orgId),
              eq(organizationMemberships.userId, guardianUser.id)
            )
          )
          .limit(1);

        await tx
          .insert(membershipBranchScopes)
          .ignore()
          .values({
            organizationId: orgId,
            membershipId: membership!.id,
            branchId: residentProfile.branchId,
            grantedByUserId: req.auth!.user.id,
          });

        await tx
          .insert(residentGuardianLinks)
          .values({
            organizationId: orgId,
            branchId: residentProfile.branchId,
            residentUserId: residentProfile.userId,
            guardianUserId: guardianUser.id,
            relationshipType: parsed.data.relationshipType,
            isPrimary: parsed.data.isPrimary,
            status: 'active',
            linkedByUserId: req.auth!.user.id,
            notes: parsed.data.notes || null,
          })
          .onDuplicateKeyUpdate({
            set: {
              branchId: residentProfile.branchId,
              relationshipType: parsed.data.relationshipType,
              isPrimary: parsed.data.isPrimary,
              status: 'active',
              revokedByUserId: null,
              revokedAt: null,
              notes: parsed.data.notes || null,
              updatedAt: now,
            },
          });

        const [link] = await tx
          .select()
          .from(residentGuardianLinks)
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.residentUserId, residentProfile.userId),
              eq(residentGuardianLinks.guardianUserId, guardianUser.id)
            )
          )
          .limit(1);

        await tx.insert(residentLifecycleEvents).values({
          organizationId: orgId,
          branchId: residentProfile.branchId,
          residentUserId: residentProfile.userId,
          admissionApplicationId: residentProfile.admissionApplicationId,
          eventType: 'guardian_linked',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Linked guardian ${parsed.data.guardianName} (${parsed.data.relationshipType}) to resident ${residentProfile.residentCode}.`,
          metadata: {
            guardianEmail: parsed.data.guardianEmail,
            relationshipType: parsed.data.relationshipType,
            isPrimary: parsed.data.isPrimary,
          },
        });

        return { ok: true as const, link };
      });

      if (!result.ok) {
        return res.status(result.status).json({
          error: { code: result.code, message: result.message },
        });
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: residentProfile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'guardian_link.create',
        resourceType: 'resident_guardian_link',
        resourceId: result.link.id,
        metadata: {
          residentUserId: residentProfile.userId,
          guardianEmail: parsed.data.guardianEmail,
          relationshipType: parsed.data.relationshipType,
        },
        req,
      });

      return res.status(201).json({ data: result.link });
    } catch (error) {
      return handleServerError(res, error, 'Failed to link guardian.');
    }
  }
);

admissionRouter.post(
  '/guardian-links/:linkId/revoke',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const linkId = parseUuid(req.params.linkId, 'linkId', res);
    if (!linkId) return;

    try {
      const [existing] = await db
        .select()
        .from(residentGuardianLinks)
        .where(eq(residentGuardianLinks.id, linkId))
        .limit(1);

      if (!existing) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Guardian link not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        capability: 'guardian_link:manage',
        resourceType: 'resident_guardian_link',
        resourceId: existing.id,
      });
      if (!decision) return;

      const now = new Date();
      await db.transaction(async (tx) => {
        await tx
          .update(residentGuardianLinks)
          .set({
            status: 'revoked',
            revokedByUserId: req.auth!.user.id,
            revokedAt: now,
            updatedAt: now,
          })
          .where(eq(residentGuardianLinks.id, linkId));

        await tx.insert(residentLifecycleEvents).values({
          organizationId: existing.organizationId,
          branchId: existing.branchId,
          residentUserId: existing.residentUserId,
          eventType: 'guardian_revoked',
          actorUserId: req.auth!.user.id,
          actorEmail: req.auth!.user.email,
          summary: `Revoked guardian relationship (${existing.relationshipType}).`,
          metadata: { linkId, guardianUserId: existing.guardianUserId },
        });
      });

      await recordAuditEvent({
        organizationId: existing.organizationId,
        branchId: existing.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'guardian_link.revoke',
        resourceType: 'resident_guardian_link',
        resourceId: linkId,
        req,
      });

      return res.json({ data: { id: linkId, status: 'revoked' } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to revoke guardian link.');
    }
  }
);

// ============================================================================
// 5. GUARDIAN PORTAL (STRICTLY LINKED RESIDENTS — ZERO RESTRICTED DATA)
// ============================================================================
admissionRouter.get(
  '/organizations/:orgId/guardian-portal',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'guardian:portal_read',
      resourceType: 'guardian_portal',
    });
    if (!decision) return;

    try {
      // Strictly query ONLY active links belonging to the authenticated guardian
      const myLinks = await db
        .select()
        .from(residentGuardianLinks)
        .where(
          and(
            eq(residentGuardianLinks.organizationId, orgId),
            eq(residentGuardianLinks.guardianUserId, req.auth!.user.id),
            eq(residentGuardianLinks.status, 'active')
          )
        );

      if (myLinks.length === 0) {
        return res.json({ data: { linkedResidents: [] } });
      }

      const linkedResidentIds = myLinks.map((l) => l.residentUserId);

      const profiles = await db
        .select({
          profileId: residentProfiles.id,
          userId: residentProfiles.userId,
          fullName: users.fullName,
          residentCode: residentProfiles.residentCode,
          status: residentProfiles.status,
          branchName: branches.name,
          checkInDate: residentProfiles.checkInDate,
          expectedCheckOutDate: residentProfiles.expectedCheckOutDate,
          checkedOutAt: residentProfiles.checkedOutAt,
          agreedMonthlyRent: residentProfiles.agreedMonthlyRent,
          securityDepositHeld: residentProfiles.securityDepositHeld,
          depositRefundedAmount: residentProfiles.depositRefundedAmount,
          currency: residentProfiles.currency,
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .innerJoin(branches, eq(residentProfiles.branchId, branches.id))
        .where(
          and(
            eq(residentProfiles.organizationId, orgId),
            inArray(residentProfiles.userId, linkedResidentIds)
          )
        );

      // Only non-restricted stay milestones (NEVER attendance, movement, leave, or meals)
      const milestones = await db
        .select({
          id: residentLifecycleEvents.id,
          residentUserId: residentLifecycleEvents.residentUserId,
          eventType: residentLifecycleEvents.eventType,
          summary: residentLifecycleEvents.summary,
          createdAt: residentLifecycleEvents.createdAt,
        })
        .from(residentLifecycleEvents)
        .where(
          and(
            eq(residentLifecycleEvents.organizationId, orgId),
            inArray(residentLifecycleEvents.residentUserId, linkedResidentIds),
            inArray(residentLifecycleEvents.eventType, [
              'checked_in',
              'bed_transferred',
              'notice_recorded',
              'checked_out',
            ])
          )
        )
        .orderBy(desc(residentLifecycleEvents.createdAt))
        .limit(50);

      const linkMap = new Map(myLinks.map((l) => [l.residentUserId, l]));

      const linkedResidents = profiles.map((p) => ({
        ...p,
        relationshipType: linkMap.get(p.userId)?.relationshipType ?? 'Guardian',
        milestones: milestones.filter((m) => m.residentUserId === p.userId).slice(0, 10),
      }));

      return res.json({ data: { linkedResidents } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load guardian portal summary.');
    }
  }
);

// ============================================================================
// 6. RESIDENT LIFECYCLE TIMELINE (IMMUTABLE AUDITABLE EVENT STREAM)
// ============================================================================
admissionRouter.get(
  '/organizations/:orgId/lifecycle-events',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'resident:read',
      resourceType: 'resident_lifecycle_event',
    });
    if (!decision) return;

    try {
      const conditions = [eq(residentLifecycleEvents.organizationId, orgId)];
      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(residentLifecycleEvents.residentUserId, req.auth!.user.id));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({ data: [], meta: { total: 0 } });
        }
        conditions.push(inArray(residentLifecycleEvents.branchId, decision.allowedBranchIds));
      }

      const rows = await db
        .select({
          id: residentLifecycleEvents.id,
          organizationId: residentLifecycleEvents.organizationId,
          branchId: residentLifecycleEvents.branchId,
          branchName: branches.name,
          residentUserId: residentLifecycleEvents.residentUserId,
          admissionApplicationId: residentLifecycleEvents.admissionApplicationId,
          eventType: residentLifecycleEvents.eventType,
          actorEmail: residentLifecycleEvents.actorEmail,
          summary: residentLifecycleEvents.summary,
          metadata: residentLifecycleEvents.metadata,
          createdAt: residentLifecycleEvents.createdAt,
        })
        .from(residentLifecycleEvents)
        .innerJoin(branches, eq(residentLifecycleEvents.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(residentLifecycleEvents.createdAt))
        .limit(100);

      return res.json({ data: rows, meta: { total: rows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load lifecycle events.');
    }
  }
);

export default admissionRouter;
