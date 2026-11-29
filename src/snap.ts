export interface CropBox {
  left: number
  top: number
  right: number
  bottom: number
}

export interface SnapConfig {
  enabled: boolean
  range: number
  threshold: number
}

export type EdgeName = 'left' | 'right' | 'top' | 'bottom'

export interface SnapLocks {
  left: number | null
  right: number | null
  top: number | null
  bottom: number | null
}

export const EMPTY_LOCKS: SnapLocks = { left: null, right: null, top: null, bottom: null }

export interface SnapResult {
  box: CropBox
  snappedEdges: { left: boolean; top: boolean; right: boolean; bottom: boolean }
  locks: SnapLocks
}

/** 长直线判定：沿边方向至少多少比例的位置存在明确差分 */
const MIN_COVERAGE = 0.55
/** 判定"线存在"的单行最小差分 */
const ROW_DIFF = 20
/** 覆盖率达标后，还要求中位色差达到该值，弱纹理和细白缝不算合法边界 */
const MIN_STRENGTH = 30
/** 候选窗口比拖拽范围多出的搜索余量 */
const TRANSITION_SLACK = 6

function diffAt(px: Uint8ClampedArray, i: number, j: number): number {
  return (
    Math.abs(px[i] - px[j]) +
    Math.abs(px[i + 1] - px[j + 1]) +
    Math.abs(px[i + 2] - px[j + 2]) +
    Math.abs(px[i + 3] - px[j + 3])
  )
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(v, hi))
}

function idx(x: number, y: number, w: number): number {
  return (y * w + x) * 4
}

function median(values: number[]): number {
  if (!values.length) return 0
  const v = [...values].sort((a, b) => a - b)
  return v[Math.floor(v.length / 2)]
}

interface Boundary {
  value: number
  score: number
  coverage: number
  medianDiff: number
}

interface Coverage {
  coverage: number
  longestRun: number
  medianDiff: number
  strength: number
}

/**
 * 一条候选边界在整条边上的连续性。
 * 关键：逐行记录"这里是否真的有色差"，统计覆盖率和最长连续段。
 * 细白线这类边界只占 1-2px，所以使用紧邻差分而不是块均值。
 */
function lineCoverage(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  edge: EdgeName,
  b: number,
  perpStart: number,
  perpEnd: number,
): Coverage {
  const vertical = edge === 'left' || edge === 'right'
  const span = perpEnd - perpStart
  if (span <= 0) return { coverage: 0, longestRun: 0, medianDiff: 0, strength: 0 }

  const diffs: number[] = []
  const strong: boolean[] = []
  for (let s = perpStart; s < perpEnd; s++) {
    let iBefore: number
    let iAfter: number
    if (vertical) {
      if (b - 1 < 0 || b >= w) continue
      iBefore = idx(b - 1, s, w)
      iAfter = idx(b, s, w)
    } else {
      if (b - 1 < 0 || b >= h) continue
      iBefore = idx(s, b - 1, w)
      iAfter = idx(s, b, w)
    }
    const d = diffAt(px, iBefore, iAfter)
    diffs.push(d)
    strong.push(d > ROW_DIFF)
  }
  if (!diffs.length) return { coverage: 0, longestRun: 0, medianDiff: 0, strength: 0 }

  const hits = strong.filter(Boolean).length
  const coverage = hits / strong.length

  let best = 0
  let cur = 0
  for (const s of strong) {
    cur = s ? cur + 1 : 0
    if (cur > best) best = cur
  }
  const longestRun = best / strong.length
  const med = median(diffs)
  // 强度同时考虑覆盖率和典型色差，避免"少数强纹理行"冒充整条边
  const strength = coverage * 0.7 + Math.min(med / 160, 1) * 0.3

  return { coverage, longestRun, medianDiff: med, strength }
}

interface BoundaryCandidate extends Boundary {
  merged: boolean
}

/**
 * 在窗口内找所有满足"长直线覆盖"的候选边界。
 * 细网格线（1px）也能被捕捉，因为只看紧邻差分。
 */
function strongBoundaries(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  edge: EdgeName,
  target: number,
  perpStart: number,
  perpEnd: number,
  cfg: SnapConfig,
): BoundaryCandidate[] {
  const max = edge === 'left' || edge === 'right' ? w : h
  const lo = clamp(Math.floor(target - cfg.range - TRANSITION_SLACK), 1, max - 1)
  const hi = clamp(Math.ceil(target + cfg.range + TRANSITION_SLACK), 1, max - 1)
  if (hi <= lo) return []

  const raw: Boundary[] = []
  for (let b = lo; b <= hi; b++) {
    const c = lineCoverage(px, w, h, edge, b, perpStart, perpEnd)
    // 覆盖率和色差同时达标：细白缝覆盖率不足，不会被当成合法边界
    if (c.coverage >= MIN_COVERAGE && c.medianDiff >= MIN_STRENGTH) {
      raw.push({
        value: b,
        score: c.strength,
        coverage: c.coverage,
        medianDiff: c.medianDiff,
      })
    }
  }
  if (!raw.length) return []

  // 合并相邻候选（同一条线的两侧），保留覆盖率高/强度高的代表
  const merged: BoundaryCandidate[] = []
  let group: Boundary[] = [raw[0]]
  for (let i = 1; i < raw.length; i++) {
    if (raw[i].value - group[group.length - 1].value <= 2) {
      group.push(raw[i])
    } else {
      merged.push(pickRepresentative(group, edge))
      group = [raw[i]]
    }
  }
  merged.push(pickRepresentative(group, edge))
  return merged
}

