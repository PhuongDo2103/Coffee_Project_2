export const DEFAULT_API_TIMEOUT_MS = 15_000;

export interface AppHttpErrorOptions {
  status?: number;
  code?: string;
  retryAfterSeconds?: number;
  isNetworkError?: boolean;
  isTimeout?: boolean;
}

/**
 * Structured client-side error with clean Vietnamese user-facing messages.
 * Distinguishes network loss, timeout, 401/403/404/409/429, and 5xx server failures.
 */
export class AppHttpError extends Error {
  public readonly status: number;
  public readonly code?: string;
  public readonly retryAfterSeconds?: number;
  public readonly isNetworkError: boolean;
  public readonly isTimeout: boolean;

  constructor(message: string, opts: AppHttpErrorOptions = {}) {
    super(message);
    this.name = 'AppHttpError';
    this.status = opts.status ?? 0;
    this.code = opts.code;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.isNetworkError = Boolean(opts.isNetworkError);
    this.isTimeout = Boolean(opts.isTimeout);
  }
}

const RAW_NETWORK_ERROR_RE =
  /failed to fetch|load failed|networkerror|network request failed|fetch failed|the internet connection appears to be offline|err_internet_disconnected/i;

const RAW_ABORT_ERROR_RE = /aborted|aborterror|timeout/i;

export function isNetworkLikeError(err: unknown): boolean {
  if (err instanceof AppHttpError) {
    return err.isNetworkError || err.isTimeout;
  }
  if (err instanceof Error) {
    if (err.name === 'AbortError') return true;
    return RAW_NETWORK_ERROR_RE.test(err.message) || RAW_ABORT_ERROR_RE.test(err.message);
  }
  return false;
}

/**
 * Normalizes any thrown error into plain, elderly-friendly Vietnamese.
 * Guarantees raw English browser errors like "Failed to fetch" or "Load failed"
 * are never exposed to the user.
 */
export function normalizeClientError(
  err: unknown,
  fallback = 'Không thể xử lý yêu cầu. Vui lòng thử lại.'
): string {
  if (err instanceof AppHttpError) {
    return err.message;
  }
  if (err instanceof Error) {
    const msg = (err.message ?? '').trim();
    if (!msg) return fallback;
    if (err.name === 'AbortError' || RAW_ABORT_ERROR_RE.test(msg)) {
      return 'Kết nối tới máy chủ mất quá nhiều thời gian. Vui lòng kiểm tra mạng và thử lại.';
    }
    if (RAW_NETWORK_ERROR_RE.test(msg)) {
      return 'Không thể kết nối mạng. Vui lòng kiểm tra Wi-Fi hoặc mạng di động rồi thử lại.';
    }
    if (/unexpected token|json|syntaxerror/i.test(msg)) {
      return 'Máy chủ trả về phản hồi không hợp lệ. Vui lòng thử lại sau ít phút.';
    }
    return msg;
  }
  return fallback;
}

/**
 * Returns a clean, consistent Vietnamese error message for HTTP status codes.
 */
