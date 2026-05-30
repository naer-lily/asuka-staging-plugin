import React, { useCallback, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Geometry2d,
  HTMLContainer,
  RecordProps,
  Rectangle2d,
  ShapeUtil,
  T,
  TLResizeInfo,
  TLShape,
  Tldraw,
  resizeBox,
  getSnapshot,
  loadSnapshot,
  Editor,
  createShapeId,
  DefaultContextMenu,
  DefaultContextMenuContent,
  TldrawUiMenuGroup,
  TldrawUiMenuItem,
  useEditor,
  TLUiContextMenuProps,
} from 'tldraw'

// ============================================================
// Augment global shape props map
// ============================================================

const NOTE_TYPE = 'staging-note' as const
const IMAGE_TYPE = 'staging-image' as const
const FILE_TYPE = 'staging-file' as const

declare module 'tldraw' {
  export interface TLGlobalShapePropsMap {
    [NOTE_TYPE]: { w: number; h: number; content: string }
    [IMAGE_TYPE]: { w: number; h: number; filePath: string; fileName: string }
    [FILE_TYPE]: { w: number; h: number; filePath: string; fileName: string; fileSize: number }
  }
}

type NoteShape = TLShape<typeof NOTE_TYPE>
type ImageShape = TLShape<typeof IMAGE_TYPE>
type FileShape = TLShape<typeof FILE_TYPE>
type AnyCustomShape = NoteShape | ImageShape | FileShape

// ============================================================
// Type guards
// ============================================================

function isOurShape(shape: TLShape): shape is AnyCustomShape {
  return shape.type === NOTE_TYPE || shape.type === IMAGE_TYPE || shape.type === FILE_TYPE
}
function isNoteShape(shape: TLShape): shape is NoteShape {
  return shape.type === NOTE_TYPE
}
function isImageShape(shape: TLShape): shape is ImageShape {
  return shape.type === IMAGE_TYPE
}
function isFileShape(shape: TLShape): shape is FileShape {
  return shape.type === FILE_TYPE
}

// ============================================================
// IPC bridge (typed wrapper over window.asukaCanvas)
// ============================================================

interface CanvasItem {
  kind: 'text' | 'image' | 'file'
  content?: string
  filePath?: string
  fileName?: string
  fileSize?: number
}

interface AsukaCanvasAPI {
  getState(): Promise<string | null>
  saveState(state: string): Promise<void>
  openFile(path: string): Promise<void>
  copyToClipboard(type: string, data: string): Promise<void>
  copyFilesToClipboard(paths: string[]): Promise<void>
  saveImage(data: number[]): Promise<string>
  getPendingItems(): Promise<CanvasItem[]>
  clearPendingItems(): Promise<void>
  onItemsAdded(callback: (items: CanvasItem[]) => void): void
  onSaveAndClose(callback: () => void): void
  closeWindow(): void
  removeAllListeners(channel: string): void
}

const asuka = (window as unknown as { asukaCanvas: AsukaCanvasAPI }).asukaCanvas

// ============================================================
// Helpers
// ============================================================

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
}

function toFileUrl(winPath: string): string {
  return 'file:///' + winPath.replace(/\\/g, '/')
}

function getImageDims(filePath: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight })
    img.onerror = () => resolve({ w: 400, h: 300 })
    img.src = toFileUrl(filePath)
  })
}

// ============================================================
// Right-click Context Menu (tldraw native)
// ============================================================

