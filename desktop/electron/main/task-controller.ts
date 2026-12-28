// 为 main/index.ts 串行调度 worker/runner.cjs，输入为档案配置和运行参数，输出状态快照、日志与结果。
// 依据 shared/types 和 grab.js 事件按 runId 合并数据，停止清理完成后才允许新任务。
import fs from 'node:fs'
import { COUNT_FILE, TabCountCache } from './tab-count-cache'
import path from 'node:path'
import type {
  ClearManualHoldResult,
  ConnectResult,
  DesktopSettings,
  LogEntry,
  ManualHoldRecord,
  RefreshTabsOptions,
  RefreshTabsResult,
  ScopeInfo,
  StartRunParams,
  ScheduleRunParams,
  StartRunResult,
  StatusEvent,
  StatusSnapshot,
  StopRunResult,
  TabInfo,
  TargetStatusRecord,
} from '../shared/types'
import { buildCoreConfig, validateBaseUrl } from './validation'
import {
  createEmptyScopeInfo,
  inspectManualHoldsInDir,
  isSameCourseIdentity,
  normalizeManualHoldRecord,
  removeManualHoldInDir,
  resolveScope,
  upsertManualHoldInDir,
} from './scope-store'
import type { ManualHoldsLoadResult, ResolvedScope } from './scope-store'

export interface ManagedWorkerHandle {
  postMessage(message: unknown): void
  onMessage(listener: (message: unknown) => void): void
  onExit(listener: (code: number) => void): void
  kill(): void
}

export type WorkerFactory = () => ManagedWorkerHandle

interface PendingRequest {
  workerId: number
  resolve: (value: { ok: boolean; result?: unknown; error?: string }) => void
  timer: ReturnType<typeof setTimeout>
}

interface WorkerRecord {
  id: number
  handle: ManagedWorkerHandle
  ready: boolean
  exited: boolean
  exitCode: number | null
  unconfirmedExit: boolean
  unconfirmedReason: string
  readyPromise: Promise<void>
  exitPromise: Promise<number>
}

interface ActiveRunState {
  runId: string
  operation: 'connect' | 'refreshTabs' | 'run'
  beepEnabled: boolean
  cancelled: boolean
  cancelReason: string
  dispatched: boolean
  finished: boolean
  stopping: boolean
  cancelPromise: Promise<void>
  resolveCancel: () => void
  cleanupPromise: Promise<void>
  resolveCleanup: () => void
  stopPromise: Promise<StopRunResult> | null
}

const MAX_LOGS = 500
const DEFAULT_STOP_TIMEOUT_MS = 10000
const DEFAULT_KILL_CONFIRM_TIMEOUT_MS = 3000

export function createInitialSnapshot(): StatusSnapshot {
  return {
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
    activeScope: createEmptyScopeInfo(),
    allDoneNotified: false,
    lastError: '',
    logs: [],
    scheduledAt: null,
  }
}

function waitWithTimeout<T>(promise: Promise<T>, ms: number): Promise<{ timedOut: boolean; value?: T }> {
  return new Promise((resolve) => {
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        resolve({ timedOut: true })
      }
    }, ms)
    promise.then(
      (value) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({ timedOut: false, value })
        }
      },
      () => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({ timedOut: false })
        }
      }
    )
  })
}

export class TaskController {
  private readonly createWorker: WorkerFactory
  private readonly getDataDir: () => string
  private readonly allowLocalHttp: boolean
  private readonly onStatusEmit: (event: StatusEvent) => void
  private readonly onLogEmit: (entry: LogEntry) => void
  private readonly onBeep?: () => void
  private readonly stopTimeoutMs: number
  private readonly killConfirmTimeoutMs: number

  private workerRec: WorkerRecord | null = null
  private workerSeq = 0
  private pendingRequests = new Map<string, PendingRequest>()
  private runSeq = 0
  private reqSeq = 0
  private eventSeq = 0
  private snapshot: StatusSnapshot = createInitialSnapshot()
  private activeRun: ActiveRunState | null = null
  private activeResolvedScope: ResolvedScope | null = null
  private counts = new TabCountCache()
  private shuttingDown = false
  private scheduledTimer: ReturnType<typeof setTimeout> | null = null
  private scheduledRequest: {
    runId: string
    settings: DesktopSettings
    params: StartRunParams
    scheduledAt: number
  } | null = null

  constructor(opts: {
    createWorker: WorkerFactory
    getDataDir: () => string
    allowLocalHttp?: boolean
    onStatus: (event: StatusEvent) => void
    onLog: (entry: LogEntry) => void
    onBeep?: () => void
    stopTimeoutMs?: number
    killConfirmTimeoutMs?: number
  }) {
    this.createWorker = opts.createWorker
    this.getDataDir = opts.getDataDir
    this.allowLocalHttp = !!opts.allowLocalHttp
    this.onStatusEmit = opts.onStatus
    this.onLogEmit = opts.onLog
    this.onBeep = opts.onBeep
    this.stopTimeoutMs = Math.max(50, opts.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS)
    this.killConfirmTimeoutMs = Math.max(50, opts.killConfirmTimeoutMs ?? DEFAULT_KILL_CONFIRM_TIMEOUT_MS)
  }

  getSnapshot(): StatusSnapshot {
    return structuredClone(this.snapshot)
  }

  private hasUnconfirmedWorker(): boolean {
    return Boolean(this.workerRec && !this.workerRec.exited && this.workerRec.unconfirmedExit)
  }

  hasActiveResources(): boolean {
    return Boolean(
      this.activeRun ||
      this.snapshot.busy ||
      this.hasUnconfirmedWorker() ||
      (this.workerRec && !this.workerRec.exited) ||
      Boolean(this.scheduledRequest)
    )
  }

  private toPublicScope(resolved: ResolvedScope): ScopeInfo {
    return {
      base: resolved.base,
      normalizedBase: resolved.normalizedBase,
      accountScope: resolved.accountScope,
      scopeId: resolved.scopeId,
      confirmed: resolved.confirmed,
      legacyDefaultExists: resolved.legacyDefaultExists,
    }
  }

  private refreshManualHoldsFromDisk(storageDir: string): ManualHoldsLoadResult {
    const inspected = inspectManualHoldsInDir(storageDir, true)
    if (inspected.corrupted) {
      this.snapshot.manualHolds = []
      this.snapshot.pendingManualHold = []
      this.snapshot.manualHoldStorageError =
        inspected.error || '待核对记录文件损坏或不可读，已保留原件并阻止本档案正式选课'
      this.snapshot.lastError = this.snapshot.manualHoldStorageError
      return inspected
    }
    this.snapshot.manualHolds = inspected.holds
    this.snapshot.pendingManualHold = inspected.holds.map((h) => h.kch || h.kch_id || h.holdId)
    this.snapshot.manualHoldStorageError = ''
    return inspected
  }

  syncScope(settings: DesktopSettings): ScopeInfo {
    const resolved = resolveScope(this.getDataDir(), settings.base, settings.accountScope)
    const prevScopeId = this.activeResolvedScope?.scopeId || ''
    const prevConfirmed = this.activeResolvedScope?.confirmed || false
    const scopeChanged = prevScopeId !== resolved.scopeId || prevConfirmed !== resolved.confirmed

    this.activeResolvedScope = resolved
    this.snapshot.activeScope = this.toPublicScope(resolved)

    if (scopeChanged) {
      this.counts = new TabCountCache(resolved.confirmed ? resolved.storageDir : '')
      // 切换站点或账号后清除旧登录标记、分项、查询时间、目标状态和日志显示
      this.snapshot.connection = 'disconnected'
      this.snapshot.tabs = []
      this.snapshot.tabsDiscoveredAt = null
      this.snapshot.lastQueryAt = null
      this.snapshot.currentTabName = ''
      this.snapshot.targetStatuses = {}
      this.snapshot.allDoneNotified = false
      this.snapshot.lastError = ''
      this.snapshot.logs = []
      if (!this.snapshot.busy) {
        this.snapshot.phase = 'idle'
        this.snapshot.phaseMessage = ''
      }
      this.refreshManualHoldsFromDisk(resolved.confirmed ? resolved.storageDir : '')
      this.emitStatus('scope_changed', this.snapshot.runId || 'scope', {
        scope: this.snapshot.activeScope,
      })
    } else if (resolved.confirmed && resolved.storageDir) {
      this.refreshManualHoldsFromDisk(resolved.storageDir)
    }

    return this.toPublicScope(resolved)
  }

