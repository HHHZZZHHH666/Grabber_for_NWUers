<!-- 桌面选课主界面从 preload 获取 shared/types 快照，向 TaskController 发送只读刷新和任务请求。
     分项进度由主进程提供，界面只展示计数，不自行切换服务端分项。 -->
<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NConfigProvider,
  NModal,
  NSpace,
  NTag,
  zhCN,
  dateZhCN,
} from 'naive-ui'
import type { GlobalThemeOverrides } from 'naive-ui'
import type {
  AppMetaInfo,
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  ManualHoldRecord,
  RunMode,
  ScheduleRunParams,
  StatusSnapshot,
  TabScopeMode,
  TargetRuleInput,
  UpdateInfo,
} from '../electron/shared/types'
import { getDesktopApi } from './services/desktop-client'
const TargetFormModal = defineAsyncComponent(() => import('./components/TargetFormModal.vue'))
const SettingsModal = defineAsyncComponent(() => import('./components/SettingsModal.vue'))
const LiveConfirmModal = defineAsyncComponent(() => import('./components/LiveConfirmModal.vue'))
import {
  clonePlain,
  formatAdvancedBadges,
  formatCourseLabel,
  formatTabCount,
  formatTeacherPreference,
  formatTime,
  getConnectionMeta,
  getPhaseMeta,
  getTargetStatusMeta,
  formatLogMessage,
  isValidHttpsUrl,
} from './utils/format'

const props = defineProps<{
  api?: GrabberDesktopApi
}>()

const themeOverrides: GlobalThemeOverrides = {
  common: {
    primaryColor: '#2563eb',
    primaryColorHover: '#1d4ed8',
    primaryColorPressed: '#1e40af',
    primaryColorSuppl: '#3b82f6',
    borderRadius: '6px',
  },
}

const DEFAULT_CLIENT_SETTINGS: DesktopSettings = {
  base: '',
  indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
  gnmkdm: 'N253512',
  accountScope: '',
  accountProfiles: [],
  tabScopeMode: 'auto',
  selectedKklxdm: [],
  targets: [],
  intervalSec: 2.5,
  checkSeat: true,
  minSeat: 1,
  beep: true,
  browserChannel: 'chrome',
  loginTimeoutMin: 5,
  waitOpenMin: 30,
  waitOpenRefreshSec: 5,
}

const EMPTY_SNAPSHOT: StatusSnapshot = {
  runId: null,
  busy: false,
  operation: 'none',
  mode: 'dry',
  autoDropOnConflict: false,
  phase: 'idle',
  phaseMessage: '',
  connection: 'disconnected',
  tabs: [],
  tabsDiscoveredAt: null,
  lastQueryAt: null,
  currentTabName: '',
  targetStatuses: {},
  pendingManualHold: [],
  manualHolds: [],
  manualHoldStorageError: '',
  unconfirmedWorkerExit: false,
  activeScope: {
    base: '',
    normalizedBase: '',
    accountScope: '',
    scopeId: '',
    confirmed: false,
    legacyDefaultExists: false,
  },
  allDoneNotified: false,
  lastError: '',
  logs: [],
}

let clientApi: GrabberDesktopApi | null = null
function resolveApi(): GrabberDesktopApi {
  if (props.api) return props.api
  if (!clientApi) clientApi = getDesktopApi()
  return clientApi
}

const settings = ref<DesktopSettings>(structuredClone(DEFAULT_CLIENT_SETTINGS))
const status = ref<StatusSnapshot>(structuredClone(EMPTY_SNAPSHOT))
const appMeta = ref<AppMetaInfo | null>(null)
const initialized = ref(false)
const updateInfo = ref<UpdateInfo | null>(null)
const updateBusy = ref(false)

// 每次打开默认模拟、冲突退课默认关闭，绝不从历史配置静默恢复正式提交或退课授权
const runMode = ref<RunMode>('dry')
const autoDropOnConflict = ref(false)

const visibleLogs = ref<LogEntry[]>([])
const logContainerRef = ref<HTMLDivElement | null>(null)
const noticeMessage = ref<{ type: 'info' | 'success' | 'warning' | 'error'; text: string } | null>(null)
const scheduledTime = ref('')
const pendingStartAction = ref<'now' | 'scheduled'>('now')

const showTargetModal = ref(false)
const editingRule = ref<TargetRuleInput | null>(null)
const showSettingsModal = ref(false)
watch(showSettingsModal, async (open) => {
  if (open && !appMeta.value) {
    appMeta.value = await resolveApi().getAppMeta().catch(() => null)
  }
})
const showProfiles = ref(false)
const showLoginSetup = ref(false)
const autoLoginEnabled = ref(false)
const loginAccount = ref('')
const loginPassword = ref('')
const loginError = ref('')
const loginSaving = ref(false)
const loginScopeId = ref('')

function resetLoginInputs() {
  loginAccount.value = ''
  loginPassword.value = ''
  loginError.value = ''
}

watch(() => status.value.activeScope.scopeId, async scopeId => {
  resetLoginInputs()
  showLoginSetup.value = false
  autoLoginEnabled.value = false
  if (!scopeId) return
  const enabled = await resolveApi().hasAutoLogin(scopeId).catch(() => false)
  if (scopeId === status.value.activeScope.scopeId) autoLoginEnabled.value = enabled
})

function openLoginSetup() {
  resetLoginInputs()
  loginScopeId.value = status.value.activeScope.scopeId
  showProfiles.value = false
  showLoginSetup.value = true
}

async function updateAutoLogin(enable: boolean) {
  if (isBusy.value || loginSaving.value || loginScopeId.value !== status.value.activeScope.scopeId) return
  loginSaving.value = true
  loginError.value = ''
  try {
    const input = enable ? { username: loginAccount.value.trim(), password: loginPassword.value } : null
    loginPassword.value = ''
    const result = await resolveApi().setAutoLogin(loginScopeId.value, input)
    if (!result.ok) {
      loginError.value = result.error || '无法更新自动登录'
      return
    }
    autoLoginEnabled.value = enable
    showLoginSetup.value = false
    resetLoginInputs()
    runMode.value = 'dry'
    autoDropOnConflict.value = false
    setNotice('success', enable ? '已启用自动登录，下次启动时自动连接当前档案。' : '已关闭自动登录，清除了该档案的账号、密码和会话。')
  } catch {
    loginError.value = '无法保存，请检查当前档案后重试。'
  } finally {
    loginSaving.value = false
  }
}
const newProfile = ref('')
const profileError = ref('')
const profileBusy = ref(false)
const pendingDeletion = ref<{ base: string; name: string; active: string } | null>(null)
const showLiveConfirm = ref(false)
const clearingScope = ref<StatusSnapshot['activeScope'] | null>(null)
const clearingSession = ref(false)
const quickAccountInput = ref('')
const releasingHold = ref<ManualHoldRecord | null>(null)

let unsubStatus: (() => void) | null = null
let unsubLog: (() => void) | null = null

const isBusy = computed(() => status.value.busy)
const isStopping = computed(() => status.value.phase === 'stopping')
// 只读刷新不占用目标编辑和启动入口，清理期间仍保留全局锁。
const refreshing = computed(() => isBusy.value && status.value.operation === 'refreshTabs' &&
  !isStopping.value && !status.value.unconfirmedWorkerExit)
const taskLocked = computed(() => isBusy.value && !refreshing.value)
const refreshPending = ref(false)
const refreshLabel = computed(() => {
  const progress = status.value.refreshProgress
  if (!progress) return '正在获取分项列表…'
  const current = status.value.tabs.find(tab => tab.key === progress.activeKey)
  return `更新教学班数量 ${progress.completed}/${progress.total}${current ? ' · ' + current.name : ''}`
})
const connectionMeta = computed(() => getConnectionMeta(status.value.connection))
const phaseMeta = computed(() => getPhaseMeta(status.value.phase))

const hasValidBase = computed(() => {
  const b = settings.value.base.trim()
  if (!b) return false
  return isValidHttpsUrl(b) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(b)
})

const hasConfirmedAccount = computed(() => {
  const acct = settings.value.accountScope.trim()
  return Boolean(acct && acct.toLowerCase() !== 'default')
})

const tabsCacheStale = computed(() => {
  const at = status.value.tabsDiscoveredAt
  if (!at || status.value.tabs.length === 0) return false
  return Date.now() - at > 30 * 60 * 1000
})

