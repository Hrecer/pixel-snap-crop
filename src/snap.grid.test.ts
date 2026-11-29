import { describe, it, expect } from 'vitest'
import { snapCropBox } from './snap'

const cfg = { enabled: true, range: 8, threshold: 30 }

/** 确定性伪随机，保证测试可重复 */
function hash(x: number, y: number): number {
  let n = (x * 374761393 + y * 668265263) | 0
  n = (n ^ (n >> 13)) * 1274126177
  return (n ^ (n >> 16)) >>> 0
}

/**
 * 74×120 的拼图小块：x=37 是一条贯穿整块的 1px 白色分隔线（两侧 1px 提亮），
 * 其余区域是带噪点的彩色内容，用于验证"只在真实贯穿线上吸附"。
 */
function makeTile(w: number, h: number, lineX: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4
      const n = (hash(x, y) % 25) - 12
      // 左侧与右侧用不同底色，保证分隔线两侧存在明确差异
      const base = x < lineX ? [178, 156, 128] : [96, 118, 148]
      data[o] = Math.max(0, Math.min(255, base[0] + n))
      data[o + 1] = Math.max(0, Math.min(255, base[1] + n))
      data[o + 2] = Math.max(0, Math.min(255, base[2] + n))
      data[o + 3] = 255
    }
  }
  const bright = (x: number) => {
    for (let y = 0; y < h; y++) {
      const o = (y * w + x) * 4
      data[o] = Math.min(255, data[o] + 60)
      data[o + 1] = Math.min(255, data[o + 1] + 60)
      data[o + 2] = Math.min(255, data[o + 2] + 60)
    }
  }
  bright(lineX - 1)
  bright(lineX + 1)
  for (let y = 0; y < h; y++) {
    const o = (y * w + lineX) * 4
    data[o] = data[o + 1] = data[o + 2] = 255
  }
  return data
}

const W = 74
const H = 120
const LINE_X = 37
const data = makeTile(W, H, LINE_X)

describe('拼图小块吸附（合成数据）', () => {
  it('拖到内容内部不吸附（避免误锁）', () => {
    const r = snapCropBox(
      { left: 20, top: 5, right: 70, bottom: 115 },
      data, W, H, cfg, { left: true },
    )
    expect(r.snappedEdges.left).toBe(false)
  })

  it('拖到贯穿分隔线附近精准吸附', () => {
    const r = snapCropBox(
      { left: LINE_X - 3, top: 5, right: 70, bottom: 115 },
      data, W, H, cfg, { left: true },
    )
    expect(r.snappedEdges.left).toBe(true)
    // 跳过 1px 过渡像素，落在缝后第一个干净像素上
    expect(r.box.left).toBeGreaterThanOrEqual(LINE_X)
    expect(r.box.left).toBeLessThanOrEqual(LINE_X + 2)
  })

  it('搜索窗口内没有贯穿线时保持未吸附', () => {
    const r = snapCropBox(
      { left: 62, top: 5, right: 73, bottom: 115 },
      data, W, H, cfg, { left: true },
    )
    expect(r.snappedEdges.left).toBe(false)
  })
})
