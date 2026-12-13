import { auth } from './firebase.ts';
import type { EffectiveRole, OrgRole, RoleDefinition } from '../shared/rbac.ts';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function getBearerToken(forceRefresh = false): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  }
  return user.getIdToken(forceRefresh);
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    formData?: FormData;
  } = {}
): Promise<{ data: T; meta?: Record<string, unknown> }> {
  const token = await getBearerToken(false);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
  };

  let requestBody: BodyInit | undefined;
  if (options.formData) {
    requestBody = options.formData;
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    requestBody = JSON.stringify(options.body);
  }

  const response = await fetch(`/api/v1${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: requestBody,
  });

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const err = payload?.error;
    throw new ApiError(
      response.status,
      err?.code || 'REQUEST_FAILED',
      err?.message || `Request failed with status ${response.status}.`,
      err?.details
    );
  }

  return payload as { data: T; meta?: Record<string, unknown> };
}

export async function downloadSecureFile(fileId: string, fallbackName: string): Promise<void> {
  const token = await getBearerToken(false);
  const response = await fetch(`/api/v1/files/${fileId}/download`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      payload?.error?.code || 'DOWNLOAD_FAILED',
      payload?.error?.message || 'Unable to download document.'
    );
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fallbackName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export type ExecutiveExportDataset =
  | 'occupancy'
  | 'invoices'
  | 'expenses'
  | 'attendance'
  | 'pantry'
  | 'maintenance';

export async function downloadExecutiveCsv(
  organizationId: string,
  dataset: ExecutiveExportDataset,
  branchId?: string | null
): Promise<void> {
  const token = await getBearerToken(false);
  const query = new URLSearchParams({ dataset });
  if (branchId) {
    query.set('branchId', branchId);
  }
  const response = await fetch(
    `/api/v1/organizations/${organizationId}/reports/export?${query.toString()}`,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );

  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      payload?.error?.code || 'EXPORT_FAILED',
      payload?.error?.message || 'Unable to export report dataset.'
    );
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  const datePart = new Date().toISOString().slice(0, 10);
  anchor.download = `ezeyhostel-${dataset}-${datePart}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

// ============================================================================
// SHARED API RESPONSE TYPES
// ============================================================================
export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  avatarUrl: string | null;
  isPlatformSuperAdmin: boolean;
  isActive: boolean;
  lastLoginAt: string | null;
  tokenRevokedAfter: string | null;
}

export interface UserMembership {
  membershipId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  organizationStatus: string;
  role: OrgRole;
  status: 'active' | 'suspended' | 'revoked';
  branchIds: string[];
  branches: Array<{ id: string; name: string; code: string; status: string }>;
}

export interface AuthMeResponse {
  user: AuthUser;
  memberships: UserMembership[];
}

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  timezone: string;
  status: 'active' | 'suspended' | 'archived';
  branchCount: number;
  activeMemberCount: number;
  callerRole: EffectiveRole | null;
  createdAt: string;
}

export interface BranchRecord {
  id: string;
  organizationId: string;
  name: string;
  code: string;
  address: string | null;
  city: string | null;
  country: string;
  phone: string | null;
  status: 'active' | 'inactive' | 'archived';
  createdAt: string;
}

export interface MembershipRosterItem {
  membershipId: string;
  organizationId: string;
  role: OrgRole;
  status: 'active' | 'suspended' | 'revoked';
  revokedAt: string | null;
  createdAt: string;
  userId: string;
  email: string;
  fullName: string;
  phone: string | null;
  isActive: boolean;
  isPlatformSuperAdmin: boolean;
  lastLoginAt: string | null;
  branches: Array<{ id: string; name: string; code: string }>;
}

export interface SecureFileRecord {
  id: string;
  organizationId: string;
  branchId: string | null;
  branchName: string | null;
  uploadedByUserId: string;
  uploaderName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  category:
    | 'identity_document'
    | 'admission_record'
    | 'billing_document'
    | 'policy_document'
    | 'branch_operation';
  visibilityScope: 'org_admin' | 'branch_staff' | 'resident_private' | 'guardian_billing';
  createdAt: string;
}

