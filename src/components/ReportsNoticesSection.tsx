import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Archive,
  BarChart3,
  Download,
  Megaphone,
  Pin,
  PinOff,
  Plus,
  Wrench,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  downloadExecutiveCsv,
  type BranchRecord,
  type BuildingRecord,
  type ExecutiveExportDataset,
  type ExecutiveReportResponse,
  type HostelNoticeRecord,
  type MaintenanceCategory,
  type MaintenanceSeverity,
  type MaintenanceStatus,
  type MaintenanceWorkOrderRecord,
  type NoticeAudience,
  type NoticePriority,
  type OrganizationRecord,
  type PropertyInventoryRecord,
  type RoomRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface ReportsNoticesSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  buildings: BuildingRecord[];
  rooms: RoomRecord[];
  inventoryItems: PropertyInventoryRecord[];
  notices: HostelNoticeRecord[];
  workOrders: MaintenanceWorkOrderRecord[];
  executiveReport: ExecutiveReportResponse | null;
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type OperationsTab = 'notices' | 'maintenance' | 'reports';

const MAINTENANCE_CATEGORIES: Array<{ value: MaintenanceCategory; label: string }> = [
  { value: 'electrical', label: 'Electrical' },
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'furniture', label: 'Furniture' },
  { value: 'appliance', label: 'Appliance' },
  { value: 'internet_wifi', label: 'Internet / Wi-Fi' },
  { value: 'sanitation', label: 'Sanitation' },
  { value: 'security_lock', label: 'Security & Locks' },
  { value: 'other', label: 'Other' },
];

