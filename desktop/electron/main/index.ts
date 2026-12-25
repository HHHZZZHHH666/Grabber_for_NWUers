import { app, BrowserWindow, ipcMain, shell, utilityProcess } from 'electron'
import type { IpcMainInvokeEvent } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { IPC_CHANNELS } from '../shared/types'
import type {
  AppMetaInfo,
  DesktopSettings,
  LogEntry,
  StartRunParams,
  StatusEvent,
} from '../shared/types'
import { SettingsStore } from './settings-store'
import { TaskController } from './task-controller'
import type { ManagedWorkerHandle } from './task-controller'
import { isAllowedSenderUrl } from './validation'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

process.env.APP_ROOT = path.join(__dirname, '../..')

export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron')
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist')
export const VITE_DEV_SERVER_URL = process.env.VITE_DEV_SERVER_URL

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST

if (process.platform === 'win32' && os.release().startsWith('6.1')) {
  app.disableHardwareAcceleration()
}

if (process.platform === 'win32') {
  app.setAppUserModelId('io.github.hhhzzzhhh666.grabber-for-nwuers')
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

let win: BrowserWindow | null = null
let isQuitting = false

const preload = path.join(__dirname, '../preload/index.cjs')
const indexHtml = path.join(RENDERER_DIST, 'index.html')
const allowLocalHttp = process.env.GRABBER_ALLOW_LOCAL_HTTP === '1'

function resolveCoreDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'core')
  }
  return path.resolve(process.env.APP_ROOT!, '..')
}

function resolveWorkerScript(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'core', 'worker', 'runner.cjs')
  }
  return path.join(process.env.APP_ROOT!, 'worker', 'runner.cjs')
}

function getAppDataDir(): string {
  return path.join(app.getPath('userData'), 'grabber-data')
}

function readLicenseSafe(candidates: string[], fallback: string): string {
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf8').trim()
      }
    } catch {}
  }
  return fallback
}

function loadAppMeta(): AppMetaInfo {
  const rootDir = resolveCoreDir()
  const appRoot = process.env.APP_ROOT!
  const resDir = app.isPackaged ? process.resourcesPath : appRoot
  const upstream = readLicenseSafe(
    [
      path.join(resDir, 'licenses', 'LICENSE-UPSTREAM-MIT.txt'),
      path.join(rootDir, 'LICENSE'),
    ],
    'MIT License - Copyright (c) 2026 ThisIsLittleSky'
  )
  const template = readLicenseSafe(
    [
      path.join(resDir, 'licenses', 'LICENSE-TEMPLATE-MIT.txt'),
      path.join(appRoot, 'LICENSE-TEMPLATE-MIT.txt'),
    ],
    'MIT License - Copyright (c) 2023 草鞋没号'
  )
  return {
    version: app.getVersion(),
    productName: 'Grabber_for_NWUers',
    upstreamCredit: '致谢原项目 ThisIsLittleSky/grabber 与桌面模板 electron-vite-vue（均遵循 MIT 许可）。',
    licenses: { upstream, template },
  }
}

function createElectronWorker(): ManagedWorkerHandle {
  const coreDir = resolveCoreDir()
  const workerScript = resolveWorkerScript()
  const child = utilityProcess.fork(workerScript, [], {
    serviceName: 'grabber-worker',
    env: {
      ...process.env,
      GRABBER_CORE_DIR: coreDir,
    },
    stdio: 'pipe',
  })
  return {
    postMessage(message: unknown) {
      child.postMessage(message)
    },
    onMessage(listener: (message: unknown) => void) {
      child.on('message', listener)
    },
    onExit(listener: (code: number) => void) {
      child.on('exit', (code) => listener(code ?? 1))
    },
    kill() {
      child.kill()
    },
  }
}

let settingsStore: SettingsStore | null = null
let controller: TaskController | null = null

function sendToRenderer(channel: string, payload: unknown) {
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(channel, payload)
  } catch {}
}

function assertValidSender(event: IpcMainInvokeEvent) {
  const senderUrl = event.senderFrame?.url || ''
  if (!isAllowedSenderUrl(senderUrl, VITE_DEV_SERVER_URL)) {
    throw new Error('拒绝来自非本地界面的 IPC 调用')
  }
}