export interface NotificationRecord {
  id: string;
  organizationId: string;
  branchId: string | null;
  branchName: string | null;
  category: 'system' | 'security' | 'governance' | 'billing' | 'operations';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  title: string;
  message: string;
  readAt: string | null;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  organizationId: string | null;
  branchId: string | null;
  actorUserId: string | null;
  actorEmail: string | null;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string | null;
  outcome: 'allowed' | 'denied' | 'error';
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface PermissionMatrixResponse {
  roles: RoleDefinition[];
  guardianHardBlockedDomains: string[];
  excludedModules: string[];
}

export interface SecurityVerificationReport {
  executedAt: string;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  allPassed: boolean;
  checks: Array<{
    id: string;
    category: string;
    name: string;
    passed: boolean;
    detail: string;
    durationMs: number;
  }>;
}

// ============================================================================
// PHASE 2 — HOSTEL SETUP TYPES
// ============================================================================
export interface AccommodationCategoryRecord {
  id: string;
  organizationId: string;
  branchId: string | null;
  branchName: string | null;
  name: string;
  code: string;
  defaultCapacity: number;
  monthlyRent: string;
  securityDeposit: string;
  admissionFee: string;
  currency: string;
  amenities: string[];
  isActive: boolean;
  createdAt: string;
}

export interface FloorRecord {
  id: string;
  organizationId: string;
  branchId: string;
  buildingId: string;
  floorNumber: number;
  label: string;
  isActive: boolean;
}

export interface BuildingRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  name: string;
  code: string;
  genderPolicy: 'mixed' | 'male_only' | 'female_only';
  totalFloors: number;
  addressNotes: string | null;
  status: 'active' | 'maintenance' | 'archived';
  floors: FloorRecord[];
  roomCount: number;
  totalBeds: number;
  availableBeds: number;
  occupiedBeds: number;
  createdAt: string;
}

export interface BedRecord {
  id: string;
  roomId: string;
  bedCode: string;
  status: 'available' | 'reserved' | 'occupied' | 'maintenance' | 'out_of_service';
  monthlyRentOverride: string | null;
  effectiveMonthlyRent: string;
  currentOccupantUserId: string | null;
  occupantName: string | null;
  occupantEmail: string | null;
  occupiedAt: string | null;
  notes: string | null;
}

export interface RoomRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  buildingId: string;
  buildingName: string;
  buildingCode: string;
  buildingStatus: 'active' | 'maintenance' | 'archived';
  floorId: string;
  floorLabel: string;
  floorNumber: number;
  categoryId: string;
  categoryName: string;
  categoryRent: string;
  currency: string;
  roomNumber: string;
  capacity: number;
  monthlyRentOverride: string | null;
  effectiveMonthlyRent: string;
  status: 'active' | 'maintenance' | 'inactive';
  notes: string | null;
  bedCount: number;
  availableBeds: number;
  occupiedBeds: number;
  beds: BedRecord[];
}

export interface AvailabilityResponse {
  summary: {
    totalBeds: number;
    available: number;
    occupied: number;
    reserved: number;
    maintenance: number;
    outOfService: number;
    occupancyRatePct: string;
  };
  availableBeds: Array<{
    bedId: string;
    bedCode: string;
    roomId: string;
    roomNumber: string;
    buildingName: string;
    buildingCode: string;
    genderPolicy: 'mixed' | 'male_only' | 'female_only';
    floorLabel: string;
    branchId: string;
    branchName: string;
    categoryName: string;
    currency: string;
    effectiveMonthlyRent: string;
  }>;
}

export interface PropertyInventoryRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  buildingId: string | null;
  buildingName: string | null;
  roomId: string | null;
  roomNumber: string | null;
  assetTag: string;
  name: string;
  category: string;
  quantity: number;
  unitCost: string;
  condition: 'new' | 'good' | 'fair' | 'damaged' | 'retired';
  notes: string | null;
  updatedAt: string;
}

