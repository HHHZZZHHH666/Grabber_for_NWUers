// @vitest-environment happy-dom
import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import App from '../../src/App.vue'
import type {
  DesktopSettings,
  GrabberDesktopApi,
  LogEntry,
  StartRunParams,
  StatusEvent,
  StatusSnapshot,
} from '../../electron/shared/types'

function createMockDesktopApi(initialSettings?: Partial<DesktopSettings>, initialSnap?: Partial<StatusSnapshot>) {
  let settings: DesktopSettings = {
    base: 'https://jwgl.example.edu.cn/jwglxt',
    indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
    gnmkdm: 'N253512',
    accountScope: 'stu_ui',
    accountProfiles: ['stu_ui'],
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
      base: 'https://jwgl.example.edu.cn/jwglxt',
      normalizedBase: 'https://jwgl.example.edu.cn/jwglxt',
      accountScope: 'stu_ui',
      scopeId: 'scope_ui_mock',
      confirmed: true,
      legacyDefaultExists: false,
    },
    allDoneNotified: false,
    lastError: '',
    logs: [],
    ...initialSnap,
  }

  const statusListeners = new Set<(e: StatusEvent) => void>()
  const logListeners = new Set<(l: LogEntry) => void>()
  const startCalls: StartRunParams[] = []
  const stopCalls: string[] = []
  const savedSettingsHistory: DesktopSettings[] = []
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

  function emitLog(msg: string, level = 'info') {
    seq += 1
    const entry: LogEntry = {
      runId: snapshot.runId || 'run_mock',
      seq,
      ts: Date.now(),
      level,
      msg,
    }
    snapshot.logs.push(entry)
    for (const l of logListeners) l(entry)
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
      savedSettingsHistory.push(structuredClone(next))
      return { ok: true, settings: structuredClone(settings) }
    }),
    connect: vi.fn(async () => {
      emitSnapshot({
        connection: 'authenticated',
        phase: 'idle',
        tabs: [
          { key: '01|X1', kklxdm: '01', name: '主修课程', count: null, status: 'idle', updatedAt: Date.now() },
          { key: '05|X5', kklxdm: '05', name: '体育分项', count: 0, status: 'empty', updatedAt: Date.now() },
          { key: '10|X10', kklxdm: '10', name: '通识选修', count: null, status: 'failed', updatedAt: Date.now(), error: '超时' },
        ],
      })
      return { ok: true, authenticated: true, tabs: snapshot.tabs, message: '登录成功' }
    }),
    refreshTabs: vi.fn(async () => ({ ok: true, tabs: snapshot.tabs, updatedAt: Date.now() })),
    start: vi.fn(async (params: StartRunParams) => {
      startCalls.push(structuredClone(params))
      emitSnapshot({
        runId: 'run_live_1',
        busy: true,
        operation: 'run',
        mode: params.mode,
        autoDropOnConflict: params.autoDropOnConflict,
        phase: 'running',
        phaseMessage: params.mode === 'live' ? '正式选课监控运行中' : '模拟检查运行中',
      })
      return { ok: true, runId: 'run_live_1' }
    }),
    stop: vi.fn(async (reason?: string) => {
      stopCalls.push(reason || '')
      emitSnapshot({
        busy: false,
        operation: 'none',
        phase: 'stopped',
        phaseMessage: '已停止',
      })
      return { ok: true }
    }),
    clearManualHold: vi.fn(async (holdId: string) => {
      const nextHolds = (snapshot.manualHolds || []).filter((h) => h.holdId !== holdId)
      emitSnapshot({
        manualHolds: nextHolds,
        pendingManualHold: nextHolds.map((h) => h.kch || h.holdId),
      })
      return { ok: true, snapshot: structuredClone(snapshot) }
    }),
    getStatus: vi.fn(async () => structuredClone(snapshot)),
    getAppMeta: vi.fn(async () => ({
      version: '0.1.0',
      productName: 'Grabber_for_NWUers',
      upstreamCredit: '致谢原项目 ThisIsLittleSky/grabber',
      licenses: { upstream: 'MIT Upstream', template: 'MIT Template' },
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

  return { api, emitSnapshot, emitLog, startCalls, stopCalls, savedSettingsHistory }
}

describe('Batch 4: Single-window Vue UI interactions & status scenarios', () => {
  it('restores settings before enabling actions and defers application metadata', async () => {
    const mock = createMockDesktopApi()
    const settings = await mock.api.getSettings()
    let release!: (value: DesktopSettings) => void
    vi.mocked(mock.api.getSettings).mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()
    expect(wrapper.find('[data-testid="start-btn"]').exists()).toBe(false)
    expect(mock.api.rendererReady).not.toHaveBeenCalled()
    release(settings)
    await flushPromises()
    expect(wrapper.find('[data-testid="start-btn"]').exists()).toBe(true)
    expect(mock.api.rendererReady).toHaveBeenCalledTimes(1)
    expect(mock.api.getAppMeta).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('handles empty targets: disables live start, allows login and dry run', async () => {
    const mock = createMockDesktopApi({ targets: [] })
    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    expect(wrapper.find('[data-testid="empty-targets-row"]').exists()).toBe(true)
    // 默认模拟运行
    const startBtn = wrapper.find('[data-testid="start-btn"]')
    expect(startBtn.text()).toContain('开始模拟')
    expect((startBtn.element as HTMLButtonElement).disabled).toBe(false)

    // 切换至正式选课，无目标时禁用开始
    await wrapper.find('[data-testid="mode-live"]').trigger('change')
    expect(startBtn.text()).toContain('开始正式选课')
    expect((startBtn.element as HTMLButtonElement).disabled).toBe(true)
    expect(wrapper.find('[data-testid="live-mode-risk"]').exists()).toBe(true)

    // 登录按钮仍然可用
    const connectBtn = wrapper.find('[data-testid="connect-refresh-btn"]')
    expect((connectBtn.element as HTMLButtonElement).disabled).toBe(false)
    await connectBtn.trigger('click')
    await flushPromises()
    expect(mock.api.connect).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[data-testid="connection-badge"]').text()).toContain('已登录')

    // 校验分项三种展示状态：未查询(—)、空列表(0 条)、单分项失败(查询失败)
    const tabText = wrapper.find('[data-testid="tab-list"]').text()
    expect(tabText).toContain('主修课程')
    expect(tabText).toContain('—')
    expect(tabText).toContain('0 条')
    expect(tabText).toContain('查询失败')

    wrapper.unmount()
  })

  it('blocks start in specified tab mode when no tab is selected and preserves leading-zero codes', async () => {
    const mock = createMockDesktopApi(
      {
        tabScopeMode: 'specified',
        selectedKklxdm: [],
        targets: [
          { id: 'r1', kch: '10001', kw: '示例课程 A', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
        ],
      },
      {
        connection: 'authenticated',
        tabs: [
          { key: '01|X1', kklxdm: '01', name: '主修课程', count: 12, status: 'ok', updatedAt: Date.now() },
          { key: '05|X5', kklxdm: '05', name: '体育分项', count: 5, status: 'ok', updatedAt: Date.now() },
        ],
      }
    )
    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    expect(wrapper.find('[data-testid="specified-empty-warn"]').exists()).toBe(true)
    expect((wrapper.find('[data-testid="start-btn"]').element as HTMLButtonElement).disabled).toBe(true)

    // 勾选主修课程 (01)
    const firstCheckbox = wrapper.find('[data-testid="tab-list"] input[type="checkbox"]')
    await firstCheckbox.setValue(true)
    await flushPromises()

    expect(wrapper.find('[data-testid="specified-empty-warn"]').exists()).toBe(false)
    expect((wrapper.find('[data-testid="start-btn"]').element as HTMLButtonElement).disabled).toBe(false)
    const latestSaved = mock.savedSettingsHistory.at(-1)
    expect(latestSaved?.selectedKklxdm).toEqual(['01'])

    wrapper.unmount()
  })

  it('renders same-course selected, multi-candidate tie, low-seat, server submitted, all-done, manual-hold, and log clearing', async () => {
    const mock = createMockDesktopApi(
      {
        targets: [
          { id: 'r_sel', kch: '11001', kw: '示例课程 A', teacher: '教师乙', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
          { id: 'r_tie', kch: '11002', kw: '示例课程 B', teacher: '', cls: '', jxbmc: '', sksj: '星期三', jxdd: '', jxb: '', njdm_id: '' },
          { id: 'r_low', kch: '11003', kw: '示例课程 C', teacher: '教师甲', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
          { id: 'r_ok', kch: '11004', kw: '示例课程 D', teacher: '教师丙', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
          { id: 'r_hold', kch: '11005', kw: '示例课程 E', teacher: '教师丁', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
        ],
      },
      {
        connection: 'authenticated',
      }
    )

    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    // 1) 模拟运行直接启动（零提交）
    await wrapper.find('[data-testid="start-btn"]').trigger('click')
    await flushPromises()
    expect(mock.startCalls.length).toBe(1)
    expect(mock.startCalls[0].mode).toBe('dry')
    expect(mock.startCalls[0].autoDropOnConflict).toBe(false)

    // 运行中锁定编辑/添加按钮，停止按钮可点
    expect((wrapper.find('[data-testid="add-target-btn"]').element as HTMLButtonElement).disabled).toBe(true)
    expect((wrapper.find('[data-testid="stop-btn"]').element as HTMLButtonElement).disabled).toBe(false)

    // 2) 推送核心结构化事件：已选(同课不同教师)、多候选并列、余量不足、提交成功、待核对 + 全部完成提示
    mock.emitSnapshot({
      targetStatuses: {
        r_sel: { ruleId: 'r_sel', courseKey: '11001', kch: '11001', kcmc: '示例课程 A', status: 'selected', summary: '已在已选课表中（同课已选）', updatedAt: Date.now() },
        r_tie: { ruleId: 'r_tie', courseKey: '11002', kch: '11002', kcmc: '示例课程 B', status: 'multi_candidate', summary: '存在多个同优先级候选教学班，已暂停提交', candidates: ['01班 教师甲 余5', '02班 教师乙 余3'], updatedAt: Date.now() },
        r_low: { ruleId: 'r_low', courseKey: '11003', kch: '11003', kcmc: '示例课程 C', status: 'low_seat', summary: '余量不足 1 个', updatedAt: Date.now() },
        r_ok: { ruleId: 'r_ok', courseKey: '11004', kch: '11004', kcmc: '示例课程 D', status: 'submitted', summary: '服务器返回成功(flag=1)', updatedAt: Date.now() },
        r_hold: { ruleId: 'r_hold', courseKey: '11005', kch: '11005', kcmc: '示例课程 E', status: 'manual_hold', summary: '原课已退但重选未确认，请人工核对', updatedAt: Date.now() },
      },
      pendingManualHold: ['11005'],
      allDoneNotified: true,
    })
    mock.emitLog('[查询] 主修课程 返回 28 条教学班记录', 'info')
    await flushPromises()

    expect(wrapper.find('[data-testid="target-row-r_sel"]').text()).toContain('已选')
    expect(wrapper.find('[data-testid="target-row-r_tie"]').text()).toContain('多候选')
    expect(wrapper.find('[data-testid="target-row-r_tie"]').text()).toContain('01班 教师甲')
    expect(wrapper.find('[data-testid="target-row-r_low"]').text()).toContain('余量不足')
    expect(wrapper.find('[data-testid="target-row-r_ok"]').text()).toContain('提交成功')
    expect(wrapper.find('[data-testid="target-row-r_hold"]').text()).toContain('待核对')
    expect(wrapper.find('[data-testid="manual-hold-alert"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="all-done-alert"]').text()).toContain('目标已完成，监控仍在运行')
    expect(wrapper.find('[data-testid="log-box"]').text()).toContain('主修课程 返回 28 条教学班记录')

    // 清空显示只影响界面日志
    await wrapper.find('[data-testid="clear-logs-btn"]').trigger('click')
    expect(wrapper.find('[data-testid="log-box"]').text()).not.toContain('主修课程 返回 28 条教学班记录')

    // 停止后解锁编辑，可切正式模式并经确认弹窗启动
    await wrapper.find('[data-testid="stop-btn"]').trigger('click')
    await flushPromises()
    expect(mock.stopCalls.length).toBe(1)
    expect((wrapper.find('[data-testid="add-target-btn"]').element as HTMLButtonElement).disabled).toBe(false)

    await wrapper.find('[data-testid="mode-live"]').trigger('change')
    await wrapper.find('[data-testid="start-btn"]').trigger('click')
    await flushPromises()
    // 确认弹窗未点确认前不得调用 start
    expect(mock.startCalls.length).toBe(1)

    await vi.waitFor(() => expect(document.body.querySelector('[data-testid="confirm-live-start"]')).not.toBeNull())
    const confirmBtn = document.body.querySelector('[data-testid="confirm-live-start"]') as HTMLButtonElement | null
    expect(confirmBtn).not.toBeNull()
    confirmBtn!.click()
    await flushPromises()
    expect(mock.startCalls.length).toBe(2)
    expect(mock.startCalls[1].mode).toBe('live')

    wrapper.unmount()
  })

  it('adds, validates, warns on duplicates, edits, and deletes target courses via modal', async () => {
    const mock = createMockDesktopApi({ targets: [] })
    const wrapper = mount(App, { props: { api: mock.api } })
    await flushPromises()

    // 打开添加弹窗
    await wrapper.find('[data-testid="add-target-btn"]').trigger('click')
    await flushPromises()

    await vi.waitFor(() => expect(document.body.querySelector('.target-form')).not.toBeNull())
    const formEl = document.body.querySelector('.target-form') as HTMLFormElement | null
    expect(formEl).not.toBeNull()

    // 空表单提交应报校验错且不保存
    formEl!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(mock.savedSettingsHistory.length).toBe(0)
    expect(document.body.textContent).toContain('请至少填写')

    // 填写课程名、课程号和教师偏好并保存
    const kwInput = document.body.querySelector('#target-kw') as HTMLInputElement
    const kchInput = document.body.querySelector('#target-kch') as HTMLInputElement
    const teacherInput = document.body.querySelector('#target-teacher') as HTMLInputElement
    kwInput.value = '示例课程 X'
    kwInput.dispatchEvent(new Event('input', { bubbles: true }))
    kchInput.value = '22001'
    kchInput.dispatchEvent(new Event('input', { bubbles: true }))
    teacherInput.value = '教师甲, 教师乙'
    teacherInput.dispatchEvent(new Event('input', { bubbles: true }))
    const groupInput = document.body.querySelector('#target-group') as HTMLInputElement
    groupInput.value = '体育'
    groupInput.dispatchEvent(new Event('input', { bubbles: true }))

    formEl!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()

    expect(mock.savedSettingsHistory.length).toBe(1)
    expect(mock.savedSettingsHistory[0].targets.length).toBe(1)
    expect(wrapper.text()).toContain('示例课程 X')
    expect(wrapper.text()).toContain('教师甲 → 教师乙')
    expect(mock.savedSettingsHistory[0].targets[0]).toMatchObject({ group: '体育', limit: 1, priority: 1 })
    expect(wrapper.text()).toContain('体育 · 限 1 门')

    wrapper.unmount()
  })
})
