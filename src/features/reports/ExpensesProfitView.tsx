'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Pencil, Plus, RefreshCw, Settings2, Trash2 } from 'lucide-react';
import { formatDateHCM, getHCMDateKey, serverClock } from '@/lib/time';
import { formatVND } from '@/lib/money';
import { fetchWithTimeout, normalizeClientError } from '@/lib/net/fetchClient';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { useToast } from '@/components/ui/ToastProvider';
import { exportProfitExcel } from './profitExcelExporter';

interface ExpenseCategory {
  id: string;
  name: string;
  is_default: boolean;
  active: boolean;
  sort_order: number;
}

interface ExpenseRecord {
  id: string;
  category_id: string | null;
  category_name: string;
  amount_vnd: number;
  expense_date: string;
  note: string;
  created_by_name: string;
}

interface ProfitReport {
  from: string;
  to: string;
  gross_revenue_vnd: number;
  refunds_vnd: number;
  net_revenue_vnd: number;
  ingredient_cost_vnd: number;
  payroll_cost_vnd: number;
  other_expenses_vnd: number;
  total_cost_vnd: number;
  estimated_profit_vnd: number;
  expense_breakdown: Array<{ category_name: string; total_vnd: number; count: number }>;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithTimeout(url, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    throw new Error(body.error || `Lỗi máy chủ (${res.status}).`);
  }
  return body as T;
}