// ============================================================================
// PHASE 3 — ADMISSION LIFECYCLE TYPES
// ============================================================================
export interface AdmissionApplicationRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  applicationCode: string;
  applicantUserId: string | null;
  applicantName: string;
  applicantEmail: string;
  applicantPhone: string | null;
  gender: 'male' | 'female' | 'other' | 'unspecified';
  institutionOrEmployer: string | null;
  emergencyContactName: string;
  emergencyContactPhone: string;
  preferredCategoryId: string | null;
  preferredCategoryName: string | null;
  plannedMoveInDate: string;
  agreedMonthlyRent: string;
  securityDeposit: string;
  admissionFee: string;
  currency: string;
  kycDocumentType: string | null;
  kycDocumentRef: string | null;
  kycFileId: string | null;
  kycFileName: string | null;
  kycStatus: 'pending' | 'verified' | 'rejected';
  kycVerifiedAt: string | null;
  status:
    | 'submitted'
    | 'under_review'
    | 'approved'
    | 'checked_in'
    | 'rejected'
    | 'withdrawn'
    | 'checked_out';
  reviewNotes: string | null;
  reviewedAt: string | null;
  checkedInAt: string | null;
  checkedInBedId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResidentProfileRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  userId: string;
  fullName: string;
  email: string;
  phone: string | null;
  residentCode: string;
  admissionApplicationId: string | null;
  status: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
  gender: string;
  institutionOrEmployer: string | null;
  emergencyContactName: string;
  emergencyContactPhone: string;
  idDocumentType: string | null;
  idDocumentRef: string | null;
  kycStatus: 'pending' | 'verified' | 'rejected';
  kycFileId: string | null;
  checkInDate: string | null;
  noticeDate: string | null;
  expectedCheckOutDate: string | null;
  checkedOutAt: string | null;
  agreedMonthlyRent: string;
  securityDepositHeld: string;
  depositRefundedAmount: string | null;
  manualDeductionAmount: string | null;
  currency: string;
  checkOutNotes: string | null;
  createdAt: string;
  activeBed: {
    allocationId: string;
    bedId: string;
    bedCode: string;
    roomId: string;
    roomNumber: string;
    buildingName: string;
    buildingCode: string;
    floorLabel: string;
    effectiveMonthlyRent: string;
  } | null;
  guardians: Array<{
    linkId: string;
    guardianUserId: string;
    guardianName: string;
    guardianEmail: string;
    guardianPhone: string | null;
    relationshipType: string;
    isPrimary: boolean;
    status: 'active' | 'revoked';
  }>;
}

export interface GuardianLinkRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  residentUserId: string;
  residentName: string;
  residentEmail: string;
  guardianUserId: string;
  guardianName: string;
  guardianEmail: string;
  guardianPhone: string | null;
  relationshipType: string;
  isPrimary: boolean;
  status: 'active' | 'revoked';
  notes: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface GuardianPortalResponse {
  linkedResidents: Array<{
    profileId: string;
    userId: string;
    fullName: string;
    residentCode: string;
    status: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
    branchName: string;
    relationshipType: string;
    checkInDate: string | null;
    expectedCheckOutDate: string | null;
    checkedOutAt: string | null;
    agreedMonthlyRent: string;
    securityDepositHeld: string;
    depositRefundedAmount: string | null;
    currency: string;
    milestones: Array<{
      id: string;
      eventType: string;
      summary: string;
      createdAt: string;
    }>;
  }>;
}

export interface LifecycleEventRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  residentUserId: string | null;
  admissionApplicationId: string | null;
  eventType: string;
  actorEmail: string | null;
  summary: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

// ============================================================================
// PHASE 4 — FINANCIAL OPERATIONS TYPES
// ============================================================================
export interface InvoiceAdjustmentRecord {
  id: string;
  invoiceId: string;
  adjustmentType: 'manual_charge' | 'manual_discount' | 'manual_credit';
  amount: string;
  signedDelta: string;
  reason: string;
  createdByEmail: string | null;
  createdAt: string;
}

