import { useCallback, useEffect, useRef, useState } from 'react'
import type { CropBox, SnapConfig, SnapLocks } from './snap'
import { EMPTY_LOCKS, snapCropBox } from './snap'

type DragMode =
  | { kind: 'none' }
  | { kind: 'draw'; startX: number; startY: number }
  | {
      kind: 'resize'
      startX: number
      startY: number
      origBox: CropBox
      edges: { left?: boolean; top?: boolean; right?: boolean; bottom?: boolean }
    }

interface Props {
  imgUrl: string | null
  imgW: number
  imgH: number
  imageData: ImageData | null
  snap: SnapConfig
  onBoxChange: (box: CropBox | null) => void
  onBoxCommit: (box: CropBox | null) => void
  onSnapFeedback: (locks: SnapLocks) => void
}

export function useCropCanvas({
  imgUrl,
  imgW,
  imgH,
  imageData,
  snap,
  onBoxChange,
  onBoxCommit,
  onSnapFeedback,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [showGrid, setShowGrid] = useState(true)
  const [box, setBox] = useState<CropBox | null>(null)
  const [cursor, setCursor] = useState('crosshair')
  const boxRef = useRef<CropBox | null>(null)
  const locksRef = useRef<SnapLocks>({ ...EMPTY_LOCKS })
  const [snapLocks, setSnapLocks] = useState<SnapLocks>({ ...EMPTY_LOCKS })
  const dragRef = useRef<DragMode>({ kind: 'none' })
  const spaceDown = useRef(false)
  const panning = useRef(false)
  const panStart = useRef({ x: 0, y: 0, ox: 0, oy: 0 })

  const applyBox = useCallback((b: CropBox | null, commit = false) => {
    boxRef.current = b
    setBox(b)
    onBoxChange(b)
    if (commit) onBoxCommit(b)
  }, [onBoxChange, onBoxCommit])

  const fitToWindow = useCallback(() => {
    const c = containerRef.current
    if (!c || !imgW || !imgH) return
    const z = Math.min(c.clientWidth / imgW, c.clientHeight / imgH, 1)
    setZoom(z)
    setOffset({ x: (c.clientWidth - imgW * z) / 2, y: (c.clientHeight - imgH * z) / 2 })
  }, [imgW, imgH])

  useEffect(() => {
    boxRef.current = null
    setBox(null)
    locksRef.current = { ...EMPTY_LOCKS }
    setSnapLocks({ ...EMPTY_LOCKS })
    onSnapFeedback({ ...EMPTY_LOCKS })
    fitToWindow()
    // 新图片打开时重置裁剪框与吸附反馈
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitToWindow, imgUrl])

  // 框的有无决定默认光标：无框=十字（可圈选），有框=普通箭头
  useEffect(() => {
    if (dragRef.current.kind !== 'none') return
    setCursor(box ? 'default' : 'crosshair')
  }, [box])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = true
      if (e.ctrlKey && e.code === 'Digit0') fitToWindow()
      if (e.ctrlKey && e.code === 'Digit1') {
        setZoom(1)
        const c = containerRef.current
        if (c) setOffset({ x: (c.clientWidth - imgW) / 2, y: (c.clientHeight - imgH) / 2 })
      }
      if (e.ctrlKey && e.code === 'KeyG') setShowGrid((v) => !v)
      // 输入框内的方向键留给数值调节，不平移视图
      const el = e.target as HTMLElement | null
      const inField = !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)
      // 方向键平移视图，Shift 加速
      const panStep = e.shiftKey ? 80 : 20
      const panDelta: Record<string, { x: number; y: number }> = {
        ArrowLeft: { x: panStep, y: 0 },
        ArrowRight: { x: -panStep, y: 0 },
        ArrowUp: { x: 0, y: panStep },
        ArrowDown: { x: 0, y: -panStep },
      }
      const d = panDelta[e.code]
      if (d && !inField && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault()
        setOffset((o) => ({ x: o.x + d.x, y: o.y + d.y }))
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [fitToWindow, imgW, imgH])

  const toImageCoords = (clientX: number, clientY: number) => {
    const rect = canvasRef.current!.getBoundingClientRect()
    return {
      x: Math.round((clientX - rect.left - offset.x) / zoom),
      y: Math.round((clientY - rect.top - offset.y) / zoom),
    }
  }

  const hitTest = (x: number, y: number): string | null => {
    if (!box) return null
    const m = 8 / zoom
    const cm = 12 / zoom
    const { left, top, right, bottom } = box
    const nearL = Math.abs(x - left) <= m
    const nearR = Math.abs(x - right) <= m
    const nearT = Math.abs(y - top) <= m
    const nearB = Math.abs(y - bottom) <= m
    if (nearL && nearT && Math.abs(y - top) <= cm && Math.abs(x - left) <= cm) return 'topleft'
    if (nearR && nearT) return 'topright'
    if (nearL && nearB) return 'bottomleft'
    if (nearR && nearB) return 'bottomright'
    if (nearL && y > top && y < bottom) return 'left'
    if (nearR && y > top && y < bottom) return 'right'
    if (nearT && x > left && x < right) return 'top'
    if (nearB && x > left && x < right) return 'bottom'
    return null
  }

  /** 根据命中位置返回窗口缩放式光标；未命中边角时由框的有无决定默认光标 */
  const cursorFor = (hit: string | null): string => {
    switch (hit) {
      case 'left':
      case 'right':
        return 'ew-resize'
      case 'top':
      case 'bottom':
        return 'ns-resize'
      case 'topleft':
      case 'bottomright':
        return 'nwse-resize'
      case 'topright':
      case 'bottomleft':
        return 'nesw-resize'
      default:
        // 有框时鼠标是普通箭头；无框时才用十字，提示可以圈选
        return box ? 'default' : 'crosshair'
    }
  }

  const handleMouseDown = (e: React.MouseEvent) => {
    if (spaceDown.current) {
      panning.current = true
      panStart.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
      return
    }
    const { x, y } = toImageCoords(e.clientX, e.clientY)
    const hit = hitTest(x, y)
    const insideBox = box && x > box.left && x < box.right && y > box.top && y < box.bottom
    if (insideBox) {
      // 框内部不响应拖拽：要重画请点“清除”，要调整请拖边或角
      return
    }
    // 开始新的拖拽时清空旧锁定，避免上一次的绿线残留
    locksRef.current = { ...EMPTY_LOCKS }
    setSnapLocks({ ...EMPTY_LOCKS })
    onSnapFeedback({ ...EMPTY_LOCKS })

    // 只有边/角可拖拽；框内部不响应，避免"整框可移动"的反直觉行为
    if (hit) {
      const edges: Record<string, { left?: boolean; top?: boolean; right?: boolean; bottom?: boolean }> = {
        left: { left: true },
        right: { right: true },
        top: { top: true },
        bottom: { bottom: true },
        topleft: { left: true, top: true },
        topright: { right: true, top: true },
        bottomleft: { left: true, bottom: true },
        bottomright: { right: true, bottom: true },
      }
      dragRef.current = { kind: 'resize', startX: x, startY: y, origBox: box!, edges: edges[hit] }
      setCursor(cursorFor(hit))
    } else if (!box && imgW > 0) {
      // 在框外按下：开始画新框（十字光标）
      dragRef.current = {
        kind: 'draw',
        startX: Math.max(0, Math.min(x, imgW - 1)),
        startY: Math.max(0, Math.min(y, imgH - 1)),
      }
      setCursor('crosshair')
      applyBox({
        left: dragRef.current.startX,
        top: dragRef.current.startY,
        right: dragRef.current.startX + 1,
        bottom: dragRef.current.startY + 1,
      })
    }
  }

  const handleMouseMove = (e: React.MouseEvent) => {
    if (panning.current) {
      setOffset({
        x: panStart.current.ox + (e.clientX - panStart.current.x),
        y: panStart.current.oy + (e.clientY - panStart.current.y),
      })
      return
    }
    const { x, y } = toImageCoords(e.clientX, e.clientY)
    const d = dragRef.current
    if (d.kind === 'none') {
      // 未拖拽时也随悬停位置切换光标，像调整窗口大小一样
      setCursor(cursorFor(hitTest(x, y)))
      return
    }

    if (d.kind === 'draw') {
      const l = Math.min(d.startX, Math.max(0, Math.min(x, imgW)))
      const t = Math.min(d.startY, Math.max(0, Math.min(y, imgH)))
      const r = Math.max(d.startX, Math.max(0, Math.min(x, imgW)))
      const b = Math.max(d.startY, Math.max(0, Math.min(y, imgH)))
      if (r > l && b > t) applyBox({ left: l, top: t, right: r, bottom: b })
      return
    }

    if (d.kind === 'resize') {
      const dx = x - d.startX
      const dy = y - d.startY
      const raw: CropBox = { ...d.origBox }
      if (d.edges.left) raw.left = d.origBox.left + dx
      if (d.edges.right) raw.right = d.origBox.right + dx
      if (d.edges.top) raw.top = d.origBox.top + dy
      if (d.edges.bottom) raw.bottom = d.origBox.bottom + dy
      // 整体移动（四边同时拖动）不参与吸附，避免把框吸到无关边界上
      const moving = d.edges.left && d.edges.top && d.edges.right && d.edges.bottom
      const result = imageData && !moving
        ? snapCropBox(raw, imageData.data, imgW, imgH, snap, d.edges, locksRef.current)
        : {
            box: raw,
            snappedEdges: { left: false, top: false, right: false, bottom: false },
            locks: { ...EMPTY_LOCKS },
          }
      locksRef.current = result.locks
      setSnapLocks(result.locks)
      applyBox(result.box)
      onSnapFeedback(result.locks)
    }
  }

  const handleMouseUp = () => {
    if (panning.current) {
      panning.current = false
      return
    }
    if (dragRef.current.kind !== 'none') {
      const kind = dragRef.current.kind
      dragRef.current = { kind: 'none' }
      const b = boxRef.current
      // 刚画出的框太小视为误点击，直接丢弃
      if (kind === 'draw' && b && (b.right - b.left < 2 || b.bottom - b.top < 2)) {
        applyBox(null)
        setCursor('crosshair')
        return
      }
      if (b) onBoxCommit(b)
      // 画完框后鼠标应立刻变回普通箭头，不必等下次移动
      setCursor(b ? 'default' : 'crosshair')
    }
  }

  const handleWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey) return
    e.preventDefault()
    const rect = canvasRef.current!.getBoundingClientRect()
    const mx = e.clientX - rect.left
    const my = e.clientY - rect.top
    const oldZoom = zoom
    const factor = e.deltaY < 0 ? 1.25 : 1 / 1.25
    const newZoom = Math.max(0.05, Math.min(40, oldZoom * factor))
    setZoom(newZoom)
    setOffset((o) => ({
      x: mx - ((mx - o.x) * newZoom) / oldZoom,
      y: my - ((my - o.y) * newZoom) / oldZoom,
    }))
  }

  // 渲染
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !imgUrl || !imgW || !imgH) return
    canvas.width = containerRef.current!.clientWidth
    canvas.height = containerRef.current!.clientHeight
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, canvas.width, canvas.height)

    const img = new Image()
    img.onload = () => {
      ctx.save()
      ctx.translate(offset.x, offset.y)
      ctx.scale(zoom, zoom)
      ctx.drawImage(img, 0, 0)
      ctx.restore()

      // 像素网格
      if (showGrid && zoom >= 4) {
        ctx.strokeStyle = 'rgba(100,100,100,0.35)'
        ctx.lineWidth = 1
        ctx.beginPath()
        const x0 = Math.max(0, Math.floor(-offset.x / zoom))
        const x1 = Math.min(imgW, Math.ceil((canvas.width - offset.x) / zoom))
        const y0 = Math.max(0, Math.floor(-offset.y / zoom))
        const y1 = Math.min(imgH, Math.ceil((canvas.height - offset.y) / zoom))
        for (let gx = x0; gx <= x1; gx++) {
          ctx.moveTo(offset.x + gx * zoom, offset.y + y0 * zoom)
          ctx.lineTo(offset.x + gx * zoom, offset.y + y1 * zoom)
        }
        for (let gy = y0; gy <= y1; gy++) {
          ctx.moveTo(offset.x + x0 * zoom, offset.y + gy * zoom)
          ctx.lineTo(offset.x + x1 * zoom, offset.y + gy * zoom)
        }
        ctx.stroke()
      }

      // 裁剪框
      if (box) {
        const { left, top, right, bottom } = box
        const x = offset.x + left * zoom
        const y = offset.y + top * zoom
        const w = (right - left) * zoom
        const h = (bottom - top) * zoom
        ctx.fillStyle = 'rgba(255,255,255,0.18)'
        ctx.fillRect(x, y, w, h)

        // 未吸附：红色；已吸附：亮绿色加粗，肉眼一眼可辨
        const snapColor = '#00ff66'
        const idleColor = '#ff3b3b'
        const snapWidth = 2

        ctx.lineWidth = 1
        ctx.strokeStyle = idleColor
        ctx.strokeRect(x + 0.5, y + 0.5, w, h)

        if (snapLocks.left !== null) {
          ctx.strokeStyle = snapColor
          ctx.lineWidth = snapWidth
          ctx.beginPath()
          ctx.moveTo(x, y)
          ctx.lineTo(x, y + h)
          ctx.stroke()
        }
        if (snapLocks.right !== null) {
          ctx.strokeStyle = snapColor
          ctx.lineWidth = snapWidth
          ctx.beginPath()
          ctx.moveTo(x + w, y)
          ctx.lineTo(x + w, y + h)
          ctx.stroke()
        }
        if (snapLocks.top !== null) {
          ctx.strokeStyle = snapColor
          ctx.lineWidth = snapWidth
          ctx.beginPath()
          ctx.moveTo(x, y)
          ctx.lineTo(x + w, y)
          ctx.stroke()
        }
        if (snapLocks.bottom !== null) {
          ctx.strokeStyle = snapColor
          ctx.lineWidth = snapWidth
          ctx.beginPath()
          ctx.moveTo(x, y + h)
          ctx.lineTo(x + w, y + h)
          ctx.stroke()
        }

        // 吸附坐标提示，消除“肉眼难察觉的偏差”
        ctx.font = '12px Consolas, monospace'
        ctx.textBaseline = 'bottom'
        if (snapLocks.left !== null) {
          ctx.fillStyle = snapColor
          ctx.fillText(`x=${left}`, x + 4, y + h - 4)
        }
        if (snapLocks.top !== null) {
          ctx.fillStyle = snapColor
          ctx.fillText(`y=${top}`, x + 4, y + 14)
        }
      }
    }
    img.src = imgUrl
  }, [imgUrl, imgW, imgH, zoom, offset, showGrid, box, snapLocks])

  /** 撤销/重做/重置等外部改框：旧锁已失效，必须一并清掉，否则绿边会停在不存在的边上 */
  const setBoxExternal = useCallback(
    (b: CropBox | null) => {
      locksRef.current = { ...EMPTY_LOCKS }
      setSnapLocks({ ...EMPTY_LOCKS })
      onSnapFeedback({ ...EMPTY_LOCKS })
      applyBox(b)
    },
    [applyBox, onSnapFeedback],
  )

  /** 自动识别/自动调整后，把吸附锁同步给画布，边缘才会渲染成绿色 */
  const commitBoxWithLocks = useCallback(
    (b: CropBox | null, locks: SnapLocks) => {
      locksRef.current = locks
      setSnapLocks(locks)
      onSnapFeedback(locks)
      applyBox(b, true)
    },
    [applyBox, onSnapFeedback],
  )

  return {
    canvasRef,
    containerRef,
    zoom,
    offset,
    showGrid,
    setShowGrid,
    box,
    setBox: setBoxExternal,
    commitBox: (b: CropBox | null) => applyBox(b, true),
    commitBoxWithLocks,
    resetBoxState: () => setBoxExternal(null),
    fitToWindow,
    handlers: {
      onMouseDown: handleMouseDown,
      onMouseMove: handleMouseMove,
      onMouseUp: handleMouseUp,
      onWheel: handleWheel,
    },
    cursor,
  }
}
