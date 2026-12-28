import type {
  AppMetaInfo,
  ClearManualHoldResult,
  ConnectResult,
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  ManualHoldRecord,
  RefreshTabsResult,
  ScopeInfo,
  ScheduleRunParams,
  StartRunParams,
  StartRunResult,
  StatusEvent,
  StatusSnapshot,
  StopRunResult,
} from '../../electron/shared/types'

export type {
  AppMetaInfo,
  ClearManualHoldResult,
  ConnectResult,
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  ManualHoldRecord,
  RefreshTabsResult,
  ScopeInfo,
  ScheduleRunParams,
  StartRunParams,
  StartRunResult,
  StatusEvent,
  StatusSnapshot,
  StopRunResult,
}

export function getDesktopApi(): GrabberDesktopApi {
  if (typeof window !== 'undefined' && window.grabberApi) {
    return window.grabberApi
  }
  throw new Error('桌面通信桥接未就绪（window.grabberApi 不可用）')
}