const MAINTENANCE_SEVERITIES: Array<{ value: MaintenanceSeverity; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

const EXPORT_OPTIONS: Array<{
  dataset: ExecutiveExportDataset;
  label: string;
  desc: string;
}> = [
  { dataset: 'occupancy', label: 'Occupancy & Beds', desc: 'Room, bed & active resident placement roster' },
  { dataset: 'invoices', label: 'Invoices & Receivables', desc: 'All issued rent, fee & deposit invoices' },
  { dataset: 'expenses', label: 'Operating Expenses', desc: 'Branch utility, vendor & kitchen expenditures' },
  { dataset: 'attendance', label: 'Roll-Call Register', desc: 'Daily morning & night resident attendance entries' },
  { dataset: 'pantry', label: 'Kitchen Pantry Stock', desc: 'Current unit balances, reorder levels & costs' },
  { dataset: 'maintenance', label: 'Maintenance Orders', desc: 'Staff work orders with estimated & actual spend' },
];

function formatDateTime(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatEnum(value: string): string {
  return value
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function priorityColorClass(priority: NoticePriority): string {
  if (priority === 'urgent') return 'text-rose-700 font-semibold';
  if (priority === 'important') return 'text-amber-700 font-semibold';
  return 'text-slate-500';
}

function severityColorClass(severity: MaintenanceSeverity): string {
  if (severity === 'critical') return 'text-rose-700 font-semibold';
  if (severity === 'high') return 'text-amber-700 font-semibold';
  if (severity === 'medium') return 'text-slate-800 font-medium';
  return 'text-slate-500';
}

function statusColorClass(status: MaintenanceStatus): string {
  if (status === 'resolved') return 'text-emerald-700 font-medium';
  if (status === 'in_progress') return 'text-teal-700 font-medium';
  if (status === 'cancelled') return 'text-slate-400';
  return 'text-amber-700 font-medium';
}

export function ReportsNoticesSection({
  activeOrg,
  branches,
  buildings,
  rooms,
  inventoryItems,
  notices,
  workOrders,
  executiveReport,
  effectiveRole,
  loading,
  onRefresh,
}: ReportsNoticesSectionProps) {
  const canReadNotices = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'notice:read')
  );
  const canManageNotices = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'notice:manage')
  );
  const canReadMaintenance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'maintenance:read')
  );
  const canManageMaintenance = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'maintenance:manage')
  );
  const canReadReports = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'report:read')
  );
  const canExportReports = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'report:export')
  );
  const isOrgWideStaff =
    effectiveRole === 'platform_super_admin' || effectiveRole === 'organization_owner';

  const defaultTab: OperationsTab = canReadReports
    ? 'reports'
    : canReadMaintenance
      ? 'maintenance'
      : 'notices';

  const [tab, setTab] = useState<OperationsTab>(defaultTab);
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [downloadingDataset, setDownloadingDataset] = useState<ExecutiveExportDataset | null>(null);

  // Notice modal state
  const [showNoticeModal, setShowNoticeModal] = useState(false);
  const [noticeBranchId, setNoticeBranchId] = useState<string>(branches[0]?.id || '');
  const [noticeTitle, setNoticeTitle] = useState('');
  const [noticeContent, setNoticeContent] = useState('');
  const [noticeAudience, setNoticeAudience] = useState<NoticeAudience>('all_branch_members');
  const [noticePriority, setNoticePriority] = useState<NoticePriority>('normal');
  const [noticePinned, setNoticePinned] = useState(false);
  const [noticeExpiresOn, setNoticeExpiresOn] = useState('');
  const [noticeDispatchAlert, setNoticeDispatchAlert] = useState(true);
  const [submittingNotice, setSubmittingNotice] = useState(false);

  // New maintenance modal state
  const [showMaintModal, setShowMaintModal] = useState(false);
  const [maintBranchId, setMaintBranchId] = useState<string>(branches[0]?.id || '');
  const [maintBuildingId, setMaintBuildingId] = useState('');
  const [maintRoomId, setMaintRoomId] = useState('');
  const [maintBedId, setMaintBedId] = useState('');
  const [maintAssetId, setMaintAssetId] = useState('');
  const [maintCategory, setMaintCategory] = useState<MaintenanceCategory>('plumbing');
  const [maintSeverity, setMaintSeverity] = useState<MaintenanceSeverity>('medium');
  const [maintTitle, setMaintTitle] = useState('');
  const [maintDesc, setMaintDesc] = useState('');
  const [maintEstCost, setMaintEstCost] = useState('0.00');
  const [maintAssignee, setMaintAssignee] = useState('');
  const [maintMarkBed, setMaintMarkBed] = useState(false);
  const [submittingMaint, setSubmittingMaint] = useState(false);

  // Update maintenance modal state
  const [editingOrder, setEditingOrder] = useState<MaintenanceWorkOrderRecord | null>(null);
  const [editStatus, setEditStatus] = useState<MaintenanceStatus>('in_progress');
  const [editAssignee, setEditAssignee] = useState('');
  const [editActualCost, setEditActualCost] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editRestoreBed, setEditRestoreBed] = useState(false);
  const [updatingOrder, setUpdatingOrder] = useState(false);

  const visibleTabs = useMemo(() => {
    const list: Array<{ id: OperationsTab; label: string; icon: typeof Megaphone }> = [];
    if (canReadReports) {
      list.push({ id: 'reports', label: 'Executive Reports & CSV', icon: BarChart3 });
    }
    if (canReadMaintenance) {
      list.push({ id: 'maintenance', label: 'Facility Maintenance', icon: Wrench });
    }
    if (canReadNotices) {
      list.push({ id: 'notices', label: 'Notice Board', icon: Megaphone });
    }
    return list;
  }, [canReadReports, canReadMaintenance, canReadNotices]);

  const effectiveTab: OperationsTab = visibleTabs.some((t) => t.id === tab)
    ? tab
    : visibleTabs[0]?.id || 'notices';

  const filteredNotices = useMemo(() => {
    if (branchFilter === 'all') return notices;
    return notices.filter((n) => n.branchId === branchFilter || n.branchId === null);
  }, [notices, branchFilter]);

  const filteredWorkOrders = useMemo(() => {
    return workOrders.filter((w) => {
      if (branchFilter !== 'all' && w.branchId !== branchFilter) return false;
      if (statusFilter !== 'all' && w.status !== statusFilter) return false;
      return true;
    });
  }, [workOrders, branchFilter, statusFilter]);

  const maintStats = useMemo(() => {
    let open = 0;
    let critical = 0;
    let resolved = 0;
    for (const w of filteredWorkOrders) {
      if (w.status === 'open' || w.status === 'in_progress') {
        open += 1;
        if (w.severity === 'critical' || w.severity === 'high') {
          critical += 1;
        }
      } else if (w.status === 'resolved') {
        resolved += 1;
      }
    }
    return { open, critical, resolved, total: filteredWorkOrders.length };
  }, [filteredWorkOrders]);

  const branchBuildings = useMemo(
    () => buildings.filter((b) => !maintBranchId || b.branchId === maintBranchId),
    [buildings, maintBranchId]
  );

  const branchRooms = useMemo(
    () =>
      rooms.filter(
        (r) =>
          (!maintBranchId || r.branchId === maintBranchId) &&
          (!maintBuildingId || r.buildingId === maintBuildingId)
      ),
    [rooms, maintBranchId, maintBuildingId]
  );

  const selectedRoomBeds = useMemo(() => {
    const room = rooms.find((r) => r.id === maintRoomId);
    return room?.beds || [];
  }, [rooms, maintRoomId]);

  const branchAssets = useMemo(
    () => inventoryItems.filter((a) => !maintBranchId || a.branchId === maintBranchId),
    [inventoryItems, maintBranchId]
  );

  const handlePublishNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setSubmittingNotice(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/notices`, {
        method: 'POST',
        body: {
          branchId: noticeBranchId || null,
          title: noticeTitle,
          content: noticeContent,
          audience: noticeAudience,
          priority: noticePriority,
          isPinned: noticePinned,
          expiresOn: noticeExpiresOn || null,
          dispatchNotification: noticeDispatchAlert,
        },
      });
      setShowNoticeModal(false);
      setNoticeTitle('');
      setNoticeContent('');
      setNoticePinned(false);
      setNoticeExpiresOn('');
      setStatusMsg('Notice published to authorized hostel channels.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to publish notice.');
    } finally {
      setSubmittingNotice(false);
    }
  };

  const handleTogglePin = async (notice: HostelNoticeRecord) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/notices/${notice.id}`, {
        method: 'PATCH',
        body: { isPinned: !notice.isPinned },
      });
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update notice pin state.');
    }
  };

  const handleArchiveNotice = async (notice: HostelNoticeRecord) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/notices/${notice.id}`, {
        method: 'PATCH',
        body: { isArchived: true },
      });
      setStatusMsg('Notice archived.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to archive notice.');
    }
  };

  const handleCreateWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setSubmittingMaint(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/maintenance`, {
        method: 'POST',
        body: {
          branchId: maintBranchId || branches[0]?.id,
          buildingId: maintBuildingId || null,
          roomId: maintRoomId || null,
          bedId: maintBedId || null,
          assetItemId: maintAssetId || null,
          category: maintCategory,
          severity: maintSeverity,
          title: maintTitle,
          description: maintDesc,
          estimatedCost: maintEstCost || '0.00',
          assignedToName: maintAssignee || null,
          markBedMaintenance: Boolean(maintBedId && maintMarkBed),
        },
      });
      setShowMaintModal(false);
      setMaintTitle('');
      setMaintDesc('');
      setMaintEstCost('0.00');
      setMaintAssignee('');
      setMaintBedId('');
      setMaintMarkBed(false);
      setStatusMsg('Staff maintenance work order logged.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to log maintenance order.');
    } finally {
      setSubmittingMaint(false);
    }
  };

  const openEditWorkOrder = (order: MaintenanceWorkOrderRecord) => {
    setEditingOrder(order);
    setEditStatus(
      order.status === 'open'
        ? 'in_progress'
        : order.status === 'in_progress'
          ? 'resolved'
          : order.status
    );
    setEditAssignee(order.assignedToName || '');
    setEditActualCost(order.actualCost || order.estimatedCost || '');
    setEditNotes(order.resolutionNotes || '');
    setEditRestoreBed(Boolean(order.bedId));
    setErrorMsg(null);
  };

  const handleUpdateWorkOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrder) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setUpdatingOrder(true);
    try {
      await apiRequest(`/maintenance/${editingOrder.id}`, {
        method: 'PATCH',
        body: {
          status: editStatus,
          assignedToName: editAssignee || null,
          actualCost: editActualCost.trim() === '' ? null : editActualCost,
          resolutionNotes: editNotes || null,
          restoreBedAvailable: editStatus === 'resolved' && editRestoreBed,
        },
      });
      setEditingOrder(null);
      setStatusMsg('Maintenance work order updated.');
      await onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to update work order.');
    } finally {
      setUpdatingOrder(false);
    }
  };

  const handleExportCsv = async (dataset: ExecutiveExportDataset) => {
    if (!activeOrg) return;
    setErrorMsg(null);
    setDownloadingDataset(dataset);
    try {
      await downloadExecutiveCsv(
        activeOrg.id,
        dataset,
        branchFilter === 'all' ? null : branchFilter
      );
      setStatusMsg(`Exported ${dataset} CSV with spreadsheet formula protection.`);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'CSV export failed.');
    } finally {
      setDownloadingDataset(null);
    }
  };

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-sm font-medium text-slate-900">Select an organization first</p>
        <p className="text-xs text-slate-500 mt-1">
          Hostel notices, facility maintenance, and executive reports are tenant-scoped.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {visibleTabs.map((item) => {
            const Icon = item.icon;
            const active = effectiveTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {branches.length > 1 && (
            <select
              value={branchFilter}
              onChange={(e) => setBranchFilter(e.target.value)}
              className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:border-teal-600"
            >
              <option value="all">All Authorized Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          )}

          {effectiveTab === 'notices' && canManageNotices && (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setNoticeBranchId(branches[0]?.id || '');
                setShowNoticeModal(true);
              }}
              className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Publish Notice</span>
            </button>
          )}

          {effectiveTab === 'maintenance' && canManageMaintenance && (
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                setMaintBranchId(branches[0]?.id || '');
                setShowMaintModal(true);
              }}
              className="h-9 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Log Work Order</span>
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between gap-4">
          <span>{statusMsg}</span>
          <button
            type="button"
            onClick={() => setStatusMsg(null)}
            className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* TAB 1: CONSOLIDATED EXECUTIVE REPORTS & SAFE CSV EXPORTS */}
      {effectiveTab === 'reports' && canReadReports && (
        <div className="space-y-6">
          {!executiveReport ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <p className="text-sm text-slate-600">
                {loading ? 'Aggregating consolidated metrics...' : 'Executive report unavailable.'}
              </p>
            </div>
          ) : (
            <>
              {/* 4 Domain Executive KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs font-medium text-slate-500">Occupancy & Residents</p>
                  <p className="mt-2.5 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {executiveReport.occupancy.occupancyRatePct}%
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    {executiveReport.occupancy.occupiedBeds}/{executiveReport.occupancy.totalBeds}{' '}
                    beds · {executiveReport.occupancy.activeResidents} active ·{' '}
                    {executiveReport.occupancy.maintenanceBeds} maint
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs font-medium text-slate-500">Collected vs. Surplus</p>
                  <p className="mt-2.5 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {executiveReport.finance.totalCollected}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    Receivable {executiveReport.finance.totalReceivables} · Surplus{' '}
                    {executiveReport.finance.netSurplus}
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs font-medium text-slate-500">Roll Call & Gate Register</p>
                  <p className="mt-2.5 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {executiveReport.attendanceAndGate.currentlyOutAtGate} Out
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    {executiveReport.attendanceAndGate.overdueGateReturns} overdue ·{' '}
                    {executiveReport.attendanceAndGate.pendingLeaves} pending leaves
                  </p>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs font-medium text-slate-500">Pantry & Maintenance</p>
                  <p className="mt-2.5 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                    {executiveReport.kitchenAndMaintenance.pantryValuation}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 font-mono tabular-nums">
                    {executiveReport.kitchenAndMaintenance.lowStockItems} low stock ·{' '}
                    {executiveReport.kitchenAndMaintenance.openWorkOrders} open work orders
                  </p>
                </div>
              </div>

              {/* Branch Comparison Table */}
              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900">
                      Multi-Branch Performance Summary
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Live PostgreSQL aggregation across authorized branches as of{' '}
                      <span className="font-mono tabular-nums">{executiveReport.todayDate}</span>
                    </p>
                  </div>
                </div>

                {executiveReport.branchBreakdown.length === 0 ? (
                  <div className="p-10 text-center text-sm text-slate-500">
                    No authorized branches available for reporting.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                          <th className="py-3 px-6">Branch</th>
                          <th className="py-3 px-4 text-right">Beds (Occ/Total)</th>
                          <th className="py-3 px-4 text-right">Occupancy</th>
                          <th className="py-3 px-4 text-right">Residents</th>
                          <th className="py-3 px-4 text-right">Collected</th>
                          <th className="py-3 px-4 text-right">Receivable</th>
                          <th className="py-3 px-4 text-right">Out Gate</th>
                          <th className="py-3 px-6 text-right">Open Maint.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-sm">
                        {executiveReport.branchBreakdown.map((b) => (
                          <tr key={b.branchId} className="hover:bg-slate-50/60">
                            <td className="py-3.5 px-6">
                              <span className="font-medium text-slate-900">{b.branchName}</span>
                              <span className="ml-2 font-mono text-xs text-slate-500">
                                {b.branchCode}
                              </span>
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                              {b.occupiedBeds}/{b.totalBeds}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-900">
                              {b.occupancyRatePct}%
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                              {b.activeResidents}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-emerald-700 font-medium">
                              {b.collectedRevenue}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                              {b.outstandingReceivables}
                            </td>
                            <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-700">
                              {b.currentlyOutAtGate}
                            </td>
                            <td className="py-3.5 px-6 text-right font-mono text-xs tabular-nums text-slate-900">
                              {b.openWorkOrders}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Safe CSV Export Panel */}
              <div className="bg-white border border-slate-200 rounded-lg p-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-200">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900">
                      Formula-Safe CSV Exports
                    </h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      RFC-4180 CSV exports neutralize spreadsheet formulas (`=`, `+`, `-`, `@`) and
                      record every download in the immutable audit trail.
                    </p>
                  </div>
                  {!canExportReports && (
                    <span className="text-xs text-amber-700 font-medium">
                      Export restricted to Manager / Owner / Super Admin
                    </span>
                  )}
                </div>

                <div className="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                  {EXPORT_OPTIONS.map((opt) => (
                    <div
                      key={opt.dataset}
                      className="p-4 rounded-lg border border-slate-200 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-900">{opt.label}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{opt.desc}</p>
                      </div>
                      <button
                        type="button"
                        disabled={!canExportReports || downloadingDataset === opt.dataset}
                        onClick={() => handleExportCsv(opt.dataset)}
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-45 text-xs font-medium text-slate-800 inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>
                          {downloadingDataset === opt.dataset ? 'Exporting...' : 'CSV'}
                        </span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* TAB 2: STAFF FACILITY MAINTENANCE (NO RESIDENT GRIEVANCE TICKETING) */}
      {effectiveTab === 'maintenance' && canReadMaintenance && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500">Total Logged Orders</p>
              <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
                {maintStats.total}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500">Open / In Progress</p>
              <p className="mt-2 text-2xl font-semibold text-amber-700 font-mono tabular-nums">
                {maintStats.open}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500">High / Critical Active</p>
              <p className="mt-2 text-2xl font-semibold text-rose-700 font-mono tabular-nums">
                {maintStats.critical}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs font-medium text-slate-500">Resolved Orders</p>
              <p className="mt-2 text-2xl font-semibold text-emerald-700 font-mono tabular-nums">
                {maintStats.resolved}
              </p>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Staff Facility & Room Maintenance Ledger
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Internal staff-only maintenance tracking for rooms, unoccupied beds, and property
                  assets.
                </p>
              </div>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800"
              >
                <option value="all">All Statuses</option>
                <option value="open">Open</option>
                <option value="in_progress">In Progress</option>
                <option value="resolved">Resolved</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>

            {filteredWorkOrders.length === 0 ? (
              <div className="p-12 text-center">
                <p className="text-sm font-medium text-slate-900">
                  No facility maintenance work orders found
                </p>
                <p className="text-xs text-slate-500 mt-1">
                  Log a room or facility repair task to track costs and bed maintenance state.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Work Order</th>
                      <th className="py-3 px-4">Location / Asset</th>
                      <th className="py-3 px-4">Category & Severity</th>
                      <th className="py-3 px-4">Assignee</th>
                      <th className="py-3 px-4 text-right">Est. / Actual</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-6 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredWorkOrders.map((order) => (
                      <tr key={order.id} className="hover:bg-slate-50/60">
                        <td className="py-3.5 px-6">
                          <p className="font-mono text-xs font-semibold text-slate-900">
                            {order.workOrderCode}
                          </p>
                          <p className="text-xs font-medium text-slate-800 mt-0.5">{order.title}</p>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          <div>{order.branchName}</div>
                          <div className="text-slate-400 font-mono">
                            {[
                              order.buildingName,
                              order.roomNumber ? `Rm ${order.roomNumber}` : null,
                              order.bedCode ? `Bed ${order.bedCode}` : null,
                              order.assetName,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'General Facility'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          <div className="text-slate-800">{formatEnum(order.category)}</div>
                          <div className={severityColorClass(order.severity)}>
                            {formatEnum(order.severity)}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-600">
                          {order.assignedToName || 'Unassigned'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-xs tabular-nums text-slate-800">
                          {order.actualCost ?? order.estimatedCost}
                        </td>
                        <td className="py-3.5 px-4 text-xs">
                          <span className={statusColorClass(order.status)}>
                            {formatEnum(order.status)}
                          </span>
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          {canManageMaintenance && order.status !== 'cancelled' ? (
                            <button
                              type="button"
                              onClick={() => openEditWorkOrder(order)}
                              className="text-xs font-medium text-teal-700 hover:text-teal-800 cursor-pointer"
                            >
                              Update
                            </button>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: HOSTEL NOTICE BOARD & CIRCULARS (GUARDIAN HARD-BLOCKED) */}
      {effectiveTab === 'notices' && canReadNotices && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Hostel Notice Board & Circulars
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Operational circulars targeted to residents and hostel staff. Strictly hidden from
              external Guardian accounts.
            </p>
          </div>

          {filteredNotices.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-sm font-medium text-slate-900">No active hostel notices</p>
              <p className="text-xs text-slate-500 mt-1">
                Notices published for your organization or branch will appear here.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {filteredNotices.map((notice) => (
                <div key={notice.id} className="px-6 py-5 hover:bg-slate-50/50">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
                        {notice.isPinned && (
                          <span className="text-teal-700 font-semibold">Pinned</span>
                        )}
                        {notice.isPinned && <span aria-hidden="true">·</span>}
                        <span className={priorityColorClass(notice.priority)}>
                          {formatEnum(notice.priority)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{formatEnum(notice.audience)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{notice.branchName ? `${notice.branchName} (${notice.branchCode})` : 'All Branches'}</span>
                        {notice.expiresOn && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums">
                              Expires {notice.expiresOn}
                            </span>
                          </>
                        )}
                      </div>
                      <h3 className="mt-1.5 text-sm font-semibold text-slate-900">
                        {notice.title}
                      </h3>
                      <p className="mt-1.5 text-sm text-slate-700 whitespace-pre-line leading-relaxed">
                        {notice.content}
                      </p>
                      <p className="mt-2 text-xs text-slate-400 font-mono tabular-nums">
                        Posted {formatDateTime(notice.createdAt)}
                        {notice.publishedByEmail ? ` · ${notice.publishedByEmail}` : ''}
                      </p>
                    </div>

                    {canManageNotices && (notice.branchId !== null || isOrgWideStaff) && (
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleTogglePin(notice)}
                          className="text-xs font-medium text-slate-600 hover:text-teal-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          {notice.isPinned ? (
                            <>
                              <PinOff className="w-3.5 h-3.5" />
                              <span>Unpin</span>
                            </>
                          ) : (
                            <>
                              <Pin className="w-3.5 h-3.5" />
                              <span>Pin</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleArchiveNotice(notice)}
                          className="text-xs font-medium text-slate-500 hover:text-rose-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Archive className="w-3.5 h-3.5" />
                          <span>Archive</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* PUBLISH NOTICE MODAL */}
      {showNoticeModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">Publish Hostel Notice</h3>
              <button
                type="button"
                onClick={() => setShowNoticeModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handlePublishNotice} className="mt-4 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Branch Scope
                  </label>
                  <select
                    value={noticeBranchId}
                    onChange={(e) => setNoticeBranchId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {isOrgWideStaff && <option value="">Organization-Wide (All Branches)</option>}
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Target Audience
                  </label>
                  <select
                    value={noticeAudience}
                    onChange={(e) => setNoticeAudience(e.target.value as NoticeAudience)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="all_branch_members">All Residents & Staff</option>
                    <option value="residents_only">Residents Only</option>
                    <option value="staff_only">Staff Only (Internal)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Priority</label>
                  <select
                    value={noticePriority}
                    onChange={(e) => setNoticePriority(e.target.value as NoticePriority)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="normal">Normal</option>
                    <option value="important">Important</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Expiry Date (Optional)
                  </label>
                  <input
                    type="date"
                    value={noticeExpiresOn}
                    onChange={(e) => setNoticeExpiresOn(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  maxLength={160}
                  value={noticeTitle}
                  onChange={(e) => setNoticeTitle(e.target.value)}
                  placeholder="e.g., Scheduled Water Tank Maintenance"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Notice Content
                </label>
                <textarea
                  required
                  rows={4}
                  minLength={5}
                  maxLength={2000}
                  value={noticeContent}
                  onChange={(e) => setNoticeContent(e.target.value)}
                  placeholder="Provide timing, instructions, and contact details..."
                  className="w-full p-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div className="flex flex-col gap-2 text-xs text-slate-700">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={noticePinned}
                    onChange={(e) => setNoticePinned(e.target.checked)}
                  />
                  <span>Pin this notice to the top of the Notice Board</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={noticeDispatchAlert}
                    onChange={(e) => setNoticeDispatchAlert(e.target.checked)}
                  />
                  <span>Dispatch alert to scoped Staff & Resident inboxes (excludes Guardians)</span>
                </label>
              </div>

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNoticeModal(false)}
                  className="h-9 px-4 rounded-md border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingNotice}
                  className="h-9 px-4 rounded-md bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submittingNotice ? 'Publishing...' : 'Publish Notice'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE MAINTENANCE WORK ORDER MODAL */}
      {showMaintModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">
                Log Staff Maintenance Work Order
              </h3>
              <button
                type="button"
                onClick={() => setShowMaintModal(false)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateWorkOrder} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    required
                    value={maintBranchId}
                    onChange={(e) => {
                      setMaintBranchId(e.target.value);
                      setMaintBuildingId('');
                      setMaintRoomId('');
                      setMaintBedId('');
                    }}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Building (Optional)
                  </label>
                  <select
                    value={maintBuildingId}
                    onChange={(e) => {
                      setMaintBuildingId(e.target.value);
                      setMaintRoomId('');
                      setMaintBedId('');
                    }}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="">General Branch Facility</option>
                    {branchBuildings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Room (Optional)
                  </label>
                  <select
                    value={maintRoomId}
                    onChange={(e) => {
                      setMaintRoomId(e.target.value);
                      setMaintBedId('');
                    }}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="">Not Room-Specific</option>
                    {branchRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        Room {r.roomNumber} ({r.buildingCode})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Bed (Optional)
                  </label>
                  <select
                    value={maintBedId}
                    onChange={(e) => setMaintBedId(e.target.value)}
                    disabled={!maintRoomId}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm disabled:bg-slate-50"
                  >
                    <option value="">None</option>
                    {selectedRoomBeds.map((bed) => (
                      <option key={bed.id} value={bed.id}>
                        Bed {bed.bedCode} ({bed.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={maintCategory}
                    onChange={(e) => setMaintCategory(e.target.value as MaintenanceCategory)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {MAINTENANCE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Severity</label>
                  <select
                    value={maintSeverity}
                    onChange={(e) => setMaintSeverity(e.target.value as MaintenanceSeverity)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    {MAINTENANCE_SEVERITIES.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Est. Cost
                  </label>
                  <input
                    type="text"
                    value={maintEstCost}
                    onChange={(e) => setMaintEstCost(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Linked Asset (Optional)
                  </label>
                  <select
                    value={maintAssetId}
                    onChange={(e) => setMaintAssetId(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  >
                    <option value="">None</option>
                    {branchAssets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.assetTag})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Technician / Assignee
                  </label>
                  <input
                    type="text"
                    value={maintAssignee}
                    onChange={(e) => setMaintAssignee(e.target.value)}
                    placeholder="e.g., Ramesh Electrician"
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Title</label>
                <input
                  type="text"
                  required
                  minLength={3}
                  value={maintTitle}
                  onChange={(e) => setMaintTitle(e.target.value)}
                  placeholder="e.g., Replace faulty washroom shower mixer"
                  className="w-full h-9 px-3 rounded-md border border-slate-300 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <textarea
                  required
                  rows={3}
                  minLength={5}
                  value={maintDesc}
                  onChange={(e) => setMaintDesc(e.target.value)}
                  placeholder="Inspection notes and required spare parts..."
                  className="w-full p-2.5 rounded-md border border-slate-300 text-sm"
                />
              </div>

              {maintBedId && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={maintMarkBed}
                    onChange={(e) => setMaintMarkBed(e.target.checked)}
                  />
                  <span>Mark selected available bed as under maintenance</span>
                </label>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowMaintModal(false)}
                  className="h-9 px-4 rounded-md border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingMaint}
                  className="h-9 px-4 rounded-md bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {submittingMaint ? 'Saving...' : 'Create Work Order'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* UPDATE MAINTENANCE WORK ORDER MODAL */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <div>
                <p className="font-mono text-xs text-slate-500">{editingOrder.workOrderCode}</p>
                <h3 className="text-base font-semibold text-slate-900">{editingOrder.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingOrder(null)}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUpdateWorkOrder} className="mt-4 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Next Status</label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as MaintenanceStatus)}
                  className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                >
                  <option value="open">Open</option>
                  <option value="in_progress">In Progress</option>
                  <option value="resolved">Resolved</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Assignee</label>
                  <input
                    type="text"
                    value={editAssignee}
                    onChange={(e) => setEditAssignee(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Actual Cost
                  </label>
                  <input
                    type="text"
                    value={editActualCost}
                    onChange={(e) => setEditActualCost(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-md border border-slate-300 text-sm font-mono tabular-nums"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Resolution Notes
                </label>
                <textarea
                  rows={3}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  className="w-full p-2.5 rounded-md border border-slate-300 text-sm"
                />
              </div>

              {editingOrder.bedId && editStatus === 'resolved' && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editRestoreBed}
                    onChange={(e) => setEditRestoreBed(e.target.checked)}
                  />
                  <span>Restore linked bed from maintenance to available</span>
                </label>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingOrder(null)}
                  className="h-9 px-4 rounded-md border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={updatingOrder}
                  className="h-9 px-4 rounded-md bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-medium cursor-pointer"
                >
                  {updatingOrder ? 'Saving...' : 'Save Update'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
