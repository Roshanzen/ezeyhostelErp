import React, { useMemo, useState } from 'react';
import { Send, Check, CheckCheck, Search, X, AlertCircle } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type AuditLogRecord,
  type BranchRecord,
  type NotificationRecord,
  type OrganizationRecord,
} from '../lib/api.ts';
import { formatRoleLabel, roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface NotificationsAuditSectionProps {
  mode: 'notifications' | 'audit';
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  notifications: NotificationRecord[];
  auditLogs: AuditLogRecord[];
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function NotificationsAuditSection({
  mode,
  activeOrg,
  branches,
  notifications,
  auditLogs,
  effectiveRole,
  loading,
  onRefresh,
}: NotificationsAuditSectionProps) {
  const [showCompose, setShowCompose] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [branchId, setBranchId] = useState('');
  const [category, setCategory] = useState<NotificationRecord['category']>('governance');
  const [priority, setPriority] = useState<NotificationRecord['priority']>('normal');
  const [submitting, setSubmitting] = useState(false);
  const [markingAll, setMarkingAll] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [auditSearch, setAuditSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState<'all' | 'allowed' | 'denied' | 'error'>('all');

  const canSendNotification =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'notification:send');
  const unreadCount = notifications.filter((n) => !n.readAt).length;

  const filteredAudit = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((row) => {
      if (outcomeFilter !== 'all' && row.outcome !== outcomeFilter) return false;
      if (!q) return true;
      return (
        row.action.toLowerCase().includes(q) ||
        (row.actorEmail || '').toLowerCase().includes(q) ||
        row.resourceType.toLowerCase().includes(q) ||
        row.actorRole.toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, outcomeFilter]);

  const handleDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest('/notifications', {
        method: 'POST',
        body: {
          organizationId: activeOrg.id,
          branchId: branchId || null,
          category,
          priority,
          title,
          message,
        },
      });
      await onRefresh();
      setTitle('');
      setMessage('');
      setBranchId('');
      setShowCompose(false);
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to send notification.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleMarkRead = async (id: string) => {
    try {
      await apiRequest(`/notifications/${id}/read`, { method: 'PATCH' });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update notification.');
    }
  };

  const handleMarkAllRead = async () => {
    setErrorMsg(null);
    setMarkingAll(true);
    try {
      await apiRequest('/notifications/read-all', {
        method: 'POST',
        body: { organizationId: activeOrg?.id ?? null },
      });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to mark notifications read.');
    } finally {
      setMarkingAll(false);
    }
  };

  if (mode === 'notifications') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Notifications Center</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Tenant- and branch-scoped governance alerts delivered strictly to verified members.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {unreadCount > 0 && (
              <button
                type="button"
                disabled={markingAll}
                onClick={handleMarkAllRead}
                className="h-10 px-3.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-60 text-slate-700 text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <CheckCheck className="w-4 h-4 text-teal-700" />
                <span>{markingAll ? 'Updating...' : `Mark All Read (${unreadCount})`}</span>
              </button>
            )}

            {canSendNotification && (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setShowCompose(true);
                }}
                className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium transition-colors flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Send className="w-4 h-4" />
                <span>Dispatch Notification</span>
              </button>
            )}
          </div>
        </div>

        {errorMsg && !showCompose && (
          <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-14 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : notifications.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">Inbox is clear</p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                No notifications have been dispatched to your account yet.
              </p>
              {canSendNotification && (
                <button
                  type="button"
                  onClick={() => setShowCompose(true)}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  Send First Broadcast
                </button>
              )}
            </div>
          ) : (
            notifications.map((item) => (
              <div
                key={item.id}
                className={`px-6 py-4 flex flex-col sm:flex-row sm:items-start justify-between gap-4 ${
                  !item.readAt ? 'bg-teal-50/25' : ''
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    <span className="capitalize font-medium text-slate-700">{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        item.priority === 'urgent'
                          ? 'text-rose-700 font-medium capitalize'
                          : item.priority === 'high'
                            ? 'text-amber-700 font-medium capitalize'
                            : 'capitalize'
                      }
                    >
                      {item.priority} priority
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{item.branchName || 'All branches'}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatDateTime(item.createdAt)}</span>
                  </div>
                  <h3 className="mt-1.5 text-sm font-semibold text-slate-900">{item.title}</h3>
                  <p className="mt-1 text-sm text-slate-600 leading-relaxed">{item.message}</p>
                </div>

                <div className="shrink-0">
                  {item.readAt ? (
                    <span className="text-xs text-slate-400">Read</span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => handleMarkRead(item.id)}
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Mark read</span>
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Compose Slide-Over */}
        {showCompose && (
          <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
            <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
              <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">Dispatch Notification</h3>
                <button
                  type="button"
                  onClick={() => setShowCompose(false)}
                  className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                  aria-label="Close drawer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleDispatch} className="flex-1 overflow-y-auto p-6 space-y-5">
                {errorMsg && (
                  <div className="p-3.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Target Scope
                  </label>
                  <select
                    value={branchId}
                    onChange={(e) => setBranchId(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                  >
                    <option value="">All active members in {activeOrg?.name}</option>
                    {branches.map((b) => (
                      <option key={b.id} value={b.id}>
                        Branch: {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Category
                    </label>
                    <select
                      value={category}
                      onChange={(e) =>
                        setCategory(e.target.value as NotificationRecord['category'])
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                    >
                      <option value="governance">Governance</option>
                      <option value="security">Security</option>
                      <option value="operations">Operations</option>
                      <option value="billing">Billing</option>
                      <option value="system">System</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1.5">
                      Priority
                    </label>
                    <select
                      value={priority}
                      onChange={(e) =>
                        setPriority(e.target.value as NotificationRecord['priority'])
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                    >
                      <option value="low">Low</option>
                      <option value="normal">Normal</option>
                      <option value="high">High</option>
                      <option value="urgent">Urgent</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Title</label>
                  <input
                    type="text"
                    required
                    minLength={3}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Quarterly Branch Governance Audit Scheduled"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">Message</label>
                  <textarea
                    required
                    minLength={5}
                    rows={5}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="All branch managers and wardens must verify active member scopes prior to Friday 17:00."
                    className="w-full p-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>

                <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                  <button
                    type="button"
                    onClick={() => setShowCompose(false)}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Sending...' : 'Send Notification'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    );
  }

  // AUDIT TRAIL MODE
  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={auditSearch}
            onChange={(e) => setAuditSearch(e.target.value)}
            placeholder="Filter by action, actor email, or resource..."
            className="w-full h-10 pl-9 pr-3 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
          />
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(['all', 'allowed', 'denied', 'error'] as const).map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => setOutcomeFilter(opt)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors capitalize whitespace-nowrap cursor-pointer ${
                outcomeFilter === opt
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filteredAudit.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">No matching audit entries</p>
            <p className="mt-1 text-sm text-slate-500">
              All sensitive governance actions and denied authorization attempts appear here
              immutably.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Action & Resource</th>
                  <th className="py-3 px-4">Actor & Role</th>
                  <th className="py-3 px-4">Outcome</th>
                  <th className="py-3 px-6 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredAudit.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6">
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {row.action}
                      </div>
                      <div className="text-xs text-slate-500 font-mono mt-0.5">
                        {row.resourceType}
                        {row.resourceId ? ` / ${row.resourceId.slice(0, 8)}` : ''}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="text-xs text-slate-900">{row.actorEmail || 'System'}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        {formatRoleLabel(row.actorRole)}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium whitespace-nowrap">
                      <span
                        className={
                          row.outcome === 'allowed'
                            ? 'text-emerald-700'
                            : row.outcome === 'denied'
                              ? 'text-rose-700'
                              : 'text-amber-700'
                        }
                      >
                        {row.outcome === 'allowed'
                          ? 'Allowed'
                          : row.outcome === 'denied'
                            ? 'Denied'
                            : 'Error'}
                      </span>
                    </td>
                    <td className="py-3.5 px-6 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(row.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