/**
 * 把分界线校正到"用户想要的那一列"：
 * 从分界线向内容侧走，直到色差回落到低水平，即过渡带结束后的第一列。
 * 硬边界（分界线本身就是内容第一列）会原地不动。
 */
function refineToContent(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  edge: EdgeName,
  b: number,
  perpStart: number,
  perpEnd: number,
): number {
  const vertical = edge === 'left' || edge === 'right'
  const inward = edge === 'left' || edge === 'top' ? 1 : -1
  const mid = Math.floor((perpStart + perpEnd) / 2)
  if (mid < 0 || mid >= (vertical ? h : w)) return b

  const stepDiff = (pos: number): number => {
    if (vertical) {
      if (pos - 1 < 0 || pos >= w) return 0
      return diffAt(px, idx(pos - 1, mid, w), idx(pos, mid, w))
    }
    if (pos - 1 < 0 || pos >= h) return 0
    return diffAt(px, idx(mid, pos - 1, w), idx(mid, pos, w))
  }

  const origin = stepDiff(b)
  if (origin <= ROW_DIFF) return b

  // 统计向内连续"有差分"的步数（沿整条边判断，避免单行噪声）
  let cur = b
  let moved = 0
  let innerMax = 0
  for (let i = 0; i < 16; i++) {
    const next = cur + inward
    if (next <= 0 || next >= (vertical ? w : h)) break
    const c = lineCoverage(px, w, h, edge, next, perpStart, perpEnd)
    if (c.coverage >= MIN_COVERAGE) {
      cur = next
      moved++
      innerMax = Math.max(innerMax, c.medianDiff)
      continue
    }
    break
  }

  // 渐变带：连续多步且内侧色差不超过分界线本身太多；
  // 硬边界（白线两侧照片）：分界线色差远大于内侧步进，原地不动。
  if (moved >= 2 && moved <= 12 && origin <= innerMax * 1.6) return cur
  return b
}

function pickRepresentative(group: Boundary[], edge: EdgeName): BoundaryCandidate {
  // 同一条线的多个相邻坐标：取覆盖率最高者；并列时取最外侧
  let best = group[0]
  for (const b of group) {
    if (b.coverage > best.coverage) best = b
    else if (b.coverage === best.coverage) {
      const outer = edge === 'left' || edge === 'top'
      if (outer ? b.value < best.value : b.value > best.value) best = b
    }
  }
  return { ...best, merged: group.length > 1 }
}

/**
 * 手动吸附选边：
 * 1) 先看覆盖率，长直线明显更可信；
 * 2) 覆盖率接近时看强度；
 * 3) 最后才用距离（离指针最近）打破平局。
 * 这样短纹理边（覆盖 23%）永远不会击败贯穿整图的网格线（覆盖 93%）。
 */
function chooseBoundary(candidates: BoundaryCandidate[], target: number): BoundaryCandidate | null {
  if (!candidates.length) return null
  let best = candidates[0]
  for (const c of candidates) {
    const covDiff = c.coverage - best.coverage
    if (covDiff > 0.05) {
      best = c
    } else if (Math.abs(covDiff) <= 0.05) {
      const scoreDiff = c.score - best.score
      if (scoreDiff > 0.02) best = c
      else if (Math.abs(scoreDiff) <= 0.02) {
        if (Math.abs(c.value - target) < Math.abs(best.value - target)) best = c
      }
    }
  }
  return best
}

/**
 * 锁定与滞后：一旦吸上，指针在 hold 范围内且该边界仍存在，就绝不脱手。
 * 超出 hold 立即释放——视觉上要么绿线精准锁住，要么红线明确未吸附。
 */
function resolveLock(
  candidates: BoundaryCandidate[],
  target: number,
  prevLock: number | null,
  cfg: SnapConfig,
): number | null {
  const hold = cfg.range + 6
  if (prevLock !== null && Math.abs(target - prevLock) <= hold) {
    if (candidates.some((b) => Math.abs(b.value - prevLock) <= 2)) return prevLock
  }
  const chosen = chooseBoundary(candidates, target)
  if (!chosen) return null
  // 细线增强：左侧/上侧取该线最外侧的干净列；右侧/下侧取排他边界
  return chosen.value
}

