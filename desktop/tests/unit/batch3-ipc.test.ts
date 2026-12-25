import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SettingsStore } from '../../electron/main/settings-store'
import { TaskController } from '../../electron/main/task-controller'
import type { ManagedWorkerHandle } from '../../electron/main/task-controller'
import {
  buildCoreConfig,
  DEFAULT_SETTINGS,
  isAllowedSenderUrl,
  sanitizeSettings,
  validateBaseUrl,
} from '../../electron/main/validation'
import type { DesktopSettings, LogEntry, StatusEvent } from '../../electron/shared/types'

const tempDirs: string[] = []
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-b3-'))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    try { fs.rmSync(d, { recursive: true, force: true }) } catch {}
  }
})

class FakeWorker implements ManagedWorkerHandle {
  public posted: any[] = []
  public killed = false
  private msgListeners: Array<(m: unknown) => void> = []
  private exitListeners: Array<(code: number) => void> = []

  postMessage(message: unknown): void {
    this.posted.push(message)
  }
  onMessage(listener: (message: unknown) => void): void {
    this.msgListeners.push(listener)
  }
  onExit(listener: (code: number) => void): void {
    this.exitListeners.push(listener)
  }
  kill(): void {
    this.killed = true
  }
  emitMessage(msg: unknown) {
    for (const l of this.msgListeners) l(msg)
  }
  emitExit(code: number) {
    for (const l of this.exitListeners) l(code)
  }
}

function makeSampleSettings(overrides?: Partial<DesktopSettings>): DesktopSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    base: 'https://jwgl.example.edu.cn/jwglxt',
    accountScope: 'stu_test',
    accountProfiles: ['stu_test'],
    targets: [
      {
        id: 'rule_1',
        kch: '12003190',
        kw: '示例课程A',
        teacher: '教师甲',
        cls: '',
        jxbmc: '',
        sksj: '',
        jxdd: '',
        jxb: '',
        njdm_id: '',
      },
    ],
    ...overrides,
  }
}

