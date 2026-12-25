import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { TaskController } from '../../electron/main/task-controller'
import type { ManagedWorkerHandle } from '../../electron/main/task-controller'
import { DEFAULT_SETTINGS } from '../../electron/main/validation'
import {
  computeScopeDir,
  inspectManualHoldsInDir,
  loadManualHoldsFromDir,
  MANUAL_HOLDS_FILENAME,
  removeManualHoldInDir,
  saveManualHoldsToDir,
  upsertManualHoldInDir,
} from '../../electron/main/scope-store'
import type { DesktopSettings } from '../../electron/shared/types'

const require = createRequire(import.meta.url)
const coreDir = path.resolve(__dirname, '../../..')
const grab = require(path.join(coreDir, 'grab.js'))

const tempDirs: string[] = []
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-r02-'))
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
  private msgListeners: Array<(m: unknown) => void> = []
  private exitListeners: Array<(code: number) => void> = []
  postMessage(message: unknown): void { this.posted.push(message) }
  onMessage(listener: (message: unknown) => void): void { this.msgListeners.push(listener) }
  onExit(listener: (code: number) => void): void { this.exitListeners.push(listener) }
  kill(): void { queueMicrotask(() => this.emitExit(0)) }
  emitMessage(msg: unknown) { for (const l of this.msgListeners) l(msg) }
  emitExit(code: number) { for (const l of this.exitListeners) l(code) }
}

