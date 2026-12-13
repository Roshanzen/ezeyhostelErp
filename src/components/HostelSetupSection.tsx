import React, { useMemo, useState } from 'react';
import { Plus, X, AlertCircle, Search, BedDouble, KeyRound, DoorOpen, Pencil } from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type AccommodationCategoryRecord,
  type AvailabilityResponse,
  type BedRecord,
  type BranchRecord,
  type BuildingRecord,
  type MembershipRosterItem,
  type OrganizationRecord,
  type RoomRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface HostelSetupSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  categories: AccommodationCategoryRecord[];
  buildings: BuildingRecord[];
  rooms: RoomRecord[];
  availability: AvailabilityResponse | null;
  memberships: MembershipRosterItem[];
  effectiveRole: EffectiveRole | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type HostelTab = 'availability' | 'rooms' | 'buildings' | 'categories';

function formatMoney(amount: string, currency = 'NPR'): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) return `${currency} ${amount}`;
  return `${currency} ${num.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatGenderPolicy(policy: BuildingRecord['genderPolicy']): string {
  if (policy === 'male_only') return 'Male Only';
  if (policy === 'female_only') return 'Female Only';
  return 'Mixed';
}

export function HostelSetupSection({
  activeOrg,
  branches,
  categories,
  buildings,
  rooms,
  availability,
  memberships,
  effectiveRole,
  loading,
  onRefresh,
}: HostelSetupSectionProps) {
  const [subTab, setSubTab] = useState<HostelTab>('availability');
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Drawers
  const [drawer, setDrawer] = useState<
    | null
    | 'category'
    | 'edit_category'
    | 'building'
    | 'edit_building'
    | 'floor'
    | 'room'
    | 'edit_room'
    | 'bed'
    | 'allocate'
    | 'release'
  >(null);

  // Category form (create / edit)
  const [editingCategory, setEditingCategory] = useState<AccommodationCategoryRecord | null>(null);
  const [catBranchId, setCatBranchId] = useState('');
  const [catName, setCatName] = useState('');
  const [catCode, setCatCode] = useState('');
  const [catCapacity, setCatCapacity] = useState(2);
  const [catRent, setCatRent] = useState('12000.00');
  const [catDeposit, setCatDeposit] = useState('5000.00');
  const [catAdmissionFee, setCatAdmissionFee] = useState('1500.00');
  const [catCurrency, setCatCurrency] = useState('NPR');
  const [catAmenities, setCatAmenities] = useState('Wi-Fi, Study Desk, Wardrobe');
  const [catIsActive, setCatIsActive] = useState(true);

  // Building form (create / edit)
  const [editingBuilding, setEditingBuilding] = useState<BuildingRecord | null>(null);
  const [bldgBranchId, setBldgBranchId] = useState('');
  const [bldgName, setBldgName] = useState('');
  const [bldgCode, setBldgCode] = useState('');
  const [bldgGender, setBldgGender] = useState<BuildingRecord['genderPolicy']>('mixed');
  const [bldgFloors, setBldgFloors] = useState(3);
  const [bldgAutoFloors, setBldgAutoFloors] = useState(true);
  const [bldgStatus, setBldgStatus] = useState<BuildingRecord['status']>('active');
  const [bldgAddressNotes, setBldgAddressNotes] = useState('');

  // Add Floor form
  const [targetBuilding, setTargetBuilding] = useState<BuildingRecord | null>(null);
  const [floorNumber, setFloorNumber] = useState(1);
  const [floorLabel, setFloorLabel] = useState('Floor 1');

  // Room form (create / edit)
  const [editingRoom, setEditingRoom] = useState<RoomRecord | null>(null);
  const [roomBranchId, setRoomBranchId] = useState('');
  const [roomBuildingId, setRoomBuildingId] = useState('');
  const [roomFloorId, setRoomFloorId] = useState('');
  const [roomCategoryId, setRoomCategoryId] = useState('');
  const [roomNumber, setRoomNumber] = useState('');
  const [roomCapacity, setRoomCapacity] = useState(2);
  const [roomRentOverride, setRoomRentOverride] = useState('');
  const [roomAutoBeds, setRoomAutoBeds] = useState(true);
  const [roomStatus, setRoomStatus] = useState<RoomRecord['status']>('active');
  const [roomNotes, setRoomNotes] = useState('');

  // Add Bed form
  const [targetRoom, setTargetRoom] = useState<RoomRecord | null>(null);
  const [bedCode, setBedCode] = useState('');
  const [bedRentOverride, setBedRentOverride] = useState('');

  // Bed Allocation / Release state
  const [targetBed, setTargetBed] = useState<{
    bedId: string;
    bedCode: string;
    roomNumber: string;
    buildingName: string;
    branchId: string;
    branchName: string;
    effectiveMonthlyRent: string;
    currency: string;
    occupantName?: string | null;
  } | null>(null);
  const [selectedResidentId, setSelectedResidentId] = useState('');
  const [releaseReason, setReleaseReason] = useState('Checkout / room transfer');
  const [releaseNextStatus, setReleaseNextStatus] = useState<'available' | 'maintenance'>(
    'available'
  );

  const canManage =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'property:manage');
  const canAllocate =
    Boolean(activeOrg && effectiveRole) && roleHasCapability(effectiveRole!, 'bed:allocate');

  const closeDrawer = () => {
    setDrawer(null);
    setErrorMsg(null);
  };

  const filteredBuildings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return buildings.filter((b) => {
      if (branchFilter !== 'all' && b.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        b.name.toLowerCase().includes(q) ||
        b.code.toLowerCase().includes(q) ||
        b.branchName.toLowerCase().includes(q)
      );
    });
  }, [buildings, branchFilter, search]);

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rooms.filter((r) => {
      if (branchFilter !== 'all' && r.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        r.roomNumber.toLowerCase().includes(q) ||
        r.buildingName.toLowerCase().includes(q) ||
        r.categoryName.toLowerCase().includes(q) ||
        r.beds.some((b) => (b.occupantName || '').toLowerCase().includes(q))
      );
    });
  }, [rooms, branchFilter, search]);

  const filteredAvailableBeds = useMemo(() => {
    const list = availability?.availableBeds ?? [];
    const q = search.trim().toLowerCase();
    return list.filter((item) => {
      if (branchFilter !== 'all' && item.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        item.roomNumber.toLowerCase().includes(q) ||
        item.bedCode.toLowerCase().includes(q) ||
        item.buildingName.toLowerCase().includes(q) ||
        item.categoryName.toLowerCase().includes(q)
      );
    });
  }, [availability, branchFilter, search]);

  // Eligible residents for targetBed (must be active Resident assigned to the exact same branch)
  const eligibleResidents = useMemo(() => {
    if (!targetBed) return [];
    const occupiedUserIds = new Set(
      rooms.flatMap((r) =>
        r.beds
          .filter((b) => b.status === 'occupied' && b.currentOccupantUserId)
          .map((b) => b.currentOccupantUserId!)
      )
    );
    return memberships.filter(
      (m) =>
        m.role === 'resident' &&
        m.status === 'active' &&
        m.isActive &&
        m.branches.some((b) => b.id === targetBed.branchId) &&
        !occupiedUserIds.has(m.userId)
    );
  }, [targetBed, memberships, rooms]);

  const buildingsForSelectedRoomBranch = useMemo(
    () => buildings.filter((b) => b.branchId === roomBranchId),
    [buildings, roomBranchId]
  );

  const floorsForSelectedRoomBuilding = useMemo(
    () => buildings.find((b) => b.id === roomBuildingId)?.floors ?? [],
    [buildings, roomBuildingId]
  );

  const openCategoryDrawer = () => {
    setErrorMsg(null);
    setCatBranchId('');
    setCatName('');
    setCatCode('');
    setCatCapacity(2);
    setCatRent('12000.00');
    setCatDeposit('5000.00');
    setCatAdmissionFee('1500.00');
    setCatCurrency('NPR');
    setCatAmenities('Wi-Fi, Study Desk, Wardrobe');
    setDrawer('category');
  };

  const openBuildingDrawer = () => {
    setErrorMsg(null);
    setBldgBranchId(branches[0]?.id || '');
    setBldgName('');
    setBldgCode('');
    setBldgGender('mixed');
    setBldgFloors(3);
    setBldgAutoFloors(true);
    setDrawer('building');
  };

  const openRoomDrawer = () => {
    setErrorMsg(null);
    const defaultBranch = branches[0]?.id || '';
    const defaultBldg = buildings.find((b) => b.branchId === defaultBranch) || buildings[0];
    const defaultFloor = defaultBldg?.floors[0];
    const defaultCat = categories[0];

    setRoomBranchId(defaultBldg?.branchId || defaultBranch);
    setRoomBuildingId(defaultBldg?.id || '');
    setRoomFloorId(defaultFloor?.id || '');
    setRoomCategoryId(defaultCat?.id || '');
    setRoomCapacity(defaultCat?.defaultCapacity || 2);
    setRoomNumber('');
    setRoomRentOverride('');
    setRoomAutoBeds(true);
    setDrawer('room');
  };

  const openEditCategoryDrawer = (cat: AccommodationCategoryRecord) => {
    setErrorMsg(null);
    setEditingCategory(cat);
    setCatName(cat.name);
    setCatCapacity(cat.defaultCapacity);
    setCatRent(cat.monthlyRent);
    setCatDeposit(cat.securityDeposit);
    setCatAdmissionFee(cat.admissionFee);
    setCatAmenities(cat.amenities.join(', '));
    setCatIsActive(cat.isActive);
    setDrawer('edit_category');
  };

  const openEditBuildingDrawer = (b: BuildingRecord) => {
    setErrorMsg(null);
    setEditingBuilding(b);
    setBldgName(b.name);
    setBldgGender(b.genderPolicy);
    setBldgStatus(b.status);
    setBldgAddressNotes(b.addressNotes ?? '');
    setDrawer('edit_building');
  };

  const openEditRoomDrawer = (room: RoomRecord) => {
    setErrorMsg(null);
    setEditingRoom(room);
    setRoomCapacity(room.capacity);
    setRoomRentOverride(room.monthlyRentOverride ?? '');
    setRoomStatus(room.status);
    setRoomNotes(room.notes ?? '');
    setDrawer('edit_room');
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/categories`, {
        method: 'POST',
        body: {
          branchId: catBranchId || null,
          name: catName,
          code: catCode.trim().toUpperCase(),
          defaultCapacity: Number(catCapacity),
          monthlyRent: catRent,
          securityDeposit: catDeposit,
          admissionFee: catAdmissionFee,
          currency: catCurrency.trim().toUpperCase() || 'NPR',
          amenities: catAmenities
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to create category.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingCategory) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/categories/${editingCategory.id}`, {
        method: 'PATCH',
        body: {
          name: catName,
          defaultCapacity: Number(catCapacity),
          monthlyRent: catRent.trim(),
          securityDeposit: catDeposit.trim(),
          admissionFee: catAdmissionFee.trim(),
          amenities: catAmenities
            .split(',')
            .map((a) => a.trim())
            .filter(Boolean),
          isActive: catIsActive,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update category.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/buildings`, {
        method: 'POST',
        body: {
          branchId: bldgBranchId,
          name: bldgName,
          code: bldgCode.trim().toUpperCase(),
          genderPolicy: bldgGender,
          totalFloors: Number(bldgFloors),
          autoCreateFloors: bldgAutoFloors,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to create building.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateBuilding = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingBuilding) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/buildings/${editingBuilding.id}`, {
        method: 'PATCH',
        body: {
          name: bldgName,
          genderPolicy: bldgGender,
          status: bldgStatus,
          addressNotes: bldgAddressNotes.trim() ? bldgAddressNotes.trim() : null,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update building.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBuilding) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/buildings/${targetBuilding.id}/floors`, {
        method: 'POST',
        body: {
          floorNumber: Number(floorNumber),
          label: floorLabel,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to add floor.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/rooms`, {
        method: 'POST',
        body: {
          branchId: roomBranchId,
          buildingId: roomBuildingId,
          floorId: roomFloorId,
          categoryId: roomCategoryId,
          roomNumber,
          capacity: Number(roomCapacity),
          monthlyRentOverride: roomRentOverride.trim() ? roomRentOverride.trim() : null,
          autoGenerateBeds: roomAutoBeds,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to create room.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRoom) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/rooms/${editingRoom.id}`, {
        method: 'PATCH',
        body: {
          capacity: Number(roomCapacity),
          monthlyRentOverride: roomRentOverride.trim() ? roomRentOverride.trim() : null,
          status: roomStatus,
          notes: roomNotes.trim() ? roomNotes.trim() : null,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update room.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetRoom) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/rooms/${targetRoom.id}/beds`, {
        method: 'POST',
        body: {
          bedCode: bedCode.trim().toUpperCase(),
          monthlyRentOverride: bedRentOverride.trim() ? bedRentOverride.trim() : null,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to add bed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAllocateBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBed || !selectedResidentId) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/beds/${targetBed.bedId}/allocate`, {
        method: 'POST',
        body: { residentUserId: selectedResidentId },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Bed allocation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReleaseBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetBed) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await apiRequest(`/beds/${targetBed.bedId}/release`, {
        method: 'POST',
        body: {
          reason: releaseReason,
          nextStatus: releaseNextStatus,
        },
      });
      await onRefresh();
      closeDrawer();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to release bed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleBedMaintenance = async (bed: BedRecord) => {
    setErrorMsg(null);
    const nextStatus = bed.status === 'maintenance' ? 'available' : 'maintenance';
    try {
      await apiRequest(`/beds/${bed.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      await onRefresh();
    } catch (error) {
      setErrorMsg(error instanceof ApiError ? error.message : 'Unable to update bed status.');
    }
  };

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-base font-medium text-slate-900">Select an organization first</p>
        <p className="mt-1 text-sm text-slate-500">
          Hostel buildings, floors, rooms, beds, and pricing categories are scoped strictly to an
          active organization.
        </p>
      </div>
    );
  }

  const summary = availability?.summary ?? {
    totalBeds: 0,
    available: 0,
    occupied: 0,
    reserved: 0,
    maintenance: 0,
    outOfService: 0,
    occupancyRatePct: '0.0',
  };

  return (
    <div className="space-y-6">
      {/* Real-Time Capacity & Availability Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
        {[
          { label: 'Total Beds', value: summary.totalBeds, tone: 'text-slate-900' },
          { label: 'Available', value: summary.available, tone: 'text-emerald-700' },
          { label: 'Occupied', value: summary.occupied, tone: 'text-teal-800' },
          {
            label: 'Maint. / Reserved',
            value: summary.maintenance + summary.reserved + summary.outOfService,
            tone: 'text-amber-700',
          },
          {
            label: 'Occupancy Rate',
            value: `${summary.occupancyRatePct}%`,
            tone: 'text-slate-900',
          },
        ].map((stat) => (
          <div key={stat.label} className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs font-medium text-slate-500">{stat.label}</p>
            <p
              className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${stat.tone}`}
            >
              {loading ? '—' : stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Sub-Navigation & Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit overflow-x-auto max-w-full">
          {(
            [
              ['availability', 'Bed Availability'],
              ['rooms', `Rooms & Beds (${rooms.length})`],
              ['buildings', `Buildings & Floors (${buildings.length})`],
              ['categories', `Categories & Pricing (${categories.length})`],
            ] as Array<[HostelTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {subTab !== 'categories' && (
            <>
              <select
                value={branchFilter}
                onChange={(e) => setBranchFilter(e.target.value)}
                aria-label="Filter by branch"
                className="h-10 px-3 rounded-lg bg-white border border-slate-300 text-xs font-medium text-slate-700 focus:outline-none focus:border-teal-600"
              >
                <option value="all">All Authorized Branches</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>

              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter rooms, beds, buildings..."
                  className="w-full h-10 pl-8 pr-3 rounded-lg bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600"
                />
              </div>
            </>
          )}

          {canManage && subTab === 'categories' && (
            <button
              type="button"
              onClick={openCategoryDrawer}
              className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New Category</span>
            </button>
          )}
          {canManage && subTab === 'buildings' && (
            <button
              type="button"
              onClick={openBuildingDrawer}
              className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Building</span>
            </button>
          )}
          {canManage && (subTab === 'rooms' || subTab === 'availability') && (
            <button
              type="button"
              onClick={openRoomDrawer}
              disabled={buildings.length === 0 || categories.length === 0}
              title={
                buildings.length === 0 || categories.length === 0
                  ? 'Create a pricing category and building first'
                  : 'Create room'
              }
              className="h-10 px-4 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add Room</span>
            </button>
          )}
        </div>
      </div>

      {errorMsg && !drawer && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {/* TAB 1: BED AVAILABILITY & TRANSACTION-SAFE ALLOCATION */}
      {subTab === 'availability' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Available Beds Ready for Allocation
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Every allocation acquires a PostgreSQL row lock and unique active-bed constraint to
                prevent concurrent double booking.
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {filteredAvailableBeds.length} open
            </span>
          </div>

          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filteredAvailableBeds.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">No available beds yet</p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Set up your hostel hierarchy in order: create an Accommodation Category, add a
                Building with Floors, then create Rooms to generate allocatable beds.
              </p>
              {canManage && (
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  {categories.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSubTab('categories');
                        openCategoryDrawer();
                      }}
                      className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                    >
                      1. Create Pricing Category
                    </button>
                  ) : buildings.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => {
                        setSubTab('buildings');
                        openBuildingDrawer();
                      }}
                      className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                    >
                      2. Add First Building
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={openRoomDrawer}
                      className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                    >
                      3. Add Room & Beds
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Room & Bed</th>
                    <th className="py-3 px-4">Location Hierarchy</th>
                    <th className="py-3 px-4">Category & Policy</th>
                    <th className="py-3 px-4 text-right">Monthly Rent</th>
                    <th className="py-3 px-6 text-right">Allocation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredAvailableBeds.map((item) => (
                    <tr key={item.bedId} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-6 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                        Room {item.roomNumber} · {item.bedCode}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        {item.branchName} · {item.buildingName} ({item.buildingCode}) ·{' '}
                        {item.floorLabel}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {item.categoryName} · {formatGenderPolicy(item.genderPolicy)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-900 tabular-nums whitespace-nowrap">
                        {formatMoney(item.effectiveMonthlyRent, item.currency)}
                      </td>
                      <td className="py-3.5 px-6 text-right whitespace-nowrap">
                        {canAllocate ? (
                          <button
                            type="button"
                            onClick={() => {
                              setErrorMsg(null);
                              setSelectedResidentId('');
                              setTargetBed(item);
                              setDrawer('allocate');
                            }}
                            className="inline-flex items-center gap-1.5 text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            <span>Allocate Bed</span>
                          </button>
                        ) : (
                          <span className="text-xs text-emerald-700 font-medium">Available</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ROOMS & BEDS */}
      {subTab === 'rooms' && (
        <div className="space-y-4">
          {loading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-12 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filteredRooms.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
              <p className="text-base font-medium text-slate-900">No rooms configured</p>
              <p className="mt-1 text-sm text-slate-500">
                Create a room linked to a building floor and accommodation category to manage beds.
              </p>
            </div>
          ) : (
            filteredRooms.map((room) => (
              <div
                key={room.id}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden"
              >
                <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/50">
                  <div>
                    <div className="flex flex-wrap items-center gap-x-2.5 text-sm">
                      <span className="font-semibold text-slate-900 font-mono">
                        Room {room.roomNumber}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-700">{room.categoryName}</span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-xs text-slate-800 tabular-nums">
                        {formatMoney(room.effectiveMonthlyRent, room.currency)}/mo
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500">
                      {room.branchName} · {room.buildingName} ({room.buildingCode}) ·{' '}
                      {room.floorLabel} · Capacity{' '}
                      <span className="font-mono tabular-nums">
                        {room.bedCount}/{room.capacity}
                      </span>{' '}
                      beds ({room.availableBeds} available)
                      {room.status !== 'active' && (
                        <span className="text-amber-700 font-medium capitalize">
                          {' '}
                          · {room.status}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {canManage && room.bedCount < room.capacity && (
                      <button
                        type="button"
                        onClick={() => {
                          setErrorMsg(null);
                          setTargetRoom(room);
                          setBedCode(`B${room.bedCount + 1}`);
                          setBedRentOverride('');
                          setDrawer('bed');
                        }}
                        className="text-xs font-medium text-teal-700 hover:text-teal-900 whitespace-nowrap cursor-pointer"
                      >
                        + Add Bed
                      </button>
                    )}
                    {canManage && (
                      <button
                        type="button"
                        onClick={() => openEditRoomDrawer(room)}
                        className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit Room</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                        <th className="py-2.5 px-6">Bed Code</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Current Occupant</th>
                        <th className="py-2.5 px-4 text-right">Effective Rent</th>
                        <th className="py-2.5 px-6 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {room.beds.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-4 px-6 text-xs text-slate-500">
                            No beds registered in this room yet.
                          </td>
                        </tr>
                      ) : (
                        room.beds.map((bed) => (
                          <tr key={bed.id} className="hover:bg-slate-50/70">
                            <td className="py-3 px-6 font-mono text-xs font-medium text-slate-900">
                              <span className="inline-flex items-center gap-2">
                                <BedDouble className="w-3.5 h-3.5 text-slate-400" />
                                {bed.bedCode}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs font-medium whitespace-nowrap">
                              <span
                                className={
                                  bed.status === 'available'
                                    ? 'text-emerald-700'
                                    : bed.status === 'occupied'
                                      ? 'text-teal-800'
                                      : bed.status === 'maintenance'
                                        ? 'text-amber-700'
                                        : 'text-slate-600'
                                }
                              >
                                {bed.status.replace(/_/g, ' ')}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-600">
                              {bed.occupantName ? (
                                <span>
                                  {bed.occupantName}
                                  {bed.occupantEmail && (
                                    <span className="text-slate-400 font-mono">
                                      {' '}
                                      · {bed.occupantEmail}
                                    </span>
                                  )}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 tabular-nums whitespace-nowrap">
                              {formatMoney(bed.effectiveMonthlyRent, room.currency)}
                            </td>
                            <td className="py-3 px-6 text-right whitespace-nowrap space-x-3">
                              {canAllocate && bed.status === 'available' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setErrorMsg(null);
                                    setSelectedResidentId('');
                                    setTargetBed({
                                      bedId: bed.id,
                                      bedCode: bed.bedCode,
                                      roomNumber: room.roomNumber,
                                      buildingName: room.buildingName,
                                      branchId: room.branchId,
                                      branchName: room.branchName,
                                      effectiveMonthlyRent: bed.effectiveMonthlyRent,
                                      currency: room.currency,
                                    });
                                    setDrawer('allocate');
                                  }}
                                  className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                                >
                                  Allocate
                                </button>
                              )}
                              {canAllocate && bed.status === 'occupied' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setErrorMsg(null);
                                    setReleaseReason('Checkout / reassignment');
                                    setReleaseNextStatus('available');
                                    setTargetBed({
                                      bedId: bed.id,
                                      bedCode: bed.bedCode,
                                      roomNumber: room.roomNumber,
                                      buildingName: room.buildingName,
                                      branchId: room.branchId,
                                      branchName: room.branchName,
                                      effectiveMonthlyRent: bed.effectiveMonthlyRent,
                                      currency: room.currency,
                                      occupantName: bed.occupantName,
                                    });
                                    setDrawer('release');
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-medium text-rose-700 hover:text-rose-900 cursor-pointer"
                                >
                                  <DoorOpen className="w-3.5 h-3.5" />
                                  <span>Release</span>
                                </button>
                              )}
                              {canManage && bed.status !== 'occupied' && (
                                <button
                                  type="button"
                                  onClick={() => handleToggleBedMaintenance(bed)}
                                  className="text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                                >
                                  {bed.status === 'maintenance' ? 'Mark Available' : 'Maintenance'}
                                </button>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: BUILDINGS & FLOORS */}
      {subTab === 'buildings' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : filteredBuildings.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">No buildings registered</p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Add hostel buildings under your active branches and automatically generate floor
                levels.
              </p>
              {canManage && branches.length > 0 && (
                <button
                  type="button"
                  onClick={openBuildingDrawer}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  Add First Building
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Building & Branch</th>
                    <th className="py-3 px-4">Gender Policy</th>
                    <th className="py-3 px-4">Configured Floors</th>
                    <th className="py-3 px-4 text-right">Rooms</th>
                    <th className="py-3 px-4 text-right">Beds (Avail / Total)</th>
                    <th className="py-3 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredBuildings.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-slate-900">
                          {b.name}{' '}
                          <span className="font-mono text-xs text-slate-500">({b.code})</span>
                        </div>
                        <div className="text-xs text-slate-500 mt-0.5">
                          {b.branchName} · Status:{' '}
                          <span className="capitalize">{b.status}</span>
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {formatGenderPolicy(b.genderPolicy)}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        {b.floors.length > 0
                          ? b.floors.map((f) => f.label).join(' · ')
                          : 'No floors'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                        {b.roomCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                        {b.availableBeds} / {b.totalBeds}
                      </td>
                      <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                        {canManage && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setErrorMsg(null);
                                const nextNum =
                                  b.floors.length > 0
                                    ? Math.max(...b.floors.map((f) => f.floorNumber)) + 1
                                    : 0;
                                setTargetBuilding(b);
                                setFloorNumber(nextNum);
                                setFloorLabel(nextNum === 0 ? 'Ground Floor' : `Floor ${nextNum}`);
                                setDrawer('floor');
                              }}
                              className="text-xs font-medium text-teal-700 hover:text-teal-900 cursor-pointer"
                            >
                              + Add Floor
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditBuildingDrawer(b)}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>Edit</span>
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
      )}

      {/* TAB 4: ACCOMMODATION CATEGORIES & DECIMAL PRICING */}
      {subTab === 'categories' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {loading ? (
            <div className="p-6 space-y-3">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
              ))}
            </div>
          ) : categories.length === 0 ? (
            <div className="p-12 text-center">
              <p className="text-base font-medium text-slate-900">
                No accommodation categories defined
              </p>
              <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
                Configure room categories (e.g. Single Deluxe, 2-Sharing Standard, 4-Bed Dorm) with
                exact Decimal monthly rent, security deposit, and admission fees.
              </p>
              {canManage && (
                <button
                  type="button"
                  onClick={openCategoryDrawer}
                  className="mt-5 px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                >
                  Create First Category
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Category</th>
                    <th className="py-3 px-4">Scope</th>
                    <th className="py-3 px-4 text-right">Default Beds</th>
                    <th className="py-3 px-4 text-right">Monthly Rent</th>
                    <th className="py-3 px-4 text-right">Security Deposit</th>
                    <th className="py-3 px-4 text-right">Admission Fee</th>
                    {canManage && <th className="py-3 px-6 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {categories.map((cat) => (
                    <tr key={cat.id} className="hover:bg-slate-50/70">
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-slate-900">
                          {cat.name}{' '}
                          <span className="font-mono text-xs text-slate-500">({cat.code})</span>
                          {!cat.isActive && (
                            <span className="ml-2 text-xs font-normal text-amber-700">
                              Inactive
                            </span>
                          )}
                        </div>
                        {cat.amenities.length > 0 && (
                          <div className="text-xs text-slate-500 mt-0.5">
                            {cat.amenities.join(' · ')}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600">
                        {cat.branchName || 'Organization-wide'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-800">
                        {cat.defaultCapacity}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-900 font-medium whitespace-nowrap">
                        {formatMoney(cat.monthlyRent, cat.currency)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {formatMoney(cat.securityDeposit, cat.currency)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {formatMoney(cat.admissionFee, cat.currency)}
                      </td>
                      {canManage && (
                        <td className="py-3.5 px-6 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => openEditCategoryDrawer(cat)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>Edit</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SLIDE-OVER DRAWERS */}
      {drawer && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {drawer === 'category' && 'Create Accommodation Category'}
                {drawer === 'edit_category' && `Edit Category (${editingCategory?.code})`}
                {drawer === 'building' && 'Add Hostel Building'}
                {drawer === 'edit_building' && `Edit Building (${editingBuilding?.code})`}
                {drawer === 'floor' && `Add Floor to ${targetBuilding?.name}`}
                {drawer === 'room' && 'Create Hostel Room'}
                {drawer === 'edit_room' && `Edit Room ${editingRoom?.roomNumber}`}
                {drawer === 'bed' && `Add Bed to Room ${targetRoom?.roomNumber}`}
                {drawer === 'allocate' &&
                  `Allocate Room ${targetBed?.roomNumber} · ${targetBed?.bedCode}`}
                {drawer === 'release' &&
                  `Release Room ${targetBed?.roomNumber} · ${targetBed?.bedCode}`}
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

            {drawer === 'category' && (
              <form
                onSubmit={handleCreateCategory}
                className="flex-1 overflow-y-auto p-6 space-y-4"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Category Name
                  </label>
                  <input
                    type="text"
                    required
                    value={catName}
                    onChange={(e) => setCatName(e.target.value)}
                    placeholder="2-Sharing Standard Room"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Category Code
                    </label>
                    <input
                      type="text"
                      required
                      value={catCode}
                      onChange={(e) => setCatCode(e.target.value.toUpperCase())}
                      placeholder="STD-2B"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Default Beds
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={24}
                      required
                      value={catCapacity}
                      onChange={(e) => setCatCapacity(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Currency
                    </label>
                    <input
                      type="text"
                      required
                      minLength={3}
                      maxLength={6}
                      placeholder="NPR"
                      value={catCurrency}
                      onChange={(e) => setCatCurrency(e.target.value.toUpperCase())}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Branch Scope
                    </label>
                    <select
                      value={catBranchId}
                      onChange={(e) => setCatBranchId(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs focus:outline-none focus:border-teal-600"
                    >
                      <option value="">All Branches</option>
                      {branches.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Monthly Rent
                    </label>
                    <input
                      type="text"
                      required
                      value={catRent}
                      onChange={(e) => setCatRent(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Deposit
                    </label>
                    <input
                      type="text"
                      required
                      value={catDeposit}
                      onChange={(e) => setCatDeposit(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Admission
                    </label>
                    <input
                      type="text"
                      required
                      value={catAdmissionFee}
                      onChange={(e) => setCatAdmissionFee(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amenities (comma separated)
                  </label>
                  <input
                    type="text"
                    value={catAmenities}
                    onChange={(e) => setCatAmenities(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Saving...' : 'Create Category'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'building' && (
              <form
                onSubmit={handleCreateBuilding}
                className="flex-1 overflow-y-auto p-6 space-y-4"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    required
                    value={bldgBranchId}
                    onChange={(e) => setBldgBranchId(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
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
                    Building Name
                  </label>
                  <input
                    type="text"
                    required
                    value={bldgName}
                    onChange={(e) => setBldgName(e.target.value)}
                    placeholder="North Academic Block"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Building Code
                    </label>
                    <input
                      type="text"
                      required
                      value={bldgCode}
                      onChange={(e) => setBldgCode(e.target.value.toUpperCase())}
                      placeholder="BLK-A"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Total Floors
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={30}
                      required
                      value={bldgFloors}
                      onChange={(e) => setBldgFloors(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Occupancy Gender Policy
                  </label>
                  <select
                    value={bldgGender}
                    onChange={(e) =>
                      setBldgGender(e.target.value as BuildingRecord['genderPolicy'])
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                  >
                    <option value="mixed">Mixed</option>
                    <option value="male_only">Male Only</option>
                    <option value="female_only">Female Only</option>
                  </select>
                </div>
                <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={bldgAutoFloors}
                    onChange={(e) => setBldgAutoFloors(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <span>Automatically create Ground through Floor {Math.max(0, bldgFloors - 1)}</span>
                </label>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Saving...' : 'Create Building'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'floor' && (
              <form onSubmit={handleCreateFloor} className="flex-1 overflow-y-auto p-6 space-y-4">
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Floor Number
                  </label>
                  <input
                    type="number"
                    required
                    value={floorNumber}
                    onChange={(e) => setFloorNumber(Number(e.target.value))}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Display Label
                  </label>
                  <input
                    type="text"
                    required
                    value={floorLabel}
                    onChange={(e) => setFloorLabel(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Adding...' : 'Add Floor'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'room' && (
              <form onSubmit={handleCreateRoom} className="flex-1 overflow-y-auto p-6 space-y-4">
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                  <select
                    required
                    value={roomBranchId}
                    onChange={(e) => {
                      const nextBranch = e.target.value;
                      setRoomBranchId(nextBranch);
                      const firstB = buildings.find((b) => b.branchId === nextBranch);
                      setRoomBuildingId(firstB?.id || '');
                      setRoomFloorId(firstB?.floors[0]?.id || '');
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
                      Building
                    </label>
                    <select
                      required
                      value={roomBuildingId}
                      onChange={(e) => {
                        const nextBldg = e.target.value;
                        setRoomBuildingId(nextBldg);
                        const match = buildings.find((b) => b.id === nextBldg);
                        setRoomFloorId(match?.floors[0]?.id || '');
                      }}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      {buildingsForSelectedRoomBranch.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Floor</label>
                    <select
                      required
                      value={roomFloorId}
                      onChange={(e) => setRoomFloorId(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      {floorsForSelectedRoomBuilding.map((fl) => (
                        <option key={fl.id} value={fl.id}>
                          {fl.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Accommodation Category
                  </label>
                  <select
                    required
                    value={roomCategoryId}
                    onChange={(e) => {
                      const nextCatId = e.target.value;
                      setRoomCategoryId(nextCatId);
                      const cat = categories.find((c) => c.id === nextCatId);
                      if (cat) setRoomCapacity(cat.defaultCapacity);
                    }}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({formatMoney(c.monthlyRent, c.currency)})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Room Number
                    </label>
                    <input
                      type="text"
                      required
                      value={roomNumber}
                      onChange={(e) => setRoomNumber(e.target.value)}
                      placeholder="101"
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Bed Capacity
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={24}
                      required
                      value={roomCapacity}
                      onChange={(e) => setRoomCapacity(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Monthly Rent Override (optional, leave blank to inherit category)
                  </label>
                  <input
                    type="text"
                    value={roomRentOverride}
                    onChange={(e) => setRoomRentOverride(e.target.value)}
                    placeholder="e.g. 13500.00"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
                <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={roomAutoBeds}
                    onChange={(e) => setRoomAutoBeds(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700"
                  />
                  <span>Automatically generate beds B1 through B{roomCapacity}</span>
                </label>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Creating...' : 'Create Room'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'bed' && (
              <form onSubmit={handleAddBed} className="flex-1 overflow-y-auto p-6 space-y-4">
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Bed Code</label>
                  <input
                    type="text"
                    required
                    value={bedCode}
                    onChange={(e) => setBedCode(e.target.value.toUpperCase())}
                    placeholder="B3"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Bed Rent Override (optional)
                  </label>
                  <input
                    type="text"
                    value={bedRentOverride}
                    onChange={(e) => setBedRentOverride(e.target.value)}
                    placeholder="e.g. 12500.00"
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs"
                  />
                </div>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Adding...' : 'Add Bed'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'allocate' && targetBed && (
              <form
                onSubmit={handleAllocateBed}
                className="flex-1 overflow-y-auto p-6 space-y-5"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-xs">
                  <p className="font-semibold text-slate-900">
                    {targetBed.branchName} · {targetBed.buildingName}
                  </p>
                  <p className="font-mono text-slate-700">
                    Room {targetBed.roomNumber} · Bed {targetBed.bedCode} ·{' '}
                    {formatMoney(targetBed.effectiveMonthlyRent, targetBed.currency)}/mo
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Select Eligible Branch Resident
                  </label>
                  {eligibleResidents.length === 0 ? (
                    <p className="text-xs text-amber-700 leading-relaxed">
                      No unallocated active Residents are currently assigned to{' '}
                      <strong>{targetBed.branchName}</strong>. Assign a user the{' '}
                      <strong>Resident</strong> role scoped to this branch under Users & RBAC first.
                    </p>
                  ) : (
                    <select
                      required
                      value={selectedResidentId}
                      onChange={(e) => setSelectedResidentId(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm focus:outline-none focus:border-teal-600"
                    >
                      <option value="">Choose a resident...</option>
                      {eligibleResidents.map((r) => (
                        <option key={r.userId} value={r.userId}>
                          {r.fullName} ({r.email})
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !selectedResidentId}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Allocating...' : 'Confirm Allocation'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'release' && targetBed && (
              <form
                onSubmit={handleReleaseBed}
                className="flex-1 overflow-y-auto p-6 space-y-5"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-1 text-xs">
                  <p className="font-semibold text-slate-900">
                    Occupant: {targetBed.occupantName || 'Assigned Resident'}
                  </p>
                  <p className="font-mono text-slate-600">
                    Room {targetBed.roomNumber} · Bed {targetBed.bedCode}
                  </p>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Release Reason
                  </label>
                  <input
                    type="text"
                    required
                    value={releaseReason}
                    onChange={(e) => setReleaseReason(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Post-Release Bed Status
                  </label>
                  <select
                    value={releaseNextStatus}
                    onChange={(e) =>
                      setReleaseNextStatus(e.target.value as 'available' | 'maintenance')
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                  >
                    <option value="available">Available immediately</option>
                    <option value="maintenance">Send to maintenance / cleaning</option>
                  </select>
                </div>

                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Releasing...' : 'Release Bed'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'edit_category' && editingCategory && (
              <form
                onSubmit={handleUpdateCategory}
                className="flex-1 overflow-y-auto p-6 space-y-4"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex items-center justify-between">
                  <span>
                    Scope: {editingCategory.branchName || 'Organization-wide'} · Currency:{' '}
                    <span className="font-mono font-medium text-slate-800">
                      {editingCategory.currency}
                    </span>
                  </span>
                  <span className="font-mono text-slate-700">{editingCategory.code}</span>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Category Name
                    </label>
                    <input
                      type="text"
                      required
                      value={catName}
                      onChange={(e) => setCatName(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Default Beds
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={24}
                      required
                      value={catCapacity}
                      onChange={(e) => setCatCapacity(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Monthly Rent
                    </label>
                    <input
                      type="text"
                      required
                      value={catRent}
                      onChange={(e) => setCatRent(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Deposit
                    </label>
                    <input
                      type="text"
                      required
                      value={catDeposit}
                      onChange={(e) => setCatDeposit(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Admission
                    </label>
                    <input
                      type="text"
                      required
                      value={catAdmissionFee}
                      onChange={(e) => setCatAdmissionFee(e.target.value)}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-xs focus:outline-none focus:border-teal-600"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Amenities (comma separated)
                  </label>
                  <input
                    type="text"
                    value={catAmenities}
                    onChange={(e) => setCatAmenities(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={catIsActive}
                    onChange={(e) => setCatIsActive(e.target.checked)}
                    className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                  />
                  <span>Category active for new rooms & admissions</span>
                </label>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'edit_building' && editingBuilding && (
              <form
                onSubmit={handleUpdateBuilding}
                className="flex-1 overflow-y-auto p-6 space-y-4"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                  Branch: <span className="font-medium text-slate-900">{editingBuilding.branchName}</span> · Code:{' '}
                  <span className="font-mono text-slate-800">{editingBuilding.code}</span>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Building Name
                  </label>
                  <input
                    type="text"
                    required
                    value={bldgName}
                    onChange={(e) => setBldgName(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Gender Policy
                    </label>
                    <select
                      value={bldgGender}
                      onChange={(e) =>
                        setBldgGender(e.target.value as BuildingRecord['genderPolicy'])
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      <option value="mixed">Mixed</option>
                      <option value="male_only">Male Only</option>
                      <option value="female_only">Female Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Operational Status
                    </label>
                    <select
                      value={bldgStatus}
                      onChange={(e) =>
                        setBldgStatus(e.target.value as BuildingRecord['status'])
                      }
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      <option value="active">Active</option>
                      <option value="maintenance">Maintenance</option>
                      <option value="archived">Archived</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Address / Wing Notes (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={bldgAddressNotes}
                    onChange={(e) => setBldgAddressNotes(e.target.value)}
                    placeholder="Optional gate wing or block directions..."
                    className="w-full p-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            )}

            {drawer === 'edit_room' && editingRoom && (
              <form
                onSubmit={handleUpdateRoom}
                className="flex-1 overflow-y-auto p-6 space-y-4"
              >
                {errorMsg && (
                  <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                    {errorMsg}
                  </div>
                )}
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 space-y-0.5">
                  <div className="font-medium text-slate-900">
                    {editingRoom.buildingName} · {editingRoom.floorLabel} · Room{' '}
                    <span className="font-mono">{editingRoom.roomNumber}</span>
                  </div>
                  <div>
                    Category: {editingRoom.categoryName} · Registered Beds:{' '}
                    <span className="font-mono tabular-nums">{editingRoom.bedCount}</span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Room Capacity
                    </label>
                    <input
                      type="number"
                      min={Math.max(1, editingRoom.bedCount)}
                      max={24}
                      required
                      value={roomCapacity}
                      onChange={(e) => setRoomCapacity(Number(e.target.value))}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm focus:outline-none focus:border-teal-600"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Room Status
                    </label>
                    <select
                      value={roomStatus}
                      onChange={(e) => setRoomStatus(e.target.value as RoomRecord['status'])}
                      className="w-full h-10 px-3 rounded-lg border border-slate-300 bg-white text-sm"
                    >
                      <option value="active">Active</option>
                      <option value="maintenance">Maintenance</option>
                      <option value="inactive">Inactive</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Monthly Rent Override (leave blank to use {editingRoom.categoryRent})
                  </label>
                  <input
                    type="text"
                    value={roomRentOverride}
                    onChange={(e) => setRoomRentOverride(e.target.value)}
                    placeholder={`Category default: ${editingRoom.categoryRent}`}
                    className="w-full h-10 px-3 rounded-lg border border-slate-300 font-mono text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Room Notes (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={roomNotes}
                    onChange={(e) => setRoomNotes(e.target.value)}
                    placeholder="Balcony facing, AC unit notes, etc."
                    className="w-full p-3 rounded-lg border border-slate-300 text-sm focus:outline-none focus:border-teal-600"
                  />
                </div>
                <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={closeDrawer}
                    className="px-4 py-2 rounded-lg border border-slate-300 text-sm text-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-sm font-medium cursor-pointer"
                  >
                    {submitting ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
