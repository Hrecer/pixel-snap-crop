import { describe, it, expect } from 'vitest'
import { snapCropBox, detectContentBox, EMPTY_LOCKS, type SnapConfig } from './snap'

const cfg: SnapConfig = { enabled: true, range: 8, threshold: 10 }

/** 白底 + 6px 抗锯齿/模糊渐变 + 纯蓝内容 */
function makeEdgeImage(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4)
  const contentStart = 30
  const band = 6
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      if (x < contentStart - band) {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255
      } else if (x < contentStart) {
        const t = (x - (contentStart - band)) / band
        data[i] = Math.round(255 * (1 - t))
        data[i + 1] = Math.round(255 * (1 - t))
        data[i + 2] = 255
        data[i + 3] = 255
      } else {
        data[i] = 30; data[i + 1] = 120; data[i + 2] = 240; data[i + 3] = 255
      }
    }
  }
  return { data, contentStart }
}

/** 透明背景 + 实心方块 */
function makeAlphaImage(w: number, h: number, box: { l: number; t: number; r: number; b: number }) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const inside = x >= box.l && x < box.r && y >= box.t && y < box.b
      data[i] = 255; data[i + 1] = 0; data[i + 2] = 0
      data[i + 3] = inside ? 255 : 0
    }
  }
  return data
}

/** 渐变背景 + 内部照片（照片是高频纹理） */
function makePhotoInGradient(w: number, h: number, photo: { l: number; t: number; r: number; b: number }) {
  const data = new Uint8ClampedArray(w * h * 4)
  let seed = 42
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      data[i + 3] = 255
      const inPhoto = x >= photo.l && x < photo.r && y >= photo.t && y < photo.b
      if (inPhoto) {
        data[i] = 40 + Math.floor(rand() * 180)
        data[i + 1] = 60 + Math.floor(rand() * 160)
        data[i + 2] = 80 + Math.floor(rand() * 140)
      } else {
        data[i] = 180 + x
        data[i + 1] = 120 + Math.floor(y / 2)
        data[i + 2] = 200 - Math.floor(x / 3)
      }
    }
  }
  return data
}

describe('手动吸附：最外层干净边界', () => {
  const w = 80
  const h = 50
  const { data, contentStart } = makeEdgeImage(w, h)

  it('跳过 6px 模糊带，吸到纯色内容的第一列', () => {
    const r = snapCropBox(
      { left: contentStart - 4, top: 5, right: 70, bottom: 45 },
      data, w, h, cfg, { left: true },
    )
    expect(r.snappedEdges.left).toBe(true)
    expect(r.box.left).toBe(contentStart)
    expect(r.locks.left).toBe(contentStart)
  })

  it('锁定后小幅抖动不会脱离', () => {
    const first = snapCropBox(
      { left: contentStart - 4, top: 5, right: 70, bottom: 45 },
      data, w, h, cfg, { left: true },
    )
    const second = snapCropBox(
      { left: contentStart - 1, top: 5, right: 70, bottom: 45 },
      data, w, h, cfg, { left: true }, first.locks,
    )
    expect(second.box.left).toBe(contentStart)
  })

  it('移出锁定滞后区立即释放，红色未吸附', () => {
    const r = snapCropBox(
      { left: contentStart - 30, top: 5, right: 70, bottom: 45 },
      data, w, h, cfg, { left: true }, { ...EMPTY_LOCKS, left: contentStart },
    )
    expect(r.snappedEdges.left).toBe(false)
    expect(r.locks.left).toBeNull()
  })

  it('同一条过渡带出现多个候选时取最外侧，不落到模糊中段', () => {
    // 12px 宽的超长模糊带：x=10..21 由白渐变到蓝，x>=22 纯蓝
    const d = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        if (x < 10) {
          d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = 255
        } else if (x < 22) {
          const t = (x - 10) / 12
          d[i] = Math.round(255 * (1 - t))
          d[i + 1] = Math.round(255 * (1 - t))
          d[i + 2] = 255
          d[i + 3] = 255
        } else {
          d[i] = 30; d[i + 1] = 120; d[i + 2] = 240; d[i + 3] = 255
        }
      }
    }
    const r = snapCropBox(
      { left: 14, top: 5, right: 70, bottom: 45 },
      d, w, h, { ...cfg, range: 8 }, { left: true },
    )
    expect(r.snappedEdges.left).toBe(true)
    // 必须落在纯蓝第一列 22，而不是模糊带中段
    expect(r.box.left).toBe(22)
  })

  it('照片纹理内部不误吸，只吸照片外框', () => {
    const pw = 80
    const ph = 50
    const photo = { l: 20, t: 10, r: 62, b: 40 }
    const d = makePhotoInGradient(pw, ph, photo)
    const r = snapCropBox(
      { left: 18, top: 8, right: 64, bottom: 42 },
      d, pw, ph, { ...cfg, range: 5, threshold: 30 }, { left: true },
    )
    expect(r.snappedEdges.left).toBe(true)
    expect(r.box.left).toBe(photo.l)
  })

  it('没有明显分界线时明确不吸附', () => {
    const flat = new Uint8ClampedArray(w * h * 4).fill(255)
    const r = snapCropBox(
      { left: 20, top: 10, right: 60, bottom: 40 },
      flat, w, h, cfg, { left: true },
    )
    expect(r.snappedEdges.left).toBe(false)
    expect(r.box.left).toBe(20)
  })
})

describe('自动识别', () => {
  it('透明图识别实心内容外框', () => {
    const w = 40
    const h = 30
    const data = makeAlphaImage(w, h, { l: 5, t: 4, r: 30, b: 22 })
    const box = detectContentBox(data, w, h, cfg)
    expect(box).not.toBeNull()
    expect(box!.left).toBeLessThanOrEqual(5)
    expect(box!.right).toBeGreaterThanOrEqual(30)
  })

  it('不透明图识别纯色背景中的内容', () => {
    const w = 40
    const h = 30
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const inside = x >= 8 && x < 30 && y >= 6 && y < 24
        data[i] = inside ? 0 : 255
        data[i + 1] = inside ? 120 : 255
        data[i + 2] = 255
        data[i + 3] = 255
      }
    }
    const box = detectContentBox(data, w, h, cfg)
    expect(box).not.toBeNull()
    expect(box!.left).toBeLessThanOrEqual(8)
    expect(box!.right).toBeGreaterThanOrEqual(30)
  })

  it('全透明图返回 null', () => {
    const data = new Uint8ClampedArray(20 * 20 * 4)
    expect(detectContentBox(data, 20, 20, cfg)).toBeNull()
  })
})
