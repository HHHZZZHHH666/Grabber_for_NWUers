import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import { TaskController } from '../../electron/main/task-controller'
import type { ManagedWorkerHandle } from '../../electron/main/task-controller'
import { DEFAULT_SETTINGS } from '../../electron/main/validation'
import type { DesktopSettings, StatusEvent } from '../../electron/shared/types'

const require = createRequire(import.meta.url)
const coreDir = path.resolve(__dirname, '../../..')
const grab = require(path.join(coreDir, 'grab.js'))

const tempDirs: string[] = []
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-r01-'))
  tempDirs.push(d)
  return d
}

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    try { fs.rmSync(d, { recursive: true, force: true }) } catch {}
  }
})

class DelayedReadyFakeWorker implements ManagedWorkerHandle {
  public posted: any[] = []
  public killCount = 0
  public killed = false
  public autoExitOnKill = true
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
    this.killCount += 1
    if (this.autoExitOnKill) {
      queueMicrotask(() => this.emitExit(1))
    }
  }
  emitMessage(msg: unknown) {
    for (const l of this.msgListeners) l(msg)
  }
  emitExit(code: number) {
    for (const l of this.exitListeners) l(code)
  }
  emitReady() {
    this.emitMessage({ type: 'ready' })
  }
}

function makeSettings(overrides?: Partial<DesktopSettings>): DesktopSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    base: 'https://jwgl.example.edu.cn/jwglxt',
    accountScope: 'stu_r01',
    accountProfiles: ['stu_r01'],
    targets: [
      {
        id: 'rule_r01',
        kch: '660001',
        kw: '示例课程R01',
        teacher: '',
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

describe('R01: Stop race condition, runId cancellation, cleanup lock, and shutdown', () => {
  it('R01-01: cancels start while waiting for worker ready with 0 business commands dispatched and allows next run reusing idle worker', async () => {
    const worker = new DelayedReadyFakeWorker()
    let createCount = 0
    const controller = new TaskController({
      createWorker: () => {
        createCount += 1
        return worker
      },
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
    })

    const settings = makeSettings()
    const pStart = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    const pStop = controller.stop('竞态快速停止')

    // 延迟发送 ready（复现旧版 stop -> start 竞态）
    await new Promise((r) => setTimeout(r, 30))
    worker.emitReady()
    await new Promise((r) => setTimeout(r, 30))

    const [startRes, stopRes] = await Promise.all([pStart, pStop])
    expect(stopRes.ok).toBe(true)
    expect(startRes.ok).toBe(false)
    // 关键断言：未派发即取消时，发往 worker 的业务命令数为 0
    expect(worker.posted.filter((m) => m.command === 'start').length).toBe(0)
    const snap = controller.getSnapshot()
    expect(snap.busy).toBe(false)
    expect(snap.phase).toBe('stopped')

    // 下一轮应能正常启动，并复用已就绪的空闲受管进程
    const pStart2 = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 20))
    const startMsgs = worker.posted.filter((m) => m.command === 'start')
    expect(startMsgs.length).toBe(1)
    expect(createCount).toBe(1)
    worker.emitMessage({
      type: 'response',
      requestId: startMsgs[0].requestId,
      ok: true,
      result: { started: true, runId: startMsgs[0].runId },
    })
    const startRes2 = await pStart2
    expect(startRes2.ok).toBe(true)
    expect(controller.getSnapshot().busy).toBe(true)
  })

  it('R01-02: cancels connect and refreshTabs before worker ready with 0 business commands dispatched', async () => {
    const worker = new DelayedReadyFakeWorker()
    const controller = new TaskController({
      createWorker: () => worker,
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
    })

    const settings = makeSettings()
    const pConnect = controller.connect(settings)
    const pStop1 = controller.stop('取消登录')
    await new Promise((r) => setTimeout(r, 20))
    worker.emitReady()
    const [connRes, stop1] = await Promise.all([pConnect, pStop1])
    expect(stop1.ok).toBe(true)
    expect(connRes.ok).toBe(false)
    expect(connRes.cancelled).toBe(true)
    expect(worker.posted.filter((m) => m.command === 'connect').length).toBe(0)

    // 复用同一 worker 测试 refreshTabs 等待就绪前取消（先用新控制器模拟延迟 ready）
    const worker2 = new DelayedReadyFakeWorker()
    const ctrl2 = new TaskController({
      createWorker: () => worker2,
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
    })
    const pRef = ctrl2.refreshTabs(settings)
    const pStop2 = ctrl2.stop('取消刷新')
    await new Promise((r) => setTimeout(r, 20))
    worker2.emitReady()
    const [refRes, stop2] = await Promise.all([pRef, pStop2])
    expect(stop2.ok).toBe(true)
    expect(refRes.ok).toBe(false)
    expect(refRes.cancelled).toBe(true)
    expect(worker2.posted.filter((m) => m.command === 'refreshTabs').length).toBe(0)
  })

  it('R01-03: deduplicates concurrent stops, locks new starts during cleanup, discards late running events, and preserves manual_hold', async () => {
    const worker = new DelayedReadyFakeWorker()
    const events: StatusEvent[] = []
    const controller = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker.emitReady())
        return worker
      },
      getDataDir: () => makeTempDir(),
      onStatus: (e) => events.push(e),
      onLog: () => {},
    })

    const settings = makeSettings()
    const pStart = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 20))
    const startMsg = worker.posted.find((m) => m.command === 'start')
    expect(startMsg).toBeTruthy()
    worker.emitMessage({
      type: 'response',
      requestId: startMsg.requestId,
      ok: true,
      result: { started: true, runId: startMsg.runId },
    })
    const startRes = await pStart
    const runId = startRes.runId!

    // 连续两次停止共享同一清理过程，只发 1 次 stop 给 worker
    const pStop1 = controller.stop('第一次停止')
    const pStop2 = controller.stop('第二次停止')

    // 清理期间必须锁住新启动
    const blockedStart = await controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    expect(blockedStart.ok).toBe(false)

    await new Promise((r) => setTimeout(r, 20))
    const stopMsgs = worker.posted.filter((m) => m.command === 'stop')
    expect(stopMsgs.length).toBe(1)
    expect(stopMsgs[0].runId).toBe(runId)

    worker.emitMessage({
      type: 'response',
      requestId: stopMsgs[0].requestId,
      ok: true,
      result: { stopped: true, runId },
    })
    const [s1, s2] = await Promise.all([pStop1, pStop2])
    expect(s1.ok).toBe(true)
    expect(s2.ok).toBe(true)

    // 终止后迟到的 running 事件必须被丢弃，但待核对结果必须保留
    worker.emitMessage({
      type: 'event',
      runId,
      event: { type: 'phase', phase: 'running', message: '迟到的运行状态不应覆盖stopped' },
    })
    worker.emitMessage({
      type: 'event',
      runId,
      event: {
        type: 'target_status',
        ruleId: 'rule_r01',
        courseKey: '660001',
        kch: '660001',
        kcmc: '示例课程R01',
        status: 'manual_hold',
        summary: '迟到的在途未决核对结果',
        ts: Date.now(),
      },
    })

    const snap = controller.getSnapshot()
    expect(snap.busy).toBe(false)
    expect(snap.phase).toBe('stopped')
    expect(snap.pendingManualHold).toContain('660001')
  })

  it('R01-04: reports error and preserves pendingManualHold when stop times out and worker exit cannot be confirmed', async () => {
    const worker = new DelayedReadyFakeWorker()
    worker.autoExitOnKill = false // 模拟 kill 后仍无法确认进程退出
    const controller = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker.emitReady())
        return worker
      },
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
      stopTimeoutMs: 60,
      killConfirmTimeoutMs: 60,
    })

    const settings = makeSettings()
    const pStart = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const startMsg = worker.posted.find((m) => m.command === 'start')
    worker.emitMessage({
      type: 'response',
      requestId: startMsg.requestId,
      ok: true,
      result: { started: true, runId: startMsg.runId },
    })
    const r1 = await pStart

    // 注入待核对状态
    worker.emitMessage({
      type: 'event',
      runId: r1.runId,
      event: {
        type: 'target_status',
        ruleId: 'rule_r01',
        courseKey: '660001',
        kch: '660001',
        kcmc: '示例课程R01',
        status: 'manual_hold',
        summary: '在途请求结果未知',
        ts: Date.now(),
      },
    })

    // 停止超时且 kill 后未收到 exit 确认 -> 必须报错、保留待核对、保留进程引用与互斥状态
    const stopRes = await controller.stop('停止超时测试')
    expect(worker.killed).toBe(true)
    expect(stopRes.ok).toBe(false)
    expect(stopRes.error).toBeTruthy()
    expect(controller.hasActiveResources()).toBe(true)
    const snap = controller.getSnapshot()
    expect(snap.busy).toBe(true)
    expect(snap.unconfirmedWorkerExit).toBe(true)
    expect(snap.phase).toBe('error')
    expect(snap.lastError).toBeTruthy()
    expect(snap.pendingManualHold).toContain('660001')

    // 确认退出前拒绝新的 connect、refreshTabs 和 start
    expect((await controller.connect(settings)).ok).toBe(false)
    expect((await controller.refreshTabs(settings)).ok).toBe(false)
    expect((await controller.start(settings, { mode: 'dry', autoDropOnConflict: false })).ok).toBe(false)

    // 清理测试中的假进程
    worker.emitExit(1)
    expect(controller.hasActiveResources()).toBe(false)
  })

  it('R01-06: retains unconfirmed worker lock, supports retry cleanup, recovers on real exit, and ignores late exit events in new runs', async () => {
    const workers: DelayedReadyFakeWorker[] = []
    const controller = new TaskController({
      createWorker: () => {
        const w = new DelayedReadyFakeWorker()
        w.autoExitOnKill = false
        workers.push(w)
        queueMicrotask(() => w.emitReady())
        return w
      },
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
      stopTimeoutMs: 50,
      killConfirmTimeoutMs: 50,
    })

    const settings = makeSettings()
    const p1 = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const w1 = workers[0]
    const start1 = w1.posted.find((m) => m.command === 'start')
    w1.emitMessage({
      type: 'response',
      requestId: start1.requestId,
      ok: true,
      result: { started: true, runId: start1.runId },
    })
    expect((await p1).ok).toBe(true)

    // 第一次停止超时且未确认退出
    const stop1 = await controller.stop('首次停止')
    expect(stop1.ok).toBe(false)
    expect(w1.killCount).toBe(1)
    expect(controller.hasActiveResources()).toBe(true)
    expect(controller.getSnapshot().unconfirmedWorkerExit).toBe(true)

    // 未收到退出事件前，拒绝 connect / refreshTabs / start，绝不创建第二个进程
    expect((await controller.connect(settings)).ok).toBe(false)
    expect((await controller.refreshTabs(settings)).ok).toBe(false)
    expect((await controller.start(settings, { mode: 'dry', autoDropOnConflict: false })).ok).toBe(false)
    expect(workers.length).toBe(1)

    // 允许重试清理：仍未退出时保持锁定，并再次触发 kill
    const retry1 = await controller.stop('第一次重试清理')
    expect(retry1.ok).toBe(false)
    expect(w1.killCount).toBe(2)
    expect(controller.hasActiveResources()).toBe(true)
    expect(workers.length).toBe(1)

    // 第二次重试期间收到真实退出事件 -> 停止成功并释放锁定
    const pRetry2 = controller.stop('第二次重试清理')
    await new Promise((r) => setTimeout(r, 15))
    w1.emitExit(1)
    const retry2 = await pRetry2
    expect(retry2.ok).toBe(true)
    expect(w1.killCount).toBe(3)
    expect(controller.hasActiveResources()).toBe(false)
    expect(controller.getSnapshot().busy).toBe(false)
    expect(controller.getSnapshot().unconfirmedWorkerExit).toBe(false)
    expect(controller.getSnapshot().phase).toBe('stopped')

    // 确认退出后恢复正常：能够启动新轮次并创建第二个进程
    const p2 = controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    expect(workers.length).toBe(2)
    const w2 = workers[1]
    const start2 = w2.posted.find((m) => m.command === 'start')
    expect(start2).toBeTruthy()
    w2.emitMessage({
      type: 'response',
      requestId: start2.requestId,
      ok: true,
      result: { started: true, runId: start2.runId },
    })
    const r2 = await p2
    expect(r2.ok).toBe(true)

    // 模拟旧进程 w1 迟到或重复触发退出事件 -> 绝不影响新轮次 w2
    w1.emitExit(1)
    w1.emitExit(0)
    const snapAfterLateExit = controller.getSnapshot()
    expect(snapAfterLateExit.busy).toBe(true)
    expect(snapAfterLateExit.runId).toBe(r2.runId)
    expect(snapAfterLateExit.phase).not.toBe('error')
    expect(controller.hasActiveResources()).toBe(true)

    // 正常收尾 w2
    const pStopW2 = controller.stop('结束新轮次')
    await new Promise((r) => setTimeout(r, 15))
    const stopMsgW2 = w2.posted.find((m) => m.command === 'stop')
    w2.emitMessage({ type: 'response', requestId: stopMsgW2.requestId, ok: true, result: { stopped: true } })
    expect((await pStopW2).ok).toBe(true)
    w2.emitExit(0)
    expect(controller.hasActiveResources()).toBe(false)
  })

  it('R01-05: real runner.cjs stops by runId (stale stop cannot stop new run) and issues 0 requests after stop completes', async () => {
    const tmpData = makeTempDir()
    const requestLog: string[] = []
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0]
      requestLog.push(url)
      if (url.includes('YzbIndex')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(
          '<input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/>' +
          '<input type="hidden" id="jg_id_1" value="01"/><input type="hidden" id="zyh_id" value="1001"/>' +
          '<input type="hidden" id="njdm_id" value="2025"/><input type="hidden" id="bh_id" value="B01"/>' +
          '<a onclick="queryCourse(this,\'01\',\'XKZ_R01\',\'2025\',\'1001\',\'1\')">主修课程</a>'
        )
        return
      }
      if (url.includes('YzbDisplay')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<input type="hidden" id="rwlx" value="1"/><input type="hidden" id="xklc" value="1"/>')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      if (url.includes('PartDisplay')) {
        res.end(JSON.stringify({
          tmpList: [{ kch: '660001', kch_id: 'ID_660001', kcmc: '示例课程R01', jxb_id: 'JR1', jxbmc: 'DEMO-01' }],
        }))
        return
      }
      if (url.includes('cxJxbWithKch')) {
        res.end(JSON.stringify([
          { jxb_id: 'JR1', jxbmc: 'DEMO-01', jsxx: '01/DEMO/A', jxbrl: '50', yxzrs: '10', do_jxb_id: 'MOCK_R01' },
        ]))
        return
      }
      res.end('[]')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as any).port}`
    const scopeDir = grab.computeScopeDir(tmpData, base, 'r01_acct')
    fs.mkdirSync(scopeDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopeDir, 'state.json'),
      JSON.stringify({
        cookies: [{ name: 'JSESSIONID', value: 'MOCK', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
        origins: [],
      }),
      'utf8'
    )

    const workerScript = path.resolve(__dirname, '../../worker/runner.cjs')
    const child = fork(workerScript, [], {
      env: { ...process.env, GRABBER_CORE_DIR: coreDir },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })

    const waitMsg = (pred: (m: any) => boolean, timeoutMs = 10000) =>
      new Promise<any>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('worker msg timeout')), timeoutMs)
        const onMsg = (m: any) => {
          if (pred(m)) {
            clearTimeout(t)
            child.off('message', onMsg)
            resolve(m)
          }
        }
        child.on('message', onMsg)
      })

    try {
      await waitMsg((m) => m && m.type === 'ready')

      const pStart = waitMsg((m) => m && m.type === 'response' && m.requestId === 'r01-start')
      const pHit = waitMsg((m) => m && m.type === 'event' && m.event?.type === 'target_status')
      child.send({
        command: 'start',
        requestId: 'r01-start',
        runId: 'run_new_2',
        dataDir: tmpData,
        accountScope: 'r01_acct',
        cfg: {
          base,
          indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
          gnmkdm: 'N253512',
          dryRun: true,
          checkSeat: true,
          intervalSec: 1,
          targets: [{ id: 'rule_r01', kch: '660001', kw: '示例课程R01' }],
        },
      })
      await pStart
      await pHit

      // 旧轮次 runId 的 stop 不得终止新任务 run_new_2
      const pStaleStop = waitMsg((m) => m && m.type === 'response' && m.requestId === 'r01-stale-stop')
      child.send({ command: 'stop', requestId: 'r01-stale-stop', runId: 'run_old_1', reason: '旧轮次停止' })
      const staleRes = await pStaleStop
      expect(staleRes.ok).toBe(true)
      expect(staleRes.result?.stale).toBe(true)
      const countBeforeWait = requestLog.length
      await new Promise((r) => setTimeout(r, 1500))
      expect(requestLog.length).toBeGreaterThan(countBeforeWait)

      // 正确 runId 的 stop 完成后，不应再有任何新请求
      const pRealStop = waitMsg((m) => m && m.type === 'response' && m.requestId === 'r01-real-stop')
      child.send({ command: 'stop', requestId: 'r01-real-stop', runId: 'run_new_2', reason: '正常停止' })
      const realStopRes = await pRealStop
      expect(realStopRes.ok).toBe(true)
      expect(realStopRes.result?.stopped).toBe(true)

      const countAfterStop = requestLog.length
      await new Promise((r) => setTimeout(r, 1800))
      expect(requestLog.length).toBe(countAfterStop)
    } finally {
      child.kill()
      server.close()
    }
  }, 20000)
})