function StagingMenuItems() {
  const editor = useEditor()
  const selectedShapes = editor.getSelectedShapes()
  const ourShapes = selectedShapes.filter(isOurShape)

  if (ourShapes.length === 0) return null

  const items: React.ReactNode[] = []

  if (ourShapes.length === 1) {
    const shape = ourShapes[0]
    if (isNoteShape(shape)) {
      items.push(
        <TldrawUiMenuItem
          key="copy"
          id="copy-text"
          label="复制到剪贴板"
          onSelect={() => asuka.copyToClipboard('text', shape.props.content)}
        />,
      )
    } else if (isImageShape(shape)) {
      items.push(
        <TldrawUiMenuItem
          key="copy"
          id="copy-image"
          label="复制图片"
          onSelect={() => asuka.copyToClipboard('image', shape.props.filePath)}
        />,
      )
    }
  }

  const fileShapes = ourShapes.filter(isFileShape)
  if (fileShapes.length >= 1) {
    if (fileShapes.length === 1) {
      items.push(
        <TldrawUiMenuItem
          key="open"
          id="open-file"
          label="打开文件"
          onSelect={() => asuka.openFile(fileShapes[0].props.filePath)}
        />,
      )
      items.push(
        <TldrawUiMenuItem
          key="copy-name"
          id="copy-file-name"
          label="复制文件名"
          onSelect={() => asuka.copyToClipboard('file-name', fileShapes[0].props.filePath)}
        />,
      )
      items.push(
        <TldrawUiMenuItem
          key="copy"
          id="copy-path"
          label="复制路径"
          onSelect={() => asuka.copyToClipboard('file', fileShapes[0].props.filePath)}
        />,
      )
    }
    items.push(
      <TldrawUiMenuItem
        key="copy-file"
        id="copy-file-binary"
        label={fileShapes.length === 1 ? '复制文件' : `复制文件 (${fileShapes.length})`}
        onSelect={() => {
          if (fileShapes.length === 1) {
            asuka.copyToClipboard('file-binary', fileShapes[0].props.filePath)
          } else {
            asuka.copyFilesToClipboard(fileShapes.map((s) => s.props.filePath))
          }
        }}
      />,
    )
  }

  items.push(
    <TldrawUiMenuItem
      key="delete"
      id="delete-custom"
      label="删除"
      onSelect={() => editor.deleteShapes(ourShapes.map((s) => s.id))}
    />,
  )

  return <TldrawUiMenuGroup id="staging-actions">{items}</TldrawUiMenuGroup>
}

function ContextMenuContent() {
  const editor = useEditor()
  const selectedShapes = editor.getSelectedShapes()
  const hasOurShapes = selectedShapes.some(isOurShape)

  if (hasOurShapes) {
    return <StagingMenuItems />
  }
  return <DefaultContextMenuContent />
}

function CustomContextMenu(props: TLUiContextMenuProps) {
  return (
    <DefaultContextMenu {...props}>
      <ContextMenuContent />
    </DefaultContextMenu>
  )
}

// ============================================================
// Note Shape Util — 文本便签
// ============================================================

class NoteShapeUtil extends ShapeUtil<NoteShape> {
  static override type = NOTE_TYPE
  static override props: RecordProps<NoteShape> = {
    w: T.number,
    h: T.number,
    content: T.string,
  }

  getDefaultProps(): NoteShape['props'] {
    return { w: 260, h: 160, content: '双击编辑...' }
  }

  override canEdit = () => true
  override canResize = () => true
  override isAspectRatioLocked = () => false

  getGeometry(shape: NoteShape): Geometry2d {
    return new Rectangle2d({ width: shape.props.w, height: shape.props.h, isFilled: true })
  }

  override onResize(shape: NoteShape, info: TLResizeInfo<NoteShape>) {
    return resizeBox(shape, info)
  }

