// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import App from '../../src/App.vue'
import type {
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  ManualHoldRecord,
  StartRunParams,
  StatusEvent,
  StatusSnapshot,
} from '../../electron/shared/types'

function createMockApi(
  initialSettings?: Partial<DesktopSettings>,
  initialSnap?: Partial<StatusSnapshot>
) {
  let settings: DesktopSettings = {
    base: 'https://jwgl.example.edu.cn/jwglxt',
    indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
    gnmkdm: 'N253512',
    accountScope: 'stu_ui',
    accountProfiles: ['stu_ui', 'stu_other'],
    tabScopeMode: 'auto',
    selectedKklxdm: [],
    targets: [
      {
        id: 'r_del',
        kch: '310001',
        kw: '删除保护示例课',
        teacher: '甲教师',
        cls: '',
        jxbmc: '',
        sksj: '',
        jxdd: '',
        jxb: '',
        njdm_id: '',
      },
    ],
    intervalSec: 2.5,
    checkSeat: true,
    minSeat: 1,
    beep: true,
    browserChannel: 'chrome',
    loginTimeoutMin: 5,
    waitOpenMin: 30,
    waitOpenRefreshSec: 5,
    ...initialSettings,
  }

  let snapshot: StatusSnapshot = {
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
    activeScope: {
      base: settings.base,
      normalizedBase: settings.base.toLowerCase(),
      accountScope: settings.accountScope,
      scopeId: settings.accountScope ? 'scope_1' : '',
      confirmed: Boolean(settings.accountScope),
      legacyDefaultExists: false,
    },
    allDoneNotified: false,
    lastError: '',
    logs: [],
    ...initialSnap,
  }

  const statusListeners = new Set<(e: StatusEvent) => void>()
  const logListeners = new Set<(l: LogEntry) => void>()
  let seq = 0

  function emitSnapshot(patch: Partial<StatusSnapshot>, type = 'update') {
    snapshot = { ...snapshot, ...patch }
    seq += 1
    const evt: StatusEvent = {
      runId: snapshot.runId || 'run_mock',
      seq,
      ts: Date.now(),
      type,
      snapshot: structuredClone(snapshot),
    }
    for (const l of statusListeners) l(evt)
  }

  const api: GrabberDesktopApi = {
    hasAutoLogin: vi.fn(async () => false),
    setAutoLogin: vi.fn(async () => ({ ok: true })),
    clearSession: vi.fn(async () => ({ ok: true })),
    deleteProfile: vi.fn(async () => ({ ok: true })),
    getSettings: vi.fn(async () => structuredClone(settings)),
    rendererReady: vi.fn(async () => {}),
    exportFile: vi.fn(async () => ({ ok: true })),
    importProfile: vi.fn(async () => ({ ok: false })),
    checkForUpdate: vi.fn(async () => ({ available: false, currentVersion: '0.1.4' })),
    downloadUpdate: vi.fn(async () => ({ ok: true, version: '0.1.5' })),
    saveSettings: vi.fn(async (next: DesktopSettings) => {
      settings = structuredClone(next)
      return { ok: true, settings: structuredClone(settings) }
    }),
    connect: vi.fn(async () => ({ ok: true, authenticated: true, tabs: [] })),
    refreshTabs: vi.fn(async () => ({ ok: true, tabs: [] })),
    start: vi.fn(async (_p: StartRunParams) => ({ ok: true, runId: 'r1' })),
    stop: vi.fn(async () => ({ ok: true })),
    clearManualHold: vi.fn(async (holdId: string) => {
      const nextHolds = (snapshot.manualHolds || []).filter((h) => h.holdId !== holdId)
      emitSnapshot({
        manualHolds: nextHolds,
        pendingManualHold: nextHolds.map((h) => h.kch || h.holdId),
        mode: 'dry',
        autoDropOnConflict: false,
      })
      return { ok: true, snapshot: structuredClone(snapshot) }
    }),
    getStatus: vi.fn(async () => structuredClone(snapshot)),
    getAppMeta: vi.fn(async () => ({
      version: '0.1.0',
      productName: 'Grabber_for_NWUers',
      upstreamCredit: 'MIT',
      licenses: { upstream: 'MIT', template: 'MIT' },
    })),
    onStatus(listener) {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    onLog(listener) {
      logListeners.add(listener)
      return () => logListeners.delete(listener)
    },
  }

  return { api, emitSnapshot }
}

describe('R06, R02-UI, R03-UI regressions', () => {
  it('R06: preserves target and shows error when saveSettings fails or throws; removes target only after retry succeeds', async () => {
    const mock = createMockApi()
    const saveMock = mock.api.saveSettings as ReturnType<typeof vi.fn>

    // 1) 第一次返回 { ok: false, error }
    saveMock.mockResolvedValueOnce({ ok: false, error: '磁盘权限不足导致保存失败' })
    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_del"]').exists()).toBe(true)
    const delBtn = wrapper.find('[aria-label="删除 删除保护示例课"]')
    await delBtn.trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_del"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('磁盘权限不足导致保存失败')
    expect(wrapper.text()).not.toContain('已删除目标课程')

    // 2) 第二次抛错（reject）
    saveMock.mockRejectedValueOnce(new Error('IPC 通信异常'))
    await wrapper.find('[aria-label="删除 删除保护示例课"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_del"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('IPC 通信异常')
    expect(wrapper.text()).not.toContain('已删除目标课程')

    // 3) 第三次重试成功 -> 此时才真正从列表删除并显示成功
    saveMock.mockImplementationOnce(async (next: DesktopSettings) => ({
      ok: true,
      settings: structuredClone(next),
    }))
    await wrapper.find('[aria-label="删除 删除保护示例课"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_del"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('已删除目标课程')

    wrapper.unmount()
  })

  it('R02-UI: distinguishes server-returned success vs timetable-verified selected, and requires explicit per-item confirmation to release manual hold without auto-starting live', async () => {
    const hold: ManualHoldRecord = {
      holdId: 'ID_310001',
      kch_id: 'ID_310001',
      kch: '310001',
      kcmc: '删除保护示例课',
      status: 'manual_hold',
      reason: '原课已退但重选未确认',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }
    const mock = createMockApi(
      {
        targets: [
          { id: 'r_sel', kch: '310010', kw: '课表已核实课', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
          { id: 'r_sub', kch: '310011', kw: '服务器返回课', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
        ],
      },
      {
        manualHolds: [hold],
        pendingManualHold: ['310001'],
        targetStatuses: {
          r_sel: { ruleId: 'r_sel', courseKey: '310010', kch: '310010', kcmc: '课表已核实课', status: 'selected', summary: '课表已核实', updatedAt: Date.now() },
          r_sub: { ruleId: 'r_sub', courseKey: '310011', kch: '310011', kcmc: '服务器返回课', status: 'submitted', summary: '服务器返回成功(flag=1)', updatedAt: Date.now() },
        },
      }
    )

    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_sel"]').text()).toContain('课表已核实')
    expect(wrapper.find('[data-testid="target-row-r_sub"]').text()).toContain('服务器返回')

    // 点击逐项解除按钮打开确认弹窗，说明后果
    await wrapper.find('[data-testid="release-hold-btn-ID_310001"]').trigger('click')
    await flushPromises()

    const modalEl = document.body.querySelector('[data-testid="release-hold-modal"]')
    expect(modalEl).not.toBeNull()
    expect(modalEl!.textContent).toContain('不会')
    expect(modalEl!.textContent).toContain('正式选课')

    const confirmBtn = document.body.querySelector('[data-testid="confirm-release-hold"]') as HTMLButtonElement
    confirmBtn.click()
    await flushPromises()

    expect(mock.api.clearManualHold).toHaveBeenCalledWith('ID_310001')
    expect(mock.api.start).not.toHaveBeenCalled()
    expect(wrapper.find('[data-testid="manual-hold-alert"]').exists()).toBe(false)

    wrapper.unmount()
  })

  it('R03-UI: shows unconfirmed account & legacy default notice and clears logs on scope_changed', async () => {
    const mock = createMockApi(
      { accountScope: '', accountProfiles: [] },
      {
        activeScope: {
          base: 'https://jwgl.example.edu.cn/jwglxt',
          normalizedBase: 'https://jwgl.example.edu.cn/jwglxt',
          accountScope: '',
          scopeId: '',
          confirmed: false,
          legacyDefaultExists: true,
        },
        logs: [{ runId: 'old', seq: 1, ts: Date.now(), level: 'info', msg: '旧账号日志' }],
      }
    )

    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    expect(wrapper.find('[data-testid="unconfirmed-account-alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="unconfirmed-account-alert"]').text()).toContain('旧默认目录')
    expect((wrapper.find('[data-testid="start-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    // 确认新档案后清空旧日志
    const input = wrapper.find('[data-testid="quick-account-input"]')
    await input.setValue('stu_fresh')
    await wrapper.find('[data-testid="quick-account-confirm"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-testid="account-scope-badge"]').text()).toContain('stu_fresh')
    expect(wrapper.find('[data-testid="log-box"]').text()).not.toContain('旧账号日志')

    wrapper.unmount()
  })

  it('P0-2 & P0-3 & SettingsModal UI: shows corrupted hold recovery alert (blocks live, allows dry), shows retry-cleanup stop button, and renders single account field with footer actions', async () => {
    const mock = createMockApi(
      { accountScope: 'stu_ui' },
      {
        manualHoldStorageError: '待核对记录文件不可读或格式损坏，已保留原文件并阻止该档案的正式写操作（仍允许只读核对）。',
      }
    )

    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    // 1) 待核对文件损坏提示：模拟模式允许启动，正式模式禁止启动
    expect(wrapper.find('[data-testid="manual-hold-corrupted-alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="manual-hold-corrupted-alert"]').text()).toContain('损坏')
    expect((wrapper.find('[data-testid="start-btn"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.find('[data-testid="mode-live"]').trigger('change')
    await flushPromises()
    expect((wrapper.find('[data-testid="start-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    // 2) 未确认退出进程锁定状态：停止按钮可点击并提示重试停止清理
    mock.emitSnapshot({
      busy: true,
      phase: 'error',
      unconfirmedWorkerExit: true,
    })
    await flushPromises()
    const stopBtn = wrapper.find('[data-testid="stop-btn"]')
    expect((stopBtn.element as HTMLButtonElement).disabled).toBe(false)
    expect(stopBtn.text()).toContain('重试停止清理')

    // 恢复空闲并检查设置弹窗：仅渲染 1 个 #setting-account 且保存按钮位于卡片底部操作区
    mock.emitSnapshot({
      busy: false,
      phase: 'idle',
      unconfirmedWorkerExit: false,
      manualHoldStorageError: '',
    })
    await flushPromises()
    await wrapper.find('[data-testid="settings-btn"]').trigger('click')
    await flushPromises()

    await vi.waitFor(() => expect(document.body.querySelectorAll('#setting-account').length).toBe(1))
    const footerEl = document.body.querySelector('.n-card__footer')
    expect(footerEl).not.toBeNull()
    expect(footerEl!.textContent).toContain('保存设置')

    wrapper.unmount()
  })
})
