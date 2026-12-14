/**
 * High-DPI Canvas PNG chart renderer for ExcelJS workbooks.
 * Produces crisp, print-friendly charts in CoffeeTime's exact brand palette.
 * Returns null gracefully when executed outside a browser (e.g., Node Vitest).
 */

const COLORS = {
  primary: '#315C48',
  primaryDark: '#274A39',
  sage: '#A9C1B0',
  gold: '#D9B66F',
  danger: '#C93B3B',
  textPrimary: '#252B28',
  textSecondary: '#737B76',
  grid: '#E8ECE8',
  bg: '#FFFFFF',
};

function createCanvas(width: number, height: number): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} | null {
  if (typeof document === 'undefined') return null;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.scale(scale, scale);

  // Clean white background with hairline border
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#E5E8E5';
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  return { canvas, ctx };
}

function formatCompactVnd(val: number): string {
  if (val === 0) return '0';
  const abs = Math.abs(val);
  if (abs >= 1_000_000) return `${(val / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${Math.round(val / 1_000)}k`;
  return String(val);
}

/**
 * Vertical Bar Chart (with optional Net Revenue line overlay for Yearly combo chart).
 */
export function renderBarChartPng(opts: {
  title: string;
  subtitle?: string;
  labels: string[];
  values: number[];
  lineValues?: number[];
  barLabel?: string;
  lineLabel?: string;
  width?: number;
  height?: number;
}): string | null {
  const width = opts.width ?? 680;
  const height = opts.height ?? 290;
  const setup = createCanvas(width, height);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  // Title
  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = 'bold 14px "Segoe UI", Calibri, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(opts.title, 18, 26);

  if (opts.subtitle) {
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '11px "Segoe UI", Calibri, sans-serif';
    ctx.fillText(opts.subtitle, 18, 43);
  }

  // Legend (if combo)
  if (opts.lineValues) {
    ctx.font = '11px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText(opts.lineLabel ?? 'Doanh thu thực tế', width - 18, 25);
    ctx.fillStyle = COLORS.gold;
    ctx.fillRect(width - 135, 19, 14, 3);

    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText(opts.barLabel ?? 'Tổng tiền đã thu', width - 150, 25);
    ctx.fillStyle = COLORS.primary;
    ctx.fillRect(width - 256, 16, 10, 10);
  }

  const padLeft = 56;
  const padRight = 20;
  const padTop = opts.subtitle ? 58 : 46;
  const padBottom = 42;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const allVals = [...opts.values, ...(opts.lineValues ?? [])];
  const rawMax = Math.max(0, ...allVals);
  const maxVal = rawMax > 0 ? Math.ceil((rawMax * 1.15) / 1000) * 1000 : 100_000;

  // Gridlines & Y-axis labels
  const steps = 4;
  ctx.font = '10px "Segoe UI", Calibri, sans-serif';
  ctx.textAlign = 'right';
  for (let i = 0; i <= steps; i++) {
    const y = padTop + plotH - (plotH * i) / steps;
    const val = (maxVal * i) / steps;
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();

    ctx.fillStyle = COLORS.textSecondary;
    ctx.fillText(formatCompactVnd(val), padLeft - 8, y + 3);
  }

  const count = Math.max(1, opts.labels.length);
  const stepW = plotW / count;
  const barW = Math.max(4, Math.min(28, stepW * 0.58));

  // Bars
  const points: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < count; i++) {
    const val = Math.max(0, opts.values[i] ?? 0);
    const barH = maxVal > 0 ? (val / maxVal) * plotH : 0;
    const cx = padLeft + stepW * i + stepW / 2;
    const x = cx - barW / 2;
    const y = padTop + plotH - barH;

    if (barH > 0) {
      ctx.fillStyle = COLORS.primary;
      ctx.fillRect(x, y, barW, barH);
    }

    // Value label above bar if <= 14 bars and val > 0
    if (count <= 14 && val > 0) {
      ctx.fillStyle = COLORS.textPrimary;
      ctx.font = 'bold 9.5px "Segoe UI", Calibri, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(formatCompactVnd(val), cx, Math.max(padTop + 10, y - 5));
    }

    // X-axis label (skip every other if > 20 labels so nothing overlaps)
    const showLabel = count <= 16 || i % 2 === 0 || i === count - 1;
    if (showLabel) {
      ctx.fillStyle = COLORS.textSecondary;
      ctx.font = '10px "Segoe UI", Calibri, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(opts.labels[i], cx, height - padBottom + 16);
    }

    if (opts.lineValues) {
      const lv = Math.max(0, opts.lineValues[i] ?? 0);
      const ly = padTop + plotH - (lv / maxVal) * plotH;
      points.push({ x: cx, y: ly });
    }
  }

  // Optional Net Revenue Line overlay
  if (opts.lineValues && points.length > 1) {
    ctx.strokeStyle = COLORS.gold;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    points.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.stroke();

    points.forEach((pt) => {
      ctx.fillStyle = COLORS.bg;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = COLORS.gold;
      ctx.lineWidth = 2;
      ctx.stroke();
    });
  }

  return canvas.toDataURL('image/png');
}

/**
 * Donut Chart for Cash vs Transfer breakdown.
 */