  private persistHoldRecord(raw: {
    holdId?: string
    kch_id?: string
    kch?: string
    kcmc?: string
    jxb_id?: string
    ruleId?: string
    reason?: string
    ts?: number
  }) {
    const rec = normalizeManualHoldRecord({
      holdId: raw.holdId || raw.kch_id || raw.kch || raw.kcmc,
      kch_id: raw.kch_id || '',
      kch: raw.kch || '',
      kcmc: raw.kcmc || '',
      jxb_id: raw.jxb_id || '',
      status: 'manual_hold',
      reason: raw.reason || '存在未确认的选/退课操作，请登录教务系统核对课表',
      createdAt: raw.ts || Date.now(),
      updatedAt: raw.ts || Date.now(),
      ruleId: raw.ruleId || '',
    })
    if (!rec) return
    const storageDir = this.activeResolvedScope?.confirmed ? this.activeResolvedScope.storageDir : ''
    if (storageDir) {
      try {
        const updated = upsertManualHoldInDir(storageDir, rec)
        this.snapshot.manualHolds = updated
        this.snapshot.pendingManualHold = updated.map((h) => h.kch || h.kch_id || h.holdId)
        return
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        this.snapshot.lastError = `保存待核对记录失败：${msg}`
      }
    }
    const idx = this.snapshot.manualHolds.findIndex((h) => isSameCourseIdentity(h, rec))
    if (idx >= 0) this.snapshot.manualHolds[idx] = { ...this.snapshot.manualHolds[idx], ...rec }
    else this.snapshot.manualHolds.push(rec)
    this.recordHoldKey(rec.kch || rec.kch_id || rec.holdId)
  }

  private findHoldForTargetRule(
    rule: { id?: string; kch?: string; kw?: string; jxb?: string },
    holds: ManualHoldRecord[]
  ): ManualHoldRecord | null {
    const ruleKch = String(rule.kch || '').trim()
    const ruleJxb = String(rule.jxb || '').trim().toUpperCase()
    for (const h of holds) {
      if (
        ruleKch &&
        (ruleKch === String(h.kch || '').trim() ||
          ruleKch === String(h.kch_id || '').trim() ||
          ruleKch === String(h.holdId || '').trim())
      ) {
        return h
      }
      if (ruleJxb && h.jxb_id && ruleJxb === h.jxb_id.toUpperCase()) {
        return h
      }
    }
    return null
  }

  clearSession(scopeId: string) {
    if (this.hasUnconfirmedWorker() || this.activeRun || this.snapshot.busy || this.snapshot.phase === 'stopping') {
      return { ok: false, error: '请先停止当前任务，等待清理完成后再清除登录状态。' }
    }
    const scope = this.activeResolvedScope
    if (!scope?.confirmed || !scope.storageDir || scope.scopeId !== scopeId) {
      return { ok: false, error: '当前档案已变更或尚未确认，请重新选择。' }
    }
    try {
      fs.rmSync(path.join(scope.storageDir, 'state.json'), { force: true })
    } catch {
      return { ok: false, error: '无法清除登录状态，请检查档案目录的写入权限。' }
    }
    let error = ''
    try {
      fs.rmSync(path.join(scope.storageDir, COUNT_FILE), { force: true })
      fs.rmSync(path.join(scope.storageDir, 'templates.json'), { force: true })
    } catch {
      error = '登录状态已清除，但查询缓存清理失败，请检查文件占用后重试。'
    }
    this.counts = new TabCountCache(scope.storageDir)
    this.snapshot = {
      ...createInitialSnapshot(),
      activeScope: this.snapshot.activeScope,
      manualHolds: this.snapshot.manualHolds,
      pendingManualHold: this.snapshot.pendingManualHold,
      manualHoldStorageError: this.snapshot.manualHoldStorageError,
      logs: this.snapshot.logs,
    }
    this.emitStatus('session_cleared', 'session')
    return { ok: !error, error, snapshot: this.getSnapshot() }
  }

