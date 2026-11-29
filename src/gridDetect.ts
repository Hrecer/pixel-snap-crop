import type { CropBox, SnapLocks } from './snap'

/** 一条网格分隔缝的像素级坐标。 */
export interface SeamBand {
  /** 缝后第一个干净像素，用作裁剪框的 left/top */
  start: number
  /** 缝前内容的排他结束坐标，用作裁剪框的 right/bottom */
  end: number
  /** 证据强度：缝处相邻行/列的 RGB 差中值 */
  strength: number
}

export interface GridDetection {
  xs: number[]
  ys: number[]
  xBands: SeamBand[]
  yBands: SeamBand[]
  /** 相邻缝间距的中位数，无有效缝时为 null */
  cellW: number | null
  cellH: number | null
}

export interface GridSnapResult {
  box: CropBox
  locks: SnapLocks
}

/** 单像素 RGB 差之和达到该值算一次明显阶跃 */
const STEP_HI = 26
/** 阶跃须覆盖整行/整列的这个比例，才算贯穿全图的缝 */
const COV_MIN = 0.58
/** 中值差的最低门槛，防止噪声底过低时误检 */
const MIN_STEP = 18
/** 缝最多 4px 宽；字幕笔画、照片纹理远宽于此，靠这条天然排除 */
const MAX_BAND = 4
/** 峰的孤立度：真缝必须显著高于邻近 4px 的阶跃，文字带做不到 */
const ISO_MIN = 1.45
/** 两条缝最小间距（占画幅比例），防止同一条缝被拆成两条 */
const MIN_GAP_FRAC = 0.03

function medianOf(v: Float32Array): number {
  const s = v.slice().sort()
  return s[s.length >> 1] ?? 0
}

interface Profile {
  /** step[p] = 第 p 行/列与第 p-1 行/列的像素差中值 */
  step: Float32Array
  /** cov[p] = 差异超过 STEP_HI 的位置占整行/整列的比例 */
  cov: Float32Array
}

function axisProfile(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  vertical: boolean,
): Profile {
  const span = vertical ? w : h
  const perp = vertical ? h : w
  const step = new Float32Array(span)
  const cov = new Float32Array(span)
  const buf = new Float32Array(perp)
  for (let p = 1; p < span; p++) {
    let hits = 0
    for (let q = 0; q < perp; q++) {
      const i = vertical ? (q * w + p - 1) * 4 : ((p - 1) * w + q) * 4
      const j = vertical ? (q * w + p) * 4 : (p * w + q) * 4
      const d =
        Math.abs(px[i] - px[j]) +
        Math.abs(px[i + 1] - px[j + 1]) +
        Math.abs(px[i + 2] - px[j + 2])
      buf[q] = d
      if (d > STEP_HI) hits++
    }
    step[p] = medianOf(buf)
    cov[p] = hits / perp
  }
  return { step, cov }
}

/**
 * 检测贯穿整图的缝。真缝同时满足：中值差明显高于噪声底、阶跃覆盖 ≥58% 的
 * 整行/列、缝宽 ≤4px、且峰值显著高于邻近 ±4px（孤立脊）。
 * 不做等距假设——非均匀拼图（有的行矮、有的行高）也能正确处理；
 * 字幕文字板、照片纹理满足不了"窄 + 孤立"这两条，会被自然排除。
 */
