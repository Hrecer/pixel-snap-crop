import { describe, it, expect } from 'vitest'
import { detectGrid, snapBoxToGrid } from './gridDetect'

/** 确定性伪随机，避免测试依赖外部 fixture，也保证可重复 */
function hash(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0
  n = (n ^ (n >> 13)) * 1274126177
  return (n ^ (n >> 16)) >>> 0
}

/**
 * 合成拼图：列缝 xs、行缝 ys 均为 1px 白线，两侧各 1px 提亮过渡（模拟 JPEG 压缩）。
 * 各单元格填充不同色相的低频渐变 + 高频噪点，模拟照片内容。
 * 行高/列宽刻意不均匀，覆盖"非等距拼图"这一关键场景。
 */
function makeCollage(w: number, h: number, xs: number[], ys: number[]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4)
  const palette = [
    [206, 190, 168], [148, 116, 92], [96, 118, 150], [128, 146, 112],
    [190, 172, 146], [104, 92, 84], [168, 186, 200], [182, 150, 118],
    [86, 100, 78], [198, 188, 170], [138, 120, 150], [160, 134, 104],
  ]
  const xb = [0, ...xs, w]
  const yb = [0, ...ys, h]
  let cell = 0
  for (let j = 0; j < yb.length - 1; j++) {
    for (let i = 0; i < xb.length - 1; i++) {
      const [r0, g0, b0] = palette[cell % palette.length]
      cell++
      const ch = Math.max(yb[j + 1] - yb[j], 1)
      for (let y = yb[j]; y < yb[j + 1]; y++) {
        const gy = ((y - yb[j]) / ch) * 28 - 14
        for (let x = xb[i]; x < xb[i + 1]; x++) {
          const n = (hash(x, y) % 25) - 12
          const o = (y * w + x) * 4
          data[o] = Math.max(0, Math.min(255, r0 + gy + n))
          data[o + 1] = Math.max(0, Math.min(255, g0 + gy + n))
          data[o + 2] = Math.max(0, Math.min(255, b0 + gy + n))
          data[o + 3] = 255
        }
      }
    }
  }
  const brighten = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return
    const o = (y * w + x) * 4
    data[o] = Math.min(255, data[o] + 80)
    data[o + 1] = Math.min(255, data[o + 1] + 80)
    data[o + 2] = Math.min(255, data[o + 2] + 80)
  }
  const white = (x: number, y: number) => {
    const o = (y * w + x) * 4
    data[o] = data[o + 1] = data[o + 2] = 255
  }
  for (const x of xs) {
    for (let y = 0; y < h; y++) brighten(x - 1, y)
    for (let y = 0; y < h; y++) brighten(x + 1, y)
    for (let y = 0; y < h; y++) white(x, y)
  }
  for (const y of ys) {
    for (let x = 0; x < w; x++) brighten(x, y - 1)
    for (let x = 0; x < w; x++) brighten(x, y + 1)
    for (let x = 0; x < w; x++) white(x, y)
  }
  return data
}

const W = 540
const H = 720
// 行高 192 / 143 / 194 / 191：中间一行明显偏矮，等距假设必然失败
const XS = [135, 271, 406]
const YS = [192, 335, 529]

describe('拼图网格检测（合成数据）', () => {
  const data = makeCollage(W, H, XS, YS)

  it('检出三条纵向与三条横向真缝，不多不少', () => {
    const grid = detectGrid(data, W, H)
    expect(grid.xBands).toHaveLength(3)
    expect(grid.yBands).toHaveLength(3)
    grid.xBands.forEach((b, i) => {
      expect(Math.abs(b.start - XS[i])).toBeLessThanOrEqual(3)
    })
    grid.yBands.forEach((b, i) => {
      expect(Math.abs(b.start - YS[i])).toBeLessThanOrEqual(3)
    })
  })

  it('自动调整把框四边吸到缝附近，并返回对应锁', () => {
    const grid = detectGrid(data, W, H)
    const { box, locks } = snapBoxToGrid({ left: 120, top: 180, right: 400, bottom: 520 }, grid)
    expect(Math.abs(box.left - XS[0])).toBeLessThanOrEqual(3)
    expect(Math.abs(box.right - XS[2])).toBeLessThanOrEqual(3)
    expect(Math.abs(box.top - YS[0])).toBeLessThanOrEqual(3)
    expect(Math.abs(box.bottom - YS[2])).toBeLessThanOrEqual(3)
    expect(locks).toEqual({ left: box.left, right: box.right, top: box.top, bottom: box.bottom })
    expect(box.left).toBeLessThan(box.right)
    expect(box.top).toBeLessThan(box.bottom)
  })

  it('下边贴住最后一条缝时不会越过上边', () => {
    const grid = detectGrid(data, W, H)
    const { box, locks } = snapBoxToGrid({ left: 140, top: 200, right: 400, bottom: 531 }, grid)
    expect(box.bottom).toBeGreaterThan(box.top)
    expect(locks.bottom === null || locks.bottom > box.top).toBe(true)
  })
})