const startBlockReason = computed(() => {
  if (status.value.unconfirmedWorkerExit) {
    return '上一轮任务进程尚未确认退出，请先点击「重试停止清理」或等待原进程退出'
  }
  if (taskLocked.value) return '任务正在运行中'
  if (!hasValidBase.value) return '请先在设置中填写有效的教务系统 HTTPS 地址'
  if (!hasConfirmedAccount.value) return '请先确认或选择当前本地账号档案'
  if (runMode.value === 'live' && status.value.manualHoldStorageError) {
    return '当前档案的待核对记录文件损坏或不可读，已阻止正式选课（仍允许只读核对），请按恢复提示处理'
  }
  if (settings.value.tabScopeMode === 'specified' && settings.value.selectedKklxdm.length === 0) {
    return '指定分项模式下请至少勾选 1 个分项，或切回「自动发现全部」'
  }
  if (runMode.value === 'live' && settings.value.targets.length === 0) {
    return '正式选课模式请至少添加 1 门目标课程'
  }
  return ''
})

const canStart = computed(() => !startBlockReason.value)

const primaryStartLabel = computed(() => {
  if (isBusy.value && status.value.phase === 'scheduled') {
    return status.value.mode === 'live' ? '已安排正式选课…' : '已安排模拟运行…'
  }
  if (isBusy.value && status.value.operation === 'run') {
    return status.value.mode === 'live' ? '正式选课运行中…' : '模拟运行中…'
  }
  return runMode.value === 'live' ? '开始正式选课' : '开始模拟'
})

const connectBtnLabel = computed(() => {
  if (status.value.operation === 'connect') return '登录中…'
  if (status.value.operation === 'refreshTabs' || refreshPending.value) return '刷新中…'
  if (status.value.connection === 'authenticated') return '刷新分项'
  if (status.value.connection === 'waiting_open') return '刷新分项'
  return autoLoginEnabled.value ? '自动登录' : '使用浏览器登录'
})

const liveQuerySummary = computed(() => {
  const parts: string[] = []
  parts.push(`上次查询：${formatTime(status.value.lastQueryAt)}`)
  if (status.value.currentTabName) {
    parts.push(`当前分项：${status.value.currentTabName}`)
  } else if (status.value.phaseMessage) {
    parts.push(status.value.phaseMessage)
  }
  return parts.join(' · ')
})

function setNotice(type: 'info' | 'success' | 'warning' | 'error', text: string) {
  noticeMessage.value = { type, text }
}

async function checkUpdate(showCurrent = false) {
  updateBusy.value = true
  try {
    const info = await resolveApi().checkForUpdate()
    updateInfo.value = info
    if (info.available) setNotice('info', `发现新版本 v${info.version}，可下载并安装。`)
    else if (showCurrent) setNotice('success', '当前已经是最新版本。')
  } catch {
    if (showCurrent) setNotice('error', '检查更新失败，请稍后重试。')
  } finally {
    updateBusy.value = false
  }
}

async function installUpdate() {
  updateBusy.value = true
  try {
    const result = await resolveApi().downloadUpdate()
    if (result.ok) setNotice('success', `v${result.version} 安装包已校验并打开，请按安装向导完成更新。`)
    else setNotice('error', result.error || '更新失败，请稍后重试。')
  } catch {
    setNotice('error', '更新失败，请稍后重试。')
  } finally {
    updateBusy.value = false
  }
}

function appendLog(entry: LogEntry) {
  visibleLogs.value.push({ ...entry, msg: formatLogMessage(entry.msg) })
  if (visibleLogs.value.length > 500) {
    visibleLogs.value.splice(0, visibleLogs.value.length - 500)
  }
  nextTick(() => {
    const el = logContainerRef.value
    if (el) {
      el.scrollTop = el.scrollHeight
    }
  })
}

async function persistSettings(next: DesktopSettings, silent = false) {
  const api = resolveApi()
  const plain = clonePlain(next)
  try {
    const res = await api.saveSettings(plain)
    if (!res || !res.ok) {
      setNotice('error', res?.error || '保存配置失败')
      return false
    }
    settings.value = res.settings ? clonePlain(res.settings) : plain
    if (!silent) {
      setNotice('success', '设置已自动保存')
    }
    return true
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    setNotice('error', `保存配置失败：${msg}`)
    return false
  }
}

async function handleTabScopeChange(mode: TabScopeMode) {
  if (isBusy.value) return
  const next = clonePlain(settings.value)
  next.tabScopeMode = mode
  await persistSettings(next, true)
}

async function handleToggleKklxdm(code: string, checked: boolean) {
  if (isBusy.value) return
  const next = clonePlain(settings.value)
  const set = new Set(next.selectedKklxdm)
  if (checked) set.add(code)
  else set.delete(code)
  next.selectedKklxdm = Array.from(set)
  await persistSettings(next, true)
}

async function handleCheckSeatToggle(checked: boolean) {
  if (isBusy.value) return
  const next = clonePlain(settings.value)
  next.checkSeat = checked
  await persistSettings(next, true)
}

async function handleBeepToggle(checked: boolean) {
  if (isBusy.value) return
  const next = clonePlain(settings.value)
  next.beep = checked
  await persistSettings(next, true)
}

function openAddTarget() {
  if (taskLocked.value) return
  editingRule.value = null
  showTargetModal.value = true
}

function openEditTarget(rule: TargetRuleInput) {
  if (taskLocked.value) return
  editingRule.value = clonePlain(rule)
  showTargetModal.value = true
}

async function handleSaveTarget(rule: TargetRuleInput) {
  const next = clonePlain(settings.value)
  const idx = next.targets.findIndex((t) => t.id === rule.id)
  if (idx >= 0) {
    next.targets[idx] = clonePlain(rule)
  } else {
    next.targets.push(clonePlain(rule))
  }
  if (rule.group) {
    for (const target of next.targets) {
      if (target.group === rule.group) target.limit = rule.limit
    }
  }
  await persistSettings(next, false)
}

async function handleDeleteTarget(rule: TargetRuleInput) {
  if (taskLocked.value) return
  const next = clonePlain(settings.value)
  next.targets = next.targets.filter((t) => t.id !== rule.id)
  const ok = await persistSettings(next, true)
  if (!ok) return
  setNotice('info', `已删除目标课程「${formatCourseLabel(rule).primary}」`)
}

const importFile = ref<HTMLInputElement>()
const importing = ref<{ text: string; count: number; site: string } | null>(null)
const exporting = ref(false)

async function exportData(kind: 'logs' | 'profile') {
  exporting.value = true
  profileError.value = ''
  try {
    const result = await resolveApi().exportFile(kind, kind === 'logs' ? clonePlain(visibleLogs.value) : undefined)
    if (result.ok) {
      if (kind === 'profile') showProfiles.value = false
      setNotice('success', kind === 'profile' ? '档案已导出，请妥善保管。' : '已导出脱敏摘要。请先检查 TXT 文件，再手动附到 GitHub Issue。')
    } else if (result.error) {
      if (kind === 'profile') profileError.value = result.error
      else setNotice('error', result.error)
    }
  } catch {
    if (kind === 'profile') profileError.value = '导出失败，请重试。'
    else setNotice('error', '日志导出失败，请重试。')
  } finally {
    exporting.value = false
  }
}

async function previewProfile() {
  const file = importFile.value?.files?.[0]
  if (!file || !importFile.value) return
  importFile.value.value = ''
  profileError.value = ''
  profileBusy.value = true
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error()
    const text = await file.text()
    const raw = JSON.parse(text)
    if (raw?.format !== 'grabber-profile' || raw.version !== 1 || typeof raw.name !== 'string' ||
        typeof raw.site !== 'string' || !Array.isArray(raw.targets)) throw new Error()
    importing.value = { text, count: raw.targets.length, site: raw.site }
    newProfile.value = raw.name.slice(0, 64)
  } catch {
    profileError.value = '请选择本软件导出的 JSON 档案（最多 2 MiB）。'
  } finally {
    profileBusy.value = false
  }
}

async function importData() {
  if (!importing.value || isBusy.value || profileBusy.value) return
  profileBusy.value = true
  try {
    const result = await resolveApi().importProfile(importing.value.text, newProfile.value.trim())
    if (!result.ok || !result.settings) {
      profileError.value = result.error || '导入失败'
      return
    }
    settings.value = clonePlain(result.settings)
    visibleLogs.value = []
    runMode.value = 'dry'
    autoDropOnConflict.value = false
    quickAccountInput.value = ''
    importing.value = null
    showProfiles.value = false
    setNotice('success', '已导入并切换到新档案。请核对课程和已选课表，再模拟运行。')
  } catch {
    profileError.value = '导入失败，请核对档案。'
  } finally {
    profileBusy.value = false
  }
}

