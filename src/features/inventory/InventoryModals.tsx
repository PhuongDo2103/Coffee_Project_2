'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, FileSpreadsheet, Plus, Trash2 } from 'lucide-react';
import {
  DEFAULT_INGREDIENT_CATEGORIES,
  DEFAULT_INGREDIENT_UNITS,
  Ingredient,
  InventoryReportFilter,
  PublicUser,
  StocktakeStatus,
  StocktakeVoucher,
} from '@/types/operations';
import { operationsRepository } from '@/lib/data/operationsRepository';
import {
  generateUuid,
  resolveStocktakeReviewLines,
  StocktakeDriftConflictError,
} from '@/lib/constants';
import { validateStocktakeImageFile } from '@/lib/validation/imageUpload';
import { normalizeClientError } from '@/lib/net/fetchClient';
import { formatVND } from '@/lib/money';
import { formatDateTimeHCM, getHCMDateKey, serverClock } from '@/lib/time';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { SuccessCheckAnimation } from '@/components/ui/SuccessCheckAnimation';
import { useToast } from '@/components/ui/ToastProvider';
import {
  exportInventoryReportToExcel,
  getInventoryReportFileName,
} from './inventoryExcelExporter';

function createVoucherIdempotencyKey(_prefix: 'pn' | 'px' | 'kk'): string {
  void _prefix;
  return generateUuid();
}