function registerIpcHandlers() {
  const store = settingsStore!
  const ctrl = controller!

  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, (event) => {
    assertValidSender(event)
    return store.load()
  })

  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, (event, rawSettings: DesktopSettings) => {
    assertValidSender(event)
    if (ctrl.getSnapshot().busy) {
      return { ok: false, error: '任务运行中已锁定配置，请先停止后再修改' }
    }
    const res = store.save(rawSettings)
    if (res.ok && res.settings) {
      ctrl.syncScope(res.settings)
    }
    return res
  })

  ipcMain.handle(IPC_CHANNELS.CONNECT, async (event, opts?: { forceLogin?: boolean }) => {
    assertValidSender(event)
    const settings = store.load()
    return ctrl.connect(settings, { forceLogin: Boolean(opts?.forceLogin) })
  })

  ipcMain.handle(
    IPC_CHANNELS.REFRESH_TABS,
    async (event, opts?: { allowLogin?: boolean; forceLogin?: boolean }) => {
      assertValidSender(event)
      const settings = store.load()
      return ctrl.refreshTabs(settings, {
        allowLogin: Boolean(opts?.allowLogin),
        forceLogin: Boolean(opts?.forceLogin),
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.START, async (event, params: StartRunParams) => {
    assertValidSender(event)
    const settings = store.load()
    return ctrl.start(settings, params)
  })

  ipcMain.handle(IPC_CHANNELS.STOP, async (event, reason?: string) => {
    assertValidSender(event)
    const safeReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 100) : '用户停止'
    return ctrl.stop(safeReason)
  })

  ipcMain.handle(IPC_CHANNELS.CLEAR_MANUAL_HOLD, async (event, holdId: string) => {
    assertValidSender(event)
    const safeHoldId = typeof holdId === 'string' ? holdId.trim().slice(0, 120) : ''
    return ctrl.clearManualHold(safeHoldId)
  })

  ipcMain.handle(IPC_CHANNELS.GET_STATUS, (event) => {
    assertValidSender(event)
    return ctrl.getSnapshot()
  })

  ipcMain.handle(IPC_CHANNELS.GET_APP_META, (event) => {
    assertValidSender(event)
    return loadAppMeta()
  })
}

function isAllowedNavigation(url: string): boolean {
  return isAllowedSenderUrl(url, VITE_DEV_SERVER_URL)
}

async function createWindow() {
  win = new BrowserWindow({
    title: 'Grabber_for_NWUers',
    width: 1040,
    height: 740,
    minWidth: 820,
    minHeight: 620,
    backgroundColor: '#f5f7fa',
    show: false,
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })

  win.once('ready-to-show', () => {
    win?.show()
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) {
      shell.openExternal(url).catch(() => {})
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault()
    }
  })

  win.on('close', (event) => {
    if (!isQuitting && controller && controller.hasActiveResources()) {
      event.preventDefault()
      isQuitting = true
      controller.shutdown().finally(() => {
        if (win && !win.isDestroyed()) {
          win.destroy()
        }
        app.quit()
      })
    }
  })

  if (VITE_DEV_SERVER_URL) {
    await win.loadURL(VITE_DEV_SERVER_URL)
    if (process.env.VITE_OPEN_DEVTOOLS === '1') {
      win.webContents.openDevTools()
    }
  } else {
    await win.loadFile(indexHtml)
  }
}

app.whenReady().then(async () => {
  const dataDir = getAppDataDir()
  settingsStore = new SettingsStore(dataDir, { allowLocalHttp })
  controller = new TaskController({
    createWorker: createElectronWorker,
    getDataDir: () => dataDir,
    allowLocalHttp,
    onStatus(evt: StatusEvent) {
      sendToRenderer(IPC_CHANNELS.EVENT_STATUS, evt)
    },
    onLog(entry: LogEntry) {
      sendToRenderer(IPC_CHANNELS.EVENT_LOG, entry)
    },
    onBeep() {
      shell.beep()
    },
  })

  controller.syncScope(settingsStore.load())
  registerIpcHandlers()
  await createWindow()
})

app.on('before-quit', (event) => {
  if (!isQuitting && controller) {
    event.preventDefault()
    isQuitting = true
    controller.shutdown().finally(() => {
      app.quit()
    })
  }
})

app.on('window-all-closed', () => {
  win = null
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    createWindow()
  }
})
