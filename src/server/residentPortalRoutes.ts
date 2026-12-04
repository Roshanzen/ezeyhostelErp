import { Router, type Response } from 'express';
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  accommodationCategories,
  admissionApplications,
  attendanceRecords,
  bedAllocations,
  beds,
  branches,
  buildings,
  floors,
  hostelNotices,
  invoiceAdjustments,
  invoices,
  mealMenuPlans,
  mealOptOuts,
  mealSchedules,
  payments,
  residentDietaryPreferences,
  residentGuardianLinks,
  residentLeaveRequests,
  residentMovementLogs,
  residentProfiles,
  rooms,
  users,
} from '../db/schema.ts';
import { enforceTenantAccess, type AuthenticatedRequest } from './auth.ts';
import { recordAuditEvent } from './audit.ts';
import { computeMovementOverdue } from './attendanceRules.ts';
import { validateNoticeVisibility } from './operationsRules.ts';
import {
  computeResidentPortalMetrics,
  resolveResidentPortalTarget,
} from './residentPortalRules.ts';

export const residentPortalRouter = Router();

const uuidSchema = z.string().uuid();

function parseUuid(raw: unknown, label: string, res: Response): string | null {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) {
    res.status(400).json({
      error: { code: 'INVALID_UUID', message: `Valid ${label} UUID is required.` },
    });
    return null;
  }
  return parsed.data;
}

function handleServerError(res: Response, error: unknown, fallbackMessage: string) {
  console.error('[Ezeyhostel ResidentPortal]', error);
  return res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: fallbackMessage,
    },
  });
}