function openProfiles() {
  importing.value = null
  newProfile.value = ''
  profileError.value = ''
  pendingDeletion.value = null
  showProfiles.value = true
}

async function selectProfile(name: string, create = false) {
  if (profileBusy.value || isBusy.value) return
  const trimmed = name.trim()
  if (!trimmed) return
  if (create && settings.value.accountProfiles.some(item => item.toLowerCase() === trimmed.toLowerCase())) {
    profileError.value = '档案已存在，请直接选择使用。'
    return
  }
  profileBusy.value = true
  try {
    if (await handleSwitchAccount(trimmed)) showProfiles.value = false
    else profileError.value = noticeMessage.value?.text || '切换档案失败'
  } finally {
    profileBusy.value = false
  }
}

async function confirmDeleteProfile() {
  const pending = pendingDeletion.value
  if (!pending || isBusy.value || profileBusy.value) return
  profileBusy.value = true
  profileError.value = ''
  try {
    const result = await resolveApi().deleteProfile(pending.base, pending.name, pending.active)
    if (!result.ok || !result.settings) {
      profileError.value = result.error || '删除失败'
      return
    }
    settings.value = clonePlain(result.settings)
    if (result.scopeChanged) {
      quickAccountInput.value = ''
      visibleLogs.value = []
      runMode.value = 'dry'
      autoDropOnConflict.value = false
    }
    pendingDeletion.value = null
    setNotice('success', '已删除本地档案「' + pending.name + '」')
  } catch {
    profileError.value = '无法确认删除结果，请重新打开程序核对。'
  } finally {
    profileBusy.value = false
  }
}

async function handleSwitchAccount(nextAccount: string) {
  if (isBusy.value) return
  const trimmed = nextAccount.trim()
  if (!trimmed) return
  const next = clonePlain(settings.value)
  next.accountScope = trimmed
  const ok = await persistSettings(next, true)
  if (ok) {
    quickAccountInput.value = ''
    visibleLogs.value = []
    runMode.value = 'dry'
    autoDropOnConflict.value = false
    setNotice('info', `已切换至本地账号档案「${trimmed}」，请重新验证登录并确保浏览器账号一致`)
  }
  return ok
}

async function handleQuickAccountConfirm() {
  const trimmed = quickAccountInput.value.trim()
  if (!trimmed) {
    setNotice('warning', '请输入本地账号档案代号（例如 账号A 或 stu_a，不可为 default）')
    return
  }
  await handleSwitchAccount(trimmed)
}

async function handleSaveSettings(payload: { settings: DesktopSettings; autoDropOnConflict: boolean }) {
  autoDropOnConflict.value = payload.autoDropOnConflict
  await persistSettings(payload.settings, false)
}

async function confirmClearSession() {
  const scope = clearingScope.value
  if (!scope || clearingSession.value || isBusy.value) return
  clearingSession.value = true
  try {
    const result = await resolveApi().clearSession(scope.scopeId)
    if (result.snapshot) {
      status.value = result.snapshot
      runMode.value = 'dry'
      autoDropOnConflict.value = false
    }
    if (result.ok) setNotice('success', '已清除当前档案的本地登录状态，下次使用时请重新登录。')
    else setNotice('error', result.error || '登录状态清理失败')
  } catch {
    setNotice('error', '无法确认清理结果，请检查当前档案后重试。')
  } finally {
    clearingSession.value = false
    clearingScope.value = null
  }
}

// 全量与单项共用刷新入口。IPC 快照到达前先锁住按钮，不允许重复发起。
async function handleConnectOrRefresh(forceLogin = false, tabKey?: string) {
  if (isBusy.value || refreshPending.value) return
  if (!hasValidBase.value) {
    showSettingsModal.value = true
    setNotice('warning', '请先填写 NWU 教务系统 HTTPS 地址')
    return
  }
  if (!hasConfirmedAccount.value) {
    setNotice('warning', '请先确认或选择当前本地账号档案后再登录或刷新')
    return
  }
  noticeMessage.value = null
  const api = resolveApi()
  if (forceLogin || status.value.connection === 'disconnected' || status.value.connection === 'expired') {
    const res = await api.connect({ forceLogin })
    if (!res.ok && !res.cancelled) {
      setNotice('error', res.error || res.message || '浏览器登录未完成')
    } else if (res.waitingOpen) {
      setNotice('warning', '登录成功，当前等待选课开放；可提前录入目标或点击停止')
    } else if (res.authenticated) {
      setNotice('success', res.message || '会话已验证，登录成功')
    }
  } else {
    refreshPending.value = true
    try {
      const res = await api.refreshTabs({ allowLogin: false, tabKey })
      if (res.cancelled) return
      if (res.needsLogin) {
        setNotice('warning', '当前会话已失效，请重新登录')
      } else if (!res.ok) {
        setNotice('error', res.error || '刷新分项失败')
      } else if (res.waitingOpen) {
        setNotice('info', '已登录，当前等待选课开放')
      } else {
        const results = (res.tabs || []).filter(tab => !tabKey || tab.key === tabKey)
        const failed = results.filter(tab => tab.status === 'failed')
        if (failed.length) setNotice('warning', `${failed.map(tab => tab.name).join('、')}查询失败，可单独重试`)
        else setNotice('success', tabKey ? `${results[0]?.name || '该分项'}已更新` : `分项已更新，共发现 ${results.length} 个分项`)
      }
    } catch {
      setNotice('error', '刷新分项失败，请稍后重试')
    } finally {
      refreshPending.value = false
    }
  }
}

async function executeStart() {
  showLiveConfirm.value = false
  noticeMessage.value = null
  const api = resolveApi()
  const params = clonePlain({
    mode: runMode.value,
    autoDropOnConflict: runMode.value === 'live' ? autoDropOnConflict.value : false,
    checkSeat: settings.value.checkSeat,
    beep: settings.value.beep,
    tabScopeMode: settings.value.tabScopeMode,
    selectedKklxdm: settings.value.selectedKklxdm,
  })
  const res = pendingStartAction.value === 'scheduled'
    ? await api.schedule({
      ...params,
      scheduledAt: new Date(scheduledTime.value).getTime(),
    } as ScheduleRunParams)
    : await api.start(params)
  if (!res.ok) {
    setNotice('error', res.error || '启动失败')
  } else if (pendingStartAction.value === 'scheduled') {
    setNotice('success', '定时任务已设置，程序会在指定时间自动开始。')
  }
  pendingStartAction.value = 'now'
}

function handleStartClick() {
  pendingStartAction.value = 'now'
  if (!canStart.value) {
    if (startBlockReason.value) setNotice('warning', startBlockReason.value)
    return
  }
  if (runMode.value === 'live') {
    showLiveConfirm.value = true
    return
  }
  void executeStart()
}

function handleScheduleClick() {
  if (!canStart.value) {
    if (startBlockReason.value) setNotice('warning', startBlockReason.value)
    return
  }
  const timestamp = new Date(scheduledTime.value).getTime()
  if (!scheduledTime.value || !Number.isFinite(timestamp) || timestamp <= Date.now()) {
    setNotice('warning', '请选择一个晚于当前时间的定时开始时间')
    return
  }
  pendingStartAction.value = 'scheduled'
  if (runMode.value === 'live') {
    showLiveConfirm.value = true
    return
  }
  void executeStart()
}

const displayManualHolds = computed<ManualHoldRecord[]>(() => {
  if (Array.isArray(status.value.manualHolds) && status.value.manualHolds.length > 0) {
    return status.value.manualHolds
  }
  return (status.value.pendingManualHold || []).map((k) => ({
    holdId: k,
    kch_id: '',
    kch: k,
    kcmc: '',
    status: 'manual_hold',
    reason: '存在未确认的选/退课操作，请登录教务系统核对课表',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }))
})

function openReleaseHoldModal(hold: ManualHoldRecord) {
  if (isBusy.value) return
  releasingHold.value = hold
}