export function getHttpErrorMessage(
  status: number,
  serverMessage?: string | null,
  retryAfterSeconds?: number
): string {
  const cleanServer =
    typeof serverMessage === 'string' &&
    serverMessage.trim().length > 0 &&
    !RAW_NETWORK_ERROR_RE.test(serverMessage)
      ? serverMessage.trim()
      : null;

  if (status === 401) {
    return (
      cleanServer ??
      'Thời gian đăng nhập đã hết hoặc tài khoản đã bị khóa. Vui lòng đăng nhập lại.'
    );
  }
  if (status === 403) {
    return cleanServer ?? 'Bạn không có quyền thực hiện chức năng này.';
  }
  if (status === 404) {
    return cleanServer ?? 'Không tìm thấy dữ liệu được yêu cầu.';
  }
  if (status === 409) {
    return (
      cleanServer ??
      'Dữ liệu vừa được cập nhật ở nơi khác. Vui lòng tải lại và kiểm tra trước khi thử lại.'
    );
  }
  if (status === 429) {
    if (cleanServer) return cleanServer;
    if (retryAfterSeconds && retryAfterSeconds > 0) {
      const mins = Math.ceil(retryAfterSeconds / 60);
      return `Bạn thao tác quá nhiều lần. Vui lòng thử lại sau ${mins} phút.`;
    }
    return 'Bạn thao tác quá nhiều lần. Vui lòng chờ một lát rồi thử lại.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return 'Máy chủ đang tạm bận hoặc bảo trì. Vui lòng chờ vài giây rồi thử lại.';
  }
  if (status >= 500) {
    return cleanServer ?? 'Hệ thống đang gặp sự cố tạm thời. Vui lòng thử lại sau ít phút.';
  }
  return cleanServer ?? 'Không thể xử lý yêu cầu. Vui lòng thử lại.';
}

/**
 * Wrapper around global fetch() with AbortController timeout and clean Vietnamese
 * network/timeout error classification. Never retries automatically.
 */
export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_API_TIMEOUT_MS
): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new AppHttpError(
      'Thiết bị đang mất kết nối Internet. Vui lòng kiểm tra Wi-Fi hoặc mạng di động rồi thử lại.',
      { status: 0, isNetworkError: true }
    );
  }

  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new AppHttpError(
        'Kết nối tới máy chủ mất quá nhiều thời gian. Vui lòng kiểm tra mạng và thử lại.',
        { status: 0, isTimeout: true }
      );
    }
    if (externalSignal?.aborted) {
      throw err;
    }
    throw new AppHttpError(
      'Không thể kết nối mạng. Vui lòng kiểm tra Wi-Fi hoặc mạng di động rồi thử lại.',
      { status: 0, isNetworkError: true }
    );
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export function parseRetryAfterHeader(res: Response): number | undefined {
  const raw = res.headers.get('Retry-After');
  if (!raw) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : undefined;
}

const DEFAULT_ERROR_GUIDANCE =
  'Hệ thống đang gặp sự cố tạm thời. Vui lòng bấm Thử lại sau vài giây.';

const GENERIC_RESTATEMENT_RE =
  /^(không thể tải|không thể tạo|không thể lấy|lỗi tải|lỗi khi tải)\b/i;

const ACTIONABLE_DETAIL_RE =
  /(vui lòng|thử lại|kiểm tra|mạng|internet|bảo trì|tạm bận|hết hạn|quyền|khóa|quá nhiều)/i;

/**
 * Prevents repetitive title + subtitle copy (e.g. title "Không thể tải danh sách 20 thẻ"
 * stacked directly above "Không thể tải danh sách thẻ." or repeating the exact title prefix).
 */
export function deduplicateErrorCopy(title: string, rawMessage: string): string {
  const cleanTitle = title.trim().replace(/[.!?…]+$/, '');
  const cleanMsg = rawMessage.trim();
  if (!cleanMsg) return DEFAULT_ERROR_GUIDANCE;

  const lowerTitle = cleanTitle.toLowerCase();
  const lowerMsg = cleanMsg.toLowerCase();

  if (lowerMsg.startsWith(lowerTitle)) {
    const remainder = cleanMsg
      .slice(cleanTitle.length)
      .replace(/^[\s.:;–—-]+/, '')
      .trim();
    if (remainder.length > 0) {
      return remainder.charAt(0).toUpperCase() + remainder.slice(1);
    }
    return DEFAULT_ERROR_GUIDANCE;
  }

  if (
    GENERIC_RESTATEMENT_RE.test(cleanMsg) &&
    !ACTIONABLE_DETAIL_RE.test(cleanMsg) &&
    cleanMsg.length <= 72
  ) {
    return DEFAULT_ERROR_GUIDANCE;
  }

  return cleanMsg;
}
