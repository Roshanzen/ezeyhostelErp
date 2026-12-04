import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarDays,
  CheckCircle2,
  Clock,
  PackageCheck,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import {
  apiRequest,
  ApiError,
  type BranchRecord,
  type DietaryType,
  type KitchenStockItemRecord,
  type KitchenStockMovementRecord,
  type MealHeadcountResponse,
  type MealMenuPlanRecord,
  type MealOptOutRecord,
  type MealScheduleRecord,
  type MealType,
  type OrganizationRecord,
  type ResidentDietaryRecord,
} from '../lib/api.ts';
import { roleHasCapability, type EffectiveRole } from '../shared/rbac.ts';

interface KitchenSectionProps {
  activeOrg: OrganizationRecord | null;
  branches: BranchRecord[];
  mealSchedules: MealScheduleRecord[];
  mealMenus: MealMenuPlanRecord[];
  dietaryPreferences: ResidentDietaryRecord[];
  initialHeadcounts: MealHeadcountResponse | null;
  initialMealPreferences: MealOptOutRecord[];
  stockItems: KitchenStockItemRecord[];
  stockMovements: KitchenStockMovementRecord[];
  effectiveRole: EffectiveRole | null;
  currentUserId: string;
  loading: boolean;
  onRefresh: () => Promise<void>;
}

type KitchenTab = 'menus' | 'schedules' | 'dietary' | 'stock';

const MEAL_SLOTS: Array<{ value: MealType; label: string; defaultWindow: string }> = [
  { value: 'breakfast', label: 'Breakfast', defaultWindow: '07:00 – 09:00' },
  { value: 'lunch', label: 'Lunch', defaultWindow: '12:00 – 14:00' },
  { value: 'snacks', label: 'Evening Snacks', defaultWindow: '16:30 – 17:30' },
  { value: 'dinner', label: 'Dinner', defaultWindow: '19:30 – 21:30' },
];

const DIETARY_OPTIONS: Array<{ value: DietaryType; label: string }> = [
  { value: 'standard', label: 'Standard (Regular)' },
  { value: 'vegetarian', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'halal', label: 'Halal' },
  { value: 'jain', label: 'Jain (No Onion/Garlic)' },
  { value: 'gluten_free', label: 'Gluten-Free' },
  { value: 'custom', label: 'Custom Medical / Cultural' },
];

const STOCK_CATEGORY_OPTIONS: Array<{
  value: KitchenStockItemRecord['category'];
  label: string;
}> = [
  { value: 'grains_pulses', label: 'Grains, Rice & Pulses' },
  { value: 'vegetables_fruits', label: 'Vegetables & Fruits' },
  { value: 'dairy_eggs', label: 'Dairy & Eggs' },
  { value: 'spices_oil', label: 'Spices & Cooking Oil' },
  { value: 'meat_protein', label: 'Meat & Protein' },
  { value: 'beverages', label: 'Tea, Coffee & Beverages' },
  { value: 'fuel_packaging', label: 'LPG Gas & Packaging' },
  { value: 'other', label: 'Other Kitchen Supplies' },
];

