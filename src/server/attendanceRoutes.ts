import crypto from 'node:crypto';
import express, { type Response } from 'express';
import { and, asc, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/index.ts';
import {
  attendanceRecords,
  bedAllocations,
  beds,
  branches,
  membershipBranchScopes,
  notifications,
  organizationMemberships,
  residentLeaveRequests,
  residentMovementLogs,
  residentProfiles,
  rooms,
  users,
} from '../db/schema.ts';
import {
  type AttendanceSession,
  type AttendanceStatus,
  computeAttendanceSummaryCounts,
  computeMovementOverdue,
  isDateWithinRange,
  type LeaveStatus,
  validateLeaveDateWindow,
  validateLeaveTransition,
  validateMovementDeparture,
} from './attendanceRules.ts';
import { recordAuditEvent } from './audit.ts';
import { type AuthenticatedRequest, enforceTenantAccess } from './auth.ts';
import { createRateLimiter } from './rateLimit.ts';

const attendanceRouter = express.Router();

const writeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 80,
  keyPrefix: 'attendance_write',
});

const uuidSchema = z.string().uuid();
const isoDateSchema = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be formatted as YYYY-MM-DD.');

const ATTENDANCE_SESSIONS = ['morning', 'night_roll_call'] as const;
const ATTENDANCE_STATUSES = ['present', 'absent', 'late', 'on_approved_leave'] as const;
const LEAVE_TYPES = [
  'home_visit',
  'medical',
  'academic_official',
  'personal',
  'emergency',
] as const;
const LEAVE_STATUSES = ['pending', 'approved', 'rejected', 'cancelled', 'completed'] as const;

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
        code: 'DUPLICATE_ATTENDANCE_RECORD',
        message: 'A conflicting attendance or leave record already exists.',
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

function generateLeaveCode(): string {
  const ym = new Date().toISOString().slice(0, 7).replace('-', '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `LV-${ym}-${rand}`;
}

async function verifyBranchInOrg(orgId: string, branchId: string) {
  const [branch] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.id, branchId), eq(branches.organizationId, orgId)))
    .limit(1);
  return branch ?? null;
}

/**
 * Notify ONLY branch operational staff (warden, manager, organization_owner).
 * Strictly excludes Guardians and Kitchen Staff per SRS hard blocks.
 */
async function notifyBranchWardensAndManagers(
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
        inArray(organizationMemberships.role, ['organization_owner', 'manager', 'warden'])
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
      priority: params.priority ?? 'normal',
      title: params.title,
      message: params.message,
    }))
  );
}

