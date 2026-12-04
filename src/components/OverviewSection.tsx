import { ArrowRight, Building2, ShieldCheck, FileLock2, Bell, ScrollText, BedDouble, Package, ClipboardCheck, Landmark, UtensilsCrossed, CalendarCheck, BarChart3, Home } from 'lucide-react';
import {
  type AuditLogRecord,
  type AvailabilityResponse,
  type BranchRecord,
  type FinanceSummaryResponse,
  type MembershipRosterItem,
  type NotificationRecord,
  type OrganizationRecord,
  type SecureFileRecord,
} from '../lib/api.ts';
import { formatRoleLabel, type EffectiveRole } from '../shared/rbac.ts';

export type NavSection =
  | 'overview'
  | 'resident_portal'
  | 'organizations'
  | 'branches'
  | 'hostel_setup'
  | 'admissions'
  | 'finance'
  | 'kitchen'
  | 'attendance'
  | 'reports_ops'
  | 'guardian_portal'
  | 'inventory'
  | 'users_rbac'
  | 'vault'
  | 'notifications'
  | 'audit'
  | 'api_security';

interface OverviewSectionProps {
  organizations: OrganizationRecord[];
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  memberships: MembershipRosterItem[];
  files: SecureFileRecord[];
  notifications: NotificationRecord[];
  auditLogs: AuditLogRecord[];
  availability: AvailabilityResponse | null;
  financeSummary: FinanceSummaryResponse | null;
  inventoryCount: number;
  activeResidentCount: number;
  pendingAdmissionCount: number;
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onNavigate: (section: NavSection) => void;
  onOpenNewOrg: () => void;
  onOpenNewBranch: () => void;
}