function formatLabel(value: string): string {
  return value
    .split('_')
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function KitchenSection({
  activeOrg,
  branches,
  mealSchedules,
  mealMenus,
  dietaryPreferences,
  initialHeadcounts,
  initialMealPreferences,
  stockItems,
  stockMovements,
  effectiveRole,
  currentUserId,
  loading,
  onRefresh,
}: KitchenSectionProps) {
  const todayIso = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const isResident = effectiveRole === 'resident';
  const canManageMenus = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'kitchen:menu_manage')
  );
  const canReadStock = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'kitchen:stock_read')
  );
  const canManageStock = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'kitchen:stock_manage')
  );
  const canManageDietary = Boolean(
    effectiveRole && roleHasCapability(effectiveRole, 'kitchen:dietary_manage')
  );

  const [tab, setTab] = useState<KitchenTab>('menus');
  const [selectedDate, setSelectedDate] = useState(todayIso);
  const [branchFilter, setBranchFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');

  // Live date-scoped headcount & meal opt-in state synced when date/branchFilter changes
  const [headcounts, setHeadcounts] = useState<MealHeadcountResponse | null>(initialHeadcounts);
  const [mealPrefs, setMealPrefs] = useState<MealOptOutRecord[]>(initialMealPreferences);
  const [loadingDateSlice, setLoadingDateSlice] = useState(false);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Schedule modal
  const [scheduleModalOpen, setScheduleModalOpen] = useState(false);
  const [scheduleBranchId, setScheduleBranchId] = useState('');
  const [scheduleMealType, setScheduleMealType] = useState<MealType>('breakfast');
  const [scheduleStartTime, setScheduleStartTime] = useState('07:30');
  const [scheduleEndTime, setScheduleEndTime] = useState('09:00');
  const [scheduleCutoff, setScheduleCutoff] = useState('60');
  const [scheduleIsActive, setScheduleIsActive] = useState(true);
  const [scheduleNotes, setScheduleNotes] = useState('');

  // Menu modal
  const [menuModalOpen, setMenuModalOpen] = useState(false);
  const [menuBranchId, setMenuBranchId] = useState('');
  const [menuDate, setMenuDate] = useState(todayIso);
  const [menuMealType, setMenuMealType] = useState<MealType>('lunch');
  const [menuTitle, setMenuTitle] = useState('');
  const [menuDescription, setMenuDescription] = useState('');
  const [menuDietaryTags, setMenuDietaryTags] = useState('vegetarian, standard');
  const [menuIsVegetarian, setMenuIsVegetarian] = useState(true);
  const [menuIsSpecial, setMenuIsSpecial] = useState(false);
  const [menuNotes, setMenuNotes] = useState('');

  // Dietary modal (staff editing a resident OR resident editing self)
  const [dietaryModalOpen, setDietaryModalOpen] = useState(false);
  const [dietaryTargetUserId, setDietaryTargetUserId] = useState('');
  const [dietaryTargetName, setDietaryTargetName] = useState('');
  const [dietaryType, setDietaryType] = useState<DietaryType>('standard');
  const [dietaryAllergies, setDietaryAllergies] = useState('');
  const [dietarySpecialNotes, setDietarySpecialNotes] = useState('');
  const [dietaryDefaultOptIn, setDietaryDefaultOptIn] = useState(true);

  // Create Stock Item modal
  const [newStockModalOpen, setNewStockModalOpen] = useState(false);
  const [stockBranchId, setStockBranchId] = useState('');
  const [stockCode, setStockCode] = useState('');
  const [stockName, setStockName] = useState('');
  const [stockCategory, setStockCategory] =
    useState<KitchenStockItemRecord['category']>('grains_pulses');
  const [stockUnit, setStockUnit] = useState('kg');
  const [stockInitialQty, setStockInitialQty] = useState('25.000');
  const [stockReorderLevel, setStockReorderLevel] = useState('5.000');
  const [stockLastCost, setStockLastCost] = useState('0.00');
  const [stockLocation, setStockLocation] = useState('');

  // Manual Stock Movement modal
  const [adjustModalItem, setAdjustModalItem] = useState<KitchenStockItemRecord | null>(null);
  const [movementType, setMovementType] =
    useState<KitchenStockMovementRecord['movementType']>('manual_consumption_out');
  const [movementQty, setMovementQty] = useState('');
  const [movementCost, setMovementCost] = useState('');
  const [movementReason, setMovementReason] = useState('');

  useEffect(() => {
    setHeadcounts(initialHeadcounts);
  }, [initialHeadcounts]);

  useEffect(() => {
    setMealPrefs(initialMealPreferences);
  }, [initialMealPreferences]);

  const reloadDateSlice = async (targetDate: string, targetBranchId: string) => {
    if (!activeOrg) return;
    setLoadingDateSlice(true);
    try {
      const branchQuery = targetBranchId !== 'all' ? `&branchId=${targetBranchId}` : '';
      const [hcRes, prefRes] = await Promise.all([
        !isResident
          ? apiRequest<MealHeadcountResponse>(
              `/organizations/${activeOrg.id}/kitchen/headcount?date=${targetDate}${branchQuery}`
            )
          : Promise.resolve({ data: null as MealHeadcountResponse | null }),
        apiRequest<MealOptOutRecord[]>(
          `/organizations/${activeOrg.id}/kitchen/meal-preferences?date=${targetDate}`
        ),
      ]);
      setHeadcounts(hcRes.data);
      setMealPrefs(prefRes.data);
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to refresh date-specific meal data.'
      );
    } finally {
      setLoadingDateSlice(false);
    }
  };

  const handleDateChange = async (newDate: string) => {
    setSelectedDate(newDate);
    await reloadDateSlice(newDate, branchFilter);
  };

  const handleBranchFilterChange = async (newBranch: string) => {
    setBranchFilter(newBranch);
    await reloadDateSlice(selectedDate, newBranch);
  };

  const defaultBranchId =
    branchFilter !== 'all' ? branchFilter : branches[0]?.id ?? '';

  // Derived collections
  const filteredSchedules = useMemo(() => {
    return mealSchedules.filter(
      (s) => branchFilter === 'all' || s.branchId === branchFilter
    );
  }, [mealSchedules, branchFilter]);

  const menusForSelectedDate = useMemo(() => {
    return mealMenus.filter(
      (m) =>
        m.menuDate === selectedDate &&
        (branchFilter === 'all' || m.branchId === branchFilter)
    );
  }, [mealMenus, selectedDate, branchFilter]);

  const filteredDietary = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return dietaryPreferences.filter((d) => {
      if (branchFilter !== 'all' && d.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        d.residentName.toLowerCase().includes(q) ||
        d.residentCode.toLowerCase().includes(q) ||
        (d.allergies || '').toLowerCase().includes(q) ||
        d.dietaryType.toLowerCase().includes(q)
      );
    });
  }, [dietaryPreferences, branchFilter, searchTerm]);

  const filteredStock = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return stockItems.filter((item) => {
      if (branchFilter !== 'all' && item.branchId !== branchFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.itemCode.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [stockItems, branchFilter, searchTerm]);

  const filteredMovements = useMemo(() => {
    return stockMovements.filter(
      (m) => branchFilter === 'all' || m.branchId === branchFilter
    );
  }, [stockMovements, branchFilter]);

  const myDietaryProfile = useMemo(
    () => dietaryPreferences.find((d) => d.residentUserId === currentUserId) ?? null,
    [dietaryPreferences, currentUserId]
  );

  const allergyCount = useMemo(
    () =>
      dietaryPreferences.filter(
        (d) => Boolean(d.allergies?.trim()) || d.dietaryType !== 'standard'
      ).length,
    [dietaryPreferences]
  );

  const lowStockCount = useMemo(
    () => filteredStock.filter((i) => i.isLowStock).length,
    [filteredStock]
  );

  const totalDailyOptIns = useMemo(() => {
    if (!headcounts) return 0;
    return headcounts.slots.reduce((acc, s) => acc + s.optedInCount, 0);
  }, [headcounts]);

  // Handlers
  const openEditSchedule = (mealType: MealType, existing?: MealScheduleRecord) => {
    setBannerError(null);
    setScheduleBranchId(existing?.branchId || defaultBranchId);
    setScheduleMealType(mealType);
    setScheduleStartTime(existing?.startTime || '07:30');
    setScheduleEndTime(existing?.endTime || '09:00');
    setScheduleCutoff(String(existing?.cutoffMinutesBefore ?? 60));
    setScheduleIsActive(existing?.isActive ?? true);
    setScheduleNotes(existing?.notes || '');
    setScheduleModalOpen(true);
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmitting(true);
    setBannerError(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/schedules`, {
        method: 'PUT',
        body: {
          branchId: scheduleBranchId,
          mealType: scheduleMealType,
          startTime: scheduleStartTime,
          endTime: scheduleEndTime,
          cutoffMinutesBefore: Number(scheduleCutoff),
          isActive: scheduleIsActive,
          notes: scheduleNotes.trim() || null,
        },
      });
      setScheduleModalOpen(false);
      setBannerSuccess(`Saved ${formatLabel(scheduleMealType)} serving schedule.`);
      await onRefresh();
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to save meal schedule.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openEditMenu = (mealType: MealType, existing?: MealMenuPlanRecord) => {
    setBannerError(null);
    setMenuBranchId(existing?.branchId || defaultBranchId);
    setMenuDate(existing?.menuDate || selectedDate);
    setMenuMealType(mealType);
    setMenuTitle(existing?.title || '');
    setMenuDescription(existing?.description || '');
    setMenuDietaryTags(existing?.dietaryTags || 'vegetarian, standard');
    setMenuIsVegetarian(existing?.isVegetarian ?? true);
    setMenuIsSpecial(existing?.isSpecial ?? false);
    setMenuNotes(existing?.notes || '');
    setMenuModalOpen(true);
  };

  const handleSaveMenu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmitting(true);
    setBannerError(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/menus`, {
        method: 'PUT',
        body: {
          branchId: menuBranchId,
          menuDate,
          mealType: menuMealType,
          title: menuTitle.trim(),
          description: menuDescription.trim() || null,
          dietaryTags: menuDietaryTags.trim() || 'standard',
          isVegetarian: menuIsVegetarian,
          isSpecial: menuIsSpecial,
          notes: menuNotes.trim() || null,
        },
      });
      setMenuModalOpen(false);
      setBannerSuccess(`Published ${formatLabel(menuMealType)} menu for ${menuDate}.`);
      await onRefresh();
    } catch (error) {
      setBannerError(error instanceof ApiError ? error.message : 'Unable to publish menu.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteMenu = async (menuId: string) => {
    setBannerError(null);
    try {
      await apiRequest(`/kitchen/menus/${menuId}`, { method: 'DELETE' });
      setBannerSuccess('Removed planned menu slot.');
      await onRefresh();
    } catch (error) {
      setBannerError(error instanceof ApiError ? error.message : 'Unable to delete menu.');
    }
  };

  const handleResidentMealChoice = async (
    mealType: MealType,
    decision: 'opted_in' | 'skipped'
  ) => {
    if (!activeOrg) return;
    setBannerError(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/meal-preferences`, {
        method: 'PUT',
        body: {
          mealDate: selectedDate,
          mealType,
          decision,
        },
      });
      setBannerSuccess(
        `Updated ${formatLabel(mealType)} on ${selectedDate} to ${
          decision === 'opted_in' ? 'Opted In' : 'Skipped'
        }.`
      );
      await reloadDateSlice(selectedDate, branchFilter);
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to save meal preference.'
      );
    }
  };

  const openEditDietary = (record: ResidentDietaryRecord) => {
    setBannerError(null);
    setDietaryTargetUserId(record.residentUserId);
    setDietaryTargetName(record.residentName);
    setDietaryType(record.dietaryType);
    setDietaryAllergies(record.allergies || '');
    setDietarySpecialNotes(record.specialNotes || '');
    setDietaryDefaultOptIn(record.defaultOptIn);
    setDietaryModalOpen(true);
  };

  const handleSaveDietary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmitting(true);
    setBannerError(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/dietary-preferences`, {
        method: 'PUT',
        body: {
          residentUserId: isResident ? undefined : dietaryTargetUserId,
          dietaryType,
          allergies: dietaryAllergies.trim() || null,
          specialNotes: dietarySpecialNotes.trim() || null,
          defaultOptIn: dietaryDefaultOptIn,
        },
      });
      setDietaryModalOpen(false);
      setBannerSuccess(`Updated dietary & allergy profile for ${dietaryTargetName}.`);
      await onRefresh();
      await reloadDateSlice(selectedDate, branchFilter);
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to update dietary profile.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateStockItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrg) return;
    setSubmitting(true);
    setBannerError(null);
    try {
      await apiRequest(`/organizations/${activeOrg.id}/kitchen/stock`, {
        method: 'POST',
        body: {
          branchId: stockBranchId || defaultBranchId,
          ...(stockCode.trim() ? { itemCode: stockCode.trim().toUpperCase() } : {}),
          name: stockName.trim(),
          category: stockCategory,
          unit: stockUnit.trim() || 'kg',
          initialQuantity: stockInitialQty,
          reorderLevel: stockReorderLevel,
          lastUnitCost: stockLastCost || '0.00',
          storageLocation: stockLocation.trim() || null,
        },
      });
      setNewStockModalOpen(false);
      setStockCode('');
      setStockName('');
      setStockLocation('');
      setBannerSuccess('Registered new manual kitchen stock item.');
      await onRefresh();
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to create kitchen stock item.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleAdjustStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustModalItem) return;
    setSubmitting(true);
    setBannerError(null);
    try {
      await apiRequest(`/kitchen/stock/${adjustModalItem.id}/adjust`, {
        method: 'POST',
        body: {
          movementType,
          quantity: movementQty.trim(),
          ...(movementCost.trim() ? { unitCost: movementCost.trim() } : {}),
          reason: movementReason.trim(),
        },
      });
      setAdjustModalItem(null);
      setMovementQty('');
      setMovementCost('');
      setMovementReason('');
      setBannerSuccess('Recorded manual kitchen stock movement.');
      await onRefresh();
    } catch (error) {
      setBannerError(
        error instanceof ApiError ? error.message : 'Unable to record stock movement.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (!activeOrg) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
        <p className="text-base font-medium text-slate-900">No organization selected</p>
        <p className="mt-1 text-sm text-slate-500">
          Select an organization to manage kitchen schedules, menus, dietary profiles, and stock.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Top Action Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-900">
            Kitchen & Meal Operations
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            {isResident
              ? 'View branch meal timings, daily menus, manage meal opt-ins, and maintain your dietary & allergy profile.'
              : 'Branch meal schedules, daily menu planning, resident dietary/allergy headcounts, and manual pantry stock tracking (zero auto recipe deductions).'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canManageMenus && (
            <button
              type="button"
              onClick={() => openEditMenu('lunch')}
              disabled={branches.length === 0}
              className="px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Plan Menu Slot</span>
            </button>
          )}
          {canManageStock && (
            <button
              type="button"
              onClick={() => {
                setStockBranchId(defaultBranchId);
                setNewStockModalOpen(true);
              }}
              disabled={branches.length === 0}
              className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-50 text-slate-800 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <PackageCheck className="w-3.5 h-3.5" />
              <span>Add Stock Item</span>
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">
            {isResident ? 'Selected Date' : 'Total Daily Meal Opt-Ins'}
          </p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading || loadingDateSlice
              ? '—'
              : isResident
                ? selectedDate
                : totalDailyOptIns}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isResident
              ? myDietaryProfile
                ? `Default: ${myDietaryProfile.defaultOptIn ? 'Opted In' : 'Skipped'}`
                : 'Menu & opt-out view'
              : `${headcounts?.totalActiveResidents ?? 0} active residents (${selectedDate})`}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Meal Schedules</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : filteredSchedules.filter((s) => s.isActive).length}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {filteredSchedules.length} configured across branches
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">Menus on {selectedDate}</p>
          <p className="mt-2 text-2xl font-semibold text-teal-700 font-mono tabular-nums">
            {loading ? '—' : menusForSelectedDate.length}
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {mealMenus.length} total planned slots loaded
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <p className="text-xs font-medium text-slate-500">
            {isResident ? 'My Dietary Profile' : 'Special Diet / Allergies'}
          </p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading
              ? '—'
              : isResident
                ? formatLabel(myDietaryProfile?.dietaryType || 'standard')
                : allergyCount}
          </p>
          <p className="mt-1 text-xs text-slate-500 truncate">
            {isResident
              ? myDietaryProfile?.allergies || 'No allergies recorded'
              : `${dietaryPreferences.length} resident profiles tracked`}
          </p>
        </div>

        {canReadStock && (
          <div className="bg-white border border-slate-200 rounded-lg p-4">
            <p className="text-xs font-medium text-slate-500">Low Kitchen Stock</p>
            <p
              className={`mt-2 text-2xl font-semibold font-mono tabular-nums ${
                lowStockCount > 0 ? 'text-rose-700' : 'text-emerald-700'
              }`}
            >
              {loading ? '—' : lowStockCount}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              {filteredStock.length} tracked items (manual ledger)
            </p>
          </div>
        )}
      </div>

      {/* Banners */}
      {bannerError && (
        <div className="p-4 rounded-lg bg-rose-50 border border-rose-200 text-sm text-rose-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{bannerError}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerError(null)}
            className="text-xs text-rose-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {bannerSuccess && (
        <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{bannerSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setBannerSuccess(null)}
            className="text-xs text-emerald-700 hover:underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Sub-navigation & Filters */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          {(
            [
              { id: 'menus', label: isResident ? 'Menus & Meal Opt-In' : 'Menus & Headcounts' },
              { id: 'schedules', label: 'Meal Schedules' },
              {
                id: 'dietary',
                label: isResident ? 'My Dietary & Allergies' : 'Dietary & Allergies',
              },
              ...(canReadStock ? [{ id: 'stock', label: 'Manual Stock Ledger' }] : []),
            ] as Array<{ id: KitchenTab; label: string }>
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                tab === item.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {tab === 'menus' && (
            <div className="flex items-center gap-1.5">
              <CalendarDays className="w-4 h-4 text-slate-400" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => handleDateChange(e.target.value)}
                className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-800"
              />
            </div>
          )}

          {branches.length > 1 && (
            <select
              value={branchFilter}
              onChange={(e) => handleBranchFilterChange(e.target.value)}
              className="h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            >
              <option value="all">All Authorized Branches</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.code})
                </option>
              ))}
            </select>
          )}

          {(tab === 'dietary' && !isResident) || tab === 'stock' ? (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={
                  tab === 'stock' ? 'Search item or code...' : 'Search resident or allergy...'
                }
                className="h-9 pl-8 pr-3 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 w-56"
              />
            </div>
          ) : null}
        </div>
      </div>

      {/* TAB 1: MENUS & LIVE HEADCOUNTS */}
      {tab === 'menus' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {MEAL_SLOTS.map((slot) => {
            const slotMenus = menusForSelectedDate.filter((m) => m.mealType === slot.value);
            const schedule = filteredSchedules.find((s) => s.mealType === slot.value);
            const headcountSlot = headcounts?.slots.find((s) => s.mealType === slot.value);
            const myDecisionRow = mealPrefs.find(
              (p) => p.residentUserId === currentUserId && p.mealType === slot.value
            );
            const effectiveMyDecision: 'opted_in' | 'skipped' = myDecisionRow
              ? myDecisionRow.decision
              : myDietaryProfile?.defaultOptIn === false
                ? 'skipped'
                : 'opted_in';

            return (
              <div
                key={slot.value}
                className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col"
              >
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50/60">
                  <div>
                    <div className="flex items-center gap-2">
                      <UtensilsCrossed className="w-4 h-4 text-teal-700" />
                      <h2 className="text-sm font-semibold text-slate-900">{slot.label}</h2>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                      {schedule
                        ? `${schedule.startTime} – ${schedule.endTime} · Cutoff ${schedule.cutoffMinutesBefore}m prior`
                        : `Default window ${slot.defaultWindow}`}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {!isResident && headcountSlot && (
                      <div className="text-right font-mono text-xs tabular-nums">
                        <span className="font-semibold text-teal-700">
                          {headcountSlot.optedInCount} eating
                        </span>
                        <span className="text-slate-400 mx-1">/</span>
                        <span className="text-slate-500">{headcountSlot.skippedCount} skipped</span>
                      </div>
                    )}
                    {canManageMenus && (
                      <button
                        type="button"
                        onClick={() => openEditMenu(slot.value, slotMenus[0])}
                        className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer"
                      >
                        {slotMenus.length > 0 ? 'Edit' : 'Set Menu'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="p-5 space-y-4 flex-1">
                  {slotMenus.length === 0 ? (
                    <p className="text-xs text-slate-500 italic">
                      No menu published for {slot.label} on {selectedDate}.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {slotMenus.map((m) => (
                        <div
                          key={m.id}
                          className="border border-slate-200 rounded-md p-3.5 flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <p className="text-sm font-semibold text-slate-900">{m.title}</p>
                              {m.isSpecial && (
                                <span className="text-xs font-medium text-amber-700">
                                  · Special Meal
                                </span>
                              )}
                            </div>
                            {m.description && (
                              <p className="mt-1 text-xs text-slate-600">{m.description}</p>
                            )}
                            <p className="mt-1.5 text-xs text-slate-500">
                              {m.branchName} · {m.isVegetarian ? 'Vegetarian' : 'Non-Veg Available'} ·{' '}
                              {m.dietaryTags}
                            </p>
                          </div>

                          {canManageMenus && (
                            <button
                              type="button"
                              onClick={() => handleDeleteMenu(m.id)}
                              className="p-1 text-slate-400 hover:text-rose-700 cursor-pointer"
                              title="Remove planned menu"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Resident self opt-in / skip controls */}
                  {isResident && (
                    <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-3">
                      <span className="text-xs text-slate-600">
                        Your status:{' '}
                        <strong
                          className={
                            effectiveMyDecision === 'opted_in'
                              ? 'text-emerald-700'
                              : 'text-slate-600'
                          }
                        >
                          {effectiveMyDecision === 'opted_in' ? 'Opted In' : 'Skipped'}
                        </strong>
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleResidentMealChoice(slot.value, 'opted_in')}
                          className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
                            effectiveMyDecision === 'opted_in'
                              ? 'bg-teal-700 text-white'
                              : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Confirm Eating
                        </button>
                        <button
                          type="button"
                          onClick={() => handleResidentMealChoice(slot.value, 'skipped')}
                          className={`px-3 py-1.5 rounded text-xs font-medium cursor-pointer ${
                            effectiveMyDecision === 'skipped'
                              ? 'bg-slate-800 text-white'
                              : 'border border-slate-300 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          Skip Meal
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Staff dietary breakdown & allergy callouts */}
                  {!isResident && headcountSlot && (
                    <div className="pt-3 border-t border-slate-100 space-y-2">
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                        {Object.entries(headcountSlot.dietaryBreakdown)
                          .filter(([, count]) => count > 0)
                          .map(([dtype, count]) => (
                            <span key={dtype}>
                              {formatLabel(dtype)}:{' '}
                              <strong className="font-mono text-slate-900">{count}</strong>
                            </span>
                          ))}
                      </div>

                      {headcountSlot.allergyCallouts.length > 0 && (
                        <div className="bg-amber-50/80 border border-amber-200 rounded-md p-2.5 text-xs text-amber-900 space-y-1">
                          <p className="font-medium flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                            <span>Allergy & Special Kitchen Notes ({headcountSlot.allergyCallouts.length})</span>
                          </p>
                          {headcountSlot.allergyCallouts.map((c) => (
                            <p key={c.residentUserId} className="text-amber-800">
                              <span className="font-medium">{c.residentName}</span>
                              {c.roomNumber ? ` (Rm ${c.roomNumber})` : ''}:{' '}
                              {c.allergies || c.specialNotes}
                            </p>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 2: MEAL SCHEDULES */}
      {tab === 'schedules' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Branch Meal Serving Timings & Cutoffs
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Configure service hours and how many minutes before service residents should opt out.
              </p>
            </div>
            {canManageMenus && (
              <button
                type="button"
                onClick={() => openEditSchedule('breakfast')}
                className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Configure Slot</span>
              </button>
            )}
          </div>

          {filteredSchedules.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No meal schedules configured yet. Use Configure Slot to define breakfast, lunch,
              snacks, and dinner service windows.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Branch</th>
                    <th className="py-3 px-4">Meal Slot</th>
                    <th className="py-3 px-4">Serving Window</th>
                    <th className="py-3 px-4">Opt-Out Cutoff</th>
                    <th className="py-3 px-4">Status</th>
                    {canManageMenus && <th className="py-3 px-6 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredSchedules.map((sch) => (
                    <tr key={sch.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6 text-xs font-medium text-slate-900">
                        {sch.branchName} ({sch.branchCode})
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-800">
                        {formatLabel(sch.mealType)}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {sch.startTime} – {sch.endTime}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                        {sch.cutoffMinutesBefore} min before
                      </td>
                      <td className="py-3 px-4 text-xs font-medium">
                        <span className={sch.isActive ? 'text-emerald-700' : 'text-slate-500'}>
                          {sch.isActive ? 'Active' : 'Paused'}
                        </span>
                      </td>
                      {canManageMenus && (
                        <td className="py-3 px-6 text-right">
                          <button
                            type="button"
                            onClick={() => openEditSchedule(sch.mealType, sch)}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Edit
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

      {/* TAB 3: DIETARY & ALLERGIES */}
      {tab === 'dietary' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isResident
                  ? 'My Dietary Preferences & Food Allergies'
                  : 'Resident Dietary Preferences & Allergies Roster'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isResident
                  ? 'Keep your dietary requirement and food allergy notes up to date for the kitchen team.'
                  : 'Strictly private to kitchen staff and hostel management (hard-blocked from Guardians).'}
              </p>
            </div>
            {isResident && myDietaryProfile && canManageDietary && (
              <button
                type="button"
                onClick={() => openEditDietary(myDietaryProfile)}
                className="px-3.5 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium cursor-pointer"
              >
                Update My Preferences
              </button>
            )}
          </div>

          {filteredDietary.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No active resident dietary profiles found for the current selection.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Resident</th>
                    <th className="py-3 px-4">Branch / Room</th>
                    <th className="py-3 px-4">Dietary Type</th>
                    <th className="py-3 px-4">Allergies & Special Notes</th>
                    <th className="py-3 px-4">Default Meal Plan</th>
                    {canManageDietary && <th className="py-3 px-6 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredDietary.map((row) => (
                    <tr key={row.residentProfileId} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6">
                        <p className="text-xs font-semibold text-slate-900">{row.residentName}</p>
                        <p className="text-xs font-mono text-slate-500">{row.residentCode}</p>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {row.branchName} {row.roomNumber ? `· Rm ${row.roomNumber}` : ''}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium text-slate-800">
                        {formatLabel(row.dietaryType)}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 max-w-xs">
                        {row.allergies ? (
                          <span className="text-rose-700 font-medium">
                            Allergy: {row.allergies}
                          </span>
                        ) : (
                          <span className="text-slate-400">No allergies</span>
                        )}
                        {row.specialNotes && (
                          <p className="text-slate-500 mt-0.5">{row.specialNotes}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium">
                        <span
                          className={row.defaultOptIn ? 'text-emerald-700' : 'text-slate-500'}
                        >
                          {row.defaultOptIn ? 'Auto Opt-In' : 'Opt-Out Default'}
                        </span>
                      </td>
                      {canManageDietary && (
                        <td className="py-3 px-6 text-right">
                          <button
                            type="button"
                            onClick={() => openEditDietary(row)}
                            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer"
                          >
                            Edit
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

      {/* TAB 4: MANUAL KITCHEN STOCK LEDGER */}
      {tab === 'stock' && canReadStock && (
        <div className="space-y-6">
          <div className="p-4 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-700">
            <strong>Manual Stock Control Policy:</strong> Every restock, cooking consumption,
            wastage, and physical count adjustment is entered manually with a required audit
            reason. Automatic recipe-based ingredient deductions are intentionally disabled.
          </div>

          {/* Current Pantry Stock Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900">Pantry Stock Levels</h2>
              {canManageStock && (
                <button
                  type="button"
                  onClick={() => {
                    setStockBranchId(defaultBranchId);
                    setNewStockModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-lg bg-teal-700 hover:bg-teal-800 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Register Item</span>
                </button>
              )}
            </div>

            {filteredStock.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No pantry stock items registered yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Item</th>
                      <th className="py-3 px-4">Branch / Storage</th>
                      <th className="py-3 px-4">Category</th>
                      <th className="py-3 px-4 text-right">On Hand</th>
                      <th className="py-3 px-4 text-right">Reorder At</th>
                      <th className="py-3 px-4 text-right">Last Cost</th>
                      {canManageStock && <th className="py-3 px-6 text-right">Adjust</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredStock.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-6">
                          <p className="text-xs font-semibold text-slate-900">{item.name}</p>
                          <p className="text-xs font-mono text-slate-500">{item.itemCode}</p>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600">
                          {item.branchName}
                          {item.storageLocation ? ` · ${item.storageLocation}` : ''}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-700">
                          {formatLabel(item.category)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                          <span
                            className={
                              item.isLowStock
                                ? 'text-rose-700 font-semibold'
                                : 'text-slate-900 font-semibold'
                            }
                          >
                            {item.quantityOnHand} {item.unit}
                          </span>
                          {item.isLowStock && (
                            <span className="block text-[11px] text-rose-600">Low Stock</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-500 tabular-nums">
                          {item.reorderLevel} {item.unit}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-700 tabular-nums">
                          {item.currency} {item.lastUnitCost}
                        </td>
                        {canManageStock && (
                          <td className="py-3 px-6 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                setAdjustModalItem(item);
                                setMovementType('manual_consumption_out');
                                setMovementQty('');
                                setMovementCost('');
                                setMovementReason('');
                              }}
                              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              <span>Log Movement</span>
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

          {/* Movement Ledger History */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="text-base font-semibold text-slate-900">
                Manual Stock Movement Audit History
              </h2>
            </div>
            {filteredMovements.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No stock movements logged yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Item</th>
                      <th className="py-3 px-4">Movement Type</th>
                      <th className="py-3 px-4 text-right">Delta</th>
                      <th className="py-3 px-4 text-right">Balance After</th>
                      <th className="py-3 px-4">Audit Reason</th>
                      <th className="py-3 px-6 text-right">Recorded</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredMovements.map((mov) => {
                      const isPositive = !mov.quantityDelta.startsWith('-');
                      return (
                        <tr key={mov.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-6 text-xs">
                            <span className="font-medium text-slate-900">{mov.itemName}</span>
                            <span className="block font-mono text-slate-400">{mov.itemCode}</span>
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-700">
                            {formatLabel(mov.movementType)}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono text-xs font-semibold tabular-nums ${
                              isPositive ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {isPositive ? `+${mov.quantityDelta}` : mov.quantityDelta} {mov.unit}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-xs text-slate-900 tabular-nums">
                            {mov.balanceAfter} {mov.unit}
                          </td>
                          <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                            {mov.reason}
                          </td>
                          <td className="py-3 px-6 text-right text-xs text-slate-500">
                            <span className="font-mono tabular-nums">
                              {formatDateTime(mov.createdAt)}
                            </span>
                            {mov.recordedByEmail && (
                              <span className="block text-[11px] text-slate-400 truncate max-w-[160px] ml-auto">
                                {mov.recordedByEmail}
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL: UPSERT MEAL SCHEDULE */}
      {scheduleModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Configure Meal Schedule</h3>
              <button
                type="button"
                onClick={() => setScheduleModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveSchedule} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  required
                  value={scheduleBranchId}
                  onChange={(e) => setScheduleBranchId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                >
                  {branches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Meal Slot</label>
                <select
                  value={scheduleMealType}
                  onChange={(e) => setScheduleMealType(e.target.value as MealType)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                >
                  {MEAL_SLOTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Start Time (24h)
                  </label>
                  <input
                    required
                    type="time"
                    value={scheduleStartTime}
                    onChange={(e) => setScheduleStartTime(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    End Time (24h)
                  </label>
                  <input
                    required
                    type="time"
                    value={scheduleEndTime}
                    onChange={(e) => setScheduleEndTime(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Opt-Out Cutoff (Minutes Before Start)
                </label>
                <input
                  required
                  type="number"
                  min={0}
                  max={1440}
                  value={scheduleCutoff}
                  onChange={(e) => setScheduleCutoff(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={scheduleIsActive}
                  onChange={(e) => setScheduleIsActive(e.target.checked)}
                />
                <span>Meal service active</span>
              </label>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Notes</label>
                <input
                  type="text"
                  value={scheduleNotes}
                  onChange={(e) => setScheduleNotes(e.target.value)}
                  placeholder="Optional dining hall notes"
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setScheduleModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save Schedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: PUBLISH MENU */}
      {menuModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Publish Meal Menu</h3>
              <button
                type="button"
                onClick={() => setMenuModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveMenu} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  required
                  value={menuBranchId}
                  onChange={(e) => setMenuBranchId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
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
                  <label className="block text-xs font-medium text-slate-700 mb-1">Date</label>
                  <input
                    required
                    type="date"
                    value={menuDate}
                    onChange={(e) => setMenuDate(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Meal Slot</label>
                  <select
                    value={menuMealType}
                    onChange={(e) => setMenuMealType(e.target.value as MealType)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                  >
                    {MEAL_SLOTS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Menu Title</label>
                <input
                  required
                  type="text"
                  value={menuTitle}
                  onChange={(e) => setMenuTitle(e.target.value)}
                  placeholder="e.g., Dal Bhat, Saag & Paneer Curry"
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Dishes & Accompaniments
                </label>
                <textarea
                  rows={2}
                  value={menuDescription}
                  onChange={(e) => setMenuDescription(e.target.value)}
                  placeholder="Optional item breakdown"
                  className="w-full p-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Dietary Tags
                </label>
                <input
                  type="text"
                  value={menuDietaryTags}
                  onChange={(e) => setMenuDietaryTags(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={menuIsVegetarian}
                    onChange={(e) => setMenuIsVegetarian(e.target.checked)}
                  />
                  <span>Vegetarian option included</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={menuIsSpecial}
                    onChange={(e) => setMenuIsSpecial(e.target.checked)}
                  />
                  <span>Special menu (notify residents)</span>
                </label>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setMenuModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Publishing...' : 'Save Menu'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: DIETARY & ALLERGIES */}
      {dietaryModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Dietary Profile — {dietaryTargetName}
              </h3>
              <button
                type="button"
                onClick={() => setDietaryModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveDietary} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Dietary Preference
                </label>
                <select
                  value={dietaryType}
                  onChange={(e) => setDietaryType(e.target.value as DietaryType)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                >
                  {DIETARY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Food Allergies
                </label>
                <input
                  type="text"
                  value={dietaryAllergies}
                  onChange={(e) => setDietaryAllergies(e.target.value)}
                  placeholder="e.g., Peanuts, Dairy, Shellfish"
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Kitchen Preparation Notes
                </label>
                <textarea
                  rows={2}
                  value={dietarySpecialNotes}
                  onChange={(e) => setDietarySpecialNotes(e.target.value)}
                  placeholder="Optional medical or spice notes"
                  className="w-full p-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={dietaryDefaultOptIn}
                  onChange={(e) => setDietaryDefaultOptIn(e.target.checked)}
                />
                <span>Opted in to meals by default (unless skipped per meal)</span>
              </label>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDietaryModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Save Dietary Profile'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CREATE STOCK ITEM */}
      {newStockModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                Register Kitchen Pantry Item
              </h3>
              <button
                type="button"
                onClick={() => setNewStockModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateStockItem} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Branch</label>
                <select
                  required
                  value={stockBranchId}
                  onChange={(e) => setStockBranchId(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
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
                  <label className="block text-xs font-medium text-slate-700 mb-1">Item Name</label>
                  <input
                    required
                    type="text"
                    value={stockName}
                    onChange={(e) => setStockName(e.target.value)}
                    placeholder="Basmati Rice"
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Item Code (Opt.)
                  </label>
                  <input
                    type="text"
                    value={stockCode}
                    onChange={(e) => setStockCode(e.target.value)}
                    placeholder="RICE-01"
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono uppercase"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Category</label>
                  <select
                    value={stockCategory}
                    onChange={(e) =>
                      setStockCategory(e.target.value as KitchenStockItemRecord['category'])
                    }
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                  >
                    {STOCK_CATEGORY_OPTIONS.map((c) => (
                      <option key={c.value} value={c.value}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Unit</label>
                  <input
                    required
                    type="text"
                    value={stockUnit}
                    onChange={(e) => setStockUnit(e.target.value)}
                    placeholder="kg / L / pcs"
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Opening Qty
                  </label>
                  <input
                    required
                    type="text"
                    value={stockInitialQty}
                    onChange={(e) => setStockInitialQty(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Reorder Level
                  </label>
                  <input
                    required
                    type="text"
                    value={stockReorderLevel}
                    onChange={(e) => setStockReorderLevel(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Unit Cost
                  </label>
                  <input
                    type="text"
                    value={stockLastCost}
                    onChange={(e) => setStockLastCost(e.target.value)}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Storage Location
                </label>
                <input
                  type="text"
                  value={stockLocation}
                  onChange={(e) => setStockLocation(e.target.value)}
                  placeholder="e.g., Dry Pantry Rack B"
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setNewStockModalOpen(false)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Saving...' : 'Create Item'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: MANUAL STOCK MOVEMENT */}
      {adjustModalItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Manual Stock Movement — {adjustModalItem.name}
                </h3>
                <p className="text-xs text-slate-500 font-mono">
                  Current balance: {adjustModalItem.quantityOnHand} {adjustModalItem.unit}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAdjustModalItem(null)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleAdjustStock} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Movement Type (Manual Only)
                </label>
                <select
                  value={movementType}
                  onChange={(e) =>
                    setMovementType(
                      e.target.value as KitchenStockMovementRecord['movementType']
                    )
                  }
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                >
                  <option value="restock_in">Restock In (+ Add)</option>
                  <option value="manual_consumption_out">
                    Manual Kitchen Consumption (- Deduct)
                  </option>
                  <option value="wastage_out">Wastage / Spoilage (- Deduct)</option>
                  <option value="audit_adjustment">
                    Physical Audit Adjustment (Signed +/-)
                  </option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {movementType === 'audit_adjustment'
                      ? `Signed Delta (${adjustModalItem.unit})`
                      : `Quantity (${adjustModalItem.unit})`}
                  </label>
                  <input
                    required
                    type="text"
                    value={movementQty}
                    onChange={(e) => setMovementQty(e.target.value)}
                    placeholder={movementType === 'audit_adjustment' ? '-2.500 or 1.000' : '5.000'}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Unit Cost (Opt.)
                  </label>
                  <input
                    type="text"
                    value={movementCost}
                    onChange={(e) => setMovementCost(e.target.value)}
                    placeholder={adjustModalItem.lastUnitCost}
                    className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mandatory Audit Reason
                </label>
                <input
                  required
                  type="text"
                  minLength={3}
                  value={movementReason}
                  onChange={(e) => setMovementReason(e.target.value)}
                  placeholder="e.g., Dinner prep batch or supplier delivery #402"
                  className="w-full h-9 px-2.5 rounded-lg border border-slate-300 text-sm"
                />
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setAdjustModalItem(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-lg bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-medium cursor-pointer"
                >
                  {submitting ? 'Recording...' : 'Record Movement'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
