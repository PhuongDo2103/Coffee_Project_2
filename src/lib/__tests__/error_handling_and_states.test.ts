import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AppHttpError,
  deduplicateErrorCopy,
  fetchWithTimeout,
  getHttpErrorMessage,
  normalizeClientError,
} from '@/lib/net/fetchClient';
import { dataRepository } from '@/lib/data/repository';
import { operationsRepository } from '@/lib/data/operationsRepository';
import {
  resolveStocktakeReviewLines,
  StocktakeDriftConflictError,
} from '@/lib/constants';
import { validateStocktakePhotoDataUrl } from '@/lib/validation/imageUpload';

describe('Error Handling, Network Loss, Timeout, HTTP Statuses & Recovery', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('normalizes raw browser network errors (Failed to fetch, Load failed, AbortError) into plain Vietnamese', () => {
    const cases = [
      new TypeError('Failed to fetch'),
      new TypeError('Load failed'),
      new TypeError('NetworkError when attempting to fetch resource.'),
      Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }),
    ];

    for (const err of cases) {
      const msg = normalizeClientError(err);
      expect(msg).not.toMatch(/Failed to fetch|Load failed|NetworkError|AbortError/i);
      expect(msg.length).toBeGreaterThan(15);
    }
  });

  it('handles HTTP 401, 403, 404, 409, 429, 500, 502 (HTML), and 503 (HTML) cleanly', async () => {
    // 401 -> AppHttpError(401)
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Phiên đăng nhập đã hết hạn.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(dataRepository.getDashboardMicas()).rejects.toMatchObject({
      name: 'AppHttpError',
      status: 401,
    });

    // 403 -> AppHttpError(403)
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Chỉ Chủ quán mới có quyền.' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(operationsRepository.listAccounts()).rejects.toMatchObject({
      name: 'AppHttpError',
      status: 403,
      message: 'Chỉ Chủ quán mới có quyền.',
    });

    // 404 on ReceiptPublicView -> returns null (distinct from 500/network!)
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ receipt: null }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    expect(await dataRepository.getReceiptByToken('nonexistent-token-123456')).toBeNull();

    // 409 STOCKTAKE_DRIFT_CONFLICT -> StocktakeDriftConflictError
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'STOCKTAKE_DRIFT_CONFLICT',
          conflicts: [
            {
              ingredient_id: 'ing-1',
              ingredient_name: 'Cà phê hạt',
              unit: 'kg',
              expected_stock: 5,
              actual_live_stock: 4,
            },
          ],
        }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    );
    await expect(operationsRepository.approveStocktake('stk-1')).rejects.toBeInstanceOf(
      StocktakeDriftConflictError
    );

    // 429 with Retry-After -> AppHttpError(429) with retryAfterSeconds
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Bạn đã thao tác quá nhiều lần.' }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '300' },
      })
    );
    await expect(dataRepository.getDashboardMicas()).rejects.toMatchObject({
      name: 'AppHttpError',
      status: 429,
      retryAfterSeconds: 300,
    });

    // 500 JSON -> AppHttpError(500)
    global.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Lỗi kết nối cơ sở dữ liệu.' }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    await expect(dataRepository.getReceiptByToken('valid-token-123456')).rejects.toMatchObject({
      name: 'AppHttpError',
      status: 500,
    });

    // 502 & 503 Gateway HTML pages (non-JSON) -> clean Vietnamese message, zero crash
    for (const gatewayStatus of [502, 503]) {
      global.fetch = vi.fn().mockResolvedValue(
        new Response('<html><body>502 Bad Gateway</body></html>', {
          status: gatewayStatus,
          headers: { 'Content-Type': 'text/html' },
        })
      );
      try {
        await operationsRepository.listIngredients();
        expect.unreachable(`Expected status ${gatewayStatus} to throw`);
      } catch (err) {
        expect(err).toBeInstanceOf(AppHttpError);
        const appErr = err as AppHttpError;
        expect(appErr.status).toBe(gatewayStatus);
        expect(appErr.message).toContain('Máy chủ đang tạm bận');
      }
    }
  });

  it('handles network loss during read and write operations with Vietnamese error (never raw Failed to fetch)', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    // Read failure
    await expect(dataRepository.getDashboardMicas()).rejects.toMatchObject({
      name: 'AppHttpError',
      isNetworkError: true,
    });

    // Write failure (must NOT silently succeed or auto-retry)
    await expect(
      dataRepository.startSession({
        mica_id: 1,
        package_code: '2h',
        payment_method: 'cash',
        idempotency_key: '11111111-1111-4111-8111-111111111111',
      })
    ).rejects.toMatchObject({
      name: 'AppHttpError',
      isNetworkError: true,
    });
    expect(global.fetch).toHaveBeenCalledTimes(2);
  });

  it('aborts slow API requests via AbortController timeout and reports Vietnamese timeout message', async () => {
    global.fetch = vi.fn().mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        })
    );

    try {
      await fetchWithTimeout('/api/micas', { method: 'GET' }, 40);
      expect.unreachable('Expected timeout error');
    } catch (err) {
      expect(err).toBeInstanceOf(AppHttpError);
      const appErr = err as AppHttpError;
      expect(appErr.isTimeout).toBe(true);
      expect(appErr.message).toContain('quá nhiều thời gian');
    }
  });

  it('recovers cleanly on retry once network / API comes back online', async () => {
    const mockFetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            micas: [{ mica_id: 1, mica_code: '01', active_session: null, total_paid_vnd: 0, latest_receipt: null }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    global.fetch = mockFetch;

    await expect(dataRepository.getDashboardMicas()).rejects.toBeInstanceOf(AppHttpError);
    const recovered = await dataRepository.getDashboardMicas();
    expect(recovered).toHaveLength(1);
    expect(recovered[0].mica_code).toBe('01');
  });

  it('rejects invalid / corrupted upload files cleanly in Vietnamese', () => {
    const nonImage = validateStocktakePhotoDataUrl('data:application/pdf;base64,JVBERi0xLjQ=');
    expect(nonImage.ok).toBe(false);

    const fakeJpg = validateStocktakePhotoDataUrl('data:image/jpeg;base64,bm90LWEtanBlZw==');
    expect(fakeJpg.ok).toBe(false);

    expect(getHttpErrorMessage(503)).toContain('Máy chủ đang tạm bận');
    expect(getHttpErrorMessage(403)).toContain('không có quyền');
  });

  it('verifies structural safeguards across StaffAuthGate, InventoryView, QrScannerModal, providers, and 404/error pages', () => {
    const authGate = fs.readFileSync(
      path.join(process.cwd(), 'src/features/auth/StaffAuthGate.tsx'),
      'utf8'
    );
    expect(authGate).toContain('setConnectionDegraded(true)');
    expect(authGate).toContain("window.addEventListener('offline'");
    expect(authGate).toContain("window.addEventListener('online'");

    const invView = fs.readFileSync(
      path.join(process.cwd(), 'src/features/inventory/InventoryView.tsx'),
      'utf8'
    );
    expect(invView).toMatch(/queryKey:\s*\['staff',\s*'accounts'\][\s\S]{0,80}enabled:\s*isOwner/);

    const qrModal = fs.readFileSync(
      path.join(process.cwd(), 'src/features/staff/QrScannerModal.tsx'),
      'utf8'
    );
    expect(qrModal).toContain('reader.onerror');
    expect(qrModal).toContain('img.onerror');

    const providers = fs.readFileSync(
      path.join(process.cwd(), 'src/app/providers.tsx'),
      'utf8'
    );
    expect(providers).toContain('mutations:');
    expect(providers).toContain('retry: false');

    for (const rel of ['src/app/not-found.tsx', 'src/app/error.tsx', 'src/app/global-error.tsx']) {
      const content = fs.readFileSync(path.join(process.cwd(), rel), 'utf8');
      expect(content).toContain('/dashboard');
    }

    // Visual QA follow-up checks (P2 & P3)
    expect(
      deduplicateErrorCopy(
        'Không thể kết nối mạng',
        'Không thể kết nối mạng. Vui lòng kiểm tra Wi-Fi hoặc mạng di động rồi thử lại.'
      )
    ).toBe('Vui lòng kiểm tra Wi-Fi hoặc mạng di động rồi thử lại.');
    expect(
      deduplicateErrorCopy('Không thể tải danh sách 20 thẻ', 'Không thể tải danh sách thẻ.')
    ).toContain('Vui lòng bấm Thử lại');
    expect(
      deduplicateErrorCopy(
        'Không thể tải báo cáo doanh thu',
        'Máy chủ đang tạm bận hoặc bảo trì. Vui lòng chờ vài giây rồi thử lại.'
      )
    ).toBe('Máy chủ đang tạm bận hoặc bảo trì. Vui lòng chờ vài giây rồi thử lại.');

    const staffView = fs.readFileSync(
      path.join(process.cwd(), 'src/features/staff/StaffView.tsx'),
      'utf8'
    );
    expect(staffView).not.toContain('type="month"');
    expect(staffView).toContain('VietnameseMonthPicker');
  });

  it('QA-DEF-001: immediately surfaces 409 STOCKTAKE_DRIFT_CONFLICT in ReviewStocktakeModal without mutating actual_stock or auto-approving', () => {
    const items = [
      {
        ingredient_id: 'ing-1',
        ingredient_code: 'NL-001',
        ingredient_name: 'Cà phê hạt Arabica',
        category: 'Cà phê',
        unit: 'kg',
        system_stock_at_count: 9,
        actual_stock: 8,
        difference: -1,
        applied_delta: null,
        reason: 'Hao hụt pha chế',
      },
      {
        ingredient_id: 'ing-2',
        ingredient_code: 'NL-002',
        ingredient_name: 'Sữa tươi',
        category: 'Sữa',
        unit: 'hộp',
        system_stock_at_count: 10,
        actual_stock: 10,
        difference: 0,
        applied_delta: null,
        reason: '',
      },
    ];
    // Before 409: cached ingredients still show 9 and 10 -> no drift yet
    const staleIngredients = [
      { id: 'ing-1', current_stock: 9 },
      { id: 'ing-2', current_stock: 10 },
    ];
    const beforeLines = resolveStocktakeReviewLines(items, staleIngredients, {});
    expect(beforeLines.some((l) => l.drifted)).toBe(false);

    // Mid-modal 409 returns conflict for ing-1 (9 -> 7) while staleIngredients hasn't refetched yet
    const after409Lines = resolveStocktakeReviewLines(items, staleIngredients, {
      'ing-1': 7,
    });
    expect(after409Lines[0]).toMatchObject({ liveStock: 7, drifted: true });
    expect(after409Lines[1]).toMatchObject({ liveStock: 10, drifted: false });
    // actual_stock must never be altered
    expect(after409Lines[0].item.actual_stock).toBe(8);

    // After manual reconcile updates system_stock_at_count to 7 (actual_stock stays 8, diff +1)
    const reconciledItems = [
      { ...items[0], system_stock_at_count: 7, difference: 1 },
      items[1],
    ];
    const afterReconcile = resolveStocktakeReviewLines(reconciledItems, staleIngredients, {
      'ing-1': 7,
      'ing-2': 10,
    });
    expect(afterReconcile.some((l) => l.drifted)).toBe(false);
    expect(afterReconcile[0].item.actual_stock).toBe(8);

    // Structural check: ReviewStocktakeModal handles StocktakeDriftConflictError without auto-approving
    const invModals = fs.readFileSync(
      path.join(process.cwd(), 'src/features/inventory/InventoryModals.tsx'),
      'utf8'
    );
    expect(invModals).toContain('err instanceof StocktakeDriftConflictError');
    expect(invModals).toContain('setServerLiveOverrides');

    // QA-OBS-001: Reset Data Warning Modal & AdvancedSettingsView explicitly list Reset Key & audit log
    const resetModals = fs.readFileSync(
      path.join(process.cwd(), 'src/features/settings/ResetModals.tsx'),
      'utf8'
    );
    const advSettings = fs.readFileSync(
      path.join(process.cwd(), 'src/features/settings/AdvancedSettingsView.tsx'),
      'utf8'
    );
    expect(resetModals).toContain('Reset Key');
    expect(resetModals).toContain('nhật ký bảo mật Reset');
    expect(advSettings).toContain('Reset Key');
    expect(advSettings).toContain('nhật ký bảo mật Reset');
  });
});
