import { useState, useCallback, useEffect, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import './App.css'
import { useCropCanvas } from './useCropCanvas'
import { detectContentBox, EMPTY_LOCKS } from './snap'
import { detectGrid, snapBoxToGrid } from './gridDetect'
import type { CropBox, SnapConfig, SnapLocks } from './snap'

interface OpenedImage {
  width: number
  height: number
  base64_png: string
}

const DEFAULT_SNAP: SnapConfig = { enabled: true, range: 3, threshold: 10 }

function App() {
  const [img, setImg] = useState<OpenedImage | null>(null)
  const [imageData, setImageData] = useState<ImageData | null>(null)
  const [snap, setSnap] = useState<SnapConfig>(DEFAULT_SNAP)
  const [cropBox, setCropBox] = useState<CropBox | null>(null)
  const [snapLocks, setSnapLocks] = useState<SnapLocks>({ ...EMPTY_LOCKS })
  const [status, setStatus] = useState('就绪')
  const [undoStack, setUndoStack] = useState<(CropBox | null)[]>([])
  const [redoStack, setRedoStack] = useState<(CropBox | null)[]>([])
  const committedRef = useRef<CropBox | null>(null)

  const handleBoxChange = useCallback((b: CropBox | null) => {
    setCropBox(b)
  }, [])

  const commitBox = useCallback((b: CropBox | null) => {
    setUndoStack((s) => [...s.slice(-29), committedRef.current])
    setRedoStack([])
    committedRef.current = b
    setCropBox(b)
  }, [])

  const handleSnapFeedback = useCallback((locks: SnapLocks) => {
    setSnapLocks(locks)
  }, [])

  const canvasCtl = useCropCanvas({
    imgUrl: img?.base64_png ?? null,
    imgW: img?.width ?? 0,
    imgH: img?.height ?? 0,
    imageData,
    snap,
    onBoxChange: handleBoxChange,
    onBoxCommit: commitBox,
    onSnapFeedback: handleSnapFeedback,
  })

  const undo = () => {
    if (!undoStack.length) return
    const prev = undoStack[undoStack.length - 1]
    setRedoStack((s) => [...s, committedRef.current])
    setUndoStack((s) => s.slice(0, -1))
    committedRef.current = prev
    canvasCtl.setBox(prev)
  }

  const redo = () => {
    if (!redoStack.length) return
    const next = redoStack[redoStack.length - 1]
    setUndoStack((s) => [...s, committedRef.current])
    setRedoStack((s) => s.slice(0, -1))
    committedRef.current = next
    canvasCtl.setBox(next)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        undo()
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // 桌面工具里右键无意义：屏蔽原生菜单，输入框保留以便粘贴数值
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null
      if (el && el.closest('input, textarea')) return
      e.preventDefault()
    }
    window.addEventListener('contextmenu', onCtx)
    return () => window.removeEventListener('contextmenu', onCtx)
  }, [])

  const openImage = async () => {
    const path = await invoke<string | null>('pick_open_path')
    if (!path) return
    try {
      const result = await invoke<OpenedImage>('open_image', { path })
      setImg(result)
      setCropBox(null)
      setUndoStack([])
      setRedoStack([])
      committedRef.current = null
      setStatus(`已加载: ${path} (${result.width}×${result.height})`)
      // 读取像素用于吸附计算
      const image = new Image()
      image.onload = () => {
        const c = document.createElement('canvas')
        c.width = result.width
        c.height = result.height
        const ctx = c.getContext('2d')!
        ctx.drawImage(image, 0, 0)
        setImageData(ctx.getImageData(0, 0, result.width, result.height))
      }
      image.src = result.base64_png
    } catch (e) {
      setStatus(`加载失败: ${e}`)
    }
  }

  const saveCropped = async () => {
    if (!img || !cropBox) return
    const { left, top, right, bottom } = cropBox
    try {
      const dataUrl = await invoke<string>('crop_pixels', { left, top, right, bottom })
      const path = await invoke<string | null>('pick_save_path', { initialName: 'cropped.png' })
      if (!path) return
      await invoke('save_cropped_png', { dataUrl, path })
      setStatus(`已保存: ${path}`)
    } catch (e) {
      setStatus(`保存失败: ${e}`)
    }
  }

  /** 重置裁剪框：清空当前框，回到十字光标重新圈选 */
  const resetBox = () => {
    if (!img) return
    canvasCtl.commitBox(null)
    setStatus('已重置裁剪框，在图片上拖动即可重新圈选')
  }

  const autoDetect = () => {
    if (!img || !imageData) {
      setStatus('图片像素尚未加载完成')
      return
    }
    const detected = detectContentBox(imageData.data, img.width, img.height, snap)
    if (!detected) {
      setStatus('未识别到有效内容边界（可能整图透明或纯色）')
      return
    }
    const locks: SnapLocks = {
      left: detected.left,
      right: detected.right,
      top: detected.top,
      bottom: detected.bottom,
    }
    canvasCtl.commitBoxWithLocks(detected, locks)
    setStatus(
      `自动识别: ${detected.right - detected.left} × ${detected.bottom - detected.top} px @ (${detected.left},${detected.top})`,
    )
  }

  /** 自动调整边界：识别拼图/网格分隔线，把当前框四边吸到最近的真实线 */
  const autoAdjustToGrid = () => {
    if (!img || !imageData) {
      setStatus('图片像素尚未加载完成')
      return
    }
    const base: CropBox = cropBox ?? {
      left: Math.round(img.width * 0.25),
      top: Math.round(img.height * 0.25),
      right: Math.round(img.width * 0.75),
      bottom: Math.round(img.height * 0.75),
    }
    const grid = detectGrid(imageData.data, img.width, img.height)
    if (!grid.xBands.length && !grid.yBands.length) {
      setStatus('未识别到网格分隔线，请手动拖动或使用自动识别边界')
      return
    }
    const { box: adjusted, locks } = snapBoxToGrid(base, grid)
    canvasCtl.commitBoxWithLocks(adjusted, locks)
    const cellText =
      grid.cellW && grid.cellH ? `，单元格约 ${Math.round(grid.cellW)}×${Math.round(grid.cellH)}` : ''
    setStatus(
      `已按网格调整: ${adjusted.right - adjusted.left} × ${adjusted.bottom - adjusted.top} px @ (${adjusted.left},${adjusted.top})${cellText}`,
    )
  }

  const sizeText = cropBox
    ? `裁剪: ${cropBox.right - cropBox.left} × ${cropBox.bottom - cropBox.top} px @ (${cropBox.left},${cropBox.top})`
    : '未绘制裁剪框'

  const lockedParts = [
    snapLocks.left !== null ? `左 x=${snapLocks.left}` : '',
    snapLocks.right !== null ? `右 x=${snapLocks.right}` : '',
    snapLocks.top !== null ? `上 y=${snapLocks.top}` : '',
    snapLocks.bottom !== null ? `下 y=${snapLocks.bottom}` : '',
  ].filter(Boolean)

  const snapText = lockedParts.length ? `已锁定 ${lockedParts.join(' / ')}` : '未吸附'

  return (
    <div className="app">
      <div className="toolbar">
        <button onClick={openImage}>打开图像</button>
        <button onClick={saveCropped} disabled={!img || !cropBox}>保存裁剪</button>
        <button onClick={undo} disabled={!undoStack.length}>撤销</button>
        <button onClick={redo} disabled={!redoStack.length}>重做</button>
        <button onClick={autoDetect} disabled={!imageData}>自动识别边界</button>
        <button onClick={autoAdjustToGrid} disabled={!imageData}>自动调整边界</button>
        <button onClick={resetBox} disabled={!img}>重置裁剪框</button>
        <button onClick={canvasCtl.fitToWindow} disabled={!img}>适应窗口</button>
        <label className="check">
          <input
            type="checkbox"
            checked={snap.enabled}
            onChange={(e) => setSnap({ ...snap, enabled: e.target.checked })}
          />
          边缘吸附
        </label>
        <label>
          范围
          <input
            type="number"
            min={1}
            max={20}
            value={snap.range}
            onChange={(e) => setSnap({ ...snap, range: +e.target.value })}
          />
          px
        </label>
        <label>
          阈值
          <input
            type="number"
            min={1}
            max={255}
            value={snap.threshold}
            onChange={(e) => setSnap({ ...snap, threshold: +e.target.value })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={canvasCtl.showGrid}
            onChange={(e) => canvasCtl.setShowGrid(e.target.checked)}
          />
          像素网格 (≥4x)
        </label>
        <span className="stat">缩放 {Math.round(canvasCtl.zoom * 100)}%</span>
        <span className="stat">{sizeText}</span>
        <span className={`stat ${lockedParts.length ? 'snap-on' : ''}`}>
          吸附: {snapText}
        </span>
      </div>
      <div className="canvas-container" ref={canvasCtl.containerRef}>
        <canvas
          ref={canvasCtl.canvasRef}
          {...canvasCtl.handlers}
          className="crop-canvas"
          style={{ cursor: canvasCtl.cursor }}
        />
      </div>
      <div className="statusbar">{status}</div>
    </div>
  )
}

export default App
