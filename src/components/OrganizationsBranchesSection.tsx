import React, { useMemo, useState } from 'react';
import { Search, Plus, X, AlertCircle } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type BranchRecord,
  type OrganizationRecord,
} from '../lib/api.ts';
import { formatRoleLabel, type EffectiveRole } from '../shared/rbac.ts';

interface OrganizationsBranchesSectionProps {
  mode: 'organizations' | 'branches';
  organizations: OrganizationRecord[];
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  effectiveRole: EffectiveRole | null;
  isSuperAdmin: boolean;
  loading: boolean;
  onSelectOrg: (orgId: string) => void;
  onRefresh: () => Promise<void>;
  externalOpenCreate: boolean;
  onCloseExternalCreate: () => void;
}

export function OrganizationsBranchesSection({
  mode,
  organizations,
  activeOrg,
  branches,
  effectiveRole,
  isSuperAdmin,
  loading,
  onSelectOrg,
  onRefresh,
  externalOpenCreate,
  onCloseExternalCreate,
}: OrganizationsBranchesSectionProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Organization form state
  const [orgName, setOrgName] = useState('');
  const [orgSlug, setOrgSlug] = useState('');
  const [orgLegalName, setOrgLegalName] = useState('');
  const [orgEmail, setOrgEmail] = useState('');
  const [orgTimezone, setOrgTimezone] = useState('Asia/Kathmandu');
  const [initialBranchName, setInitialBranchName] = useState('Main Campus Branch');
  const [initialBranchCode, setInitialBranchCode] = useState('MAIN-01');

  // Branch form state
  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchCity, setBranchCity] = useState('');
  const [branchCountry, setBranchCountry] = useState('Nepal');
  const [branchAddress, setBranchAddress] = useState('');
  const [branchPhone, setBranchPhone] = useState('');

  // Edit Organization modal state
  const [editingOrg, setEditingOrg] = useState<OrganizationRecord | null>(null);
  const [editOrgName, setEditOrgName] = useState('');
  const [editOrgLegalName, setEditOrgLegalName] = useState('');
  const [editOrgEmail, setEditOrgEmail] = useState('');
  const [editOrgPhone, setEditOrgPhone] = useState('');
  const [editOrgTimezone, setEditOrgTimezone] = useState('Asia/Kathmandu');
  const [editOrgStatus, setEditOrgStatus] = useState<OrganizationRecord['status']>('active');

  // Edit Branch modal state
  const [editingBranch, setEditingBranch] = useState<BranchRecord | null>(null);
  const [editBranchName, setEditBranchName] = useState('');
  const [editBranchCity, setEditBranchCity] = useState('');
  const [editBranchCountry, setEditBranchCountry] = useState('Nepal');
  const [editBranchAddress, setEditBranchAddress] = useState('');
  const [editBranchPhone, setEditBranchPhone] = useState('');
  const [editBranchStatus, setEditBranchStatus] = useState<BranchRecord['status']>('active');

  const drawerOpen = showCreate || externalOpenCreate;

  const closeDrawer = () => {
    setShowCreate(false);
    onCloseExternalCreate();
    setFormError(null);
  };

  const filteredOrgs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return organizations.filter((org) => {
      if (statusFilter !== 'all' && org.status !== statusFilter) return false;
      if (!q) return true;
      return (
        org.name.toLowerCase().includes(q) ||
        org.slug.toLowerCase().includes(q) ||
        (org.legalName || '').toLowerCase().includes(q)
      );
    });
  }, [organizations, search, statusFilter]);

  const filteredBranches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return branches.filter((b) => {
      if (statusFilter !== 'all' && b.status !== statusFilter) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.code.toLowerCase().includes(q) ||
        (b.city || '').toLowerCase().includes(q)
      );
    });
  }, [branches, search, statusFilter]);

  const handleOrgNameChange = (value: string) => {
    setOrgName(value);
    const derived = value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
    setOrgSlug(derived);
  };

  const handleCreateOrg = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const response = await apiRequest<OrganizationRecord>('/organizations', {
        method: 'POST',
        body: {
          name: orgName,
          slug: orgSlug,
          legalName: orgLegalName || null,
          contactEmail: orgEmail || null,
          timezone: orgTimezone,
          ...(initialBranchName.trim() && initialBranchCode.trim()
            ? {
                initialBranchName: initialBranchName.trim(),
                initialBranchCode: initialBranchCode.trim().toUpperCase(),
              }
            : {}),
        },
      });
      await onRefresh();
      onSelectOrg(response.data.id);
      setOrgName('');
      setOrgSlug('');
      setOrgLegalName('');
      setOrgEmail('');
      closeDrawer();
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Unable to create organization.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateBranch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setFormError(null);
    setSubmitting(true);
    try {
      await apiRequest<BranchRecord>(`/organizations/${activeOrg.id}/branches`, {
        method: 'POST',
        body: {
          name: branchName,
          code: branchCode.trim().toUpperCase(),
          city: branchCity || null,
          country: branchCountry || 'Nepal',
          address: branchAddress || null,
          phone: branchPhone || null,
        },
      });
      await onRefresh();
      setBranchName('');
      setBranchCode('');
      setBranchCity('');
      setBranchAddress('');
      setBranchPhone('');
      closeDrawer();
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Unable to create branch.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleBranchStatus = async (branch: BranchRecord) => {
    const nextStatus = branch.status === 'active' ? 'inactive' : 'active';
    try {
      await apiRequest(`/branches/${branch.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await onRefresh();
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Unable to update branch status.');
    }
  };

  const handleToggleOrgStatus = async (org: OrganizationRecord) => {
    const nextStatus = org.status === 'active' ? 'suspended' : 'active';
    try {
      await apiRequest(`/organizations/${org.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await onRefresh();
    } catch (error) {
      setFormError(
        error instanceof ApiError ? error.message : 'Unable to update organization status.'
      );
    }
  };

  const openEditOrg = (org: OrganizationRecord) => {
    setFormError(null);
    setEditingOrg(org);
    setEditOrgName(org.name);
    setEditOrgLegalName(org.legalName || '');
    setEditOrgEmail(org.contactEmail || '');
    setEditOrgPhone(org.contactPhone || '');
    setEditOrgTimezone(org.timezone || 'Asia/Kathmandu');
    setEditOrgStatus(org.status);
  };

  const handleSaveOrgEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOrg) return;
    setFormError(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${editingOrg.id}`, {
        method: 'PATCH',
        body: {
          name: editOrgName,
          legalName: editOrgLegalName || null,
          contactEmail: editOrgEmail || null,
          contactPhone: editOrgPhone || null,
          timezone: editOrgTimezone,
          ...(isSuperAdmin ? { status: editOrgStatus } : {}),
        },
      });
      await onRefresh();
      setEditingOrg(null);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Unable to update organization.');
    } finally {
      setSubmitting(false);
    }
  };

  const openEditBranch = (branch: BranchRecord) => {
    setFormError(null);
    setEditingBranch(branch);
    setEditBranchName(branch.name);
    setEditBranchCity(branch.city || '');
    setEditBranchCountry(branch.country || 'Nepal');
    setEditBranchAddress(branch.address || '');
    setEditBranchPhone(branch.phone || '');
    setEditBranchStatus(branch.status);
  };

  const handleSaveBranchEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBranch) return;
    setFormError(null);
    setSubmitting(true);
    try {
      await apiRequest(`/branches/${editingBranch.id}`, {
        method: 'PATCH',
        body: {
          name: editBranchName,
          city: editBranchCity || null,
          country: editBranchCountry || 'Nepal',
          address: editBranchAddress || null,
          phone: editBranchPhone || null,
          status: editBranchStatus,
        },
      });
      await onRefresh();
      setEditingBranch(null);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : 'Unable to update branch.');
    } finally {
      setSubmitting(false);
    }
  };

  const canCreate =
    mode === 'organizations'
      ? isSuperAdmin
      : Boolean(
          activeOrg &&
            (isSuperAdmin || effectiveRole === 'organization_owner')
        );

  return (
    <div className="space-y-6">
      {/* Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                mode === 'organizations'
                  ? 'Search organizations or slugs...'
                  : 'Search branches, codes, or cities...'
              }
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {(mode === 'organizations'
              ? ['all', 'active', 'suspended']
              : ['all', 'active', 'inactive']
            ).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setStatusFilter(status)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap cursor-pointer ${
                  statusFilter === status
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        {canCreate && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{mode === 'organizations' ? 'New Organization' : 'Add Branch'}</span>
          </button>
        )}
      </div>

      {formError && !drawerOpen && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{formError}</span>
        </div>
      )}

      {/* Main Table Surface */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {mode === 'organizations' ? (
          loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filteredOrgs.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">No organizations found</p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                {isSuperAdmin
                  ? 'Onboard your first hostel organization to create branches, invite staff, and test tenant isolation.'
                  : 'You do not have an active membership in any organization yet. Contact your organization owner.'}
              </p>
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={() => setShowCreate(true)}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  Onboard First Organization
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Organization</th>
                    <th className="py-3 px-4">Your Role</th>
                    <th className="py-3 px-4 text-right">Branches</th>
                    <th className="py-3 px-4 text-right">Members</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredOrgs.map((org) => {
                    const isSelected = activeOrg?.id === org.id;
                    return (
                      <tr
                        key={org.id}
                        className={isSelected ? 'bg-teal-50/40' : 'hover:bg-slate-50/70'}
                      >
                        <td className="py-3.5 px-6">
                          <div className="font-medium text-slate-900">{org.name}</div>
                          <div className="text-xs text-slate-500 font-mono mt-0.5">
                            {org.slug} · {org.timezone}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                          {org.callerRole ? formatRoleLabel(org.callerRole) : '—'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                          {org.branchCount}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                          {org.activeMemberCount}
                        </td>
                        <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                          <span
                            className={
                              org.status === 'active'
                                ? 'text-emerald-700'
                                : org.status === 'suspended'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }
                          >
                            {org.status === 'active'
                              ? 'Active'
                              : org.status === 'suspended'
                                ? 'Suspended'
                                : 'Archived'}
                          </span>
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => onSelectOrg(org.id)}
                            className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                          >
                            {isSelected ? 'Active Context' : 'Switch Context'}
                          </button>
                          {(isSuperAdmin || org.callerRole === 'organization_owner') && (
                            <button
                              type="button"
                              onClick={() => openEditOrg(org)}
                              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              Edit
                            </button>
                          )}
                          {isSuperAdmin && (
                            <button
                              type="button"
                              onClick={() => handleToggleOrgStatus(org)}
                              className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              {org.status === 'active' ? 'Suspend' : 'Activate'}
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : !activeOrg ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">Select an organization first</p>
            <p className="mt-1 text-sm text-slate-500">
              Branches are strictly scoped inside an organization. Choose or onboard an organization
              to manage its branches.
            </p>
          </div>
        ) : loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filteredBranches.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">
              No branches configured for {activeOrg.name}
            </p>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              Add one or more hostel branches so Managers, Wardens, Kitchen Staff, Residents, and
              Guardians can be scoped to exact locations.
            </p>
            {canCreate && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
              >
                Create First Branch
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Branch Name</th>
                  <th className="py-3 px-4">Code</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4">Contact</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredBranches.map((branch) => (
                  <tr key={branch.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6 font-medium text-slate-900">{branch.name}</td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {branch.code}
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      {[branch.city, branch.country].filter(Boolean).join(', ') || '—'}
                      {branch.address && (
                        <div className="text-slate-400 truncate max-w-[240px]">
                          {branch.address}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-xs text-slate-600 whitespace-nowrap">
                      {branch.phone || '—'}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                      <span
                        className={
                          branch.status === 'active' ? 'text-emerald-700' : 'text-amber-700'
                        }
                      >
                        {branch.status === 'active' ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                      {(isSuperAdmin ||
                        effectiveRole === 'organization_owner' ||
                        effectiveRole === 'manager') && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditBranch(branch)}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleBranchStatus(branch)}
                            className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                          >
                            {branch.status === 'active' ? 'Set Inactive' : 'Activate'}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Creation Slide-Over Drawer */}
      {drawerOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {mode === 'organizations' ? 'Onboard Hostel Organization' : 'Create Branch'}
              </h3>
              <button
                type="button"
                onClick={closeDrawer}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form
              onSubmit={mode === 'organizations' ? handleCreateOrg : handleCreateBranch}
              className="flex-1 overflow-y-auto p-6 space-y-5"
            >
              {formError && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {formError}
                </div>
              )}

              {mode === 'organizations' ? (
                <>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Organization Name
                    </label>
                    <input
                      type="text"
                      required
                      value={orgName}
                      onChange={(e) => handleOrgNameChange(e.target.value)}
                      placeholder="Everest Student Residences"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Unique Tenant Slug
                    </label>
                    <input
                      type="text"
                      required
                      value={orgSlug}
                      onChange={(e) => setOrgSlug(e.target.value.toLowerCase())}
                      placeholder="everest-student-residences"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Registered Legal Name (optional)
                    </label>
                    <input
                      type="text"
                      value={orgLegalName}
                      onChange={(e) => setOrgLegalName(e.target.value)}
                      placeholder="Everest Hospitality Pvt. Ltd."
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Contact Email
                      </label>
                      <input
                        type="email"
                        value={orgEmail}
                        onChange={(e) => setOrgEmail(e.target.value)}
                        placeholder="ops@everest.com"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Timezone
                      </label>
                      <input
                        type="text"
                        required
                        value={orgTimezone}
                        onChange={(e) => setOrgTimezone(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"
                      />
                    </div>
                  </div>

                  <div className="pt-4 border-t border-slate-200 space-y-4">
                    <p className="text-xs font-medium text-slate-600">
                      Initial Branch (Optional, created atomically)
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1.5">
                          Branch Name
                        </label>
                        <input
                          type="text"
                          value={initialBranchName}
                          onChange={(e) => setInitialBranchName(e.target.value)}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1.5">
                          Branch Code
                        </label>
                        <input
                          type="text"
                          value={initialBranchCode}
                          onChange={(e) => setInitialBranchCode(e.target.value.toUpperCase())}
                          className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                        />
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="text-xs text-slate-500">
                    Parent Organization:{' '}
                    <span className="font-medium text-slate-900">{activeOrg?.name}</span>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Branch Name
                    </label>
                    <input
                      type="text"
                      required
                      value={branchName}
                      onChange={(e) => setBranchName(e.target.value)}
                      placeholder="Putalisadak Boys Wing"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Branch Code (Unique within organization)
                    </label>
                    <input
                      type="text"
                      required
                      value={branchCode}
                      onChange={(e) => setBranchCode(e.target.value.toUpperCase())}
                      placeholder="KTM-NORTH"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        City
                      </label>
                      <input
                        type="text"
                        value={branchCity}
                        onChange={(e) => setBranchCity(e.target.value)}
                        placeholder="Kathmandu"
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1.5">
                        Country
                      </label>
                      <input
                        type="text"
                        value={branchCountry}
                        onChange={(e) => setBranchCountry(e.target.value)}
                        className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Street Address
                    </label>
                    <input
                      type="text"
                      value={branchAddress}
                      onChange={(e) => setBranchAddress(e.target.value)}
                      placeholder="Ward 28, Putalisadak Road"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Front Desk Phone
                    </label>
                    <input
                      type="text"
                      value={branchPhone}
                      onChange={(e) => setBranchPhone(e.target.value)}
                      placeholder="+977-1-4400000"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </>
              )}

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={closeDrawer}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                >
                  {submitting
                    ? 'Saving...'
                    : mode === 'organizations'
                      ? 'Create Organization'
                      : 'Create Branch'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Organization Slide-Over */}
      {editingOrg && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Edit Organization Profile</h3>
              <button
                type="button"
                onClick={() => setEditingOrg(null)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveOrgEdit} className="flex-1 overflow-y-auto p-6 space-y-4">
              {formError && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {formError}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Organization Name
                </label>
                <input
                  type="text"
                  required
                  value={editOrgName}
                  onChange={(e) => setEditOrgName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Registered Legal Name
                </label>
                <input
                  type="text"
                  value={editOrgLegalName}
                  onChange={(e) => setEditOrgLegalName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Contact Email
                  </label>
                  <input
                    type="email"
                    value={editOrgEmail}
                    onChange={(e) => setEditOrgEmail(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Contact Phone
                  </label>
                  <input
                    type="text"
                    value={editOrgPhone}
                    onChange={(e) => setEditOrgPhone(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Timezone
                  </label>
                  <input
                    type="text"
                    required
                    value={editOrgTimezone}
                    onChange={(e) => setEditOrgTimezone(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                {isSuperAdmin && (
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Lifecycle Status
                    </label>
                    <select
                      value={editOrgStatus}
                      onChange={(e) =>
                        setEditOrgStatus(e.target.value as OrganizationRecord['status'])
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      <option value="active">Active</option>
                      <option value="suspended">Suspended</option>
                      <option value="archived">Archived</option>
                    </select>
                  </div>
                )}
              </div>
              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingOrg(null)}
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

      {/* Edit Branch Slide-Over */}
      {editingBranch && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">Edit Branch Details</h3>
                <p className="font-mono text-xs text-slate-500">{editingBranch.code}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingBranch(null)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveBranchEdit} className="flex-1 overflow-y-auto p-6 space-y-4">
              {formError && (
                <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {formError}
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Branch Name
                </label>
                <input
                  type="text"
                  required
                  value={editBranchName}
                  onChange={(e) => setEditBranchName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">City</label>
                  <input
                    type="text"
                    value={editBranchCity}
                    onChange={(e) => setEditBranchCity(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Country</label>
                  <input
                    type="text"
                    value={editBranchCountry}
                    onChange={(e) => setEditBranchCountry(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Street Address
                </label>
                <input
                  type="text"
                  value={editBranchAddress}
                  onChange={(e) => setEditBranchAddress(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Front Desk Phone
                  </label>
                  <input
                    type="text"
                    value={editBranchPhone}
                    onChange={(e) => setEditBranchPhone(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Status</label>
                  <select
                    value={editBranchStatus}
                    onChange={(e) =>
                      setEditBranchStatus(e.target.value as BranchRecord['status'])
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="active">Active</option>
                    <option value="inactive">Inactive</option>
                    <option value="archived">Archived</option>
                  </select>
                </div>
              </div>
              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingBranch(null)}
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