export function renderDonutChartPng(opts: {
  title: string;
  cashVnd: number;
  transferVnd: number;
  width?: number;
  height?: number;
}): string | null {
  const width = opts.width ?? 340;
  const height = opts.height ?? 220;
  const setup = createCanvas(width, height);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = 'bold 13px "Segoe UI", Calibri, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(opts.title, 16, 22);

  const total = opts.cashVnd + opts.transferVnd;
  const contentTop = 34;
  const contentBottom = height - 10;
  const availH = Math.max(70, contentBottom - contentTop);
  const cy = contentTop + availH / 2;
  const outerR = Math.min(60, Math.floor(availH / 2 - 4));
  const innerR = Math.round(outerR * 0.58);
  const cx = Math.max(outerR + 20, Math.round(width * 0.25));

  if (total <= 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.fillStyle = '#E8ECE8';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '11px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('0đ', cx, cy + 4);
  } else {
    const cashAngle = (opts.cashVnd / total) * Math.PI * 2;
    const start = -Math.PI / 2;

    // Cash slice
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, start, start + cashAngle);
    ctx.closePath();
    ctx.fillStyle = COLORS.primary;
    ctx.fill();

    // Transfer slice
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outerR, start + cashAngle, start + Math.PI * 2);
    ctx.closePath();
    ctx.fillStyle = COLORS.gold;
    ctx.fill();

    // Center cutout
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fillStyle = COLORS.bg;
    ctx.fill();

    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = 'bold 11px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(formatCompactVnd(total), cx, cy + 4);
  }

  // Legend on right — dynamically centered vertically so bottom text never clips
  const cashPct = total > 0 ? Math.round((opts.cashVnd / total) * 100) : 0;
  const transferPct = total > 0 ? 100 - cashPct : 0;
  const lx = cx + outerR + 24;
  const legendGap = Math.min(44, Math.max(36, Math.round(availH * 0.42)));
  const y1 = Math.round(cy - legendGap / 2 + 2);
  const y2 = Math.round(cy + legendGap / 2 + 2);

  const drawLegend = (y: number, color: string, label: string, vnd: number, pct: number) => {
    ctx.fillStyle = color;
    ctx.fillRect(lx, y - 9, 10, 10);
    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = 'bold 11.5px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`${label} (${pct}%)`, lx + 16, y);
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '11px "Segoe UI", Calibri, sans-serif';
    ctx.fillText(`${new Intl.NumberFormat('vi-VN').format(vnd)}đ`, lx + 16, y + 15);
  };

  drawLegend(y1, COLORS.primary, 'Tiền mặt', opts.cashVnd, cashPct);
  drawLegend(y2, COLORS.gold, 'Chuyển khoản', opts.transferVnd, transferPct);

  return canvas.toDataURL('image/png');
}

/**
 * Grouped Bar Chart comparing Initial vs Extension counts for 1h, 2h and 3h packages.
 */
export function renderGroupedBarChartPng(opts: {
  title: string;
  initial1h: number;
  extension1h: number;
  initial2h: number;
  extension2h: number;
  initial3h: number;
  extension3h: number;
  width?: number;
  height?: number;
}): string | null {
  const width = opts.width ?? 340;
  const height = opts.height ?? 220;
  const setup = createCanvas(width, height);
  if (!setup) return null;
  const { canvas, ctx } = setup;

  ctx.fillStyle = COLORS.textPrimary;
  ctx.font = 'bold 13.5px "Segoe UI", Calibri, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(opts.title, 16, 25);

  // Legend
  ctx.fillStyle = COLORS.primary;
  ctx.fillRect(16, 36, 10, 10);
  ctx.fillStyle = COLORS.textSecondary;
  ctx.font = '10.5px "Segoe UI", Calibri, sans-serif';
  ctx.fillText('Mua ban đầu', 30, 45);

  ctx.fillStyle = COLORS.sage;
  ctx.fillRect(114, 36, 10, 10);
  ctx.fillStyle = COLORS.textSecondary;
  ctx.fillText('Gia hạn', 128, 45);

  const padLeft = 36;
  const padRight = 20;
  const padTop = 62;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    4,
    opts.initial1h,
    opts.extension1h,
    opts.initial2h,
    opts.extension2h,
    opts.initial3h,
    opts.extension3h
  );
  const roundedMax = Math.ceil(maxVal * 1.2);

  // Gridlines
  for (let i = 0; i <= 3; i++) {
    const y = padTop + plotH - (plotH * i) / 3;
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(padLeft, y);
    ctx.lineTo(width - padRight, y);
    ctx.stroke();

    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '10px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(String(Math.round((roundedMax * i) / 3)), padLeft - 6, y + 3);
  }

  const groups = [
    { label: 'Gói 1 tiếng', a: opts.initial1h, b: opts.extension1h },
    { label: 'Gói 2 tiếng', a: opts.initial2h, b: opts.extension2h },
    { label: 'Gói 3 tiếng', a: opts.initial3h, b: opts.extension3h },
  ];

  const groupW = plotW / groups.length;
  const barW = 22;
  const gap = 6;

  groups.forEach((g, idx) => {
    const center = padLeft + groupW * idx + groupW / 2;
    const hA = (g.a / roundedMax) * plotH;
    const hB = (g.b / roundedMax) * plotH;

    // Bar A (Initial)
    ctx.fillStyle = COLORS.primary;
    ctx.fillRect(center - barW - gap / 2, padTop + plotH - hA, barW, hA);
    ctx.fillStyle = COLORS.textPrimary;
    ctx.font = 'bold 10px "Segoe UI", Calibri, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(String(g.a), center - barW / 2 - gap / 2, padTop + plotH - hA - 5);

    // Bar B (Extension)
    ctx.fillStyle = COLORS.sage;
    ctx.fillRect(center + gap / 2, padTop + plotH - hB, barW, hB);
    ctx.fillStyle = COLORS.textPrimary;
    ctx.fillText(String(g.b), center + barW / 2 + gap / 2, padTop + plotH - hB - 5);

    // Group label
    ctx.fillStyle = COLORS.textSecondary;
    ctx.font = '11px "Segoe UI", Calibri, sans-serif';
    ctx.fillText(g.label, center, height - 14);
  });

  return canvas.toDataURL('image/png');
}