// -----------------------------------------------------------------------------
// 1. Add / Edit Ingredient Modal (Owner only)
// -----------------------------------------------------------------------------
export function IngredientFormModal({
  open,
  editing,
  actor,
  onClose,
  onSaved,
}: {
  open: boolean;
  editing: Ingredient | null;
  actor: PublicUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState<string>(DEFAULT_INGREDIENT_CATEGORIES[0]);
  const [customCategory, setCustomCategory] = useState('');
  const [unit, setUnit] = useState<string>(DEFAULT_INGREDIENT_UNITS[0]);
  const [customUnit, setCustomUnit] = useState('');
  const [minStock, setMinStock] = useState('2');
  const [initialStock, setInitialStock] = useState('0');
  const [isLineItem, setIsLineItem] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    if (editing) {
      setName(editing.name);
      const isPresetCat = (DEFAULT_INGREDIENT_CATEGORIES as readonly string[]).includes(
        editing.category
      );
      setCategory(isPresetCat ? editing.category : '__custom__');
      setCustomCategory(isPresetCat ? '' : editing.category);

      const isPresetUnit = (DEFAULT_INGREDIENT_UNITS as readonly string[]).includes(editing.unit);
      setUnit(isPresetUnit ? editing.unit : '__custom__');
      setCustomUnit(isPresetUnit ? '' : editing.unit);

      setMinStock(String(editing.min_stock));
      setInitialStock(String(editing.current_stock));
      setIsLineItem(Boolean(editing.is_line_item));
    } else {
      setName('');
      setCategory(DEFAULT_INGREDIENT_CATEGORIES[0]);
      setCustomCategory('');
      setUnit(DEFAULT_INGREDIENT_UNITS[0]);
      setCustomUnit('');
      setMinStock('2');
      setInitialStock('0');
      setIsLineItem(false);
    }
  }, [open, editing]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (saving) return;
    setErrorMsg(null);
    const resolvedCategory = category === '__custom__' ? customCategory.trim() : category;
    const resolvedUnit = unit === '__custom__' ? customUnit.trim() : unit;
    const parsedMin = Number(minStock);
    const parsedInit = Number(initialStock);

    if (!Number.isFinite(parsedMin) || parsedMin < 0) {
      setErrorMsg('Ngưỡng tồn tối thiểu không hợp lệ.');
      return;
    }

    setSaving(true);
    try {
      if (editing) {
        await operationsRepository.updateIngredient({
          id: editing.id,
          name,
          category: resolvedCategory,
          unit: resolvedUnit,
          min_stock: parsedMin,
          is_line_item: isLineItem,
        });
        showToast({ kind: 'success', title: `Đã cập nhật "${name.trim()}"` });
      } else {
        if (!Number.isFinite(parsedInit) || parsedInit < 0) {
          setErrorMsg('Số lượng tồn ban đầu không hợp lệ.');
          setSaving(false);
          return;
        }
        await operationsRepository.createIngredient({
          name,
          category: resolvedCategory,
          unit: resolvedUnit,
          min_stock: parsedMin,
          initial_stock: parsedInit,
          is_line_item: isLineItem,
        });
        showToast({ kind: 'success', title: `Đã thêm nguyên liệu "${name.trim()}"` });
      }
      onSaved();
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể lưu nguyên liệu.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Sửa nguyên liệu: ${editing.code}` : 'Thêm nguyên liệu mới'}
      subtitle={
        editing
          ? 'Số tồn hiện tại chỉ thay đổi qua phiếu Nhập, Xuất hoặc duyệt Kiểm kê.'
          : 'Tạo danh mục nguyên liệu linh hoạt theo đơn vị tính thực tế của quán.'
      }
      maxWidthClass="sm:max-w-lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} className="w-full sm:w-auto">
            Hủy
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="ingredient-form"
            className="w-full sm:w-auto"
          >
            {editing ? 'Lưu thay đổi' : 'Thêm nguyên liệu'}
          </Button>
        </>
      }
    >
      <form id="ingredient-form" onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Tên nguyên liệu <span className="text-[#B83232]">*</span>
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="VD: Trà đen lá nguyên chất"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Nhóm nguyên liệu
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
            >
              {DEFAULT_INGREDIENT_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
              <option value="__custom__">Nhập nhóm khác…</option>
            </select>
            {category === '__custom__' && (
              <input
                type="text"
                value={customCategory}
                onChange={(e) => setCustomCategory(e.target.value)}
                placeholder="Nhập tên nhóm mới…"
                className="mt-2 w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm focus-visible:border-[#315C48] focus-visible:outline-none"
              />
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Đơn vị tính
            </label>
            <select
              value={unit}
              onChange={(e) => setUnit(e.target.value)}
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none cursor-pointer"
            >
              {DEFAULT_INGREDIENT_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
              <option value="__custom__">Nhập đơn vị khác…</option>
            </select>
            {unit === '__custom__' && (
              <input
                type="text"
                value={customUnit}
                onChange={(e) => setCustomUnit(e.target.value)}
                placeholder="VD: thùng, bịch…"
                className="mt-2 w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm focus-visible:border-[#315C48] focus-visible:outline-none"
              />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Ngưỡng tồn tối thiểu
            </label>
            <input
              type="number"
              step="any"
              min="0"
              value={minStock}
              onChange={(e) => setMinStock(e.target.value)}
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
            />
          </div>

          {!editing && (
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
                Tồn ban đầu (nếu có sẵn)
              </label>
              <input
                type="number"
                step="any"
                min="0"
                value={initialStock}
                onChange={(e) => setInitialStock(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:ring-2 focus-visible:ring-[#315C48]/20 focus-visible:outline-none"
              />
            </div>
          )}
        </div>

        <label className="flex items-start gap-2.5 rounded-lg border border-[#E4E6E1] bg-[#F7F7F4] px-3 py-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={isLineItem}
            onChange={(e) => setIsLineItem(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-[#CBD2CC] text-[#315C48] focus:ring-[#315C48]"
          />
          <div>
            <div className="text-sm font-medium text-[#1E2521]">Món trên quầy line</div>
            <div className="text-xs text-[#4A544E]">
              Tick chọn nếu món này đặt trên quầy buffet tự phục vụ để theo dõi ở tab Quầy line.
            </div>
          </div>
        </label>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 2. Stock In Modal (Multi-item voucher)
// -----------------------------------------------------------------------------
interface DraftInLine {
  key: string;
  ingredient_id: string;
  quantity: string;
  unit_price_vnd: string;
}

export function StockInModal({
  open,
  ingredients,
  actor,
  onClose,
  onSaved,
}: {
  open: boolean;
  ingredients: Ingredient[];
  actor: PublicUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const activeIngredients = useMemo(
    () => ingredients.filter((i) => i.status === 'active'),
    [ingredients]
  );

  const [lines, setLines] = useState<DraftInLine[]>([]);
  const [staffName, setStaffName] = useState('');
  const [shiftLabel, setShiftLabel] = useState('Ca sáng');
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(createVoucherIdempotencyKey('pn'));
  const wasOpenRef = useRef(false);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    submittingRef.current = false;
    setIsSubmitting(false);
    idempotencyKeyRef.current = createVoucherIdempotencyKey('pn');
    setErrorMsg(null);
    setStaffName(actor.full_name || '');
    setShiftLabel('Ca sáng');
    setNote('');
    const first = activeIngredients[0];
    setLines([
      {
        key: 'line-1',
        ingredient_id: first?.id ?? '',
        quantity: '1',
        unit_price_vnd: first?.last_unit_cost_vnd ? String(first.last_unit_cost_vnd) : '0',
      },
    ]);
  }, [open, activeIngredients, actor.full_name]);

  const addLine = () => {
    const first = activeIngredients[0];
    setLines((prev) => [
      ...prev,
      {
        key: `line-${Date.now()}-${prev.length}`,
        ingredient_id: first?.id ?? '',
        quantity: '1',
        unit_price_vnd: first?.last_unit_cost_vnd ? String(first.last_unit_cost_vnd) : '0',
      },
    ]);
  };

  const updateLine = (key: string, patch: Partial<DraftInLine>) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (patch.ingredient_id) {
          const found = activeIngredients.find((i) => i.id === patch.ingredient_id);
          if (found?.last_unit_cost_vnd !== null && found?.last_unit_cost_vnd !== undefined) {
            next.unit_price_vnd = String(found.last_unit_cost_vnd);
          }
        }
        return next;
      })
    );
  };

  const grandTotal = useMemo(() => {
    return lines.reduce((sum, l) => {
      const q = Number(l.quantity) || 0;
      const p = Number(l.unit_price_vnd) || 0;
      return sum + Math.round(Math.max(0, q) * Math.max(0, p));
    }, 0);
  }, [lines]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const parsedItems = lines.map((l) => ({
        ingredient_id: l.ingredient_id,
        quantity: Number(l.quantity),
        unit_price_vnd: Math.round(Number(l.unit_price_vnd)),
      }));
      const voucher = await operationsRepository.createStockIn({
        idempotency_key: idempotencyKeyRef.current,
        items: parsedItems,
        note,
      });
      showToast({
        kind: 'success',
        title: `Đã xác nhận phiếu nhập ${voucher.voucher_code}`,
        description: `${voucher.items.length} nguyên liệu, tổng chi phí ${formatVND(voucher.total_cost_vnd)}.`,
      });
      onSaved();
      onClose();
    } catch (err) {
      submittingRef.current = false;
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Không thể tạo phiếu nhập kho.');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tạo phiếu nhập kho"
      subtitle="Một phiếu nhập có thể chứa nhiều nguyên liệu. Tồn kho chỉ cộng sau khi xác nhận."
      maxWidthClass="sm:max-w-2xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={isSubmitting} className="w-full sm:w-auto">
            Hủy
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="stock-in-form"
            disabled={isSubmitting}
            loading={isSubmitting}
            className="w-full sm:w-auto"
          >
            Xác nhận phiếu nhập
          </Button>
        </>
      }
    >
      <form id="stock-in-form" onSubmit={handleConfirm} className="space-y-4">
        <div className="space-y-2.5">
          {lines.map((line, idx) => {
            const ing = activeIngredients.find((i) => i.id === line.ingredient_id);
            const lineTotal = Math.round(
              Math.max(0, Number(line.quantity) || 0) *
                Math.max(0, Number(line.unit_price_vnd) || 0)
            );
            return (
              <div
                key={line.key}
                className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#5A645E]">
                    Nguyên liệu {idx + 1}
                  </span>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                      className="text-xs font-medium text-[#B83232] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Xóa dòng
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Nguyên liệu
                    </label>
                    <select
                      value={line.ingredient_id}
                      onChange={(e) =>
                        updateLine(line.key, { ingredient_id: e.target.value })
                      }
                      className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none cursor-pointer"
                    >
                      {activeIngredients.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.unit})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Số lượng ({ing?.unit ?? 'đv'})
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0.001"
                      value={line.quantity}
                      onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                      className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
                    />
                  </div>

                  <div className="sm:col-span-4">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Đơn giá (VNĐ)
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={line.unit_price_vnd}
                      onChange={(e) =>
                        updateLine(line.key, { unit_price_vnd: e.target.value })
                      }
                      className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between text-xs pt-1 border-t border-[#E8EAE5]">
                  <span className="text-[#626B66] tabular-nums">
                    Tồn hiện tại: {ing?.current_stock ?? 0} {ing?.unit ?? ''}
                  </span>
                  <span className="font-semibold text-[#315C48] tabular-nums">
                    Thành tiền: {formatVND(lineTotal)}
                  </span>
                </div>
              </div>
            );
          })}

          <Button
            type="button"
            variant="subtle"
            size="sm"
            leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
            onClick={addLine}
          >
            Thêm nguyên liệu vào phiếu
          </Button>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Ghi chú phiếu nhập (không bắt buộc)
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Nhập từ nhà cung cấp Minh Tiến, thanh toán chuyển khoản…"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
          />
        </div>

        <div className="rounded-xl bg-[#EDF2EE] border border-[#C8DBC9] px-4 py-3 flex items-center justify-between">
          <span className="text-sm font-semibold text-[#1E3B2D]">
            Tổng chi phí phiếu nhập ({lines.length} dòng)
          </span>
          <span className="text-lg font-bold text-[#315C48] tabular-nums">
            {formatVND(grandTotal)}
          </span>
        </div>


        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </form>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 3. Stock Out Modal (Multi-item voucher, strict stock cap check)
// -----------------------------------------------------------------------------
interface DraftOutLine {
  key: string;
  ingredient_id: string;
  quantity: string;
}

const STOCK_OUT_REASONS = [
  'Xuất pha chế ca sáng',
  'Xuất pha chế ca chiều',
  'Xuất pha chế ca tối',
  'Hủy do hết hạn / hư hỏng',
];

export function StockOutModal({
  open,
  ingredients,
  actor,
  onClose,
  onSaved,
}: {
  open: boolean;
  ingredients: Ingredient[];
  actor: PublicUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const availableIngredients = useMemo(
    () => ingredients.filter((i) => i.status === 'active' && i.current_stock > 0),
    [ingredients]
  );

  const [lines, setLines] = useState<DraftOutLine[]>([]);
  const [reason, setReason] = useState(STOCK_OUT_REASONS[0]);
  const [staffName, setStaffName] = useState('');
  const [shiftLabel, setShiftLabel] = useState('Ca sáng');
  const [note, setNote] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(createVoucherIdempotencyKey('px'));
  const wasOpenRef = useRef(false);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    submittingRef.current = false;
    setIsSubmitting(false);
    idempotencyKeyRef.current = createVoucherIdempotencyKey('px');
    setErrorMsg(null);
    setReason(STOCK_OUT_REASONS[0]);
    setNote('');
    const first = availableIngredients[0];
    setLines([
      {
        key: 'out-1',
        ingredient_id: first?.id ?? '',
        quantity: '1',
      },
    ]);
  }, [open, availableIngredients]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    void actor;
    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const voucher = await operationsRepository.createStockOut({
        idempotency_key: idempotencyKeyRef.current,
        reason,
        note,
        items: lines.map((l) => ({
          ingredient_id: l.ingredient_id,
          quantity: Number(l.quantity),
        })),
      });
      showToast({
        kind: 'success',
        title: `Đã xác nhận phiếu xuất ${voucher.voucher_code}`,
        description: `Đã trừ tồn kho cho ${voucher.items.length} nguyên liệu.`,
      });
      onSaved();
      onClose();
    } catch (err) {
      submittingRef.current = false;
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Không thể tạo phiếu xuất kho.');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tạo phiếu xuất kho"
      subtitle="Ghi nhận xuất nguyên liệu thủ công. Không cho phép xuất vượt tồn kho hiện tại."
      maxWidthClass="sm:max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={isSubmitting} className="w-full sm:w-auto">
            Hủy
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="stock-out-form"
            disabled={availableIngredients.length === 0 || isSubmitting}
            loading={isSubmitting}
            className="w-full sm:w-auto"
          >
            Xác nhận phiếu xuất
          </Button>
        </>
      }
    >
      {availableIngredients.length === 0 ? (
        <div className="py-8 text-center text-sm text-[#5A645E]">
          Hiện chưa có nguyên liệu nào còn tồn kho để xuất.
        </div>
      ) : (
        <form id="stock-out-form" onSubmit={handleConfirm} className="space-y-4">
          <div className="space-y-2.5">
            {lines.map((line, idx) => {
              const ing = availableIngredients.find((i) => i.id === line.ingredient_id);
              const qtyNum = Number(line.quantity) || 0;
              const exceeds = ing ? qtyNum > ing.current_stock : false;
              return (
                <div
                  key={line.key}
                  className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#5A645E]">
                      Nguyên liệu {idx + 1}
                    </span>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setLines((prev) => prev.filter((l) => l.key !== line.key))
                        }
                        className="text-xs font-medium text-[#B83232] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Xóa dòng
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-8">
                      <select
                        value={line.ingredient_id}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, ingredient_id: e.target.value } : l
                            )
                          )
                        }
                        className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none cursor-pointer"
                      >
                        {availableIngredients.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name} (tồn {item.current_stock} {item.unit})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-4">
                      <input
                        type="number"
                        step="any"
                        min="0.001"
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.key === line.key ? { ...l, quantity: e.target.value } : l
                            )
                          )
                        }
                        placeholder="Số lượng"
                        className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
                      />
                    </div>
                  </div>
                  {exceeds && ing && (
                    <p className="text-xs font-medium text-[#B83232]">
                      Số lượng xuất vượt tồn kho hiện tại ({ing.current_stock} {ing.unit}).
                    </p>
                  )}
                </div>
              );
            })}

            <Button
              type="button"
              variant="subtle"
              size="sm"
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={() =>
                setLines((prev) => [
                  ...prev,
                  {
                    key: `out-${Date.now()}-${prev.length}`,
                    ingredient_id: availableIngredients[0]?.id ?? '',
                    quantity: '1',
                  },
                ])
              }
            >
              Thêm nguyên liệu xuất
            </Button>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Lý do xuất kho <span className="text-[#B83232]">*</span>
            </label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Nhập hoặc chọn nhanh lý do bên dưới…"
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
            />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {STOCK_OUT_REASONS.map((r) => {
                const active = reason.trim() === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setReason(r)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-[#315C48] bg-[#E9F0EA] text-[#244736]'
                        : 'border-[#DCE0DB] bg-[#FAF9F6] text-[#4A544E] hover:bg-[#F0F2EE]'
                    }`}
                  >
                    {r}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Ghi chú (không bắt buộc)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Ghi chú thêm nếu cần…"
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
            />
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
            >
              {errorMsg}
            </div>
          )}
        </form>
      )}
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 4. Create Stocktake Modal (Multi-ingredient voucher + Evidence Photo upload)
// -----------------------------------------------------------------------------
interface DraftStocktakeLine {
  key: string;
  ingredient_id: string;
  actual_stock: string;
  reason: string;
}