export interface InvoiceRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  invoiceNumber: string;
  residentProfileId: string;
  residentUserId: string;
  residentCode: string;
  residentName: string;
  residentEmail: string;
  invoiceType: 'monthly_rent' | 'admission_fee' | 'security_deposit' | 'utility' | 'other';
  billingMonth: string | null;
  issueDate: string;
  dueDate: string;
  currency: string;
  baseAmount: string;
  adjustmentAmount: string;
  totalAmount: string;
  paidAmount: string;
  balanceDue: string;
  status: 'unpaid' | 'partial' | 'paid' | 'void';
  notes: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  adjustments: InvoiceAdjustmentRecord[];
}

export interface PaymentReceiptRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  invoiceId: string;
  invoiceNumber: string;
  residentUserId: string;
  residentName: string;
  receiptNumber: string;
  amount: string;
  currency: string;
  paymentMethod: 'cash' | 'bank_transfer' | 'esewa' | 'khalti' | 'fonepay' | 'card' | 'cheque';
  referenceNumber: string | null;
  paidAt: string;
  notes: string | null;
  recordedByEmail: string | null;
}

export interface ExpenseRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  expenseCode: string;
  category:
    | 'utilities'
    | 'maintenance'
    | 'kitchen_supplies'
    | 'staff_salary'
    | 'rent_lease'
    | 'housekeeping'
    | 'security'
    | 'internet'
    | 'other';
  title: string;
  vendorName: string | null;
  amount: string;
  currency: string;
  expenseDate: string;
  paymentMethod: 'cash' | 'bank_transfer' | 'esewa' | 'khalti' | 'fonepay' | 'card' | 'cheque';
  receiptFileId: string | null;
  receiptFileName: string | null;
  status: 'recorded' | 'approved' | 'voided';
  notes: string | null;
  recordedByEmail: string | null;
  createdAt: string;
}

export interface FinanceSummaryMetrics {
  totalInvoiced: string;
  totalCollected: string;
  totalReceivables: string;
  overdueBalance: string;
  overdueInvoiceCount: number;
  totalExpenses: string;
  netOperatingSurplus: string;
  activeInvoiceCount: number;
  paidInvoiceCount: number;
  expenseCount: number;
}

export interface FinanceSummaryResponse {
  summary: FinanceSummaryMetrics;
  includeExpenses: boolean;
  byBranch: Array<
    FinanceSummaryMetrics & {
      branchId: string;
      branchName: string;
      branchCode: string;
      collectionRatePct: string;
    }
  >;
}

// ============================================================================
// PHASE 5 — KITCHEN & MEAL OPERATIONS TYPES
// ============================================================================
export type MealType = 'breakfast' | 'lunch' | 'snacks' | 'dinner';
export type DietaryType =
  | 'standard'
  | 'vegetarian'
  | 'vegan'
  | 'halal'
  | 'jain'
  | 'gluten_free'
  | 'custom';

export interface MealScheduleRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  mealType: MealType;
  startTime: string;
  endTime: string;
  cutoffMinutesBefore: number;
  isActive: boolean;
  notes: string | null;
  updatedAt: string;
}

export interface MealMenuPlanRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  menuDate: string;
  mealType: MealType;
  title: string;
  description: string | null;
  dietaryTags: string;
  isVegetarian: boolean;
  isSpecial: boolean;
  notes: string | null;
  updatedAt: string;
}

export interface ResidentDietaryRecord {
  id: string | null;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  residentProfileId: string;
  residentUserId: string;
  residentCode: string;
  residentName: string;
  residentEmail: string;
  residentStatus: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
  roomNumber: string | null;
  dietaryType: DietaryType;
  allergies: string | null;
  specialNotes: string | null;
  defaultOptIn: boolean;
  updatedAt: string | null;
}

export interface MealHeadcountSlot {
  mealType: MealType;
  totalActiveResidents: number;
  optedInCount: number;
  skippedCount: number;
  dietaryBreakdown: Record<DietaryType, number>;
  allergyCallouts: Array<{
    residentUserId: string;
    residentName: string;
    residentCode: string;
    roomNumber: string | null;
    dietaryType: DietaryType;
    allergies: string | null;
    specialNotes: string | null;
  }>;
}

