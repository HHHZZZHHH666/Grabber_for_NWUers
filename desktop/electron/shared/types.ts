// 定义 Vue、preload 与 Electron 主进程的 IPC 请求、响应和状态快照。
// 分项字段对应 grab.js 的 tabs、tab_query_start、tab_query 事件，由 TaskController 合并。
export type TabScopeMode = 'auto' | 'specified'
export type RunMode = 'dry' | 'live'
export type BrowserChannel = 'chrome' | 'msedge' | ''

export type TaskPhase =
  | 'idle'
  | 'scheduled'
  | 'waiting_login'
  | 'waiting_open'
  | 'discovering'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'error'

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'authenticated'
  | 'waiting_open'
  | 'expired'

export type TargetRuntimeStatus =
  | 'group_full'
  | 'waiting'
  | 'unmatched'
  | 'multi_candidate'
  | 'low_seat'
  | 'unknown_seat'
  | 'no_cred'
  | 'selected'
  | 'submitted'
  | 'manual_hold'
  | 'conflict'
  | 'error'

export interface TargetRuleInput {
  group?: string
  limit?: number
  priority?: number
  id: string
  kch: string
  kw: string
  teacher: string
  cls: string
  jxbmc: string
  sksj: string
  jxdd: string
  jxb: string
  njdm_id: string
}

export interface DesktopSettings {
  base: string
  indexPath: string
  gnmkdm: string
  accountScope: string
  accountProfiles: string[]
  tabScopeMode: TabScopeMode
  selectedKklxdm: string[]
  targets: TargetRuleInput[]
  intervalSec: number
  checkSeat: boolean
  minSeat: number
  beep: boolean
  browserChannel: BrowserChannel
  loginTimeoutMin: number
  waitOpenMin: number
  waitOpenRefreshSec: number
}

export interface ScopeInfo {
  base: string
  normalizedBase: string
  accountScope: string
  scopeId: string
  confirmed: boolean
  legacyDefaultExists: boolean
}

export interface ManualHoldRecord {
  holdId: string
  kch_id: string
  kch: string
  kcmc: string
  jxb_id?: string
  status: 'pending_write' | 'manual_hold'
  reason: string
  createdAt: number
  updatedAt: number
  ruleId?: string
}

export interface StartRunParams {
  mode: RunMode
  autoDropOnConflict: boolean
  checkSeat?: boolean
  beep?: boolean
  tabScopeMode?: TabScopeMode
  selectedKklxdm?: string[]
}

// tabKey 只缩小本次只读查询范围，不改变正式任务的分项选择。
export interface RefreshTabsOptions {
  allowLogin?: boolean
  forceLogin?: boolean
  tabKey?: string
}

// cached 表示上一次成功计数，updatedAt 始终随该数字保留。
export interface TabInfo {
  key: string
  kklxdm: string
  name: string
  count: number | null
  cached?: boolean
  status: 'idle' | 'ok' | 'empty' | 'failed' | 'cooldown'
  updatedAt: number
  error?: string
}

export interface TargetStatusRecord {
  ruleId: string
  courseKey: string
  kch: string
  kcmc: string
  status: TargetRuntimeStatus
  summary: string
  candidates?: string[]
  updatedAt: number
}

export interface LogEntry {
  runId: string
  seq: number
  ts: number
  level: string
  msg: string
}

export interface StatusSnapshot {
  runId: string | null
  busy: boolean
  operation: 'none' | 'connect' | 'refreshTabs' | 'run'
  mode: RunMode
  autoDropOnConflict: boolean
  phase: TaskPhase
  phaseMessage: string
  connection: ConnectionState
  tabs: TabInfo[]
  refreshProgress?: { activeKey: string; completed: number; total: number }
  tabsDiscoveredAt: number | null
  lastQueryAt: number | null
  currentTabName: string
  targetStatuses: Record<string, TargetStatusRecord>
  pendingManualHold: string[]
  manualHolds: ManualHoldRecord[]
  manualHoldStorageError?: string
  unconfirmedWorkerExit?: boolean
  activeScope: ScopeInfo
  allDoneNotified: boolean
  lastError: string
  logs: LogEntry[]
  scheduledAt?: number | null
}

export interface StatusEvent {
  runId: string
  seq: number
  ts: number
  type: string
  snapshot: StatusSnapshot
  payload?: Record<string, unknown>
}

