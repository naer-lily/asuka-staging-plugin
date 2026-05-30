/// <reference types="asuka-plugin-types" />

import { existsSync, mkdirSync, copyFileSync, writeFileSync, readFileSync } from 'fs'
import { join, basename } from 'path'
import { homedir } from 'os'
import { execSync } from 'child_process'
import { BrowserWindow, shell, ipcMain, clipboard, nativeImage } from 'electron'

function writeFilePathsToClipboard(paths: string[]): void {
  if (process.platform === 'win32') {
    const psPaths = paths.map((p) => `'${p.replace(/'/g, "''")}'`).join(',')
    execSync(`powershell -NoProfile -Command "Set-Clipboard -Path ${psPaths}"`, {
      timeout: 5000,
      windowsHide: true,
    })
  } else if (process.platform === 'darwin') {
    // macOS: write file URLs to pasteboard
    const urls = paths.map((p) => `file://${p}`).join(' ')
    execSync(`osascript -e 'set the clipboard to {"${urls}"}'`, { timeout: 5000 })
  } else {
    clipboard.writeText(paths.join('\n'))
  }
}

// ============================================================
// Config
// ============================================================

const STAGING_DIR = join(homedir(), '.asuka', 'data', 'staging-plugin')
const STATE_FILE = join(STAGING_DIR, 'canvas-state.json')
const PENDING_FILE = join(STAGING_DIR, 'pending-items.json')

function ensureDir(): void {
  if (!existsSync(STAGING_DIR)) {
    mkdirSync(STAGING_DIR, { recursive: true })
  }
}

function readJsonFile<T>(path: string, fallback: T): T {
  try {
    if (existsSync(path)) {
      return JSON.parse(readFileSync(path, 'utf-8'))
    }
  } catch (e) {
    console.error('[staging-plugin] Failed to read JSON:', e)
  }
  return fallback
}

function writeJsonFile(path: string, data: unknown): void {
  ensureDir()
  writeFileSync(path, JSON.stringify(data), 'utf-8')
}

function readPendingItems(): CanvasItem[] {
  return readJsonFile(PENDING_FILE, [])
}

function clearPendingItems(): void {
  try {
    if (existsSync(PENDING_FILE)) {
      writeFileSync(PENDING_FILE, '[]', 'utf-8')
    }
  } catch (e) {
    console.error('[staging-plugin] Failed to clear pending items:', e)
  }
}

function appendPendingItems(items: CanvasItem[]): void {
  const existing = readPendingItems()
  existing.push(...items)
  writeJsonFile(PENDING_FILE, existing)
}

// ============================================================
// Canvas Window Manager
// ============================================================

let canvasWindow: BrowserWindow | null = null
let pendingItems: CanvasItem[] = []

interface CanvasItem {
  kind: 'text' | 'image' | 'file'
  content?: string
  filePath?: string
  fileName?: string
  fileSize?: number
}

function getOrCreateCanvas(): BrowserWindow {
  if (canvasWindow && !canvasWindow.isDestroyed()) {
    canvasWindow.show()
    canvasWindow.focus()
    return canvasWindow
  }

  const preloadPath = join(__dirname, 'canvas-preload.js')

  canvasWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 600,
    minHeight: 400,
    title: '暂存画布',
    backgroundColor: '#1a1a2e',
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: false, // allow file:// for local images
    },
  })

  canvasWindow.setMenuBarVisibility(false)

  const htmlPath = join(__dirname, 'canvas.html')
  canvasWindow.loadFile(htmlPath)

  // Flush pending items once canvas is ready
  canvasWindow.webContents.on('did-finish-load', () => {
    if (pendingItems.length > 0) {
      canvasWindow?.webContents.send('canvas:items-added', pendingItems)
      pendingItems = []
    }
  })

  canvasWindow.on('close', (e) => {
    // Ask canvas to save before closing
    if (canvasWindow && !canvasWindow.isDestroyed()) {
      e.preventDefault()
      canvasWindow.webContents.send('canvas:save-and-close')
    }
  })

  canvasWindow.on('closed', () => {
    canvasWindow = null
  })

  return canvasWindow
}