async function confirmReleaseHold() {
  const hold = releasingHold.value
  if (!hold) return
  try {
    const api = resolveApi()
    const res = await api.clearManualHold(hold.holdId)
    if (!res.ok) {
      setNotice('error', res.error || '解除待核对失败')
      return
    }
    if (res.snapshot) {
      status.value = res.snapshot
    }
    releasingHold.value = null
    // 解除后恢复模拟模式，绝不自动开启正式任务
    runMode.value = 'dry'
    autoDropOnConflict.value = false
    setNotice(
      'info',
      `已解除「${hold.kcmc || hold.kch || hold.holdId}」的待核对暂停。系统不会自动开启正式选课，如需继续请手动切换并确认启动。`
    )
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    setNotice('error', `解除待核对异常：${msg}`)
  }
}

async function handleStopClick() {
  const api = resolveApi()
  const res = await api.stop('用户点击停止')
  if (!res.ok) {
    setNotice('error', res.error || '停止失败')
  }
}

function handleClearLogs() {
  visibleLogs.value = []
}

function handleModeChange(mode: RunMode) {
  if (taskLocked.value) return
  runMode.value = mode
  if (mode === 'dry') {
    autoDropOnConflict.value = false
  }
}

function getRuleStatus(rule: TargetRuleInput) {
  return (
    status.value.targetStatuses[rule.id] ||
    (rule.kch ? status.value.targetStatuses[rule.kch] : undefined)
  )
}

watch(
  () => status.value.mode,
  (m) => {
    if (status.value.busy) {
      runMode.value = m
    }
  }
)

onMounted(async () => {
  try {
    const api = resolveApi()
    const [loadedSettings, snap] = await Promise.all([
      api.getSettings(),
      api.getStatus(),
    ])
    settings.value = loadedSettings
    status.value = snap
    visibleLogs.value = Array.isArray(snap.logs)
      ? snap.logs.slice(-500).map((entry) => ({ ...entry, msg: formatLogMessage(entry.msg) }))
      : []
    if (snap.scheduledAt) {
      const d = new Date(snap.scheduledAt)
      const pad = (n: number) => String(n).padStart(2, '0')
      scheduledTime.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
    }
    if (snap.busy) {
      runMode.value = snap.mode
      autoDropOnConflict.value = snap.autoDropOnConflict
    }

    unsubStatus = api.onStatus((evt) => {
      status.value = evt.snapshot
      if (evt.type === 'scope_changed') {
        visibleLogs.value = []
        runMode.value = 'dry'
        autoDropOnConflict.value = false
      }
    })
    unsubLog = api.onLog((entry) => {
      appendLog(entry)
    })
    initialized.value = true
    await nextTick()
    await api.rendererReady()
    void checkUpdate()
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    setNotice('error', `初始化桌面接口失败：${msg}`)
  }
})

onUnmounted(() => {
  if (unsubStatus) unsubStatus()
  if (unsubLog) unsubLog()
})
</script>

