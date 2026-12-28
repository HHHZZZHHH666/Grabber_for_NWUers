// 桌面入口校验 preload 的 IPC 参数，向 TaskController 派发任务并向 Vue 推送共享状态。
// 消息依据 shared/types，持久化与任务隔离由 SettingsStore、scope-store 负责。
import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, utilityProcess } from 'electron'
import { diagnosticLog, exportProfile } from './portable-data'
import { checkForUpdate, downloadVerifiedSetup } from './update-service'
import { LoginStore, type LoginInput } from './login-store'
import { resolveScope } from './scope-store'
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
  RefreshTabsOptions,
  ScheduleRunParams,
  StartRunParams,
  StatusEvent,
} from '../shared/types'
import { SettingsStore } from './settings-store'
import { TaskController } from './task-controller'
import type { ManagedWorkerHandle } from './task-controller'
import { isAllowedSenderUrl } from './validation'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function markStartup(stage: string) {
  if (process.env.GRABBER_STARTUP_TIMING === '1') {
    console.info(`[startup] ${stage} ${Math.round(process.uptime() * 1000)}ms`)
  }
}

markStartup('main')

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

const loginStore = new LoginStore(safeStorage)

function currentScope() {
  const settings = settingsStore!.load()
  return resolveScope(getAppDataDir(), settings.base, settings.accountScope)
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
      const job = message as { command: string; cfg?: Record<string, unknown>; accountScope?: string; storageDir?: string; allowLogin?: boolean }
      if (job.cfg && (job.command === 'start' || job.command === 'connect' || (job.command === 'refreshTabs' && job.allowLogin))) {
        const scope = currentScope()
        if (scope.confirmed && scope.base === job.cfg.base && scope.accountScope === job.accountScope && scope.storageDir === job.storageDir) {
          let login: LoginInput | null = null
          try {
            login = loginStore.read(scope)
          } catch {
            child.postMessage({ ...job, cfg: { ...job.cfg, loginUnavailable: true } })
            return
          }
          if (login) {
            child.postMessage({ ...job, cfg: { ...job.cfg, login } })
            return
          }
        }
      }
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
  if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame ||
      !isAllowedSenderUrl(senderUrl, VITE_DEV_SERVER_URL)) {
    throw new Error('拒绝来自非本地界面的 IPC 调用')
  }
}