  component(shape: NoteShape) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    const containerRef = useRef<HTMLDivElement>(null)
    const isEditing = this.editor.getEditingShapeId() === shape.id

    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
      if (!isEditing && containerRef.current) {
        containerRef.current.contentEditable = 'false'
      }
    }, [isEditing])

    const handleInput = () => {
      if (containerRef.current) {
        const newContent = containerRef.current.textContent || ''
        if (newContent !== shape.props.content) {
          this.editor.updateShape<NoteShape>({
            id: shape.id,
            type: NOTE_TYPE,
            props: { ...shape.props, content: newContent },
          })
        }
      }
    }

    return (
      <HTMLContainer
        style={{
          background: '#fff9c4',
          borderRadius: 8,
          padding: 12,
          fontSize: 14,
          lineHeight: 1.6,
          overflow: 'auto',
          boxShadow: '2px 2px 8px rgba(0,0,0,0.15)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
          pointerEvents: 'all',
          color: '#333',
        }}
      >
        <div
          ref={containerRef}
          contentEditable={false}
          suppressContentEditableWarning
          onInput={handleInput}
          onBlur={handleInput}
          style={{
            width: '100%',
            height: '100%',
            outline: 'none',
            userSelect: isEditing ? 'text' : 'none',
          }}
        >
          {shape.props.content}
        </div>
      </HTMLContainer>
    )
  }

  getIndicatorPath(shape: NoteShape) {
    const p = new Path2D()
    p.rect(0, 0, shape.props.w, shape.props.h)
    return p
  }
}

// ============================================================
// Image Shape Util — 图片引用
// ============================================================

class ImageShapeUtil extends ShapeUtil<ImageShape> {
  static override type = IMAGE_TYPE
  static override props: RecordProps<ImageShape> = {
    w: T.number,
    h: T.number,
    filePath: T.string,
    fileName: T.string,
  }

  getDefaultProps(): ImageShape['props'] {
    return { w: 400, h: 300, filePath: '', fileName: 'image.png' }
  }

  override canEdit = () => false
  override canResize = () => true
  override isAspectRatioLocked = () => true

  getGeometry(shape: ImageShape): Geometry2d {
    return new Rectangle2d({ width: shape.props.w, height: shape.props.h, isFilled: true })
  }

  override onResize(shape: ImageShape, info: TLResizeInfo<ImageShape>) {
    return resizeBox(shape, info)
  }

  component(shape: ImageShape) {
    if (!shape.props.filePath) {
      return (
        <HTMLContainer style={{ background: '#333', borderRadius: 6, display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', pointerEvents: 'all' }}>
          <span style={{ color: '#888', fontSize: 13 }}>图片已丢失</span>
        </HTMLContainer>
      )
    }

    const defaultDims = this.getDefaultProps()
    const needsCorrection = shape.props.w === defaultDims.w && shape.props.h === defaultDims.h

    return (
      <HTMLContainer
        style={{
          background: '#111',
          borderRadius: 6,
          overflow: 'hidden',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '100%',
          height: '100%',
          pointerEvents: 'all',
        }}
      >
        <img
          src={toFileUrl(shape.props.filePath)}
          alt={shape.props.fileName}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            pointerEvents: 'none',
            userSelect: 'none',
          }}
          draggable={false}
          onLoad={(e) => {
            if (!needsCorrection) return
            const img = e.currentTarget
            const nw = img.naturalWidth
            const nh = img.naturalHeight
            if (nw > 0 && nh > 0 && (nw !== shape.props.w || nh !== shape.props.h)) {
              this.editor?.updateShape<ImageShape>({
                id: shape.id,
                type: IMAGE_TYPE,
                props: { ...shape.props, w: nw, h: nh },
              })
            }
          }}
        />
      </HTMLContainer>
    )
  }

  getIndicatorPath(shape: ImageShape) {
    const p = new Path2D()
    p.rect(0, 0, shape.props.w, shape.props.h)
    return p
  }
}

// ============================================================
// File Shape Util — 文件引用卡片
// ============================================================

class FileShapeUtil extends ShapeUtil<FileShape> {
  static override type = FILE_TYPE
  static override props: RecordProps<FileShape> = {
    w: T.number,
    h: T.number,
    filePath: T.string,
    fileName: T.string,
    fileSize: T.number,
  }

  getDefaultProps(): FileShape['props'] {
    return { w: 230, h: 90, filePath: '', fileName: 'file', fileSize: 0 }
  }