// ============================================================================
// 1. DAILY RESIDENT ATTENDANCE REGISTER (RESIDENT-ONLY, GUARDIAN HARD-BLOCKED)
// ============================================================================
attendanceRouter.get(
  '/organizations/:orgId/attendance',
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const branchIdParam =
      typeof req.query.branchId === 'string' && req.query.branchId.trim()
        ? parseUuid(req.query.branchId, 'branchId', res)
        : null;
    if (req.query.branchId && !branchIdParam) return;

    const attendanceDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : todayIso();
    if (!isoDateSchema.safeParse(attendanceDate).success) {
      return res.status(400).json({
        error: { code: 'INVALID_DATE', message: 'date must be formatted as YYYY-MM-DD.' },
      });
    }

    const sessionParam =
      typeof req.query.session === 'string' && req.query.session.trim()
        ? req.query.session.trim()
        : 'night_roll_call';
    const parsedSession = z.enum(ATTENDANCE_SESSIONS).safeParse(sessionParam);
    if (!parsedSession.success) {
      return res.status(400).json({
        error: {
          code: 'INVALID_SESSION',
          message: 'session must be morning or night_roll_call.',
        },
      });
    }
    const session: AttendanceSession = parsedSession.data;

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'attendance:read',
      resourceType: 'attendance_record',
    });
    if (!decision) return;

    try {
      const residentConds = [
        eq(residentProfiles.organizationId, orgId),
        inArray(residentProfiles.status, ['active', 'notice_period']),
      ];

      if (decision.effectiveRole === 'resident') {
        residentConds.push(eq(residentProfiles.userId, req.auth!.user.id));
      } else if (branchIdParam) {
        residentConds.push(eq(residentProfiles.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: {
              attendanceDate,
              session,
              summary: computeAttendanceSummaryCounts({
                totalActiveResidents: 0,
                statuses: [],
              }),
              roster: [],
              personalHistory: [],
            },
          });
        }
        residentConds.push(inArray(residentProfiles.branchId, decision.allowedBranchIds));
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
        .where(and(...residentConds))
        .orderBy(asc(users.fullName));

      if (residentRows.length === 0) {
        return res.json({
          data: {
            attendanceDate,
            session,
            summary: computeAttendanceSummaryCounts({
              totalActiveResidents: 0,
              statuses: [],
            }),
            roster: [],
            personalHistory: [],
          },
        });
      }

      const residentUserIds = residentRows.map((r) => r.residentUserId);

      const [activeBeds, savedRecords, approvedLeaves, openMovements] = await Promise.all([
        db
          .select({
            residentUserId: bedAllocations.residentUserId,
            roomNumber: rooms.roomNumber,
            bedCode: beds.bedCode,
          })
          .from(bedAllocations)
          .innerJoin(rooms, eq(bedAllocations.roomId, rooms.id))
          .innerJoin(beds, eq(bedAllocations.bedId, beds.id))
          .where(
            and(
              eq(bedAllocations.organizationId, orgId),
              eq(bedAllocations.status, 'active'),
              inArray(bedAllocations.residentUserId, residentUserIds)
            )
          ),
        db
          .select()
          .from(attendanceRecords)
          .where(
            and(
              eq(attendanceRecords.organizationId, orgId),
              eq(attendanceRecords.attendanceDate, attendanceDate),
              eq(attendanceRecords.session, session),
              inArray(attendanceRecords.residentUserId, residentUserIds)
            )
          ),
        db
          .select()
          .from(residentLeaveRequests)
          .where(
            and(
              eq(residentLeaveRequests.organizationId, orgId),
              eq(residentLeaveRequests.status, 'approved'),
              lte(residentLeaveRequests.startDate, attendanceDate),
              gte(residentLeaveRequests.endDate, attendanceDate),
              inArray(residentLeaveRequests.residentUserId, residentUserIds)
            )
          ),
        db
          .select({
            id: residentMovementLogs.id,
            residentUserId: residentMovementLogs.residentUserId,
            destination: residentMovementLogs.destination,
            expectedReturnAt: residentMovementLogs.expectedReturnAt,
          })
          .from(residentMovementLogs)
          .where(
            and(
              eq(residentMovementLogs.organizationId, orgId),
              eq(residentMovementLogs.status, 'out'),
              inArray(residentMovementLogs.residentUserId, residentUserIds)
            )
          ),
      ]);

      const bedMap = new Map(activeBeds.map((b) => [b.residentUserId, b]));
      const recordMap = new Map(savedRecords.map((r) => [r.residentUserId, r]));
      const leaveMap = new Map(
        approvedLeaves
          .filter((l) => isDateWithinRange(attendanceDate, l.startDate, l.endDate))
          .map((l) => [l.residentUserId, l])
      );
      const outMap = new Map(openMovements.map((m) => [m.residentUserId, m]));

      const roster = residentRows.map((row) => {
        const bed = bedMap.get(row.residentUserId);
        const saved = recordMap.get(row.residentUserId);
        const approvedLeave = leaveMap.get(row.residentUserId);
        const openExit = outMap.get(row.residentUserId);

        return {
          residentProfileId: row.residentProfileId,
          residentUserId: row.residentUserId,
          residentCode: row.residentCode,
          residentName: row.residentName,
          residentEmail: row.residentEmail,
          residentStatus: row.residentStatus,
          branchId: row.branchId,
          branchName: row.branchName,
          branchCode: row.branchCode,
          roomNumber: bed?.roomNumber ?? null,
          bedCode: bed?.bedCode ?? null,
          recordId: saved?.id ?? null,
          status: (saved?.status ?? null) as AttendanceStatus | null,
          remarks: saved?.remarks ?? null,
          recordedByEmail: saved?.recordedByEmail ?? null,
          recordedAt: saved?.updatedAt ?? null,
          hasApprovedLeave: Boolean(approvedLeave),
          approvedLeaveCode: approvedLeave?.leaveCode ?? null,
          approvedLeaveDestination: approvedLeave?.destination ?? null,
          isCurrentlyOutAtGate: Boolean(openExit),
          gateDestination: openExit?.destination ?? null,
          gateExpectedReturnAt: openExit?.expectedReturnAt ?? null,
        };
      });

      const recordedStatuses = savedRecords.map((r) => r.status as AttendanceStatus);
      const summary = computeAttendanceSummaryCounts({
        totalActiveResidents: roster.length,
        statuses: recordedStatuses,
      });

      const personalHistory =
        decision.effectiveRole === 'resident'
          ? await db
              .select({
                id: attendanceRecords.id,
                attendanceDate: attendanceRecords.attendanceDate,
                session: attendanceRecords.session,
                status: attendanceRecords.status,
                remarks: attendanceRecords.remarks,
                recordedByEmail: attendanceRecords.recordedByEmail,
                updatedAt: attendanceRecords.updatedAt,
              })
              .from(attendanceRecords)
              .where(
                and(
                  eq(attendanceRecords.organizationId, orgId),
                  eq(attendanceRecords.residentUserId, req.auth!.user.id)
                )
              )
              .orderBy(desc(attendanceRecords.attendanceDate), asc(attendanceRecords.session))
              .limit(30)
          : [];

      return res.json({
        data: {
          attendanceDate,
          session,
          summary,
          roster,
          personalHistory,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load resident attendance register.');
    }
  }
);

const upsertAttendanceSchema = z.object({
  branchId: z.string().uuid(),
  attendanceDate: isoDateSchema,
  session: z.enum(ATTENDANCE_SESSIONS),
  entries: z
    .array(
      z.object({
        residentUserId: z.string().uuid(),
        status: z.enum(ATTENDANCE_STATUSES),
        remarks: z.string().trim().max(240).optional().nullable(),
      })
    )
    .min(1)
    .max(250),
});

attendanceRouter.put(
  '/organizations/:orgId/attendance',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = upsertAttendanceSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: parsed.data.branchId,
      capability: 'attendance:manage',
      resourceType: 'attendance_record',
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

      const uniqueResidentIds = Array.from(
        new Set(parsed.data.entries.map((e) => e.residentUserId))
      );

      // Strictly enforce SRS exclusion: ONLY active/notice_period residents in this branch can have attendance.
      // Staff/non-resident user IDs are explicitly rejected.
      const profiles = await db
        .select({
          id: residentProfiles.id,
          userId: residentProfiles.userId,
        })
        .from(residentProfiles)
        .where(
          and(
            eq(residentProfiles.organizationId, orgId),
            eq(residentProfiles.branchId, branch.id),
            inArray(residentProfiles.status, ['active', 'notice_period']),
            inArray(residentProfiles.userId, uniqueResidentIds)
          )
        );

      const profileByUser = new Map(profiles.map((p) => [p.userId, p.id]));
      const invalidUserId = uniqueResidentIds.find((uid) => !profileByUser.has(uid));
      if (invalidUserId) {
        return res.status(400).json({
          error: {
            code: 'NON_RESIDENT_ATTENDANCE_FORBIDDEN',
            message:
              'Attendance roll call is strictly limited to active or notice-period residents assigned to this branch. Staff attendance tracking is not supported.',
          },
        });
      }

      const savedRows = await db.transaction(async (tx) => {
        const results = [];
        for (const entry of parsed.data.entries) {
          const residentProfileId = profileByUser.get(entry.residentUserId)!;
          const [saved] = await tx
            .insert(attendanceRecords)
            .values({
              organizationId: orgId,
              branchId: branch.id,
              residentProfileId,
              residentUserId: entry.residentUserId,
              attendanceDate: parsed.data.attendanceDate,
              session: parsed.data.session,
              status: entry.status,
              remarks: entry.remarks || null,
              recordedByUserId: req.auth!.user.id,
              recordedByEmail: req.auth!.user.email,
            })
            .onConflictDoUpdate({
              target: [
                attendanceRecords.organizationId,
                attendanceRecords.residentUserId,
                attendanceRecords.attendanceDate,
                attendanceRecords.session,
              ],
              set: {
                branchId: branch.id,
                residentProfileId,
                status: entry.status,
                remarks: entry.remarks || null,
                recordedByUserId: req.auth!.user.id,
                recordedByEmail: req.auth!.user.email,
                updatedAt: new Date(),
              },
            })
            .returning();
          results.push(saved);
        }
        return results;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: branch.id,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'attendance.batch_recorded',
        resourceType: 'attendance_record',
        metadata: {
          attendanceDate: parsed.data.attendanceDate,
          session: parsed.data.session,
          residentCount: savedRows.length,
        },
        req,
      });

      return res.json({ data: savedRows, meta: { savedCount: savedRows.length } });
    } catch (error) {
      return handleServerError(res, error, 'Failed to save attendance records.');
    }
  }
);