<template>
  <NConfigProvider :locale="zhCN" :date-locale="dateZhCN" :theme-overrides="themeOverrides">
    <div v-if="!initialized" role="status" style="padding: 24px; color: #475569">
      {{ noticeMessage?.text || '正在恢复档案…' }}
    </div>
    <div v-else class="app-root">
      <!-- 顶部栏 -->
      <header class="top-bar">
        <div class="brand">
          <h1 class="brand-title">Grabber_for_NWUers</h1>
          <span class="brand-sub">NWU 本地选课助手</span>
        </div>

        <div class="top-actions">
          <div class="account-switcher">
            <NTag
              :type="hasConfirmedAccount ? 'info' : 'warning'"
              :bordered="false"
              size="medium"
              data-testid="account-scope-badge"
            >
              档案：{{ hasConfirmedAccount ? settings.accountScope : '未确认' }}
            </NTag>
            <select
              v-if="settings.accountProfiles.length > 1"
              class="account-select"
              aria-label="切换本地账号档案"
              data-testid="account-scope-select"
              :value="settings.accountScope"
              :disabled="isBusy"
              @change="handleSwitchAccount(($event.target as HTMLSelectElement).value)"
            >
              <option v-if="!hasConfirmedAccount" value="">选择档案…</option>
              <option v-for="prof in settings.accountProfiles" :key="prof" :value="prof">
                {{ prof }}
              </option>
            </select>
            <NButton
              size="small" secondary data-testid="profiles-btn"
              :disabled="isBusy || isStopping || !!status.unconfirmedWorkerExit"
              @click="openProfiles"
            >档案管理</NButton>
          </div>
          <NButton
            v-if="updateInfo?.available"
            size="small"
            type="primary"
            data-testid="update-btn"
            :loading="updateBusy"
            :disabled="isBusy"
            @click="installUpdate"
          >更新到 v{{ updateInfo.version }}</NButton>
          <NButton v-else size="small" quaternary :loading="updateBusy" data-testid="check-update-btn" @click="checkUpdate(true)">检查更新</NButton>

          <NTag
            :type="connectionMeta.type"
            :bordered="false"
            size="medium"
            data-testid="connection-badge"
          >
            <span aria-hidden="true">{{ connectionMeta.icon }}</span>
            {{ connectionMeta.label }}
          </NTag>

          <NButton
            size="small"
            type="primary"
            secondary
            :disabled="isBusy || refreshPending"
            data-testid="connect-refresh-btn"
            @click="handleConnectOrRefresh(false)"
          >
            {{ connectBtnLabel }}
          </NButton>

          <NButton
            v-if="status.connection === 'authenticated' || status.connection === 'waiting_open'"
            size="small"
            quaternary
            :disabled="isBusy"
            @click="handleConnectOrRefresh(true)"
          >
            重新登录
          </NButton>

          <NButton
            size="small"
            quaternary
            data-testid="clear-session-btn"
            :disabled="isBusy || isStopping || !status.activeScope.confirmed || !!status.unconfirmedWorkerExit || clearingSession"
            @click="clearingScope = status.activeScope"
          >
            清除登录
          </NButton>
          <NButton size="small" data-testid="settings-btn" @click="showSettingsModal = true">
            设置
          </NButton>
        </div>
      </header>

      <main class="main-body">
        <!-- 关键状态提示区 -->
        <div class="alerts-stack">
          <NAlert
            v-if="!hasValidBase"
            type="warning"
            :bordered="false"
            data-testid="missing-base-alert"
          >
            <div class="inline-alert">
              <span>首次使用请先在「设置」中填写 NWU 教务系统 HTTPS 地址。</span>
              <NButton size="tiny" type="primary" @click="showSettingsModal = true">去设置</NButton>
            </div>
          </NAlert>

          <NAlert
            v-if="!hasConfirmedAccount"
            type="warning"
            :bordered="false"
            data-testid="unconfirmed-account-alert"
          >
            <div class="inline-alert inline-alert-wrap">
              <span>
                请确认当前本地账号档案，并确保浏览器登录账号与所选档案一致。
                <template v-if="status.activeScope?.legacyDefaultExists">
                  检测到旧默认目录数据，已原样保留不自动归属新账号。
                </template>
              </span>
              <div class="quick-account-box">
                <input
                  v-model="quickAccountInput"
                  type="text"
                  class="quick-account-input"
                  placeholder="输入档案名（如 stu_a）"
                  aria-label="输入本地账号档案名称"
                  data-testid="quick-account-input"
                  :disabled="isBusy"
                  @keydown.enter.prevent="handleQuickAccountConfirm"
                />
                <NButton
                  size="tiny"
                  type="primary"
                  :disabled="isBusy"
                  data-testid="quick-account-confirm"
                  @click="handleQuickAccountConfirm"
                >
                  确认档案
                </NButton>
              </div>
            </div>
          </NAlert>

          <NAlert
            v-if="status.manualHoldStorageError"
            type="error"
            :bordered="false"
            role="alert"
            data-testid="manual-hold-corrupted-alert"
          >
            {{ status.manualHoldStorageError }}
          </NAlert>

          <NAlert
            v-if="displayManualHolds.length > 0"
            type="error"
            :bordered="false"
            role="alert"
            data-testid="manual-hold-alert"
          >
            <div class="hold-alert-body">
              <div>
                存在待人工核对课程（{{ displayManualHolds.map((h) => h.kcmc || h.kch || h.holdId).join('、') }}）：请求可能已发出或已发生退课重选未确认，已持续暂停正式提交。请登录教务系统人工核对课表后再逐项解除。
              </div>
              <div class="hold-item-list">
                <div
                  v-for="hold in displayManualHolds"
                  :key="hold.holdId"
                  class="hold-item-row"
                  :data-testid="`manual-hold-item-${hold.holdId}`"
                >
                  <span class="hold-item-text">
                    <strong>{{ hold.kcmc || hold.kch || hold.holdId }}</strong>
                    <span v-if="hold.kch && hold.kcmc">（{{ hold.kch }}）</span>
                    ：{{ hold.reason }}
                  </span>
                  <NButton
                    size="tiny"
                    type="error"
                    secondary
                    :disabled="isBusy"
                    :data-testid="`release-hold-btn-${hold.holdId}`"
                    @click="openReleaseHoldModal(hold)"
                  >
                    人工核对并解除…
                  </NButton>
                </div>
              </div>
            </div>
          </NAlert>

          <NAlert
            v-if="status.allDoneNotified"
            type="success"
            :bordered="false"
            role="status"
            data-testid="all-done-alert"
          >
            目标已完成，监控仍在运行（如需结束请点击「停止」）。
          </NAlert>

          <NAlert
            v-if="status.connection === 'waiting_open'"
            type="warning"
            :bordered="false"
            role="status"
          >
            已登录成功，当前处于等待开放状态。你可以提前录入目标课程，或随时点击「停止」取消等待。
          </NAlert>

          <NAlert
            v-if="tabsCacheStale"
            type="info"
            :bordered="false"
          >
            分项发现缓存时间较久，建议点击上方「刷新分项」重新发现最新分项。
          </NAlert>

          <NAlert
            v-if="noticeMessage"
            :type="noticeMessage.type"
            :bordered="false"
            closable
            role="status"
            @close="noticeMessage = null"
          >
            {{ noticeMessage.text }}
          </NAlert>
        </div>

        <!-- 分项范围栏 -->
        <section class="panel tab-panel" aria-labelledby="tabs-heading">
          <div class="tab-bar-top">
            <h2 id="tabs-heading" class="section-title">分项</h2>

            <div class="radio-group" role="radiogroup" aria-label="分项范围模式">
              <label class="radio-item">
                <input
                  type="radio"
                  name="tabScopeMode"
                  value="auto"
                  :checked="settings.tabScopeMode === 'auto'"
                  :disabled="isBusy"
                  @change="handleTabScopeChange('auto')"
                />
                <span>自动发现全部</span>
              </label>

              <label class="radio-item">
                <input
                  type="radio"
                  name="tabScopeMode"
                  value="specified"
                  :checked="settings.tabScopeMode === 'specified'"
                  :disabled="isBusy"
                  @change="handleTabScopeChange('specified')"
                />
                <span>指定分项</span>
              </label>
            </div>

            <span v-if="refreshing || refreshPending" class="tab-progress" role="status" data-testid="refresh-progress">{{ refreshLabel }}</span>
            <span class="tab-count-note">数字为教学班记录数，并非剩余名额</span>
          </div>

          <div class="tab-chips" data-testid="tab-list">
            <template v-if="status.tabs.length > 0">
              <div
                v-for="tab in status.tabs"
                :key="tab.key || tab.kklxdm"
                class="tab-chip"
                :class="{
                  'tab-chip-selected':
                    settings.tabScopeMode === 'auto' ||
                    settings.selectedKklxdm.includes(tab.kklxdm),
                  'tab-chip-failed': tab.status === 'failed',
                }"
              >
                <label class="tab-details">
                  <input
                    v-if="settings.tabScopeMode === 'specified'"
                    type="checkbox"
                    :checked="settings.selectedKklxdm.includes(tab.kklxdm)"
                    :disabled="isBusy"
                    @change="handleToggleKklxdm(tab.kklxdm, ($event.target as HTMLInputElement).checked)"
                  />
                  <span class="tab-chip-name">{{ tab.name }}</span>
                  <span class="tab-chip-code">({{ tab.kklxdm }})</span>
                  <span class="tab-chip-count" :title="tab.count !== null ? '上次成功查询 ' + new Date(tab.updatedAt).toLocaleString('zh-CN') : undefined">
                    {{ tab.cached ? tab.count + ' 条' : formatTabCount(tab) }}
                    <small v-if="tab.cached" class="tab-history">上次 {{ formatTime(tab.updatedAt) }}</small>
                    <small v-if="tab.cached && tab.status === 'failed'">查询失败</small>
                  </span>
                </label>
                <!-- 独立于勾选标签，点击刷新不能改变指定分项范围。 -->
                <button type="button" class="refresh-one" :data-testid="'refresh-tab-' + tab.kklxdm"
                  :title="'只刷新' + tab.name" :aria-label="'只刷新' + tab.name"
                  :disabled="isBusy || refreshPending || status.connection !== 'authenticated'"
                  @click="handleConnectOrRefresh(false, tab.key)">
                  <span aria-hidden="true" :class="{ 'refresh-active': status.refreshProgress?.activeKey === tab.key }">↻</span>
                </button>
              </div>
            </template>
            <div v-else class="tab-empty-hint">
              尚未发现分项（未查询显示“—”）。点击上方「{{ connectBtnLabel }}」获取真实开放类别；自动发现模式下无需手填类别代码。
            </div>
          </div>

          <div
            v-if="settings.tabScopeMode === 'specified' && settings.selectedKklxdm.length === 0"
            class="inline-warn"
            role="alert"
            data-testid="specified-empty-warn"
          >
            指定分项模式下至少需勾选 1 个分项，否则将阻止启动（避免空选择触发全部分项）。
          </div>
        </section>

        <!-- 目标课程表格 -->
        <section class="panel targets-panel" aria-labelledby="targets-heading">
          <div class="panel-header">
            <div class="panel-header-left">
              <h2 id="targets-heading" class="section-title">目标课程</h2>
              <span class="count-pill">{{ settings.targets.length }} 条</span>
            </div>
            <NButton
              size="small"
              type="primary"
              secondary
              :disabled="taskLocked"
              data-testid="add-target-btn"
              @click="openAddTarget"
            >
              + 添加课程
            </NButton>
          </div>

          <div
            class="table-wrapper"
            tabindex="0"
            role="region"
            aria-labelledby="targets-heading"
          >
            <table class="targets-table">
              <caption class="visually-hidden">目标课程监控列表</caption>
              <thead>
                <tr>
                  <th scope="col">课程名称 / 课程号</th>
                  <th scope="col">教师偏好</th>
                  <th scope="col">时间与条件</th>
                  <th scope="col">当前状态</th>
                  <th scope="col" class="col-actions">操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-if="settings.targets.length === 0">
                  <td colspan="5" class="empty-table-cell" data-testid="empty-targets-row">
                    暂无目标课程。点击右上角「+ 添加课程」提前录入；未添加目标时禁用正式选课，但仍可先登录或执行模拟连通性检查。
                  </td>
                </tr>
                <tr
                  v-for="rule in settings.targets"
                  :key="rule.id"
                  :data-testid="`target-row-${rule.id}`"
                >
                  <td>
                    <div class="course-primary">{{ formatCourseLabel(rule).primary }}</div>
                    <div v-if="rule.group" class="course-secondary">{{ rule.group }} · 限 {{ rule.limit }} 门 · 优先级 {{ rule.priority }}</div>
                    <div class="course-secondary">{{ formatCourseLabel(rule).secondary }}</div>
                  </td>
                  <td>{{ formatTeacherPreference(rule.teacher) }}</td>
                  <td>
                    <div>{{ rule.sksj || '不限' }}</div>
                    <div v-if="formatAdvancedBadges(rule).length" class="adv-badges">
                      <span
                        v-for="badge in formatAdvancedBadges(rule)"
                        :key="badge"
                        class="adv-badge"
                      >
                        {{ badge }}
                      </span>
                    </div>
                  </td>
                  <td>
                    <div class="status-cell">
                      <NTag
                        :type="getTargetStatusMeta(getRuleStatus(rule)?.status).type"
                        :bordered="false"
                        size="small"
                      >
                        <span aria-hidden="true">{{ getTargetStatusMeta(getRuleStatus(rule)?.status).icon }}</span>
                        {{ getTargetStatusMeta(getRuleStatus(rule)?.status).label }}
                      </NTag>
                      <div v-if="getRuleStatus(rule)?.summary" class="status-summary">
                        {{ getRuleStatus(rule)?.summary }}
                      </div>
                      <div
                        v-if="getRuleStatus(rule)?.candidates?.length"
                        class="status-candidates"
                      >
                        候选：{{ getRuleStatus(rule)?.candidates?.slice(0, 2).join('；') }}
                      </div>
                    </div>
                  </td>
                  <td class="col-actions">
                    <div class="row-actions">
                      <NButton
                        size="tiny"
                        quaternary
                        type="primary"
                        :disabled="taskLocked"
                        :aria-label="`编辑 ${formatCourseLabel(rule).primary}`"
                        @click="openEditTarget(rule)"
                      >
                        编辑
                      </NButton>
                      <NButton
                        size="tiny"
                        quaternary
                        type="error"
                        :disabled="taskLocked"
                        :aria-label="`删除 ${formatCourseLabel(rule).primary}`"
                        @click="handleDeleteTarget(rule)"
                      >
                        删除
                      </NButton>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- 运行模式与主控条（始终可见，125% 缩放亦可直接点到停止） -->
        <section class="panel control-panel" aria-label="运行控制">
          <div class="control-row-top">
            <div class="control-group">
              <span class="control-label">运行模式</span>
              <div class="radio-group" role="radiogroup" aria-label="运行模式">
                <label class="radio-item">
                  <input
                    type="radio"
                    name="runMode"
                    value="dry"
                    :checked="runMode === 'dry'"
                    :disabled="taskLocked"
                    data-testid="mode-dry"
                    @change="handleModeChange('dry')"
                  />
                  <span>模拟运行（零提交）</span>
                </label>
                <label class="radio-item" :class="{ 'live-radio-active': runMode === 'live' }">
                  <input
                    type="radio"
                    name="runMode"
                    value="live"
                    :checked="runMode === 'live'"
                    :disabled="taskLocked"
                    data-testid="mode-live"
                    @change="handleModeChange('live')"
                  />
                  <span>正式选课</span>
                </label>
              </div>
            </div>

            <div class="control-checks">
              <label class="check-item">
                <input
                  type="checkbox"
                  :checked="settings.checkSeat"
                  :disabled="isBusy"
                  @change="handleCheckSeatToggle(($event.target as HTMLInputElement).checked)"
                />
                <span>检查余量</span>
              </label>

              <label class="check-item">
                <input
                  type="checkbox"
                  :checked="settings.beep"
                  :disabled="isBusy"
                  @change="handleBeepToggle(($event.target as HTMLInputElement).checked)"
                />
                <span>成功提示音</span>
              </label>
            </div>
          </div>

          <div
            v-if="runMode === 'live'"
            class="live-risk-strip"
            role="status"
            data-testid="live-mode-risk"
          >
            正式选课将真实提交选课请求；同课已选即完成；冲突自动退课当前为「{{ autoDropOnConflict ? '已开启（高风险）' : '已关闭' }}」。
          </div>

          <div class="control-row-bottom">
            <div class="primary-buttons">
              <NButton
                type="primary"
                size="medium"
                :disabled="!canStart"
                data-testid="start-btn"
                @click="handleStartClick"
              >
                {{ primaryStartLabel }}
              </NButton>

              <NButton
                type="error"
                secondary
                size="medium"
                :disabled="!isBusy || isStopping"
                data-testid="stop-btn"
                @click="handleStopClick"
              >
                {{ isStopping ? '停止中…' : (status.unconfirmedWorkerExit ? '重试停止清理' : refreshing ? '停止刷新' : '停止') }}
              </NButton>
            </div>

            <div class="runtime-status" role="status" aria-live="polite" data-testid="runtime-status">
              <NTag :type="phaseMeta.type" :bordered="false" size="small">
                <span aria-hidden="true">{{ phaseMeta.icon }}</span>
                {{ phaseMeta.label }}
              </NTag>
              <span class="runtime-meta">{{ liveQuerySummary }}</span>
            </div>
          </div>

          <div class="schedule-row" data-testid="schedule-controls">
            <label class="schedule-label" for="scheduled-start-time">定时开始</label>
            <input
              id="scheduled-start-time"
              v-model="scheduledTime"
              type="datetime-local"
              class="schedule-input"
              :disabled="taskLocked"
              data-testid="scheduled-start-time"
            />
            <NButton
              size="small"
              secondary
              type="primary"
              :disabled="!canStart || !scheduledTime"
              data-testid="schedule-start-btn"
              @click="handleScheduleClick"
            >定时开始</NButton>
            <span class="schedule-hint">到点后自动启动当前运行模式，程序需保持打开</span>
          </div>
        </section>

        <!-- 运行日志 -->
        <section class="panel log-panel" aria-labelledby="logs-heading">
          <div class="panel-header">
            <div class="panel-header-left">
              <h2 id="logs-heading" class="section-title">运行日志</h2>
              <span class="count-pill">最近 {{ visibleLogs.length }} / 500 行</span>
            </div>
            <NSpace align="center" size="small">
            <NButton size="tiny" data-testid="export-logs" :disabled="exporting || !visibleLogs.length" @click="exportData('logs')">导出脱敏日志</NButton>
            <a href="https://github.com/HHHZZZHHH666/Grabber_for_NWUers/issues/new" target="_blank" rel="noopener noreferrer">提交 Issue ↗</a>
            <NButton
              size="tiny"
              quaternary
              data-testid="clear-logs-btn"
              @click="handleClearLogs"
            >
              清空显示
            </NButton>
            </NSpace>
          </div>

          <div
            ref="logContainerRef"
            class="log-box"
            tabindex="0"
            role="log"
            aria-label="运行日志输出"
            data-testid="log-box"
          >
            <div v-if="visibleLogs.length === 0" class="log-empty">
              暂无运行日志。点击「使用浏览器登录」或「开始模拟」后将在此显示脱敏运行记录。
            </div>
            <div
              v-for="entry in visibleLogs"
              :key="`${entry.runId}_${entry.seq}`"
              class="log-line"
              :class="`log-level-${entry.level}`"
            >
              <span class="log-ts">[{{ formatTime(entry.ts) }}]</span>
              <span class="log-msg">{{ formatLogMessage(entry.msg) }}</span>
            </div>
          </div>
        </section>
      </main>
      <footer class="repo-footer">
        <a
          data-testid="repo-link"
          href="https://github.com/HHHZZZHHH666/Grabber_for_NWUers"
          target="_blank"
          rel="noopener noreferrer"
        >仓库源码 · github.com/HHHZZZHHH666/Grabber_for_NWUers ↗</a>
        <span><span class="repo-star" aria-hidden="true">★</span> 开发不易，球球给作者点个star</span>
      </footer>

      <NModal
        :show="!!clearingScope"
        preset="card"
        title="清除当前档案的登录状态？"
        style="width: 460px; max-width: 92vw"
        :mask-closable="!clearingSession"
        :close-on-esc="!clearingSession"
        @update:show="(visible) => { if (!visible && !clearingSession) clearingScope = null }"
      >
        <div v-if="clearingScope" class="release-hold-body">
          <strong>{{ clearingScope.accountScope }} · {{ clearingScope.base }}</strong>
          <p>仅清除该档案在本机的登录状态和查询缓存。保留目标课程、待核对记录和其他档案。不会退出学校网页或退课。</p>
          <p v-if="autoLoginEnabled">自动登录仍会保留。如需移除账号密码，请到「档案管理」关闭自动登录。</p>
          <NSpace justify="end">
            <NButton :disabled="clearingSession" data-testid="cancel-clear-session" @click="clearingScope = null">取消</NButton>
            <NButton type="error" :loading="clearingSession" :disabled="isBusy" data-testid="confirm-clear-session" @click="confirmClearSession">确认清除</NButton>
          </NSpace>
        </div>
      </NModal>

      <NModal
        v-model:show="showProfiles" preset="card"
        :title="pendingDeletion ? '确认删除本地档案？' : '档案管理'"
        style="width: 510px; max-width: 94vw"
        :mask-closable="!profileBusy" :close-on-esc="!profileBusy" :closable="!profileBusy"
      >
        <div class="profile-body" data-testid="profiles-panel">
          <NAlert v-if="profileError" type="error" :bordered="false">{{ profileError }}</NAlert>
          <template v-if="pendingDeletion">
            <strong>{{ pendingDeletion.name }} · {{ pendingDeletion.base }}</strong>
            <div>将永久删除这个档案的自动登录信息、登录状态、查询缓存、目标课程、分项设置和本地日志。其他档案和教务系统的已选课程不会受到影响。</div>
            <div v-if="pendingDeletion.active === pendingDeletion.name">删除后请自行选择或新建档案。</div>
            <NSpace justify="end">
              <NButton data-testid="cancel-profile-delete" :disabled="profileBusy" @click="pendingDeletion = null; profileError = ''">取消</NButton>
              <NButton data-testid="confirm-profile-delete" type="error" :disabled="isBusy" :loading="profileBusy" @click="confirmDeleteProfile">永久删除</NButton>
            </NSpace>
          </template>
          <template v-else-if="importing">
            <strong>导入为新档案 · {{ importing.count }} 条目标</strong>
            <div class="profile-site">{{ importing.site }}</div>
            <div>只导入同站点课程与分项。已有档案不会被覆盖。导入后请先核对已选课表。</div>
            <input v-model="newProfile" class="quick-account-input" data-testid="import-name" aria-label="导入档案名" maxlength="64" />
            <NSpace justify="end">
              <NButton :disabled="profileBusy" @click="importing = null; profileError = ''; newProfile = ''">取消</NButton>
              <NButton type="primary" data-testid="confirm-import" :loading="profileBusy" :disabled="!newProfile.trim() || isBusy" @click="importData">导入并使用</NButton>
            </NSpace>
          </template>
          <template v-else-if="hasValidBase">
            <div class="profile-site">{{ settings.base }}</div>
            <div class="profile-list">
              <div v-for="name in settings.accountProfiles" :key="name" class="profile-row" data-testid="profile-row">
                <strong>{{ name }}</strong>
                <NButton
                  v-if="name === settings.accountScope" size="small" secondary
                  data-testid="auto-login-setup" :disabled="profileBusy || isBusy" @click="openLoginSetup"
                >{{ autoLoginEnabled ? '自动登录已开' : '自动登录' }}</NButton>
                <NTag v-if="name === settings.accountScope" size="small" type="success" :bordered="false">使用中</NTag>
                <NButton v-else size="small" secondary type="primary" data-testid="use-profile" :disabled="profileBusy || isBusy" @click="selectProfile(name)">使用</NButton>
                <NButton
                  size="small" quaternary type="error" data-testid="delete-profile"
                  :disabled="profileBusy || isBusy"
                  @click="profileError = ''; pendingDeletion = { base: settings.base, name, active: settings.accountScope }"
                >删除</NButton>
              </div>
              <p v-if="!settings.accountProfiles.length">这个站点还没有档案。请先创建一个。</p>
            </div>
            <form class="profile-row" @submit.prevent="selectProfile(newProfile, true)">
              <input v-model="newProfile" maxlength="64" class="quick-account-input" aria-label="新档案名称" data-testid="new-profile" placeholder="新档案名称" :disabled="profileBusy || isBusy" @input="profileError = ''" />
              <NButton attr-type="submit" type="primary" size="small" :disabled="!newProfile.trim() || profileBusy || isBusy" data-testid="create-profile">新建并使用</NButton>
            </form>
            <div class="profile-help">切换后保留原档案，下次启动自动使用上次选择的档案。登录时请核对学校账号。</div>
            <NSpace>
              <NButton size="small" data-testid="export-profile" :disabled="!hasConfirmedAccount || profileBusy || exporting" @click="exportData('profile')">导出当前档案</NButton>
              <NButton size="small" data-testid="import-profile" :disabled="profileBusy || isBusy" @click="importFile?.click()">导入档案</NButton>
              <input ref="importFile" hidden type="file" accept=".json" @change="previewProfile" />
            </NSpace>
            <div class="profile-help">JSON 含档案名、站点、分项和目标课程，不含密码、登录状态和日志。请勿上传档案到公开 Issue。</div>
          </template>
          <template v-else>
            <div>请先在设置中填写教务系统地址和首个档案名。</div>
            <NButton type="primary" @click="showProfiles = false; showSettingsModal = true">打开设置</NButton>
          </template>
        </div>
      </NModal>

      <NModal
        :show="showLoginSetup" preset="card" title="自动登录"
        style="width: 465px; max-width: 94vw"
        :mask-closable="!loginSaving" :close-on-esc="!loginSaving" :closable="!loginSaving"
        @update:show="(visible) => { if (!visible) { resetLoginInputs(); showLoginSetup = false } }"
      >
        <form class="profile-body" data-testid="auto-login-form" autocomplete="off" @submit.prevent="updateAutoLogin(true)">
          <div><strong>{{ settings.accountScope }}</strong> · {{ settings.base }}</div>
          <NAlert type="warning" :bordered="false">仅适配NWU，其余高校页面可能无法使用</NAlert>
          <div class="profile-help">请核对学校地址。仅在自己的 Windows 账户上启用。账号和密码加密保存在本机，使用同一 Windows 账户的人可以使用此登录。</div>
          <NAlert v-if="loginError" type="error" :bordered="false">{{ loginError }}</NAlert>
          <label class="login-field">教务账号
            <input v-model="loginAccount" maxlength="128" required autocomplete="off" data-testid="login-account" placeholder="请输入本档案对应的账号" />
          </label>
          <label class="login-field">密码
            <input v-model="loginPassword" type="password" maxlength="512" required autocomplete="new-password" data-testid="login-password" placeholder="不会回显已保存的密码" />
          </label>
          <div class="profile-help">保存后会清除旧会话。启动程序时自动登录当前档案，不会自动选课。遇到验证码或统一身份认证请按学校提示操作。</div>
          <NSpace justify="end">
            <NButton v-if="autoLoginEnabled" attr-type="button" data-testid="forget-login" type="error" secondary :disabled="isBusy || loginSaving" @click="updateAutoLogin(false)">关闭并移除账号密码</NButton>
            <NButton attr-type="submit" type="primary" data-testid="save-login" :loading="loginSaving" :disabled="isBusy || !loginAccount.trim() || !loginPassword">{{ autoLoginEnabled ? '更新账号密码' : '保存并启用' }}</NButton>
          </NSpace>
        </form>
      </NModal>

      <!-- 添加 / 编辑目标弹窗 -->
      <TargetFormModal
        v-if="showTargetModal"
        v-model:show="showTargetModal"
        :editing-rule="editingRule"
        :existing-targets="settings.targets"
        @save="handleSaveTarget"
      />

      <!-- 设置与关于弹窗 -->
      <SettingsModal
        v-if="showSettingsModal"
        v-model:show="showSettingsModal"
        :settings="settings"
        :auto-drop-on-conflict="autoDropOnConflict"
        :busy="isBusy"
        :app-meta="appMeta"
        @save="handleSaveSettings"
      />

      <!-- 正式选课启动前确认弹窗 -->
      <LiveConfirmModal
        v-if="showLiveConfirm"
        v-model:show="showLiveConfirm"
        :settings="settings"
        :tabs="status.tabs"
        :auto-drop-on-conflict="autoDropOnConflict"
        :check-seat="settings.checkSeat"
        @confirm="executeStart"
      />

      <!-- 逐项人工核对解除确认弹窗 -->
      <NModal
        :show="!!releasingHold"
        preset="card"
        title="确认解除待核对暂停"
        style="width: 500px; max-width: 92vw"
        :mask-closable="true"
        :close-on-esc="true"
        @update:show="(v) => { if (!v) releasingHold = null }"
      >
        <div v-if="releasingHold" class="release-hold-body" data-testid="release-hold-modal">
          <NAlert type="warning" :bordered="false">
            解除前请务必先登录教务系统核实你的个人已选课表，确认该课程及可能涉及的退课状态。
          </NAlert>
          <p class="release-hold-desc">
            <strong>目标课程：</strong>{{ releasingHold.kcmc || releasingHold.kch || releasingHold.holdId }}
            <span v-if="releasingHold.kch && releasingHold.kcmc">（课程号 {{ releasingHold.kch }}）</span>
          </p>
          <p class="release-hold-desc">
            <strong>暂停原因：</strong>{{ releasingHold.reason }}
          </p>
          <p class="release-hold-desc">
            <strong>解除后果：</strong>解除后仅取消该课程的暂停拦截，系统<strong>不会</strong>自动启动正式选课；如需继续正式抢课，仍需你手动切换正式模式并重新确认启动。
          </p>
          <NSpace justify="end">
            <NButton attr-type="button" @click="releasingHold = null">取消</NButton>
            <NButton
              type="error"
              attr-type="button"
              data-testid="confirm-release-hold"
              @click="confirmReleaseHold"
            >
              我已核对课表，解除该项暂停
            </NButton>
          </NSpace>
        </div>
      </NModal>
    </div>
  </NConfigProvider>