// ============================================================
// IPC Handlers
// ============================================================

let ipcRegistered = false

function handleCloseWindow(): void {
  if (canvasWindow && !canvasWindow.isDestroyed()) {
    canvasWindow.destroy()
  }
}

function setupIPC(): void {
  if (ipcRegistered) return
  ipcRegistered = true
  // Get canvas state from disk
  ipcMain.handle('canvas:getState', () => {
    try {
      if (existsSync(STATE_FILE)) {
        return readFileSync(STATE_FILE, 'utf-8')
      }
    } catch (e) {
      console.error('[staging-plugin] Failed to read state:', e)
    }
    return null
  })

  // Save canvas state to disk
  ipcMain.handle('canvas:saveState', (_event, state: unknown) => {
    try {
      ensureDir()
      writeFileSync(STATE_FILE, typeof state === 'string' ? state : JSON.stringify(state), 'utf-8')
    } catch (e) {
      console.error('[staging-plugin] Failed to save state:', e)
    }
  })

  // Open file with system default app
  ipcMain.handle('canvas:openFile', (_event, filePath: string) => {
    if (existsSync(filePath)) {
      shell.openPath(filePath)
    }
  })

  // Copy to clipboard
  ipcMain.handle('canvas:copyToClipboard', (_event, type: string, data: string) => {
    try {
      switch (type) {
        case 'text':
          clipboard.writeText(data)
          break
        case 'image': {
          if (existsSync(data)) {
            const img = nativeImage.createFromPath(data)
            clipboard.writeImage(img)
          }
          break
        }
        case 'file':
          clipboard.writeText(data) // Copy file path as text
          break
        case 'file-binary':
          // Copy file as file reference (like in file manager)
          writeFilePathsToClipboard([data])
          break
        case 'file-name':
          clipboard.writeText(basename(data))
          break
        default:
          clipboard.writeText(data)
      }
    } catch (e) {
      console.error('[staging-plugin] Failed to copy to clipboard:', e)
    }
  })

  // Save pasted image blob to staging dir
  ipcMain.handle('canvas:saveImage', (_event, data: number[]) => {
    try {
      ensureDir()
      const buf = Buffer.from(data)
      const ext = buf[0] === 0x89 && buf[1] === 0x50 ? '.png' : '.png'
      const fileName = `paste-${Date.now()}${ext}`
      const filePath = join(STAGING_DIR, fileName)
      writeFileSync(filePath, buf)
      return filePath
    } catch (e) {
      console.error('[staging-plugin] Failed to save image:', e)
      return ''
    }
  })

  // Copy file paths to clipboard as file references (like in file manager)
  ipcMain.handle('canvas:copyFilesToClipboard', (_event, paths: string[]) => {
    try {
      const validPaths = paths.filter((p) => existsSync(p))
      if (validPaths.length > 0) {
        writeFilePathsToClipboard(validPaths)
      }
    } catch (e) {
      console.error('[staging-plugin] Failed to copy files:', e)
    }
  })

  // Close window (called by canvas after save completes)
  ipcMain.on('canvas:close-window', handleCloseWindow)

  // Pending items (stashed without opening canvas)
  ipcMain.handle('canvas:getPendingItems', () => readPendingItems())

  ipcMain.handle('canvas:clearPendingItems', () => {
    clearPendingItems()
  })
}

function teardownIPC(): void {
  ipcRegistered = false
  ipcMain.removeHandler('canvas:getState')
  ipcMain.removeHandler('canvas:saveState')
  ipcMain.removeHandler('canvas:openFile')
  ipcMain.removeHandler('canvas:copyToClipboard')
  ipcMain.removeHandler('canvas:copyFilesToClipboard')
  ipcMain.removeHandler('canvas:saveImage')
  ipcMain.removeHandler('canvas:getPendingItems')
  ipcMain.removeHandler('canvas:clearPendingItems')
  ipcMain.removeAllListeners('canvas:close-window')
}

// ============================================================
// Helpers
// ============================================================