  async clearManualHold(holdId: string): Promise<ClearManualHoldResult> {
    if (this.hasUnconfirmedWorker() || this.activeRun || this.snapshot.busy) {
      return { ok: false, error: '任务运行或停止清理期间禁止解除待核对，请先停止并确认任务进程已退出' }
    }
    const target = String(holdId || '').trim()
    if (!target) {
      return { ok: false, error: '请指定需要解除的待核对课程标识' }
    }
    const scope = this.activeResolvedScope
    if (!scope?.confirmed || !scope.storageDir) {
      return { ok: false, error: '当前未确认本地账号档案，无法解除待核对记录' }
    }
    const inspected = inspectManualHoldsInDir(scope.storageDir, false)
    if (inspected.corrupted) {
      this.snapshot.manualHoldStorageError = inspected.error || '待核对记录文件已损坏'
      return {
        ok: false,
        error: inspected.error || '待核对记录文件不可读或已损坏，已保留原件，请先核对课表并手动处理损坏文件',
      }
    }
    try {
      const nextHolds = removeManualHoldInDir(scope.storageDir, target)
      this.snapshot.manualHolds = nextHolds
      this.snapshot.pendingManualHold = nextHolds.map((h) => h.kch || h.kch_id || h.holdId)
      // 清除界面上对应条目的旧 manual_hold 状态，并确保恢复默认模拟模式，绝不自动启动正式任务
      for (const [k, rec] of Object.entries(this.snapshot.targetStatuses)) {
        if (
          rec.status === 'manual_hold' &&
          (rec.courseKey === target || rec.kch === target || k === target || !nextHolds.some((h) => isSameCourseIdentity(h, { kch: rec.kch, holdId: rec.courseKey })))
        ) {
          delete this.snapshot.targetStatuses[k]
        }
      }
      this.snapshot.mode = 'dry'
      this.snapshot.autoDropOnConflict = false
      this.emitStatus('manual_hold_cleared', this.snapshot.runId || 'manual_hold', { holdId: target })
      return { ok: true, snapshot: this.getSnapshot() }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, error: `解除待核对失败：${msg}` }
    }
  }

  private nextRunId(prefix: string): string {
    this.runSeq += 1
    return `${prefix}_${this.runSeq}_${Date.now()}`
  }

  private nextRequestId(): string {
    this.reqSeq += 1
    return `req_${this.reqSeq}_${Date.now()}`
  }

  private createRunState(
    runId: string,
    operation: 'connect' | 'refreshTabs' | 'run',
    beepEnabled: boolean
  ): ActiveRunState {
    let resolveCancel!: () => void
    const cancelPromise = new Promise<void>((resolve) => {
      resolveCancel = resolve
    })
    let resolveCleanup!: () => void
    const cleanupPromise = new Promise<void>((resolve) => {
      resolveCleanup = resolve
    })
    return {
      runId,
      operation,
      beepEnabled,
      cancelled: false,
      cancelReason: '',
      dispatched: false,
      finished: false,
      stopping: false,
      cancelPromise,
      resolveCancel,
      cleanupPromise,
      resolveCleanup,
      stopPromise: null,
    }
  }

  private finalizeRun(run: ActiveRunState) {
    // 停止或过期时也保留已经成功的各项计数，绝不从这里写入会话文件。
    if (this.activeRun === run && run.operation === 'refreshTabs') {
      delete this.snapshot.refreshProgress
      try {
        this.counts.flush()
      } catch {
        this.pushLog(run.runId, 'warn', '分项计数未能写入本地，本次仍可查看。')
      }
    }
    if (!run.finished) {
      run.finished = true
    }
    run.resolveCleanup()
    if (this.activeRun === run) {
      this.activeRun = null
    }
  }

  private emitStatus(type: string, runId: string, payload?: Record<string, unknown>) {
    this.eventSeq += 1
    const evt: StatusEvent = {
      runId,
      seq: this.eventSeq,
      ts: Date.now(),
      type,
      snapshot: this.getSnapshot(),
      payload,
    }
    this.onStatusEmit(evt)
  }

  private pushLog(runId: string, level: string, msg: string, ts?: number) {
    this.eventSeq += 1
    const entry: LogEntry = {
      runId,
      seq: this.eventSeq,
      ts: ts || Date.now(),
      level: level || 'info',
      msg: String(msg ?? ''),
    }
    this.snapshot.logs.push(entry)
    if (this.snapshot.logs.length > MAX_LOGS) {
      this.snapshot.logs.splice(0, this.snapshot.logs.length - MAX_LOGS)
    }
    this.onLogEmit(entry)
  }

  private recordHoldKey(holdKey: string) {
    const k = String(holdKey || '').trim()
    if (k && !this.snapshot.pendingManualHold.includes(k)) {
      this.snapshot.pendingManualHold.push(k)
    }
  }

  private ensureWorker(): Promise<WorkerRecord> {
    if (this.workerRec && !this.workerRec.exited) {
      if (this.workerRec.unconfirmedExit) {
        return Promise.reject(
          new Error(
            this.workerRec.unconfirmedReason ||
              '上一轮任务进程尚未确认退出，禁止创建新进程'
          )
        )
      }
      const existing = this.workerRec
      return existing.readyPromise.then(() => {
        if (existing.exited || existing.unconfirmedExit || this.workerRec !== existing) {
          throw new Error('任务进程未就绪')
        }
        return existing
      })
    }

    const handle = this.createWorker()
    let resolveExit!: (code: number) => void
    const exitPromise = new Promise<number>((resolve) => {
      resolveExit = resolve
    })

    const rec: WorkerRecord = {
      id: ++this.workerSeq,
      handle,
      ready: false,
      exited: false,
      exitCode: null,
      unconfirmedExit: false,
      unconfirmedReason: '',
      readyPromise: Promise.resolve(),
      exitPromise,
    }

    rec.readyPromise = new Promise<void>((resolve, reject) => {
      let settled = false
      const readyTimer = setTimeout(() => {
        if (!settled) {
          settled = true
          reject(new Error('任务进程启动超时'))
        }
      }, 15000)

      handle.onMessage((raw: unknown) => {
        if (!raw || typeof raw !== 'object') return
        const msg = raw as Record<string, unknown>
        if (msg.type === 'ready') {
          rec.ready = true
          if (!settled) {
            settled = true
            clearTimeout(readyTimer)
            resolve()
          }
          return
        }
        if (msg.type === 'response') {
          const reqId = String(msg.requestId || '')
          const pending = this.pendingRequests.get(reqId)
          if (pending && pending.workerId === rec.id) {
            clearTimeout(pending.timer)
            this.pendingRequests.delete(reqId)
            pending.resolve({
              ok: Boolean(msg.ok),
              result: msg.result,
              error: msg.error ? String(msg.error) : undefined,
            })
          }
          return
        }
        if (msg.type === 'event') {
          this.handleWorkerEvent(String(msg.runId || ''), msg.event as Record<string, unknown>)
          return
        }
        if (msg.type === 'run_finished') {
          if (this.workerRec !== rec) return
          this.handleRunFinished(
            String(msg.runId || ''),
            Boolean(msg.ok),
            msg.error ? String(msg.error) : undefined
          )
        }
      })

      handle.onExit((code: number) => {
        if (rec.exited) return
        clearTimeout(readyTimer)
        rec.exited = true
        rec.exitCode = code
        resolveExit(code)
        if (!settled) {
          settled = true
          reject(new Error(`任务进程启动失败（退出码 ${code}）`))
        }
        for (const [reqId, pending] of this.pendingRequests.entries()) {
          if (pending.workerId !== rec.id) continue
          clearTimeout(pending.timer)
          this.pendingRequests.delete(reqId)
          pending.resolve({ ok: false, error: `任务进程异常退出（退出码 ${code}）` })
        }
        const isCurrentWorker = this.workerRec === rec
        if (!isCurrentWorker) {
          // 迟到的旧进程退出事件绝不影响新轮次与新进程
          return
        }
        const wasUnconfirmed = rec.unconfirmedExit
        rec.unconfirmedExit = false
        rec.unconfirmedReason = ''
        this.workerRec = null
        this.snapshot.unconfirmedWorkerExit = false

        const curRun = this.activeRun
        if (curRun) {
          const activeRunId = curRun.runId
          const wasStopping = curRun.stopping || curRun.cancelled || wasUnconfirmed
          this.finalizeRun(curRun)
          if (this.snapshot.busy || this.snapshot.phase === 'stopping' || wasUnconfirmed) {
            const hadHolds = this.snapshot.pendingManualHold.length > 0
            this.snapshot.busy = false
            this.snapshot.operation = 'none'
            if (wasUnconfirmed) {
              this.snapshot.phase = 'stopped'
              this.snapshot.phaseMessage = hadHolds
                ? '原任务进程已确认退出，已恢复正常（仍有待人工核对课程，请登录教务系统确认课表）'
                : '原任务进程已确认退出，互斥锁定已解除'
              this.snapshot.lastError = ''
            } else if (wasStopping) {
              this.snapshot.phase = 'stopped'
              this.snapshot.phaseMessage = hadHolds
                ? '任务已停止，仍有待人工核对课程，请登录教务系统确认课表'
                : (curRun.cancelReason || '任务已停止')
            } else {
              this.snapshot.phase = code === 0 ? 'stopped' : 'error'
              this.snapshot.phaseMessage = hadHolds
                ? '任务进程已退出，仍有待人工核对课程，请登录教务系统确认课表'
                : code === 0
                  ? '任务已停止'
                  : `任务进程异常退出（退出码 ${code}）`
              if (code !== 0) {
                this.snapshot.lastError = this.snapshot.phaseMessage
              }
            }
            this.pushLog(activeRunId, code === 0 || wasStopping ? 'warn' : 'err', this.snapshot.phaseMessage)
            this.emitStatus('worker_exit', activeRunId, { code, recoveredFromUnconfirmedExit: wasUnconfirmed })
          }
        } else if (wasUnconfirmed) {
          const hadHolds = this.snapshot.pendingManualHold.length > 0
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = hadHolds
            ? '原任务进程已确认退出，已恢复正常（仍有待人工核对课程，请登录教务系统确认课表）'
            : '原任务进程已确认退出，互斥锁定已解除'
          this.snapshot.lastError = ''
          const runId = this.snapshot.runId || 'worker_exit'
          this.pushLog(runId, 'warn', this.snapshot.phaseMessage)
          this.emitStatus('worker_exit', runId, { code, recoveredFromUnconfirmedExit: true })
        }
      })
    })

    // 防止在取消或退出后出现未捕获的 rejection
    rec.readyPromise.catch(() => {})
    this.workerRec = rec

    return rec.readyPromise.then(() => {
      if (rec.exited || rec.unconfirmedExit || this.workerRec !== rec) {
        throw new Error('任务进程未就绪')
      }
      return rec
    })
  }

  private async waitForWorkerOrCancel(run: ActiveRunState): Promise<WorkerRecord | null> {
    const workerPromise = this.ensureWorker()
    const outcome = await Promise.race([
      workerPromise.then((rec) => ({ kind: 'worker' as const, rec })),
      run.cancelPromise.then(() => ({ kind: 'cancelled' as const })),
    ])
    if (outcome.kind === 'cancelled' || run.cancelled || this.activeRun !== run) {
      workerPromise.catch(() => {})
      return null
    }
    return outcome.rec
  }

  private sendCommand(
    workerRec: WorkerRecord,
    payload: Record<string, unknown>,
    timeoutMs = 30000
  ): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    const requestId = this.nextRequestId()
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(requestId)
        resolve({ ok: false, error: '等待任务进程响应超时' })
      }, timeoutMs)
      this.pendingRequests.set(requestId, { workerId: workerRec.id, resolve, timer })
      workerRec.handle.postMessage({ ...payload, requestId })
    })
  }

  // 严格丢弃旧任务或已终止任务的迟到运行状态，但始终保留待核对结果
  handleWorkerEvent(runId: string, evt: Record<string, unknown> | undefined) {
    if (!evt || typeof evt !== 'object') return
    const type = String(evt.type || '')
    const ts = typeof evt.ts === 'number' ? evt.ts : Date.now()

    const isCurrentActive = Boolean(
      this.activeRun &&
      this.activeRun.runId === runId &&
      !this.activeRun.finished
    )

    // 即使任务已停止/迟到，必须保留任何待核对结果，绝不丢失未决风险提示
    if (!isCurrentActive) {
      let retainedHold = false
      if (type === 'target_status' && String(evt.status || '') === 'manual_hold') {
        const ruleId = String(evt.ruleId || '')
        const key = ruleId || String(evt.courseKey || '')
        const holdKey = String(evt.courseKey || evt.kch || key)
        if (holdKey) {
          this.persistHoldRecord({
            holdId: String(evt.kch_id || holdKey),
            kch_id: String(evt.kch_id || ''),
            kch: String(evt.kch || ''),
            kcmc: String(evt.kcmc || ''),
            ruleId,
            reason: String(evt.summary || '请人工核对课表'),
            ts: typeof evt.updatedAt === 'number' ? evt.updatedAt : ts,
          })
          retainedHold = true
        }
        if (key) {
          this.snapshot.targetStatuses[key] = {
            ruleId,
            courseKey: String(evt.courseKey || ''),
            kch: String(evt.kch || ''),
            kcmc: String(evt.kcmc || ''),
            status: 'manual_hold',
            summary: String(evt.summary || '请人工核对课表'),
            updatedAt: typeof evt.updatedAt === 'number' ? evt.updatedAt : ts,
          }
        }
      } else if (type === 'stopped' && Array.isArray(evt.pendingManualHold)) {
        for (const h of evt.pendingManualHold) {
          const s = String(h)
          if (s) {
            this.persistHoldRecord({ holdId: s, kch: s, reason: '任务停止时存在未决操作，请人工核对课表', ts })
            retainedHold = true
          }
        }
      } else if (
        type === 'submit_result' &&
        (String(evt.outcome || '') === 'uncertain' || String(evt.outcome || '') === 'manual_hold')
      ) {
        const holdKey = String(evt.courseKey || evt.kch || '')
        if (holdKey) {
          this.persistHoldRecord({
            holdId: String(evt.kch_id || holdKey),
            kch_id: String(evt.kch_id || ''),
            kch: String(evt.kch || ''),
            kcmc: String(evt.kcmc || ''),
            ruleId: String(evt.ruleId || ''),
            reason: String(evt.message || '提交结果未确认，请人工核对课表'),
            ts,
          })
          retainedHold = true
        }
      }
      if (retainedHold) {
        this.emitStatus('manual_hold_retained', runId, evt)
      }
      return
    }

    if (type === 'beep') {
      if (this.activeRun?.beepEnabled && !this.activeRun.cancelled && this.onBeep) {
        this.onBeep()
      }
      return
    }
    if (type === 'log') {
      this.pushLog(runId, String(evt.level || 'info'), String(evt.msg || ''), ts)
      return
    }
    if (type === 'phase') {
      const phase = String(evt.phase || 'idle') as StatusSnapshot['phase']
      // 正在停止期间禁止迟到的 running 覆盖 stopping
      if (this.activeRun?.stopping && phase !== 'stopping' && phase !== 'stopped' && phase !== 'error') {
        return
      }
      this.snapshot.phase = phase
      this.snapshot.phaseMessage = String(evt.message || '')
      this.emitStatus('phase', runId, evt)
      return
    }
    if (type === 'login') {
      if (this.activeRun?.stopping) return
      const st = String(evt.status || '')
      if (st === 'waiting' || st === 'relogin') this.snapshot.connection = 'connecting'
      else if (st === 'authenticated') this.snapshot.connection = 'authenticated'
      else if (st === 'waiting_open') this.snapshot.connection = 'waiting_open'
      else if (st === 'expired') this.snapshot.connection = 'expired'
      else if (st === 'required' || st === 'failed') {
        if (this.snapshot.connection !== 'authenticated') {
          this.snapshot.connection = 'disconnected'
        }
      }
      this.emitStatus('login', runId, evt)
      return
    }
    if (type === 'tabs') {
      if (this.activeRun?.stopping) return
      if (Array.isArray(evt.tabs)) {
        this.snapshot.tabs = (evt.tabs as TabInfo[]).map(tab => this.counts.merge(tab))
        this.snapshot.tabsDiscoveredAt = typeof evt.discoveredAt === 'number' ? evt.discoveredAt : ts
      }
      this.emitStatus('tabs', runId, evt)
      return
    }
    // 等待切换期间也展示进度，最终快照到达前逐项更新。
    if (type === 'tab_query_start' && this.activeRun?.operation === 'refreshTabs') {
      if (this.activeRun.stopping) return
      this.snapshot.refreshProgress = {
        activeKey: String(evt.tabKey), completed: Number(evt.completed), total: Number(evt.total),
      }
      this.emitStatus('tab_query_start', runId, evt)
      return
    }
    if (type === 'tab_query') {
      if (this.activeRun?.stopping) return
      const tabKey = String(evt.tabKey || '')
      const tabName = String(evt.name || '')
      this.snapshot.lastQueryAt = typeof evt.updatedAt === 'number' ? evt.updatedAt : ts
      if (tabName) this.snapshot.currentTabName = tabName
      const idx = this.snapshot.tabs.findIndex((t) => t.key === tabKey)
      const updatedTab: TabInfo = {
        key: tabKey,
        kklxdm: String(evt.kklxdm || ''),
        name: tabName || `类别${String(evt.kklxdm || '')}`,
        count: typeof evt.count === 'number' ? evt.count : null,
        status: (String(evt.status || 'idle') as TabInfo['status']),
        updatedAt: typeof evt.updatedAt === 'number' ? evt.updatedAt : ts,
        error: evt.error ? String(evt.error) : '',
      }
      const merged = this.counts.merge(updatedTab)
      if (idx >= 0) this.snapshot.tabs[idx] = merged
      else this.snapshot.tabs.push(merged)
      const progress = this.snapshot.refreshProgress
      if (progress && progress.activeKey === tabKey) {
        progress.completed++
        progress.activeKey = ''
      }
      this.emitStatus('tab_query', runId, evt)
      return
    }
    if (type === 'target_status') {
      const ruleId = String(evt.ruleId || '')
      const key = ruleId || String(evt.courseKey || '')
      if (key) {
        const rec: TargetStatusRecord = {
          ruleId,
          courseKey: String(evt.courseKey || ''),
          kch: String(evt.kch || ''),
          kcmc: String(evt.kcmc || ''),
          status: String(evt.status || 'waiting') as TargetStatusRecord['status'],
          summary: String(evt.summary || ''),
          candidates: Array.isArray(evt.candidates) ? evt.candidates.map(String) : undefined,
          updatedAt: typeof evt.updatedAt === 'number' ? evt.updatedAt : ts,
        }
        this.snapshot.targetStatuses[key] = rec
        if (rec.status === 'manual_hold') {
          this.persistHoldRecord({
            holdId: String(evt.kch_id || rec.courseKey || rec.kch || key),
            kch_id: String(evt.kch_id || ''),
            kch: rec.kch,
            kcmc: rec.kcmc,
            ruleId: rec.ruleId,
            reason: rec.summary || '存在未确认的选/退课操作，请人工核对课表',
            ts: rec.updatedAt,
          })
        }
      }
      this.emitStatus('target_status', runId, evt)
      return
    }
    if (
      type === 'submit_result' &&
      (String(evt.outcome || '') === 'uncertain' || String(evt.outcome || '') === 'manual_hold')
    ) {
      this.persistHoldRecord({
        holdId: String(evt.kch_id || evt.courseKey || evt.kch || ''),
        kch_id: String(evt.kch_id || ''),
        kch: String(evt.kch || ''),
        kcmc: String(evt.kcmc || ''),
        ruleId: String(evt.ruleId || ''),
        reason: String(evt.message || '提交结果未确认，请人工核对课表'),
        ts,
      })
      this.emitStatus('submit_result', runId, evt)
      return
    }
    if (type === 'all_done') {
      this.snapshot.allDoneNotified = true
      this.emitStatus('all_done', runId, evt)
      return
    }
    if (type === 'error') {
      this.snapshot.lastError = String(evt.message || '运行发生错误')
      this.emitStatus('error', runId, evt)
      return
    }
    if (type === 'stopped') {
      if (Array.isArray(evt.pendingManualHold)) {
        for (const h of evt.pendingManualHold) {
          this.recordHoldKey(String(h))
        }
      }
      if (this.activeRun && this.activeRun.runId === runId && !this.activeRun.stopping) {
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        this.snapshot.phase = 'stopped'
        this.snapshot.phaseMessage = String(evt.reason || '已停止')
        this.emitStatus('stopped', runId, evt)
      }
      return
    }
    this.emitStatus(type, runId, evt)
  }

  private handleRunFinished(runId: string, ok: boolean, error?: string) {
    if (!this.activeRun || this.activeRun.runId !== runId) return
    const run = this.activeRun
    if (run.stopping) {
      // 由 stop() 统一收尾并在清理完成后释放锁
      return
    }
    this.finalizeRun(run)
    this.snapshot.busy = false
    this.snapshot.operation = 'none'
    if (!ok && error) {
      this.snapshot.phase = 'error'
      this.snapshot.phaseMessage = error
      this.snapshot.lastError = error
    } else if (this.snapshot.phase !== 'stopped') {
      this.snapshot.phase = 'stopped'
      this.snapshot.phaseMessage = '任务已结束'
    }
    this.emitStatus('run_finished', runId, { ok, error })
  }

  private canStartNewOperation(): { ok: boolean; error?: string } {
    if (this.shuttingDown) {
      return { ok: false, error: '应用正在关闭，无法启动新任务' }
    }
    if (this.hasUnconfirmedWorker()) {
      return {
        ok: false,
        error:
          this.workerRec?.unconfirmedReason ||
          '上一轮任务进程尚未确认退出，已锁定互斥状态，禁止新的连接、刷新和启动；请重试停止清理或等待原进程退出',
      }
    }
    if (this.activeRun || this.snapshot.busy) {
      if (this.activeRun?.stopping || this.snapshot.phase === 'stopping') {
        return { ok: false, error: '上一轮任务正在停止并清理资源，请等待清理完成后再启动' }
      }
      return { ok: false, error: '当前已有任务正在执行，请先停止后再操作' }
    }
    return { ok: true }
  }

  async connect(settings: DesktopSettings, opts?: { forceLogin?: boolean }): Promise<ConnectResult> {
    const gate = this.canStartNewOperation()
    if (!gate.ok) {
      return { ok: false, error: gate.error }
    }
    const baseCheck = validateBaseUrl(settings.base, this.allowLocalHttp)
    if (!baseCheck.ok) {
      return { ok: false, error: baseCheck.error }
    }
    const scope = resolveScope(this.getDataDir(), baseCheck.normalized, settings.accountScope)
    if (!scope.confirmed || !scope.storageDir) {
      return {
        ok: false,
        error: '请先确认或选择当前本地账号档案，避免与其他身份混用会话和待核对记录',
      }
    }
    this.syncScope(settings)
    // 只读登录与发现：使用自动发现配置，不改变用户指定的分项设置
    const cfgRes = buildCoreConfig(
      settings,
      { mode: 'dry', autoDropOnConflict: false, tabScopeMode: 'auto', selectedKklxdm: [] },
      { allowLocalHttp: this.allowLocalHttp }
    )
    if (!cfgRes.ok || !cfgRes.cfg) {
      return { ok: false, error: cfgRes.error || '配置无效' }
    }
    delete cfgRes.cfg.kklxdm

    const runId = this.nextRunId('connect')
    const run = this.createRunState(runId, 'connect', false)
    this.activeRun = run
    this.snapshot.runId = runId
    this.snapshot.busy = true
    this.snapshot.operation = 'connect'
    this.snapshot.phase = 'waiting_login'
    this.snapshot.phaseMessage = '正在连接并验证登录状态…'
    this.snapshot.connection = 'connecting'
    this.snapshot.lastError = ''
    this.emitStatus('connect_started', runId)

    try {
      const workerRec = await this.waitForWorkerOrCancel(run)
      if (!workerRec || run.cancelled || this.activeRun !== run) {
        if (this.snapshot.runId === runId) {
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = run.cancelReason || '已取消登录'
          if (this.snapshot.connection === 'connecting') {
            this.snapshot.connection = 'disconnected'
          }
          this.emitStatus('stopped', runId)
        }
        this.finalizeRun(run)
        return { ok: false, runId, cancelled: true, message: '已取消登录' }
      }

      run.dispatched = true
      const timeoutMs = Math.max(60000, (settings.loginTimeoutMin + 1) * 60000)
      const resp = await this.sendCommand(
        workerRec,
        {
          command: 'connect',
          runId,
          cfg: cfgRes.cfg,
          dataDir: this.getDataDir(),
          accountScope: scope.accountScope,
          storageDir: scope.storageDir,
          forceLogin: !!opts?.forceLogin,
          queryCounts: false,
          returnOnNotOpen: true,
        },
        timeoutMs
      )
      if (run.cancelled) {
        if (!run.stopping && this.activeRun === run) {
          this.finalizeRun(run)
        }
        return { ok: false, runId, cancelled: true, message: run.cancelReason || '已取消登录' }
      }
      if (!resp.ok) {
        throw new Error(resp.error || '登录失败')
      }
      const res = (resp.result || {}) as ConnectResult
      if (this.activeRun === run && !run.stopping) {
        this.finalizeRun(run)
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        if (res.cancelled) {
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = '已取消登录'
          if (this.snapshot.connection === 'connecting') {
            this.snapshot.connection = 'disconnected'
          }
        } else if (res.waitingOpen) {
          this.snapshot.phase = 'waiting_open'
          this.snapshot.phaseMessage = res.message || '登录成功，当前等待开放'
          this.snapshot.connection = 'waiting_open'
        } else if (res.authenticated) {
          this.snapshot.phase = 'idle'
          this.snapshot.phaseMessage = res.message || '已登录'
          this.snapshot.connection = 'authenticated'
          if (Array.isArray(res.tabs)) {
            this.snapshot.tabs = res.tabs.map(tab => this.counts.merge(tab))
            this.snapshot.tabsDiscoveredAt = Date.now()
          }
        } else {
          this.snapshot.phase = 'error'
          this.snapshot.phaseMessage = res.message || '登录未完成'
          this.snapshot.connection = 'disconnected'
          this.snapshot.lastError = this.snapshot.phaseMessage
        }
        this.emitStatus('connect_finished', runId)
      }
      return { ...res, runId }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (this.activeRun === run && !run.stopping) {
        this.finalizeRun(run)
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        this.snapshot.phase = run.cancelled ? 'stopped' : 'error'
        this.snapshot.phaseMessage = run.cancelled ? (run.cancelReason || '已取消登录') : msg
        this.snapshot.connection = 'disconnected'
        if (!run.cancelled) {
          this.snapshot.lastError = msg
        }
        this.emitStatus(run.cancelled ? 'stopped' : 'error', runId, { message: msg })
      }
      return run.cancelled
        ? { ok: false, runId, cancelled: true, message: run.cancelReason || '已取消登录' }
        : { ok: false, runId, error: msg }
    }
  }

  async refreshTabs(
    settings: DesktopSettings,
    opts?: RefreshTabsOptions
  ): Promise<RefreshTabsResult> {
    const gate = this.canStartNewOperation()
    if (!gate.ok) {
      return { ok: false, error: gate.error }
    }
    const baseCheck = validateBaseUrl(settings.base, this.allowLocalHttp)
    if (!baseCheck.ok) {
      return { ok: false, error: baseCheck.error }
    }
    const scope = resolveScope(this.getDataDir(), baseCheck.normalized, settings.accountScope)
    if (!scope.confirmed || !scope.storageDir) {
      return {
        ok: false,
        error: '请先确认或选择当前本地账号档案，避免与其他身份混用会话和待核对记录',
      }
    }
    this.syncScope(settings)
    // 单项请求只接受当前档案已经发现的键，禁止空值退化为全量刷新。
    if (opts?.tabKey !== undefined && (!opts.tabKey || !this.snapshot.tabs.some(tab => tab.key === opts.tabKey))) {
      return { ok: false, error: '分项已变更，请刷新全部分项' }
    }
    // 只读刷新分项：先使用自动发现配置，保留用户指定勾选
    const cfgRes = buildCoreConfig(
      settings,
      { mode: 'dry', autoDropOnConflict: false, tabScopeMode: 'auto', selectedKklxdm: [] },
      { allowLocalHttp: this.allowLocalHttp }
    )
    if (!cfgRes.ok || !cfgRes.cfg) {
      return { ok: false, error: cfgRes.error || '配置无效' }
    }
    delete cfgRes.cfg.kklxdm

    const runId = this.nextRunId('refresh')
    const run = this.createRunState(runId, 'refreshTabs', false)
    this.activeRun = run
    this.snapshot.runId = runId
    this.snapshot.busy = true
    this.snapshot.operation = 'refreshTabs'
    this.snapshot.phase = 'discovering'
    this.snapshot.phaseMessage = '正在刷新选课分项…'
    this.snapshot.lastError = ''
    this.emitStatus('refresh_started', runId)

    try {
      const workerRec = await this.waitForWorkerOrCancel(run)
      if (!workerRec || run.cancelled || this.activeRun !== run) {
        if (this.snapshot.runId === runId) {
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = run.cancelReason || '已取消刷新分项'
          this.emitStatus('stopped', runId)
        }
        this.finalizeRun(run)
        return { ok: false, runId, cancelled: true, error: '已取消刷新分项' }
      }

      run.dispatched = true
      const timeoutMs = Math.max(60000, (settings.loginTimeoutMin + 2) * 60000)
      const resp = await this.sendCommand(
        workerRec,
        {
          command: 'refreshTabs',
          runId,
          cfg: cfgRes.cfg,
          dataDir: this.getDataDir(),
          accountScope: scope.accountScope,
          storageDir: scope.storageDir,
          allowLogin: !!opts?.allowLogin,
          forceLogin: !!opts?.forceLogin,
          queryCounts: true,
          tabKey: opts?.tabKey,
        },
        timeoutMs
      )
      if (run.cancelled) {
        if (!run.stopping && this.activeRun === run) {
          this.finalizeRun(run)
        }
        return { ok: false, runId, cancelled: true, error: run.cancelReason || '已取消刷新分项' }
      }
      if (!resp.ok) {
        throw new Error(resp.error || '刷新分项失败')
      }
      const res = (resp.result || {}) as RefreshTabsResult
      if (this.activeRun === run && !run.stopping) {
        if (res.ok && Array.isArray(res.tabs)) res.tabs = res.tabs.map(tab => this.counts.merge(tab))
        this.finalizeRun(run)
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        if (res.cancelled) {
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = '已取消刷新分项'
        } else if (res.needsLogin) {
          this.snapshot.phase = 'idle'
          this.snapshot.phaseMessage = res.error || '请先登录'
          this.snapshot.connection = 'expired'
        } else if (res.waitingOpen) {
          this.snapshot.tabs = []
          this.snapshot.tabsDiscoveredAt = null
          this.snapshot.phase = 'waiting_open'
          this.snapshot.phaseMessage = '已登录，当前等待选课开放'
          this.snapshot.connection = 'waiting_open'
        } else if (res.ok) {
          this.snapshot.phase = 'idle'
          this.snapshot.phaseMessage = `已发现 ${res.tabs?.length ?? 0} 个分项`
          this.snapshot.connection = 'authenticated'
          if (Array.isArray(res.tabs)) {
            this.snapshot.tabs = res.tabs
            this.snapshot.tabsDiscoveredAt = res.updatedAt || Date.now()
          }
        } else {
          this.snapshot.phase = 'error'
          this.snapshot.phaseMessage = res.error || '刷新分项失败'
          this.snapshot.lastError = this.snapshot.phaseMessage
        }
        this.emitStatus('refresh_finished', runId)
      }
      return { ...res, runId }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (this.activeRun === run && !run.stopping) {
        this.finalizeRun(run)
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        this.snapshot.phase = run.cancelled ? 'stopped' : 'error'
        this.snapshot.phaseMessage = run.cancelled ? (run.cancelReason || '已取消刷新分项') : msg
        if (!run.cancelled) {
          this.snapshot.lastError = msg
        }
        this.emitStatus(run.cancelled ? 'stopped' : 'error', runId, { message: msg })
      }
      return run.cancelled
        ? { ok: false, runId, cancelled: true, error: run.cancelReason || '已取消刷新分项' }
        : { ok: false, runId, error: msg }
    }
  }

  async start(settings: DesktopSettings, params: StartRunParams): Promise<StartRunResult> {
    // 正式与模拟启动都等待原 worker 确认停止，复用已有的超时和未退出保护。
    if (this.activeRun?.operation === 'refreshTabs' && !this.activeRun.stopping) {
      const stopped = await this.stop('开始任务，停止后台刷新')
      if (!stopped.ok) return stopped
    }
    const gate = this.canStartNewOperation()
    if (!gate.ok) {
      return { ok: false, error: gate.error }
    }
    const cfgRes = buildCoreConfig(settings, params, { allowLocalHttp: this.allowLocalHttp })
    if (!cfgRes.ok || !cfgRes.cfg) {
      return { ok: false, error: cfgRes.error || '启动参数无效' }
    }
    const scope = resolveScope(this.getDataDir(), String(cfgRes.cfg.base || settings.base), settings.accountScope)
    if (!scope.confirmed || !scope.storageDir) {
      return {
        ok: false,
        error: '请先确认或选择当前本地账号档案，避免与其他身份混用会话和待核对记录',
      }
    }
    this.syncScope(settings)
    const holdState = this.refreshManualHoldsFromDisk(scope.storageDir)
    if (holdState.corrupted && params.mode === 'live') {
      const msg =
        holdState.error ||
        '待核对记录文件损坏或不可读，已保留原件并阻止本档案正式选课（仍允许只读核对），请先核对课表再按恢复提示处理'
      this.snapshot.lastError = msg
      this.emitStatus('manual_hold_storage_corrupted', this.snapshot.runId || 'manual_hold_corrupted', {
        message: msg,
        filePath: holdState.filePath,
      })
      return { ok: false, error: msg }
    }
    const activeHolds = holdState.holds

    // 主进程按稳定课程身份拦截已知待核对目标：正式模式下不得放行待核对目标，且状态保持 manual_hold
    const heldRuleIds = new Set<string>()
    const nextTargetStatuses: Record<string, TargetStatusRecord> = {}
    for (const t of settings.targets) {
      const matchedHold = this.findHoldForTargetRule(t, activeHolds)
      if (matchedHold) {
        heldRuleIds.add(t.id)
        nextTargetStatuses[t.id] = {
          ruleId: t.id,
          courseKey: matchedHold.kch || matchedHold.kch_id || t.kch || t.kw || t.id,
          kch: t.kch || matchedHold.kch,
          kcmc: t.kw || matchedHold.kcmc,
          status: 'manual_hold',
          summary: params.mode === 'live'
            ? `已拦截（待核对暂停）：${matchedHold.reason}`
            : `处于待核对暂停状态（仅只读核对）：${matchedHold.reason}`,
          updatedAt: Date.now(),
        }
      } else {
        nextTargetStatuses[t.id] = {
          ruleId: t.id,
          courseKey: t.kch || t.kw || t.id,
          kch: t.kch,
          kcmc: t.kw,
          status: 'waiting',
          summary: '等待查询',
          updatedAt: Date.now(),
        }
      }
    }

    if (params.mode === 'live' && heldRuleIds.size > 0) {
      const rawTargets = Array.isArray(cfgRes.cfg.targets) ? (cfgRes.cfg.targets as Array<{ id?: string }>) : []
      const allowedTargets = rawTargets.filter((t) => !t.id || !heldRuleIds.has(String(t.id)))
      this.snapshot.targetStatuses = nextTargetStatuses
      if (allowedTargets.length === 0) {
        const msg = '所有目标课程均处于待核对暂停状态，请先核对课表并逐项解除后再启动正式选课'
        this.snapshot.lastError = msg
        this.emitStatus('manual_hold_blocked', this.snapshot.runId || 'manual_hold', { message: msg })
        return { ok: false, error: msg }
      }
      cfgRes.cfg.targets = allowedTargets
    }

    const beepEnabled = Boolean((cfgRes.cfg.notify as { beep?: boolean } | undefined)?.beep)
    const runId = this.nextRunId('run')
    const run = this.createRunState(runId, 'run', beepEnabled)
    this.activeRun = run
    this.snapshot.runId = runId
    this.snapshot.busy = true
    this.snapshot.operation = 'run'
    this.snapshot.mode = params.mode
    this.snapshot.autoDropOnConflict = Boolean(params.autoDropOnConflict)
    this.snapshot.phase = 'waiting_login'
    this.snapshot.phaseMessage = params.mode === 'live' ? '正在启动正式选课任务…' : '正在启动模拟检查任务…'
    this.snapshot.targetStatuses = nextTargetStatuses
    this.snapshot.allDoneNotified = false
    this.snapshot.lastError = ''
    this.emitStatus('run_started', runId)

    try {
      const workerRec = await this.waitForWorkerOrCancel(run)
      // 等待就绪后、派发业务命令前严格核对当前轮次与取消状态
      if (!workerRec || run.cancelled || this.activeRun !== run) {
        if (this.snapshot.runId === runId) {
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = run.cancelReason || '已取消启动'
          this.emitStatus('stopped', runId)
        }
        this.finalizeRun(run)
        return { ok: false, error: '任务在启动前已取消' }
      }

      run.dispatched = true
      const resp = await this.sendCommand(workerRec, {
        command: 'start',
        runId,
        cfg: cfgRes.cfg,
        dataDir: this.getDataDir(),
        accountScope: scope.accountScope,
        storageDir: scope.storageDir,
      })

      if (run.cancelled) {
        // 如果在等待 start 响应期间收到 stop，确保任务确实被停止
        if (run.stopPromise) {
          await run.stopPromise
        }
        return { ok: false, error: '任务在启动过程中已停止' }
      }

      if (!resp.ok) {
        throw new Error(resp.error || '任务启动失败')
      }
      return { ok: true, runId }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (this.activeRun === run && !run.stopping) {
        this.finalizeRun(run)
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        this.snapshot.phase = run.cancelled ? 'stopped' : 'error'
        this.snapshot.phaseMessage = run.cancelled ? (run.cancelReason || '已取消启动') : msg
        if (!run.cancelled) {
          this.snapshot.lastError = msg
        }
        this.emitStatus(run.cancelled ? 'stopped' : 'error', runId, { message: msg })
      }
      return { ok: false, error: msg }
    }
  }

  async schedule(settings: DesktopSettings, params: ScheduleRunParams): Promise<StartRunResult> {
    // 预约也占用互斥锁，先清理后台刷新，再校验定时时间。
    if (this.activeRun?.operation === 'refreshTabs' && !this.activeRun.stopping) {
      const stopped = await this.stop('设置定时任务，停止后台刷新')
      if (!stopped.ok) return stopped
    }
    const gate = this.canStartNewOperation()
    if (!gate.ok) return { ok: false, error: gate.error }
    const scheduledAt = Number(params?.scheduledAt)
    if (!Number.isFinite(scheduledAt) || scheduledAt <= Date.now()) {
      return { ok: false, error: '定时时间必须晚于当前时间' }
    }
    const cfgRes = buildCoreConfig(settings, params, { allowLocalHttp: this.allowLocalHttp })
    if (!cfgRes.ok || !cfgRes.cfg) return { ok: false, error: cfgRes.error || '启动参数无效' }
    const scope = resolveScope(this.getDataDir(), String(cfgRes.cfg.base || settings.base), settings.accountScope)
    if (!scope.confirmed || !scope.storageDir) {
      return { ok: false, error: '请先确认或选择当前本地账号档案，避免与其他身份混用会话和待核对记录' }
    }
    this.syncScope(settings)

    const runId = this.nextRunId('schedule')
    const safeParams: StartRunParams = {
      mode: params.mode,
      autoDropOnConflict: Boolean(params.autoDropOnConflict),
      checkSeat: params.checkSeat,
      beep: params.beep,
      tabScopeMode: params.tabScopeMode,
      selectedKklxdm: params.selectedKklxdm,
    }
    this.scheduledRequest = { runId, settings: structuredClone(settings), params: safeParams, scheduledAt }
    this.snapshot.runId = runId
    this.snapshot.busy = true
    this.snapshot.operation = 'run'
    this.snapshot.mode = params.mode
    this.snapshot.autoDropOnConflict = Boolean(params.autoDropOnConflict)
    this.snapshot.phase = 'scheduled'
    this.snapshot.scheduledAt = scheduledAt
    const displayTime = new Date(scheduledAt).toLocaleString('zh-CN', { hour12: false })
    this.snapshot.phaseMessage = `已安排于 ${displayTime} 开始${params.mode === 'live' ? '正式选课' : '模拟运行'}`
    this.snapshot.lastError = ''
    this.pushLog(runId, 'info', `已设置定时任务，将于 ${displayTime} 开始${params.mode === 'live' ? '正式选课' : '模拟运行'}`)
    this.emitStatus('scheduled', runId, { scheduledAt })
    this.scheduledTimer = setTimeout(() => {
      const request = this.scheduledRequest
      this.scheduledTimer = null
      this.scheduledRequest = null
      if (!request) return
      this.snapshot.busy = false
      this.snapshot.operation = 'none'
      this.snapshot.scheduledAt = null
      this.pushLog(request.runId, 'info', '定时时间已到，开始启动选课任务')
      void this.start(request.settings, request.params).catch(() => {})
    }, Math.min(scheduledAt - Date.now(), 2_147_000_000))
    return { ok: true, runId }
  }

  private markUnconfirmedWorkerExit(rec: WorkerRecord, runId: string, errMsg: string) {
    rec.unconfirmedExit = true
    rec.unconfirmedReason = errMsg
    this.snapshot.busy = true
    this.snapshot.unconfirmedWorkerExit = true
    this.snapshot.phase = 'error'
    this.snapshot.phaseMessage = errMsg
    this.snapshot.lastError = errMsg
    this.pushLog(runId, 'err', errMsg)
    this.emitStatus('error', runId, { message: errMsg, unconfirmedWorkerExit: true })
  }

  async stop(reason = '用户停止'): Promise<StopRunResult> {
    if (this.scheduledRequest) {
      if (this.scheduledTimer) clearTimeout(this.scheduledTimer)
      const runId = this.scheduledRequest.runId
      this.scheduledTimer = null
      this.scheduledRequest = null
      this.snapshot.busy = false
      this.snapshot.operation = 'none'
      this.snapshot.scheduledAt = null
      this.snapshot.phase = 'stopped'
      this.snapshot.phaseMessage = `${reason}（已取消定时任务）`
      this.pushLog(runId, 'warn', `${reason}，已取消定时任务`)
      this.emitStatus('stopped', runId)
      return { ok: true }
    }
    const run = this.activeRun
    if (!run) {
      // 若存在未确认退出的残留进程，允许重试强制清理并在确认退出后恢复
      const stuckRec = this.workerRec
      if (stuckRec && !stuckRec.exited && stuckRec.unconfirmedExit) {
        const stuckRunId = this.snapshot.runId || 'cleanup'
        this.snapshot.phase = 'stopping'
        this.snapshot.phaseMessage = '正在重试强制清理未退出任务进程…'
        this.emitStatus('stopping', stuckRunId)
        try {
          stuckRec.handle.kill()
        } catch {}
        const exitWait = await waitWithTimeout(stuckRec.exitPromise, this.killConfirmTimeoutMs)
        if (exitWait.timedOut && !stuckRec.exited) {
          const errMsg =
            stuckRec.unconfirmedReason ||
            '停止超时且无法确认任务进程已完成清理，已保持互斥锁定，请重试清理或等待原进程退出'
          this.markUnconfirmedWorkerExit(stuckRec, stuckRunId, errMsg)
          return { ok: false, error: errMsg }
        }
        this.snapshot.unconfirmedWorkerExit = false
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
        this.snapshot.phase = 'stopped'
        this.snapshot.phaseMessage = this.snapshot.pendingManualHold.length > 0
          ? '任务进程已强制终止，仍有待人工核对课程，请核对课表'
          : `${reason}（任务进程已确认退出）`
        this.snapshot.lastError = ''
        this.emitStatus('stopped', stuckRunId)
        return { ok: true }
      }

      if (this.snapshot.busy) {
        this.snapshot.busy = false
        this.snapshot.operation = 'none'
      }
      if (this.snapshot.phase !== 'idle' && this.snapshot.phase !== 'stopped' && this.snapshot.phase !== 'error') {
        this.snapshot.phase = 'stopped'
        this.snapshot.phaseMessage = '已停止'
        this.emitStatus('stopped', this.snapshot.runId || 'idle')
      }
      return { ok: true }
    }

    if (run.stopPromise) {
      return run.stopPromise
    }

    const runId = run.runId
    const isRetryCleanup = Boolean(this.workerRec && !this.workerRec.exited && this.workerRec.unconfirmedExit)
    run.cancelled = true
    run.cancelReason = reason
    run.stopping = true
    run.resolveCancel()

    this.snapshot.phase = 'stopping'
    this.snapshot.phaseMessage = isRetryCleanup
      ? '正在重试强制清理未退出任务进程…'
      : '正在停止任务并清理资源…'
    this.emitStatus('stopping', runId)

    run.stopPromise = (async (): Promise<StopRunResult> => {
      try {
        // 情况 1：业务命令尚未派发（正在等待 worker ready）-> 直接等待本轮启动退出，0 条业务命令
        if (!run.dispatched) {
          await run.cleanupPromise
          if (this.snapshot.runId === runId) {
            this.snapshot.busy = false
            this.snapshot.operation = 'none'
            this.snapshot.phase = 'stopped'
            this.snapshot.phaseMessage = reason
            this.emitStatus('stopped', runId)
          }
          return { ok: true }
        }

        // 情况 2：已派发业务命令 -> 按 runId 请求 worker 停止并等待该轮清理完成
        const rec = this.workerRec
        if (!rec || rec.exited) {
          this.finalizeRun(run)
          this.snapshot.unconfirmedWorkerExit = false
          if (this.snapshot.runId === runId) {
            this.snapshot.busy = false
            this.snapshot.operation = 'none'
            this.snapshot.phase = 'stopped'
            this.snapshot.phaseMessage = reason
            this.snapshot.lastError = ''
            this.emitStatus('stopped', runId)
          }
          return { ok: true }
        }

        let stopErrText = rec.unconfirmedReason || '进程无响应'
        if (!rec.unconfirmedExit) {
          const resp = await this.sendCommand(
            rec,
            { command: 'stop', runId, reason },
            this.stopTimeoutMs
          )

          if (resp.ok) {
            this.finalizeRun(run)
            this.snapshot.unconfirmedWorkerExit = false
            if (this.snapshot.runId === runId) {
              this.snapshot.busy = false
              this.snapshot.operation = 'none'
              this.snapshot.phase = 'stopped'
              this.snapshot.phaseMessage = this.snapshot.pendingManualHold.length > 0
                ? `${reason}（仍有待人工核对课程，请核对课表）`
                : reason
              this.emitStatus('stopped', runId)
            }
            return { ok: true }
          }
          stopErrText = resp.error || '进程无响应'
        }

        // stop 超时/失败 或 重试清理 -> 强制终止并确认进程实际退出
        if (!rec.exited) {
          try {
            rec.handle.kill()
          } catch {}
          const exitWait = await waitWithTimeout(rec.exitPromise, this.killConfirmTimeoutMs)
          if (exitWait.timedOut && !rec.exited) {
            const errMsg = `停止超时且无法确认任务进程已完成清理（${stopErrText}），已保留进程引用与互斥锁定，可重试停止清理；请检查系统进程并核对课表`
            // 保留 workerRec、activeRun 与 busy 互斥状态，允许后续重试 stop()，收到真实退出事件前禁止新建任务
            run.stopPromise = null
            this.markUnconfirmedWorkerExit(rec, runId, errMsg)
            return { ok: false, error: errMsg }
          }
        }

        // 进程已确认退出，保留待核对结果并恢复正常
        this.finalizeRun(run)
        this.snapshot.unconfirmedWorkerExit = false
        if (this.snapshot.runId === runId) {
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'stopped'
          this.snapshot.phaseMessage = this.snapshot.pendingManualHold.length > 0
            ? '任务进程已强制终止，仍有待人工核对课程，请核对课表'
            : `${reason}（任务进程已强制结束）`
          this.snapshot.lastError = ''
          this.emitStatus('stopped', runId)
        }
        return { ok: true }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        const rec = this.workerRec
        if (rec && !rec.exited) {
          try {
            rec.handle.kill()
          } catch {}
          const exitWait = await waitWithTimeout(rec.exitPromise, this.killConfirmTimeoutMs)
          if (exitWait.timedOut && !rec.exited) {
            const errMsg = `停止过程异常且无法确认任务进程已完成清理（${msg}），已保留进程引用与互斥锁定，可重试停止清理`
            run.stopPromise = null
            this.markUnconfirmedWorkerExit(rec, runId, errMsg)
            return { ok: false, error: errMsg }
          }
        }
        this.finalizeRun(run)
        this.snapshot.unconfirmedWorkerExit = false
        if (this.snapshot.runId === runId) {
          this.snapshot.busy = false
          this.snapshot.operation = 'none'
          this.snapshot.phase = 'error'
          this.snapshot.phaseMessage = `停止过程异常：${msg}`
          this.snapshot.lastError = this.snapshot.phaseMessage
          this.emitStatus('error', runId, { message: this.snapshot.phaseMessage })
        }
        return { ok: false, error: msg }
      }
    })()

    return run.stopPromise
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true
    try {
      await this.stop('窗口关闭停止任务')
    } catch {}
    const rec = this.workerRec
    if (rec && !rec.exited) {
      try {
        rec.handle.kill()
      } catch {}
      await waitWithTimeout(rec.exitPromise, this.killConfirmTimeoutMs)
    }
    if (this.workerRec && this.workerRec.exited) {
      this.workerRec = null
    }
  }
}
