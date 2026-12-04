import React, { useMemo, useState } from 'react';
import { Plus, Search, X, AlertCircle } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type BranchRecord,
  type BuildingRecord,
  type OrganizationRecord,
  type PropertyInventoryRecord,
  type RoomRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface InventorySectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  buildings: BuildingRecord[];
  rooms: RoomRecord[];
  items: PropertyInventoryRecord[];
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

function multiplyDecimalCents(unitCost: string, quantity: number): string {
  const [whole, frac = '00'] = unitCost.split('.');
  const cents = BigInt(whole) * 100n + BigInt((frac + '00').slice(0, 2));
  const totalCents = cents * BigInt(quantity);
  const totalWhole = totalCents / 100n;
  const totalFrac = (totalCents % 100n).toString().padStart(2, '0');
  return `${Number(totalWhole).toLocaleString()}.${totalFrac}`;
}

export function InventorySection({
  activeOrg,
  branches,
  buildings,
  rooms,
  items,
  effectiveRole,
  loading,
  onRefresh,
}: InventorySectionProps) {
  const [search, setSearch] = useState('');
  const [conditionFilter, setConditionFilter] = useState<string>('all');
  const [showCreate, setShowCreate] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [branchId, setBranchId] = useState('');
  const [buildingId, setBuildingId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [assetTag, setAssetTag] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Furniture');
  const [quantity, setQuantity] = useState(1);
  const [unitCost, setUnitCost] = useState('4500.00');
  const [condition, setCondition] = useState<PropertyInventoryRecord['condition']>('good');
  const [notes, setNotes] = useState('');

  const canManage =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'inventory:manage');

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((item) => {
      if (conditionFilter !== 'all' && item.condition !== conditionFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.assetTag.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.branchName.toLowerCase().includes(q) ||
        (item.roomNumber || '').toLowerCase().includes(q)
      );
    });
  }, [items, search, conditionFilter]);

  const branchBuildings = useMemo(
    () => buildings.filter((b) => b.branchId === branchId),
    [buildings, branchId]
  );

  const branchRooms = useMemo(
    () =>
      rooms.filter(
        (r) => r.branchId === branchId && (!buildingId || r.buildingId === buildingId)
      ),
    [rooms, branchId, buildingId]
  );

  const openCreate = () => {
    setErrorMsg(null);
    setBranchId(branches[0]?.id || '');
    setBuildingId('');
    setRoomId('');
    setAssetTag('');
    setName('');
    setCategory('Furniture');
    setQuantity(1);
    setUnitCost('4500.00');
    setCondition('good');
    setNotes('');
    setShowCreate(true);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/inventory`, {
        method: 'POST',
        body: {
          branchId,
          buildingId: buildingId || null,
          roomId: roomId || null,
          assetTag: assetTag.trim().toUpperCase(),
          name,
          category,
          quantity: Number(quantity),
          unitCost,
          condition,
          notes: notes || null,
        },
      });
      await onRefresh();
      setShowCreate(false);
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to register asset.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConditionChange = async (
    item: PropertyInventoryRecord,
    nextCondition: PropertyInventoryRecord['condition']
  ) => {
    setErrorMsg(null);
    try {
      await apiRequest(`/inventory/${item.id}`, {
        method: 'PATCH',
        body: { condition: nextCondition },
      });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update condition.');
    }
  };

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-base font-medium text-slate-900">Select an organization first</p>
        <p className="mt-1 text-sm text-slate-500">
          Property and room assets are tracked per organization and branch.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search asset tags, items, rooms..."
              className="w-full h-10 pl-9 pr-3 rounded-lg bg-white border border-slate-300 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {['all', 'new', 'good', 'fair', 'damaged', 'retired'].map((cond) => (
              <button
                key={cond}
                type="button"
                onClick={() => setConditionFilter(cond)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize whitespace-nowrap cursor-pointer ${
                  conditionFilter === cond
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cond}
              </button>
            ))}
          </div>
        </div>

        {canManage && branches.length > 0 && (
          <button
            type="button"
            onClick={openCreate}
            className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Register Asset</span>
          </button>
        )}
      </div>

      {errorMsg && !showCreate && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((n) => (
              <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-base font-medium text-slate-900">No property assets recorded</p>
            <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
              Track mattresses, study desks, lockers, fans, and fire safety equipment across
              branches and individual rooms.
            </p>
            {canManage && branches.length > 0 && (
              <button
                type="button"
                onClick={openCreate}
                className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
              >
                Register First Asset
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">Asset & Tag</th>
                  <th className="py-3 px-4">Location</th>
                  <th className="py-3 px-4 text-right">Qty</th>
                  <th className="py-3 px-4 text-right">Unit Cost</th>
                  <th className="py-3 px-4 text-right">Total Value</th>
                  <th className="py-3 px-6 text-right">Condition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-3.5 px-6">
                      <div className="font-medium text-slate-900">{item.name}</div>
                      <div className="text-xs text-slate-500 mt-0.5">
                        <span className="font-mono">{item.assetTag}</span> · {item.category}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600">
                      {item.branchName}
                      {item.buildingName ? ` · ${item.buildingName}` : ''}
                      {item.roomNumber ? ` · Room ${item.roomNumber}` : ''}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                      {item.quantity}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-slate-700 whitespace-nowrap">
                      {Number(item.unitCost).toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-slate-900 font-medium whitespace-nowrap">
                      {multiplyDecimalCents(item.unitCost, item.quantity)}
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      {canManage ? (
                        <select
                          aria-label={`Condition for ${item.name}`}
                          value={item.condition}
                          onChange={(e) =>
                            handleConditionChange(
                              item,
                              e.target.value as PropertyInventoryRecord['condition']
                            )
                          }
                          className={`text-xs font-medium bg-transparent border border-slate-200 rounded px-2 py-1 capitalize ${
                            item.condition === 'damaged' || item.condition === 'retired'
                              ? 'text-rose-700'
                              : item.condition === 'fair'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          <option value="new">New</option>
                          <option value="good">Good</option>
                          <option value="fair">Fair</option>
                          <option value="damaged">Damaged</option>
                          <option value="retired">Retired</option>
                        </select>
                      ) : (
                        <span className="text-xs font-medium capitalize text-slate-700">
                          {item.condition}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {showCreate && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Register Property Asset</h3>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="p-1.5 rounded-md text-slate-500 hover:text-slate-900 hover:bg-slate-100 cursor-pointer"
                aria-label="Close drawer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="flex-1 overflow-y-auto p-6 space-y-4">
              {errorMsg && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  required
                  value={branchId}
                  onChange={(e) => {
                    setBranchId(e.target.value);
                    setBuildingId('');
                    setRoomId('');
                  }}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Building (optional)
                  </label>
                  <select
                    value={buildingId}
                    onChange={(e) => {
                      setBuildingId(e.target.value);
                      setRoomId('');
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  >
                    <option value="">Branch-wide</option>
                    {branchBuildings.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Room (optional)
                  </label>
                  <select
                    value={roomId}
                    onChange={(e) => setRoomId(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  >
                    <option value="">Common Area</option>
                    {branchRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        Room {r.roomNumber}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Asset Tag
                  </label>
                  <input
                    type="text"
                    required
                    value={assetTag}
                    onChange={(e) => setAssetTag(e.target.value.toUpperCase())}
                    placeholder="FURN-101-DESK"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  >
                    <option value="Furniture">Furniture</option>
                    <option value="Bedding">Bedding</option>
                    <option value="Appliances">Appliances</option>
                    <option value="Electrical">Electrical</option>
                    <option value="Safety & Fire">Safety & Fire</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Item Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Steel Study Desk & Chair Set"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Quantity</label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    required
                    value={quantity}
                    onChange={(e) => setQuantity(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unit Cost</label>
                  <input
                    type="text"
                    required
                    value={unitCost}
                    onChange={(e) => setUnitCost(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Condition</label>
                  <select
                    value={condition}
                    onChange={(e) =>
                      setCondition(e.target.value as PropertyInventoryRecord['condition'])
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                  >
                    <option value="new">New</option>
                    <option value="good">Good</option>
                    <option value="fair">Fair</option>
                    <option value="damaged">Damaged</option>
                    <option value="retired">Retired</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Notes (optional)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Purchased Q1 2026"
                  className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
                />
              </div>

              <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Register Asset'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
