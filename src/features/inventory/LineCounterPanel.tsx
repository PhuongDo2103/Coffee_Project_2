'use client';

import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, ClipboardList, Plus, Trash2 } from 'lucide-react';
import { operationsRepository } from '@/lib/data/operationsRepository';
import { getHCMDateKey, serverClock } from '@/lib/time';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { ErrorStateCard } from '@/components/ui/QueryStatePanel';
import { useToast } from '@/components/ui/ToastProvider';
import { normalizeClientError } from '@/lib/net/fetchClient';
import { LineCurrentItem } from '@/types/operations';

function formatDateKeyVN(dateKey: string): string {
  const parts = dateKey.split('-');
  if (parts.length !== 3) return dateKey;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

function formatQty(value: number): string {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value)
    ? String(value)
    : value.toLocaleString('vi-VN', { maximumFractionDigits: 3 });
}

interface LineCounterPanelProps {
  canInOut: boolean;
}

export function LineCounterPanel({ canInOut }: LineCounterPanelProps) {
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const todayKey = useMemo(() => getHCMDateKey(serverClock.nowDate()), []);
  const monthStart = `${todayKey.slice(0, 7)}-01`;
  const [fromDate, setFromDate] = useState(monthStart);
  const [toDate, setToDate] = useState(todayKey);

  const [refillOpen, setRefillOpen] = useState(false);
  const [countOpen, setCountOpen] = useState(false);

  const lineQuery = useQuery({
    queryKey: ['inventory', 'line', fromDate, toDate],
    queryFn: () => operationsRepository.getLineCounterData(fromDate, toDate),
    staleTime: 20_000,
  });

  const data = lineQuery.data;
  const items = data?.items ?? [];
  const dailyCounts = data?.daily_counts ?? [];

  const totalLineQty = useMemo(
    () => items.reduce((s, i) => s + i.line_stock, 0),
    [items]
  );
  const totalConsumedToday = useMemo(
    () => items.reduce((s, i) => s + (i.consumed_today ?? 0), 0),
    [items]
  );
  const countedItemsToday = useMemo(
    () => items.filter((i) => i.counted_today).length,
    [items]
  );

  const invalidateAll = () => {
    void queryClient.invalidateQueries({ queryKey: ['inventory'] });
  };

  if (lineQuery.isLoading) {
    return (
      <div className="rounded-xl bg-white border border-[#E4E6E1] p-6 text-sm text-[#4A544E]">
        Đang tải dữ liệu quầy line...
      </div>
    );
  }

  if (lineQuery.isError) {
    return (
      <ErrorStateCard
        title="Không thể tải dữ liệu Quầy line"
        error={lineQuery.error}
        onRetry={() => void lineQuery.refetch()}
        retrying={lineQuery.isFetching}
      />
    );
  }

  return (
    <div className="space-y-4">
      {/* Header action bar */}
      <div className="rounded-xl bg-white border border-[#E4E6E1] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-semibold text-[#1E2521]">Quầy line tự phục vụ</h3>
          <p className="text-xs text-[#4A544E] mt-0.5">
            Đã dùng trong ngày = Tồn đầu + Châm thêm - Còn lại cuối ngày
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setRefillOpen(true)}
          >
            <ArrowRightLeft className="h-4 w-4" />
            Xuất ra quầy line
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => setCountOpen(true)}
          >
            <ClipboardList className="h-4 w-4" />
            Chốt cuối ngày
          </Button>
        </div>
      </div>

      {/* Compact summary row */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="rounded-xl bg-white border border-[#E4E6E1] px-4 py-3">
          <div className="text-xs text-[#4A544E]">Tổng gói hiện trên quầy</div>
          <div className="mt-1 text-xl font-bold text-[#1E2521] tabular-nums">
            {formatQty(totalLineQty)}
          </div>
        </div>
        <div className="rounded-xl bg-white border border-[#E4E6E1] px-4 py-3">
          <div className="text-xs text-[#4A544E]">Đã dùng hôm nay</div>
          <div className="mt-1 text-xl font-bold text-[#315C48] tabular-nums">
            {formatQty(totalConsumedToday)}
          </div>
        </div>
        <div className="rounded-xl bg-white border border-[#E4E6E1] px-4 py-3">
          <div className="text-xs text-[#4A544E]">Số món đã chốt hôm nay</div>
          <div className="mt-1 text-xl font-bold text-[#1E2521] tabular-nums">
            {countedItemsToday} / {items.length}
          </div>
        </div>
      </div>

      {/* Current line stock table */}
      <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#EFEFEA]">
          <h4 className="text-sm font-semibold text-[#1E2521]">Tồn trên quầy hôm nay</h4>
        </div>
        {/* Mobile card layout */}
        <div className="sm:hidden divide-y divide-[#EFEFEA]">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[#4A544E]">
              Chưa có món nào được chọn cho quầy line. Vào tab <strong>Tồn kho hiện tại</strong>, bấm sửa món và tick <strong>&ldquo;Món trên quầy line&rdquo;</strong>.
            </div>
          ) : (
            items.map((item) => (
              <div key={item.ingredient_id} className="px-4 py-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-sm text-[#1E2521]">{item.name}</div>
                    <div className="text-xs text-[#4A544E]">
                      {item.code} - {item.category} ({item.unit})
                    </div>
                  </div>
                  {item.counted_today && item.consumed_today !== null ? (
                    <span className="shrink-0 rounded-md bg-[#E7F1EA] px-2 py-0.5 text-xs font-semibold text-[#224A37] tabular-nums">
                      Đã dùng {formatQty(item.consumed_today)}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-md bg-[#F2F2ED] px-2 py-0.5 text-xs text-[#6B736E]">
                      Chưa chốt
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-2 text-xs">
                  <div>
                    <div className="text-[#6B736E]">Kho trong</div>
                    <div className="font-medium text-[#1E2521] tabular-nums">{formatQty(item.warehouse_stock)}</div>
                  </div>
                  <div>
                    <div className="text-[#6B736E]">Tồn đầu</div>
                    <div className="font-medium text-[#1E2521] tabular-nums">{formatQty(item.opening_today)}</div>
                  </div>
                  <div>
                    <div className="text-[#6B736E]">Châm</div>
                    <div className="font-medium text-[#1E2521] tabular-nums">
                      {item.refilled_today > 0 ? `+${formatQty(item.refilled_today)}` : '-'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6B736E]">Tồn quầy</div>
                    <div className="font-semibold text-[#1E2521] tabular-nums">{formatQty(item.line_stock)}</div>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
        {/* Desktop table */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F7F7F4] text-xs font-semibold text-[#4A544E] border-b border-[#E4E6E1]">
              <tr>
                <th className="px-4 py-2.5 text-left">Món</th>
                <th className="px-4 py-2.5 text-left">Đơn vị</th>
                <th className="px-4 py-2.5 text-left">Kho trong</th>
                <th className="px-4 py-2.5 text-left">Tồn đầu quầy</th>
                <th className="px-4 py-2.5 text-left">Châm hôm nay</th>
                <th className="px-4 py-2.5 text-left">Tồn quầy hiện tại</th>
                <th className="px-4 py-2.5 text-left">Đã dùng hôm nay</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEFEA]">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-[#4A544E]">
                    Chưa có món nào được chọn cho quầy line. Vào tab <strong>Tồn kho hiện tại</strong>, bấm sửa món và tick <strong>&ldquo;Món trên quầy line&rdquo;</strong>.
                  </td>
                </tr>
              ) : (
                items.map((item) => (
                  <tr key={item.ingredient_id} className="hover:bg-[#FAFBF9]">
                    <td className="px-4 py-2.5 text-left">
                      <div className="font-medium text-[#1E2521]">{item.name}</div>
                      <div className="text-xs text-[#4A544E]">{item.code} - {item.category}</div>
                    </td>
                    <td className="px-4 py-2.5 text-left text-[#4A544E]">{item.unit}</td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E]">
                      {formatQty(item.warehouse_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E]">
                      {formatQty(item.opening_today)}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#1E2521]">
                      {item.refilled_today > 0 ? `+${formatQty(item.refilled_today)}` : '-'}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums font-semibold text-[#1E2521]">
                      {formatQty(item.line_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums">
                      {item.counted_today && item.consumed_today !== null ? (
                        <span className="font-semibold text-[#315C48]">
                          {formatQty(item.consumed_today)}
                        </span>
                      ) : (
                        <span className="text-xs text-[#6B736E]">Chưa chốt</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Daily consumption history */}
      <div className="rounded-xl bg-white border border-[#E4E6E1] overflow-hidden">
        <div className="px-4 py-3 border-b border-[#EFEFEA] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <h4 className="text-sm font-semibold text-[#1E2521]">Lịch sử tiêu thụ theo ngày</h4>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <label className="flex items-center gap-1.5 text-[#4A544E]">
              <span>Từ</span>
              <input
                type="date"
                value={fromDate}
                max={toDate}
                onChange={(e) => setFromDate(e.target.value)}
                className="rounded-lg border border-[#DCDCD3] px-2.5 py-1.5 text-xs text-[#1E2521] bg-white"
              />
            </label>
            <label className="flex items-center gap-1.5 text-[#4A544E]">
              <span>Đến</span>
              <input
                type="date"
                value={toDate}
                min={fromDate}
                onChange={(e) => setToDate(e.target.value)}
                className="rounded-lg border border-[#DCDCD3] px-2.5 py-1.5 text-xs text-[#1E2521] bg-white"
              />
            </label>
          </div>
        </div>
        {/* Mobile card layout */}
        <div className="sm:hidden divide-y divide-[#EFEFEA]">
          {dailyCounts.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-[#4A544E]">
              Chưa có lịch sử chốt cuối ngày trong khoảng ngày đã chọn.
            </div>
          ) : (
            dailyCounts.map((row) => (
              <div key={row.id} className="px-4 py-3 space-y-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium text-sm text-[#1E2521]">
                      {row.ingredient_name}{' '}
                      <span className="text-xs font-normal text-[#4A544E]">({row.unit})</span>
                    </div>
                    <div className="text-xs text-[#4A544E]">
                      {formatDateKeyVN(row.count_date)} - {row.note ? row.note : row.counted_by_name}
                    </div>
                  </div>
                  <span className="shrink-0 font-semibold text-sm text-[#315C48] tabular-nums">
                    -{formatQty(row.consumed_qty)}
                  </span>
                </div>
                <div className="text-xs text-[#4A544E] tabular-nums">
                  Đầu {formatQty(row.opening_stock)}
                  {row.refilled_qty > 0 ? ` + Châm ${formatQty(row.refilled_qty)}` : ''}
                  {' | '}Còn {formatQty(row.closing_stock)}
                </div>
              </div>
            ))
          )}
        </div>
        {/* Desktop table */}
        <div className="hidden sm:block overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F7F7F4] text-xs font-semibold text-[#4A544E] border-b border-[#E4E6E1]">
              <tr>
                <th className="px-4 py-2.5 text-left">Ngày</th>
                <th className="px-4 py-2.5 text-left">Món</th>
                <th className="px-4 py-2.5 text-left">Tồn đầu</th>
                <th className="px-4 py-2.5 text-left">Châm thêm</th>
                <th className="px-4 py-2.5 text-left">Còn lại</th>
                <th className="px-4 py-2.5 text-left">Đã dùng</th>
                <th className="px-4 py-2.5 text-left">Người chốt / Ca</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEFEA]">
              {dailyCounts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-sm text-[#4A544E]">
                    Chưa có lịch sử chốt cuối ngày trong khoảng ngày đã chọn.
                  </td>
                </tr>
              ) : (
                dailyCounts.map((row) => (
                  <tr key={row.id} className="hover:bg-[#FAFBF9]">
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E] whitespace-nowrap">
                      {formatDateKeyVN(row.count_date)}
                    </td>
                    <td className="px-4 py-2.5 text-left">
                      <span className="font-medium text-[#1E2521]">{row.ingredient_name}</span>
                      <span className="ml-1.5 text-xs text-[#4A544E]">({row.unit})</span>
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E]">
                      {formatQty(row.opening_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E]">
                      {row.refilled_qty > 0 ? `+${formatQty(row.refilled_qty)}` : '-'}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums text-[#4A544E]">
                      {formatQty(row.closing_stock)}
                    </td>
                    <td className="px-4 py-2.5 text-left tabular-nums font-semibold text-[#315C48]">
                      {formatQty(row.consumed_qty)}
                    </td>
                    <td className="px-4 py-2.5 text-left text-[#4A544E]">
                      <div>{row.note ? row.note : row.counted_by_name}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modals */}
      {refillOpen && (
        <RefillLineModal
          open={refillOpen}
          items={items}
          onClose={() => setRefillOpen(false)}
          onSuccess={() => {
            setRefillOpen(false);
            invalidateAll();
            showToast({
              kind: 'success',
              title: 'Đã xuất hàng ra quầy line',
              description: 'Kho trong đã tự trừ và quầy line đã tự cộng.',
            });
          }}
        />
      )}
      {countOpen && (
        <DailyCountModal
          open={countOpen}
          todayKey={todayKey}
          items={items}
          onClose={() => setCountOpen(false)}
          onSuccess={() => {
            setCountOpen(false);
            invalidateAll();
            showToast({
              kind: 'success',
              title: 'Đã lưu chốt cuối ngày',
              description: 'Web đã tự tính số gói đã sử dụng trong ngày.',
            });
          }}
        />
      )}
    </div>
  );
}

function RefillLineModal({
  open,
  items,
  onClose,
  onSuccess,
}: {
  open: boolean;
  items: LineCurrentItem[];
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [rows, setRows] = useState<Array<{ ingredient_id: string; quantity: string }>>([
    { ingredient_id: items[0]?.ingredient_id ?? '', quantity: '' },
  ]);
  const [staffName, setStaffName] = useState('');
  const [shiftLabel, setShiftLabel] = useState<'Ca sáng' | 'Ca tối'>('Ca sáng');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : undefined
  );

  const byId = useMemo(() => new Map(items.map((i) => [i.ingredient_id, i])), [items]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const parsed = rows
      .filter((r) => r.ingredient_id && r.quantity.trim() !== '')
      .map((r) => ({
        ingredient_id: r.ingredient_id,
        quantity: Number(r.quantity),
      }));

    if (parsed.length === 0) {
      setError('Vui lòng chọn món và nhập số lượng.');
      return;
    }
    for (const p of parsed) {
      if (!Number.isFinite(p.quantity) || p.quantity <= 0) {
        setError('Số lượng xuất ra quầy phải lớn hơn 0.');
        return;
      }
      const ing = byId.get(p.ingredient_id);
      if (ing && p.quantity > ing.warehouse_stock) {
        setError(
          `"${ing.name}" chỉ còn ${formatQty(ing.warehouse_stock)} ${ing.unit} trong kho.`
        );
        return;
      }
    }

    if (!staffName.trim()) {
      setError('Vui lòng nhập tên nhân viên thực hiện.');
      return;
    }

    setSubmitting(true);
    try {
      const metaNote = `NV: ${staffName.trim()} - ${shiftLabel}`;
      const finalNote = note.trim() ? `${metaNote} | ${note.trim()}` : metaNote;
      await operationsRepository.refillLineFromWarehouse({
        items: parsed,
        note: finalNote,
        idempotency_key: idempotencyKey,
      });
      onSuccess();
    } catch (err) {
      setError(normalizeClientError(err, 'Không thể xuất hàng ra quầy line.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Xuất ra quầy line" maxWidthClass="max-w-lg">
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <p className="text-xs text-[#4A544E]">
          Hệ thống sẽ tự tạo phiếu xuất kho, trừ kho trong và cộng vào quầy line.
        </p>

        <div className="space-y-2.5">
          {rows.map((row, idx) => {
            const ing = byId.get(row.ingredient_id);
            return (
              <div
                key={idx}
                className="flex flex-col sm:flex-row sm:items-end gap-2 rounded-lg border border-[#E4E6E1] p-2.5 bg-[#F7F7F4]"
              >
                <div className="flex-1 min-w-0">
                  <label className="block text-[11px] font-medium text-[#4A544E] mb-1">
                    Món
                  </label>
                  <select
                    value={row.ingredient_id}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, i) =>
                          i === idx ? { ...r, ingredient_id: e.target.value } : r
                        )
                      )
                    }
                    className="w-full rounded-lg border border-[#DCDCD3] bg-white px-2.5 py-2 text-sm text-[#1E2521]"
                  >
                    {items.map((it) => (
                      <option key={it.ingredient_id} value={it.ingredient_id}>
                        {it.name} (kho: {formatQty(it.warehouse_stock)} {it.unit})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="w-full sm:w-32">
                  <label className="block text-[11px] font-medium text-[#4A544E] mb-1">
                    Số lượng {ing ? `(${ing.unit})` : ''}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={row.quantity}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r, i) =>
                          i === idx ? { ...r, quantity: e.target.value } : r
                        )
                      )
                    }
                    placeholder="VD: 20"
                    className="w-full rounded-lg border border-[#DCDCD3] bg-white px-2.5 py-2 text-sm text-[#1E2521] tabular-nums"
                  />
                </div>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((prev) => prev.filter((_, i) => i !== idx))}
                    className="self-end p-2 text-[#B02A2A] hover:bg-[#FDF0F0] rounded-lg cursor-pointer"
                    aria-label="Xóa dòng"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() =>
            setRows((prev) => [
              ...prev,
              { ingredient_id: items[0]?.ingredient_id ?? '', quantity: '' },
            ])
          }
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#315C48] hover:underline cursor-pointer"
        >
          <Plus className="h-3.5 w-3.5" />
          Thêm món khác
        </button>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Tên nhân viên <span className="text-[#B02A2A]">*</span>
            </label>
            <input
              type="text"
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              placeholder="VD: Lan, Minh..."
              className="w-full rounded-lg border border-[#DCDCD3] bg-white px-3 py-2 text-sm text-[#1E2521]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Ca làm <span className="text-[#B02A2A]">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(['Ca sáng', 'Ca tối'] as const).map((shift) => (
                <button
                  key={shift}
                  type="button"
                  onClick={() => setShiftLabel(shift)}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium cursor-pointer transition-colors ${
                    shiftLabel === shift
                      ? 'border-[#315C48] bg-[#315C48] text-white'
                      : 'border-[#DCDCD3] bg-white text-[#4A544E] hover:bg-[#F7F7F4]'
                  }`}
                >
                  {shift}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#4A544E] mb-1">
            Ghi chú thêm (không bắt buộc)
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Châm thêm buổi chiều"
            className="w-full rounded-lg border border-[#DCDCD3] bg-white px-3 py-2 text-sm text-[#1E2521]"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-[#F2C6C6] bg-[#FDF0F0] px-3 py-2 text-xs text-[#B02A2A]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? 'Đang lưu...' : 'Xác nhận xuất ra quầy'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function DailyCountModal({
  open,
  todayKey,
  items,
  onClose,
  onSuccess,
}: {
  open: boolean;
  todayKey: string;
  items: LineCurrentItem[];
  onClose: () => void;
  onSuccess: () => void;
}) {
  const [closingMap, setClosingMap] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const it of items) {
      if (it.counted_today && it.last_closing_today !== null) {
        init[it.ingredient_id] = String(it.last_closing_today);
      } else {
        init[it.ingredient_id] = '';
      }
    }
    return init;
  });
  const [staffName, setStaffName] = useState('');
  const [shiftLabel, setShiftLabel] = useState<'Ca sáng' | 'Ca tối'>('Ca tối');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const payload: Array<{ ingredient_id: string; closing_stock: number }> = [];
    for (const it of items) {
      const raw = (closingMap[it.ingredient_id] ?? '').trim();
      if (raw === '') continue;
      const val = Number(raw);
      const available = Math.round((it.opening_today + it.refilled_today) * 1000) / 1000;
      if (!Number.isFinite(val) || val < 0) {
        setError(`Số còn lại của "${it.name}" không được âm.`);
        return;
      }
      if (val > available) {
        setError(
          `Số còn lại của "${it.name}" (${formatQty(val)}) lớn hơn tổng có trên quầy (${formatQty(available)}).`
        );
        return;
      }
      payload.push({ ingredient_id: it.ingredient_id, closing_stock: val });
    }

    if (payload.length === 0) {
      setError('Vui lòng nhập số gói còn lại cho ít nhất 1 món.');
      return;
    }

    if (!staffName.trim()) {
      setError('Vui lòng nhập tên nhân viên chốt cuối ngày.');
      return;
    }

    setSubmitting(true);
    try {
      const metaNote = `NV: ${staffName.trim()} - ${shiftLabel}`;
      const finalNote = note.trim() ? `${metaNote} | ${note.trim()}` : metaNote;
      await operationsRepository.submitLineDailyCount({
        count_date: todayKey,
        items: payload,
        note: finalNote,
      });
      onSuccess();
    } catch (err) {
      setError(normalizeClientError(err, 'Không thể lưu chốt cuối ngày quầy line.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Chốt cuối ngày quầy line (${formatDateKeyVN(todayKey)})`}
      maxWidthClass="max-w-2xl"
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <p className="text-xs text-[#4A544E]">
          Đếm số gói còn lại trên quầy và nhập vào cột &ldquo;Còn lại cuối ngày&rdquo;. Web tự tính số gói đã dùng.
        </p>

        <div className="overflow-x-auto rounded-lg border border-[#E4E6E1]">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F7F7F4] text-xs font-semibold text-[#4A544E] border-b border-[#E4E6E1]">
              <tr>
                <th className="px-3 py-2 text-left">Món</th>
                <th className="px-3 py-2 text-left">Tồn đầu + Châm</th>
                <th className="px-3 py-2 text-left">Còn lại cuối ngày</th>
                <th className="px-3 py-2 text-left">Đã dùng</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFEFEA]">
              {items.map((it) => {
                const available =
                  Math.round((it.opening_today + it.refilled_today) * 1000) / 1000;
                const raw = (closingMap[it.ingredient_id] ?? '').trim();
                const num = raw === '' ? null : Number(raw);
                const invalid =
                  num !== null && (!Number.isFinite(num) || num < 0 || num > available);
                const consumed =
                  num !== null && !invalid
                    ? Math.round((available - num) * 1000) / 1000
                    : null;

                return (
                  <tr key={it.ingredient_id}>
                    <td className="px-3 py-2 text-left">
                      <div className="font-medium text-[#1E2521]">{it.name}</div>
                      <div className="text-[11px] text-[#4A544E]">{it.unit}</div>
                    </td>
                    <td className="px-3 py-2 text-left tabular-nums text-[#4A544E]">
                      {formatQty(it.opening_today)}
                      {it.refilled_today > 0 ? ` + ${formatQty(it.refilled_today)}` : ''}
                      {' = '}
                      <span className="font-medium text-[#1E2521]">{formatQty(available)}</span>
                    </td>
                    <td className="px-3 py-2 text-left">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={closingMap[it.ingredient_id] ?? ''}
                        onChange={(e) =>
                          setClosingMap((prev) => ({
                            ...prev,
                            [it.ingredient_id]: e.target.value,
                          }))
                        }
                        placeholder="Số còn lại"
                        className={`w-32 rounded-lg border px-2.5 py-1.5 text-sm tabular-nums bg-white ${
                          invalid
                            ? 'border-[#C93636] text-[#B02A2A]'
                            : 'border-[#DCDCD3] text-[#1E2521]'
                        }`}
                      />
                    </td>
                    <td className="px-3 py-2 text-left tabular-nums">
                      {invalid ? (
                        <span className="text-xs text-[#B02A2A]">Không hợp lệ</span>
                      ) : consumed !== null ? (
                        <span className="font-semibold text-[#315C48]">
                          {formatQty(consumed)} {it.unit}
                        </span>
                      ) : (
                        <span className="text-[#6B736E]">-</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Tên nhân viên <span className="text-[#B02A2A]">*</span>
            </label>
            <input
              type="text"
              value={staffName}
              onChange={(e) => setStaffName(e.target.value)}
              placeholder="VD: Lan, Minh..."
              className="w-full rounded-lg border border-[#DCDCD3] bg-white px-3 py-2 text-sm text-[#1E2521]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[#4A544E] mb-1">
              Ca làm <span className="text-[#B02A2A]">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2">
              {(['Ca sáng', 'Ca tối'] as const).map((shift) => (
                <button
                  key={shift}
                  type="button"
                  onClick={() => setShiftLabel(shift)}
                  className={`rounded-lg border px-3 py-2 text-sm font-medium cursor-pointer transition-colors ${
                    shiftLabel === shift
                      ? 'border-[#315C48] bg-[#315C48] text-white'
                      : 'border-[#DCDCD3] bg-white text-[#4A544E] hover:bg-[#F7F7F4]'
                  }`}
                >
                  {shift}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-[#4A544E] mb-1">
            Ghi chú thêm (không bắt buộc)
          </label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="VD: Cuối ca tối"
            className="w-full rounded-lg border border-[#DCDCD3] bg-white px-3 py-2 text-sm text-[#1E2521]"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-[#F2C6C6] bg-[#FDF0F0] px-3 py-2 text-xs text-[#B02A2A]">
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            Hủy
          </Button>
          <Button type="submit" variant="primary" disabled={submitting}>
            {submitting ? 'Đang lưu...' : 'Lưu chốt cuối ngày'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