export function CreateStocktakeModal({
  open,
  ingredients,
  actor,
  onClose,
  onSaved,
}: {
  open: boolean;
  ingredients: Ingredient[];
  actor: PublicUser;
  onClose: () => void;
  onSaved: () => void;
}) {
  const activeIngredients = useMemo(
    () => ingredients.filter((i) => i.status === 'active'),
    [ingredients]
  );

  const [lines, setLines] = useState<DraftStocktakeLine[]>([]);
  const [staffName, setStaffName] = useState('');
  const [shiftLabel, setShiftLabel] = useState('Ca sáng');
  const [note, setNote] = useState('');
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string>(createVoucherIdempotencyKey('kk'));
  const wasOpenRef = useRef(false);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    if (wasOpenRef.current) return;
    wasOpenRef.current = true;
    submittingRef.current = false;
    setIsSubmitting(false);
    idempotencyKeyRef.current = createVoucherIdempotencyKey('kk');
    setErrorMsg(null);
    setStaffName(actor.full_name || '');
    setShiftLabel('Ca sáng');
    setNote('');
    setPhotoUrl(null);
    const first = activeIngredients[0];
    setLines(
      first
        ? [
            {
              key: 'kk-line-1',
              ingredient_id: first.id,
              actual_stock: String(first.current_stock),
              reason: '',
            },
          ]
        : []
    );
  }, [open, activeIngredients, actor.full_name]);

  const pickedIds = useMemo(() => new Set(lines.map((l) => l.ingredient_id)), [lines]);

  const addLine = () => {
    const nextIng = activeIngredients.find((i) => !pickedIds.has(i.id));
    if (!nextIng) return;
    setLines((prev) => [
      ...prev,
      {
        key: `kk-line-${Date.now()}-${prev.length}`,
        ingredient_id: nextIng.id,
        actual_stock: String(nextIng.current_stock),
        reason: '',
      },
    ]);
  };

  const updateLine = (key: string, patch: Partial<DraftStocktakeLine>) => {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, ...patch };
        if (patch.ingredient_id) {
          const found = activeIngredients.find((i) => i.id === patch.ingredient_id);
          if (found) {
            next.actual_stock = String(found.current_stock);
          }
        }
        return next;
      })
    );
  };

  const compressImageIfNeeded = async (file: File): Promise<File> => {
    const MAX_TARGET_BYTES = 1.8 * 1024 * 1024;
    if (file.size <= MAX_TARGET_BYTES) return file;
    if (!/^image\/(jpeg|jpg|png|webp)$/i.test(file.type)) return file;
    if (typeof document === 'undefined' || typeof Image === 'undefined') return file;

    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Không thể đọc ảnh để nén.'));
        el.src = objectUrl;
      });

      const MAX_DIM = 1400;
      let width = img.naturalWidth || img.width;
      let height = img.naturalHeight || img.height;
      if (width > MAX_DIM || height > MAX_DIM) {
        const scale = MAX_DIM / Math.max(width, height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return file;
      ctx.drawImage(img, 0, 0, width, height);

      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.82)
      );
      if (!blob) return file;
      const baseName = file.name.replace(/\.[^.]+$/, '') || 'kiem-ke';
      return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  };

  const handlePhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    try {
      const preparedFile = await compressImageIfNeeded(file);
      const result = await validateStocktakeImageFile(preparedFile);
      if (!result.ok) {
        setPhotoUrl(null);
        setErrorMsg(result.error);
        e.target.value = '';
        return;
      }
      setPhotoUrl(result.dataUrl);
    } catch (err) {
      setPhotoUrl(null);
      setErrorMsg(normalizeClientError(err, 'Không thể đọc ảnh vừa chọn. Vui lòng thử lại.'));
      e.target.value = '';
    }
  };

  const handleSave = async (submitImmediately: boolean) => {
    if (submittingRef.current) return;
    const trimmedStaff = staffName.trim();
    const trimmedShift = shiftLabel.trim();
    const trimmedNote = note.trim();
    if (!trimmedStaff) {
      setErrorMsg('Vui lòng nhập tên nhân viên kiểm kê.');
      return;
    }
    if (!trimmedShift) {
      setErrorMsg('Vui lòng nhập ca làm kiểm kê.');
      return;
    }
    if (!trimmedNote) {
      setErrorMsg('Vui lòng nhập ghi chú phiếu kiểm kê.');
      return;
    }
    submittingRef.current = true;
    setIsSubmitting(true);
    setErrorMsg(null);
    try {
      const voucher = await operationsRepository.createStocktake({
        idempotency_key: idempotencyKeyRef.current,
        items: lines.map((l) => ({
          ingredient_id: l.ingredient_id,
          actual_stock: Number(l.actual_stock),
          reason: l.reason,
        })),
        staff_name: trimmedStaff,
        shift_label: trimmedShift,
        note: trimmedNote,
        evidence_photo_url: photoUrl,
        submit_immediately: submitImmediately,
      });
      showToast({
        kind: 'success',
        title: submitImmediately
          ? `Đã gửi phiếu kiểm kê ${voucher.stocktake_code}`
          : `Đã lưu nháp ${voucher.stocktake_code}`,
        description: submitImmediately
          ? `Gồm ${voucher.items.length} nguyên liệu. Tồn kho chỉ thay đổi sau khi Chủ quán duyệt toàn bộ phiếu.`
          : `Đã lưu nháp ${voucher.items.length} nguyên liệu, bạn có thể gửi duyệt sau.`,
      });
      onSaved();
      onClose();
    } catch (err) {
      submittingRef.current = false;
      setIsSubmitting(false);
      setErrorMsg(err instanceof Error ? err.message : 'Không thể tạo phiếu kiểm kê.');
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Tạo phiếu kiểm kê kho"
      subtitle="Có thể kiểm kê nhiều nguyên liệu trong cùng một phiếu và gửi Chủ quán duyệt toàn bộ."
      maxWidthClass="sm:max-w-2xl"
      footer={
        <>
          <Button
            variant="secondary"
            disabled={isSubmitting || lines.length === 0}
            onClick={() => handleSave(false)}
            className="w-full sm:w-auto"
          >
            Lưu nháp
          </Button>
          <Button
            variant="primary"
            disabled={isSubmitting || lines.length === 0}
            loading={isSubmitting}
            onClick={() => handleSave(true)}
            className="w-full sm:w-auto"
          >
            Gửi chủ quán duyệt
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2.5">
          {lines.map((line, idx) => {
            const ing = activeIngredients.find((i) => i.id === line.ingredient_id);
            const parsedActual = Number(line.actual_stock);
            const diff =
              ing && Number.isFinite(parsedActual)
                ? Math.round((parsedActual - ing.current_stock) * 1000) / 1000
                : 0;

            return (
              <div
                key={line.key}
                className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#5A645E]">
                    Nguyên liệu {idx + 1}
                  </span>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                      className="text-xs font-medium text-[#B83232] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Xóa dòng
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-6">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Nguyên liệu
                    </label>
                    <select
                      value={line.ingredient_id}
                      onChange={(e) =>
                        updateLine(line.key, { ingredient_id: e.target.value })
                      }
                      className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none cursor-pointer"
                    >
                      {activeIngredients.map((item) => {
                        const takenElsewhere =
                          item.id !== line.ingredient_id && pickedIds.has(item.id);
                        return (
                          <option key={item.id} value={item.id} disabled={takenElsewhere}>
                            {item.name} ({item.current_stock} {item.unit})
                            {takenElsewhere ? ' - Đã chọn' : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Tồn hệ thống
                    </label>
                    <div className="h-9 rounded-md border border-[#E4E6E1] bg-white/70 px-2.5 flex items-center text-sm font-semibold tabular-nums text-[#4A544E]">
                      {ing ? `${ing.current_stock} ${ing.unit}` : '-'}
                    </div>
                  </div>

                  <div className="sm:col-span-3">
                    <label className="block text-[11px] font-medium text-[#5A645E] mb-1">
                      Tồn thực tế ({ing?.unit ?? 'đv'})
                    </label>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      value={line.actual_stock}
                      onChange={(e) =>
                        updateLine(line.key, { actual_stock: e.target.value })
                      }
                      className="w-full h-9 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-sm tabular-nums text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center pt-1 border-t border-[#E8EAE5]">
                  <div className="sm:col-span-4 text-xs tabular-nums">
                    <span className="text-[#626B66]">Chênh lệch: </span>
                    <strong
                      className={
                        diff < 0
                          ? 'text-[#B83232]'
                          : diff > 0
                            ? 'text-[#315C48]'
                            : 'text-[#5A645E]'
                      }
                    >
                      {diff > 0 ? `+${diff}` : diff} {ing?.unit ?? ''}
                    </strong>
                  </div>
                  <div className="sm:col-span-8">
                    <input
                      type="text"
                      value={line.reason}
                      onChange={(e) => updateLine(line.key, { reason: e.target.value })}
                      placeholder={
                        diff === 0
                          ? 'Ghi chú lý do chênh lệch (nếu có)'
                          : 'Bắt buộc nhập lý do chênh lệch…'
                      }
                      className="w-full h-8 rounded-md border border-[#D4D9D3] bg-white px-2.5 text-xs text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
                    />
                  </div>
                </div>
              </div>
            );
          })}

          {lines.length < activeIngredients.length && (
            <Button
              type="button"
              variant="subtle"
              size="sm"
              leftIcon={<Plus className="h-3.5 w-3.5" aria-hidden="true" />}
              onClick={addLine}
            >
              Thêm nguyên liệu kiểm kê
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Tên nhân viên kiểm kê <span className="text-[#B83232]">*</span>
            </label>
            <input
              type="text"
              required
              value={staffName}
              onChange={(e) => {
                setStaffName(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="VD: Nguyễn Thu Hà"
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
              Ca làm <span className="text-[#B83232]">*</span>
            </label>
            <input
              type="text"
              required
              value={shiftLabel}
              onChange={(e) => {
                setShiftLabel(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="VD: Ca sáng, Ca chiều, Ca tối"
              className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
            />
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {['Ca sáng', 'Ca chiều', 'Ca tối'].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setShiftLabel(s)}
                  className={`rounded-md border px-2 py-0.5 text-xs font-medium cursor-pointer ${
                    shiftLabel.trim() === s
                      ? 'border-[#315C48] bg-[#E9F0EA] text-[#244736]'
                      : 'border-[#DCE0DB] bg-[#FAF9F6] text-[#4A544E] hover:bg-[#F0F2EE]'
                  }`}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Ghi chú phiếu kiểm kê <span className="text-[#B83232]">*</span>
          </label>
          <input
            type="text"
            required
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              if (errorMsg) setErrorMsg(null);
            }}
            placeholder="VD: Kiểm kê cuối ca tối, đã cân lại toàn bộ cà phê & sữa…"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
          />
        </div>

        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Ảnh chụp kiểm kê (không bắt buộc, ảnh lớn tự động nén gọn)
          </label>
          <label className="flex items-center justify-center gap-2 rounded-md border border-[#CFD4CE] bg-[#FAF9F6] hover:bg-[#EFEFE9] px-4 py-3 text-xs font-medium text-[#315C48] cursor-pointer transition-colors">
            <Camera className="h-4 w-4" aria-hidden="true" />
            <span>{photoUrl ? 'Chọn ảnh khác' : 'Chọn ảnh từ máy hoặc chụp mới'}</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={handlePhotoChange}
              className="sr-only"
            />
          </label>
          {photoUrl && (
            <div className="mt-2.5 relative rounded-xl overflow-hidden border border-[#E4E6E1]">
              <img
                src={photoUrl}
                alt="Ảnh minh chứng kiểm kê"
                className="w-full max-h-44 object-cover"
              />
            </div>
          )}
        </div>


        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </div>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 5. Owner Stocktake Review / Atomic Approval Modal (All-or-Nothing Drift Check)
// -----------------------------------------------------------------------------
export function ReviewStocktakeModal({
  voucher,
  ingredients,
  actor,
  onClose,
  onReviewed,
}: {
  voucher: StocktakeVoucher | null;
  ingredients: Ingredient[];
  actor: PublicUser;
  onClose: () => void;
  onReviewed: () => void;
}) {
  const [cached, setCached] = useState<StocktakeVoucher | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [busyAction, setBusyAction] = useState<'approve' | 'reconcile' | 'reject' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [serverLiveOverrides, setServerLiveOverrides] = useState<Record<string, number>>({});
  const { showToast } = useToast();

  useEffect(() => {
    if (voucher) {
      setCached(voucher);
      setReviewNote('');
      setBusyAction(null);
      setErrorMsg(null);
      setServerLiveOverrides({});
    }
  }, [voucher]);

  const activeVoucher =
    (cached && voucher && cached.id === voucher.id ? cached : voucher) ?? cached;
  if (!activeVoucher) return null;

  const lineStatuses = resolveStocktakeReviewLines(
    activeVoucher.items,
    ingredients,
    serverLiveOverrides
  );

  const conflictedLines = lineStatuses.filter((l) => l.drifted);
  const hasConflicts = conflictedLines.length > 0;

  const handleApprove = async () => {
    void actor;
    if (busyAction || hasConflicts) return;
    setErrorMsg(null);
    setBusyAction('approve');
    try {
      await operationsRepository.approveStocktake(activeVoucher.id, {
        review_note: reviewNote,
      });
      showToast({
        kind: 'success',
        title: `Đã duyệt phiếu kiểm kê ${activeVoucher.stocktake_code}`,
        description: `Đã cập nhật tồn kho cho ${activeVoucher.items.length} nguyên liệu.`,
      });
      onReviewed();
      onClose();
    } catch (err) {
      if (err instanceof StocktakeDriftConflictError) {
        const nextOverrides: Record<string, number> = {};
        for (const conflict of err.conflicts) {
          if (typeof conflict.current_stock === 'number') {
            nextOverrides[conflict.ingredient_id] = conflict.current_stock;
          }
        }
        setServerLiveOverrides((prev) => ({ ...prev, ...nextOverrides }));
        // Trigger background refresh of inventory queries while immediately rendering
        // conflict list + "Cập nhật lại số hệ thống" button + locking approve button.
        onReviewed();
        if (err.conflicts.length === 0) {
          setErrorMsg(err.message);
        }
      } else {
        setErrorMsg(normalizeClientError(err, 'Không thể duyệt phiếu kiểm kê.'));
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleReconcileConflicts = async () => {
    void actor;
    if (busyAction) return;
    setErrorMsg(null);
    setBusyAction('reconcile');
    try {
      const updated = await operationsRepository.reconcileStocktakeConflicts(
        activeVoucher.id
      );
      setCached(updated);
      const syncedMap: Record<string, number> = {};
      for (const item of updated.items) {
        syncedMap[item.ingredient_id] = item.system_stock_at_count;
      }
      setServerLiveOverrides(syncedMap);
      onReviewed();
      showToast({
        kind: 'info',
        title: 'Đã cập nhật tồn hệ thống mới nhất',
        description: 'Vui lòng kiểm tra lại mức chênh lệch mới trước khi bấm duyệt phiếu.',
      });
    } catch (err) {
      setErrorMsg(normalizeClientError(err, 'Không thể cập nhật lại số hệ thống.'));
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async () => {
    void actor;
    if (busyAction) return;
    setErrorMsg(null);
    setBusyAction('reject');
    try {
      await operationsRepository.rejectStocktake(activeVoucher.id, reviewNote);
      showToast({
        kind: 'info',
        title: `Đã từ chối phiếu ${activeVoucher.stocktake_code}`,
        description: 'Tồn kho hệ thống được giữ nguyên cho toàn bộ nguyên liệu.',
      });
      onReviewed();
      onClose();
    } catch (err) {
      setErrorMsg(normalizeClientError(err, 'Không thể từ chối phiếu kiểm kê.'));
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <Modal
      open={Boolean(voucher)}
      onClose={onClose}
      title={`Duyệt kiểm kê: ${activeVoucher.stocktake_code}`}
      subtitle={`Gồm ${activeVoucher.items.length} nguyên liệu. Duyệt hoặc từ chối phiếu này (áp dụng cho tất cả dòng trong phiếu).`}
      maxWidthClass="sm:max-w-2xl"
      preventBackdropClose={Boolean(busyAction)}
      footer={
        <>
          <Button
            variant="danger-outline"
            onClick={handleReject}
            loading={busyAction === 'reject'}
            disabled={Boolean(busyAction)}
            className="w-full sm:w-auto"
          >
            Từ chối phiếu này
          </Button>
          <Button
            variant="primary"
            onClick={handleApprove}
            loading={busyAction === 'approve'}
            disabled={hasConflicts || Boolean(busyAction)}
            className="w-full sm:w-auto"
          >
            Duyệt phiếu này
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3.5 grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <div>
            <span className="text-[#626B66]">Người kiểm kê: </span>
            <strong className="text-[#1E2521]">{activeVoucher.created_by_name}</strong>
          </div>
          <div className="tabular-nums">
            <span className="text-[#626B66]">Thời gian gửi: </span>
            <strong className="text-[#1E2521]">
              {formatDateTimeHCM(activeVoucher.submitted_at ?? activeVoucher.occurred_at)}
            </strong>
          </div>
          {activeVoucher.note && (
            <div className="sm:col-span-2 text-[#4A544E]">
              <span className="text-[#626B66]">Ghi chú phiếu: </span>
              {activeVoucher.note}
            </div>
          )}
        </div>

        {hasConflicts && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] p-3.5 space-y-2 text-xs text-[#8C1D1D]"
          >
            <p className="font-semibold text-[#7A1818]">
              Tồn kho đã thay đổi ở {conflictedLines.length} nguyên liệu - Chưa thể duyệt
            </p>
            <ul className="list-disc pl-4 space-y-1 tabular-nums">
              {conflictedLines.map(({ item, liveStock }) => (
                <li key={item.ingredient_id}>
                  <strong>{item.ingredient_name}</strong>: lúc kiểm kê{' '}
                  <strong>
                    {item.system_stock_at_count} {item.unit}
                  </strong>
                  , tồn hiện tại đã đổi thành{' '}
                  <strong>
                    {liveStock} {item.unit}
                  </strong>
                  .
                </li>
              ))}
            </ul>
            <p className="leading-relaxed">
              Vì tồn kho đã thay đổi so với lúc đếm, hệ thống tạm chưa duyệt phiếu này để tránh lệch số. Bạn có thể{' '}
              <strong>Từ chối phiếu này</strong> để nhân viên đếm lại, hoặc bấm{' '}
              <strong>Cập nhật lại số hệ thống</strong> rồi kiểm tra trước khi duyệt.
            </p>
            <div className="pt-1">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                loading={busyAction === 'reconcile'}
                disabled={Boolean(busyAction)}
                onClick={handleReconcileConflicts}
              >
                Cập nhật lại số hệ thống
              </Button>
            </div>
          </div>
        )}

        <div className="rounded-xl border border-[#E4E6E1] overflow-hidden">
          {/* Mobile stacked cards inside review modal */}
          <div className="sm:hidden divide-y divide-[#ECEEE9]">
            {lineStatuses.map(({ item, liveStock, drifted }) => (
              <div
                key={item.ingredient_id}
                className={`p-3 space-y-2 text-xs ${drifted ? 'bg-[#FFF5F5]' : 'bg-white'}`}
              >
                <div>
                  <span className="font-semibold text-sm text-[#1E2521] block">
                    {item.ingredient_name}
                  </span>
                  {drifted && (
                    <span className="text-[11px] font-semibold text-[#B83232]">
                      Tồn mới: {liveStock} {item.unit}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-3 gap-2 rounded-lg bg-[#F7F7F4] p-2 tabular-nums">
                  <div>
                    <span className="block text-[#5A645E]">Lúc đếm</span>
                    <strong className="text-[#1E2521]">
                      {item.system_stock_at_count} {item.unit}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Thực tế</span>
                    <strong className="text-[#315C48]">
                      {item.actual_stock} {item.unit}
                    </strong>
                  </div>
                  <div>
                    <span className="block text-[#5A645E]">Chênh lệch</span>
                    <strong
                      className={
                        item.difference < 0
                          ? 'text-[#B83232]'
                          : item.difference > 0
                            ? 'text-[#315C48]'
                            : 'text-[#5A645E]'
                      }
                    >
                      {item.difference > 0 ? `+${item.difference}` : item.difference} {item.unit}
                    </strong>
                  </div>
                </div>
                <div className="text-[#4A544E]">
                  <span className="text-[#626B66]">Lý do: </span>
                  {item.reason || '-'}
                </div>
              </div>
            ))}
          </div>

          {/* Desktop/Tablet table inside review modal */}
          <div className="hidden sm:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#F7F7F4] border-b border-[#E4E6E1] text-[#5A645E] font-semibold">
                  <th className="py-2.5 px-3">Nguyên liệu</th>
                  <th className="py-2.5 px-2.5 text-right">Lúc đếm</th>
                  <th className="py-2.5 px-2.5 text-right">Thực tế</th>
                  <th className="py-2.5 px-2.5 text-right">Chênh lệch</th>
                  <th className="py-2.5 px-3">Lý do</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F0EFEA] tabular-nums">
                {lineStatuses.map(({ item, liveStock, drifted }) => (
                  <tr
                    key={item.ingredient_id}
                    className={drifted ? 'bg-[#FFF5F5]' : 'bg-white'}
                  >
                    <td className="py-2.5 px-3">
                      <span className="font-semibold text-[#1E2521] block">
                        {item.ingredient_name}
                      </span>
                      {drifted && (
                        <span className="text-[11px] font-semibold text-[#B83232]">
                          Tồn mới: {liveStock} {item.unit}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-2.5 text-right text-[#4A544E]">
                      {item.system_stock_at_count} {item.unit}
                    </td>
                    <td className="py-2.5 px-2.5 text-right font-semibold text-[#315C48]">
                      {item.actual_stock} {item.unit}
                    </td>
                    <td
                      className={`py-2.5 px-2.5 text-right font-bold ${
                        item.difference < 0
                          ? 'text-[#B83232]'
                          : item.difference > 0
                            ? 'text-[#315C48]'
                            : 'text-[#5A645E]'
                      }`}
                    >
                      {item.difference > 0 ? `+${item.difference}` : item.difference} {item.unit}
                    </td>
                    <td className="py-2.5 px-3 text-[#4A544E]">{item.reason || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {activeVoucher.evidence_photo_url && (
          <div className="rounded-xl overflow-hidden border border-[#E4E6E1]">
            <img
              src={activeVoucher.evidence_photo_url}
              alt="Ảnh minh chứng kiểm kê"
              className="w-full max-h-52 object-cover"
            />
          </div>
        )}

        <div>
          <label className="block text-xs font-semibold text-[#1E2521] mb-1.5">
            Ghi chú của Chủ quán (không bắt buộc)
          </label>
          <input
            type="text"
            value={reviewNote}
            onChange={(e) => setReviewNote(e.target.value)}
            placeholder="VD: Đã kiểm tra ảnh cân hàng trong kho…"
            className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm text-[#1E2521] focus-visible:border-[#315C48] focus-visible:outline-none"
          />
        </div>


        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
          >
            {errorMsg}
          </div>
        )}
      </div>
    </Modal>
  );
}

// -----------------------------------------------------------------------------
// 6. Export Inventory Excel Modal (5 Sheets, Owner Only)
// -----------------------------------------------------------------------------
export function ExportInventoryExcelModal({
  open,
  actor,
  ingredients,
  accounts,
  onClose,
}: {
  open: boolean;
  actor: PublicUser;
  ingredients: Ingredient[];
  accounts: PublicUser[];
  onClose: () => void;
}) {
  const todayKey = useMemo(() => getHCMDateKey(serverClock.nowDate()), []);
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(todayKey);
  const [category, setCategory] = useState('all');
  const [ingredientId, setIngredientId] = useState('all');
  const [staffId, setStaffId] = useState('all');
  const [stocktakeStatus, setStocktakeStatus] = useState<'all' | StocktakeStatus>('all');
  const [exporting, setExporting] = useState(false);
  const [exportedFile, setExportedFile] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const { showToast } = useToast();

  useEffect(() => {
    if (!open) return;
    setExportedFile(null);
    setErrorMsg(null);
  }, [open]);

  const categories = useMemo(
    () => Array.from(new Set(ingredients.map((i) => i.category))),
    [ingredients]
  );

  const expectedFile = getInventoryReportFileName(fromDate, toDate);

  const handleExport = async () => {
    setErrorMsg(null);
    setExporting(true);
    try {
      const filter: InventoryReportFilter = {
        fromDate,
        toDate,
        category: category === 'all' ? undefined : category,
        ingredientId: ingredientId === 'all' ? undefined : ingredientId,
        staffId: staffId === 'all' ? undefined : staffId,
        stocktakeStatus,
      };
      void actor;
      const reportData = await operationsRepository.getInventoryReportData(filter);
      const { fileName } = await exportInventoryReportToExcel(reportData);
      setExportedFile(fileName);
      showToast({
        kind: 'success',
        title: 'Đã xuất báo cáo kho (5 trang)',
        description: fileName,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể xuất tệp Excel kho.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Xuất báo cáo kho Excel (5 trang)"
      subtitle="Chọn khoảng thời gian và bộ lọc trước khi xuất tệp Excel."
      maxWidthClass={exportedFile ? 'sm:max-w-md' : 'sm:max-w-xl'}
      mobileCentered={Boolean(exportedFile)}
      preventBackdropClose={exporting}
      footer={
        exportedFile ? (
          <Button variant="primary" onClick={onClose} className="w-full sm:w-auto">
            Hoàn tất
          </Button>
        ) : (
          <>
            <Button
              variant="secondary"
              onClick={onClose}
              disabled={exporting}
              className="w-full sm:w-auto"
            >
              Đóng
            </Button>
            <Button
              variant="primary"
              loading={exporting}
              onClick={handleExport}
              leftIcon={<FileSpreadsheet className="h-4 w-4" aria-hidden="true" />}
              className="w-full sm:w-auto"
            >
              Xuất Excel kho
            </Button>
          </>
        )
      }
    >
      {exportedFile ? (
        <div className="py-6 px-2 flex flex-col items-center text-center">
          <SuccessCheckAnimation size="lg" />
          <h3 className="mt-4 text-lg font-semibold text-[#1E2521]">
            Xuất báo cáo kho thành công
          </h3>
          <p className="mt-1 text-sm text-[#5A645E]">
            Trình duyệt đã bắt đầu tải xuống tệp Excel 5 trang.
          </p>
          <div className="mt-4 rounded-xl bg-[#F4F3EE] border border-[#E2E4DE] px-4 py-2.5 text-xs sm:text-sm font-semibold text-[#315C48] break-all">
            {exportedFile}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Từ ngày
              </label>
              <input
                type="date"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Đến ngày
              </label>
              <input
                type="date"
                value={toDate}
                onChange={(e) => setToDate(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Nhóm nguyên liệu
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm cursor-pointer"
              >
                <option value="all">Tất cả nhóm</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Nguyên liệu cụ thể
              </label>
              <select
                value={ingredientId}
                onChange={(e) => setIngredientId(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm cursor-pointer"
              >
                <option value="all">Tất cả nguyên liệu</option>
                {ingredients.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Người thực hiện
              </label>
              <select
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm cursor-pointer"
              >
                <option value="all">Tất cả nhân sự</option>
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.full_name} ({a.employee_code})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#1E2521] mb-1">
                Trạng thái kiểm kê
              </label>
              <select
                value={stocktakeStatus}
                onChange={(e) => setStocktakeStatus(e.target.value as 'all' | StocktakeStatus)}
                className="w-full h-10 rounded-md border border-[#D4D9D3] bg-white px-3 text-sm cursor-pointer"
              >
                <option value="all">Tất cả trạng thái</option>
                <option value="pending">Chờ duyệt</option>
                <option value="approved">Đã duyệt</option>
                <option value="rejected">Bị từ chối</option>
                <option value="draft">Nháp</option>
              </select>
            </div>
          </div>

          <div className="rounded-xl bg-[#F7F7F4] border border-[#E4E6E1] p-3.5 text-xs space-y-1.5">
            <div className="text-[#626B66]">Tên tệp dự kiến</div>
            <div className="font-semibold text-[#315C48] break-all">{expectedFile}</div>
            <div className="pt-1.5 border-t border-[#E4E6E1] text-[#5A645E]">
              Gồm 5 trang: <strong>Tổng quan kho</strong>, <strong>Nhập kho</strong>,{' '}
              <strong>Xuất kho</strong>, <strong>Nhập - Xuất - Tồn</strong>, <strong>Kiểm kê</strong>.
            </div>
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl bg-[#FDECEC] border border-[#F5C2C2] px-4 py-3 text-sm text-[#B42828]"
            >
              {errorMsg}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
