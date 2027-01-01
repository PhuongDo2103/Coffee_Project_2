'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Ban,
  ClipboardCheck,
  FileSpreadsheet,
  Pencil,
  Plus,
  Search,
} from 'lucide-react';
import {
  Ingredient,
  StockAlertState,
  StockInVoucher,
  StocktakeStatus,
  StocktakeVoucher,
} from '@/types/operations';
import { getStockAlertState } from '@/lib/constants';
import { operationsRepository } from '@/lib/data/operationsRepository';
import { useAuth } from '@/features/auth/StaffAuthGate';
import { formatVND } from '@/lib/money';
import { formatDateTimeHCM, getHCMDateKey, serverClock } from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { SegmentedTabs } from '@/components/ui/SegmentedTabs';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { useToast } from '@/components/ui/ToastProvider';
import { normalizeClientError } from '@/lib/net/fetchClient';
import {
  CreateStocktakeModal,
  ExportInventoryExcelModal,
  IngredientFormModal,
  ReviewStocktakeModal,
  StockInModal,
  StockOutModal,
} from './InventoryModals';
import { LineCounterPanel } from './LineCounterPanel';

type InventoryTab = 'stock' | 'line' | 'stock_in' | 'stock_out' | 'stocktake' | 'summary';

function StockStatePill({ state }: { state: StockAlertState }) {
  if (state === 'out_of_stock') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" aria-hidden="true" />
        Đã hết
      </span>
    );
  }
  if (state === 'low_stock') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#944D08] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#D99A42]" aria-hidden="true" />
        Sắp hết
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
      <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
      Bình thường
    </span>
  );
}

function StocktakeStatusPill({ status }: { status: StocktakeStatus }) {
  if (status === 'pending') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FEF4DF] px-2 py-0.5 text-xs font-medium text-[#944D08] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#D99A42]" aria-hidden="true" />
        Chờ duyệt
      </span>
    );
  }
  if (status === 'approved') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-medium text-[#224A37] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#315C48]" aria-hidden="true" />
        Đã duyệt
      </span>
    );
  }
  if (status === 'rejected') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-md bg-[#FDF0F0] px-2 py-0.5 text-xs font-medium text-[#B02A2A] whitespace-nowrap">
        <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" aria-hidden="true" />
        Bị từ chối
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md bg-[#ECECE6] px-2 py-0.5 text-xs font-medium text-[#5B645F] whitespace-nowrap">
      <span className="h-1.5 w-1.5 rounded-full bg-[#949B96]" aria-hidden="true" />
      Nháp
    </span>
  );
}