function registerIpcHandlers(initialSettings: DesktopSettings) {
  const store = settingsStore!
  const ctrl = controller!
  let pendingStartup: DesktopSettings | undefined = initialSettings
  const startupScope = resolveScope(getAppDataDir(), initialSettings.base, initialSettings.accountScope)

  ipcMain.handle(IPC_CHANNELS.RENDERER_READY, (event) => {
    assertValidSender(event)
    const settings = pendingStartup
    pendingStartup = undefined
    markStartup('interactive')
    const status = ctrl.getSnapshot()
    if (!settings || isQuitting || status.busy || status.unconfirmedWorkerExit ||
        status.phase === 'stopping' || status.activeScope.scopeId !== startupScope.scopeId ||
        !loginStore.has(startupScope)) return
    markStartup('connect-start')
    void ctrl.connect(settings).catch(() => {}).finally(() => markStartup('connect-end'))
  })

  ipcMain.handle(IPC_CHANNELS.HAS_AUTO_LOGIN, (event, scopeId: string) => {
    assertValidSender(event)
    const scope = pendingStartup ? startupScope : currentScope()
    return scope.scopeId === scopeId && loginStore.has(scope)
  })

  ipcMain.handle(IPC_CHANNELS.SET_AUTO_LOGIN, (event, scopeId: string, input: LoginInput | null) => {
    assertValidSender(event)
    pendingStartup = undefined
    const scope = currentScope()
    const status = ctrl.getSnapshot()
    if (!scope.confirmed || scope.scopeId !== scopeId || status.activeScope.scopeId !== scopeId ||
        !scope.base.startsWith('https://')) return { ok: false, error: '请先确认当前档案与 HTTPS 教务地址。' }
    if (status.busy || status.unconfirmedWorkerExit || status.phase === 'stopping') {
      return { ok: false, error: '请先停止任务。' }
    }
    try {
      if (input !== null && (!safeStorage.isEncryptionAvailable() || process.platform !== 'win32')) {
        return { ok: false, error: 'Windows 本地加密不可用，未保存账号密码。' }
      }
      const cleared = ctrl.clearSession(scopeId)
      if (!cleared.ok) return { ok: false, error: cleared.error }
      if (input === null) loginStore.remove(scope)
      else loginStore.save(scope, input)
      return { ok: true }
    } catch {
      return { ok: false, error: '修改自动登录失败，请检查本机加密和文件权限。' }
    }
  })

  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, (event) => {
    assertValidSender(event)
    return pendingStartup ?? store.load()
  })

  ipcMain.handle(IPC_CHANNELS.SAVE_SETTINGS, (event, rawSettings: DesktopSettings) => {
    assertValidSender(event)
    pendingStartup = undefined
    const status = ctrl.getSnapshot()
    // 只读刷新允许保存课程目标。用当前配置重建输入，禁止同时切换档案或站点。
    if (status.busy && status.operation === 'refreshTabs' && status.phase !== 'stopping' && !status.unconfirmedWorkerExit) {
      const current = store.load()
      if (rawSettings.base !== current.base || rawSettings.accountScope !== current.accountScope ||
          currentScope().scopeId !== status.activeScope.scopeId || !Array.isArray(rawSettings.targets)) {
        return { ok: false, error: '刷新期间只能编辑当前档案的目标课程' }
      }
      return store.save({ ...current, targets: rawSettings.targets })
    }
    if (status.busy) {
      return { ok: false, error: '任务运行中已锁定配置，请先停止后再修改' }
    }
    const res = store.save(rawSettings)
    if (res.ok && res.settings) {
      ctrl.syncScope(res.settings)
    }
    return res
  })

  ipcMain.handle(IPC_CHANNELS.EXPORT_FILE, async (event, kind: string, logs?: LogEntry[]) => {
    assertValidSender(event)
    try {
      if (kind !== 'profile' && kind !== 'logs') throw new Error()
      const status = ctrl.getSnapshot()
      const profile = kind === 'profile'
      const content = profile ? exportProfile(store.load()) :
        diagnosticLog(logs ?? [], app.getVersion(), status.phase, status.mode)
      const ext = profile ? 'json' : 'txt'
      const title = profile ? '导出当前档案' : '导出脱敏日志'
      const result = await dialog.showSaveDialog(win!, {
        title, defaultPath: 'Grabber-' + kind + '-' + Date.now() + '.' + ext,
        filters: [{ name: title, extensions: [ext] }],
      })
      if (result.canceled || !result.filePath) return { ok: false }
      if (path.extname(result.filePath).toLowerCase() !== '.' + ext) return { ok: false, error: '文件扩展名应为 .' + ext }
      await fs.promises.writeFile(result.filePath, content, { encoding: 'utf8', flag: 'wx' })
      return { ok: true }
    } catch {
      return { ok: false, error: '导出失败，请选择可写目录和未使用的文件名。' }
    }
  })

  ipcMain.handle(IPC_CHANNELS.IMPORT_PROFILE, (event, text: string, name: string) => {
    assertValidSender(event)
    const status = ctrl.getSnapshot()
    if (status.busy || status.unconfirmedWorkerExit || status.phase === 'stopping') {
      return { ok: false, error: '请先停止任务再导入档案' }
    }
    pendingStartup = undefined
    const result = store.importProfile(text, name)
    if (result.ok && result.settings) ctrl.syncScope(result.settings)
    return result
  })

  ipcMain.handle(IPC_CHANNELS.DELETE_PROFILE, (event, base: string, name: string, active: string) => {
    assertValidSender(event)
    pendingStartup = undefined
    const status = ctrl.getSnapshot()
    if (status.busy || status.phase === 'stopping' || status.unconfirmedWorkerExit) {
      return { ok: false, error: '请先停止任务，等清理完成后再删除档案。' }
    }
    const result = store.deleteProfile(base, name, active)
    if (result.ok && result.settings) ctrl.syncScope(result.settings)
    return result
  })

  ipcMain.handle(IPC_CHANNELS.CONNECT, async (event, opts?: { forceLogin?: boolean }) => {
    assertValidSender(event)
    pendingStartup = undefined
    const settings = store.load()
    return ctrl.connect(settings, { forceLogin: Boolean(opts?.forceLogin) })
  })

  ipcMain.handle(
    IPC_CHANNELS.REFRESH_TABS,
    async (event, opts?: RefreshTabsOptions) => {
      assertValidSender(event)
      pendingStartup = undefined
      const settings = store.load()
      return ctrl.refreshTabs(settings, {
        allowLogin: Boolean(opts?.allowLogin),
        forceLogin: Boolean(opts?.forceLogin),
        tabKey: opts?.tabKey,
      })
    }
  )

  ipcMain.handle(IPC_CHANNELS.START, async (event, params: StartRunParams) => {
    assertValidSender(event)
    pendingStartup = undefined
    const settings = store.load()
    return ctrl.start(settings, params)
  })

  ipcMain.handle(IPC_CHANNELS.SCHEDULE, async (event, params: ScheduleRunParams) => {
    assertValidSender(event)
    pendingStartup = undefined
    const settings = store.load()
    return ctrl.schedule(settings, params)
  })

  ipcMain.handle(IPC_CHANNELS.STOP, async (event, reason?: string) => {
    assertValidSender(event)
    pendingStartup = undefined
    const safeReason = typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 100) : '用户停止'
    return ctrl.stop(safeReason)
  })

  ipcMain.handle(IPC_CHANNELS.CLEAR_SESSION, (event, scopeId: string) => {
    assertValidSender(event)
    pendingStartup = undefined
    return ctrl.clearSession(scopeId)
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

  ipcMain.handle(IPC_CHANNELS.CHECK_UPDATE, async (event) => {
    assertValidSender(event)
    return checkForUpdate(app.getVersion())
  })

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_UPDATE, async (event) => {
    assertValidSender(event)
    const status = ctrl.getSnapshot()
    if (status.busy || status.phase === 'stopping' || status.unconfirmedWorkerExit) {
      return { ok: false, error: '请先停止任务再更新' }
    }
    try {
      const result = await downloadVerifiedSetup(app.getVersion())
      const error = await shell.openPath(result.filePath)
      if (error) return { ok: false, error }
      return { ok: true, version: result.version }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}

function isAllowedNavigation(url: string): boolean {
  return isAllowedSenderUrl(url, VITE_DEV_SERVER_URL)
}

async function createWindow() {
  win = new BrowserWindow({
    title: 'Grabber_for_NWUers',
    width: 1040,
    height: 800,
    minWidth: 820,
    minHeight: 620,
    backgroundColor: '#f5f7fa',
    show: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  })

  markStartup('window-created')
  win.once('ready-to-show', () => markStartup('first-paint'))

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

  const loadingWindow = createWindow()
  const initialSettings = settingsStore.load()
  controller.syncScope(initialSettings)
  registerIpcHandlers(initialSettings)
  await loadingWindow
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
