// 将 Vue 调用转换为 electron/main/index.ts 的 IPC 消息，按 shared/types 暴露受限 API 和状态订阅。
import { contextBridge, ipcRenderer } from 'electron'
import type { IpcRendererEvent } from 'electron'
import { IPC_CHANNELS } from '../shared/types'
import type {
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  ScheduleRunParams,
  StartRunParams,
  StatusEvent,
} from '../shared/types'

const api: GrabberDesktopApi = {
  exportFile(kind, logs) {
    return ipcRenderer.invoke(IPC_CHANNELS.EXPORT_FILE, kind, logs)
  },
  importProfile(text, name) {
    return ipcRenderer.invoke(IPC_CHANNELS.IMPORT_PROFILE, text, name)
  },
  hasAutoLogin(scopeId) {
    return ipcRenderer.invoke(IPC_CHANNELS.HAS_AUTO_LOGIN, scopeId)
  },
  setAutoLogin(scopeId, input) {
    return ipcRenderer.invoke(IPC_CHANNELS.SET_AUTO_LOGIN, scopeId, input)
  },
  getSettings() {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_SETTINGS)
  },
  rendererReady() {
    return ipcRenderer.invoke(IPC_CHANNELS.RENDERER_READY)
  },
  saveSettings(settings: DesktopSettings) {
    return ipcRenderer.invoke(IPC_CHANNELS.SAVE_SETTINGS, settings)
  },
  deleteProfile(base, name, active) {
    return ipcRenderer.invoke(IPC_CHANNELS.DELETE_PROFILE, base, name, active)
  },
  connect(opts?: { forceLogin?: boolean }) {
    return ipcRenderer.invoke(IPC_CHANNELS.CONNECT, opts ?? {})
  },
  // 主进程校验可选的单项 key，未指定时刷新全部。
  refreshTabs(opts) {
    return ipcRenderer.invoke(IPC_CHANNELS.REFRESH_TABS, opts ?? {})
  },
  start(params: StartRunParams) {
    return ipcRenderer.invoke(IPC_CHANNELS.START, params)
  },
  schedule(params: ScheduleRunParams) {
    return ipcRenderer.invoke(IPC_CHANNELS.SCHEDULE, params)
  },
  stop(reason?: string) {
    return ipcRenderer.invoke(IPC_CHANNELS.STOP, reason)
  },
  clearSession(scopeId: string) {
    return ipcRenderer.invoke(IPC_CHANNELS.CLEAR_SESSION, scopeId)
  },
  clearManualHold(holdId: string) {
    return ipcRenderer.invoke(IPC_CHANNELS.CLEAR_MANUAL_HOLD, holdId)
  },
  getStatus() {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_STATUS)
  },
  getAppMeta() {
    return ipcRenderer.invoke(IPC_CHANNELS.GET_APP_META)
  },
  checkForUpdate() {
    return ipcRenderer.invoke(IPC_CHANNELS.CHECK_UPDATE)
  },
  downloadUpdate() {
    return ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_UPDATE)
  },
  onStatus(listener: (event: StatusEvent) => void) {
    const wrapped = (_event: IpcRendererEvent, payload: StatusEvent) => {
      listener(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.EVENT_STATUS, wrapped)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.EVENT_STATUS, wrapped)
    }
  },
  onLog(listener: (entry: LogEntry) => void) {
    const wrapped = (_event: IpcRendererEvent, payload: LogEntry) => {
      listener(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.EVENT_LOG, wrapped)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.EVENT_LOG, wrapped)
    }
  },
}

contextBridge.exposeInMainWorld('grabberApi', api)