// ============================================================================
// 2. RESIDENT ENTRY / EXIT GATE MOVEMENT REGISTER (NO OVERNIGHT GUESTS)
// ============================================================================
attendanceRouter.get(
  '/organizations/:orgId/movements',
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
    if (statusParam && statusParam !== 'out' && statusParam !== 'returned') {
      return res.status(400).json({
        error: { code: 'INVALID_STATUS', message: 'status filter must be out or returned.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'movement:read',
      resourceType: 'resident_movement_log',
    });
    if (!decision) return;

    try {
      const conditions = [eq(residentMovementLogs.organizationId, orgId)];
      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(residentMovementLogs.residentUserId, req.auth!.user.id));
      } else if (branchIdParam) {
        conditions.push(eq(residentMovementLogs.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: [],
            meta: { total: 0, currentlyOutCount: 0, overdueCount: 0 },
          });
        }
        conditions.push(inArray(residentMovementLogs.branchId, decision.allowedBranchIds));
      }

      if (statusParam === 'out' || statusParam === 'returned') {
        conditions.push(eq(residentMovementLogs.status, statusParam));
      }

      const rows = await db
        .select({
          id: residentMovementLogs.id,
          organizationId: residentMovementLogs.organizationId,
          branchId: residentMovementLogs.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          residentProfileId: residentMovementLogs.residentProfileId,
          residentUserId: residentMovementLogs.residentUserId,
          residentName: users.fullName,
          residentCode: residentProfiles.residentCode,
          leaveRequestId: residentMovementLogs.leaveRequestId,
          destination: residentMovementLogs.destination,
          purpose: residentMovementLogs.purpose,
          status: residentMovementLogs.status,
          departedAt: residentMovementLogs.departedAt,
          expectedReturnAt: residentMovementLogs.expectedReturnAt,
          returnedAt: residentMovementLogs.returnedAt,
          loggedOutByEmail: residentMovementLogs.loggedOutByEmail,
          loggedInByEmail: residentMovementLogs.loggedInByEmail,
          notes: residentMovementLogs.notes,
          createdAt: residentMovementLogs.createdAt,
        })
        .from(residentMovementLogs)
        .innerJoin(users, eq(residentMovementLogs.residentUserId, users.id))
        .innerJoin(
          residentProfiles,
          eq(residentMovementLogs.residentProfileId, residentProfiles.id)
        )
        .innerJoin(branches, eq(residentMovementLogs.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(residentMovementLogs.departedAt))
        .limit(200);

      const userIds = Array.from(new Set(rows.map((r) => r.residentUserId)));
      const leaveIds = Array.from(
        new Set(rows.map((r) => r.leaveRequestId).filter((id): id is string => Boolean(id)))
      );

      const [activeBeds, linkedLeaves] = await Promise.all([
        userIds.length > 0
          ? db
              .select({
                residentUserId: bedAllocations.residentUserId,
                roomNumber: rooms.roomNumber,
                bedCode: beds.bedCode,
              })
              .from(bedAllocations)
              .innerJoin(rooms, eq(bedAllocations.roomId, rooms.id))
              .innerJoin(beds, eq(bedAllocations.bedId, beds.id))
              .where(
                and(
                  eq(bedAllocations.organizationId, orgId),
                  eq(bedAllocations.status, 'active'),
                  inArray(bedAllocations.residentUserId, userIds)
                )
              )
          : Promise.resolve([]),
        leaveIds.length > 0
          ? db
              .select({
                id: residentLeaveRequests.id,
                leaveCode: residentLeaveRequests.leaveCode,
              })
              .from(residentLeaveRequests)
              .where(inArray(residentLeaveRequests.id, leaveIds))
          : Promise.resolve([]),
      ]);

      const bedMap = new Map(activeBeds.map((b) => [b.residentUserId, b]));
      const leaveMap = new Map(linkedLeaves.map((l) => [l.id, l.leaveCode]));

      const now = new Date();
      const enriched = rows.map((row) => {
        const bed = bedMap.get(row.residentUserId);
        return {
          ...row,
          roomNumber: bed?.roomNumber ?? null,
          bedCode: bed?.bedCode ?? null,
          leaveCode: row.leaveRequestId ? leaveMap.get(row.leaveRequestId) ?? null : null,
          isOverdue: computeMovementOverdue(row.status, row.expectedReturnAt, now),
        };
      });

      return res.json({
        data: enriched,
        meta: {
          total: enriched.length,
          currentlyOutCount: enriched.filter((r) => r.status === 'out').length,
          overdueCount: enriched.filter((r) => r.isOverdue).length,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load gate movement register.');
    }
  }
);

const logDepartureSchema = z.object({
  residentUserId: z.string().uuid(),
  destination: z.string().trim().min(2).max(160),
  purpose: z.string().trim().min(2).max(240),
  expectedReturnAt: z.string().datetime({ offset: true }).or(z.string().min(10)),
  leaveRequestId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(300).optional().nullable(),
});

attendanceRouter.post(
  '/organizations/:orgId/movements/depart',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = logDepartureSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const expectedReturnDate = new Date(parsed.data.expectedReturnAt);
    if (Number.isNaN(expectedReturnDate.getTime())) {
      return res.status(400).json({
        error: {
          code: 'INVALID_RETURN_TIMESTAMP',
          message: 'expectedReturnAt must be a valid ISO date/time.',
        },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'movement:manage',
      resourceType: 'resident_movement_log',
    });
    if (!decision) return;

    try {
      const result = await db.transaction(async (tx) => {
        const [profile] = await tx
          .select()
          .from(residentProfiles)
          .where(
            and(
              eq(residentProfiles.organizationId, orgId),
              eq(residentProfiles.userId, parsed.data.residentUserId),
              inArray(residentProfiles.status, ['active', 'notice_period'])
            )
          )
          .for('update')
          .limit(1);

        if (!profile) {
          return {
            status: 404 as const,
            error: {
              code: 'ACTIVE_RESIDENT_REQUIRED',
              message:
                'Gate movement tracking is strictly limited to verified active or notice-period hostel residents.',
            },
          };
        }

        if (
          decision.allowedBranchIds !== 'all' &&
          !decision.allowedBranchIds.includes(profile.branchId)
        ) {
          return {
            status: 403 as const,
            error: {
              code: 'CROSS_BRANCH_DENIED',
              message: 'Resident is assigned to a branch outside your authorized scope.',
            },
          };
        }

        const [openExit] = await tx
          .select({ id: residentMovementLogs.id })
          .from(residentMovementLogs)
          .where(
            and(
              eq(residentMovementLogs.organizationId, orgId),
              eq(residentMovementLogs.residentUserId, profile.userId),
              eq(residentMovementLogs.status, 'out')
            )
          )
          .limit(1);

        const departedAt = new Date();
        const check = validateMovementDeparture({
          residentHasOpenMovement: Boolean(openExit),
          departedAt,
          expectedReturnAt: expectedReturnDate,
        });

        if (!check.valid) {
          return {
            status: check.code === 'RESIDENT_ALREADY_OUT' ? (409 as const) : (400 as const),
            error: { code: check.code, message: check.message },
          };
        }

        let validatedLeaveId: string | null = null;
        if (parsed.data.leaveRequestId) {
          const [leave] = await tx
            .select()
            .from(residentLeaveRequests)
            .where(
              and(
                eq(residentLeaveRequests.id, parsed.data.leaveRequestId),
                eq(residentLeaveRequests.organizationId, orgId),
                eq(residentLeaveRequests.residentUserId, profile.userId)
              )
            )
            .limit(1);

          if (!leave || leave.status !== 'approved') {
            return {
              status: 400 as const,
              error: {
                code: 'INVALID_LEAVE_REFERENCE',
                message: 'Linked leave request must be approved and belong to this resident.',
              },
            };
          }
          validatedLeaveId = leave.id;
        }

        const [created] = await tx
          .insert(residentMovementLogs)
          .values({
            organizationId: orgId,
            branchId: profile.branchId,
            residentProfileId: profile.id,
            residentUserId: profile.userId,
            leaveRequestId: validatedLeaveId,
            destination: parsed.data.destination,
            purpose: parsed.data.purpose,
            status: 'out',
            departedAt,
            expectedReturnAt: expectedReturnDate,
            loggedOutByUserId: req.auth!.user.id,
            loggedOutByEmail: req.auth!.user.email,
            notes: parsed.data.notes || null,
          })
          .returning();

        return { status: 201 as const, data: created, branchId: profile.branchId };
      });

      if ('error' in result) {
        return res.status(result.status).json({ error: result.error });
      }

      await recordAuditEvent({
        organizationId: orgId,
        branchId: result.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'movement.depart_logged',
        resourceType: 'resident_movement_log',
        resourceId: result.data.id,
        metadata: {
          residentUserId: result.data.residentUserId,
          destination: result.data.destination,
          expectedReturnAt: result.data.expectedReturnAt.toISOString(),
        },
        req,
      });

      return res.status(201).json({ data: result.data });
    } catch (error) {
      return handleServerError(res, error, 'Failed to log resident gate departure.');
    }
  }
);

const logReturnSchema = z.object({
  notes: z.string().trim().max(300).optional().nullable(),
});

attendanceRouter.post(
  '/movements/:movementId/return',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const movementId = parseUuid(req.params.movementId, 'movementId', res);
    if (!movementId) return;

    const parsed = logReturnSchema.safeParse(req.body ?? {});
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [lookup] = await db
        .select({
          id: residentMovementLogs.id,
          organizationId: residentMovementLogs.organizationId,
          branchId: residentMovementLogs.branchId,
        })
        .from(residentMovementLogs)
        .where(eq(residentMovementLogs.id, movementId))
        .limit(1);

      if (!lookup) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Gate movement record not found.' },
        });
      }

      const decision = await enforceTenantAccess(req, res, {
        organizationId: lookup.organizationId,
        branchId: lookup.branchId,
        capability: 'movement:manage',
        resourceType: 'resident_movement_log',
        resourceId: lookup.id,
      });
      if (!decision) return;

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(residentMovementLogs)
          .where(eq(residentMovementLogs.id, movementId))
          .for('update')
          .limit(1);

        if (!locked) {
          return {
            status: 404 as const,
            error: { code: 'NOT_FOUND', message: 'Gate movement record not found.' },
          };
        }

        if (locked.status !== 'out') {
          return {
            status: 409 as const,
            error: {
              code: 'MOVEMENT_ALREADY_RETURNED',
              message: 'Resident return has already been logged for this exit record.',
            },
          };
        }

        const now = new Date();
        const [updated] = await tx
          .update(residentMovementLogs)
          .set({
            status: 'returned',
            returnedAt: now,
            loggedInByUserId: req.auth!.user.id,
            loggedInByEmail: req.auth!.user.email,
            notes: parsed.data.notes ?? locked.notes,
            updatedAt: now,
          })
          .where(eq(residentMovementLogs.id, locked.id))
          .returning();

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
        action: 'movement.return_logged',
        resourceType: 'resident_movement_log',
        resourceId: result.data.id,
        metadata: {
          residentUserId: result.data.residentUserId,
          returnedAt: result.data.returnedAt?.toISOString() ?? null,
        },
        req,
      });

      return res.json({ data: result.data });
    } catch (error) {
      return handleServerError(res, error, 'Failed to log resident return.');
    }
  }
);

