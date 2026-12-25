<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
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
  StatusSnapshot,
  TabScopeMode,
  TargetRuleInput,
} from '../electron/shared/types'
import { getDesktopApi } from './services/desktop-client'
import TargetFormModal from './components/TargetFormModal.vue'
import SettingsModal from './components/SettingsModal.vue'
import LiveConfirmModal from './components/LiveConfirmModal.vue'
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

// 每次打开默认模拟、冲突退课默认关闭，绝不从历史配置静默恢复正式提交或退课授权
const runMode = ref<RunMode>('dry')
const autoDropOnConflict = ref(false)

const visibleLogs = ref<LogEntry[]>([])
const logContainerRef = ref<HTMLDivElement | null>(null)
const noticeMessage = ref<{ type: 'info' | 'success' | 'warning' | 'error'; text: string } | null>(null)

const showTargetModal = ref(false)
const editingRule = ref<TargetRuleInput | null>(null)
const showSettingsModal = ref(false)
const showLiveConfirm = ref(false)
const quickAccountInput = ref('')
const releasingHold = ref<ManualHoldRecord | null>(null)

let unsubStatus: (() => void) | null = null
let unsubLog: (() => void) | null = null

const isBusy = computed(() => status.value.busy)
const isStopping = computed(() => status.value.phase === 'stopping')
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
  if (isBusy.value) return '任务正在运行中'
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
  if (isBusy.value && status.value.operation === 'run') {
    return status.value.mode === 'live' ? '正式选课运行中…' : '模拟运行中…'
  }
  return runMode.value === 'live' ? '开始正式选课' : '开始模拟'
})

const connectBtnLabel = computed(() => {
  if (status.value.operation === 'connect') return '登录中…'
  if (status.value.operation === 'refreshTabs') return '刷新中…'
  if (status.value.connection === 'authenticated') return '刷新分项'
  if (status.value.connection === 'waiting_open') return '刷新分项'
  return '使用浏览器登录'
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

function appendLog(entry: LogEntry) {
  visibleLogs.value.push(entry)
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
  if (isBusy.value) return
  editingRule.value = null
  showTargetModal.value = true
}

function openEditTarget(rule: TargetRuleInput) {
  if (isBusy.value) return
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
  await persistSettings(next, false)
}

async function handleDeleteTarget(rule: TargetRuleInput) {
  if (isBusy.value) return
  const next = clonePlain(settings.value)
  next.targets = next.targets.filter((t) => t.id !== rule.id)
  const ok = await persistSettings(next, true)
  if (!ok) return
  setNotice('info', `已删除目标课程「${formatCourseLabel(rule).primary}」`)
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

async function handleConnectOrRefresh(forceLogin = false) {
  if (isBusy.value) return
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
    const res = await api.refreshTabs({ allowLogin: false })
    if (res.needsLogin) {
      setNotice('warning', '当前会话已失效，请重新点击「使用浏览器登录」')
    } else if (!res.ok && !res.cancelled) {
      setNotice('error', res.error || '刷新分项失败')
    } else if (res.ok) {
      setNotice('success', `分项已更新，共发现 ${res.tabs?.length ?? 0} 个分项`)
    }
  }
}

async function executeStart() {
  showLiveConfirm.value = false
  noticeMessage.value = null
  const api = resolveApi()
  const res = await api.start(clonePlain({
    mode: runMode.value,
    autoDropOnConflict: runMode.value === 'live' ? autoDropOnConflict.value : false,
    checkSeat: settings.value.checkSeat,
    beep: settings.value.beep,
    tabScopeMode: settings.value.tabScopeMode,
    selectedKklxdm: settings.value.selectedKklxdm,
  }))
  if (!res.ok) {
    setNotice('error', res.error || '启动失败')
  }
}

function handleStartClick() {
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
  if (isBusy.value) return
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
    const [loadedSettings, snap, meta] = await Promise.all([
      api.getSettings(),
      api.getStatus(),
      api.getAppMeta().catch(() => null),
    ])
    settings.value = loadedSettings
    status.value = snap
    appMeta.value = meta
    visibleLogs.value = Array.isArray(snap.logs) ? snap.logs.slice(-500) : []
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
    <div class="app-root">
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
          </div>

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
            :disabled="isBusy"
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
                尚未确认当前本地账号档案（仅用于隔离不同站点/账号的会话、模板与待核对记录，不保存密码；请确保浏览器登录账号与所选档案一致）。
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

            <span class="tab-count-note">数字为教学班记录数，并非剩余名额</span>
          </div>

          <div class="tab-chips" data-testid="tab-list">
            <template v-if="status.tabs.length > 0">
              <label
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
                <input
                  v-if="settings.tabScopeMode === 'specified'"
                  type="checkbox"
                  :checked="settings.selectedKklxdm.includes(tab.kklxdm)"
                  :disabled="isBusy"
                  @change="handleToggleKklxdm(tab.kklxdm, ($event.target as HTMLInputElement).checked)"
                />
                <span class="tab-chip-name">{{ tab.name }}</span>
                <span class="tab-chip-code">({{ tab.kklxdm }})</span>
                <span class="tab-chip-count">{{ formatTabCount(tab) }}</span>
              </label>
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
              :disabled="isBusy"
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
                        :disabled="isBusy"
                        :aria-label="`编辑 ${formatCourseLabel(rule).primary}`"
                        @click="openEditTarget(rule)"
                      >
                        编辑
                      </NButton>
                      <NButton
                        size="tiny"
                        quaternary
                        type="error"
                        :disabled="isBusy"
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
                    :disabled="isBusy"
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
                    :disabled="isBusy"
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
                {{ isStopping ? '停止中…' : (status.unconfirmedWorkerExit ? '重试停止清理' : '停止') }}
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
        </section>

        <!-- 运行日志 -->
        <section class="panel log-panel" aria-labelledby="logs-heading">
          <div class="panel-header">
            <div class="panel-header-left">
              <h2 id="logs-heading" class="section-title">运行日志</h2>
              <span class="count-pill">最近 {{ visibleLogs.length }} / 500 行</span>
            </div>
            <NButton
              size="tiny"
              quaternary
              data-testid="clear-logs-btn"
              @click="handleClearLogs"
            >
              清空显示
            </NButton>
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
              <span class="log-msg">{{ entry.msg }}</span>
            </div>
          </div>
        </section>
      </main>

      <!-- 添加 / 编辑目标弹窗 -->
      <TargetFormModal
        v-model:show="showTargetModal"
        :editing-rule="editingRule"
        :existing-targets="settings.targets"
        @save="handleSaveTarget"
      />

      <!-- 设置与关于弹窗 -->
      <SettingsModal
        v-model:show="showSettingsModal"
        :settings="settings"
        :auto-drop-on-conflict="autoDropOnConflict"
        :busy="isBusy"
        :app-meta="appMeta"
        @save="handleSaveSettings"
      />

      <!-- 正式选课启动前确认弹窗 -->
      <LiveConfirmModal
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
  height: 28px;
  padding: 0 6px;
  font: inherit;
  font-size: 12px;
  color: #1f2937;
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}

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

/* 日志区 */
.log-panel {
  flex: 0.72 1 115px;
  min-height: 100px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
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