export interface MealHeadcountResponse {
  mealDate: string;
  branchId: string | null;
  totalActiveResidents: number;
  slots: MealHeadcountSlot[];
  overrides: Array<{
    id: string;
    residentUserId: string;
    residentName: string;
    mealDate: string;
    mealType: MealType;
    decision: 'opted_in' | 'skipped';
    reason: string | null;
  }>;
}

export interface MealOptOutRecord {
  id: string;
  organizationId: string;
  branchId: string;
  residentUserId: string;
  residentName: string;
  mealDate: string;
  mealType: MealType;
  decision: 'opted_in' | 'skipped';
  reason: string | null;
  updatedAt: string;
}

export interface KitchenStockItemRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  itemCode: string;
  name: string;
  category:
    | 'grains_pulses'
    | 'vegetables_fruits'
    | 'dairy_eggs'
    | 'spices_oil'
    | 'meat_protein'
    | 'beverages'
    | 'fuel_packaging'
    | 'other';
  unit: string;
  quantityOnHand: string;
  reorderLevel: string;
  lastUnitCost: string;
  currency: string;
  storageLocation: string | null;
  notes: string | null;
  isLowStock: boolean;
  updatedAt: string;
}

export interface KitchenStockMovementRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  stockItemId: string;
  itemCode: string;
  itemName: string;
  unit: string;
  movementType: 'restock_in' | 'manual_consumption_out' | 'wastage_out' | 'audit_adjustment';
  quantityDelta: string;
  balanceAfter: string;
  unitCost: string | null;
  reason: string;
  recordedByEmail: string | null;
  createdAt: string;
}

// ============================================================================
// PHASE 6 — RESIDENT ATTENDANCE, MOVEMENT REGISTER & LEAVE MANAGEMENT TYPES
// ============================================================================
export type AttendanceSession = 'morning' | 'night_roll_call';
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'on_approved_leave';
export type MovementStatus = 'out' | 'returned';
export type LeaveType =
  | 'home_visit'
  | 'medical'
  | 'academic_official'
  | 'personal'
  | 'emergency';
export type LeaveStatus = 'pending' | 'approved' | 'rejected' | 'cancelled' | 'completed';

export interface AttendanceSummaryCounts {
  totalActiveResidents: number;
  present: number;
  absent: number;
  late: number;
  onApprovedLeave: number;
  unmarked: number;
}

export interface AttendanceRosterRow {
  residentProfileId: string;
  residentUserId: string;
  residentCode: string;
  residentName: string;
  residentEmail: string;
  residentStatus: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
  branchId: string;
  branchName: string;
  branchCode: string;
  roomNumber: string | null;
  bedCode: string | null;
  recordId: string | null;
  status: AttendanceStatus | null;
  remarks: string | null;
  recordedByEmail: string | null;
  recordedAt: string | null;
  hasApprovedLeave: boolean;
  approvedLeaveCode: string | null;
  approvedLeaveDestination: string | null;
  isCurrentlyOutAtGate: boolean;
  gateDestination: string | null;
  gateExpectedReturnAt: string | null;
}

export interface AttendancePersonalHistoryRow {
  id: string;
  attendanceDate: string;
  session: AttendanceSession;
  status: AttendanceStatus;
  remarks: string | null;
  recordedByEmail: string | null;
  updatedAt: string;
}

export interface AttendanceRosterResponse {
  attendanceDate: string;
  session: AttendanceSession;
  summary: AttendanceSummaryCounts;
  roster: AttendanceRosterRow[];
  personalHistory: AttendancePersonalHistoryRow[];
}

export interface ResidentMovementRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  residentProfileId: string;
  residentUserId: string;
  residentName: string;
  residentCode: string;
  roomNumber: string | null;
  bedCode: string | null;
  leaveRequestId: string | null;
  leaveCode: string | null;
  destination: string;
  purpose: string;
  status: MovementStatus;
  departedAt: string;
  expectedReturnAt: string;
  returnedAt: string | null;
  loggedOutByEmail: string | null;
  loggedInByEmail: string | null;
  notes: string | null;
  isOverdue: boolean;
  createdAt: string;
}