export function ExpensesProfitView() {
  const queryClient = useQueryClient();
  const { showToast } = useToast();

  const todayKey = useMemo(() => getHCMDateKey(serverClock.nowDate()), []);
  const monthStart = `${todayKey.slice(0, 7)}-01`;

  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(todayKey);

  // Expense create/edit modal
  const [expenseModalOpen, setExpenseModalOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<ExpenseRecord | null>(null);
  const [formCategoryId, setFormCategoryId] = useState('');
  const [formAmount, setFormAmount] = useState('');
  const [formDate, setFormDate] = useState(todayKey);
  const [formNote, setFormNote] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);
  const [expenseError, setExpenseError] = useState<string | null>(null);

  // Category manager modal
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingCatName, setEditingCatName] = useState('');
  const [catBusy, setCatBusy] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const validRange = Boolean(fromDate && toDate && fromDate <= toDate);

  const categoriesQuery = useQuery({
    queryKey: ['expenses', 'categories'],
    queryFn: async () => {
      const data = await apiJson<{ categories: ExpenseCategory[] }>('/api/expenses/categories');
      return data.categories;
    },
    retry: false,
  });

  const expensesQuery = useQuery({
    queryKey: ['expenses', 'list', fromDate, toDate],
    enabled: validRange,
    queryFn: async () => {
      const data = await apiJson<{ expenses: ExpenseRecord[] }>(
        `/api/expenses?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`
      );
      return data.expenses;
    },
    retry: false,
  });

  const profitQuery = useQuery({
    queryKey: ['reports', 'profit', fromDate, toDate],
    enabled: validRange,
    queryFn: () =>
      apiJson<ProfitReport>(
        `/api/reports/profit?from=${encodeURIComponent(fromDate)}&to=${encodeURIComponent(toDate)}`
      ),
    retry: false,
  });

  const categories = categoriesQuery.data ?? [];
  const expenses = expensesQuery.data ?? [];
  const profit = profitQuery.data;

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['expenses'] });
    void queryClient.invalidateQueries({ queryKey: ['reports', 'profit'] });
  };

  const openCreateExpense = () => {
    setEditingExpense(null);
    setFormCategoryId(categories[0]?.id ?? '');
    setFormAmount('');
    setFormDate(todayKey);
    setFormNote('');
    setExpenseError(null);
    setExpenseModalOpen(true);
  };

  const openEditExpense = (row: ExpenseRecord) => {
    setEditingExpense(row);
    setFormCategoryId(row.category_id ?? categories[0]?.id ?? '');
    setFormAmount(String(row.amount_vnd));
    setFormDate(row.expense_date);
    setFormNote(row.note ?? '');
    setExpenseError(null);
    setExpenseModalOpen(true);
  };

  const handleSaveExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingExpense) return;
    const amt = Math.round(Number(formAmount));
    if (!formCategoryId) {
      setExpenseError('Vui lòng chọn danh mục chi phí.');
      return;
    }
    if (!Number.isFinite(amt) || amt <= 0) {
      setExpenseError('Vui lòng nhập số tiền lớn hơn 0.');
      return;
    }
    setExpenseError(null);
    setSavingExpense(true);
    try {
      if (editingExpense) {
        await apiJson('/api/expenses', {
          method: 'PATCH',
          body: JSON.stringify({
            id: editingExpense.id,
            category_id: formCategoryId,
            amount_vnd: amt,
            expense_date: formDate,
            note: formNote.trim(),
          }),
        });
        showToast({ kind: 'success', title: 'Đã cập nhật khoản chi phí' });
      } else {
        await apiJson('/api/expenses', {
          method: 'POST',
          body: JSON.stringify({
            category_id: formCategoryId,
            amount_vnd: amt,
            expense_date: formDate,
            note: formNote.trim(),
          }),
        });
        showToast({ kind: 'success', title: 'Đã thêm khoản chi phí mới' });
      }
      setExpenseModalOpen(false);
      refreshAll();
    } catch (err) {
      setExpenseError(normalizeClientError(err, 'Không thể lưu khoản chi phí.'));
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (row: ExpenseRecord) => {
    if (!window.confirm(`Xóa khoản chi "${row.category_name}" (${formatVND(row.amount_vnd)})?`)) {
      return;
    }
    try {
      await apiJson('/api/expenses', {
        method: 'DELETE',
        body: JSON.stringify({ id: row.id }),
      });
      showToast({ kind: 'info', title: 'Đã xóa khoản chi phí' });
      refreshAll();
    } catch (err) {
      showToast({
        kind: 'error',
        title: normalizeClientError(err, 'Không thể xóa khoản chi phí.'),
      });
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (catBusy || !newCatName.trim()) return;
    setCatBusy(true);
    setCatError(null);
    try {
      await apiJson('/api/expenses/categories', {
        method: 'POST',
        body: JSON.stringify({ name: newCatName.trim() }),
      });
      setNewCatName('');
      showToast({ kind: 'success', title: 'Đã thêm danh mục chi phí' });
      refreshAll();
    } catch (err) {
      setCatError(normalizeClientError(err, 'Không thể thêm danh mục.'));
    } finally {
      setCatBusy(false);
    }
  };

  const handleRenameCategory = async (id: string) => {
    if (catBusy || !editingCatName.trim()) return;
    setCatBusy(true);
    setCatError(null);
    try {
      await apiJson('/api/expenses/categories', {
        method: 'PATCH',
        body: JSON.stringify({ id, name: editingCatName.trim() }),
      });
      setEditingCatId(null);
      setEditingCatName('');
      showToast({ kind: 'success', title: 'Đã đổi tên danh mục' });
      refreshAll();
    } catch (err) {
      setCatError(normalizeClientError(err, 'Không thể đổi tên danh mục.'));
    } finally {
      setCatBusy(false);
    }
  };

  const handleDeleteCategory = async (cat: ExpenseCategory) => {
    if (!window.confirm(`Ẩn danh mục "${cat.name}"? Các khoản chi cũ vẫn được giữ nguyên.`)) {
      return;
    }
    setCatBusy(true);
    setCatError(null);
    try {
      await apiJson('/api/expenses/categories', {
        method: 'DELETE',
        body: JSON.stringify({ id: cat.id }),
      });
      showToast({ kind: 'info', title: `Đã xóa danh mục "${cat.name}"` });
      refreshAll();
    } catch (err) {
      setCatError(normalizeClientError(err, 'Không thể xóa danh mục.'));
    } finally {
      setCatBusy(false);
    }
  };

  const handleExportExcel = async () => {
    if (!profit || exporting) return;
    setExporting(true);
    try {
      await exportProfitExcel({
        ...profit,
        expenses,
      });
      showToast({
        kind: 'success',
        title: 'Đã xuất tệp Excel Chi phí & Lợi nhuận',
      });
    } catch (err) {
      showToast({
        kind: 'error',
        title: 'Không thể xuất tệp Excel',
        description: normalizeClientError(err, 'Vui lòng thử lại.'),
      });
    } finally {
      setExporting(false);
    }
  };

  const isLoading = profitQuery.isLoading || expensesQuery.isLoading;
  const loadError = profitQuery.error || expensesQuery.error || categoriesQuery.error;

  return (
    <div className="space-y-6">
      {/* Filter & Actions Bar */}
      <div className="rounded-xl border border-[#DCDCD3] bg-white p-4 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Từ ngày
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Đến ngày
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            />
          </div>
          {!validRange && (
            <p className="text-xs font-medium text-[#B02A2A]">
              Từ ngày phải nhỏ hơn hoặc bằng Đến ngày.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="subtle"
            size="sm"
            loading={exporting}
            disabled={!profit || isLoading}
            leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
            onClick={() => void handleExportExcel()}
          >
            Xuất Excel
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<Settings2 className="h-4 w-4" aria-hidden="true" />}
            onClick={() => {
              setCatError(null);
              setCatModalOpen(true);
            }}
          >
            Quản lý danh mục
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            leftIcon={<Plus className="h-4 w-4" aria-hidden="true" />}
            onClick={openCreateExpense}
          >
            Thêm chi phí
          </Button>
        </div>
      </div>

      {loadError ? (
        <div
          role="alert"
          className="rounded-xl border border-[#E5B8B8] bg-white p-5 space-y-3"
        >
          <p className="text-sm font-semibold text-[#9B2020]">
            Không thể tải dữ liệu Chi phí & Lợi nhuận
          </p>
          <p className="text-sm text-[#4A544E]">
            {normalizeClientError(loadError, 'Vui lòng thử lại sau ít phút.')}
          </p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            leftIcon={<RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={refreshAll}
          >
            Thử lại
          </Button>
        </div>
      ) : isLoading || !profit ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-24 rounded-xl bg-white border border-[#DCDCD3] animate-pulse" />
          ))}
        </div>
      ) : (
        <>
          {/* 5-KPI Profit & Cost Strip */}
          <section className="rounded-xl border border-[#DCDCD3] bg-[#E8E7E0] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-px overflow-hidden">
            <div className="bg-white px-4 py-4">
              <div className="text-xs font-medium text-[#4A544E]">Doanh thu thực thu</div>
              <div className="mt-2 text-2xl font-bold text-[#1E2521] tabular-nums">
                {formatVND(profit.net_revenue_vnd)}
              </div>
              <div className="mt-1 text-xs text-[#626B66] tabular-nums">
                Tổng thu {formatVND(profit.gross_revenue_vnd)}
              </div>
            </div>

            <div className="bg-white px-4 py-4">
              <div className="text-xs font-medium text-[#4A544E]">Chi phí nguyên liệu</div>
              <div className="mt-2 text-2xl font-bold text-[#1E2521] tabular-nums">
                {formatVND(profit.ingredient_cost_vnd)}
              </div>
              <div className="mt-1 text-xs text-[#626B66]">Từ phiếu nhập kho</div>
            </div>

            <div className="bg-white px-4 py-4">
              <div className="text-xs font-medium text-[#4A544E]">Chi phí lương</div>
              <div className="mt-2 text-2xl font-bold text-[#1E2521] tabular-nums">
                {formatVND(profit.payroll_cost_vnd)}
              </div>
              <div className="mt-1 text-xs text-[#626B66]">Theo ca làm hoàn thành</div>
            </div>

            <div className="bg-white px-4 py-4">
              <div className="text-xs font-medium text-[#4A544E]">Chi phí vận hành khác</div>
              <div className="mt-2 text-2xl font-bold text-[#1E2521] tabular-nums">
                {formatVND(profit.other_expenses_vnd)}
              </div>
              <div className="mt-1 text-xs text-[#626B66] tabular-nums">
                {expenses.length} khoản chi đã nhập
              </div>
            </div>

            <div className="bg-[#FAFBF9] px-4 py-4">
              <div className="text-xs font-semibold text-[#244736]">Lợi nhuận ước tính</div>
              <div
                className={`mt-2 text-2xl font-bold tabular-nums ${
                  profit.estimated_profit_vnd >= 0 ? 'text-[#244736]' : 'text-[#B02A2A]'
                }`}
              >
                {formatVND(profit.estimated_profit_vnd)}
              </div>
              <div className="mt-1 text-xs text-[#5A645E] tabular-nums">
                Tổng chi: {formatVND(profit.total_cost_vnd)}
              </div>
            </div>
          </section>

          {/* Breakdown by category (if any) */}
          {profit.expense_breakdown.length > 0 && (
            <section className="rounded-xl border border-[#DCDCD3] bg-white p-4 space-y-3">
              <h3 className="text-sm font-semibold text-[#1E2521]">
                Tổng hợp chi phí khác theo danh mục
              </h3>
              <div className="flex flex-wrap gap-2">
                {profit.expense_breakdown.map((b) => (
                  <div
                    key={b.category_name}
                    className="rounded-lg border border-[#E4E6E1] bg-[#FAF9F6] px-3 py-2 text-sm tabular-nums"
                  >
                    <span className="text-[#4A544E]">{b.category_name}: </span>
                    <strong className="text-[#1E2521]">{formatVND(b.total_vnd)}</strong>
                    <span className="text-xs text-[#626B66] ml-1">({b.count})</span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Expense list table (Desktop) & cards (Mobile) */}
          <section className="rounded-xl border border-[#DCDCD3] bg-white overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-[#ECEEE9] flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
              <h3 className="text-sm font-semibold text-[#1E2521]">
                Danh sách khoản chi phí ({expenses.length})
              </h3>
              <span className="text-xs text-[#5A645E] tabular-nums">
                Công thức: Lợi nhuận = Doanh thu − Tổng chi phí
              </span>
            </div>

            {expenses.length === 0 ? (
              <div className="p-8 text-center text-sm text-[#4A544E]">
                Chưa có khoản chi phí nào trong khoảng thời gian này. Bấm <strong>Thêm chi phí</strong> để ghi nhận.
              </div>
            ) : (
              <>
                {/* Mobile Cards */}
                <div className="md:hidden divide-y divide-[#ECEEE9]">
                  {expenses.map((row) => (
                    <div key={row.id} className="p-4 space-y-2.5">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-[15px] text-[#1E2521]">
                            {row.category_name}
                          </div>
                          <div className="text-xs text-[#5A645E] tabular-nums">
                            {formatDateHCM(`${row.expense_date}T00:00:00+07:00`)}
                          </div>
                        </div>
                        <div className="text-base font-bold text-[#1E2521] tabular-nums whitespace-nowrap">
                          {formatVND(row.amount_vnd)}
                        </div>
                      </div>
                      {row.note && (
                        <p className="text-xs text-[#4A544E] leading-relaxed">{row.note}</p>
                      )}
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => openEditExpense(row)}
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DCE0DB] bg-white px-3 text-xs font-medium text-[#1E2521] active:bg-[#F3F5F3] cursor-pointer"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Sửa
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteExpense(row)}
                          className="h-9 inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#EBC7C7] bg-[#FDF5F5] px-3 text-xs font-medium text-[#A82A2A] active:bg-[#FCE8E8] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          Xóa
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto">
                  <table className="w-full text-sm text-left">
                  <thead className="bg-[#FAF9F6] text-xs font-semibold text-[#4A544E] border-b border-[#ECEEE9]">
                    <tr>
                      <th className="px-4 py-3">Ngày chi</th>
                      <th className="px-4 py-3">Danh mục</th>
                      <th className="px-4 py-3">Ghi chú</th>
                      <th className="px-4 py-3 text-right">Số tiền</th>
                      <th className="px-4 py-3 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ECEEE9]">
                    {expenses.map((row) => (
                      <tr key={row.id} className="hover:bg-[#FAF9F6]">
                        <td className="px-4 py-3 tabular-nums whitespace-nowrap text-[#1E2521]">
                          {formatDateHCM(`${row.expense_date}T00:00:00+07:00`)}
                        </td>
                        <td className="px-4 py-3 font-medium text-[#1E2521] whitespace-nowrap">
                          {row.category_name}
                        </td>
                        <td className="px-4 py-3 text-[#4A544E]">
                          {row.note || '-'}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums whitespace-nowrap text-[#1E2521]">
                          {formatVND(row.amount_vnd)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditExpense(row)}
                              className="inline-flex items-center gap-1 rounded-md border border-[#DCE0DB] bg-white px-2.5 py-1 text-xs font-medium text-[#1E2521] hover:bg-[#F3F5F3] cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                              Sửa
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDeleteExpense(row)}
                              className="inline-flex items-center gap-1 rounded-md border border-[#EBC7C7] bg-[#FDF5F5] px-2.5 py-1 text-xs font-medium text-[#A82A2A] hover:bg-[#FCE8E8] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              Xóa
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
          </section>
        </>
      )}

      {/* Create / Edit Expense Modal */}
      <Modal
        open={expenseModalOpen}
        onClose={() => !savingExpense && setExpenseModalOpen(false)}
        title={editingExpense ? 'Sửa khoản chi phí' : 'Thêm khoản chi phí'}
        maxWidthClass="max-w-md"
        footer={
          <>
            <Button
              type="button"
              variant="secondary"
              disabled={savingExpense}
              onClick={() => setExpenseModalOpen(false)}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              form="expense-form"
              variant="primary"
              loading={savingExpense}
            >
              {editingExpense ? 'Lưu thay đổi' : 'Thêm chi phí'}
            </Button>
          </>
        }
      >
        <form id="expense-form" onSubmit={(e) => void handleSaveExpense(e)} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Danh mục chi phí <span className="text-[#B83232]">*</span>
            </label>
            <select
              required
              value={formCategoryId}
              onChange={(e) => setFormCategoryId(e.target.value)}
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            >
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
                Số tiền (VNĐ) <span className="text-[#B83232]">*</span>
              </label>
              <input
                type="number"
                required
                min={1000}
                step={1000}
                value={formAmount}
                onChange={(e) => setFormAmount(e.target.value)}
                placeholder="VD: 1500000"
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
                Ngày chi <span className="text-[#B83232]">*</span>
              </label>
              <input
                type="date"
                required
                value={formDate}
                onChange={(e) => setFormDate(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus:border-[#315C48] focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Ghi chú (không bắt buộc)
            </label>
            <input
              type="text"
              maxLength={500}
              value={formNote}
              onChange={(e) => setFormNote(e.target.value)}
              placeholder="VD: Tiền điện tháng 12, sửa máy pha cà phê…"
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            />
          </div>

          {expenseError && (
            <p role="alert" className="text-sm font-medium text-[#B02A2A]">
              {expenseError}
            </p>
          )}
        </form>
      </Modal>

      {/* Manage Expense Categories Modal */}
      <Modal
        open={catModalOpen}
        onClose={() => !catBusy && setCatModalOpen(false)}
        title="Quản lý danh mục chi phí"
        maxWidthClass="max-w-md"
        footer={
          <Button
            type="button"
            variant="secondary"
            disabled={catBusy}
            onClick={() => setCatModalOpen(false)}
          >
            Đóng
          </Button>
        }
      >
        <div className="space-y-4">
          <form onSubmit={(e) => void handleAddCategory(e)} className="flex gap-2">
            <input
              type="text"
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="Nhập tên danh mục mới…"
              className="flex-1 h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus:border-[#315C48] focus:outline-none"
            />
            <Button type="submit" variant="primary" size="sm" loading={catBusy}>
              Thêm
            </Button>
          </form>

          {catError && (
            <p role="alert" className="text-sm font-medium text-[#B02A2A]">
              {catError}
            </p>
          )}

          <div className="divide-y divide-[#ECEEE9] rounded-lg border border-[#E4E6E1]">
            {categories.map((cat) => (
              <div key={cat.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                {editingCatId === cat.id ? (
                  <div className="flex-1 flex items-center gap-2">
                    <input
                      type="text"
                      value={editingCatName}
                      onChange={(e) => setEditingCatName(e.target.value)}
                      className="flex-1 h-8 rounded border border-[#315C48] px-2 text-sm text-[#1E2521]"
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={catBusy}
                      onClick={() => void handleRenameCategory(cat.id)}
                    >
                      Lưu
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="text-sm font-medium text-[#1E2521]">{cat.name}</span>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingCatId(cat.id);
                          setEditingCatName(cat.name);
                        }}
                        className="rounded px-2 py-1 text-xs font-medium text-[#315C48] hover:bg-[#E9F0EA] cursor-pointer"
                      >
                        Sửa
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteCategory(cat)}
                        className="rounded px-2 py-1 text-xs font-medium text-[#A82A2A] hover:bg-[#FDF0F0] cursor-pointer"
                      >
                        Xóa
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}
