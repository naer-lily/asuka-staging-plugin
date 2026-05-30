/**
 * canvas-preload.js — Electron preload for staging canvas window
 * Uses contextBridge to safely expose IPC methods to the renderer.
 */
'use strict'

const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('asukaCanvas', {
  /** Request current canvas state from main process */
  getState: () => ipcRenderer.invoke('canvas:getState'),

  /** Save canvas state to staging dir */
  saveState: (state) => ipcRenderer.invoke('canvas:saveState', state),

  /** Open a file with the system default application */
  openFile: (path) => ipcRenderer.invoke('canvas:openFile', path),

  /** Copy content to system clipboard */
  copyToClipboard: (type, data) => ipcRenderer.invoke('canvas:copyToClipboard', type, data),

  /** Copy file paths to system clipboard as file references (like file manager copy) */
  copyFilesToClipboard: (paths) => ipcRenderer.invoke('canvas:copyFilesToClipboard', paths),

  /** Get items stashed while canvas was closed */
  getPendingItems: () => ipcRenderer.invoke('canvas:getPendingItems'),

  /** Clear stashed pending items after they've been added to canvas */
  clearPendingItems: () => ipcRenderer.invoke('canvas:clearPendingItems'),

  /** Save pasted image blob to staging dir, returns file path */
  saveImage: (data) => ipcRenderer.invoke('canvas:saveImage', data),

  /** Listen for new items added from the main process (drag / clipboard) */
  onItemsAdded: (callback) => {
    ipcRenderer.on('canvas:items-added', (_event, items) => callback(items))
  },

  /** Listen for save-before-close signal */
  onSaveAndClose: (callback) => {
    ipcRenderer.on('canvas:save-and-close', () => callback())
  },

  /** Close the canvas window (triggers save then close) */
  closeWindow: () => ipcRenderer.send('canvas:close-window'),

  /** Remove all listeners on a channel */
  removeAllListeners: (channel) => {
    ipcRenderer.removeAllListeners(channel)
  }
})
