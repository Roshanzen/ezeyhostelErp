import React, { useState } from 'react';
import { UserPlus, X, AlertCircle, ShieldAlert } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type BranchRecord,
  type MembershipRosterItem,
  type OrganizationRecord,
  type PermissionMatrixResponse,
} from '../lib/api.ts';
import {
  BRANCH_SCOPED_ROLES,
  formatRoleLabel,
  ORG_ROLES,
  type EffectiveRole,
  type OrgRole,
} from '../shared/rbac.ts';

interface UsersRbacSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  memberships: MembershipRosterItem[];
  matrix: PermissionMatrixResponse | null;
  effectiveRole: EffectiveRole | null;
  isSuperAdmin: boolean;
  currentUserId: string;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

export function UsersRbacSection({
  activeOrg,
  branches,
  memberships,
  matrix,
  effectiveRole,
  isSuperAdmin,
  currentUserId,
  loading,
  onRefresh,
}: UsersRbacSectionProps) {
  const [subTab, setSubTab] = useState<'roster' | 'matrix'>('roster');
  const [showAssign, setShowAssign] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<OrgRole>('manager');
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);

  // Edit membership modal state
  const [editingMember, setEditingMember] = useState<MembershipRosterItem | null>(null);
  const [editRole, setEditRole] = useState<OrgRole>('warden');
  const [editStatus, setEditStatus] = useState<'active' | 'suspended'>('active');
  const [editBranchIds, setEditBranchIds] = useState<string[]>([]);

  const canManage =
    Boolean(activeOrg) &&
    (isSuperAdmin || effectiveRole === 'organization_owner' || effectiveRole === 'manager');

  const canRevoke =
    Boolean(activeOrg) && (isSuperAdmin || effectiveRole === 'organization_owner');

  const assignableRoles: OrgRole[] =
    effectiveRole === 'manager' && !isSuperAdmin
      ? ORG_ROLES.filter((r) => r !== 'organization_owner' && r !== 'manager')
      : ORG_ROLES;

  const toggleBranch = (branchId: string) => {
    setSelectedBranches((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  };

  const handleAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/memberships`, {
        method: 'POST',
        body: {
          email,
          fullName,
          phone: phone || null,
          role,
          branchIds: role === 'organization_owner' ? [] : selectedBranches,
        },
      });
      await onRefresh();
      setEmail('');
      setFullName('');
      setPhone('');
      setSelectedBranches([]);
      setShowAssign(false);
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to assign member.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRevoke = async (membershipId: string) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/memberships/${membershipId}/revoke`, { method: 'POST' });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to revoke membership.');
    }
  };

  const handleToggleAccount = async (item: MembershipRosterItem) => {
    if (!activeOrg) return;
    setErrorMsg(null);
    try {
      await apiRequest(`/users/${item.userId}/status`, {
        method: 'POST',
        body: {
          organizationId: activeOrg.id,
          isActive: !item.isActive,
        },
      });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update user status.');
    }
  };

  const openEditMember = (item: MembershipRosterItem) => {
    setErrorMsg(null);
    setEditingMember(item);
    setEditRole(item.role);
    setEditStatus(item.status === 'suspended' ? 'suspended' : 'active');
    setEditBranchIds(item.branches.map((b) => b.id));
  };

  const toggleEditBranch = (branchId: string) => {
    setEditBranchIds((prev) =>
      prev.includes(branchId) ? prev.filter((id) => id !== branchId) : [...prev, branchId]
    );
  };

  const handleSaveMemberEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMember) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/memberships/${editingMember.membershipId}`, {
        method: 'PATCH',
        body: {
          role: editRole,
          status: editStatus,
          branchIds: editRole === 'organization_owner' ? [] : editBranchIds,
        },
      });
      await onRefresh();
      setEditingMember(null);
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update membership.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setSubTab('roster')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'roster'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Members & Branch Scope
          </button>
          <button
            type="button"
            onClick={() => setSubTab('matrix')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              subTab === 'matrix'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            7-Role Permission Matrix
          </button>
        </div>

        {subTab === 'roster' && canManage && (
          <button
            type="button"
            onClick={() => {
              setErrorMsg(null);
              setShowAssign(true);
            }}
            className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>Assign Member & Scope</span>
          </button>
        )}
      </div>

      {errorMsg && !showAssign && !editingMember && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {subTab === 'roster' ? (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {!activeOrg ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">No organization selected</p>
              <p className="mt-1 text-sm text-slate-500">
                Select an organization to review and manage role assignments and branch boundaries.
              </p>
            </div>
          ) : loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : memberships.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">
                No role assignments in {activeOrg.name} yet
              </p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Assign Owners, Managers, Wardens, Kitchen Staff, Residents, or Guardians by email
                and lock each account to exact branches.
              </p>
              {canManage && (
                <button
                  type="button"
                  onClick={() => setShowAssign(true)}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  Assign First Member
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">User</th>
                    <th className="py-3 px-4">Role</th>
                    <th className="py-3 px-4">Authorized Branch Scope</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Governance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {memberships.map((m) => (
                    <tr key={m.membershipId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-slate-900">{m.fullName}</div>
                        <div className="text-xs text-slate-500 font-mono mt-0.5">{m.email}</div>
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium text-slate-800 whitespace-nowrap">
                        {formatRoleLabel(m.role)}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        {m.role === 'organization_owner'
                          ? 'All branches in organization'
                          : m.branches.length > 0
                            ? m.branches.map((b) => `${b.name} (${b.code})`).join(' · ')
                            : 'No branch assigned'}
                      </td>
                      <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                        {!m.isActive ? (
                          <span className="text-rose-700">Account Deactivated</span>
                        ) : m.status === 'active' ? (
                          <span className="text-emerald-700">Active</span>
                        ) : m.status === 'suspended' ? (
                          <span className="text-amber-700">Suspended</span>
                        ) : (
                          <span className="text-rose-700">Revoked</span>
                        )}
                      </td>
                      <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                        {canManage &&
                          m.status !== 'revoked' &&
                          m.userId !== currentUserId &&
                          (effectiveRole !== 'manager' ||
                            isSuperAdmin ||
                            (m.role !== 'organization_owner' && m.role !== 'manager')) && (
                            <button
                              type="button"
                              onClick={() => openEditMember(m)}
                              className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                            >
                              Edit Scope
                            </button>
                          )}
                        {canRevoke && m.status === 'active' && (
                          <button
                            type="button"
                            onClick={() => handleRevoke(m.membershipId)}
                            className="text-xs font-medium text-rose-700 hover:text-rose-900 cursor-pointer"
                          >
                            Revoke Role
                          </button>
                        )}
                        {canRevoke && m.userId !== currentUserId && (
                          <button
                            type="button"
                            onClick={() => handleToggleAccount(m)}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            {m.isActive ? 'Deactivate Account' : 'Reactivate'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Authoritative 7-Role RBAC Capability Matrix
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Enforced server-side on every /api/v1 request; client UI hides unauthorized controls
                but never substitutes for backend authorization.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Role</th>
                    <th className="py-3 px-4">Boundary Scope</th>
                    <th className="py-3 px-4">Summary</th>
                    <th className="py-3 px-6">Explicitly Denied</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {(matrix?.roles ?? []).map((def) => (
                    <tr key={def.role} className="align-top hover:bg-slate-50/60">
                      <td className="py-3.5 px-6 font-medium text-slate-900 whitespace-nowrap">
                        {def.label}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                        {def.scope}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 leading-relaxed max-w-sm">
                        {def.summary}
                      </td>
                      <td className="py-3.5 px-6 text-xs text-rose-700 leading-relaxed max-w-sm">
                        {def.explicitlyDenied.length > 0
                          ? def.explicitlyDenied.join(' · ')
                          : 'Platform-wide governance'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Guardian Hard Restrictions & Excluded Modules */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-lg p-6">
              <div className="flex items-center gap-2 text-slate-900 font-semibold text-sm">
                <ShieldAlert className="w-4 h-4 text-rose-600" />
                <span>Mandatory Guardian Hard Restrictions</span>
              </div>
              <p className="mt-2 text-xs text-slate-600 leading-relaxed">
                Guardian accounts are hard-blocked at the API middleware layer from accessing
                resident operational data. Revoking a guardian membership immediately invalidates
                active sessions.
              </p>
              <ul className="mt-4 space-y-2 text-xs text-slate-700 font-mono">
                {(matrix?.guardianHardBlockedDomains ?? []).map((domain) => (
                  <li key={domain} className="flex items-center justify-between py-1.5 border-b border-slate-100 last:border-0">
                    <span>{domain}</span>
                    <span className="text-rose-700 font-medium">403 GUARDIAN_RESTRICTED</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="bg-white border border-slate-200 rounded-lg p-6">
              <h3 className="text-sm font-semibold text-slate-900">
                Explicitly Excluded SRS Modules
              </h3>
              <p className="mt-2 text-xs text-slate-600 leading-relaxed">
                Maintained out-of-scope until explicit product-owner approval per SRS Section 14
                and HST-055 block notice.
              </p>
              <ul className="mt-4 space-y-2 text-xs text-slate-700">
                {(matrix?.excludedModules ?? []).map((item) => (
                  <li key={item} className="py-1.5 border-b border-slate-100 last:border-0">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}

      {/* Assign Member Slide-Over */}
      {showAssign && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Assign Member & Branch Scope
              </h3>
              <button
                type="button"
                onClick={() => setShowAssign(false)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAssign} className="flex-1 overflow-y-auto p-6 space-y-5">
              {errorMsg && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Google Account Email
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="warden@everest-hostel.com"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Phone (optional)
                </label>
                <input
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="+977-9800000000"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Organization Role
                </label>
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as OrgRole)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                >
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>
                      {formatRoleLabel(r)}
                    </option>
                  ))}
                </select>
              </div>

              {BRANCH_SCOPED_ROLES.has(role) && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-2">
                    Authorized Branches (Required for {formatRoleLabel(role)})
                  </label>
                  {branches.length === 0 ? (
                    <p className="text-xs text-amber-700">
                      Create at least one branch in this organization before assigning branch-scoped
                      roles.
                    </p>
                  ) : (
                    <div className="space-y-2 border border-slate-200 rounded-lg p-3 max-h-48 overflow-y-auto">
                      {branches.map((branch) => (
                        <label
                          key={branch.id}
                          className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={selectedBranches.includes(branch.id)}
                            onChange={() => toggleBranch(branch.id)}
                            className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                          />
                          <span className="flex-1 truncate">{branch.name}</span>
                          <span className="font-mono text-xs text-slate-400">{branch.code}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowAssign(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {submitting ? 'Granting...' : 'Grant Access'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Membership Role & Branch Scope Slide-Over */}
      {editingMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Edit Role & Branch Scope</h3>
                <p className="text-xs text-slate-500 font-mono">{editingMember.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveMemberEdit} className="flex-1 overflow-y-auto p-6 space-y-5">
              {errorMsg && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Organization Role
                </label>
                <select
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as OrgRole)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                >
                  {assignableRoles.map((r) => (
                    <option key={r} value={r}>
                      {formatRoleLabel(r)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Membership Status
                </label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as 'active' | 'suspended')}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended (Invalidates Active Tokens)</option>
                </select>
              </div>

              {BRANCH_SCOPED_ROLES.has(editRole) && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-2">
                    Authorized Branches
                  </label>
                  <div className="space-y-2 border border-slate-200 rounded-lg p-3 max-h-56 overflow-y-auto">
                    {branches.map((branch) => (
                      <label
                        key={branch.id}
                        className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={editBranchIds.includes(branch.id)}
                          onChange={() => toggleEditBranch(branch.id)}
                          className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                        />
                        <span className="flex-1 truncate">{branch.name}</span>
                        <span className="font-mono text-xs text-slate-400">{branch.code}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingMember(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