export interface ResidentLeaveRequestRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  residentProfileId: string;
  residentUserId: string;
  residentName: string;
  residentCode: string;
  roomNumber: string | null;
  leaveCode: string;
  leaveType: LeaveType;
  startDate: string;
  endDate: string;
  destination: string;
  reason: string;
  status: LeaveStatus;
  reviewedByEmail: string | null;
  reviewedAt: string | null;
  reviewNotes: string | null;
  createdAt: string;
}

// ============================================================================
// PHASE 7 — NOTICES, FACILITY MAINTENANCE & EXECUTIVE REPORTS TYPES
// ============================================================================
export type NoticeAudience = 'all_branch_members' | 'residents_only' | 'staff_only';
export type NoticePriority = 'normal' | 'important' | 'urgent';

export interface HostelNoticeRecord {
  id: string;
  organizationId: string;
  branchId: string | null;
  branchName: string | null;
  branchCode: string | null;
  title: string;
  content: string;
  audience: NoticeAudience;
  priority: NoticePriority;
  isPinned: boolean;
  expiresOn: string | null;
  isArchived: boolean;
  publishedByEmail: string | null;
  createdAt: string;
}

export type MaintenanceCategory =
  | 'electrical'
  | 'plumbing'
  | 'furniture'
  | 'appliance'
  | 'internet_wifi'
  | 'sanitation'
  | 'security_lock'
  | 'other';
export type MaintenanceSeverity = 'low' | 'medium' | 'high' | 'critical';
export type MaintenanceStatus = 'open' | 'in_progress' | 'resolved' | 'cancelled';

export interface MaintenanceWorkOrderRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  buildingId: string | null;
  buildingName: string | null;
  roomId: string | null;
  roomNumber: string | null;
  bedId: string | null;
  bedCode: string | null;
  assetItemId: string | null;
  assetName: string | null;
  workOrderCode: string;
  category: MaintenanceCategory;
  severity: MaintenanceSeverity;
  title: string;
  description: string;
  status: MaintenanceStatus;
  estimatedCost: string;
  actualCost: string | null;
  currency: string;
  assignedToName: string | null;
  reportedByEmail: string | null;
  resolvedAt: string | null;
  resolutionNotes: string | null;
  createdAt: string;
}

export interface ExecutiveReportResponse {
  generatedAt: string;
  todayDate: string;
  occupancy: {
    totalBeds: number;
    occupiedBeds: number;
    availableBeds: number;
    maintenanceBeds: number;
    occupancyRatePct: string;
    activeResidents: number;
    noticeResidents: number;
  };
  finance: {
    totalInvoiced: string;
    totalCollected: string;
    totalReceivables: string;
    overdueBalance: string;
    overdueCount: number;
    totalExpenses: string;
    netSurplus: string;
  };
  attendanceAndGate: {
    todayRecordedCount: number;
    todayPresentOrLeaveCount: number;
    currentlyOutAtGate: number;
    overdueGateReturns: number;
    pendingLeaves: number;
  };
  kitchenAndMaintenance: {
    pantryItems: number;
    lowStockItems: number;
    pantryValuation: string;
    openWorkOrders: number;
    criticalWorkOrders: number;
    maintenanceEstimatedSpend: string;
  };
  branchBreakdown: Array<{
    branchId: string;
    branchName: string;
    branchCode: string;
    totalBeds: number;
    occupiedBeds: number;
    occupancyRatePct: string;
    activeResidents: number;
    collectedRevenue: string;
    outstandingReceivables: string;
    currentlyOutAtGate: number;
    openWorkOrders: number;
  }>;
}

// ============================================================================
// PHASE 9 — RESIDENT 360° SELF-SERVICE PORTAL TYPES
// ============================================================================
export interface ResidentPortalInspectableItem {
  profileId: string;
  userId: string;
  fullName: string;
  email: string;
  residentCode: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  status: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
}

export interface ResidentPortalMealSlot {
  mealType: 'breakfast' | 'lunch' | 'snacks' | 'dinner';
  startTime: string | null;
  endTime: string | null;
  cutoffMinutesBefore: number;
  menuTitle: string | null;
  menuItems: string | null;
  isVegetarian: boolean;
  isSpecialMeal: boolean;
  effectiveDecision: 'opted_in' | 'skipped';
  explicitOverride: 'opted_in' | 'skipped' | null;
  overrideReason: string | null;
}