// ============================================================================
// GET /organizations/:orgId/resident-portal
// Consolidated Resident 360° stay sheet (strict self-scope for resident role;
// branch-bounded inspect view for staff; GUARDIAN_RESTRICTED 403 for guardians)
// ============================================================================
residentPortalRouter.get(
  '/organizations/:orgId/resident-portal',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'resident:read',
      resourceType: 'resident_portal',
    });
    if (!decision) return;

    const requestedResidentUserId =
      typeof req.query.residentUserId === 'string' && req.query.residentUserId.trim()
        ? req.query.residentUserId.trim()
        : null;

    if (requestedResidentUserId && !uuidSchema.safeParse(requestedResidentUserId).success) {
      return res.status(400).json({
        error: { code: 'INVALID_UUID', message: 'Valid residentUserId UUID is required.' },
      });
    }

    const targetDecision = resolveResidentPortalTarget({
      actorUserId: req.auth!.user.id,
      actorEffectiveRole: decision.effectiveRole!,
      requestedResidentUserId,
    });

    if (!targetDecision.allowed) {
      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'resident_portal.horizontal_access_denied',
        resourceType: 'resident_portal',
        resourceId: requestedResidentUserId ?? undefined,
        outcome: 'denied',
        metadata: { code: targetDecision.code },
        req,
      });
      return res.status(targetDecision.statusCode).json({
        error: { code: targetDecision.code, message: targetDecision.message },
      });
    }

    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      const branchScopeFilter =
        decision.allowedBranchIds === 'all'
          ? eq(residentProfiles.organizationId, orgId)
          : decision.allowedBranchIds.length > 0
            ? and(
                eq(residentProfiles.organizationId, orgId),
                inArray(residentProfiles.branchId, decision.allowedBranchIds)
              )
            : null;

      if (!branchScopeFilter) {
        return res.json({
          data: {
            todayDate: todayIso,
            inspectableResidents: [],
            resident: null,
          },
        });
      }

      const scopedProfiles = await db
        .select({
          profile: residentProfiles,
          user: {
            id: users.id,
            fullName: users.fullName,
            email: users.email,
            phone: users.phone,
          },
          branch: {
            id: branches.id,
            name: branches.name,
            code: branches.code,
            phone: branches.phone,
            address: branches.address,
          },
        })
        .from(residentProfiles)
        .innerJoin(users, eq(residentProfiles.userId, users.id))
        .innerJoin(branches, eq(residentProfiles.branchId, branches.id))
        .where(
          targetDecision.mode === 'self'
            ? and(branchScopeFilter, eq(residentProfiles.userId, req.auth!.user.id))
            : branchScopeFilter
        )
        .orderBy(desc(residentProfiles.createdAt));

      const inspectableResidents = scopedProfiles.map((row) => ({
        profileId: row.profile.id,
        userId: row.user.id,
        fullName: row.user.fullName,
        email: row.user.email,
        residentCode: row.profile.residentCode,
        branchId: row.branch.id,
        branchName: row.branch.name,
        branchCode: row.branch.code,
        status: row.profile.status,
      }));

      const chosen = targetDecision.targetResidentUserId
        ? scopedProfiles.find((p) => p.user.id === targetDecision.targetResidentUserId) ?? null
        : scopedProfiles.find((p) => p.profile.status === 'active') ?? scopedProfiles[0] ?? null;

      if (targetDecision.targetResidentUserId && !chosen && targetDecision.mode === 'staff_inspect') {
        return res.status(403).json({
          error: {
            code: 'CROSS_BRANCH_DENIED',
            message: 'Requested resident is outside your assigned branch scope or not found.',
          },
        });
      }

      if (!chosen) {
        return res.json({
          data: {
            todayDate: todayIso,
            inspectableResidents,
            resident: null,
          },
        });
      }

      const profile = chosen.profile;
      const targetUserId = chosen.user.id;
      const branchId = chosen.branch.id;
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

      const [
        activeBedRows,
        latestAdmissionRows,
        guardianRows,
        invoiceRows,
        paymentRows,
        scheduleRows,
        menuRows,
        dietaryRows,
        optOutRows,
        recentAttendanceRows,
        movementRows,
        leaveRows,
        noticeRows,
      ] = await Promise.all([
        db
          .select({
            allocationId: bedAllocations.id,
            allocatedAt: bedAllocations.startedAt,
            effectiveMonthlyRent: bedAllocations.effectiveMonthlyRent,
            bedId: beds.id,
            bedCode: beds.bedCode,
            roomId: rooms.id,
            roomNumber: rooms.roomNumber,
            floorLabel: floors.label,
            buildingName: buildings.name,
            buildingCode: buildings.code,
            categoryName: accommodationCategories.name,
            currency: accommodationCategories.currency,
          })
          .from(bedAllocations)
          .innerJoin(beds, eq(bedAllocations.bedId, beds.id))
          .innerJoin(rooms, eq(bedAllocations.roomId, rooms.id))
          .innerJoin(floors, eq(rooms.floorId, floors.id))
          .innerJoin(buildings, eq(rooms.buildingId, buildings.id))
          .innerJoin(accommodationCategories, eq(rooms.categoryId, accommodationCategories.id))
          .where(
            and(
              eq(bedAllocations.organizationId, orgId),
              eq(bedAllocations.residentUserId, targetUserId),
              eq(bedAllocations.status, 'active')
            )
          )
          .limit(1),
        profile.admissionApplicationId
          ? db
              .select({
                id: admissionApplications.id,
                applicationCode: admissionApplications.applicationCode,
                plannedMoveInDate: admissionApplications.plannedMoveInDate,
                kycStatus: admissionApplications.kycStatus,
                status: admissionApplications.status,
              })
              .from(admissionApplications)
              .where(eq(admissionApplications.id, profile.admissionApplicationId))
              .limit(1)
          : Promise.resolve([]),
        db
          .select({
            id: residentGuardianLinks.id,
            relationshipType: residentGuardianLinks.relationshipType,
            guardianName: users.fullName,
            guardianEmail: users.email,
            guardianPhone: users.phone,
            createdAt: residentGuardianLinks.createdAt,
          })
          .from(residentGuardianLinks)
          .innerJoin(users, eq(residentGuardianLinks.guardianUserId, users.id))
          .where(
            and(
              eq(residentGuardianLinks.organizationId, orgId),
              eq(residentGuardianLinks.residentUserId, targetUserId),
              eq(residentGuardianLinks.status, 'active')
            )
          ),
        db
          .select()
          .from(invoices)
          .where(
            and(
              eq(invoices.organizationId, orgId),
              eq(invoices.residentUserId, targetUserId)
            )
          )
          .orderBy(desc(invoices.issueDate), desc(invoices.createdAt))
          .limit(20),
        db
          .select({
            payment: payments,
            invoiceNumber: invoices.invoiceNumber,
            billingMonth: invoices.billingMonth,
          })
          .from(payments)
          .innerJoin(invoices, eq(payments.invoiceId, invoices.id))
          .where(
            and(
              eq(payments.organizationId, orgId),
              eq(payments.residentUserId, targetUserId)
            )
          )
          .orderBy(desc(payments.paidAt))
          .limit(20),
        db
          .select()
          .from(mealSchedules)
          .where(
            and(
              eq(mealSchedules.organizationId, orgId),
              eq(mealSchedules.branchId, branchId),
              eq(mealSchedules.isActive, true)
            )
          ),
        db
          .select()
          .from(mealMenuPlans)
          .where(
            and(
              eq(mealMenuPlans.organizationId, orgId),
              eq(mealMenuPlans.branchId, branchId),
              eq(mealMenuPlans.menuDate, todayIso)
            )
          ),
        db
          .select()
          .from(residentDietaryPreferences)
          .where(
            and(
              eq(residentDietaryPreferences.organizationId, orgId),
              eq(residentDietaryPreferences.residentUserId, targetUserId)
            )
          )
          .limit(1),
        db
          .select()
          .from(mealOptOuts)
          .where(
            and(
              eq(mealOptOuts.organizationId, orgId),
              eq(mealOptOuts.branchId, branchId),
              eq(mealOptOuts.residentUserId, targetUserId),
              eq(mealOptOuts.mealDate, todayIso)
            )
          ),
        db
          .select()
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.organizationId, orgId),
              eq(attendanceRecords.residentUserId, targetUserId),
              gte(attendanceRecords.attendanceDate, thirtyDaysAgo)
            )
          )
          .orderBy(desc(attendanceRecords.attendanceDate)),
        db
          .select()
          .from(residentMovementLogs)
          .where(
            and(
              eq(residentMovementLogs.organizationId, orgId),
              eq(residentMovementLogs.residentUserId, targetUserId)
            )
          )
          .orderBy(desc(residentMovementLogs.departedAt))
          .limit(8),
        db
          .select()
          .from(residentLeaveRequests)
          .where(
            and(
              eq(residentLeaveRequests.organizationId, orgId),
              eq(residentLeaveRequests.residentUserId, targetUserId)
            )
          )
          .orderBy(desc(residentLeaveRequests.createdAt))
          .limit(8),
        db
          .select()
          .from(hostelNotices)
          .where(eq(hostelNotices.organizationId, orgId))
          .orderBy(desc(hostelNotices.isPinned), desc(hostelNotices.createdAt))
          .limit(20),
      ]);

      const invoiceIds = invoiceRows.map((inv) => inv.id);
      const adjustmentRows =
        invoiceIds.length > 0
          ? await db
              .select()
              .from(invoiceAdjustments)
              .where(inArray(invoiceAdjustments.invoiceId, invoiceIds))
              .orderBy(desc(invoiceAdjustments.createdAt))
          : [];

      const adjByInvoice = new Map<string, typeof adjustmentRows>();
      for (const adj of adjustmentRows) {
        const list = adjByInvoice.get(adj.invoiceId) ?? [];
        list.push(adj);
        adjByInvoice.set(adj.invoiceId, list);
      }

      const billingSummary = computeResidentPortalMetrics(
        invoiceRows.map((inv) => ({
          status: inv.status,
          totalAmount: inv.totalAmount,
          paidAmount: inv.paidAmount,
          balanceDue: inv.balanceDue,
          dueDate: inv.dueDate,
        })),
        todayIso
      );

      const dietary = dietaryRows[0] ?? null;
      const defaultOptIn = dietary ? dietary.defaultOptIn : true;

      const MEAL_ORDER: Array<'breakfast' | 'lunch' | 'snacks' | 'dinner'> = [
        'breakfast',
        'lunch',
        'snacks',
        'dinner',
      ];
      const todayMeals = MEAL_ORDER.map((mealType) => {
        const sched = scheduleRows.find((s) => s.mealType === mealType) ?? null;
        const menu = menuRows.find((m) => m.mealType === mealType) ?? null;
        const pref = optOutRows.find((o) => o.mealType === mealType) ?? null;
        const effectiveDecision = pref ? pref.decision : defaultOptIn ? 'opted_in' : 'skipped';
        return {
          mealType,
          startTime: sched?.startTime ?? null,
          endTime: sched?.endTime ?? null,
          cutoffMinutesBefore: sched?.cutoffMinutesBefore ?? 60,
          menuTitle: menu?.title ?? null,
          menuItems: menu?.description ?? null,
          isVegetarian: menu?.isVegetarian ?? true,
          isSpecialMeal: menu?.isSpecial ?? false,
          effectiveDecision,
          explicitOverride: pref?.decision ?? null,
          overrideReason: pref?.reason ?? null,
        };
      });

      const attendanceBreakdown = {
        present: recentAttendanceRows.filter((r) => r.status === 'present').length,
        late: recentAttendanceRows.filter((r) => r.status === 'late').length,
        absent: recentAttendanceRows.filter((r) => r.status === 'absent').length,
        onApprovedLeave: recentAttendanceRows.filter((r) => r.status === 'on_approved_leave').length,
      };

      const now = new Date();
      const openMovementRaw = movementRows.find((m) => m.status === 'out') ?? null;
      const openMovement = openMovementRaw
        ? {
            id: openMovementRaw.id,
            destination: openMovementRaw.destination,
            purpose: openMovementRaw.purpose,
            departedAt: openMovementRaw.departedAt.toISOString(),
            expectedReturnAt: openMovementRaw.expectedReturnAt.toISOString(),
            isOverdue: computeMovementOverdue(
              openMovementRaw.status,
              openMovementRaw.expectedReturnAt,
              now
            ),
          }
        : null;

      const visibleNotices = noticeRows
        .filter((n) => {
          if (n.branchId && n.branchId !== branchId) return false;
          return validateNoticeVisibility({
            audience: n.audience,
            viewerRole: 'resident',
            expiresOn: n.expiresOn,
            isArchived: n.isArchived,
            todayIso,
          });
        })
        .slice(0, 6)
        .map((n) => ({
          id: n.id,
          title: n.title,
          content: n.content,
          priority: n.priority,
          audience: n.audience,
          isPinned: n.isPinned,
          expiresOn: n.expiresOn,
          createdAt: n.createdAt.toISOString(),
        }));

      const activeBed = activeBedRows[0] ?? null;

      return res.json({
        data: {
          todayDate: todayIso,
          inspectableResidents,
          resident: {
            profileId: profile.id,
            userId: chosen.user.id,
            fullName: chosen.user.fullName,
            email: chosen.user.email,
            phone: chosen.user.phone,
            residentCode: profile.residentCode,
            status: profile.status,
            kycStatus: profile.kycStatus,
            institutionOrEmployer: profile.institutionOrEmployer,
            emergencyContactName: profile.emergencyContactName,
            emergencyContactPhone: profile.emergencyContactPhone,
            checkInDate: profile.checkInDate ? profile.checkInDate.toISOString() : null,
            noticeDate: profile.noticeDate,
            expectedCheckOutDate: profile.expectedCheckOutDate,
            agreedMonthlyRent: profile.agreedMonthlyRent,
            securityDepositHeld: profile.securityDepositHeld,
            currency: activeBed?.currency ?? 'NPR',
            branch: chosen.branch,
            activeBed: activeBed
              ? {
                  allocationId: activeBed.allocationId,
                  bedId: activeBed.bedId,
                  bedCode: activeBed.bedCode,
                  roomId: activeBed.roomId,
                  roomNumber: activeBed.roomNumber,
                  floorLabel: activeBed.floorLabel,
                  buildingName: activeBed.buildingName,
                  buildingCode: activeBed.buildingCode,
                  categoryName: activeBed.categoryName,
                  effectiveMonthlyRent: activeBed.effectiveMonthlyRent,
                  allocatedAt: activeBed.allocatedAt.toISOString(),
                }
              : null,
            admission: latestAdmissionRows[0] ?? null,
            linkedGuardians: guardianRows.map((g) => ({
              id: g.id,
              relationshipType: g.relationshipType,
              fullName: g.guardianName,
              email: g.guardianEmail,
              phone: g.guardianPhone,
            })),
            billing: {
              ...billingSummary,
              currency: activeBed?.currency ?? 'NPR',
              invoices: invoiceRows.map((inv) => ({
                id: inv.id,
                invoiceNumber: inv.invoiceNumber,
                invoiceType: inv.invoiceType,
                billingMonth: inv.billingMonth,
                issueDate: inv.issueDate,
                dueDate: inv.dueDate,
                baseAmount: inv.baseAmount,
                adjustmentAmount: inv.adjustmentAmount,
                totalAmount: inv.totalAmount,
                paidAmount: inv.paidAmount,
                balanceDue: inv.balanceDue,
                currency: inv.currency,
                status: inv.status,
                notes: inv.notes,
                voidReason: inv.voidReason,
                adjustments: (adjByInvoice.get(inv.id) ?? []).map((a) => ({
                  id: a.id,
                  invoiceId: a.invoiceId,
                  adjustmentType: a.adjustmentType,
                  amount: a.amount,
                  signedDelta: a.signedDelta,
                  reason: a.reason,
                  createdByEmail: null,
                  createdAt: a.createdAt.toISOString(),
                })),
              })),
              payments: paymentRows.map((p) => ({
                id: p.payment.id,
                invoiceId: p.payment.invoiceId,
                invoiceNumber: p.invoiceNumber,
                billingMonth: p.billingMonth,
                receiptNumber: p.payment.receiptNumber,
                amount: p.payment.amount,
                currency: p.payment.currency,
                paymentMethod: p.payment.paymentMethod,
                referenceNumber: p.payment.referenceNumber,
                notes: p.payment.notes,
                paidAt: p.payment.paidAt.toISOString(),
              })),
            },
            dietary: dietary
              ? {
                  dietaryType: dietary.dietaryType,
                  allergies: dietary.allergies,
                  defaultOptIn: dietary.defaultOptIn,
                }
              : null,
            todayMeals,
            attendanceSummary: attendanceBreakdown,
            openMovement,
            recentLeaves: leaveRows.map((l) => ({
              id: l.id,
              leaveCode: l.leaveCode,
              leaveType: l.leaveType,
              startDate: l.startDate,
              endDate: l.endDate,
              destination: l.destination,
              status: l.status,
            })),
            notices: visibleNotices,
          },
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load resident self-service portal.');
    }
  }
);