function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function OverviewSection({
  organizations,
  activeOrg,
  branches,
  memberships,
  files,
  notifications,
  auditLogs,
  availability,
  financeSummary,
  inventoryCount,
  activeResidentCount,
  pendingAdmissionCount,
  effectiveRole,
  loading,
  onNavigate,
  onOpenNewOrg,
  onOpenNewBranch,
}: OverviewSectionProps) {
  const unreadCount = notifications.filter((n) => !n.readAt).length;
  const activeMembers = memberships.filter((m) => m.status === 'active').length;
  const deniedAuditCount = auditLogs.filter((a) => a.outcome === 'denied').length;
  const availSummary = availability?.summary;
  const fin = financeSummary?.summary;

  const metrics = [
    {
      label: 'Active Residents',
      value: activeResidentCount,
      sub:
        effectiveRole === 'guardian'
          ? 'Open Guardian Portal for linked wards'
          : `${pendingAdmissionCount} admissions in review/approved`,
      target: (effectiveRole === 'guardian' ? 'guardian_portal' : 'admissions') as NavSection,
    },
    ...(fin
      ? [
          {
            label: 'Collected Revenue',
            value: fin.totalCollected,
            sub: `Receivables: ${fin.totalReceivables} · ${fin.overdueInvoiceCount} overdue`,
            target: 'finance' as NavSection,
          },
        ]
      : [
          {
            label: 'Active Branches',
            value: branches.filter((b) => b.status === 'active').length,
            sub: activeOrg ? `${branches.length} total in ${activeOrg.name}` : 'Select an organization',
            target: 'branches' as NavSection,
          },
        ]),
    {
      label: 'Available Beds',
      value: availSummary ? `${availSummary.available}/${availSummary.totalBeds}` : '0/0',
      sub: availSummary
        ? `${availSummary.occupancyRatePct}% occupancy · ${availSummary.occupied} occupied`
        : 'Configure buildings & rooms',
      target: 'hostel_setup' as NavSection,
    },
    {
      label: 'Scoped Members',
      value: activeMembers,
      sub: `${organizations.length} orgs · ${branches.length} branches · ${memberships.length} roles`,
      target: 'users_rbac' as NavSection,
    },
    {
      label: 'Property Assets',
      value: inventoryCount,
      sub: `${files.length} private vault docs · ${unreadCount} unread alerts`,
      target: 'inventory' as NavSection,
    },
    {
      label: 'Audit Events',
      value: auditLogs.length,
      sub: deniedAuditCount > 0 ? `${deniedAuditCount} denied attempts logged` : 'Zero denied attempts',
      target: 'audit' as NavSection,
    },
  ];

  return (
    <div className="space-y-8">
      {/* Scope Summary Header */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-6">
        <div>
          <p className="text-xs font-medium text-slate-500">
            Phase 1–10 · Complete Multi-Tenant Hostel Operations, Property Lifecycle & Self-Service Platform
          </p>
          <h1 className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900">
            {activeOrg ? activeOrg.name : 'Initialize your first hostel organization'}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
            <span>
              Effective Role:{' '}
              <strong className="font-medium text-slate-900">
                {effectiveRole ? formatRoleLabel(effectiveRole) : 'Unassigned'}
              </strong>
            </span>
            {activeOrg && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-xs text-slate-500">{activeOrg.slug}</span>
                <span aria-hidden="true">·</span>
                <span>{activeOrg.timezone}</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {effectiveRole === 'platform_super_admin' && (
            <button
              type="button"
              onClick={onOpenNewOrg}
              className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Onboard Organization
            </button>
          )}
          {activeOrg &&
            (effectiveRole === 'platform_super_admin' ||
              effectiveRole === 'organization_owner') && (
              <button
                type="button"
                onClick={onOpenNewBranch}
                className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                Add Branch
              </button>
            )}
        </div>
      </div>

      {/* Structured 6-Metric Grid (Flat Hairline Boundaries, Tabular Numerals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {metrics.map((item) => (
          <button
            key={item.label}
            type="button"
            onClick={() => onNavigate(item.target)}
            className="text-left bg-white border border-slate-200 hover:border-teal-600/50 rounded-lg p-5 transition-colors cursor-pointer group"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-500">{item.label}</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-teal-700 transition-colors" />
            </div>
            <div className="mt-3 text-3xl font-semibold tracking-tight text-slate-900 font-mono tabular-nums">
              {loading ? '—' : item.value}
            </div>
            <p className="mt-1.5 text-xs text-slate-500 truncate">{item.sub}</p>
          </button>
        ))}
      </div>

      {/* Two-Column Operational Split: Foundation Modules + Recent Audit Events */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Active ERP Domain Checklist */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">
              Active ERP Modules (Phases 1–10)
            </h2>
            <span className="text-xs text-slate-500">SRS Core</span>
          </div>
          <div className="divide-y divide-slate-100">
            {[
              {
                icon: Home,
                title: 'Resident 360° Self-Service (My Stay) & Official Receipts',
                desc: 'Bed/room summary, printable payment receipts, today meal opt-ins, attendance/gate pass view, and branch notices.',
                section: (effectiveRole === 'guardian'
                  ? 'guardian_portal'
                  : effectiveRole === 'kitchen_staff'
                    ? 'kitchen'
                    : 'resident_portal') as NavSection,
              },
              {
                icon: BarChart3,
                title: 'Notices, Maintenance & Executive Reports',
                desc: 'Hostel notice board circulars, staff-only maintenance work orders, multi-branch KPIs & formula-safe CSV exports.',
                section: (effectiveRole === 'guardian' ? 'guardian_portal' : 'reports_ops') as NavSection,
              },
              {
                icon: CalendarCheck,
                title: 'Resident Attendance, Movement & Leave',
                desc: 'Morning/night roll call, gate exit/return register with overdue alerts & leave approvals (Guardian hard-blocked).',
                section: (effectiveRole === 'guardian'
                  ? 'guardian_portal'
                  : effectiveRole === 'kitchen_staff'
                    ? 'kitchen'
                    : 'attendance') as NavSection,
              },
              {
                icon: UtensilsCrossed,
                title: 'Kitchen & Meal Operations',
                desc: 'Branch meal schedules, daily menus, dietary & allergy headcounts, and manual pantry stock ledger.',
                section: (effectiveRole === 'guardian' ? 'guardian_portal' : 'kitchen') as NavSection,
              },
              {
                icon: Landmark,
                title: 'Financial Operations & Billing Ledger',
                desc: 'Idempotent monthly rent runs, strictly manual adjustments, locked partial/full payments, receipts & expenses.',
                section: (effectiveRole === 'guardian' ? 'guardian_portal' : 'finance') as NavSection,
              },
              {
                icon: ClipboardCheck,
                title: 'Admissions, Check-In & Resident Lifecycle',
                desc: 'KYC intake, atomic bed check-in, deadlock-safe transfers, manual deposit check-out & guardian links.',
                section: (effectiveRole === 'guardian' ? 'guardian_portal' : 'admissions') as NavSection,
              },
              {
                icon: Building2,
                title: 'Organizations & Branches',
                desc: 'Isolated tenants and branch hierarchies enforcing scoped boundaries.',
                section: 'organizations' as NavSection,
              },
              {
                icon: BedDouble,
                title: 'Hostel Properties & Bed Allocation',
                desc: 'Buildings, floors, rooms, capacities, Decimal pricing, and locked bed allocation.',
                section: 'hostel_setup' as NavSection,
              },
              {
                icon: Package,
                title: 'Hostel Asset Inventory',
                desc: 'Track furniture, appliances, bedding, and safety fixtures by branch or room.',
                section: 'inventory' as NavSection,
              },
              {
                icon: ShieldCheck,
                title: '7-Role RBAC & Guardian Guards',
                desc: 'Branch-level memberships, instant revocation, and hard Guardian exclusions.',
                section: 'users_rbac' as NavSection,
              },
              {
                icon: FileLock2,
                title: 'Private Document Vault',
                desc: 'Non-public server storage with authorized download streaming.',
                section: 'vault' as NavSection,
              },
              {
                icon: Bell,
                title: 'Notifications Infrastructure',
                desc: 'Tenant- and branch-scoped operational alerts with personal inbox tracking.',
                section: 'notifications' as NavSection,
              },
              {
                icon: ScrollText,
                title: 'OpenAPI v1 & Concurrency Security Suite',
                desc: 'Live API contracts plus isolation, bed-lock, and financial accounting integrity checks.',
                section: 'api_security' as NavSection,
              },
            ].map((row) => {
              const Icon = row.icon;
              return (
                <button
                  key={row.title}
                  type="button"
                  onClick={() => onNavigate(row.section)}
                  className="w-full px-6 py-4 text-left hover:bg-slate-50 transition-colors flex items-start gap-3.5 cursor-pointer"
                >
                  <Icon className="w-4 h-4 text-teal-700 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-900">{row.title}</p>
                    <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">{row.desc}</p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Recent Immutable Audit Events */}
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Recent Audit Activity</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Append-only record of sensitive mutations and access enforcement
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('audit')}
              className="text-xs font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap shrink-0 cursor-pointer"
            >
              View full ledger
            </button>
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-9 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : auditLogs.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-slate-900">No audit entries recorded yet</p>
              <p className="mt-1 text-xs text-slate-500">
                Create an organization, assign a branch role, or run the security suite to observe
                immutable audit events.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                    <th className="py-2.5 px-6">Action</th>
                    <th className="py-2.5 px-4">Actor</th>
                    <th className="py-2.5 px-4">Outcome</th>
                    <th className="py-2.5 px-6 text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {auditLogs.slice(0, 8).map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6 font-mono text-xs text-slate-900 whitespace-nowrap">
                        {entry.action}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 truncate max-w-[200px]">
                        {entry.actorEmail || 'System'}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium whitespace-nowrap">
                        <span
                          className={
                            entry.outcome === 'allowed'
                              ? 'text-emerald-700'
                              : entry.outcome === 'denied'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }
                        >
                          {entry.outcome === 'allowed'
                            ? 'Allowed'
                            : entry.outcome === 'denied'
                              ? 'Denied'
                              : 'Error'}
                        </span>
                      </td>
                      <td className="py-3 px-6 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {formatShortDate(entry.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
