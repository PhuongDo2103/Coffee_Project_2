/**
 * Strict validation for stocktake evidence image uploads.
 * Checks MIME type allowlist, max decoded size (2 MB), and real file magic bytes
 * (JPEG / PNG / WebP) to block non-image files, oversized files, and spoofed MIME types.
 */

export const MAX_STOCKTAKE_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

export const ALLOWED_STOCKTAKE_IMAGE_MIMES: readonly AllowedImageMime[] = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

export function detectImageMimeFromBytes(bytes: Uint8Array): AllowedImageMime | null {
  if (bytes.length < 3) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }

  return null;
}

function decodeBase64Prefix(base64Payload: string, maxChars = 32): Uint8Array | null {
  try {
    const clean = base64Payload.replace(/\s+/g, '');
    // Take multiple-of-4 prefix sufficient for 12+ bytes of header
    const takeLen = Math.min(clean.length, Math.floor(maxChars / 4) * 4);
    const slice = clean.slice(0, takeLen);
    if (!slice) return null;

    if (typeof atob === 'function') {
      const bin = atob(slice);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) {
        out[i] = bin.charCodeAt(i);
      }
      return out;
    }

    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(slice, 'base64'));
    }

    return null;
  } catch {
    return null;
  }
}

function estimateBase64ByteLength(base64Payload: string): number {
  const clean = base64Payload.replace(/\s+/g, '');
  let padding = 0;
  if (clean.endsWith('==')) padding = 2;
  else if (clean.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

/**
 * Validates a base64 image Data URL before persisting in Mock Engine.
 */
export function validateStocktakePhotoDataUrl(
  dataUrl: string
): { ok: true } | { ok: false; error: string } {
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl.trim());
  if (!match) {
    return {
      ok: false,
      error: 'Ảnh minh chứng không đúng định dạng dữ liệu ảnh hợp lệ (chỉ hỗ trợ JPG, PNG, WebP).',
    };
  }

  const declaredMime = match[1].toLowerCase();
  const base64Body = match[2];

  if (!ALLOWED_STOCKTAKE_IMAGE_MIMES.includes(declaredMime as AllowedImageMime)) {
    return {
      ok: false,
      error: 'Chỉ chấp nhận định dạng ảnh JPG, PNG hoặc WebP.',
    };
  }

  const decodedBytes = estimateBase64ByteLength(base64Body);
  if (decodedBytes <= 0) {
    return { ok: false, error: 'Tệp ảnh rỗng hoặc bị lỗi.' };
  }
  if (decodedBytes > MAX_STOCKTAKE_IMAGE_BYTES) {
    return {
      ok: false,
      error: 'Dung lượng ảnh vượt quá giới hạn tối đa 2 MB. Vui lòng chọn ảnh nhẹ hơn.',
    };
  }

  const headerBytes = decodeBase64Prefix(base64Body, 32);
  if (!headerBytes) {
    return {
      ok: false,
      error: 'Nội dung ảnh minh chứng không hợp lệ hoặc bị hỏng.',
    };
  }

  const actualMime = detectImageMimeFromBytes(headerBytes);
  if (!actualMime || actualMime !== declaredMime) {
    return {
      ok: false,
      error: 'Nội dung tệp không khớp định dạng ảnh hợp lệ (nghi ngờ tệp sai định dạng hoặc giả mạo MIME).',
    };
  }

  return { ok: true };
}

/**
 * Validates a browser File object (type, size, and real binary magic bytes)
 * and converts it into a safe Data URL for preview/storage.
 */
export async function validateStocktakeImageFile(
  file: File
): Promise<{ ok: true; dataUrl: string } | { ok: false; error: string }> {
  const declaredMime = (file.type || '').toLowerCase();
  if (!ALLOWED_STOCKTAKE_IMAGE_MIMES.includes(declaredMime as AllowedImageMime)) {
    return {
      ok: false,
      error: 'Chỉ chấp nhận tệp ảnh định dạng JPG, PNG hoặc WebP.',
    };
  }

  if (file.size <= 0) {
    return { ok: false, error: 'Tệp ảnh rỗng hoặc không đọc được.' };
  }

  if (file.size > MAX_STOCKTAKE_IMAGE_BYTES) {
    return {
      ok: false,
      error: 'Dung lượng ảnh vượt quá 2 MB. Vui lòng chọn ảnh có dung lượng nhỏ hơn.',
    };
  }

  // Read first 16 bytes to inspect true binary magic signature
  const headerBuffer = await file.slice(0, 16).arrayBuffer();
  const actualMime = detectImageMimeFromBytes(new Uint8Array(headerBuffer));
  if (!actualMime || actualMime !== declaredMime) {
    return {
      ok: false,
      error: 'Nội dung tệp không phải ảnh hợp lệ (tệp bị đổi đuôi hoặc giả mạo định dạng).',
    };
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve({ ok: true, dataUrl: reader.result });
      } else {
        resolve({ ok: false, error: 'Không thể đọc tệp ảnh đã chọn.' });
      }
    };
    reader.onerror = () => {
      resolve({ ok: false, error: 'Lỗi khi đọc tệp ảnh từ thiết bị.' });
    };
    reader.readAsDataURL(file);
  });
}