export function snapCropBox(
  raw: CropBox,
  px: Uint8ClampedArray,
  w: number,
  h: number,
  cfg: SnapConfig,
  draggedEdges: { left?: boolean; top?: boolean; right?: boolean; bottom?: boolean },
  prevLocks: SnapLocks = EMPTY_LOCKS,
): SnapResult {
  const box: CropBox = {
    left: clamp(raw.left, 0, w - 1),
    top: clamp(raw.top, 0, h - 1),
    right: clamp(raw.right, 1, w),
    bottom: clamp(raw.bottom, 1, h),
  }
  const snapped = { left: false, top: false, right: false, bottom: false }
  const locks: SnapLocks = { ...EMPTY_LOCKS }
  if (!cfg.enabled) return { box, snappedEdges: snapped, locks }

  if (draggedEdges.left) {
    const bs = strongBoundaries(px, w, h, 'left', raw.left, box.top, box.bottom, cfg)
    const v = resolveLock(bs, raw.left, prevLocks.left, cfg)
    const refined = v !== null ? refineToContent(px, w, h, 'left', v, box.top, box.bottom) : null
    if (refined !== null && refined < box.right) {
      box.left = refined
      snapped.left = true
      locks.left = refined
    }
  }
  if (draggedEdges.right) {
    const bs = strongBoundaries(px, w, h, 'right', raw.right, box.top, box.bottom, cfg)
    const v = resolveLock(bs, raw.right, prevLocks.right, cfg)
    const refined = v !== null ? refineToContent(px, w, h, 'right', v, box.top, box.bottom) : null
    if (refined !== null && refined > box.left) {
      box.right = refined
      snapped.right = true
      locks.right = refined
    }
  }
  if (draggedEdges.top) {
    const bs = strongBoundaries(px, w, h, 'top', raw.top, box.left, box.right, cfg)
    const v = resolveLock(bs, raw.top, prevLocks.top, cfg)
    const refined = v !== null ? refineToContent(px, w, h, 'top', v, box.left, box.right) : null
    if (refined !== null && refined < box.bottom) {
      box.top = refined
      snapped.top = true
      locks.top = refined
    }
  }
  if (draggedEdges.bottom) {
    const bs = strongBoundaries(px, w, h, 'bottom', raw.bottom, box.left, box.right, cfg)
    const v = resolveLock(bs, raw.bottom, prevLocks.bottom, cfg)
    const refined = v !== null ? refineToContent(px, w, h, 'bottom', v, box.left, box.right) : null
    if (refined !== null && refined > box.top) {
      box.bottom = refined
      snapped.bottom = true
      locks.bottom = refined
    }
  }

  return { box, snappedEdges: snapped, locks }
}

/** 用四角颜色投票确定背景色；平票时优先左上角 */
function cornerBackground(px: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  const corners: [number, number, number][] = []
  for (const [x, y] of [
    [0, 0],
    [w - 1, 0],
    [0, h - 1],
    [w - 1, h - 1],
  ]) {
    const i = idx(x, y, w)
    corners.push([px[i], px[i + 1], px[i + 2]])
  }
  let best = corners[0]
  let bestCount = 0
  for (const c of corners) {
    let count = 0
    for (const o of corners) {
      if (Math.abs(c[0] - o[0]) + Math.abs(c[1] - o[1]) + Math.abs(c[2] - o[2]) <= 12) count++
    }
    if (count > bestCount) {
      best = c
      bestCount = count
    }
  }
  return best
}

/**
 * 自动识别内容外框：透明图按 alpha；不透明图按四角背景色。
 * 复杂图片自动识别只是起点，最终以手动吸附为准。
 */
export function detectContentBox(
  px: Uint8ClampedArray,
  w: number,
  h: number,
  cfg: SnapConfig,
): CropBox | null {
  let hasAlpha = false
  for (let i = 3; i < px.length; i += 4) {
    if (px[i] < 250) {
      hasAlpha = true
      break
    }
  }

  const bg = hasAlpha ? null : cornerBackground(px, w, h)
  const isContent = (x: number, y: number): boolean => {
    if (x < 0 || x >= w || y < 0 || y >= h) return false
    const i = idx(x, y, w)
    if (hasAlpha) return px[i + 3] >= 250
    if (!bg) return false
    return (
      Math.abs(px[i] - bg[0]) + Math.abs(px[i + 1] - bg[1]) + Math.abs(px[i + 2] - bg[2]) >
      cfg.threshold
    )
  }

  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!isContent(x, y)) continue
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (maxX < 0) return null

  minX = Math.max(0, minX - 1)
  minY = Math.max(0, minY - 1)
  maxX = Math.min(w - 1, maxX + 1)
  maxY = Math.min(h - 1, maxY + 1)

  if (maxX <= minX || maxY <= minY) return null
  return { left: minX, top: minY, right: maxX + 1, bottom: maxY + 1 }
}
