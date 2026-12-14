import { PackageCode, ServicePackage } from '@/types/database';
import {
  Ingredient,
  StockAlertState,
  StocktakeDriftConflict,
  StocktakeItem,
} from '@/types/operations';

export const SHOP_INFO = {
  name: 'Cà Phê Học Bài',
  address: '30 Trung Mỹ Tây 1, phường Trung Mỹ Tây',
  hotline: '0909805403',
};

export const PACKAGE_CODES: readonly PackageCode[] = ['1h', '2h', '3h'] as const;

export const SERVICE_PACKAGES: Record<PackageCode, ServicePackage> = {
  '1h': {
    code: '1h',
    name: 'Gói 1 tiếng',
    duration_minutes: 60,
    price_vnd: 39000,
    active: true,
  },
  '2h': {
    code: '2h',
    name: 'Gói 2 tiếng',
    duration_minutes: 120,
    price_vnd: 59000,
    active: true,
  },
  '3h': {
    code: '3h',
    name: 'Gói 3 tiếng',
    duration_minutes: 180,
    price_vnd: 79000,
    active: true,
  },
};

export function generateAccessToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${generateAccessToken().slice(0, 16)}`;
}

export function getStockAlertState(
  ing: Pick<Ingredient, 'current_stock' | 'min_stock'>
): StockAlertState {
  if (ing.current_stock <= 0) return 'out_of_stock';
  if (ing.current_stock <= ing.min_stock) return 'low_stock';
  return 'normal';
}

export function roundQty(n: number): number {
  return Math.round(n * 1000) / 1000;
}

export class StocktakeDriftConflictError extends Error {
  public readonly conflicts: StocktakeDriftConflict[];

  constructor(conflicts: StocktakeDriftConflict[]) {
    const names = conflicts.map((c) => c.ingredient_name).join(', ');
    super(
      `Tồn kho của ${conflicts.length} nguyên liệu đã thay đổi trong lúc chờ duyệt (${names}). Vui lòng bấm cập nhật lại số hệ thống rồi kiểm tra trước khi duyệt.`
    );
    this.name = 'StocktakeDriftConflictError';
    this.conflicts = conflicts;
  }
}

export interface StocktakeReviewLineStatus {
  item: StocktakeItem;
  liveStock: number;
  drifted: boolean;
}

/**
 * Merges live ingredient stock with authoritative 409 STOCKTAKE_DRIFT_CONFLICT overrides
 * returned by the server when approval is rejected mid-modal.
 * Never mutates item.actual_stock or auto-approves.
 */
export function resolveStocktakeReviewLines(
  items: StocktakeItem[],
  ingredients: Pick<Ingredient, 'id' | 'current_stock'>[],
  serverLiveOverrides: Readonly<Record<string, number>> = {}
): StocktakeReviewLineStatus[] {
  return items.map((item) => {
    const override = serverLiveOverrides[item.ingredient_id];
    const liveIng = ingredients.find((i) => i.id === item.ingredient_id);
    const liveStock =
      typeof override === 'number'
        ? override
        : (liveIng?.current_stock ?? item.system_stock_at_count);
    const drifted =
      Math.round((liveStock - item.system_stock_at_count) * 1000) !== 0;
    return { item, liveStock, drifted };
  });
}