  override canEdit = () => false
  override canResize = () => true
  override isAspectRatioLocked = () => false

  getGeometry(shape: FileShape): Geometry2d {
    return new Rectangle2d({ width: shape.props.w, height: shape.props.h, isFilled: true })
  }

  override onResize(shape: FileShape, info: TLResizeInfo<FileShape>) {
    return resizeBox(shape, info)
  }

  component(shape: FileShape) {
    const ext = shape.props.fileName.split('.').pop()?.toUpperCase().slice(0, 4) || '?'

    const handleDoubleClick = (e: React.MouseEvent) => {
      e.stopPropagation()
      if (shape.props.filePath) {
        asuka.openFile(shape.props.filePath)
      }
    }

    return (
      <HTMLContainer
        style={{
          background: '#2a2a3e',
          borderRadius: 8,
          padding: 12,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          width: '100%',
          height: '100%',
          pointerEvents: 'all',
          cursor: 'pointer',
          boxShadow: '2px 2px 8px rgba(0,0,0,0.2)',
          color: '#eee',
        }}
        onDoubleClick={handleDoubleClick}
      >
        <div
          style={{
            width: 46,
            height: 46,
            background: '#3a3a5e',
            borderRadius: 8,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
            fontWeight: 'bold',
            color: '#aaa',
            flexShrink: 0,
          }}
        >
          {ext}
        </div>
        <div style={{ overflow: 'hidden', flex: 1 }}>
          <div
            style={{
              fontSize: 13,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              marginBottom: 4,
            }}
          >
            {shape.props.fileName}
          </div>
          <div style={{ fontSize: 11, color: '#888' }}>
            {shape.props.fileSize > 0 ? formatFileSize(shape.props.fileSize) : '—'}
          </div>
        </div>
      </HTMLContainer>
    )
  }

  getIndicatorPath(shape: FileShape) {
    const p = new Path2D()
    p.rect(0, 0, shape.props.w, shape.props.h)
    return p
  }
}

// ============================================================
// Custom shape utils array
// ============================================================

const customShapeUtils = [NoteShapeUtil, ImageShapeUtil, FileShapeUtil]

// ============================================================
// Custom shape utils array
// ============================================================

function CanvasPlaceholder() {
  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#1a1a2e',
        color: '#666',
        fontSize: 14,
      }}
    >
      画布加载中...
    </div>
  )
}

// ============================================================
// Internal component — hooks need Tldraw context
// ============================================================