// ============================================================================
// 3. RESIDENT TEMPORARY LEAVE REQUESTS & APPROVALS (GUARDIAN HARD-BLOCKED)
// ============================================================================
attendanceRouter.get(
  '/organizations/:orgId/leaves',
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
    if (statusParam && !z.enum(LEAVE_STATUSES).safeParse(statusParam).success) {
      return res.status(400).json({
        error: { code: 'INVALID_STATUS', message: 'Unsupported leave status filter.' },
      });
    }

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      branchId: branchIdParam,
      capability: 'leave:read',
      resourceType: 'resident_leave_request',
    });
    if (!decision) return;

    try {
      const conditions = [eq(residentLeaveRequests.organizationId, orgId)];
      if (decision.effectiveRole === 'resident') {
        conditions.push(eq(residentLeaveRequests.residentUserId, req.auth!.user.id));
      } else if (branchIdParam) {
        conditions.push(eq(residentLeaveRequests.branchId, branchIdParam));
      } else if (decision.allowedBranchIds !== 'all') {
        if (decision.allowedBranchIds.length === 0) {
          return res.json({
            data: [],
            meta: { total: 0, pendingCount: 0, approvedCount: 0 },
          });
        }
        conditions.push(inArray(residentLeaveRequests.branchId, decision.allowedBranchIds));
      }

      if (statusParam) {
        conditions.push(eq(residentLeaveRequests.status, statusParam as LeaveStatus));
      }

      const rows = await db
        .select({
          id: residentLeaveRequests.id,
          organizationId: residentLeaveRequests.organizationId,
          branchId: residentLeaveRequests.branchId,
          branchName: branches.name,
          branchCode: branches.code,
          residentProfileId: residentLeaveRequests.residentProfileId,
          residentUserId: residentLeaveRequests.residentUserId,
          residentName: users.fullName,
          residentCode: residentProfiles.residentCode,
          leaveCode: residentLeaveRequests.leaveCode,
          leaveType: residentLeaveRequests.leaveType,
          startDate: residentLeaveRequests.startDate,
          endDate: residentLeaveRequests.endDate,
          destination: residentLeaveRequests.destination,
          reason: residentLeaveRequests.reason,
          status: residentLeaveRequests.status,
          reviewedByEmail: residentLeaveRequests.reviewedByEmail,
          reviewedAt: residentLeaveRequests.reviewedAt,
          reviewNotes: residentLeaveRequests.reviewNotes,
          createdAt: residentLeaveRequests.createdAt,
        })
        .from(residentLeaveRequests)
        .innerJoin(users, eq(residentLeaveRequests.residentUserId, users.id))
        .innerJoin(
          residentProfiles,
          eq(residentLeaveRequests.residentProfileId, residentProfiles.id)
        )
        .innerJoin(branches, eq(residentLeaveRequests.branchId, branches.id))
        .where(and(...conditions))
        .orderBy(desc(residentLeaveRequests.createdAt))
        .limit(200);

      const userIds = Array.from(new Set(rows.map((r) => r.residentUserId)));
      const activeBeds =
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
      const roomMap = new Map(activeBeds.map((b) => [b.residentUserId, b.roomNumber]));

      const enriched = rows.map((row) => ({
        ...row,
        roomNumber: roomMap.get(row.residentUserId) ?? null,
      }));

      return res.json({
        data: enriched,
        meta: {
          total: enriched.length,
          pendingCount: enriched.filter((r) => r.status === 'pending').length,
          approvedCount: enriched.filter((r) => r.status === 'approved').length,
        },
      });
    } catch (error) {
      return handleServerError(res, error, 'Failed to load leave requests.');
    }
  }
);