export interface ResidentPortalResponse {
  todayDate: string;
  inspectableResidents: ResidentPortalInspectableItem[];
  resident: {
    profileId: string;
    userId: string;
    fullName: string;
    email: string;
    phone: string | null;
    residentCode: string;
    status: 'onboarding' | 'active' | 'notice_period' | 'checked_out';
    kycStatus: 'pending' | 'verified' | 'rejected';
    institutionOrEmployer: string | null;
    emergencyContactName: string;
    emergencyContactPhone: string;
    checkInDate: string | null;
    noticeDate: string | null;
    expectedCheckOutDate: string | null;
    agreedMonthlyRent: string;
    securityDepositHeld: string;
    currency: string;
    branch: {
      id: string;
      name: string;
      code: string;
      phone: string | null;
      address: string | null;
    };
    activeBed: {
      allocationId: string;
      bedId: string;
      bedCode: string;
      roomId: string;
      roomNumber: string;
      floorLabel: string;
      buildingName: string;
      buildingCode: string;
      categoryName: string;
      effectiveMonthlyRent: string;
      allocatedAt: string;
    } | null;
    admission: {
      id: string;
      applicationCode: string;
      plannedMoveInDate: string;
      kycStatus: string;
      status: string;
    } | null;
    linkedGuardians: Array<{
      id: string;
      relationshipType: string;
      fullName: string;
      email: string;
      phone: string | null;
    }>;
    billing: {
      totalBilled: string;
      totalPaid: string;
      balanceDue: string;
      overdueCount: number;
      openInvoiceCount: number;
      currency: string;
      invoices: Array<{
        id: string;
        invoiceNumber: string;
        invoiceType: string;
        billingMonth: string | null;
        issueDate: string;
        dueDate: string;
        baseAmount: string;
        adjustmentAmount: string;
        totalAmount: string;
        paidAmount: string;
        balanceDue: string;
        currency: string;
        status: 'unpaid' | 'partial' | 'paid' | 'void';
        notes: string | null;
        voidReason: string | null;
        adjustments: InvoiceAdjustmentRecord[];
      }>;
      payments: Array<{
        id: string;
        invoiceId: string;
        invoiceNumber: string;
        billingMonth: string | null;
        receiptNumber: string;
        amount: string;
        currency: string;
        paymentMethod: string;
        referenceNumber: string | null;
        notes: string | null;
        paidAt: string;
      }>;
    };
    dietary: {
      dietaryType: string;
      allergies: string | null;
      defaultOptIn: boolean;
    } | null;
    todayMeals: ResidentPortalMealSlot[];
    attendanceSummary: {
      present: number;
      late: number;
      absent: number;
      onApprovedLeave: number;
    };
    openMovement: {
      id: string;
      destination: string;
      purpose: string;
      departedAt: string;
      expectedReturnAt: string;
      isOverdue: boolean;
    } | null;
    recentLeaves: Array<{
      id: string;
      leaveCode: string;
      leaveType: string;
      startDate: string;
      endDate: string;
      destination: string;
      status: string;
    }>;
    notices: Array<{
      id: string;
      title: string;
      content: string;
      priority: 'normal' | 'important' | 'urgent';
      audience: string;
      isPinned: boolean;
      expiresOn: string | null;
      createdAt: string;
    }>;
  } | null;
}

export interface PaymentProofRecord {
  id: string;
  organizationId: string;
  branchId: string;
  branchName: string;
  invoiceId: string;
  invoiceNumber: string;
  residentUserId: string;
  residentName: string;
  submittedByUserId: string;
  payerLabel: string;
  referenceId: string;
  amount: string;
  currency: string;
  secureFileId: string | null;
  status: 'pending_verification' | 'approved' | 'rejected';
  rejectionReason: string | null;
  reviewedAt: string | null;
  paymentId: string | null;
  createdAt: string;
}