function CanvasInternals() {
  const editorRef = useRef<Editor | null>(null)
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const doSave = useCallback(async () => {
    const editor = editorRef.current
    if (!editor) return
    try {
      const { document, session } = getSnapshot(editor.store)
      await asuka.saveState(JSON.stringify({ document, session }))
    } catch (e) {
      console.error('Failed to save canvas state:', e)
    }
  }, [])

  const debouncedSave = useCallback(() => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(doSave, 500)
  }, [doSave])

  // Load saved state when editor mounts
  const handleMount = useCallback(
    async (editor: Editor) => {
      editorRef.current = editor

      // Load saved state
      try {
        const stateStr = await asuka.getState()
        if (stateStr) {
          const state = JSON.parse(stateStr)
          if (state.document || state.session) {
            loadSnapshot(editor.store, state)
          }
        }
      } catch (e) {
        console.error('Failed to load canvas state:', e)
      }

      // Load pending items (stashed while canvas was closed)
      try {
        const pending = await asuka.getPendingItems()
        if (pending && pending.length > 0) {
          for (const item of pending) {
            await addItemToCanvas(editor, item)
          }
          await asuka.clearPendingItems()
        }
      } catch (e) {
        console.error('Failed to load pending items:', e)
      }

      // Save on changes
      const unlisten = editor.store.listen(() => {
        debouncedSave()
      })

      // Listen for new items from main process
      asuka.onItemsAdded(async (items: CanvasItem[]) => {
        for (const item of items) {
          await addItemToCanvas(editor, item)
        }
      })

      // Handle save-before-close
      asuka.onSaveAndClose(async () => {
        await doSave()
        asuka.closeWindow()
      })

      return () => {
        unlisten?.()
        if (saveTimerRef.current) clearTimeout(saveTimerRef.current)
      }
    },
    [doSave, debouncedSave]
  )

  // Paste handler: intercept image paste before tldraw, save to staging dir
  useEffect(() => {
    const handlePaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return

      for (let i = 0; i < items.length; i++) {
        const item = items[i]
        if (item.type.startsWith('image/')) {
          e.preventDefault()
          e.stopPropagation()

          const blob = item.getAsFile()
          if (!blob) continue

          try {
            const arrayBuffer = await blob.arrayBuffer()
            const uint8 = Array.from(new Uint8Array(arrayBuffer))
            const filePath = await asuka.saveImage(uint8)

            const editor = editorRef.current
            if (!editor) continue

            const vp = editor.getViewportScreenBounds()
            const center = editor.screenToPage({
              x: vp.x + vp.w / 2,
              y: vp.y + vp.h / 2,
            })

            const dims = await getImageDims(filePath)
            const offset = i * 40
            editor.createShape<ImageShape>({
              id: createShapeId(),
              type: IMAGE_TYPE,
              x: center.x - dims.w / 2 + offset,
              y: center.y - dims.h / 2 + offset,
              props: {
                filePath,
                fileName: `paste-${Date.now()}.png`,
                w: dims.w,
                h: dims.h,
              },
            })
          } catch (err) {
            console.error('Failed to paste image:', err)
          }
          return // Only handle first image
        }
      }
    }

    document.addEventListener('paste', handlePaste, true) // Capture phase
    return () => document.removeEventListener('paste', handlePaste, true)
  }, [])

  // Ctrl+C handler: copy our custom shapes to system clipboard
  useEffect(() => {
    const handleCopy = (e: ClipboardEvent) => {
      const editor = editorRef.current
      if (!editor) return

      const selectedIds = Array.from(editor.getSelectedShapeIds())
      if (selectedIds.length === 0) return

      const allShapes = selectedIds
        .map((id) => editor.getShape(id))
        .filter(Boolean) as TLShape[]

      if (allShapes.length === 0) return

      // Only intercept if selection contains ONLY our custom shapes
      const ourShapes = allShapes.filter(isOurShape)
      if (ourShapes.length !== allShapes.length) return // Let tldraw handle mixed selections

      e.preventDefault()
      e.stopPropagation()

      if (ourShapes.length === 1) {
        const s = ourShapes[0]
        if (isNoteShape(s)) {
          asuka.copyToClipboard('text', s.props.content)
        } else if (isImageShape(s)) {
          asuka.copyToClipboard('image', s.props.filePath)
        } else if (isFileShape(s)) {
          asuka.copyToClipboard('file-binary', s.props.filePath)
        }
      } else {
        // Multiple shapes: if all are file shapes, copy as file references
        const allFiles = ourShapes.every(isFileShape)
        if (allFiles) {
          asuka.copyFilesToClipboard(ourShapes.map((s) => s.props.filePath))
        } else {
          const texts = ourShapes.map((s) => {
            if (isNoteShape(s)) return s.props.content
            if (isImageShape(s)) return s.props.filePath
            if (isFileShape(s)) return s.props.filePath
            return ''
          }).filter(Boolean)
          asuka.copyToClipboard('text', texts.join('\n'))
        }
      }
    }

    document.addEventListener('copy', handleCopy, true)
    return () => document.removeEventListener('copy', handleCopy, true)
  }, [])

  return (
    <Tldraw
      shapeUtils={customShapeUtils}
      onMount={handleMount}
      cameraOptions={{ wheelBehavior: 'zoom' }}
      components={{ ContextMenu: CustomContextMenu }}
    />
  )
}