export function InventoryView() {
  const { user, isOwner } = useAuth();
  const canInOut = isOwner || user.warehouse_role !== 'stocktake';
  const canStocktake = isOwner || user.warehouse_role === 'stocktake';
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const bump = () => {
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };

  const [tab, setTab] = useState<InventoryTab>('stock');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');

  const todayKey = useMemo(() => getHCMDateKey(serverClock.nowDate()), []);
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  const [summaryFrom, setSummaryFrom] = useState(monthStart);
  const [summaryTo, setSummaryTo] = useState(todayKey);

  // Modals
  const [ingModalOpen, setIngModalOpen] = useState(false);
  const [editingIng, setEditingIng] = useState<Ingredient | null>(null);
  const [stockInOpen, setStockInOpen] = useState(false);
  const [stockOutOpen, setStockOutOpen] = useState(false);
  const [stocktakeOpen, setStocktakeOpen] = useState(false);
  const [reviewTarget, setReviewTarget] = useState<StocktakeVoucher | null>(null);
  const [confirmDeactivateIng, setConfirmDeactivateIng] = useState<Ingredient | null>(null);
  const [cancelStockInTarget, setCancelStockInTarget] = useState<StockInVoucher | null>(null);
  const [cancelStockInReason, setCancelStockInReason] = useState('');
  const [cancellingStockIn, setCancellingStockIn] = useState(false);
  const [cancelStockInError, setCancelStockInError] = useState<string | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const ingredientsQuery = useQuery({
    queryKey: ['inventory', 'ingredients'],
    queryFn: () => operationsRepository.listIngredients(true),
  });
  const stockInQuery = useQuery({
    queryKey: ['inventory', 'stock-in'],
    enabled: canInOut,
    queryFn: () => operationsRepository.listStockIn(),
  });
  const stockOutQuery = useQuery({
    queryKey: ['inventory', 'stock-out'],
    enabled: canInOut,
    queryFn: () => operationsRepository.listStockOut(),
  });
  const stocktakesQuery = useQuery({
    queryKey: ['inventory', 'stocktakes'],
    enabled: canStocktake,
    queryFn: () => operationsRepository.listStocktakes(),
  });
  const accountsQuery = useQuery({
    queryKey: ['staff', 'accounts'],
    enabled: isOwner,
    queryFn: () => operationsRepository.listAccounts(),
  });
  const monthReportQuery = useQuery({
    queryKey: ['inventory', 'report', summaryFrom, summaryTo],
    enabled: isOwner,
    queryFn: () =>
      operationsRepository.getInventoryReportData({
        fromDate: summaryFrom,
        toDate: summaryTo,
      }),
  });

  const ingredients = useMemo(() => ingredientsQuery.data ?? [], [ingredientsQuery.data]);
  const stockInList = useMemo(() => stockInQuery.data ?? [], [stockInQuery.data]);
  const stockOutList = useMemo(() => stockOutQuery.data ?? [], [stockOutQuery.data]);
  const stocktakes = useMemo(() => stocktakesQuery.data ?? [], [stocktakesQuery.data]);
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const monthReport = monthReportQuery.data ?? null;

  const coreInventoryLoading =
    ingredientsQuery.isLoading ||
    (canInOut && stockInQuery.isLoading) ||
    (canStocktake && stocktakesQuery.isLoading);
  const coreInventoryError =
    ingredientsQuery.isError ||
    (canInOut && stockInQuery.isError) ||
    (canStocktake && stocktakesQuery.isError);
  const firstCoreError =
    ingredientsQuery.error ??
    (canInOut ? stockInQuery.error : null) ??
    (canStocktake ? stocktakesQuery.error : null);
  const retryingCore =
    ingredientsQuery.isFetching ||
    (canInOut && stockInQuery.isFetching) ||
    (canStocktake && stocktakesQuery.isFetching);
  const retryCoreInventory = () => {
    void Promise.all([
      ingredientsQuery.refetch(),
      canInOut ? stockInQuery.refetch() : Promise.resolve(),
      canInOut ? stockOutQuery.refetch() : Promise.resolve(),
      canStocktake ? stocktakesQuery.refetch() : Promise.resolve(),
      isOwner ? monthReportQuery.refetch() : Promise.resolve(),
    ]);
  };

  // Dashboard metrics (available for both Owner & Staff operational awareness)
  const kpis = useMemo(() => {
    const active = ingredients.filter((i) => i.status === 'active');
    let normal = 0;
    let low = 0;
    let out = 0;
    for (const ing of active) {
      const st = getStockAlertState(ing);
      if (st === 'out_of_stock') out++;
      else if (st === 'low_stock') low++;
      else normal++;
    }
    const curMonthPrefix = todayKey.slice(0, 7);
    const monthInCost = stockInList
      .filter(
        (v) =>
          v.status !== 'cancelled' &&
          getHCMDateKey(v.occurred_at).startsWith(curMonthPrefix)
      )
      .reduce((sum, v) => sum + v.total_cost_vnd, 0);
    const pendingStocktakes = stocktakes.filter((k) => k.status === 'pending').length;

    return {
      activeCount: active.length,
      normal,
      low,
      out,
      monthInCost,
      pendingStocktakes,
    };
  }, [ingredients, stockInList, stocktakes, todayKey]);

  const categories = useMemo(
    () => Array.from(new Set(ingredients.map((i) => i.category))),
    [ingredients]
  );

  const filteredIngredients = useMemo(() => {
    const q = search.trim().toLowerCase();
    const order: Record<StockAlertState, number> = {
      out_of_stock: 0,
      low_stock: 1,
      normal: 2,
    };
    return ingredients
      .filter((ing) => {
        if (categoryFilter !== 'all' && ing.category !== categoryFilter) return false;
        if (q && !`${ing.code} ${ing.name} ${ing.category}`.toLowerCase().includes(q)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === 'active' ? -1 : 1;
        const sa = order[getStockAlertState(a)];
        const sb = order[getStockAlertState(b)];
        if (sa !== sb) return sa - sb;
        return a.name.localeCompare(b.name, 'vi');
      });
  }, [ingredients, search, categoryFilter]);

  const tabOptions = useMemo(() => {
    const base: Array<{ id: InventoryTab; label: string }> = [
      { id: 'stock', label: `Tồn kho hiện tại (${kpis.activeCount})` },
      { id: 'line', label: 'Quầy line' },
    ];
    if (canInOut) {
      base.push(
        { id: 'stock_in', label: `Lịch sử nhập (${stockInList.length})` },
        { id: 'stock_out', label: `Lịch sử xuất (${stockOutList.length})` }
      );
    }
    if (canStocktake) {
      base.push({ id: 'stocktake', label: `Phiếu kiểm kê (${stocktakes.length})` });
    }
    if (isOwner) {
      base.push({ id: 'summary', label: 'Sổ Nhập - Xuất - Tồn' });
    }
    return base;
  }, [kpis.activeCount, stockInList.length, stockOutList.length, stocktakes.length, isOwner, canInOut, canStocktake]);

  const handleToggleIngredient = async (ing: Ingredient) => {
    try {
      const nextActive = ing.status !== 'active';
      await operationsRepository.toggleIngredientStatus(ing.id, nextActive);
      showToast({
        kind: 'info',
        title: nextActive
          ? `Đã kích hoạt lại "${ing.name}"`
          : `Đã ngừng dùng "${ing.name}"`,
        description: nextActive
          ? undefined
          : 'Lịch sử nhập, xuất và kiểm kê vẫn được giữ nguyên trong báo cáo.',
      });
      bump();
    } catch (err) {
      showToast({
        kind: 'error',
        title: normalizeClientError(err, 'Không thể cập nhật trạng thái nguyên liệu.'),
      });
    }
  };

  const handleSubmitDraftStocktake = async (k: StocktakeVoucher) => {
    try {
      await operationsRepository.submitStocktake(k.id);
      showToast({
        kind: 'success',
        title: `Đã gửi duyệt phiếu ${k.stocktake_code}`,
      });
      bump();
    } catch (err) {
      showToast({
        kind: 'error',
        title: normalizeClientError(err, 'Không thể gửi duyệt phiếu kiểm kê.'),
      });
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Primary Action Strip */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[26px] font-bold tracking-[-0.02em] text-[#1E2521] leading-tight">
            Kho nguyên liệu
          </h1>
          <p className="mt-1 text-sm text-[#4A544E]">
            {isOwner
              ? 'Theo dõi tồn kho theo đơn vị tính, nhập xuất nguyên liệu và duyệt kiểm kê.'
              : canStocktake
                ? 'Theo dõi tồn kho và tạo phiếu kiểm kê gửi Chủ quán duyệt.'
                : 'Theo dõi tồn kho và tạo phiếu nhập kho, xuất kho nguyên liệu.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canInOut && (
            <>
              <Button
                variant="primary"
                size="sm"
                leftIcon={<ArrowDownToLine className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setStockInOpen(true)}
              >
                Tạo phiếu nhập
              </Button>
              <Button
                variant="secondary"
                size="sm"
                leftIcon={<ArrowUpFromLine className="h-4 w-4" aria-hidden="true" />}
                onClick={() => setStockOutOpen(true)}
              >
                Tạo phiếu xuất
              </Button>
            </>
          )}
          {canStocktake && (
            <Button
              variant={canInOut ? 'secondary' : 'primary'}
              size="sm"
              leftIcon={<ClipboardCheck className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setStocktakeOpen(true)}
            >
              Tạo kiểm kê
            </Button>
          )}
          {isOwner && (
            <Button
              variant="subtle"
              size="sm"
              leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setExportOpen(true)}
            >
              Xuất Excel
            </Button>
          )}
        </div>
      </div>

      {/* Dashboard Kho KPI Strip — never show fake 0s or Empty State when core inventory is loading/failed */}
      {coreInventoryLoading ? (
        <div className="space-y-5" aria-busy="true" aria-label="Đang tải dữ liệu kho nguyên liệu">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="min-h-[92px] rounded-xl bg-white border border-[#DCDCD3] animate-pulse"
              />
            ))}
          </div>
          <div className="h-11 w-full lg:w-[540px] rounded-xl bg-white border border-[#E4E6E1] animate-pulse" />
          <div className="rounded-xl bg-white border border-[#E4E6E1] p-5 space-y-3">
            <div className="h-9 w-full rounded-lg bg-[#F3F4F0] animate-pulse" />
            <div className="h-12 w-full rounded-lg bg-[#F7F7F4] animate-pulse" />
            <div className="h-12 w-full rounded-lg bg-[#F7F7F4] animate-pulse" />
            <div className="h-12 w-full rounded-lg bg-[#F7F7F4] animate-pulse" />
          </div>
        </div>
      ) : coreInventoryError ? (
        <ErrorStateCard
          title="Không thể tải dữ liệu kho nguyên liệu"
          error={firstCoreError}
          retrying={retryingCore}
          onRetry={retryCoreInventory}
        />
      ) : (
        <section
          aria-label="Tổng quan kho nguyên liệu"
          className="grid grid-cols-2 lg:grid-cols-4 gap-3"
        >
        <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[92px]">
          <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">
            Nguyên liệu hoạt động
          </span>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-2xl sm:text-[28px] font-bold text-[#1E2521] tabular-nums leading-none">
              {kpis.activeCount}
            </span>
            <span className="text-xs text-[#315C48] font-medium tabular-nums">
              {kpis.normal} ổn định
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[92px]">
          <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">
            Cảnh báo tồn kho
          </span>
          <div className="mt-2 flex items-baseline gap-3 tabular-nums">
            <span className="text-2xl sm:text-[28px] font-bold text-[#B83232] leading-none">
              {kpis.out}
              <span className="ml-1 text-xs font-medium text-[#6C7670]">hết</span>
            </span>
            <span className="text-2xl sm:text-[28px] font-bold text-[#9A5008] leading-none">
              {kpis.low}
              <span className="ml-1 text-xs font-medium text-[#6C7670]">sắp hết</span>
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[92px]">
          <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">
            Chi phí nhập tháng này
          </span>
          <div className="mt-2">
            <span className="text-xl sm:text-2xl font-bold text-[#315C48] tabular-nums leading-none">
              {formatVND(kpis.monthInCost)}
            </span>
          </div>
        </div>

        <div className="rounded-xl bg-white border border-[#DCDCD3] px-4 py-3.5 sm:px-5 sm:py-4 flex flex-col justify-between min-h-[92px]">
          <span className="text-xs sm:text-[13px] font-medium text-[#5A645E]">
            Kiểm kê chờ duyệt
          </span>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span
              className={`text-2xl sm:text-[28px] font-bold tabular-nums leading-none ${
                kpis.pendingStocktakes > 0 ? 'text-[#9A5008]' : 'text-[#1E2521]'
              }`}
            >
              {kpis.pendingStocktakes}
            </span>
            {kpis.pendingStocktakes > 0 ? (
              <button
                type="button"
                onClick={() => setTab('stocktake')}
                className="text-xs font-semibold text-[#315C48] hover:underline cursor-pointer"
              >
                {isOwner ? 'Xem & duyệt' : 'Xem phiếu chờ'}
              </button>
            ) : (
              <span className="text-xs text-[#4A544E]">Không có phiếu chờ</span>
            )}
          </div>
        </div>
        </section>
      )}

      {/* Tabs */}
      {!coreInventoryLoading && !coreInventoryError && (
      <div>
        <SegmentedTabs
          layoutId="inventory-view-tab"
          ariaLabel="Chức năng kho nguyên liệu"
          value={tab}
          onChange={setTab}
          options={tabOptions}
        />
      </div>
      )}

      {/* TAB 2: QUẦY LINE TỰ PHỤC VỤ */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'line' && (
        <LineCounterPanel canInOut={canInOut} />
      )}

      {/* TAB 1: STOCK & INGREDIENT CATALOG */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'stock' && (
        <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
          <div className="p-4 border-b border-[#EFEFEA] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar flex-nowrap">
              <button
                type="button"
                onClick={() => setCategoryFilter('all')}
                className={`shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-medium border cursor-pointer transition-colors ${
                  categoryFilter === 'all'
                    ? 'bg-[#E9F0EA] border-[#B8D1BE] text-[#254737] font-semibold'
                    : 'bg-white border-[#E2E4DE] text-[#4A544E] hover:bg-[#FAF9F6]'
                }`}
              >
                Tất cả nhóm
              </button>
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`shrink-0 rounded-lg px-3 py-1.5 text-[13px] font-medium border cursor-pointer transition-colors ${
                    categoryFilter === cat
                      ? 'bg-[#E9F0EA] border-[#B8D1BE] text-[#254737] font-semibold'
                      : 'bg-white border-[#E2E4DE] text-[#4A544E] hover:bg-[#FAF9F6]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 shrink-0">
              <div className="relative w-full sm:w-56">
                <Search
                  className="h-4 w-4 text-[#5A645E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Tìm tên nguyên liệu…"
                  className="w-full h-9 rounded-lg bg-[#F7F7F4] border border-[#E4E6E1] pl-9 pr-3 text-sm text-[#1E2521] placeholder:text-[#6B746F] focus-visible:bg-white focus-visible:border-[#315C48] focus-visible:outline-none"
                />
              </div>
              {isOwner && (
                <Button
                  variant="subtle"
                  size="sm"
                  leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
                  onClick={() => {
                    setEditingIng(null);
                    setIngModalOpen(true);
                  }}
                  className="shrink-0"
                >
                  Thêm nguyên liệu
                </Button>
              )}
            </div>
          </div>

          {/* Mobile & Narrow Tablet Card List (zero horizontal scroll) */}
          <div className="lg:hidden divide-y divide-[#ECEEE9]">
            {filteredIngredients.length === 0 ? (
              <div className="py-10 px-4 text-center text-sm text-[#4A544E]">
                Không tìm thấy nguyên liệu phù hợp.
              </div>
            ) : (
              filteredIngredients.map((ing) => {
                const alertState = getStockAlertState(ing);
                const inactive = ing.status === 'inactive';
                return (
                  <div
                    key={ing.id}
                    className={`p-4 space-y-3 ${inactive ? 'bg-[#FAF9F6] opacity-70' : 'bg-white'}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[15px] text-[#1E2521] leading-snug">
                          {ing.name}
                        </div>
                        <div className="mt-0.5 text-xs text-[#4A544E] tabular-nums">
                          {ing.code} · {ing.category}
                          {inactive ? ' · Ngừng dùng' : ''}
                        </div>
                      </div>
                      <div className="shrink-0">
                        {inactive ? (
                          <span className="inline-flex rounded-md bg-[#ECECE6] px-2 py-0.5 text-xs font-medium text-[#4A544E]">
                            Ngừng dùng
                          </span>
                        ) : (
                          <StockStatePill state={alertState} />
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-3 tabular-nums">
                      <div>
                        <span className="block text-xs text-[#5A645E]">Tồn hiện tại</span>
                        <span className="mt-0.5 block text-base font-bold text-[#1E2521]">
                          {ing.current_stock}{' '}
                          <span className="text-xs font-normal text-[#4A544E]">{ing.unit}</span>
                        </span>
                      </div>
                      <div>
                        <span className="block text-xs text-[#5A645E]">Ngưỡng tối thiểu</span>
                        <span className="mt-0.5 block text-base font-semibold text-[#4A544E]">
                          {ing.min_stock}{' '}
                          <span className="text-xs font-normal">{ing.unit}</span>
                        </span>
                      </div>
                    </div>

                    {isOwner && (
                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingIng(ing);
                            setIngModalOpen(true);
                          }}
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#D7DBD4] bg-white px-3 text-[13px] font-medium text-[#244736] active:bg-[#E9F0EA] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Sửa
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (inactive) {
                              handleToggleIngredient(ing);
                            } else {
                              setConfirmDeactivateIng(ing);
                            }
                          }}
                          className="h-9 inline-flex items-center justify-center rounded-lg border border-[#E2E4DE] bg-[#FAF9F6] px-3 text-[13px] font-medium text-[#4A544E] active:bg-[#EFEFEA] cursor-pointer"
                        >
                          {inactive ? 'Mở lại' : 'Ngừng dùng'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#ECEEE9] bg-[#F7F7F4] text-xs font-semibold text-[#5A645E]">
                  <th className="py-3 px-4 whitespace-nowrap">Nguyên liệu</th>
                  <th className="py-3 px-4 whitespace-nowrap">Nhóm</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Tồn hiện tại</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Ngưỡng tối thiểu</th>
                  <th className="py-3 px-4 whitespace-nowrap">Trạng thái</th>
                  {isOwner && (
                    <th className="py-3 px-4 text-right whitespace-nowrap">Thao tác</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EFEA] text-sm">
                {filteredIngredients.length === 0 ? (
                  <tr>
                    <td
                      colSpan={isOwner ? 6 : 5}
                      className="py-10 px-4 text-center text-sm text-[#4A544E]"
                    >
                      Không tìm thấy nguyên liệu phù hợp.
                    </td>
                  </tr>
                ) : (
                  filteredIngredients.map((ing) => {
                  const alertState = getStockAlertState(ing);
                  const inactive = ing.status === 'inactive';
                  return (
                    <tr
                      key={ing.id}
                      className={inactive ? 'bg-[#FAF9F6] opacity-65' : 'hover:bg-[#FAF9F6]'}
                    >
                      <td className="py-3.5 px-4">
                        <span className="font-semibold text-[#1E2521] block">
                          {ing.name}
                        </span>
                        <span className="text-xs text-[#4A544E] tabular-nums">
                          {ing.code} {inactive ? '(Ngừng dùng)' : ''}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-[13px] font-medium text-[#3C4540]">
                        {ing.category}
                      </td>
                      <td className="py-3.5 px-4 text-right font-bold tabular-nums whitespace-nowrap text-[#1E2521]">
                        {ing.current_stock}{' '}
                        <span className="font-normal text-[13px] text-[#4A544E]">{ing.unit}</span>
                      </td>
                      <td className="py-3.5 px-4 text-right text-[13px] tabular-nums whitespace-nowrap text-[#4A544E]">
                        {ing.min_stock} {ing.unit}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {inactive ? (
                          <span className="inline-flex rounded-md bg-[#ECECE6] px-2 py-0.5 text-xs font-medium text-[#4A544E]">
                            Ngừng dùng
                          </span>
                        ) : (
                          <StockStatePill state={alertState} />
                        )}
                      </td>
                      {isOwner && (
                        <td className="py-3.5 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingIng(ing);
                                setIngModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[#244736] hover:bg-[#E9F0EA] cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Sửa
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (inactive) {
                                  handleToggleIngredient(ing);
                                } else {
                                  setConfirmDeactivateIng(ing);
                                }
                              }}
                              className="inline-flex items-center rounded-md px-2.5 py-1.5 text-[13px] font-medium text-[#4A544E] hover:bg-[#F0EFEA] cursor-pointer"
                            >
                              {inactive ? 'Mở lại' : 'Ngừng dùng'}
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                }))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: STOCK IN HISTORY */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'stock_in' && (
        <div className="space-y-3">
          {stockInQuery.isLoading ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Đang tải lịch sử nhập kho…
            </div>
          ) : stockInList.length === 0 ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Chưa có phiếu nhập kho nào.
            </div>
          ) : (
            stockInList.map((v) => {
              const isCancelled = v.status === 'cancelled';
              return (
                <div
                  key={v.id}
                  className={`rounded-xl bg-white border overflow-hidden ${
                    isCancelled ? 'border-[#E8C5C5]' : 'border-[#E4E6E1]'
                  }`}
                >
                  <div
                    className={`px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2 text-xs ${
                      isCancelled
                        ? 'bg-[#FFF7F7] border-[#F1DCDC]'
                        : 'bg-[#F7F7F4] border-[#EFEFEA]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-bold text-[#1E2521] tabular-nums">
                        {v.voucher_code}
                      </span>
                      {isCancelled && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#FDF0F0] border border-[#F2C6C6] px-2 py-0.5 text-[11px] font-semibold text-[#B02A2A] whitespace-nowrap">
                          <span className="h-1.5 w-1.5 rounded-full bg-[#C93636]" aria-hidden="true" />
                          Đã hủy
                        </span>
                      )}
                      <span className="text-[#5A645E] tabular-nums">
                        {formatDateTimeHCM(v.occurred_at)}
                      </span>
                      <span className="text-[#4D5651]">Người nhập: {v.created_by_name}</span>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <span
                        className={`text-sm font-bold tabular-nums ${
                          isCancelled
                            ? 'text-[#8A6D6D] line-through'
                            : 'text-[#315C48]'
                        }`}
                      >
                        Tổng: {formatVND(v.total_cost_vnd)}
                      </span>
                      {isOwner && !isCancelled && (
                        <button
                          type="button"
                          onClick={() => {
                            setCancelStockInTarget(v);
                            setCancelStockInReason('');
                            setCancelStockInError(null);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[#E5BABA] bg-white px-2.5 py-1 text-xs font-medium text-[#B02A2A] hover:bg-[#FDF0F0] transition-colors cursor-pointer whitespace-nowrap"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Hủy phiếu
                        </button>
                      )}
                    </div>
                  </div>
                  <div className={`divide-y divide-[#F2F2EC] ${isCancelled ? 'opacity-70' : ''}`}>
                    {v.items.map((it, idx) => (
                      <div
                        key={`${v.id}-${idx}`}
                        className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-sm"
                      >
                        <div>
                          <span className="font-medium text-[#1E2521]">{it.ingredient_name}</span>
                          <span className="ml-2 text-xs text-[#6C7670]">{it.category}</span>
                        </div>
                        <div className="flex items-center gap-4 text-xs sm:text-sm tabular-nums">
                          <span className="font-semibold text-[#1E2521]">
                            +{it.quantity} {it.unit}
                          </span>
                          <span className="text-[#5A645E]">
                            × {formatVND(it.unit_price_vnd)}
                          </span>
                          <span
                            className={`font-semibold ${
                              isCancelled ? 'text-[#8A6D6D] line-through' : 'text-[#315C48]'
                            }`}
                          >
                            {formatVND(it.line_total_vnd)}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  {v.note && (
                    <div className="px-4 py-2 bg-[#FAF9F6] border-t border-[#F0EFEA] text-xs text-[#5A645E]">
                      Ghi chú: {v.note}
                    </div>
                  )}
                  {isCancelled && (
                    <div className="px-4 py-2.5 bg-[#FFF7F7] border-t border-[#F1DCDC] text-xs text-[#8E2A2A] space-y-0.5">
                      <div>
                        Đã hủy bởi <strong>{v.cancelled_by_name ?? 'Chủ quán'}</strong>
                        {v.cancelled_at ? ` - ${formatDateTimeHCM(v.cancelled_at)}` : ''}
                      </div>
                      {v.cancel_reason && (
                        <div>Lý do hủy: {v.cancel_reason}</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: STOCK OUT HISTORY */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'stock_out' && (
        <div className="space-y-3">
          {stockOutQuery.isLoading ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Đang tải lịch sử xuất kho…
            </div>
          ) : stockOutQuery.isError ? (
            <ErrorStateCard
              title="Không thể tải lịch sử xuất kho"
              error={stockOutQuery.error}
              retrying={stockOutQuery.isFetching}
              onRetry={() => void stockOutQuery.refetch()}
            />
          ) : stockOutList.length === 0 ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Chưa có phiếu xuất kho nào.
            </div>
          ) : (
            stockOutList.map((v) => (
              <div
                key={v.id}
                className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden"
              >
                <div className="px-4 py-3 bg-[#F7F7F4] border-b border-[#EFEFEA] flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="font-bold text-[#1E2521] tabular-nums">
                      {v.voucher_code}
                    </span>
                    <span className="text-[#5A645E] tabular-nums">
                      {formatDateTimeHCM(v.occurred_at)}
                    </span>
                    <span className="text-[#4D5651]">Người xuất: {v.created_by_name}</span>
                  </div>
                  <span className="font-medium text-[#1E2521]">
                    <span className="font-normal text-[#5A645E]">Lý do: </span>
                    {v.reason}
                  </span>
                </div>
                <div className="divide-y divide-[#F2F2EC]">
                  {v.items.map((it, idx) => (
                    <div
                      key={`${v.id}-${idx}`}
                      className="px-4 py-2.5 flex items-center justify-between gap-2 text-sm"
                    >
                      <div>
                        <span className="font-medium text-[#1E2521]">{it.ingredient_name}</span>
                        <span className="ml-2 text-xs text-[#6C7670]">{it.category}</span>
                      </div>
                      <span className="font-semibold text-[#B83232] tabular-nums">
                        -{it.quantity} {it.unit}
                      </span>
                    </div>
                  ))}
                </div>
                {v.note && (
                  <div className="px-4 py-2 bg-[#FAF9F6] border-t border-[#F0EFEA] text-xs text-[#5A645E]">
                    Ghi chú: {v.note}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 4: STOCKTAKE & OWNER APPROVAL */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'stocktake' && (
        <div className="space-y-3">
          {stocktakesQuery.isLoading ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Đang tải danh sách phiếu kiểm kê…
            </div>
          ) : stocktakes.length === 0 ? (
            <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
              Chưa có phiếu kiểm kê nào.
            </div>
          ) : (
            stocktakes.map((k) => {
              const diffCount = k.items.filter((it) => it.difference !== 0).length;
              return (
                <div
                  key={k.id}
                  className="rounded-xl bg-white border border-[#E4E6E1] p-4 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-[#1E2521] tabular-nums">
                          {k.stocktake_code}
                        </span>
                        <StocktakeStatusPill status={k.status} />
                        <span className="text-xs font-medium text-[#4A544E] tabular-nums">
                          {k.items.length} nguyên liệu,{' '}
                          {diffCount > 0 ? `${diffCount} món lệch` : 'khớp toàn bộ'}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[#5A645E] tabular-nums">
                        Người kiểm kê: {k.created_by_name} - {formatDateTimeHCM(k.occurred_at)}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {k.status === 'draft' && (isOwner || k.created_by_id === user.id) && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => handleSubmitDraftStocktake(k)}
                        >
                          Gửi duyệt
                        </Button>
                      )}
                      {k.status === 'pending' && isOwner && (
                        <Button
                          variant="primary"
                          size="sm"
                          onClick={() => setReviewTarget(k)}
                        >
                          Xem & Duyệt
                        </Button>
                      )}
                    </div>
                  </div>

                  <div className="rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] divide-y divide-[#E6E8E2]">
                    {k.items.map((item) => (
                      <div
                        key={item.ingredient_id}
                        className="p-3 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_104px_104px_112px] sm:items-center gap-2.5 sm:gap-3 text-xs tabular-nums"
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-sm text-[#1E2521] block truncate">
                            {item.ingredient_name}
                          </span>
                          <span className="text-[#5A645E]">
                            Lý do: {item.reason || 'Không có'}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 sm:contents">
                          <div className="sm:text-right">
                            <span className="text-[#626B66] block">Hệ thống</span>
                            <strong className="text-[#1E2521] whitespace-nowrap">
                              {item.system_stock_at_count} {item.unit}
                            </strong>
                          </div>
                          <div className="sm:text-right">
                            <span className="text-[#626B66] block">Thực tế</span>
                            <strong className="text-[#315C48] whitespace-nowrap">
                              {item.actual_stock} {item.unit}
                            </strong>
                          </div>
                          <div className="sm:text-right">
                            <span className="text-[#626B66] block">Chênh lệch</span>
                            <strong
                              className={`whitespace-nowrap ${
                                item.difference < 0
                                  ? 'text-[#B83232]'
                                  : item.difference > 0
                                    ? 'text-[#315C48]'
                                    : 'text-[#5A645E]'
                              }`}
                            >
                              {item.difference > 0 ? `+${item.difference}` : item.difference}{' '}
                              {item.unit}
                            </strong>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {k.note && (
                    <p className="text-xs text-[#4D5651]">
                      <strong>Ghi chú phiếu:</strong> {k.note}
                    </p>
                  )}

                  {k.reviewed_by_name && (
                    <p className="text-xs text-[#5A645E] pt-2 border-t border-[#F0EFEA] tabular-nums">
                      {k.status === 'approved' ? 'Người duyệt:' : 'Người từ chối:'}{' '}
                      <strong>{k.reviewed_by_name}</strong> -{' '}
                      {k.reviewed_at ? formatDateTimeHCM(k.reviewed_at) : '-'}
                      {k.review_note ? ` (${k.review_note})` : ''}
                    </p>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 5: STOCK SUMMARY (OWNER ONLY — matches Excel Sheet 4) */}
      {!coreInventoryLoading && !coreInventoryError && tab === 'summary' && isOwner && (
        monthReportQuery.isLoading ? (
          <div className="rounded-xl bg-white border border-[#E4E6E1] py-12 text-center text-sm text-[#5A645E]">
            Đang tải Sổ Nhập - Xuất - Tồn…
          </div>
        ) : monthReportQuery.isError || !monthReport ? (
          <ErrorStateCard
            title="Không thể tải Sổ Nhập - Xuất - Tồn"
            error={monthReportQuery.error}
            retrying={monthReportQuery.isFetching}
            onRetry={() => void monthReportQuery.refetch()}
          />
        ) : (
        <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
          <div className="p-4 border-b border-[#EFEFEA] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 text-sm w-full sm:w-auto">
              <span className="text-xs font-semibold text-[#5A645E]">Khoảng thời gian:</span>
              <div className="grid grid-cols-[1fr_auto_1fr] sm:flex items-center gap-2">
                <input
                  type="date"
                  value={summaryFrom}
                  onChange={(e) => setSummaryFrom(e.target.value)}
                  aria-label="Từ ngày"
                  className="h-9 w-full sm:w-auto rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm tabular-nums"
                />
                <span className="text-xs text-[#6C7670] text-center">đến</span>
                <input
                  type="date"
                  value={summaryTo}
                  onChange={(e) => setSummaryTo(e.target.value)}
                  aria-label="Đến ngày"
                  className="h-9 w-full sm:w-auto rounded-lg border border-[#D7DBD4] bg-white px-2.5 text-sm tabular-nums"
                />
              </div>
            </div>
            <span className="text-xs text-[#5A645E]">
              Tồn cuối = Tồn đầu + Nhập - Xuất + Điều chỉnh tăng - Điều chỉnh giảm
            </span>
          </div>

          {/* Mobile & Tablet Stacked Cards */}
          <div className="lg:hidden divide-y divide-[#ECEEE9]">
            {monthReport.stock_summary.map((row) => (
              <div key={row.ingredient_id} className="p-4 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-[15px] text-[#1E2521] block leading-snug">
                      {row.ingredient_name}
                    </span>
                    <span className="text-xs text-[#5A645E]">
                      Đơn vị: {row.unit}
                      {row.ingredient_status === 'inactive' ? ' · Ngừng dùng' : ''}
                    </span>
                  </div>
                  <div className="shrink-0 rounded-lg bg-[#EDF2EE] px-2.5 py-1 text-right tabular-nums">
                    <span className="block text-[11px] text-[#4A544E]">Tồn cuối kỳ</span>
                    <strong className="text-sm font-bold text-[#244736]">
                      {row.closing_stock} {row.unit}
                    </strong>
                  </div>
                </div>

                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 rounded-lg bg-[#F7F7F4] border border-[#EAEBE5] p-2.5 text-xs tabular-nums">
                  <div>
                    <span className="block text-[#5A645E]">Tồn đầu</span>
                    <strong className="text-[#1E2521]">{row.opening_stock}</strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Tổng nhập</span>
                    <strong className="text-[#315C48]">
                      {row.total_in > 0 ? `+${row.total_in}` : 0}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Tổng xuất</span>
                    <strong className="text-[#B83232]">
                      {row.total_out > 0 ? `-${row.total_out}` : 0}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Tăng kiểm kê</span>
                    <strong className="text-[#315C48]">{row.adjust_increase}</strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Giảm kiểm kê</span>
                    <strong className="text-[#9A5008]">{row.adjust_decrease}</strong>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Desktop Table */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#ECEEE9] bg-[#F7F7F4] text-xs font-semibold text-[#5A645E]">
                  <th className="py-3 px-4">Nguyên liệu</th>
                  <th className="py-3 px-3 text-center whitespace-nowrap">Đơn vị</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Tồn đầu kỳ</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Tổng nhập</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Tổng xuất</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Tăng kiểm kê</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Giảm kiểm kê</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Tồn cuối kỳ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EFEA] text-sm tabular-nums">
                {monthReport.stock_summary.map((row) => (
                  <tr key={row.ingredient_id} className="hover:bg-[#FAF9F6]">
                    <td className="py-3 px-4 font-medium text-[#1E2521]">
                      {row.ingredient_name}
                      {row.ingredient_status === 'inactive' && (
                        <span className="ml-1.5 text-xs text-[#6C7670]">(Ngừng dùng)</span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-center text-xs text-[#5A645E]">
                      {row.unit}
                    </td>
                    <td className="py-3 px-3 text-right">{row.opening_stock}</td>
                    <td className="py-3 px-3 text-right text-[#315C48] font-medium">
                      {row.total_in > 0 ? `+${row.total_in}` : 0}
                    </td>
                    <td className="py-3 px-3 text-right text-[#B83232] font-medium">
                      {row.total_out > 0 ? `-${row.total_out}` : 0}
                    </td>
                    <td className="py-3 px-3 text-right text-[#315C48]">
                      {row.adjust_increase}
                    </td>
                    <td className="py-3 px-3 text-right text-[#9A5008]">
                      {row.adjust_decrease}
                    </td>
                    <td className="py-3 px-4 text-right font-bold text-[#1E2521]">
                      {row.closing_stock}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        )
      )}

      {/* Modals */}
      <IngredientFormModal
        open={ingModalOpen}
        editing={editingIng}
        actor={user}
        onClose={() => setIngModalOpen(false)}
        onSaved={bump}
      />
      <StockInModal
        open={stockInOpen}
        ingredients={ingredients}
        actor={user}
        onClose={() => setStockInOpen(false)}
        onSaved={bump}
      />
      <StockOutModal
        open={stockOutOpen}
        ingredients={ingredients}
        actor={user}
        onClose={() => setStockOutOpen(false)}
        onSaved={bump}
      />
      <CreateStocktakeModal
        open={stocktakeOpen}
        ingredients={ingredients}
        actor={user}
        onClose={() => setStocktakeOpen(false)}
        onSaved={bump}
      />
      <ReviewStocktakeModal
        voucher={reviewTarget}
        ingredients={ingredients}
        actor={user}
        onClose={() => setReviewTarget(null)}
        onReviewed={bump}
      />
      {isOwner && (
        <ExportInventoryExcelModal
          open={exportOpen}
          actor={user}
          ingredients={ingredients}
          accounts={accounts}
          onClose={() => setExportOpen(false)}
        />
      )}

      {/* Confirmation before deactivating an ingredient (prevents misclicks) */}
      <Modal
        open={Boolean(confirmDeactivateIng)}
        onClose={() => setConfirmDeactivateIng(null)}
        title="Xác nhận ngừng dùng nguyên liệu"
        subtitle={
          confirmDeactivateIng
            ? `${confirmDeactivateIng.name} (${confirmDeactivateIng.code})`
            : undefined
        }
        maxWidthClass="sm:max-w-md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => setConfirmDeactivateIng(null)}
              className="w-full sm:w-auto"
            >
              Quay lại
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (confirmDeactivateIng) {
                  handleToggleIngredient(confirmDeactivateIng);
                  setConfirmDeactivateIng(null);
                }
              }}
              className="w-full sm:w-auto"
            >
              Xác nhận ngừng dùng
            </Button>
          </>
        }
      >
        <p className="text-sm text-[#4A544E] leading-relaxed">
          Nguyên liệu này sẽ ẩn khỏi danh sách nhập/xuất mới nhưng toàn bộ lịch sử trước đây vẫn được giữ nguyên trong báo cáo. Bạn có thể bấm <strong>Mở lại</strong> bất cứ lúc nào.
        </p>
      </Modal>

      {/* Confirmation modal for Owner cancelling a Stock-In voucher */}
      <Modal
        open={Boolean(cancelStockInTarget)}
        onClose={() => {
          if (!cancellingStockIn) {
            setCancelStockInTarget(null);
            setCancelStockInReason('');
            setCancelStockInError(null);
          }
        }}
        title="Xác nhận hủy phiếu nhập kho"
        subtitle={
          cancelStockInTarget
            ? `${cancelStockInTarget.voucher_code} - ${formatDateTimeHCM(cancelStockInTarget.occurred_at)}`
            : undefined
        }
        maxWidthClass="sm:max-w-lg"
        footer={
          <>
            <Button
              variant="secondary"
              disabled={cancellingStockIn}
              onClick={() => {
                setCancelStockInTarget(null);
                setCancelStockInReason('');
                setCancelStockInError(null);
              }}
              className="w-full sm:w-auto"
            >
              Quay lại
            </Button>
            <Button
              variant="danger"
              disabled={cancellingStockIn}
              onClick={async () => {
                if (!cancelStockInTarget) return;
                const reason = cancelStockInReason.trim();
                if (reason.length < 3) {
                  setCancelStockInError('Vui lòng nhập lý do hủy phiếu (ít nhất 3 ký tự).');
                  return;
                }
                setCancelStockInError(null);
                setCancellingStockIn(true);
                try {
                  await operationsRepository.cancelStockIn({
                    voucher_id: cancelStockInTarget.id,
                    reason,
                  });
                  showToast({
                    kind: 'success',
                    title: `Đã hủy phiếu ${cancelStockInTarget.voucher_code}`,
                    description: 'Tồn kho trong và chi phí nguyên liệu đã được tự động trừ lại.',
                  });
                  setCancelStockInTarget(null);
                  setCancelStockInReason('');
                  bump();
                  void queryClient.invalidateQueries({ queryKey: ['reports'] });
                } catch (err) {
                  setCancelStockInError(
                    normalizeClientError(err, 'Không thể hủy phiếu nhập kho.')
                  );
                } finally {
                  setCancellingStockIn(false);
                }
              }}
              className="w-full sm:w-auto"
            >
              {cancellingStockIn ? 'Đang hủy...' : 'Xác nhận hủy phiếu'}
            </Button>
          </>
        }
      >
        {cancelStockInTarget && (
          <div className="space-y-4">
            <div className="rounded-lg border border-[#F1DCDC] bg-[#FFF7F7] px-3.5 py-3 text-xs text-[#6B2D2D] leading-relaxed">
              Phiếu <strong>{cancelStockInTarget.voucher_code}</strong> sẽ chuyển sang trạng thái{' '}
              <strong>Đã hủy</strong> (vẫn giữ nguyên lịch sử để đối soát). Hệ thống sẽ trừ lại
              tồn kho các món bên dưới và loại{' '}
              <strong className="tabular-nums">
                {formatVND(cancelStockInTarget.total_cost_vnd)}
              </strong>{' '}
              khỏi chi phí trong Báo cáo Lợi nhuận.
            </div>

            <div className="rounded-lg border border-[#E4E6E1] divide-y divide-[#EFEFEA] text-sm">
              {cancelStockInTarget.items.map((it, idx) => {
                const ing = ingredients.find((x) => x.id === it.ingredient_id);
                const isShort = ing ? ing.current_stock < it.quantity : false;
                return (
                  <div
                    key={`${cancelStockInTarget.id}-cancel-${idx}`}
                    className="px-3.5 py-2 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-[#1E2521]">{it.ingredient_name}</span>
                      {isShort && ing && (
                        <div className="text-[11px] text-[#9A5B13]">
                          Tồn hiện tại: {ing.current_stock} {it.unit} (sẽ đưa về 0)
                        </div>
                      )}
                    </div>
                    <span className="shrink-0 text-xs sm:text-sm font-semibold text-[#B02A2A] tabular-nums">
                      -{it.quantity} {it.unit}
                    </span>
                  </div>
                );
              })}
            </div>

            {(() => {
              const shortItems = cancelStockInTarget.items
                .map((it) => {
                  const ing = ingredients.find((x) => x.id === it.ingredient_id);
                  if (!ing || ing.current_stock >= it.quantity) return null;
                  return { item: it, current: ing.current_stock };
                })
                .filter((x): x is NonNullable<typeof x> => x !== null);
              if (shortItems.length === 0) return null;
              return (
                <div className="rounded-lg border border-[#F0D5A8] bg-[#FFF8EB] px-3.5 py-2.5 text-xs text-[#8A5210] leading-relaxed space-y-1.5">
                  <div>
                    <strong>Lưu ý ({shortItems.length} món không đủ tồn để trừ lại):</strong>{' '}
                    Các món dưới đây sẽ được đưa về <strong>0</strong> khi hủy. Sau khi hủy, bạn nên kiểm kê lại đúng các món này:
                  </div>
                  <ul className="list-disc pl-4 space-y-0.5 font-medium">
                    {shortItems.map(({ item, current }, idx) => (
                      <li key={`${cancelStockInTarget.id}-short-${idx}`}>
                        {item.ingredient_name}: còn {current} {item.unit} / cần trừ {item.quantity} {item.unit} (sẽ về 0)
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}

            <div>
              <label
                htmlFor="cancel-stock-in-reason"
                className="block text-xs font-semibold text-[#1E2521] mb-1.5"
              >
                Lý do hủy phiếu <span className="text-[#B02A2A]">*</span>
              </label>
              <textarea
                id="cancel-stock-in-reason"
                rows={3}
                value={cancelStockInReason}
                onChange={(e) => {
                  setCancelStockInReason(e.target.value);
                  if (cancelStockInError) setCancelStockInError(null);
                }}
                placeholder="VD: Nhân viên nhập dư 50 gói trà, sẽ nhập lại phiếu đúng"
                className="w-full rounded-lg border border-[#DCDCD3] bg-white px-3 py-2 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
              />
            </div>

            {cancelStockInError && (
              <div
                role="alert"
                className="rounded-lg border border-[#F2C6C6] bg-[#FDF0F0] px-3 py-2 text-xs text-[#B02A2A]"
              >
                {cancelStockInError}
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