export interface SaveSettingsResult {
  scopeChanged?: boolean
  ok: boolean
  settings?: DesktopSettings
  error?: string
}

export interface ConnectResult {
  ok: boolean
  runId?: string
  authenticated?: boolean
  waitingOpen?: boolean
  cancelled?: boolean
  tabs?: TabInfo[]
  message?: string
  error?: string
}

export interface RefreshTabsResult {
  ok: boolean
  runId?: string
  tabs?: TabInfo[]
  waitingOpen?: boolean
  needsLogin?: boolean
  cancelled?: boolean
  updatedAt?: number
  error?: string
}

export interface StartRunResult {
  ok: boolean
  runId?: string
  error?: string
}

export interface ScheduleRunParams {
  mode: RunMode
  autoDropOnConflict: boolean
  checkSeat?: boolean
  beep?: boolean
  tabScopeMode?: TabScopeMode
  selectedKklxdm?: string[]
  scheduledAt: number
}

export interface StopRunResult {
  ok: boolean
  error?: string
}

export interface ClearManualHoldResult {
  ok: boolean
  snapshot?: StatusSnapshot
  error?: string
}

export interface AppMetaInfo {
  version: string
  productName: string
  upstreamCredit: string
  licenses: {
    upstream: string
    template: string
  }
}

export interface UpdateInfo {
  available: boolean
  currentVersion: string
  version?: string
  releaseUrl?: string
  publishedAt?: string
  assetName?: string
}

export interface GrabberDesktopApi {
  exportFile(kind: 'profile' | 'logs', logs?: LogEntry[]): Promise<{ ok: boolean; error?: string }>
  importProfile(text: string, name: string): Promise<SaveSettingsResult>
  hasAutoLogin(scopeId: string): Promise<boolean>
  setAutoLogin(scopeId: string, input: { username: string; password: string } | null): Promise<{ ok: boolean; error?: string }>
  getSettings(): Promise<DesktopSettings>
  rendererReady(): Promise<void>
  saveSettings(settings: DesktopSettings): Promise<SaveSettingsResult>
  deleteProfile(base: string, name: string, active: string): Promise<SaveSettingsResult>
  connect(opts?: { forceLogin?: boolean }): Promise<ConnectResult>
  refreshTabs(opts?: RefreshTabsOptions): Promise<RefreshTabsResult>
  start(params: StartRunParams): Promise<StartRunResult>
  schedule(params: ScheduleRunParams): Promise<StartRunResult>
  stop(reason?: string): Promise<StopRunResult>
  clearSession(scopeId: string): Promise<{ ok: boolean; error?: string; snapshot?: StatusSnapshot }>
  clearManualHold(holdId: string): Promise<ClearManualHoldResult>
  getStatus(): Promise<StatusSnapshot>
  getAppMeta(): Promise<AppMetaInfo>
  checkForUpdate(): Promise<UpdateInfo>
  downloadUpdate(): Promise<{ ok: boolean; version?: string; error?: string }>
  onStatus(listener: (event: StatusEvent) => void): () => void
  onLog(listener: (entry: LogEntry) => void): () => void
}

export const IPC_CHANNELS = {
  HAS_AUTO_LOGIN: 'grabber:hasAutoLogin',
  SET_AUTO_LOGIN: 'grabber:setAutoLogin',
  GET_SETTINGS: 'grabber:getSettings',
  RENDERER_READY: 'grabber:rendererReady',
  SAVE_SETTINGS: 'grabber:saveSettings',
  DELETE_PROFILE: 'grabber:deleteProfile',
  IMPORT_PROFILE: 'grabber:importProfile',
  EXPORT_FILE: 'grabber:exportFile',
  CONNECT: 'grabber:connect',
  REFRESH_TABS: 'grabber:refreshTabs',
  START: 'grabber:start',
  SCHEDULE: 'grabber:schedule',
  STOP: 'grabber:stop',
  CLEAR_SESSION: 'grabber:clearSession',
  CLEAR_MANUAL_HOLD: 'grabber:clearManualHold',
  GET_STATUS: 'grabber:getStatus',
  GET_APP_META: 'grabber:getAppMeta',
  CHECK_UPDATE: 'grabber:checkUpdate',
  DOWNLOAD_UPDATE: 'grabber:downloadUpdate',
  EVENT_STATUS: 'grabber:event:status',
  EVENT_LOG: 'grabber:event:log',
} as const