// ============================================================
// Add item from main process to canvas (spiral collision layout)
// ============================================================

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

function getAllPageRects(editor: Editor): Rect[] {
  const shapes = editor.getCurrentPageShapes()
  return shapes.map((s) => {
    const b = editor.getShapePageBounds(s)
    return b ? { x: b.x, y: b.y, w: b.w, h: b.h } : { x: s.x, y: s.y, w: 0, h: 0 }
  }).filter((r) => r.w > 0 && r.h > 0)
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
}

function findNonOverlappingPosition(editor: Editor, w: number, h: number, cx: number, cy: number): { x: number; y: number } {
  const existing = getAllPageRects(editor)
  const step = 24
  const maxIter = 2000
  const newRect: Rect = { x: cx - w / 2, y: cy - h / 2, w, h }

  // Fast check: if center is free, use it
  if (!existing.some((r) => rectsOverlap(r, newRect))) {
    return { x: newRect.x, y: newRect.y }
  }

  // Spiral outward to find an empty spot
  let radius = step
  for (let iter = 0; iter < maxIter; iter++) {
    const circumference = 2 * Math.PI * radius
    const points = Math.max(8, Math.floor(circumference / step))
    for (let i = 0; i < points; i++) {
      const angle = (2 * Math.PI * i) / points + (iter * 0.1)
      const nx = cx + Math.cos(angle) * radius - w / 2
      const ny = cy + Math.sin(angle) * radius - h / 2
      const candidate: Rect = { x: nx, y: ny, w, h }
      if (!existing.some((r) => rectsOverlap(r, candidate))) {
        return { x: nx, y: ny }
      }
    }
    radius += step * 0.6
  }

  // Fallback: just offset from center
  const fallbackCol = Math.floor(Math.random() * 6)
  const fallbackRow = Math.floor(Math.random() * 6)
  return {
    x: cx - w / 2 + fallbackCol * 80,
    y: cy - h / 2 + fallbackRow * 80,
  }
}

async function addItemToCanvas(editor: Editor, item: CanvasItem) {
  const vp = editor.getViewportScreenBounds()
  const center = editor.screenToPage({
    x: vp.x + vp.w / 2,
    y: vp.y + vp.h / 2,
  })

  const id = createShapeId()

  if (item.kind === 'text' || item.kind === 'html') {
    const w = 260; const h = 160
    const pos = findNonOverlappingPosition(editor, w, h, center.x, center.y)
    editor.createShape<NoteShape>({
      id,
      type: NOTE_TYPE,
      x: pos.x,
      y: pos.y,
      props: { content: item.content || '', w, h },
    })
  } else if (item.kind === 'image') {
    const dims = await getImageDims(item.filePath || '')
    const pos = findNonOverlappingPosition(editor, dims.w, dims.h, center.x, center.y)
    editor.createShape<ImageShape>({
      id,
      type: IMAGE_TYPE,
      x: pos.x,
      y: pos.y,
      props: {
        filePath: item.filePath || '',
        fileName: item.fileName || 'image',
        w: dims.w,
        h: dims.h,
      },
    })
  } else if (item.kind === 'file') {
    const w = 230; const h = 90
    const pos = findNonOverlappingPosition(editor, w, h, center.x, center.y)
    editor.createShape<FileShape>({
      id,
      type: FILE_TYPE,
      x: pos.x,
      y: pos.y,
      props: {
        filePath: item.filePath || '',
        fileName: item.fileName || 'file',
        fileSize: item.fileSize || 0,
        w,
        h,
      },
    })
  }
}

// ============================================================
// Main App
// ============================================================

function App() {
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <CanvasInternals />
    </div>
  )
}

// ============================================================
// Mount
// ============================================================

const root = createRoot(document.getElementById('root')!)
root.render(<App />)
