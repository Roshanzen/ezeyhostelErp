import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  LayoutDashboard,
  Building2,
  GitBranch,
  BedDouble,
  Package,
  Users,
  FileLock2,
  Bell,
  ScrollText,
  ShieldCheck,
  LogOut,
  Menu,
  X,
  KeyRound,
  AlertCircle,
  ClipboardCheck,
  UserCheck,
  Landmark,
  UtensilsCrossed,
  CalendarCheck,
  BarChart3,
  UserCog,
  Home,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { SignInScreen } from './components/SignInScreen.tsx';
import { OverviewSection, type NavSection } from './components/OverviewSection.tsx';
import { OrganizationsBranchesSection } from './components/OrganizationsBranchesSection.tsx';
import { HostelSetupSection } from './components/HostelSetupSection.tsx';
import { AdmissionsLifecycleSection } from './components/AdmissionsLifecycleSection.tsx';
import { FinanceSection } from './components/FinanceSection.tsx';
import { KitchenSection } from './components/KitchenSection.tsx';
import { AttendanceSection } from './components/AttendanceSection.tsx';
import { ReportsNoticesSection } from './components/ReportsNoticesSection.tsx';
import { ResidentPortalSection } from './components/ResidentPortalSection.tsx';
import { GuardianPortalSection } from './components/GuardianPortalSection.tsx';
import { InventorySection } from './components/InventorySection.tsx';
import { UsersRbacSection } from './components/UsersRbacSection.tsx';
import { PrivateVaultSection } from './components/PrivateVaultSection.tsx';
import { NotificationsAuditSection } from './components/NotificationsAuditSection.tsx';
import { ApiSecuritySection } from './components/ApiSecuritySection.tsx';
import {
  apiRequest,
  ApiError,
  type AccommodationCategoryRecord,
  type AdmissionApplicationRecord,
  type AttendanceRosterResponse,
  type AuditLogRecord,
  type AvailabilityResponse,
  type BranchRecord,
  type BuildingRecord,
  type ExecutiveReportResponse,
  type ExpenseRecord,
  type FinanceSummaryResponse,
  type GuardianLinkRecord,
  type GuardianPortalResponse,
  type HostelNoticeRecord,
  type InvoiceRecord,
  type KitchenStockItemRecord,
  type KitchenStockMovementRecord,
  type LifecycleEventRecord,
  type MaintenanceWorkOrderRecord,
  type MealHeadcountResponse,
  type MealMenuPlanRecord,
  type MealOptOutRecord,
  type MealScheduleRecord,
  type MembershipRosterItem,
  type NotificationRecord,
  type OrganizationRecord,
  type PaymentProofRecord,
  type PaymentReceiptRecord,
  type PermissionMatrixResponse,
  type PropertyInventoryRecord,
  type ResidentDietaryRecord,
  type ResidentLeaveRequestRecord,
  type ResidentMovementRecord,
  type ResidentPortalResponse,
  type ResidentProfileRecord,
  type RoomRecord,
  type SecureFileRecord,
} from './lib/api.ts';
import { formatRoleLabel, roleHasCapability, type EffectiveRole } from './shared/rbac.ts';

const SECTION_LABELS: Record<NavSection, string> = {
  overview: 'Overview',
  resident_portal: 'My Stay',
  organizations: 'Organizations',
  branches: 'Branches',
  hostel_setup: 'Hostel Properties',
  admissions: 'Admissions & Residents',
  finance: 'Financial Operations',
  kitchen: 'Kitchen & Meals',
  attendance: 'Attendance & Leave',
  reports_ops: 'Notices & Reports',
  guardian_portal: 'Guardian Portal',
  inventory: 'Asset Inventory',
  users_rbac: 'Users & RBAC',
  vault: 'Private Vault',
  notifications: 'Notifications',
  audit: 'Audit Trail',
  api_security: 'API & Security',
};