</template>

<style scoped>
.app-root {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background-color: #f5f7fa;
  color: #1f2937;
  overflow: hidden;
}

.top-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  background: #ffffff;
  border-bottom: 1px solid #e5e7eb;
}

.brand {
  display: flex;
  align-items: baseline;
  gap: 10px;
}

.brand-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  color: #111827;
  letter-spacing: -0.01em;
}

.brand-sub {
  font-size: 12px;
  color: #6b7280;
}

.top-actions {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.account-switcher {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.account-select {
  max-width: 120px;
  height: 28px;
  padding: 0 6px;
  font: inherit;
  font-size: 12px;
  color: #1f2937;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}

.account-switcher :deep(.n-tag__content) {
  max-width: 128px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.profile-body {
  display: grid;
  gap: 14px;
  overflow-wrap: anywhere;
}

.profile-site, .profile-help {
  color: #475569;
  font-size: 13px;
}

.login-field {
  display: grid;
  gap: 6px;
}

.login-field input {
  padding: 8px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  font: inherit;
}

.profile-list {
  max-height: 42vh;
  overflow: auto;
  border-block: 1px solid #e5e7eb;
}

.profile-row {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 8px 0;
}

.profile-row + .profile-row { border-top: 1px solid #f1f5f9; }
.profile-row strong, .profile-row input { flex: 1; min-width: 0; }
.profile-row input { height: 30px; }

.inline-alert-wrap {
  flex-wrap: wrap;
}

.quick-account-box {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.quick-account-input {
  width: 150px;
  height: 26px;
  padding: 2px 8px;
  font: inherit;
  font-size: 12px;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  background: #ffffff;
  color: #111827;
}

.hold-alert-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hold-item-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.hold-item-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
  border-top: 1px dashed #fecaca;
}

.hold-item-text {
  font-size: 12px;
}

.release-hold-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.release-hold-desc {
  margin: 0;
  font-size: 13px;
  color: #374151;
  line-height: 1.5;
}

.main-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 16px;
  overflow: hidden;
}

.alerts-stack {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.inline-alert {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.panel {
  background: #ffffff;
  border: 1px solid #e5e7eb;
  border-radius: 8px;
  padding: 10px 12px;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.panel-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}

.section-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: #111827;
}

.count-pill {
  font-size: 12px;
  color: #6b7280;
}

/* 分项区 */
.tab-panel {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tab-bar-top {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}

.tab-count-note {
  margin-left: auto;
  font-size: 12px;
  color: #6b7280;
}

.radio-group {
  display: flex;
  align-items: center;
  gap: 14px;
}

.radio-item,
.check-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
  color: #1f2937;
  cursor: pointer;
  min-height: 26px;
}

.radio-item input,
.check-item input {
  accent-color: #2563eb;
  margin: 0;
}

.live-radio-active span {
  color: #b91c1c;
  font-weight: 600;
}

.tab-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.tab-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid #d1d5db;
  background: #f9fafb;
  font-size: 12px;
  color: #374151;
}

.tab-details, .tab-chip-count {
  display: inline-flex;
  gap: 5px;
  align-items: center;
}

.tab-progress { color: #1d4ed8; font-size: 13px; }
.tab-history { color: #64748b; font-size: 11px; }
.refresh-one {
  display: inline-grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  color: #1d4ed8;
  background: transparent;
  font-size: 18px;
  cursor: pointer;
}
.refresh-one:enabled:hover { background: #dbeafe; }
.refresh-one:disabled { cursor: default; color: #64748b; }
.refresh-active { color: #1d4ed8; }
@media (prefers-reduced-motion: no-preference) {
  .refresh-active { animation: tab-rotate 1.1s linear infinite; }
  @keyframes tab-rotate { to { transform: rotate(360deg); } }
}

.tab-chip-selected {
  border-color: #93c5fd;
  background: #eff6ff;
  color: #1e3a8a;
}

.tab-chip-failed {
  border-color: #fca5a5;
  background: #fef2f2;
  color: #991b1b;
}

.tab-chip-name {
  font-weight: 600;
}

.tab-chip-code {
  color: #6b7280;
}

.tab-chip-count {
  font-variant-numeric: tabular-nums;
  padding-left: 2px;
}

.tab-empty-hint {
  font-size: 12px;
  color: #6b7280;
}

.inline-warn {
  font-size: 12px;
  color: #b45309;
  background: #fffbeb;
  border: 1px solid #fde68a;
  border-radius: 6px;
  padding: 5px 8px;
}

/* 目标表格 */
.targets-panel {
  flex: 1.55 1 220px;
  min-height: 160px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.table-wrapper {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  background: #ffffff;
}

.targets-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 13px;
}

.targets-table thead {
  position: sticky;
  top: 0;
  z-index: 1;
}

.targets-table th {
  text-align: left;
  padding: 8px 10px;
  background: #f8fafc;
  color: #475569;
  font-weight: 600;
  border-bottom: 1px solid #e5e7eb;
  white-space: nowrap;
}

.targets-table td {
  padding: 8px 10px;
  border-bottom: 1px solid #f1f5f9;
  vertical-align: top;
}

.targets-table tbody tr:last-child td {
  border-bottom: none;
}

.targets-table tbody tr:hover {
  background: #f8fafc;
}

.empty-table-cell {
  text-align: center;
  padding: 24px 16px !important;
  color: #6b7280;
}

.course-primary {
  font-weight: 600;
  color: #111827;
}

.course-secondary {
  font-size: 12px;
  color: #6b7280;
}

.adv-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 3px;
}

.adv-badge {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 4px;
  background: #f1f5f9;
  color: #475569;
}

.status-cell {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
}

.status-summary {
  font-size: 12px;
  color: #4b5563;
}

.status-candidates {
  font-size: 11px;
  color: #92400e;
}

.col-actions {
  width: 108px;
  text-align: right;
  white-space: nowrap;
}

.row-actions {
  display: inline-flex;
  gap: 4px;
}

/* 运行控制区 */
.control-panel {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.control-row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.control-group {
  display: flex;
  align-items: center;
  gap: 12px;
}

.control-label {
  font-size: 13px;
  font-weight: 600;
  color: #111827;
}

.control-checks {
  display: flex;
  align-items: center;
  gap: 16px;
}

.live-risk-strip {
  font-size: 12px;
  color: #991b1b;
  background: #fef2f2;
  border: 1px solid #fecaca;
  border-radius: 6px;
  padding: 5px 10px;
}

.control-row-bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.primary-buttons {
  display: flex;
  align-items: center;
  gap: 8px;
}

.runtime-status {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.runtime-meta {
  font-size: 12px;
  color: #4b5563;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.schedule-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 2px;
}

.schedule-label {
  font-size: 13px;
  font-weight: 600;
  color: #111827;
}

.schedule-input {
  min-height: 30px;
  padding: 4px 8px;
  font: inherit;
  font-size: 13px;
  color: #111827;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}

.schedule-hint {
  font-size: 12px;
  color: #6b7280;
}

/* 日志区 */
.log-panel {
  flex: 1 1 160px;
  min-height: 138px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.main-body {
  overflow-y: auto;
}

.repo-footer {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  flex-wrap: wrap;
  padding: 6px 16px;
  color: #475569;
  background: white;
  border-top: 1px solid #e2e8f0;
  font-size: 12px;
}

.repo-footer a {
  color: #1d4ed8;
  text-decoration: none;
}

.repo-footer a:hover, .repo-footer a:focus-visible {
  text-decoration: underline;
}

.repo-star {
  color: #b45309;
}

@media (max-width: 960px) {
  .brand-sub { display: none; }
}

.log-box {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: #f8fafc;
  border: 1px solid #e5e7eb;
  border-radius: 6px;
  padding: 8px 10px;
  font-family: Consolas, 'Cascadia Mono', 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.5;
}

.log-empty {
  color: #6b7280;
}

.log-line {
  display: flex;
  gap: 8px;
  word-break: break-word;
}

.log-ts {
  flex: 0 0 auto;
  color: #6b7280;
}

.log-level-ok .log-msg {
  color: #15803d;
}

.log-level-warn .log-msg {
  color: #b45309;
}

.log-level-err .log-msg {
  color: #b91c1c;
}

.log-level-hit .log-msg {
  color: #1d4ed8;
  font-weight: 600;
}

.log-level-dim .log-msg {
  color: #6b7280;
}
</style>