function findSeams(prof: Profile, span: number): SeamBand[] {
  const { step, cov } = prof
  const base = medianOf(step.subarray(1))
  const mad = medianOf(step.subarray(1).map((v) => Math.abs(v - base)))
  const tau = Math.max(base + 4 * mad, MIN_STEP)

  const strong: number[] = []
  for (let p = 1; p < span; p++) {
    if (step[p] >= tau && cov[p] >= COV_MIN) strong.push(p)
  }

  // 同一道缝的相邻行/列最多相隔 3px（缝本身 1-3px 宽）
  const clusters: number[][] = []
  for (const p of strong) {
    const last = clusters[clusters.length - 1]
    if (last && p - last[last.length - 1] <= 3) last.push(p)
    else clusters.push([p])
  }

  const bands: SeamBand[] = []
  for (const cl of clusters) {
    const c0 = cl[0]
    const c1 = cl[cl.length - 1]
    if (c1 - c0 + 1 > MAX_BAND) continue
    if (c0 <= 1 || c1 >= span - 1) continue
    let peak = 0
    for (const p of cl) peak = Math.max(peak, step[p])
    let neighborPeak = 0
    for (let p = Math.max(1, c0 - 4); p <= Math.min(span - 1, c1 + 4); p++) {
      if (p < c0 || p > c1) neighborPeak = Math.max(neighborPeak, step[p])
    }
    if (peak / Math.max(neighborPeak, 1) < ISO_MIN) continue

    bands.push({ start: c1 + 1, end: c0, strength: peak })
  }

  // 同一条缝被拆成两条时保留更强的那条
  const minGap = Math.max(24, span * MIN_GAP_FRAC)
  bands.sort((a, b) => b.strength - a.strength)
  const kept: SeamBand[] = []
  for (const b of bands) {
    const c = (b.start + b.end) / 2
    if (kept.some((k) => Math.abs((k.start + k.end) / 2 - c) < minGap)) continue
    kept.push(b)
  }
  return kept.sort((a, b) => a.start - b.start)
}

function medianCell(bands: SeamBand[]): number | null {
  if (!bands.length) return null
  const bounds = bands.map((b) => b.start)
  const gaps: number[] = []
  for (let i = 1; i < bounds.length; i++) gaps.push(bounds[i] - bounds[i - 1])
  if (!gaps.length) return null
  gaps.sort((a, b) => a - b)
  return gaps[gaps.length >> 1] ?? null
}

/** 自动识别拼图/网格分隔线，输出像素级坐标。 */
export function detectGrid(px: Uint8ClampedArray, w: number, h: number): GridDetection {
  const xBands = findSeams(axisProfile(px, w, h, true), w)
  const yBands = findSeams(axisProfile(px, w, h, false), h)

  const xs = [...new Set([0, ...xBands.map((b) => b.start), w])].sort((a, b) => a - b)
  const ys = [...new Set([0, ...yBands.map((b) => b.start), h])].sort((a, b) => a - b)

  return {
    xs,
    ys,
    xBands,
    yBands,
    cellW: medianCell(xBands),
    cellH: medianCell(yBands),
  }
}

/** 找离 pos 最近、且排他结束坐标晚于 minEnd 的缝 */
function nearestBandAfter(bands: SeamBand[], pos: number, minEnd: number): SeamBand | null {
  let best: SeamBand | null = null
  for (const b of bands) {
    if (b.end <= minEnd) continue
    if (!best || Math.abs(b.end - pos) < Math.abs(best.end - pos)) best = b
  }
  return best
}

/**
 * 自动调整边界：把裁剪框的四条边吸到最近的真实网格缝。
 * 左/上边取缝后第一个内容像素（start），右/下边取缝前排他结束（end）。
 */
export function snapBoxToGrid(box: CropBox, grid: GridDetection): GridSnapResult {
  const out: CropBox = { ...box }
  const locks: SnapLocks = { left: null, right: null, top: null, bottom: null }

  const bL = nearestBandAfter(grid.xBands, box.left, -1)
  if (bL) {
    out.left = bL.start
    locks.left = bL.start
  }
  const bR = nearestBandAfter(grid.xBands, box.right, out.left)
  if (bR) {
    out.right = bR.end
    locks.right = bR.end
  }
  const bT = nearestBandAfter(grid.yBands, box.top, -1)
  if (bT) {
    out.top = bT.start
    locks.top = bT.start
  }
  const bB = nearestBandAfter(grid.yBands, box.bottom, out.top)
  if (bB) {
    out.bottom = bB.end
    locks.bottom = bB.end
  }
  // 兜底：吸完后仍然非法时丢弃该方向的锁
  if (out.right <= out.left) {
    out.right = Math.max(box.right, out.left + 1)
    locks.right = null
  }
  if (out.bottom <= out.top) {
    out.bottom = Math.max(box.bottom, out.top + 1)
    locks.bottom = null
  }
  return { box: out, locks }
}