function processItem(item: Asuka.DropPayload): CanvasItem | null {
  ensureDir()

  if (item.kind === 'text') {
    const filePath = join(STAGING_DIR, `text-${Date.now()}.txt`)
    writeFileSync(filePath, item.content, 'utf-8')
    return { kind: 'text', content: item.content, filePath }
  }

  if (item.kind === 'html') {
    // Treat HTML as text note
    return { kind: 'text', content: item.content }
  }

  if (item.kind === 'file' && item.path) {
    const destPath = join(STAGING_DIR, item.name)
    copyFileSync(item.path, destPath)
    return {
      kind: 'file',
      filePath: destPath,
      fileName: item.name,
      fileSize: item.size,
    }
  }

  if (item.kind === 'image' && item.path) {
    const name = basename(item.path)
    const destPath = join(STAGING_DIR, name)
    copyFileSync(item.path, destPath)
    return {
      kind: 'image',
      filePath: destPath,
      fileName: name,
      fileSize: 0,
    }
  }

  return null
}

function sendToCanvas(items: CanvasItem[]): void {
  if (items.length === 0) return

  if (canvasWindow && !canvasWindow.isDestroyed()) {
    // Canvas is open: send directly via IPC
    if (canvasWindow.webContents.isLoading()) {
      pendingItems.push(...items)
    } else {
      canvasWindow.webContents.send('canvas:items-added', items)
    }
  } else {
    // Canvas not open: stash to file, user can open later
    appendPendingItems(items)
  }
}

// ============================================================
// Plugin Definition
// ============================================================

const plugin: Asuka.IPlugin = {
  id: 'staging-plugin',
  name: '暂存画布',
  icon: '🎨',

  async onActivate() {
    ensureDir()
    setupIPC()
  },

  async onDeactivate() {
    if (canvasWindow && !canvasWindow.isDestroyed()) {
      canvasWindow.webContents.send('canvas:save-and-close')
      await new Promise((resolve) => setTimeout(resolve, 500))
      if (canvasWindow && !canvasWindow.isDestroyed()) {
        canvasWindow.destroy()
      }
    }
    teardownIPC()
  },

  // Drag commands: 贴到画布 (silent, no window)
  buildDragCommands(meta: Asuka.DragMetadata): Asuka.CommandDef[] {
    if (!meta.hasFiles && !meta.hasText && !meta.hasHtml && !meta.hasImage) return []

    return [
      {
        id: 'stash-to-canvas',
        name: '贴到画布',
        icon: '🎨',
        execute(ctx: Asuka.ExecuteContext) {
          if (!ctx.items || ctx.items.length == 0) return

          const items: CanvasItem[] = []
          for (const item of ctx.items) {
            const processed = processItem(item)
            if (processed) items.push(processed)
          }
          sendToCanvas(items)
          const isOpen = canvasWindow && !canvasWindow.isDestroyed()
          ctx.toast(isOpen
            ? `已贴入画布 (${items.length} 项)`
            : `已暂存 (${items.length} 项)，打开画布可查看`)
        },
      },
    ]
  },

  // Clipboard commands: not needed
  buildClipboardCommands(_items: Asuka.DropPayload[]): Asuka.CommandDef[] {
    return []
  },

  // Context menu: 贴入画布 + 打开画布
  buildContextCommands(payloads: Asuka.DropPayload[]): Asuka.CommandDef[] {
    return [
      {
        id: 'stash-to-canvas-context',
        name: '贴入暂存画布',
        icon: '🎨',
        execute(ctx: Asuka.ExecuteContext) {
          const items: CanvasItem[] = []
          for (const item of payloads) {
            const processed = processItem(item)
            if (processed) items.push(processed)
          }
          sendToCanvas(items)
          const isOpen = canvasWindow && !canvasWindow.isDestroyed()
          ctx.toast(isOpen
            ? `已贴入画布 (${items.length} 项)`
            : `已暂存 (${items.length} 项)，打开画布可查看`)
        },
      },
      {
        id: 'open-canvas',
        name: '打开暂存画布',
        icon: '🎨',
        execute(ctx: Asuka.ExecuteContext) {
          getOrCreateCanvas()
          ctx.toast('画布已打开')
        },
      },
    ]
  },
}

export default plugin