describe('Batch 3: Validation, SettingsStore, and TaskController IPC semantics', () => {
  it('enforces HTTPS URL, strips sensitive/unpersisted fields, and preserves leading-zero kklxdm', () => {
    expect(validateBaseUrl('http://jwgl.example.edu.cn').ok).toBe(false)
    expect(validateBaseUrl('https://jwgl.example.edu.cn/jwglxt/').normalized).toBe('https://jwgl.example.edu.cn/jwglxt')

    const store = new SettingsStore(makeTempDir())
    const saved = store.save({
      ...makeSampleSettings({ tabScopeMode: 'specified', selectedKklxdm: ['01', '05'] }),
      // 尝试注入敏感字段与不可持久化状态
      password: 'should-not-persist',
      dryRun: false,
      autoDropOnConflict: true,
      logFile: 'C:/Windows/evil.log',
    })
    expect(saved.ok).toBe(true)
    const rawDisk = fs.readFileSync(store.getFilePath(), 'utf8')
    expect(rawDisk).not.toContain('should-not-persist')
    expect(rawDisk).not.toContain('dryRun')
    expect(rawDisk).not.toContain('autoDropOnConflict')
    expect(rawDisk).not.toContain('evil.log')

    const loaded = store.load()
    expect(loaded.selectedKklxdm).toEqual(['01', '05'])

    // 自动模式省略 kklxdm；指定模式传保留前导零数组；指定模式全不选阻止开始
    const autoCfg = buildCoreConfig(makeSampleSettings({ tabScopeMode: 'auto', selectedKklxdm: ['01'] }), {
      mode: 'dry',
      autoDropOnConflict: false,
    })
    expect(autoCfg.ok).toBe(true)
    expect('kklxdm' in (autoCfg.cfg || {})).toBe(false)

    const specCfg = buildCoreConfig(makeSampleSettings({ tabScopeMode: 'specified', selectedKklxdm: ['01', '05'] }), {
      mode: 'live',
      autoDropOnConflict: false,
    })
    expect(specCfg.ok).toBe(true)
    expect(specCfg.cfg?.kklxdm).toEqual(['01', '05'])

    const emptySpecCfg = buildCoreConfig(makeSampleSettings({ tabScopeMode: 'specified', selectedKklxdm: [] }), {
      mode: 'dry',
      autoDropOnConflict: false,
    })
    expect(emptySpecCfg.ok).toBe(false)

    const liveNoTargets = buildCoreConfig(makeSampleSettings({ targets: [] }), {
      mode: 'live',
      autoDropOnConflict: false,
    })
    expect(liveNoTargets.ok).toBe(false)
  })

  it('rejects external IPC sender URLs and allows local renderer URLs', () => {
    expect(isAllowedSenderUrl('https://evil.example.com', 'http://localhost:5173')).toBe(false)
    expect(isAllowedSenderUrl('http://localhost:5173/index.html', 'http://localhost:5173')).toBe(true)
    expect(isAllowedSenderUrl('file:///C:/app/dist/index.html')).toBe(true)
  })

  it('handles mutex start, stale event discard, snapshot recovery, crash recovery with manualHold, and clean shutdown', async () => {
    const fakeWorker = new FakeWorker()
    const statuses: StatusEvent[] = []
    const logs: LogEntry[] = []

    const controller = new TaskController({
      createWorker: () => {
        queueMicrotask(() => fakeWorker.emitMessage({ type: 'ready' }))
        return fakeWorker
      },
      getDataDir: () => makeTempDir(),
      onStatus: (e) => statuses.push(e),
      onLog: (l) => logs.push(l),
    })

    const settings = makeSampleSettings()

    // 双击开始：第二次必须立即被互斥拒绝，只向 worker 发送 1 次 start
    const p1 = controller.start(settings, { mode: 'live', autoDropOnConflict: false })
    const r2 = await controller.start(settings, { mode: 'live', autoDropOnConflict: false })
    expect(r2.ok).toBe(false)

    await new Promise((r) => setTimeout(r, 15))
    expect(fakeWorker.posted.filter((m) => m.command === 'start').length).toBe(1)
    const startMsg = fakeWorker.posted[0]
    fakeWorker.emitMessage({
      type: 'response',
      requestId: startMsg.requestId,
      ok: true,
      result: { started: true, runId: startMsg.runId },
    })
    const r1 = await p1
    expect(r1.ok).toBe(true)
    const runId1 = r1.runId!

    // 发送当前任务事件（含 manual_hold）与旧任务伪造事件
    fakeWorker.emitMessage({
      type: 'event',
      runId: runId1,
      event: {
        type: 'target_status',
        ruleId: 'rule_1',
        courseKey: '12003190',
        kch: '12003190',
        kcmc: '示例课程A',
        status: 'manual_hold',
        summary: '原课已退但重选未确认，请人工核对',
        ts: Date.now(),
      },
    })
    fakeWorker.emitMessage({
      type: 'event',
      runId: 'stale_run_old',
      event: {
        type: 'phase',
        phase: 'idle',
        message: '旧任务绝不能覆盖当前状态',
      },
    })
    fakeWorker.emitMessage({
      type: 'event',
      runId: runId1,
      event: { type: 'log', level: 'info', msg: '正在检查分项', ts: Date.now() },
    })

    // 刷新页面用快照恢复
    const snap = controller.getSnapshot()
    expect(snap.busy).toBe(true)
    expect(snap.runId).toBe(runId1)
    expect(snap.phaseMessage).not.toContain('旧任务')
    expect(snap.targetStatuses['rule_1'].status).toBe('manual_hold')
    expect(snap.pendingManualHold).toContain('12003190')
    expect(snap.logs.some((l) => l.msg === '正在检查分项')).toBe(true)
    expect(logs.length).toBeGreaterThan(0)
    expect(statuses.length).toBeGreaterThan(0)

    // 任务进程异常退出：解除忙碌状态，但必须保留待核对提示
    fakeWorker.emitExit(1)
    const afterCrash = controller.getSnapshot()
    expect(afterCrash.busy).toBe(false)
    expect(afterCrash.phase).toBe('error')
    expect(afterCrash.pendingManualHold).toContain('12003190')
  })

  it('kills active worker on shutdown so window close leaves no orphan process', async () => {
    const fakeWorker = new FakeWorker()
    const controller = new TaskController({
      createWorker: () => {
        queueMicrotask(() => fakeWorker.emitMessage({ type: 'ready' }))
        return fakeWorker
      },
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
    })

    const settings = makeSampleSettings()
    const pStart = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const startMsg = fakeWorker.posted[0]
    fakeWorker.emitMessage({
      type: 'response',
      requestId: startMsg.requestId,
      ok: true,
      result: { started: true, runId: startMsg.runId },
    })
    await pStart

    const pShutdown = controller.shutdown()
    await new Promise((r) => setTimeout(r, 15))
    const stopMsg = fakeWorker.posted.find((m) => m.command === 'stop')
    expect(stopMsg).toBeTruthy()
    fakeWorker.emitMessage({
      type: 'response',
      requestId: stopMsg.requestId,
      ok: true,
      result: { stopped: true },
    })
    await pShutdown
    expect(fakeWorker.killed).toBe(true)
    expect(controller.getSnapshot().busy).toBe(false)
  })
})
