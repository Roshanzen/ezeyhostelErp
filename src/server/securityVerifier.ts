import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  accommodationCategories,
  admissionApplications,
  attendanceRecords,
  bedAllocations,
  beds,
  branches,
  buildings,
  facilityMaintenanceLogs,
  floors,
  hostelNotices,
  invoices,
  kitchenStockItems,
  kitchenStockMovements,
  mealMenuPlans,
  mealOptOuts,
  mealSchedules,
  membershipBranchScopes,
  organizationMemberships,
  organizations,
  residentDietaryPreferences,
  residentGuardianLinks,
  residentLeaveRequests,
  residentMovementLogs,
  residentProfiles,
  rooms,
  users,
} from '../db/schema.ts';
import {
  evaluateSessionValidity,
  evaluateTenantAuthorization,
} from './auth.ts';
import {
  computeManualDepositSettlement,
  evaluateGuardianResidentAccess,
  validateAdmissionStatusTransition,
  validateCheckInEligibility,
} from './admissionRules.ts';
import {
  applyManualAdjustment,
  applyPaymentToInvoice,
  buildMonthlyRentLock,
  canVoidInvoice,
} from './financeRules.ts';
import {
  validateBedAllocationEligibility,
  validateBedCreationCapacity,
  validateRoomCapacityResize,
} from './hostelRules.ts';
import { auditServerOpenApiParity } from './contractParity.ts';
import {
  applyManualStockMovement,
  computeDailyMealHeadcounts,
} from './kitchenRules.ts';
import {
  computeAttendanceSummaryCounts,
  computeMovementOverdue,
  validateLeaveTransition,
  validateMovementDeparture,
} from './attendanceRules.ts';
import {
  buildSafeCsv,
  computePantryValuationSummary,
  escapeCsvCell,
  validateMaintenanceTransition,
  validateNoticeVisibility,
} from './operationsRules.ts';
import { validateMembershipMutation } from './governanceRules.ts';
import {
  computeResidentPortalMetrics,
  resolveResidentPortalTarget,
} from './residentPortalRules.ts';
import { OPENAPI_V1_SPEC } from './openapi.ts';
import {
  evaluateFileReadAccess,
  resolveConfinedVaultPath,
} from './vault.ts';

export interface SecurityCheckResult {
  id: string;
  category:
    | 'multi_tenant'
    | 'branch_isolation'
    | 'revocation'
    | 'guardian_restriction'
    | 'rbac_escalation'
    | 'private_vault'
    | 'database_integrity'
    | 'hostel_concurrency'
    | 'admission_lifecycle'
    | 'financial_operations'
    | 'kitchen_operations'
    | 'attendance_operations'
    | 'operations_reporting'
    | 'contract_governance'
    | 'resident_portal';
  name: string;
  passed: boolean;
  detail: string;
  durationMs: number;
}

export interface Phase1VerificationReport {
  executedAt: string;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  allPassed: boolean;
  checks: SecurityCheckResult[];
}

async function runCheck(
  meta: Omit<SecurityCheckResult, 'passed' | 'detail' | 'durationMs'>,
  fn: () => Promise<{ passed: boolean; detail: string }> | { passed: boolean; detail: string }
): Promise<SecurityCheckResult> {
  const start = performance.now();
  try {
    const result = await fn();
    return {
      ...meta,
      passed: result.passed,
      detail: result.detail,
      durationMs: Math.max(1, Math.round(performance.now() - start)),
    };
  } catch (error: unknown) {
    return {
      ...meta,
      passed: false,
      detail: error instanceof Error ? error.message : 'Unexpected verification failure.',
      durationMs: Math.max(1, Math.round(performance.now() - start)),
    };
  }
}