function WorkspaceShell() {
  const { profile, loading: authLoading, signOut, revokeAllSessions, refreshProfile } = useAuth();

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [organizations, setOrganizations] = useState<OrganizationRecord[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>('');
  const [branches, setBranches] = useState<BranchRecord[]>([]);
  const [memberships, setMemberships] = useState<MembershipRosterItem[]>([]);
  const [files, setFiles] = useState<SecureFileRecord[]>([]);
  const [notifications, setNotifications] = useState<NotificationRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [matrix, setMatrix] = useState<PermissionMatrixResponse | null>(null);

  // Phase 2 Hostel Setup state
  const [categories, setCategories] = useState<AccommodationCategoryRecord[]>([]);
  const [buildings, setBuildings] = useState<BuildingRecord[]>([]);
  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [availability, setAvailability] = useState<AvailabilityResponse | null>(null);
  const [inventoryItems, setInventoryItems] = useState<PropertyInventoryRecord[]>([]);

  // Phase 3 Admission Lifecycle state
  const [admissions, setAdmissions] = useState<AdmissionApplicationRecord[]>([]);
  const [residents, setResidents] = useState<ResidentProfileRecord[]>([]);
  const [guardianLinks, setGuardianLinks] = useState<GuardianLinkRecord[]>([]);
  const [lifecycleEvents, setLifecycleEvents] = useState<LifecycleEventRecord[]>([]);
  const [guardianPortal, setGuardianPortal] = useState<GuardianPortalResponse | null>(null);

  // Phase 4 Financial Operations state
  const [invoices, setInvoices] = useState<InvoiceRecord[]>([]);
  const [payments, setPayments] = useState<PaymentReceiptRecord[]>([]);
  const [paymentProofs, setPaymentProofs] = useState<PaymentProofRecord[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [financeSummary, setFinanceSummary] = useState<FinanceSummaryResponse | null>(null);

  // Phase 5 Kitchen & Meal Operations state
  const [mealSchedules, setMealSchedules] = useState<MealScheduleRecord[]>([]);
  const [mealMenus, setMealMenus] = useState<MealMenuPlanRecord[]>([]);
  const [dietaryPreferences, setDietaryPreferences] = useState<ResidentDietaryRecord[]>([]);
  const [mealHeadcounts, setMealHeadcounts] = useState<MealHeadcountResponse | null>(null);
  const [mealPreferences, setMealPreferences] = useState<MealOptOutRecord[]>([]);
  const [kitchenStockItems, setKitchenStockItems] = useState<KitchenStockItemRecord[]>([]);
  const [kitchenStockMovements, setKitchenStockMovements] = useState<KitchenStockMovementRecord[]>([]);

  // Phase 6 Attendance, Movement & Leave state
  const [attendanceRoster, setAttendanceRoster] = useState<AttendanceRosterResponse | null>(null);
  const [residentMovements, setResidentMovements] = useState<ResidentMovementRecord[]>([]);
  const [residentLeaves, setResidentLeaves] = useState<ResidentLeaveRequestRecord[]>([]);

  // Phase 7 Notices, Facility Maintenance & Executive Reports state
  const [hostelNotices, setHostelNotices] = useState<HostelNoticeRecord[]>([]);
  const [maintenanceOrders, setMaintenanceOrders] = useState<MaintenanceWorkOrderRecord[]>([]);
  const [executiveReport, setExecutiveReport] = useState<ExecutiveReportResponse | null>(null);

  // Phase 9 Resident 360° Self-Service Portal state
  const [residentPortal, setResidentPortal] = useState<ResidentPortalResponse | null>(null);
  const [selectedInspectUserId, setSelectedInspectUserId] = useState('');

  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [externalOpenCreate, setExternalOpenCreate] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [profileFullName, setProfileFullName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const activeOrg = useMemo(
    () => organizations.find((o) => o.id === selectedOrgId) ?? organizations[0] ?? null,
    [organizations, selectedOrgId]
  );

  const effectiveRole: EffectiveRole | null = useMemo(() => {
    if (!profile) return null;
    if (profile.isPlatformSuperAdmin) return 'platform_super_admin';
    return activeOrg?.callerRole ?? null;
  }, [profile, activeOrg]);

  const loadWorkspaceData = useCallback(async () => {
    if (!profile) return;
    setLoadingData(true);
    setLoadError(null);
    try {
      const [orgsRes, matrixRes, notifRes] = await Promise.all([
        apiRequest<OrganizationRecord[]>('/organizations'),
        apiRequest<PermissionMatrixResponse>('/permissions/matrix'),
        apiRequest<NotificationRecord[]>('/notifications'),
      ]);

      const fetchedOrgs = orgsRes.data;
      setOrganizations(fetchedOrgs);
      setMatrix(matrixRes.data);
      setNotifications(notifRes.data);

      const resolvedOrg =
        fetchedOrgs.find((o) => o.id === selectedOrgId) ?? fetchedOrgs[0] ?? null;

      if (resolvedOrg && resolvedOrg.id !== selectedOrgId) {
        setSelectedOrgId(resolvedOrg.id);
      }

      if (resolvedOrg) {
        const callerRole: EffectiveRole | null = profile.isPlatformSuperAdmin
          ? 'platform_super_admin'
          : resolvedOrg.callerRole;

        const canReadProperties = Boolean(
          callerRole && roleHasCapability(callerRole, 'property:read')
        );
        const canReadAdmissions = Boolean(
          callerRole && roleHasCapability(callerRole, 'admission:read')
        );
        const canReadResidents = Boolean(
          callerRole && roleHasCapability(callerRole, 'resident:read')
        );
        const canReadGuardianPortal = Boolean(
          callerRole && roleHasCapability(callerRole, 'guardian:portal_read')
        );
        const canReadFinance = Boolean(
          callerRole && roleHasCapability(callerRole, 'finance:read')
        );
        const canReadGuardianBilling = Boolean(
          callerRole && roleHasCapability(callerRole, 'finance:guardian_read')
        );
        const canReadExpenses = Boolean(
          callerRole && roleHasCapability(callerRole, 'expense:read')
        );
        const canReadKitchen = Boolean(
          callerRole && roleHasCapability(callerRole, 'kitchen:read')
        );
        const canReadDietary = Boolean(
          callerRole && roleHasCapability(callerRole, 'kitchen:dietary_read')
        );
        const canReadKitchenStock = Boolean(
          callerRole && roleHasCapability(callerRole, 'kitchen:stock_read')
        );
        const canReadHeadcount = Boolean(
          canReadDietary && callerRole !== 'resident'
        );
        const canReadAttendance = Boolean(
          callerRole && roleHasCapability(callerRole, 'attendance:read')
        );
        const canReadMovement = Boolean(
          callerRole && roleHasCapability(callerRole, 'movement:read')
        );
        const canReadLeave = Boolean(
          callerRole && roleHasCapability(callerRole, 'leave:read')
        );
        const canReadNotices = Boolean(
          callerRole && roleHasCapability(callerRole, 'notice:read')
        );
        const canReadMaintenance = Boolean(
          callerRole && roleHasCapability(callerRole, 'maintenance:read')
        );
        const canReadReports = Boolean(
          callerRole && roleHasCapability(callerRole, 'report:read')
        );

        const [
          branchesRes,
          filesRes,
          membersRes,
          auditRes,
          categoriesRes,
          buildingsRes,
          roomsRes,
          availabilityRes,
          inventoryRes,
          admissionsRes,
          residentsRes,
          guardianLinksRes,
          lifecycleRes,
          guardianPortalRes,
          invoicesRes,
          paymentsRes,
          paymentProofsRes,
          expensesRes,
          financeSummaryRes,
          mealSchedulesRes,
          mealMenusRes,
          dietaryRes,
          mealHeadcountRes,
          mealPrefsRes,
          kitchenStockRes,
          kitchenMovementsRes,
          attendanceRes,
          movementsRes,
          leavesRes,
          noticesRes,
          maintenanceRes,
          executiveReportRes,
          residentPortalRes,
        ] = await Promise.all([
          apiRequest<BranchRecord[]>(`/organizations/${resolvedOrg.id}/branches`),
          apiRequest<SecureFileRecord[]>(`/files?organizationId=${resolvedOrg.id}`),
          callerRole && roleHasCapability(callerRole, 'membership:read')
            ? apiRequest<MembershipRosterItem[]>(
                `/organizations/${resolvedOrg.id}/memberships`
              )
            : Promise.resolve({ data: [] as MembershipRosterItem[] }),
          callerRole && roleHasCapability(callerRole, 'audit:read')
            ? apiRequest<AuditLogRecord[]>(`/audit-logs?organizationId=${resolvedOrg.id}`)
            : apiRequest<AuditLogRecord[]>('/audit-logs'),
          canReadProperties
            ? apiRequest<AccommodationCategoryRecord[]>(
                `/organizations/${resolvedOrg.id}/categories`
              )
            : Promise.resolve({ data: [] as AccommodationCategoryRecord[] }),
          canReadProperties
            ? apiRequest<BuildingRecord[]>(`/organizations/${resolvedOrg.id}/buildings`)
            : Promise.resolve({ data: [] as BuildingRecord[] }),
          canReadProperties
            ? apiRequest<RoomRecord[]>(`/organizations/${resolvedOrg.id}/rooms`)
            : Promise.resolve({ data: [] as RoomRecord[] }),
          canReadProperties
            ? apiRequest<AvailabilityResponse>(`/organizations/${resolvedOrg.id}/availability`)
            : Promise.resolve({ data: null as AvailabilityResponse | null }),
          canReadProperties
            ? apiRequest<PropertyInventoryRecord[]>(`/organizations/${resolvedOrg.id}/inventory`)
            : Promise.resolve({ data: [] as PropertyInventoryRecord[] }),
          canReadAdmissions
            ? apiRequest<AdmissionApplicationRecord[]>(
                `/organizations/${resolvedOrg.id}/admissions`
              )
            : Promise.resolve({ data: [] as AdmissionApplicationRecord[] }),
          canReadResidents
            ? apiRequest<ResidentProfileRecord[]>(`/organizations/${resolvedOrg.id}/residents`)
            : Promise.resolve({ data: [] as ResidentProfileRecord[] }),
          canReadResidents
            ? apiRequest<GuardianLinkRecord[]>(
                `/organizations/${resolvedOrg.id}/guardian-links`
              )
            : Promise.resolve({ data: [] as GuardianLinkRecord[] }),
          canReadResidents
            ? apiRequest<LifecycleEventRecord[]>(
                `/organizations/${resolvedOrg.id}/lifecycle-events`
              )
            : Promise.resolve({ data: [] as LifecycleEventRecord[] }),
          canReadGuardianPortal
            ? apiRequest<GuardianPortalResponse>(
                `/organizations/${resolvedOrg.id}/guardian-portal`
              )
            : Promise.resolve({ data: null as GuardianPortalResponse | null }),
          canReadFinance || canReadGuardianBilling
            ? apiRequest<InvoiceRecord[]>(`/organizations/${resolvedOrg.id}/invoices`)
            : Promise.resolve({ data: [] as InvoiceRecord[] }),
          canReadFinance || canReadGuardianBilling
            ? apiRequest<PaymentReceiptRecord[]>(`/organizations/${resolvedOrg.id}/payments`)
            : Promise.resolve({ data: [] as PaymentReceiptRecord[] }),
          canReadFinance || canReadGuardianBilling
            ? apiRequest<PaymentProofRecord[]>(`/organizations/${resolvedOrg.id}/payment-proofs`)
            : Promise.resolve({ data: [] as PaymentProofRecord[] }),
          canReadExpenses
            ? apiRequest<ExpenseRecord[]>(`/organizations/${resolvedOrg.id}/expenses`)
            : Promise.resolve({ data: [] as ExpenseRecord[] }),
          canReadFinance
            ? apiRequest<FinanceSummaryResponse>(
                `/organizations/${resolvedOrg.id}/finance/summary`
              )
            : Promise.resolve({ data: null as FinanceSummaryResponse | null }),
          canReadKitchen
            ? apiRequest<MealScheduleRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/schedules`
              )
            : Promise.resolve({ data: [] as MealScheduleRecord[] }),
          canReadKitchen
            ? apiRequest<MealMenuPlanRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/menus`
              )
            : Promise.resolve({ data: [] as MealMenuPlanRecord[] }),
          canReadDietary
            ? apiRequest<ResidentDietaryRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/dietary-preferences`
              )
            : Promise.resolve({ data: [] as ResidentDietaryRecord[] }),
          canReadHeadcount
            ? apiRequest<MealHeadcountResponse>(
                `/organizations/${resolvedOrg.id}/kitchen/headcount`
              )
            : Promise.resolve({ data: null as MealHeadcountResponse | null }),
          canReadKitchen
            ? apiRequest<MealOptOutRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/meal-preferences`
              )
            : Promise.resolve({ data: [] as MealOptOutRecord[] }),
          canReadKitchenStock
            ? apiRequest<KitchenStockItemRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/stock`
              )
            : Promise.resolve({ data: [] as KitchenStockItemRecord[] }),
          canReadKitchenStock
            ? apiRequest<KitchenStockMovementRecord[]>(
                `/organizations/${resolvedOrg.id}/kitchen/stock-movements`
              )
            : Promise.resolve({ data: [] as KitchenStockMovementRecord[] }),
          canReadAttendance
            ? apiRequest<AttendanceRosterResponse>(`/organizations/${resolvedOrg.id}/attendance`)
            : Promise.resolve({ data: null as AttendanceRosterResponse | null }),
          canReadMovement
            ? apiRequest<ResidentMovementRecord[]>(`/organizations/${resolvedOrg.id}/movements`)
            : Promise.resolve({ data: [] as ResidentMovementRecord[] }),
          canReadLeave
            ? apiRequest<ResidentLeaveRequestRecord[]>(`/organizations/${resolvedOrg.id}/leaves`)
            : Promise.resolve({ data: [] as ResidentLeaveRequestRecord[] }),
          canReadNotices
            ? apiRequest<HostelNoticeRecord[]>(`/organizations/${resolvedOrg.id}/notices`)
            : Promise.resolve({ data: [] as HostelNoticeRecord[] }),
          canReadMaintenance
            ? apiRequest<MaintenanceWorkOrderRecord[]>(
                `/organizations/${resolvedOrg.id}/maintenance`
              )
            : Promise.resolve({ data: [] as MaintenanceWorkOrderRecord[] }),
          canReadReports
            ? apiRequest<ExecutiveReportResponse>(
                `/organizations/${resolvedOrg.id}/reports/executive`
              )
            : Promise.resolve({ data: null as ExecutiveReportResponse | null }),
          canReadResidents
            ? apiRequest<ResidentPortalResponse>(
                `/organizations/${resolvedOrg.id}/resident-portal`
              )
            : Promise.resolve({ data: null as ResidentPortalResponse | null }),
        ]);

        setBranches(branchesRes.data);
        setFiles(filesRes.data);
        setMemberships(membersRes.data);
        setAuditLogs(auditRes.data);
        setCategories(categoriesRes.data);
        setBuildings(buildingsRes.data);
        setRooms(roomsRes.data);
        setAvailability(availabilityRes.data);
        setInventoryItems(inventoryRes.data);
        setAdmissions(admissionsRes.data);
        setResidents(residentsRes.data);
        setGuardianLinks(guardianLinksRes.data);
        setLifecycleEvents(lifecycleRes.data);
        setGuardianPortal(guardianPortalRes.data);
        setInvoices(invoicesRes.data);
        setPayments(paymentsRes.data);
        setPaymentProofs(paymentProofsRes.data);
        setExpenses(expensesRes.data);
        setFinanceSummary(financeSummaryRes.data);
        setMealSchedules(mealSchedulesRes.data);
        setMealMenus(mealMenusRes.data);
        setDietaryPreferences(dietaryRes.data);
        setMealHeadcounts(mealHeadcountRes.data);
        setMealPreferences(mealPrefsRes.data);
        setKitchenStockItems(kitchenStockRes.data);
        setKitchenStockMovements(kitchenMovementsRes.data);
        setAttendanceRoster(attendanceRes.data);
        setResidentMovements(movementsRes.data);
        setResidentLeaves(leavesRes.data);
        setHostelNotices(noticesRes.data);
        setMaintenanceOrders(maintenanceRes.data);
        setExecutiveReport(executiveReportRes.data);
        setResidentPortal(residentPortalRes.data);
        setSelectedInspectUserId(residentPortalRes.data?.resident?.userId || '');
      } else {
        setBranches([]);
        setFiles([]);
        setMemberships([]);
        setCategories([]);
        setBuildings([]);
        setRooms([]);
        setAvailability(null);
        setInventoryItems([]);
        setAdmissions([]);
        setResidents([]);
        setGuardianLinks([]);
        setLifecycleEvents([]);
        setGuardianPortal(null);
        setInvoices([]);
        setPayments([]);
        setPaymentProofs([]);
        setExpenses([]);
        setFinanceSummary(null);
        setMealSchedules([]);
        setMealMenus([]);
        setDietaryPreferences([]);
        setMealHeadcounts(null);
        setMealPreferences([]);
        setKitchenStockItems([]);
        setKitchenStockMovements([]);
        setAttendanceRoster(null);
        setResidentMovements([]);
        setResidentLeaves([]);
        setHostelNotices([]);
        setMaintenanceOrders([]);
        setExecutiveReport(null);
        setResidentPortal(null);
        setSelectedInspectUserId('');
        const auditRes = await apiRequest<AuditLogRecord[]>('/audit-logs');
        setAuditLogs(auditRes.data);
      }
    } catch (error) {
      setLoadError(
        error instanceof ApiError
          ? error.message
          : 'Unable to load workspace data. Please retry.'
      );
    } finally {
      setLoadingData(false);
    }
  }, [profile, selectedOrgId]);

  useEffect(() => {
    if (profile) {
      loadWorkspaceData();
    }
  }, [profile, loadWorkspaceData]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-center">
          <p className="text-sm font-medium text-slate-700">Verifying Ezeyhostel session...</p>
        </div>
      </div>
    );
  }

  if (!profile) {
    return <SignInScreen />;
  }

  const unreadNotifications = notifications.filter((n) => !n.readAt).length;
  const canViewProperties = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'property:read')
  );
  const canViewAdmissions = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'admission:read')
  );
  const canViewResidentPortal = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'resident:read')
  );
  const canViewGuardianPortal = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'guardian:portal_read')
  );
  const canViewFinance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'finance:read')
  );
  const canViewKitchen = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'kitchen:read')
  );
  const canViewAttendance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'attendance:read')
  );
  const canViewReportsOps = Boolean(
    effectiveRole &&
      (roleHasCapability(effectiveRole, 'notice:read') ||
        roleHasCapability(effectiveRole, 'maintenance:read') ||
        roleHasCapability(effectiveRole, 'report:read'))
  );
  const pendingAdmissionsCount = admissions.filter(
    (a) => a.status === 'submitted' || a.status === 'under_review' || a.status === 'approved'
  ).length;
  const activeResidentsCount = residents.filter(
    (r) => r.status === 'active' || r.status === 'notice_period'
  ).length;
  const openInvoicesCount = invoices.filter(
    (inv) => inv.status === 'unpaid' || inv.status === 'partial'
  ).length;
  const lowKitchenStockCount = kitchenStockItems.filter((i) => i.isLowStock).length;
  const attendanceAttentionCount =
    residentMovements.filter((m) => m.isOverdue).length +
    residentLeaves.filter((l) => l.status === 'pending').length;
  const openMaintenanceCount = maintenanceOrders.filter(
    (m) => m.status === 'open' || m.status === 'in_progress'
  ).length;

  const navItems: Array<{
    id: NavSection;
    label: string;
    icon: typeof LayoutDashboard;
    count?: number;
  }> = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    ...(canViewResidentPortal
      ? [
          {
            id: 'resident_portal' as NavSection,
            label: effectiveRole === 'resident' ? 'My Stay' : 'Resident Stay Sheets',
            icon: Home,
          },
        ]
      : []),
    { id: 'organizations', label: 'Organizations', icon: Building2 },
    { id: 'branches', label: 'Branches', icon: GitBranch },
    ...(canViewProperties
      ? [
          {
            id: 'hostel_setup' as NavSection,
            label: 'Hostel Properties',
            icon: BedDouble,
            count: availability?.summary.available,
          },
        ]
      : []),
    ...(canViewAdmissions
      ? [
          {
            id: 'admissions' as NavSection,
            label: 'Admissions & Residents',
            icon: ClipboardCheck,
            count: pendingAdmissionsCount > 0 ? pendingAdmissionsCount : undefined,
          },
        ]
      : []),
    ...(canViewAttendance
      ? [
          {
            id: 'attendance' as NavSection,
            label: 'Attendance & Leave',
            icon: CalendarCheck,
            count: attendanceAttentionCount > 0 ? attendanceAttentionCount : undefined,
          },
        ]
      : []),
    ...(canViewFinance
      ? [
          {
            id: 'finance' as NavSection,
            label: 'Financial Operations',
            icon: Landmark,
            count: openInvoicesCount > 0 ? openInvoicesCount : undefined,
          },
        ]
      : []),
    ...(canViewKitchen
      ? [
          {
            id: 'kitchen' as NavSection,
            label: 'Kitchen & Meals',
            icon: UtensilsCrossed,
            count: lowKitchenStockCount > 0 ? lowKitchenStockCount : undefined,
          },
        ]
      : []),
    ...(canViewReportsOps
      ? [
          {
            id: 'reports_ops' as NavSection,
            label: 'Notices & Reports',
            icon: BarChart3,
            count: openMaintenanceCount > 0 ? openMaintenanceCount : undefined,
          },
        ]
      : []),
    ...(canViewGuardianPortal
      ? [
          {
            id: 'guardian_portal' as NavSection,
            label: 'Guardian Portal',
            icon: UserCheck,
          },
        ]
      : []),
    ...(canViewProperties
      ? [
          {
            id: 'inventory' as NavSection,
            label: 'Asset Inventory',
            icon: Package,
          },
        ]
      : []),
    { id: 'users_rbac', label: 'Users & RBAC', icon: Users },
    { id: 'vault', label: 'Private Vault', icon: FileLock2 },
    {
      id: 'notifications',
      label: 'Notifications',
      icon: Bell,
      count: unreadNotifications > 0 ? unreadNotifications : undefined,
    },
    { id: 'audit', label: 'Audit Trail', icon: ScrollText },
    { id: 'api_security', label: 'API & Security', icon: ShieldCheck },
  ];

  const handleRevokeOwnSessions = async () => {
    setRevokingSessions(true);
    try {
      await revokeAllSessions();
    } finally {
      setRevokingSessions(false);
    }
  };

  const openProfileEditor = () => {
    setProfileFullName(profile.fullName);
    setProfilePhone(profile.phone || '');
    setProfileError(null);
    setShowProfileModal(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    setSavingProfile(true);
    try {
      await apiRequest('/auth/profile', {
        method: 'PATCH',
        body: {
          fullName: profileFullName.trim(),
          phone: profilePhone.trim() || null,
        },
      });
      await refreshProfile();
      await loadWorkspaceData();
      setShowProfileModal(false);
    } catch (error) {
      setProfileError(error instanceof ApiError ? error.message : 'Unable to update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleSelectInspectResident = async (targetUserId: string) => {
    if (!activeOrg) return;
    setSelectedInspectUserId(targetUserId);
    try {
      const qs = targetUserId ? `?residentUserId=${encodeURIComponent(targetUserId)}` : '';
      const res = await apiRequest<ResidentPortalResponse>(
        `/organizations/${activeOrg.id}/resident-portal${qs}`
      );
      setResidentPortal(res.data);
    } catch (error) {
      setLoadError(
        error instanceof ApiError ? error.message : 'Unable to load selected resident stay sheet.'
      );
    }
  };

  const handleFullRefresh = async () => {
    await refreshProfile();
    await loadWorkspaceData();
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar (260px) */}
      <aside className="hidden lg:flex lg:w-[260px] lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
            Ezeyhostel
          </span>
        </div>

        {/* Scoped Organization Switcher */}
        <div className="p-4 border-b border-slate-200">
          <label
            htmlFor="org-switcher"
            className="block text-xs font-medium text-slate-500 mb-1.5"
          >
            Active Organization
          </label>
          {organizations.length > 0 ? (
            <select
              id="org-switcher"
              value={activeOrg?.id || ''}
              onChange={(e) => setSelectedOrgId(e.target.value)}
              className="w-full h-9 px-2.5 rounded-md border border-slate-300 bg-white text-sm font-medium text-slate-900 focus:outline-none focus:border-teal-600"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="text-xs text-slate-500 py-1.5">No organization onboarded</div>
          )}
        </div>

        {/* Role-Aware Primary Navigation */}
        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`w-full px-3 py-2.5 rounded-md text-sm font-medium flex items-center justify-between transition-colors whitespace-nowrap cursor-pointer ${
                  isActive
                    ? 'bg-teal-50/80 text-teal-800'
                    : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${isActive ? 'text-teal-700' : 'text-slate-400'}`}
                  />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.count !== undefined && (
                  <span className="font-mono text-xs text-teal-700 tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Signed-In User Governance Footer */}
        <div className="p-4 border-t border-slate-200 space-y-3">
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-slate-900 truncate">{profile.fullName}</p>
              <button
                type="button"
                onClick={openProfileEditor}
                className="text-xs font-medium text-teal-700 hover:text-teal-900 inline-flex items-center gap-1 shrink-0 cursor-pointer"
                title="Edit display name and contact phone"
              >
                <UserCog className="w-3.5 h-3.5" />
                <span>Edit</span>
              </button>
            </div>
            <p className="text-xs text-slate-500 truncate">{profile.email}</p>
            {profile.phone && (
              <p className="text-xs font-mono tabular-nums text-slate-500 truncate mt-0.5">
                {profile.phone}
              </p>
            )}
            <p className="mt-1 text-xs font-medium text-teal-700 truncate">
              {effectiveRole ? formatRoleLabel(effectiveRole) : 'Authenticated User'}
            </p>
          </div>
          <div className="flex items-center gap-3 pt-1">
            <button
              type="button"
              onClick={handleRevokeOwnSessions}
              disabled={revokingSessions}
              className="text-xs text-slate-600 hover:text-slate-900 inline-flex items-center gap-1 cursor-pointer"
              title="Revoke all prior tokens across devices"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>Revoke All</span>
            </button>
            <span className="text-slate-300" aria-hidden="true">
              /
            </span>
            <button
              type="button"
              onClick={signOut}
              className="text-xs text-slate-600 hover:text-rose-700 inline-flex items-center gap-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden bg-slate-900/40 flex">
          <div className="w-[270px] bg-white h-full flex flex-col border-r border-slate-200">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-lg font-bold tracking-tight text-slate-900">Ezeyhostel</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
                aria-label="Close navigation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 border-b border-slate-200">
              <select
                value={activeOrg?.id || ''}
                onChange={(e) => setSelectedOrgId(e.target.value)}
                className="w-full h-9 px-2.5 rounded-md border border-slate-300 bg-white text-sm font-medium text-slate-900"
              >
                {organizations.length === 0 ? (
                  <option value="">No organization</option>
                ) : (
                  organizations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name}
                    </option>
                  ))
                )}
              </select>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full px-3 py-2.5 rounded-md text-sm font-medium flex items-center gap-3 ${
                      isActive ? 'bg-teal-50 text-teal-800' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button
                type="button"
                onClick={signOut}
                className="w-full py-2 text-left text-xs font-medium text-rose-700"
              >
                Sign Out ({profile.email})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[260px] flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb on left + 1 Contextual Action on right */}
        <header className="h-16 bg-white border-b border-slate-200 px-6 lg:px-8 flex items-center justify-between gap-6 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 rounded-md text-slate-600 hover:bg-slate-100"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm text-slate-500 truncate">
              <span className="font-medium text-slate-700 truncate">
                {activeOrg ? activeOrg.name : 'Platform'}
              </span>
              <span aria-hidden="true">/</span>
              <span className="font-semibold text-slate-900 truncate">
                {SECTION_LABELS[activeSection]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handleFullRefresh}
              className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Refresh
            </button>
          </div>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-[1280px] w-full mx-auto">
          {loadError && (
            <div className="mb-6 p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{loadError}</span>
              </div>
              <button
                type="button"
                onClick={handleFullRefresh}
                className="text-xs font-medium text-rose-800 underline whitespace-nowrap cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}

          {activeSection === 'overview' && (
            <OverviewSection
              organizations={organizations}
              activeOrg={activeOrg}
              branches={branches}
              memberships={memberships}
              files={files}
              notifications={notifications}
              auditLogs={auditLogs}
              availability={availability}
              financeSummary={financeSummary}
              inventoryCount={inventoryItems.length}
              activeResidentCount={activeResidentsCount}
              pendingAdmissionCount={pendingAdmissionsCount}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onNavigate={setActiveSection}
              onOpenNewOrg={() => {
                setActiveSection('organizations');
                setExternalOpenCreate(true);
              }}
              onOpenNewBranch={() => {
                setActiveSection('branches');
                setExternalOpenCreate(true);
              }}
            />
          )}

          {(activeSection === 'organizations' || activeSection === 'branches') && (
            <OrganizationsBranchesSection
              mode={activeSection}
              organizations={organizations}
              activeOrg={activeOrg}
              branches={branches}
              effectiveRole={effectiveRole}
              isSuperAdmin={profile.isPlatformSuperAdmin}
              loading={loadingData}
              onSelectOrg={(orgId) => setSelectedOrgId(orgId)}
              onRefresh={handleFullRefresh}
              externalOpenCreate={externalOpenCreate}
              onCloseExternalCreate={() => setExternalOpenCreate(false)}
            />
          )}

          {activeSection === 'hostel_setup' && (
            <HostelSetupSection
              activeOrg={activeOrg}
              branches={branches}
              categories={categories}
              buildings={buildings}
              rooms={rooms}
              availability={availability}
              memberships={memberships}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'admissions' && (
            <AdmissionsLifecycleSection
              activeOrg={activeOrg}
              branches={branches}
              categories={categories}
              availability={availability}
              files={files}
              admissions={admissions}
              residents={residents}
              guardianLinks={guardianLinks}
              lifecycleEvents={lifecycleEvents}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'finance' && (
            <FinanceSection
              activeOrg={activeOrg}
              branches={branches}
              residents={residents}
              files={files}
              invoices={invoices}
              payments={payments}
              paymentProofs={paymentProofs}
              expenses={expenses}
              financeSummary={financeSummary}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'kitchen' && (
            <KitchenSection
              activeOrg={activeOrg}
              branches={branches}
              mealSchedules={mealSchedules}
              mealMenus={mealMenus}
              dietaryPreferences={dietaryPreferences}
              initialHeadcounts={mealHeadcounts}
              initialMealPreferences={mealPreferences}
              stockItems={kitchenStockItems}
              stockMovements={kitchenStockMovements}
              effectiveRole={effectiveRole}
              currentUserId={profile.id}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'attendance' && (
            <AttendanceSection
              activeOrg={activeOrg}
              branches={branches}
              residents={residents}
              initialAttendance={attendanceRoster}
              movements={residentMovements}
              leaves={residentLeaves}
              effectiveRole={effectiveRole}
              currentUserId={profile.id}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'reports_ops' && (
            <ReportsNoticesSection
              activeOrg={activeOrg}
              branches={branches}
              buildings={buildings}
              rooms={rooms}
              inventoryItems={inventoryItems}
              notices={hostelNotices}
              workOrders={maintenanceOrders}
              executiveReport={executiveReport}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'resident_portal' && (
            <ResidentPortalSection
              activeOrg={activeOrg}
              portalData={residentPortal}
              selectedInspectUserId={selectedInspectUserId}
              onSelectInspectUserId={handleSelectInspectResident}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
              onNavigate={setActiveSection}
            />
          )}

          {activeSection === 'guardian_portal' && (
            <GuardianPortalSection
              activeOrg={activeOrg}
              portalData={guardianPortal}
              invoices={invoices}
              payments={payments}
              loading={loadingData}
            />
          )}

          {activeSection === 'inventory' && (
            <InventorySection
              activeOrg={activeOrg}
              branches={branches}
              buildings={buildings}
              rooms={rooms}
              items={inventoryItems}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'users_rbac' && (
            <UsersRbacSection
              activeOrg={activeOrg}
              branches={branches}
              memberships={memberships}
              matrix={matrix}
              effectiveRole={effectiveRole}
              isSuperAdmin={profile.isPlatformSuperAdmin}
              currentUserId={profile.id}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'vault' && (
            <PrivateVaultSection
              activeOrg={activeOrg}
              branches={branches}
              files={files}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {(activeSection === 'notifications' || activeSection === 'audit') && (
            <NotificationsAuditSection
              mode={activeSection}
              activeOrg={activeOrg}
              branches={branches}
              notifications={notifications}
              auditLogs={auditLogs}
              effectiveRole={effectiveRole}
              loading={loadingData}
              onRefresh={handleFullRefresh}
            />
          )}

          {activeSection === 'api_security' && (
            <ApiSecuritySection
              activeOrg={activeOrg}
              effectiveRole={effectiveRole}
              isSuperAdmin={profile.isPlatformSuperAdmin}
              onRefreshAudit={handleFullRefresh}
            />
          )}
        </main>
      </div>

      {/* Personal Profile Settings Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Account Profile</h3>
                <p className="text-xs text-slate-500 mt-0.5 font-mono truncate">{profile.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close profile modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="p-6 space-y-4">
              {profileError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {profileError}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  value={profileFullName}
                  onChange={(e) => setProfileFullName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Contact Phone
                </label>
                <input
                  type="text"
                  maxLength={32}
                  value={profilePhone}
                  onChange={(e) => setProfilePhone(e.target.value)}
                  placeholder="+1-555-0199"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:border-teal-600"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowProfileModal(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {savingProfile ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <WorkspaceShell />
    </AuthProvider>
  );
}