const createLeaveSchema = z.object({
  residentUserId: z.string().uuid().optional(),
  leaveType: z.enum(LEAVE_TYPES).default('home_visit'),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  destination: z.string().trim().min(2).max(160),
  reason: z.string().trim().min(3).max(400),
});

attendanceRouter.post(
  '/organizations/:orgId/leaves',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const orgId = parseUuid(req.params.orgId, 'organizationId', res);
    if (!orgId) return;

    const parsed = createLeaveSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    const decision = await enforceTenantAccess(req, res, {
      organizationId: orgId,
      capability: 'leave:request',
      resourceType: 'resident_leave_request',
    });
    if (!decision) return;

    if (
      decision.effectiveRole === 'resident' &&
      parsed.data.residentUserId &&
      parsed.data.residentUserId !== req.auth!.user.id
    ) {
      return res.status(403).json({
        error: {
          code: 'SELF_SCOPE_VIOLATION',
          message: 'Residents can only submit temporary leave requests for themselves.',
        },
      });
    }

    const targetResidentUserId =
      decision.effectiveRole === 'resident'
        ? req.auth!.user.id
        : parsed.data.residentUserId || req.auth!.user.id;

    const dateCheck = validateLeaveDateWindow({
      startDate: parsed.data.startDate,
      endDate: parsed.data.endDate,
    });
    if (!dateCheck.valid) {
      return res.status(400).json({
        error: { code: dateCheck.code, message: dateCheck.message },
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
            message: 'Temporary leave requests are only available for active or notice-period residents.',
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

      const created = await db.transaction(async (tx) => {
        const leaveCode = generateLeaveCode();
        const [inserted] = await tx
          .insert(residentLeaveRequests)
          .values({
            organizationId: orgId,
            branchId: profile.branchId,
            residentProfileId: profile.id,
            residentUserId: profile.userId,
            leaveCode,
            leaveType: parsed.data.leaveType,
            startDate: parsed.data.startDate,
            endDate: parsed.data.endDate,
            destination: parsed.data.destination,
            reason: parsed.data.reason,
            status: 'pending',
          })
          .returning();

        // Notify branch wardens/managers/owners ONLY — NEVER notify Guardians
        await notifyBranchWardensAndManagers(tx, {
          organizationId: orgId,
          branchId: profile.branchId,
          senderUserId: req.auth!.user.id,
          title: `Leave request ${leaveCode} submitted`,
          message: `${req.auth!.user.fullName} requested ${parsed.data.leaveType.replace('_', ' ')} leave (${parsed.data.startDate} to ${parsed.data.endDate}) to ${parsed.data.destination}.`,
          priority: 'normal',
        });

        return inserted;
      });

      await recordAuditEvent({
        organizationId: orgId,
        branchId: profile.branchId,
        actorUserId: req.auth!.user.id,
        actorEmail: req.auth!.user.email,
        actorRole: decision.effectiveRole!,
        action: 'leave.requested',
        resourceType: 'resident_leave_request',
        resourceId: created.id,
        metadata: {
          leaveCode: created.leaveCode,
          leaveType: created.leaveType,
          startDate: created.startDate,
          endDate: created.endDate,
          durationDays: dateCheck.durationDays,
        },
        req,
      });

      return res.status(201).json({ data: created });
    } catch (error) {
      return handleServerError(res, error, 'Failed to submit leave request.');
    }
  }
);

const leaveDecisionSchema = z.object({
  status: z.enum(['approved', 'rejected', 'cancelled', 'completed']),
  reviewNotes: z.string().trim().max(300).optional().nullable(),
});

attendanceRouter.post(
  '/leaves/:leaveId/decision',
  writeLimiter,
  async (req: AuthenticatedRequest, res) => {
    const leaveId = parseUuid(req.params.leaveId, 'leaveId', res);
    if (!leaveId) return;

    const parsed = leaveDecisionSchema.safeParse(req.body);
    if (!parsed.success) return sendValidationError(res, parsed.error);

    try {
      const [lookup] = await db
        .select()
        .from(residentLeaveRequests)
        .where(eq(residentLeaveRequests.id, leaveId))
        .limit(1);

      if (!lookup) {
        return res.status(404).json({
          error: { code: 'NOT_FOUND', message: 'Leave request not found.' },
        });
      }

      const actorMembership = req.auth!.memberships.find(
        (m) => m.organizationId === lookup.organizationId && m.status === 'active'
      );
      const isResidentCaller =
        !req.auth!.user.isPlatformSuperAdmin && actorMembership?.role === 'resident';

      const decision = await enforceTenantAccess(req, res, {
        organizationId: lookup.organizationId,
        branchId: lookup.branchId,
        capability: isResidentCaller ? 'leave:request' : 'leave:approve',
        resourceType: 'resident_leave_request',
        resourceId: lookup.id,
      });
      if (!decision) return;

      if (isResidentCaller && lookup.residentUserId !== req.auth!.user.id) {
        return res.status(403).json({
          error: {
            code: 'SELF_SCOPE_VIOLATION',
            message: 'Residents can only cancel their own pending leave requests.',
          },
        });
      }

      const result = await db.transaction(async (tx) => {
        const [locked] = await tx
          .select()
          .from(residentLeaveRequests)
          .where(eq(residentLeaveRequests.id, leaveId))
          .for('update')
          .limit(1);

        if (!locked) {
          return {
            status: 404 as const,
            error: { code: 'NOT_FOUND', message: 'Leave request not found.' },
          };
        }

        const transition = validateLeaveTransition({
          currentStatus: locked.status as LeaveStatus,
          nextStatus: parsed.data.status,
          actorIsResidentSelfOnly: isResidentCaller,
        });

        if (!transition.valid) {
          return {
            status:
              transition.code === 'RESIDENT_APPROVAL_FORBIDDEN' ? (403 as const) : (409 as const),
            error: { code: transition.code, message: transition.message },
          };
        }

        const now = new Date();
        const [updated] = await tx
          .update(residentLeaveRequests)
          .set({
            status: parsed.data.status,
            reviewedByUserId: req.auth!.user.id,
            reviewedByEmail: req.auth!.user.email,
            reviewedAt: now,
            reviewNotes: parsed.data.reviewNotes || null,
            updatedAt: now,
          })
          .where(eq(residentLeaveRequests.id, locked.id))
          .returning();

        // Notify ONLY the resident on staff approval/rejection — STRICTLY NEVER notify Guardians
        if (parsed.data.status === 'approved' || parsed.data.status === 'rejected') {
          await tx.insert(notifications).values({
            organizationId: locked.organizationId,
            branchId: locked.branchId,
            recipientUserId: locked.residentUserId,
            senderUserId: req.auth!.user.id,
            category: 'operations',
            priority: 'normal',
            title: `Leave ${locked.leaveCode} ${parsed.data.status}`,
            message: `Your temporary leave request (${locked.startDate} to ${locked.endDate}) was ${parsed.data.status}${parsed.data.reviewNotes ? `: ${parsed.data.reviewNotes}` : '.'}`,
          });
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
        action: `leave.${parsed.data.status}`,
        resourceType: 'resident_leave_request',
        resourceId: result.data.id,
        metadata: {
          leaveCode: result.data.leaveCode,
          previousStatus: lookup.status,
          nextStatus: parsed.data.status,
        },
        req,
      });

      return res.json({ data: result.data });
    } catch (error) {
      return handleServerError(res, error, 'Failed to process leave decision.');
    }
  }
);

export default attendanceRouter;