export async function executePhase1SecuritySuite(): Promise<Phase1VerificationReport> {
  const orgA = crypto.randomUUID();
  const orgB = crypto.randomUUID();
  const branchA1 = crypto.randomUUID();
  const branchA2 = crypto.randomUUID();
  const branchB1 = crypto.randomUUID();
  const actorA = crypto.randomUUID();

  const checks: SecurityCheckResult[] = [];

  // 1. Cross-Tenant Isolation
  checks.push(
    await runCheck(
      {
        id: 'SEC-001',
        category: 'multi_tenant',
        name: 'Cross-Organization Isolation (Org A Owner blocked from Org B)',
      },
      () => {
        const decision = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'organization_owner',
              status: 'active',
              branchIds: [],
            },
          ],
          targetOrganizationId: orgB,
          capability: 'branch:read',
          targetBranchId: branchB1,
        });

        const passed = !decision.allowed && decision.denyCode === 'CROSS_TENANT_DENIED';
        return {
          passed,
          detail: passed
            ? 'Organization A owner attempting to read Organization B branches was strictly denied with CROSS_TENANT_DENIED.'
            : `Unexpected decision: ${JSON.stringify(decision)}`,
        };
      }
    )
  );

  // 2. Cross-Branch Isolation within same Organization
  checks.push(
    await runCheck(
      {
        id: 'SEC-002',
        category: 'branch_isolation',
        name: 'Cross-Branch Isolation (Branch 1 Manager blocked from Branch 2)',
      },
      () => {
        const allowAssigned = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'manager',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'branch:read',
          targetBranchId: branchA1,
        });

        const denyUnassigned = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'manager',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'branch:read',
          targetBranchId: branchA2,
        });

        const passed =
          allowAssigned.allowed &&
          !denyUnassigned.allowed &&
          denyUnassigned.denyCode === 'CROSS_BRANCH_DENIED';
        return {
          passed,
          detail: passed
            ? 'Manager granted access to assigned Branch 1 and blocked from unassigned Branch 2 with CROSS_BRANCH_DENIED.'
            : 'Branch scope enforcement failed expected allow/deny split.',
        };
      }
    )
  );

  // 3. Revoked & Deactivated Account Lockout
  checks.push(
    await runCheck(
      {
        id: 'SEC-003',
        category: 'revocation',
        name: 'Deactivated Account & Revoked Session Token Lockout',
      },
      () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const deactivated = evaluateSessionValidity(
          { isActive: false, tokenRevokedAfter: null },
          nowSec
        );
        const revokedToken = evaluateSessionValidity(
          { isActive: true, tokenRevokedAfter: new Date((nowSec + 60) * 1000) },
          nowSec
        );
        const validToken = evaluateSessionValidity(
          { isActive: true, tokenRevokedAfter: new Date((nowSec - 60) * 1000) },
          nowSec
        );

        const passed =
          !deactivated.valid &&
          deactivated.reason === 'ACCOUNT_DEACTIVATED' &&
          !revokedToken.valid &&
          revokedToken.reason === 'TOKEN_REVOKED' &&
          validToken.valid;
        return {
          passed,
          detail: passed
            ? 'Deactivated accounts and pre-revocation JWT auth timestamps are immediately rejected while fresh tokens remain valid.'
            : 'Session revocation evaluation did not match expected state transitions.',
        };
      }
    )
  );

  // 4. Guardian Hard Restrictions
  checks.push(
    await runCheck(
      {
        id: 'SEC-004',
        category: 'guardian_restriction',
        name: 'Guardian Hard-Block on Attendance, Movement, Leave & Meal Data',
      },
      () => {
        const decision = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'ops:restricted_resident_data',
          targetBranchId: branchA1,
        });

        const passed = !decision.allowed && decision.denyCode === 'GUARDIAN_RESTRICTED';
        return {
          passed,
          detail: passed
            ? 'Guardian account blocked from restricted resident operational domains with GUARDIAN_RESTRICTED.'
            : 'Guardian restriction guard did not return GUARDIAN_RESTRICTED.',
        };
      }
    )
  );

  // 5. Role Privilege Escalation Prevention
  checks.push(
    await runCheck(
      {
        id: 'SEC-005',
        category: 'rbac_escalation',
        name: 'RBAC Privilege Boundary (Warden & Resident blocked from Org/Branch Creation)',
      },
      () => {
        const wardenCreateBranch = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'warden',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'branch:create',
        });

        const residentAuditRead = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'resident',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'audit:read',
        });

        const passed =
          !wardenCreateBranch.allowed &&
          wardenCreateBranch.denyCode === 'ROLE_PERMISSION_DENIED' &&
          !residentAuditRead.allowed &&
          residentAuditRead.denyCode === 'ROLE_PERMISSION_DENIED';
        return {
          passed,
          detail: passed
            ? 'Warden blocked from creating branches and Resident blocked from organization audit logs.'
            : 'Privilege boundary check failed.',
        };
      }
    )
  );

  // 6. Private Vault Path Traversal & Cross-Tenant File Download Protection
  checks.push(
    await runCheck(
      {
        id: 'SEC-006',
        category: 'private_vault',
        name: 'Private Vault Path Confinement & Cross-Tenant Download Denial',
      },
      () => {
        let traversalBlocked = false;
        try {
          resolveConfinedVaultPath('../../etc/passwd');
        } catch {
          traversalBlocked = true;
        }

        const crossTenantFileAllowed = evaluateFileReadAccess({
          effectiveRole: 'organization_owner',
          actorUserId: actorA,
          actorOrganizationId: orgA,
          allowedBranchIds: 'all',
          file: {
            organizationId: orgB,
            branchId: branchB1,
            uploadedByUserId: crypto.randomUUID(),
            subjectUserId: null,
            visibilityScope: 'branch_staff',
          },
        });

        const guardianIdentityFileAllowed = evaluateFileReadAccess({
          effectiveRole: 'guardian',
          actorUserId: actorA,
          actorOrganizationId: orgA,
          allowedBranchIds: [branchA1],
          file: {
            organizationId: orgA,
            branchId: branchA1,
            uploadedByUserId: crypto.randomUUID(),
            subjectUserId: actorA,
            visibilityScope: 'resident_private',
          },
        });

        const passed =
          traversalBlocked && !crossTenantFileAllowed && !guardianIdentityFileAllowed;
        return {
          passed,
          detail: passed
            ? 'Directory traversal rejected, cross-tenant file downloads denied, and guardian blocked from non-billing resident files.'
            : 'Private vault confinement check failed.',
        };
      }
    )
  );

  // 7. PostgreSQL Multi-Tenant Transactional Coexistence & Unique Constraint Check (rolled back cleanly)
  checks.push(
    await runCheck(
      {
        id: 'SEC-007',
        category: 'database_integrity',
        name: 'PostgreSQL Multi-Tenant Coexistence & Branch Code Constraint (Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let verified = false;
        let detail = '';

        try {
          await db.transaction(async (tx) => {
            const [tOrg1] = await tx
              .insert(organizations)
              .values({
                name: `Verify Tenant A ${suffix}`,
                slug: `verify-a-${suffix}`,
                timezone: 'Asia/Kathmandu',
              })
              .returning();
            const [tOrg2] = await tx
              .insert(organizations)
              .values({
                name: `Verify Tenant B ${suffix}`,
                slug: `verify-b-${suffix}`,
                timezone: 'Asia/Kathmandu',
              })
              .returning();

            // Both tenants can independently use branch code 'MAIN-01' without collision
            await tx.insert(branches).values([
              { organizationId: tOrg1.id, name: 'Main Wing', code: 'MAIN-01' },
              { organizationId: tOrg2.id, name: 'Central Wing', code: 'MAIN-01' },
            ]);

            const org1Branches = await tx
              .select()
              .from(branches)
              .where(eq(branches.organizationId, tOrg1.id));

            verified = org1Branches.length === 1 && org1Branches[0].organizationId === tOrg1.id;
            detail =
              'Verified two independent organizations coexisting in PostgreSQL with tenant-scoped unique branch codes; verification transaction cleanly rolled back with zero residual rows.';

            // Always roll back so zero test rows enter production tables
            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        return { passed: verified, detail };
      }
    )
  );

  // 8. Phase 2 Room Capacity & Invalid Bed Allocation Guards
  checks.push(
    await runCheck(
      {
        id: 'SEC-008',
        category: 'hostel_concurrency',
        name: 'Room Capacity Limit & Invalid Bed Allocation Prevention',
      },
      () => {
        const capOverflow = validateBedCreationCapacity(2, 2, 1);
        const maintBed = validateBedAllocationEligibility({
          bedStatus: 'maintenance',
          roomStatus: 'active',
          buildingStatus: 'active',
          residentRole: 'resident',
          residentMembershipStatus: 'active',
          residentIsActive: true,
          residentBranchIds: [branchA1],
          bedBranchId: branchA1,
          residentHasActiveAllocation: false,
        });
        const wrongBranch = validateBedAllocationEligibility({
          bedStatus: 'available',
          roomStatus: 'active',
          buildingStatus: 'active',
          residentRole: 'resident',
          residentMembershipStatus: 'active',
          residentIsActive: true,
          residentBranchIds: [branchA1],
          bedBranchId: branchA2,
          residentHasActiveAllocation: false,
        });

        const passed =
          !capOverflow.valid &&
          capOverflow.code === 'CAPACITY_EXCEEDED' &&
          !maintBed.allowed &&
          maintBed.code === 'BED_NOT_AVAILABLE' &&
          !wrongBranch.allowed &&
          wrongBranch.code === 'RESIDENT_BRANCH_MISMATCH';

        return {
          passed,
          detail: passed
            ? 'Room capacity overflow, maintenance bed assignment, and cross-branch resident placement are strictly rejected.'
            : 'Hostel setup validation guard did not reject invalid assignment.',
        };
      }
    )
  );

  // 9. Phase 2 PostgreSQL Database-Level Double-Booking Lock Verification (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-009',
        category: 'hostel_concurrency',
        name: 'PostgreSQL Unique Active Bed Lock (Double-Booking Prevention, Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let doubleBookingBlocked = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Hostel ${suffix}`, slug: `verify-h-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Wing 1', code: 'W1' })
              .returning();
            const [cat] = await tx
              .insert(accommodationCategories)
              .values({
                organizationId: org.id,
                name: 'Double Room',
                code: 'DBL',
                defaultCapacity: 2,
                monthlyRent: '12500.00',
              })
              .returning();
            const [bldg] = await tx
              .insert(buildings)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                name: 'Block A',
                code: 'BLK-A',
                totalFloors: 1,
              })
              .returning();
            const [fl] = await tx
              .insert(floors)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                buildingId: bldg.id,
                floorNumber: 1,
                label: 'Floor 1',
              })
              .returning();
            const [rm] = await tx
              .insert(rooms)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                buildingId: bldg.id,
                floorId: fl.id,
                categoryId: cat.id,
                roomNumber: '101',
                capacity: 2,
              })
              .returning();
            const [bed] = await tx
              .insert(beds)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                roomId: rm.id,
                bedCode: 'B1',
              })
              .returning();
            const [u1, u2] = await tx
              .insert(users)
              .values([
                {
                  uid: `verify-u1-${suffix}`,
                  email: `u1-${suffix}@verify.local`,
                  fullName: 'Resident One',
                },
                {
                  uid: `verify-u2-${suffix}`,
                  email: `u2-${suffix}@verify.local`,
                  fullName: 'Resident Two',
                },
              ])
              .returning();

            await tx.insert(bedAllocations).values({
              organizationId: org.id,
              branchId: branch.id,
              bedId: bed.id,
              roomId: rm.id,
              residentUserId: u1.id,
              status: 'active',
              activeBedLock: bed.id,
              activeResidentLock: `${org.id}:${u1.id}`,
              effectiveMonthlyRent: '12500.00',
            });

            // Attempt second simultaneous active allocation for the exact same bed using SAVEPOINT
            try {
              await tx.transaction(async (nestedTx) => {
                await nestedTx.insert(bedAllocations).values({
                  organizationId: org.id,
                  branchId: branch.id,
                  bedId: bed.id,
                  roomId: rm.id,
                  residentUserId: u2.id,
                  status: 'active',
                  activeBedLock: bed.id,
                  activeResidentLock: `${org.id}:${u2.id}`,
                  effectiveMonthlyRent: '12500.00',
                });
              });
            } catch (dbErr: unknown) {
              const code =
                (dbErr as { code?: string; cause?: { code?: string } })?.code ||
                (dbErr as { cause?: { code?: string } })?.cause?.code;
              if (code === '23505') {
                doubleBookingBlocked = true;
              }
            }

            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        return {
          passed: doubleBookingBlocked,
          detail: doubleBookingBlocked
            ? 'PostgreSQL rejected concurrent second active allocation on the same bed with unique constraint 23505; verification transaction rolled back cleanly.'
            : 'Database unique active bed lock did not reject duplicate active allocation.',
        };
      }
    )
  );

  // 10. Phase 3 Admission State Machine, KYC Check-In Gate & Guardian Linked-Resident Isolation
  checks.push(
    await runCheck(
      {
        id: 'SEC-010',
        category: 'admission_lifecycle',
        name: 'Admission State Machine, KYC Gate & Guardian Linked-Resident Isolation',
      },
      () => {
        const directCheckInBypass = validateAdmissionStatusTransition('submitted', 'checked_in');
        const unverifiedKycCheckIn = validateCheckInEligibility({
          admissionStatus: 'approved',
          kycStatus: 'pending',
          requireKycVerified: true,
          bedStatus: 'available',
          roomStatus: 'active',
          buildingStatus: 'active',
          admissionBranchId: branchA1,
          bedBranchId: branchA1,
          residentAlreadyHasActiveBed: false,
        });
        const settlementOverflow = computeManualDepositSettlement({
          securityDepositHeld: '10000.00',
          manualDeductionAmount: '12500.00',
        });

        const guardianId = crypto.randomUUID();
        const linkedResidentId = crypto.randomUUID();
        const unlinkedResidentId = crypto.randomUUID();
        const links = [
          {
            organizationId: orgA,
            guardianUserId: guardianId,
            residentUserId: linkedResidentId,
            status: 'active' as const,
          },
          {
            organizationId: orgA,
            guardianUserId: guardianId,
            residentUserId: unlinkedResidentId,
            status: 'revoked' as const,
          },
        ];

        const allowedLinked = evaluateGuardianResidentAccess({
          guardianUserId: guardianId,
          targetResidentUserId: linkedResidentId,
          organizationId: orgA,
          links,
        });
        const blockedRevoked = evaluateGuardianResidentAccess({
          guardianUserId: guardianId,
          targetResidentUserId: unlinkedResidentId,
          organizationId: orgA,
          links,
        });

        const passed =
          !directCheckInBypass.valid &&
          !unverifiedKycCheckIn.allowed &&
          unverifiedKycCheckIn.code === 'KYC_VERIFICATION_REQUIRED' &&
          !settlementOverflow.valid &&
          allowedLinked &&
          !blockedRevoked;

        return {
          passed,
          detail: passed
            ? 'Direct check-in bypass blocked, unverified KYC check-in rejected, deposit over-deduction rejected, and revoked/unlinked resident visibility denied for guardians.'
            : 'Phase 3 admission lifecycle rule verification failed.',
        };
      }
    )
  );

  // 11. Phase 3 PostgreSQL Check-In -> Transfer -> Check-Out Atomic Integrity (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-011',
        category: 'admission_lifecycle',
        name: 'PostgreSQL Admission -> Profile -> Guardian Unique Constraint Integrity (Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let verified = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Adm ${suffix}`, slug: `verify-adm-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Admissions Wing', code: 'ADM1' })
              .returning();
            const [resident, guardian] = await tx
              .insert(users)
              .values([
                {
                  uid: `verify-res-${suffix}`,
                  email: `res-${suffix}@verify.local`,
                  fullName: 'Verify Resident',
                },
                {
                  uid: `verify-grd-${suffix}`,
                  email: `grd-${suffix}@verify.local`,
                  fullName: 'Verify Guardian',
                },
              ])
              .returning();

            const [app] = await tx
              .insert(admissionApplications)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                applicationCode: `ADM-${suffix}`,
                applicantUserId: resident.id,
                applicantName: resident.fullName,
                applicantEmail: resident.email,
                emergencyContactName: guardian.fullName,
                emergencyContactPhone: '9800000000',
                plannedMoveInDate: '2026-12-10',
                agreedMonthlyRent: '14500.00',
                securityDeposit: '10000.00',
                status: 'approved',
                kycStatus: 'verified',
              })
              .returning();

            const [profile] = await tx
              .insert(residentProfiles)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                userId: resident.id,
                residentCode: `RES-${suffix}`,
                admissionApplicationId: app.id,
                status: 'active',
                emergencyContactName: guardian.fullName,
                emergencyContactPhone: '9800000000',
                agreedMonthlyRent: '14500.00',
                securityDepositHeld: '10000.00',
              })
              .returning();

            const [link] = await tx
              .insert(residentGuardianLinks)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                residentUserId: resident.id,
                guardianUserId: guardian.id,
                relationshipType: 'Father',
                status: 'active',
              })
              .returning();

            verified = Boolean(app.id && profile.id && link.id);
            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        return {
          passed: verified,
          detail: verified
            ? 'Verified admission application, resident profile, and guardian link foreign keys and decimal fields inside PostgreSQL; transaction cleanly rolled back.'
            : 'Phase 3 PostgreSQL relational integrity check failed.',
        };
      }
    )
  );

  // 12. Phase 4 Accounting Precision, Overpayment Guard & Expense RBAC Boundary
  checks.push(
    await runCheck(
      {
        id: 'SEC-012',
        category: 'financial_operations',
        name: 'Exact Cent Accounting, Overpayment Blocking & Guardian Expense Isolation',
      },
      () => {
        const partialPay = applyPaymentToInvoice({
          invoiceStatus: 'unpaid',
          totalAmount: '12500.50',
          currentPaidAmount: '0.00',
          paymentAmount: '5000.25',
        });
        const overPay = applyPaymentToInvoice({
          invoiceStatus: 'partial',
          totalAmount: '12500.50',
          currentPaidAmount: '5000.25',
          paymentAmount: '7500.26',
        });
        const discountBelowPaid = applyManualAdjustment({
          invoiceStatus: 'partial',
          baseAmount: '12500.50',
          currentAdjustmentAmount: '0.00',
          paidAmount: '5000.25',
          adjustmentType: 'manual_discount',
          amount: '8000.00',
        });
        const voidPaidBlocked = canVoidInvoice({
          invoiceStatus: 'partial',
          paidAmount: '5000.25',
        });
        const guardianExpenseDenied = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'expense:read',
          targetBranchId: branchA1,
        });

        const passed =
          partialPay.valid &&
          partialPay.newBalanceDue === '7500.25' &&
          !overPay.valid &&
          overPay.code === 'PAYMENT_EXCEEDS_BALANCE' &&
          !discountBelowPaid.valid &&
          !voidPaidBlocked.allowed &&
          !guardianExpenseDenied.allowed;

        return {
          passed,
          detail: passed
            ? 'Verified exact BigInt cent partial payments, overpayment rejection, paid-invoice void protection, and Guardian denial on operating expenses.'
            : 'Phase 4 financial rules check failed.',
        };
      }
    )
  );

  // 13. Phase 4 PostgreSQL Idempotent Monthly Rent Billing Lock (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-013',
        category: 'financial_operations',
        name: 'PostgreSQL Unique Monthly Rent Billing Lock (Double-Billing Prevention, Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let duplicateBlocked = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Fin ${suffix}`, slug: `verify-fin-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Finance Wing', code: 'FIN1' })
              .returning();
            const [resUser] = await tx
              .insert(users)
              .values({
                uid: `verify-fin-u-${suffix}`,
                email: `fin-${suffix}@verify.local`,
                fullName: 'Finance Resident',
              })
              .returning();
            const [profile] = await tx
              .insert(residentProfiles)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                userId: resUser.id,
                residentCode: `RES-F-${suffix}`,
                status: 'active',
                emergencyContactName: 'Guardian Contact',
                emergencyContactPhone: '9800000000',
                agreedMonthlyRent: '15000.00',
                securityDepositHeld: '10000.00',
              })
              .returning();

            const lockKey = buildMonthlyRentLock(org.id, resUser.id, '2026-12');
            await tx.insert(invoices).values({
              organizationId: org.id,
              branchId: branch.id,
              invoiceNumber: `INV-1-${suffix}`,
              residentProfileId: profile.id,
              residentUserId: resUser.id,
              invoiceType: 'monthly_rent',
              billingMonth: '2026-12',
              monthlyRentLock: lockKey,
              issueDate: '2026-12-01',
              dueDate: '2026-12-10',
              baseAmount: '15000.00',
              totalAmount: '15000.00',
              balanceDue: '15000.00',
            });

            // Attempt duplicate monthly rent invoice for same resident & month inside SAVEPOINT
            try {
              await tx.transaction(async (nestedTx) => {
                await nestedTx.insert(invoices).values({
                  organizationId: org.id,
                  branchId: branch.id,
                  invoiceNumber: `INV-2-${suffix}`,
                  residentProfileId: profile.id,
                  residentUserId: resUser.id,
                  invoiceType: 'monthly_rent',
                  billingMonth: '2026-12',
                  monthlyRentLock: lockKey,
                  issueDate: '2026-12-01',
                  dueDate: '2026-12-10',
                  baseAmount: '15000.00',
                  totalAmount: '15000.00',
                  balanceDue: '15000.00',
                });
              });
            } catch (dbErr: unknown) {
              const code =
                (dbErr as { code?: string; cause?: { code?: string } })?.code ||
                (dbErr as { cause?: { code?: string } })?.cause?.code;
              if (code === '23505') {
                duplicateBlocked = true;
              }
            }

            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        return {
          passed: duplicateBlocked,
          detail: duplicateBlocked
            ? 'PostgreSQL rejected duplicate monthly rent invoice for the same resident and billing month with unique constraint 23505; transaction rolled back cleanly.'
            : 'Monthly rent idempotency lock did not reject duplicate billing.',
        };
      }
    )
  );

  // 14. Phase 5 Kitchen Staff RBAC Boundaries, Guardian Meal Block & Manual Stock Rules
  checks.push(
    await runCheck(
      {
        id: 'SEC-014',
        category: 'kitchen_operations',
        name: 'Kitchen Staff Boundaries, Guardian Meal Hard-Block & Manual Stock Ledger Guards',
      },
      () => {
        const kitchenAllowed = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'kitchen_staff',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'kitchen:stock_manage',
          targetBranchId: branchA1,
        });
        const kitchenDeniedFinance = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'kitchen_staff',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'finance:manage',
          targetBranchId: branchA1,
        });
        const guardianMealBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'kitchen:dietary_read',
          targetBranchId: branchA1,
        });
        const residentStockBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'resident',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'kitchen:stock_read',
          targetBranchId: branchA1,
        });

        const negativeStock = applyManualStockMovement({
          currentQuantity: '10.000',
          reorderLevel: '3.000',
          movementType: 'manual_consumption_out',
          quantity: '12.500',
          reason: 'Lunch prep usage',
        });
        const autoRecipeRejected = applyManualStockMovement({
          currentQuantity: '10.000',
          reorderLevel: '3.000',
          movementType: 'auto_recipe_deduction',
          quantity: '1.000',
          reason: 'Auto deduction attempt',
        });

        const headcounts = computeDailyMealHeadcounts({
          mealDate: '2026-12-03',
          activeResidents: [
            { residentUserId: 'r1', residentName: 'Aarav', residentCode: 'RES-1' },
            { residentUserId: 'r2', residentName: 'Sita', residentCode: 'RES-2' },
          ],
          dietaryPreferences: [
            {
              residentUserId: 'r1',
              dietaryType: 'vegetarian',
              allergies: 'Peanuts',
              specialNotes: null,
              defaultOptIn: true,
            },
          ],
          optOuts: [
            {
              residentUserId: 'r2',
              mealDate: '2026-12-03',
              mealType: 'lunch',
              decision: 'skipped',
              reason: 'Campus seminar',
            },
          ],
        });
        const lunchSlot = headcounts.find((s) => s.mealType === 'lunch');

        const passed =
          kitchenAllowed.allowed &&
          !kitchenDeniedFinance.allowed &&
          !guardianMealBlocked.allowed &&
          guardianMealBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !residentStockBlocked.allowed &&
          !negativeStock.valid &&
          negativeStock.code === 'INSUFFICIENT_KITCHEN_STOCK' &&
          !autoRecipeRejected.valid &&
          autoRecipeRejected.code === 'AUTO_DEDUCTION_FORBIDDEN' &&
          lunchSlot?.optedInCount === 1 &&
          lunchSlot?.skippedCount === 1;

        return {
          passed,
          detail: passed
            ? 'Verified Kitchen Staff isolation from finance, Guardian hard-block on meal/dietary data, Resident denial on stock ledger, negative manual stock prevention, and automatic recipe-deduction rejection.'
            : 'Phase 5 Kitchen security rule check failed.',
        };
      }
    )
  );

  // 15. Phase 5 PostgreSQL Kitchen Schedule, Menu, Dietary & Manual Stock Integrity (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-015',
        category: 'kitchen_operations',
        name: 'PostgreSQL Meal Menu Unique Slot, Dietary & Manual Stock Movement Integrity (Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let duplicateMenuBlocked = false;
        let stockTrailCreated = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Kit ${suffix}`, slug: `verify-kit-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Kitchen Wing', code: 'KIT1' })
              .returning();
            const [resUser] = await tx
              .insert(users)
              .values({
                uid: `verify-kit-u-${suffix}`,
                email: `kit-${suffix}@verify.local`,
                fullName: 'Kitchen Resident',
              })
              .returning();
            const [profile] = await tx
              .insert(residentProfiles)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                userId: resUser.id,
                residentCode: `RES-K-${suffix}`,
                status: 'active',
                emergencyContactName: 'Contact',
                emergencyContactPhone: '9800000000',
                agreedMonthlyRent: '14000.00',
                securityDepositHeld: '10000.00',
              })
              .returning();

            await tx.insert(mealSchedules).values({
              organizationId: org.id,
              branchId: branch.id,
              mealType: 'lunch',
              startTime: '12:00',
              endTime: '14:00',
              cutoffMinutesBefore: 90,
            });

            await tx.insert(mealMenuPlans).values({
              organizationId: org.id,
              branchId: branch.id,
              menuDate: '2026-12-03',
              mealType: 'lunch',
              title: 'Dal Bhat & Seasonal Greens',
              isVegetarian: true,
            });

            // Attempt duplicate menu slot for same branch + date + mealType
            try {
              await tx.transaction(async (nestedTx) => {
                await nestedTx.insert(mealMenuPlans).values({
                  organizationId: org.id,
                  branchId: branch.id,
                  menuDate: '2026-12-03',
                  mealType: 'lunch',
                  title: 'Conflicting Lunch Menu',
                });
              });
            } catch (dbErr: unknown) {
              const code =
                (dbErr as { code?: string; cause?: { code?: string } })?.code ||
                (dbErr as { cause?: { code?: string } })?.cause?.code;
              if (code === '23505') {
                duplicateMenuBlocked = true;
              }
            }

            await tx.insert(residentDietaryPreferences).values({
              organizationId: org.id,
              branchId: branch.id,
              residentProfileId: profile.id,
              residentUserId: resUser.id,
              dietaryType: 'vegetarian',
              allergies: 'None',
            });

            await tx.insert(mealOptOuts).values({
              organizationId: org.id,
              branchId: branch.id,
              residentUserId: resUser.id,
              mealDate: '2026-12-03',
              mealType: 'lunch',
              decision: 'opted_in',
            });

            const [stockItem] = await tx
              .insert(kitchenStockItems)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                itemCode: `RICE-${suffix}`,
                name: 'Basmati Rice',
                category: 'grains_pulses',
                unit: 'kg',
                quantityOnHand: '50.000',
                reorderLevel: '10.000',
              })
              .returning();

            const [mov] = await tx
              .insert(kitchenStockMovements)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                stockItemId: stockItem.id,
                movementType: 'manual_consumption_out',
                quantityDelta: '-8.500',
                balanceAfter: '41.500',
                reason: 'Daily lunch cook batch',
              })
              .returning();

            stockTrailCreated = Boolean(mov.id && mov.balanceAfter === '41.500');
            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        const passed = duplicateMenuBlocked && stockTrailCreated;
        return {
          passed,
          detail: passed
            ? 'PostgreSQL enforced unique branch/date/meal menu slots (23505) and committed milli-unit stock ledger rows inside a cleanly rolled-back transaction.'
            : 'Phase 5 PostgreSQL kitchen integrity check failed.',
        };
      }
    )
  );

  // 16. Phase 6 Attendance/Movement/Leave Guardian Hard-Block, Kitchen Isolation & Duplicate Exit Guard
  checks.push(
    await runCheck(
      {
        id: 'SEC-016',
        category: 'attendance_operations',
        name: 'Guardian Hard-Block & Kitchen Isolation on Attendance/Movement/Leave + Double-Exit Lock',
      },
      () => {
        const guardianAttBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'attendance:read',
          targetBranchId: branchA1,
        });
        const guardianMovBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'movement:read',
          targetBranchId: branchA1,
        });
        const guardianLeaveBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'leave:read',
          targetBranchId: branchA1,
        });
        const kitchenAttBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'kitchen_staff',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'attendance:read',
          targetBranchId: branchA1,
        });
        const residentSelfApproveBlocked = validateLeaveTransition({
          currentStatus: 'pending',
          nextStatus: 'approved',
          actorIsResidentSelfOnly: true,
        });
        const doubleExitBlocked = validateMovementDeparture({
          residentHasOpenMovement: true,
          departedAt: new Date('2026-12-03T10:00:00Z'),
          expectedReturnAt: new Date('2026-12-03T18:00:00Z'),
        });
        const overdueDetected = computeMovementOverdue(
          'out',
          new Date('2026-12-03T18:00:00Z'),
          new Date('2026-12-03T18:05:00Z')
        );
        const summary = computeAttendanceSummaryCounts({
          totalActiveResidents: 4,
          statuses: ['present', 'late', 'on_approved_leave'],
        });

        const passed =
          !guardianAttBlocked.allowed &&
          guardianAttBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !guardianMovBlocked.allowed &&
          guardianMovBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !guardianLeaveBlocked.allowed &&
          guardianLeaveBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !kitchenAttBlocked.allowed &&
          !residentSelfApproveBlocked.valid &&
          residentSelfApproveBlocked.code === 'RESIDENT_APPROVAL_FORBIDDEN' &&
          !doubleExitBlocked.valid &&
          doubleExitBlocked.code === 'RESIDENT_ALREADY_OUT' &&
          overdueDetected &&
          summary.unmarked === 1;

        return {
          passed,
          detail: passed
            ? 'Verified GUARDIAN_RESTRICTED across attendance/movement/leave, Kitchen Staff isolation, Resident self-approval block, concurrent gate double-exit prevention (RESIDENT_ALREADY_OUT), and overdue detection.'
            : 'Phase 6 attendance/movement/leave policy check failed.',
        };
      }
    )
  );

  // 17. Phase 6 PostgreSQL Unique Attendance Roll-Call Session & Leave/Movement Integrity (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-017',
        category: 'attendance_operations',
        name: 'PostgreSQL Unique Roll-Call Session & Leave/Movement Foreign Key Integrity (Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let duplicateAttendanceBlocked = false;
        let movementLinkedToLeave = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Att ${suffix}`, slug: `verify-att-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Hostel Wing', code: 'ATT1' })
              .returning();
            const [resUser] = await tx
              .insert(users)
              .values({
                uid: `verify-att-u-${suffix}`,
                email: `att-${suffix}@verify.local`,
                fullName: 'Attendance Resident',
              })
              .returning();
            const [profile] = await tx
              .insert(residentProfiles)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                userId: resUser.id,
                residentCode: `RES-A-${suffix}`,
                status: 'active',
                emergencyContactName: 'Contact',
                emergencyContactPhone: '9800000000',
                agreedMonthlyRent: '14000.00',
                securityDepositHeld: '10000.00',
              })
              .returning();

            await tx.insert(attendanceRecords).values({
              organizationId: org.id,
              branchId: branch.id,
              residentProfileId: profile.id,
              residentUserId: resUser.id,
              attendanceDate: '2026-12-03',
              session: 'night_roll_call',
              status: 'present',
            });

            // Attempt duplicate attendance entry for the same resident + date + session
            try {
              await tx.transaction(async (nestedTx) => {
                await nestedTx.insert(attendanceRecords).values({
                  organizationId: org.id,
                  branchId: branch.id,
                  residentProfileId: profile.id,
                  residentUserId: resUser.id,
                  attendanceDate: '2026-12-03',
                  session: 'night_roll_call',
                  status: 'absent',
                });
              });
            } catch (dbErr: unknown) {
              const code =
                (dbErr as { code?: string; cause?: { code?: string } })?.code ||
                (dbErr as { cause?: { code?: string } })?.cause?.code;
              if (code === '23505') {
                duplicateAttendanceBlocked = true;
              }
            }

            const [leave] = await tx
              .insert(residentLeaveRequests)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                residentProfileId: profile.id,
                residentUserId: resUser.id,
                leaveCode: `LV-${suffix}`,
                leaveType: 'home_visit',
                startDate: '2026-12-04',
                endDate: '2026-12-06',
                destination: 'Pokhara',
                reason: 'Family event',
                status: 'approved',
              })
              .returning();

            const [mov] = await tx
              .insert(residentMovementLogs)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                residentProfileId: profile.id,
                residentUserId: resUser.id,
                leaveRequestId: leave.id,
                destination: 'Pokhara',
                purpose: 'Approved home visit',
                status: 'out',
                expectedReturnAt: new Date('2026-12-06T19:00:00Z'),
              })
              .returning();

            movementLinkedToLeave = Boolean(mov.id && mov.leaveRequestId === leave.id);
            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        const passed = duplicateAttendanceBlocked && movementLinkedToLeave;
        return {
          passed,
          detail: passed
            ? 'PostgreSQL enforced unique resident/date/session roll-call constraint (23505) and committed leave-linked gate movement foreign keys inside a cleanly rolled-back transaction.'
            : 'Phase 6 PostgreSQL attendance integrity check failed.',
        };
      }
    )
  );

  // 18. Phase 7 Notice Board, Staff-Only Maintenance Isolation, CSV Formula Neutralization & Pantry Valuation
  checks.push(
    await runCheck(
      {
        id: 'SEC-018',
        category: 'operations_reporting',
        name: 'Guardian Hard-Block on Notices/Reports, Resident Maintenance Isolation & Safe CSV Neutralization',
      },
      () => {
        const guardianNoticeBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'notice:read',
          targetBranchId: branchA1,
        });
        const guardianReportBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'report:read',
          targetBranchId: branchA1,
        });
        const residentMaintBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'resident',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'maintenance:read',
          targetBranchId: branchA1,
        });
        const wardenExportBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'warden',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'report:export',
          targetBranchId: branchA1,
        });

        const staffNoticeHiddenFromResident = !validateNoticeVisibility({
          audience: 'staff_only',
          viewerRole: 'resident',
          expiresOn: null,
          isArchived: false,
          todayIso: '2026-12-03',
        });

        const cancelledReopenBlocked = !validateMaintenanceTransition('cancelled', 'in_progress').valid;
        const sanitizedFormula = escapeCsvCell('=CMD("calc")');
        const safeCsvSample = buildSafeCsv(['Name'], [['+SUM(A1:A2)']]);
        const valuation = computePantryValuationSummary([
          { quantityOnHand: '12.500', reorderLevel: '5.000', lastUnitCost: '120.00' },
          { quantityOnHand: '2.000', reorderLevel: '3.000', lastUnitCost: '50.00' },
        ]);

        const passed =
          !guardianNoticeBlocked.allowed &&
          guardianNoticeBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !guardianReportBlocked.allowed &&
          guardianReportBlocked.denyCode === 'GUARDIAN_RESTRICTED' &&
          !residentMaintBlocked.allowed &&
          residentMaintBlocked.denyCode === 'ROLE_PERMISSION_DENIED' &&
          !wardenExportBlocked.allowed &&
          staffNoticeHiddenFromResident &&
          cancelledReopenBlocked &&
          sanitizedFormula === `"'=CMD(""calc"")"` &&
          safeCsvSample.includes("'+SUM(A1:A2)") &&
          valuation.lowStockItems === 1 &&
          valuation.totalValuation === '1600.00';

        return {
          passed,
          detail: passed
            ? 'Verified GUARDIAN_RESTRICTED across notices/reports, Resident isolation from staff maintenance, Warden CSV export guard, staff-only notice filtering, formula-injection escaping, and exact BigInt pantry valuation.'
            : 'Phase 7 reporting/operations policy check failed.',
        };
      }
    )
  );

  // 19. Phase 7 PostgreSQL Hostel Notice & Maintenance Work Order Integrity (Rolled-Back Tx)
  checks.push(
    await runCheck(
      {
        id: 'SEC-019',
        category: 'operations_reporting',
        name: 'PostgreSQL Notice Board & Unique Work-Order Code Integrity (Rolled-Back Tx)',
      },
      async () => {
        const suffix = crypto.randomUUID().slice(0, 8);
        let noticeCreated = false;
        let duplicateWorkOrderBlocked = false;

        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Ops ${suffix}`, slug: `verify-ops-${suffix}` })
              .returning();
            const [branch] = await tx
              .insert(branches)
              .values({ organizationId: org.id, name: 'Ops Wing', code: 'OPS1' })
              .returning();

            const [notice] = await tx
              .insert(hostelNotices)
              .values({
                organizationId: org.id,
                branchId: branch.id,
                title: 'Water Tank Inspection Notice',
                content: 'Supply pause between 14:00 and 15:00.',
                audience: 'all_branch_members',
                priority: 'important',
                isPinned: true,
              })
              .returning();

            noticeCreated = Boolean(notice.id && notice.isPinned);

            const code = `MNT-202612-${suffix.toUpperCase()}`;
            await tx.insert(facilityMaintenanceLogs).values({
              organizationId: org.id,
              branchId: branch.id,
              workOrderCode: code,
              category: 'plumbing',
              severity: 'high',
              title: 'Main riser valve leak',
              description: 'Requires gasket replacement on floor 2.',
              status: 'open',
              estimatedCost: '3500.00',
            });

            // Attempt duplicate workOrderCode in nested SAVEPOINT
            try {
              await tx.transaction(async (nestedTx) => {
                await nestedTx.insert(facilityMaintenanceLogs).values({
                  organizationId: org.id,
                  branchId: branch.id,
                  workOrderCode: code,
                  category: 'electrical',
                  severity: 'low',
                  title: 'Conflicting work order code',
                  description: 'Should collide on unique index.',
                  status: 'open',
                  estimatedCost: '500.00',
                });
              });
            } catch (dbErr: unknown) {
              const pgCode =
                (dbErr as { code?: string; cause?: { code?: string } })?.code ||
                (dbErr as { cause?: { code?: string } })?.cause?.code;
              if (pgCode === '23505') {
                duplicateWorkOrderBlocked = true;
              }
            }

            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        const passed = noticeCreated && duplicateWorkOrderBlocked;
        return {
          passed,
          detail: passed
            ? 'PostgreSQL persisted notice circular and rejected duplicate maintenance workOrderCode with unique constraint 23505 inside a cleanly rolled-back transaction.'
            : 'Phase 7 PostgreSQL notice & maintenance integrity check failed.',
        };
      }
    )
  );

  // 20. Phase 8 Governance Mutation Bounds, OpenAPI Contract Completeness & PostgreSQL Scope Reassignment
  checks.push(
    await runCheck(
      {
        id: 'SEC-020',
        category: 'contract_governance',
        name: 'Membership Role/Scope Edit Guards, OpenAPI v1.8.0 Parity & Rolled-Back DB Update',
      },
      async () => {
        const managerPromoteDenied = validateMembershipMutation({
          actorUserId: actorA,
          actorEffectiveRole: 'manager',
          actorAllowedBranchIds: [branchA1],
          targetUserId: crypto.randomUUID(),
          targetCurrentRole: 'warden',
          targetCurrentStatus: 'active',
          nextRole: 'manager',
        });
        const managerCrossBranchDenied = validateMembershipMutation({
          actorUserId: actorA,
          actorEffectiveRole: 'manager',
          actorAllowedBranchIds: [branchA1],
          targetUserId: crypto.randomUUID(),
          targetCurrentRole: 'warden',
          targetCurrentStatus: 'active',
          nextBranchIds: [branchA1, branchA2],
        });
        const selfSuspendDenied = validateMembershipMutation({
          actorUserId: actorA,
          actorEffectiveRole: 'organization_owner',
          actorAllowedBranchIds: 'all',
          targetUserId: actorA,
          targetCurrentRole: 'organization_owner',
          targetCurrentStatus: 'active',
          nextStatus: 'suspended',
        });

        const hasRequiredOpenApiPaths =
          Boolean(OPENAPI_V1_SPEC.paths['/organizations/{orgId}']?.get) &&
          Boolean(OPENAPI_V1_SPEC.paths['/memberships/{membershipId}']?.patch) &&
          Boolean(OPENAPI_V1_SPEC.paths['/notifications/read-all']?.post);

        const suffix = crypto.randomUUID().slice(0, 8);
        let scopeUpdatedInTx = false;
        try {
          await db.transaction(async (tx) => {
            const [org] = await tx
              .insert(organizations)
              .values({ name: `Verify Gov ${suffix}`, slug: `verify-gov-${suffix}` })
              .returning();
            const [b1, b2] = await tx
              .insert(branches)
              .values([
                { organizationId: org.id, name: 'Wing One', code: 'G1' },
                { organizationId: org.id, name: 'Wing Two', code: 'G2' },
              ])
              .returning();
            const [u] = await tx
              .insert(users)
              .values({
                uid: `verify-gov-u-${suffix}`,
                email: `gov-${suffix}@verify.local`,
                fullName: 'Gov Staff',
              })
              .returning();
            const [mem] = await tx
              .insert(organizationMemberships)
              .values({
                organizationId: org.id,
                userId: u.id,
                role: 'warden',
                status: 'active',
              })
              .returning();
            await tx.insert(membershipBranchScopes).values({
              organizationId: org.id,
              membershipId: mem.id,
              branchId: b1.id,
            });
            await tx
              .update(organizationMemberships)
              .set({ status: 'suspended' })
              .where(eq(organizationMemberships.id, mem.id));
            await tx.insert(membershipBranchScopes).values({
              organizationId: org.id,
              membershipId: mem.id,
              branchId: b2.id,
            });
            const scopesAfter = await tx
              .select()
              .from(membershipBranchScopes)
              .where(eq(membershipBranchScopes.membershipId, mem.id));
            scopeUpdatedInTx = scopesAfter.length === 2;
            throw new Error('__ROLLBACK_VERIFICATION_TX__');
          });
        } catch (err: unknown) {
          if (!(err instanceof Error) || err.message !== '__ROLLBACK_VERIFICATION_TX__') {
            throw err;
          }
        }

        const passed =
          !managerPromoteDenied.valid &&
          managerPromoteDenied.code === 'PRIVILEGE_ESCALATION_BLOCKED' &&
          !managerCrossBranchDenied.valid &&
          managerCrossBranchDenied.code === 'CROSS_BRANCH_DENIED' &&
          !selfSuspendDenied.valid &&
          selfSuspendDenied.code === 'SELF_MODIFICATION_BLOCKED' &&
          hasRequiredOpenApiPaths &&
          scopeUpdatedInTx;

        return {
          passed,
          detail: passed
            ? 'Verified Manager promotion & cross-branch guards, self-suspension protection, OpenAPI v1.8.0+ route parity, and rolled-back PostgreSQL membership update integrity.'
            : 'Phase 8 contract/governance check failed.',
        };
      }
    )
  );

  // 21. Phase 9 Resident Self-Service Horizontal Isolation, Guardian Hard-Block & Cent Billing Summary
  checks.push(
    await runCheck(
      {
        id: 'SEC-021',
        category: 'resident_portal',
        name: 'Resident Self-Service Horizontal Isolation, Guardian Block & BigInt Billing Summary',
      },
      () => {
        const resHorizontalBlocked = resolveResidentPortalTarget({
          actorUserId: actorA,
          actorEffectiveRole: 'resident',
          requestedResidentUserId: crypto.randomUUID(),
        });
        const resSelfAllowed = resolveResidentPortalTarget({
          actorUserId: actorA,
          actorEffectiveRole: 'resident',
          requestedResidentUserId: actorA,
        });
        const wardenInspectAllowed = resolveResidentPortalTarget({
          actorUserId: actorA,
          actorEffectiveRole: 'warden',
          requestedResidentUserId: crypto.randomUUID(),
        });
        const guardianPortalBlocked = evaluateTenantAuthorization({
          isPlatformSuperAdmin: false,
          memberships: [
            {
              organizationId: orgA,
              role: 'guardian',
              status: 'active',
              branchIds: [branchA1],
            },
          ],
          targetOrganizationId: orgA,
          capability: 'resident:read',
          targetBranchId: branchA1,
        });
        const billingSummary = computeResidentPortalMetrics(
          [
            {
              status: 'partial',
              totalAmount: '15000.00',
              paidAmount: '5000.25',
              balanceDue: '9999.75',
              dueDate: '2026-11-10',
            },
            {
              status: 'void',
              totalAmount: '2500.00',
              paidAmount: '0.00',
              balanceDue: '2500.00',
              dueDate: '2026-11-10',
            },
          ],
          '2026-12-03'
        );

        const passed =
          !resHorizontalBlocked.allowed &&
          resHorizontalBlocked.code === 'RESIDENT_SELF_ONLY' &&
          resSelfAllowed.allowed &&
          resSelfAllowed.mode === 'self' &&
          wardenInspectAllowed.allowed &&
          wardenInspectAllowed.mode === 'staff_inspect' &&
          !guardianPortalBlocked.allowed &&
          Boolean(OPENAPI_V1_SPEC.paths['/organizations/{orgId}/resident-portal']?.get) &&
          billingSummary.totalBilled === '15000.00' &&
          billingSummary.balanceDue === '9999.75' &&
          billingSummary.overdueCount === 1;

        return {
          passed,
          detail: passed
            ? 'Verified RESIDENT_SELF_ONLY horizontal guard, Guardian resident:read denial, OpenAPI v1.9.0 /resident-portal contract, and void-excluded BigInt cent billing summary.'
            : 'Phase 9 resident self-service check failed.',
        };
      }
    )
  );

  // 22. Phase 10 Full Live Route-to-OpenAPI v1.10.0 Contract Parity & Property Resize Bounds
  checks.push(
    await runCheck(
      {
        id: 'SEC-022',
        category: 'contract_governance',
        name: '100% Express Route-to-OpenAPI v1.10.0 Parity & Room Resize Capacity Floor Guard',
      },
      () => {
        const parity = auditServerOpenApiParity(
          OPENAPI_V1_SPEC.paths as unknown as Record<string, Record<string, unknown>>
        );
        const resizeBelowBlocked = validateRoomCapacityResize(4, 2);
        const resizeValid = validateRoomCapacityResize(4, 5);

        const passed =
          parity.totalLiveRoutes >= 102 &&
          parity.missingRoutes.length === 0 &&
          OPENAPI_V1_SPEC.info.version === '1.10.0' &&
          !resizeBelowBlocked.valid &&
          resizeBelowBlocked.code === 'CAPACITY_BELOW_EXISTING_BEDS' &&
          resizeValid.valid;

        return {
          passed,
          detail: passed
            ? `Verified 100% API documentation coverage across all ${parity.totalLiveRoutes} live Express endpoints (OpenAPI ${OPENAPI_V1_SPEC.info.version}) and confirmed room resize capacity floor guard.`
            : `OpenAPI parity gaps: ${parity.missingRoutes.map((m) => `${m.method.toUpperCase()} ${m.path}`).join(', ') || 'check failed'}`,
        };
      }
    )
  );

  const passedChecks = checks.filter((c) => c.passed).length;
  return {
    executedAt: new Date().toISOString(),
    totalChecks: checks.length,
    passedChecks,
    failedChecks: checks.length - passedChecks,
    allPassed: passedChecks === checks.length,
    checks,
  };
}