function makeSettings(overrides?: Partial<DesktopSettings>): DesktopSettings {
  return {
    ...structuredClone(DEFAULT_SETTINGS),
    base: 'https://jwgl.example.edu.cn/jwglxt',
    accountScope: 'acct_A',
    accountProfiles: ['acct_A', 'acct_B'],
    targets: [
      {
        id: 'rule_orig_1',
        kch: '810001',
        kw: '待核对示例课',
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

describe('R02: Persistent manual hold protection across crash, restart, rule changes, and accounts', () => {
  it('R02-01: persists manual_hold across stop/restart, blocks live start even with renamed/re-added rule, allows dry-run, and isolates by account', async () => {
    const dataDir = makeTempDir()
    const worker1 = new FakeWorker()
    const ctrl1 = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker1.emitMessage({ type: 'ready' }))
        return worker1
      },
      getDataDir: () => dataDir,
      onStatus: () => {},
      onLog: () => {},
    })

    const settingsA = makeSettings()
    ctrl1.syncScope(settingsA)

    const pStart1 = ctrl1.start(settingsA, { mode: 'live', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const startMsg1 = worker1.posted.find((m) => m.command === 'start')
    expect(startMsg1).toBeTruthy()
    worker1.emitMessage({
      type: 'response',
      requestId: startMsg1.requestId,
      ok: true,
      result: { started: true, runId: startMsg1.runId },
    })
    const r1 = await pStart1

    // 注入一条 manual_hold 事件（含稳定课程身份 kch_id / kch）
    worker1.emitMessage({
      type: 'event',
      runId: r1.runId,
      event: {
        type: 'target_status',
        ruleId: 'rule_orig_1',
        courseKey: '810001',
        kch_id: 'ID_810001',
        kch: '810001',
        kcmc: '待核对示例课',
        status: 'manual_hold',
        summary: '原课已退但重选未确认，请人工核对',
        ts: Date.now(),
      },
    })

    const pStop = ctrl1.stop('测试停止')
    await new Promise((r) => setTimeout(r, 15))
    const stopMsg = worker1.posted.find((m) => m.command === 'stop')
    worker1.emitMessage({ type: 'response', requestId: stopMsg.requestId, ok: true, result: { stopped: true } })
    await pStop
    await ctrl1.shutdown()

    // 验证已落盘到 (S1, acct_A) 的隔离目录
    const scopeDirA = computeScopeDir(dataDir, settingsA.base, 'acct_A')
    expect(fs.existsSync(path.join(scopeDirA, MANUAL_HOLDS_FILENAME))).toBe(true)

    // 模拟应用重启：新建控制器，读取磁盘持久化待核对记录
    const worker2 = new FakeWorker()
    const ctrl2 = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker2.emitMessage({ type: 'ready' }))
        return worker2
      },
      getDataDir: () => dataDir,
      onStatus: () => {},
      onLog: () => {},
    })
    ctrl2.syncScope(settingsA)
    expect(ctrl2.getSnapshot().manualHolds.length).toBe(1)
    expect(ctrl2.getSnapshot().pendingManualHold).toContain('810001')

    // 更换规则 ID / 删除重加同一课程 -> 正式模式必须拦截，绝不重置为 waiting 或发往 worker
    const renamedSettings = makeSettings({
      targets: [
        {
          id: 'rule_readded_999',
          kch: '810001',
          kw: '待核对示例课',
          teacher: '教师乙',
          cls: '',
          jxbmc: '',
          sksj: '',
          jxdd: '',
          jxb: '',
          njdm_id: '',
        },
      ],
    })
    const blockedLive = await ctrl2.start(renamedSettings, { mode: 'live', autoDropOnConflict: false })
    expect(blockedLive.ok).toBe(false)
    expect(worker2.posted.filter((m) => m.command === 'start').length).toBe(0)
    expect(ctrl2.getSnapshot().targetStatuses['rule_readded_999']?.status).toBe('manual_hold')

    // 若同时存在另一门非待核对课程，正式模式仅放行非待核对课程，拦截待核对课程
    const mixedSettings = makeSettings({
      targets: [
        renamedSettings.targets[0],
        {
          id: 'rule_other_2',
          kch: '820002',
          kw: '正常课程B',
          teacher: '',
          cls: '',
          jxbmc: '',
          sksj: '',
          jxdd: '',
          jxb: '',
          njdm_id: '',
        },
      ],
    })
    const pMixed = ctrl2.start(mixedSettings, { mode: 'live', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const mixedStartMsg = worker2.posted.find((m) => m.command === 'start')
    expect(mixedStartMsg).toBeTruthy()
    expect((mixedStartMsg.cfg.targets as any[]).map((t) => t.kch)).toEqual(['820002'])
    expect(ctrl2.getSnapshot().targetStatuses['rule_readded_999']?.status).toBe('manual_hold')
    worker2.emitMessage({ type: 'response', requestId: mixedStartMsg.requestId, ok: true, result: { started: true, runId: mixedStartMsg.runId } })
    await pMixed
    const pStop2 = ctrl2.stop('混合停止')
    await new Promise((r) => setTimeout(r, 15))
    const stopMsg2 = worker2.posted.filter((m) => m.command === 'stop').at(-1)
    worker2.emitMessage({ type: 'response', requestId: stopMsg2.requestId, ok: true, result: { stopped: true } })
    await pStop2

    // 只读模拟检查（dry mode）仍允许执行
    const pDry = ctrl2.start(renamedSettings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const dryStartMsg = worker2.posted.filter((m) => m.command === 'start').at(-1)
    expect(dryStartMsg).toBeTruthy()
    expect(dryStartMsg.cfg.dryRun).toBe(true)
    worker2.emitMessage({ type: 'response', requestId: dryStartMsg.requestId, ok: true, result: { started: true, runId: dryStartMsg.runId } })
    await pDry
    const pStopDry = ctrl2.stop('模拟停止')
    await new Promise((r) => setTimeout(r, 15))
    const stopMsgDry = worker2.posted.filter((m) => m.command === 'stop').at(-1)
    worker2.emitMessage({ type: 'response', requestId: stopMsgDry.requestId, ok: true, result: { stopped: true } })
    await pStopDry

    // 不同账号 acct_B 不受 acct_A 待核对影响
    const settingsB = makeSettings({ accountScope: 'acct_B' })
    ctrl2.syncScope(settingsB)
    expect(ctrl2.getSnapshot().manualHolds.length).toBe(0)
    expect(ctrl2.getSnapshot().pendingManualHold.length).toBe(0)

    // 切回 acct_A：待核对仍在；人工明确解除后不得自动启动正式任务
    ctrl2.syncScope(settingsA)
    const holdId = ctrl2.getSnapshot().manualHolds[0].holdId
    const postedBeforeClear = worker2.posted.length
    const cleared = await ctrl2.clearManualHold(holdId)
    expect(cleared.ok).toBe(true)
    expect(ctrl2.getSnapshot().manualHolds.length).toBe(0)
    expect(ctrl2.getSnapshot().busy).toBe(false)
    expect(ctrl2.getSnapshot().mode).toBe('dry')
    expect(worker2.posted.length).toBe(postedBeforeClear)
  })

  it('R02-02: core WAL persists pending_write before HTTP submit, recovers crash as manual_hold across keyword rule & isSameCourse, and blocks write on storage failure', async () => {
    const dataDir = makeTempDir()
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const scopeDir = computeScopeDir(dataDir, base, 'acct_wal')
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_WAL', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_WAL|2025|1001' }],
    }

    // 1) 发出写请求前先落盘 pending_write；模拟在途崩溃（不返回正常结果）
    let writeCallsRun1 = 0
    let diskHadPendingDuringSubmit = false
    const rcCrash = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify({
              tmpList: [{ kch: '830001', kch_id: 'ID_830001', kcmc: '崩溃保护示例课', jxb_id: 'J831', jxbmc: '崩溃保护示例课-01' }],
            }),
          }
        }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify([
              { jxb_id: 'J831', jxbmc: '崩溃保护示例课-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_830001' },
            ]),
          }
        }
        if (/xkBcZyZzxkYzb/.test(url)) {
          writeCallsRun1++
          const holdFile = path.join(scopeDir, MANUAL_HOLDS_FILENAME)
          if (fs.existsSync(holdFile)) {
            const raw = fs.readFileSync(holdFile, 'utf8')
            diskHadPendingDuringSubmit = raw.includes('pending_write') && raw.includes('ID_830001')
          }
          // 模拟进程突然崩溃/连接中断，结果未知
          throw new Error('ECONNRESET: 模拟进程崩溃前网络断开')
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }

    const app1 = grab.createGrabber({
      cfg: { base, dryRun: false, targets: [{ id: 'r_old', kch: '830001' }] },
      dataDir,
      accountScope: 'acct_wal',
      templates,
      ensureLogin: async () => rcCrash,
      maxRounds: 1,
    })
    await app1.main()
    expect(writeCallsRun1).toBe(1)
    expect(diskHadPendingDuringSubmit).toBe(true)

    // 2) 新实例使用仅关键词规则 + 不同 ruleId + 不同 kch 字段写法但相同 kch_id（沿用 isSameCourse）
    // 未解除前，模拟写接口调用次数必须始终为 0
    let writeCallsRun2 = 0
    const eventsRun2: any[] = []
    const rcAfterRestart = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify({
              tmpList: [{ kch: 'ALT_830001', kch_id: 'ID_830001', kcmc: '崩溃保护示例课', jxb_id: 'J831', jxbmc: '崩溃保护示例课-01' }],
            }),
          }
        }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify([
              { jxb_id: 'J831', jxbmc: '崩溃保护示例课-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_830001_NEW' },
            ]),
          }
        }
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) {
          writeCallsRun2++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }

    const app2 = grab.createGrabber({
      cfg: { base, dryRun: false, targets: [{ id: 'r_kw_new', kw: '崩溃保护示例课' }] },
      dataDir,
      accountScope: 'acct_wal',
      templates,
      onEvent: (e: any) => eventsRun2.push(e),
      ensureLogin: async () => rcAfterRestart,
      maxRounds: 1,
    })
    await app2.main()
    expect(writeCallsRun2).toBe(0)
    expect(eventsRun2.some((e) => e.type === 'target_status' && e.status === 'manual_hold')).toBe(true)

    // 3) 存储失败时必须阻止对应写操作并明确告警（写接口调用次数 = 0）
    let writeCallsStorageFail = 0
    const eventsStorageFail: any[] = []
    const rcStorageFail = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify({
              tmpList: [{ kch: '840001', kch_id: 'ID_840001', kcmc: '存储失败阻断课', jxb_id: 'J841', jxbmc: '存储失败阻断课-01' }],
            }),
          }
        }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify([
              { jxb_id: 'J841', jxbmc: '存储失败阻断课-01', jsxx: '01/乙教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_840001' },
            ]),
          }
        }
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) {
          writeCallsStorageFail++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }

    const appFail = grab.createGrabber({
      cfg: { base, dryRun: false, targets: [{ id: 'r_fail', kch: '840001' }] },
      dataDir,
      accountScope: 'acct_fail_storage',
      templates,
      persistManualHolds: () => {
        throw new Error('模拟磁盘只读导致待核对写入失败')
      },
      onEvent: (e: any) => eventsStorageFail.push(e),
      ensureLogin: async () => rcStorageFail,
      maxRounds: 1,
    })
    await appFail.main()
    expect(writeCallsStorageFail).toBe(0)
    expect(eventsStorageFail.some((e) => e.type === 'error' && String(e.message || '').includes('存储'))).toBe(true)
  })

  it('R02-03: conflict drop persists pending_write before drop, blocks drop on storage failure, and recovers crash as manual_hold', async () => {
    const dataDir = makeTempDir()
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_CD', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_CD|2025|1001' }],
    }

    // 1) 存储失败时阻止退课写操作（dropCalls = 0）
    let dropCallsFail = 0
    let submitCallsFail = 0
    let failNextPersist = false
    const rcDropFail = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '850001', kch_id: 'ID_850001', kcmc: '冲突退课保护课', jxb_id: 'J851', jxbmc: '冲突退课保护课-01' }] }) }
        }
        if (/ChoosedDisplay/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify([{ kch: '899001', kch_id: 'ID_899001', kcmc: '可退通识课', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_VICTIM', sksj: '星期三第3-4节{1-16周}' }]) }
        }
        if (/JxbWithKch/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J851', jxbmc: '冲突退课保护课-01', jsxx: '01/丙教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期三第3-4节{1-16周}', do_jxb_id: 'CRED_850001' }]) }
        }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitCallsFail++
          failNextPersist = true
          return { status: () => 200, text: async () => JSON.stringify({ flag: '2', msg: '上课时间冲突' }) }
        }
        if (/tuikBc/.test(url)) {
          dropCallsFail++
          return { status: () => 200, text: async () => '1' }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const appDropFail = grab.createGrabber({
      cfg: { base, dryRun: false, autoDropOnConflict: true, targets: [{ id: 'r_cd1', kch: '850001' }] },
      dataDir,
      accountScope: 'acct_cd_fail',
      templates,
      persistManualHolds: (holds: any[]) => {
        if (failNextPersist && holds.some((h) => String(h.reason || '').includes('冲突退选'))) {
          throw new Error('模拟退课前写盘失败')
        }
      },
      ensureLogin: async () => rcDropFail,
      maxRounds: 1,
    })
    await appDropFail.main()
    expect(submitCallsFail).toBe(1)
    expect(dropCallsFail).toBe(0)

    // 2) 退课后重选未确认 -> 持久化 manual_hold，跨重启后写入次数仍为 0
    let dropCalls2 = 0
    let submitCalls2 = 0
    const rcDropUncertain = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '850002', kch_id: 'ID_850002', kcmc: '退后未确认课', jxb_id: 'J852', jxbmc: '退后未确认课-01' }] }) }
        }
        if (/ChoosedDisplay/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify([{ kch: '899002', kch_id: 'ID_899002', kcmc: '可退通识课2', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_V2', sksj: '星期四第3-4节{1-16周}' }]) }
        }
        if (/JxbWithKch/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J852', jxbmc: '退后未确认课-01', jsxx: '01/丁教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期四第3-4节{1-16周}', do_jxb_id: 'CRED_850002' }]) }
        }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitCalls2++
          if (submitCalls2 === 1) return { status: () => 200, text: async () => JSON.stringify({ flag: '2', msg: '上课时间冲突' }) }
          return { status: () => 200, text: async () => JSON.stringify({ flag: '-1', msg: '名额已满' }) }
        }
        if (/tuikBc/.test(url)) {
          dropCalls2++
          return { status: () => 200, text: async () => '1' }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const appCd1 = grab.createGrabber({
      cfg: { base, dryRun: false, autoDropOnConflict: true, targets: [{ id: 'r_cd2', kch: '850002' }] },
      dataDir,
      accountScope: 'acct_cd_ok',
      templates,
      ensureLogin: async () => rcDropUncertain,
      maxRounds: 1,
    })
    await appCd1.main()
    expect(dropCalls2).toBe(1)
    expect(submitCalls2).toBe(2)

    let writesAfterRestart = 0
    const rcAfter = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '850002', kch_id: 'ID_850002', kcmc: '退后未确认课', jxb_id: 'J852', jxbmc: '退后未确认课-01' }] }) }
        }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) {
          return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J852', jxbmc: '退后未确认课-01', jsxx: '01/丁教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期四第3-4节{1-16周}', do_jxb_id: 'CRED_850002_NEW' }]) }
        }
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) {
          writesAfterRestart++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const appCd2 = grab.createGrabber({
      cfg: { base, dryRun: false, autoDropOnConflict: true, targets: [{ id: 'r_cd_readded', kw: '退后未确认课' }] },
      dataDir,
      accountScope: 'acct_cd_ok',
      templates,
      ensureLogin: async () => rcAfter,
      maxRounds: 1,
    })
    await appCd2.main()
    expect(writesAfterRestart).toBe(0)
  })

  it('R02-04 (P0-1 Select): preserves manual_hold and terminates candidate loop on empty/empty-object/bad-text/unknown-flag across continuous scans, rule change, and restart', async () => {
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_P01', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_P01|2025|1001' }],
    }

    for (const ambiguousBody of ['', '{}', '502 Bad Gateway', '{"flag":"99"}', '{"msg":"unknown"}']) {
      const dataDir = makeTempDir()
      const scopeDir = computeScopeDir(dataDir, base, 'acct_p01_sel')
      let submitCalls = 0
      const makeRc = () => ({
        post: async (url: string) => {
          if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
          if (/PartDisplay/.test(url)) {
            return {
              status: () => 200,
              text: async () => JSON.stringify({
                tmpList: [{ kch: '860001', kch_id: 'ID_860001', kcmc: '未知结果选课保护', jxb_id: 'J861', jxbmc: '示例-01' }],
              }),
            }
          }
          if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
          if (/JxbWithKch/.test(url)) {
            // 2 个有优先级的候选班：第 1 班返回未明确响应后必须终止候选遍历，绝不继续提交第 2 班
            return {
              status: () => 200,
              text: async () => JSON.stringify([
                { jxb_id: 'J861', jxbmc: '示例-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_1' },
                { jxb_id: 'J862', jxbmc: '示例-02', jsxx: '02/乙教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_2' },
              ]),
            }
          }
          if (/xkBcZyZzxkYzb/.test(url)) {
            submitCalls++
            return { status: () => 200, text: async () => ambiguousBody }
          }
          return { status: () => 200, text: async () => '[]' }
        },
        dispose: async () => {},
      })

      // 1) 同任务内间隔 31 秒连续扫描 2 轮 + 2 个候选班
      let time = Date.now()
      const clock = { now: () => time, sleep: async (ms: number) => { time += ms } }
      const events1: any[] = []
      const app1 = grab.createGrabber({
        cfg: { base, dryRun: false, intervalSec: 31, targets: [{ id: 'rule_a', kch: '860001', teacher: '甲教师,乙教师' }] },
        clock,
        dataDir,
        accountScope: 'acct_p01_sel',
        templates,
        onEvent: (e: any) => events1.push(e),
        ensureLogin: async () => makeRc(),
        maxRounds: 2,
      })
      await app1.main()
      expect(submitCalls).toBe(1)
      expect(events1.some((e) => e.type === 'target_status' && e.status === 'manual_hold')).toBe(true)
      expect(loadManualHoldsFromDir(scopeDir, false).length).toBe(1)

      // 2) 重启并更换规则 ID 与匹配方式 -> 仍必须保持 0 新增调用
      const app2 = grab.createGrabber({
        cfg: { base, dryRun: false, intervalSec: 31, targets: [{ id: 'rule_b_renamed', kw: '未知结果选课保护', teacher: '甲教师,乙教师' }] },
        clock,
        dataDir,
        accountScope: 'acct_p01_sel',
        templates,
        ensureLogin: async () => makeRc(),
        maxRounds: 2,
      })
      await app2.main()
      expect(submitCalls).toBe(1)
      expect(loadManualHoldsFromDir(scopeDir, false).length).toBe(1)
    }

    // 对照：明确业务失败 (flag=0 / flag=-1) 应正常清理未决记录
    for (const definiteBody of ['{"flag":"0","msg":"学分超出上限"}', '{"flag":"-1","msg":"名额已满"}']) {
      const dataDir = makeTempDir()
      const scopeDir = computeScopeDir(dataDir, base, 'acct_p01_def')
      const rcDef = {
        post: async (url: string) => {
          if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
          if (/PartDisplay/.test(url)) return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '860009', kch_id: 'ID_860009', kcmc: '明确失败对照课', jxb_id: 'J869', jxbmc: '对照-01' }] }) }
          if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
          if (/JxbWithKch/.test(url)) return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J869', jxbmc: '对照-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_9' }]) }
          if (/xkBcZyZzxkYzb/.test(url)) return { status: () => 200, text: async () => definiteBody }
          return { status: () => 200, text: async () => '[]' }
        },
        dispose: async () => {},
      }
      const appDef = grab.createGrabber({
        cfg: { base, dryRun: false, targets: [{ id: 'rule_def', kch: '860009' }] },
        dataDir,
        accountScope: 'acct_p01_def',
        templates,
        ensureLogin: async () => rcDef,
        maxRounds: 1,
      })
      await appDef.main()
      expect(loadManualHoldsFromDir(scopeDir, false).length).toBe(0)
    }
  })

  it('R02-05 (P0-1 Drop): preserves manual_hold and stops candidate loop when drop response is empty/empty-object/bad-text/unknown-code across scans, rule change, and restart', async () => {
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_DROP', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_DROP|2025|1001' }],
    }

    for (const ambiguousDrop of ['', '{}', 'unexpected drop error', '{"flag":"99"}', '99']) {
      const dataDir = makeTempDir()
      const scopeDir = computeScopeDir(dataDir, base, 'acct_p01_drop')
      let submitCalls = 0
      let dropCalls = 0
      const makeRc = () => ({
        post: async (url: string) => {
          if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
          if (/PartDisplay/.test(url)) {
            return {
              status: () => 200,
              text: async () => JSON.stringify({
                tmpList: [{ kch: '870001', kch_id: 'ID_870001', kcmc: '退课未知保护课', jxb_id: 'J871', jxbmc: '退课-01' }],
              }),
            }
          }
          if (/ChoosedDisplay/.test(url)) {
            return {
              status: () => 200,
              text: async () => JSON.stringify([
                { kch: '899101', kch_id: 'ID_899101', kcmc: '可退旧选修课', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_VICTIM_1', sksj: '星期一第3-4节{1-16周}' },
              ]),
            }
          }
          if (/JxbWithKch/.test(url)) {
            return {
              status: () => 200,
              text: async () => JSON.stringify([
                { jxb_id: 'J871', jxbmc: '退课-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期一第3-4节{1-16周}', do_jxb_id: 'CRED_D1' },
                { jxb_id: 'J872', jxbmc: '退课-02', jsxx: '02/乙教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}', do_jxb_id: 'CRED_D2' },
              ]),
            }
          }
          if (/xkBcZyZzxkYzb/.test(url)) {
            submitCalls++
            return { status: () => 200, text: async () => JSON.stringify({ flag: '2', msg: '上课时间冲突' }) }
          }
          if (/tuikBc/.test(url)) {
            dropCalls++
            return { status: () => 200, text: async () => ambiguousDrop }
          }
          return { status: () => 200, text: async () => '[]' }
        },
        dispose: async () => {},
      })

      let time = Date.now()
      const clock = { now: () => time, sleep: async (ms: number) => { time += ms } }
      const app1 = grab.createGrabber({
        cfg: { base, dryRun: false, autoDropOnConflict: true, intervalSec: 61, targets: [{ id: 'r_drop_a', kch: '870001', teacher: '甲教师,乙教师' }] },
        clock,
        dataDir,
        accountScope: 'acct_p01_drop',
        templates,
        ensureLogin: async () => makeRc(),
        maxRounds: 2,
      })
      await app1.main()
      // 仅调用 1 次冲突提交 + 1 次退课，不继续遍历候选班、不重选、下一轮也不再调用
      expect(submitCalls).toBe(1)
      expect(dropCalls).toBe(1)
      expect(loadManualHoldsFromDir(scopeDir, false).length).toBe(1)

      // 重启且更换规则 ID -> 仍累计 1 次退课与 1 次提交
      const app2 = grab.createGrabber({
        cfg: { base, dryRun: false, autoDropOnConflict: true, intervalSec: 61, targets: [{ id: 'r_drop_b', kw: '退课未知保护课', teacher: '甲教师,乙教师' }] },
        clock,
        dataDir,
        accountScope: 'acct_p01_drop',
        templates,
        ensureLogin: async () => makeRc(),
        maxRounds: 2,
      })
      await app2.main()
      expect(submitCalls).toBe(1)
      expect(dropCalls).toBe(1)
      expect(loadManualHoldsFromDir(scopeDir, false).length).toBe(1)
    }
  })

  it('R02-06 (P0-2): distinguishes missing vs corrupted manual-holds.json, preserves original file, blocks live writes in main and core, and allows read-only checks', async () => {
    const dataDir = makeTempDir()
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const settings = makeSettings({ base, accountScope: 'acct_corrupt', accountProfiles: ['acct_corrupt'] })
    const scopeDir = computeScopeDir(dataDir, base, 'acct_corrupt')

    // 1) 首次无文件 -> 正常非损坏
    const freshCheck = inspectManualHoldsInDir(scopeDir, true)
    expect(freshCheck.ok).toBe(true)
    expect(freshCheck.exists).toBe(false)
    expect(freshCheck.corrupted).toBe(false)

    // 2) 预置截断损坏的 manual-holds.json
    fs.mkdirSync(scopeDir, { recursive: true })
    const holdFile = path.join(scopeDir, MANUAL_HOLDS_FILENAME)
    const corruptedRaw = '{"version":1,"holds":[{"kch":"810001","status":"manual_hold"'
    fs.writeFileSync(holdFile, corruptedRaw, 'utf8')

    const damagedCheck = inspectManualHoldsInDir(scopeDir, true)
    expect(damagedCheck.ok).toBe(false)
    expect(damagedCheck.exists).toBe(true)
    expect(damagedCheck.corrupted).toBe(true)
    expect(damagedCheck.error).toContain('损坏')
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    // 写入/更新/删除均须拒绝覆盖原文件
    expect(() => saveManualHoldsToDir(scopeDir, [])).toThrow()
    expect(() => upsertManualHoldInDir(scopeDir, {
      holdId: 'H1', kch_id: 'ID1', kch: '810001', kcmc: '测试', status: 'manual_hold', reason: 'test', createdAt: 1, updatedAt: 1,
    })).toThrow()
    expect(() => removeManualHoldInDir(scopeDir, '810001')).toThrow()
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    // 3) 主进程 TaskController：阻止 live，允许 dry / connect / refreshTabs，并保留原件与恢复提示
    const worker = new FakeWorker()
    const ctrl = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker.emitMessage({ type: 'ready' }))
        return worker
      },
      getDataDir: () => dataDir,
      onStatus: () => {},
      onLog: () => {},
    })
    ctrl.syncScope(settings)
    expect(ctrl.getSnapshot().manualHoldStorageError).toContain('损坏')

    const liveBlocked = await ctrl.start(settings, { mode: 'live', autoDropOnConflict: false })
    expect(liveBlocked.ok).toBe(false)
    expect(liveBlocked.error).toContain('损坏')
    expect(worker.posted.filter((m) => m.command === 'start').length).toBe(0)
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    // 禁止通过 clearManualHold 覆盖损坏文件
    const clearBlocked = await ctrl.clearManualHold('810001')
    expect(clearBlocked.ok).toBe(false)
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    // 只读模拟运行允许启动
    const pDry = ctrl.start(settings, { mode: 'dry', autoDropOnConflict: false })
    await new Promise((r) => setTimeout(r, 15))
    const dryMsg = worker.posted.find((m) => m.command === 'start')
    expect(dryMsg).toBeTruthy()
    expect(dryMsg.cfg.dryRun).toBe(true)
    worker.emitMessage({ type: 'response', requestId: dryMsg.requestId, ok: true, result: { started: true, runId: dryMsg.runId } })
    expect((await pDry).ok).toBe(true)
    const pStop = ctrl.stop('停止只读')
    await new Promise((r) => setTimeout(r, 15))
    const stopMsg = worker.posted.find((m) => m.command === 'stop')
    worker.emitMessage({ type: 'response', requestId: stopMsg.requestId, ok: true, result: { stopped: true } })
    await pStop
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    // 4) 核心 grab.js：live 模式拒绝写接口且保留原文件；dry 模式允许只读扫描且保留原文件
    let coreWrites = 0
    let coreQueries = 0
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_C', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_C|2025|1001' }],
    }
    const mockRc = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) {
          coreQueries++
          return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '810001', kch_id: 'ID_810001', kcmc: '损坏保护课', jxb_id: 'J811', jxbmc: '损坏-01' }] }) }
        }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J811', jxbmc: '损坏-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_C' }]) }
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) {
          coreWrites++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }

    const coreEvents: any[] = []
    const appLiveCorrupt = grab.createGrabber({
      cfg: { base, dryRun: false, targets: [{ id: 'r_c_live', kch: '810001' }] },
      dataDir,
      accountScope: 'acct_corrupt',
      templates,
      onEvent: (e: any) => coreEvents.push(e),
      ensureLogin: async () => mockRc,
      maxRounds: 1,
    })
    await appLiveCorrupt.main()
    expect(coreWrites).toBe(0)
    expect(coreEvents.some((e) => e.type === 'error' && e.code === 'MANUAL_HOLD_STORAGE_CORRUPTED')).toBe(true)
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)

    const appDryCorrupt = grab.createGrabber({
      cfg: { base, dryRun: true, targets: [{ id: 'r_c_dry', kch: '810001' }] },
      dataDir,
      accountScope: 'acct_corrupt',
      templates,
      ensureLogin: async () => mockRc,
      maxRounds: 1,
    })
    await appDryCorrupt.main()
    expect(coreQueries).toBeGreaterThan(0)
    expect(coreWrites).toBe(0)
    expect(fs.readFileSync(holdFile, 'utf8')).toBe(corruptedRaw)
  })

  it('R02-07 (flag=6 display): marks flag=6 as submitted (not selected) while keeping claim to prevent duplicate submits, and emits selected only when ChoosedDisplay matches', async () => {
    const dataDir = makeTempDir()
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const templates = {
      pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
      tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_F6', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_F6|2025|1001' }],
    }

    // 1) 已选列表为空，提交返回 flag=6 -> 不得标记 selected（课表已核实），标记 submitted 并保持同课不重复提交
    let submitCount = 0
    const statusesF6: any[] = []
    let time = Date.now()
    const clock = { now: () => time, sleep: async (ms: number) => { time += ms } }
    const rcF6 = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '880006', kch_id: 'ID_880006', kcmc: '测试flag6课', jxb_id: 'J886', jxbmc: 'F6-01' }] }) }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J886', jxbmc: 'F6-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_F6' }]) }
        if (/xkBcZyZzxkYzb/.test(url)) {
          submitCount++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '6' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const appF6 = grab.createGrabber({
      cfg: { base, dryRun: false, intervalSec: 5, targets: [{ id: 'r_f6', kch: '880006' }] },
      clock,
      dataDir,
      accountScope: 'acct_f6',
      templates,
      onEvent: (e: any) => { if (e.type === 'target_status') statusesF6.push(e) },
      ensureLogin: async () => rcF6,
      maxRounds: 2,
    })
    await appF6.main()
    expect(submitCount).toBe(1)
    expect(appF6.state.claim['880006']).toBe(true)
    expect(statusesF6.some((s) => s.status === 'submitted')).toBe(true)
    expect(statusesF6.some((s) => s.status === 'selected')).toBe(false)

    // 2) 已选列表实际匹配该课 -> 才标记 selected（课表已核实），且提交次数为 0
    let verifiedSubmits = 0
    const statusesVerified: any[] = []
    const rcVerified = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '880006', kch_id: 'ID_880006', kcmc: '测试flag6课', jxb_id: 'J886', jxbmc: 'F6-01' }] }) }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => JSON.stringify([{ kch: '880006', kch_id: 'ID_880006', kcmc: '测试flag6课' }]) }
        if (/xkBcZyZzxkYzb/.test(url)) {
          verifiedSubmits++
          return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const appVerified = grab.createGrabber({
      cfg: { base, dryRun: false, targets: [{ id: 'r_f6_v', kch: '880006' }] },
      clock,
      dataDir,
      accountScope: 'acct_f6_v',
      templates,
      onEvent: (e: any) => { if (e.type === 'target_status') statusesVerified.push(e) },
      ensureLogin: async () => rcVerified,
      maxRounds: 1,
    })
    await appVerified.main()
    expect(verifiedSubmits).toBe(0)
    expect(statusesVerified.some((s) => s.status === 'selected')).toBe(true)
  })
})
