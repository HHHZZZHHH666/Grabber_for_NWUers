import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { createRequire } from 'node:module'
import { SettingsStore } from '../../electron/main/settings-store'
import { TaskController } from '../../electron/main/task-controller'
import type { ManagedWorkerHandle } from '../../electron/main/task-controller'
import { DEFAULT_SETTINGS } from '../../electron/main/validation'
import type { DesktopSettings, LogEntry, StatusEvent } from '../../electron/shared/types'

const require = createRequire(import.meta.url)
const coreDir = path.resolve(__dirname, '../../..')
const grab = require(path.join(coreDir, 'grab.js'))

const tempDirs: string[] = []
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-r03-'))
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

function createNodeWorker(): ManagedWorkerHandle {
  const workerScript = path.resolve(__dirname, '../../worker/runner.cjs')
  const child = fork(workerScript, [], {
    env: { ...process.env, GRABBER_CORE_DIR: coreDir },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  return {
    postMessage(message: unknown) { child.send(message as any) },
    onMessage(listener: (message: unknown) => void) { child.on('message', listener) },
    onExit(listener: (code: number) => void) { child.on('exit', (code) => listener(code ?? 1)) },
    kill() { child.kill() },
  }
}

async function startMockSite(siteTag: string, tabName: string, kch: string) {
  const server = http.createServer((req, res) => {
    const url = (req.url || '/').split('?')[0]
    if (url.includes('YzbIndex')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        '<input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/>' +
        '<input type="hidden" id="jg_id_1" value="01"/><input type="hidden" id="zyh_id" value="1001"/>' +
        '<input type="hidden" id="njdm_id" value="2025"/><input type="hidden" id="bh_id" value="B01"/>' +
        `<a onclick="queryCourse(this,'01','XKZ_${siteTag}','2025','1001','1')">${tabName}</a>`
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
        tmpList: [{ kch, kch_id: `ID_${kch}`, kcmc: `${siteTag}课程`, jxb_id: `J_${kch}`, jxbmc: `${siteTag}-01` }],
      }))
      return
    }
    if (url.includes('cxJxbWithKch')) {
      res.end(JSON.stringify([
        { jxb_id: `J_${kch}`, jxbmc: `${siteTag}-01`, jsxx: '01/示例教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: `CRED_${siteTag}` },
      ]))
      return
    }
    res.end('[]')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as any).port
  return { server, base: `http://127.0.0.1:${port}` }
}

describe('R03: Site and account scope isolation through desktop entrypoints', () => {
  it('R03-01: blocks connect, refreshTabs, and start when accountScope is unconfirmed or reserved "default"', async () => {
    const worker = new FakeWorker()
    const controller = new TaskController({
      createWorker: () => {
        queueMicrotask(() => worker.emitMessage({ type: 'ready' }))
        return worker
      },
      getDataDir: () => makeTempDir(),
      onStatus: () => {},
      onLog: () => {},
    })

    const unconfirmed = {
      ...structuredClone(DEFAULT_SETTINGS),
      base: 'https://jwgl.example.edu.cn/jwglxt',
      accountScope: '',
    } as DesktopSettings

    const rConn = await controller.connect(unconfirmed)
    const rRef = await controller.refreshTabs(unconfirmed)
    const rStart = await controller.start(unconfirmed, { mode: 'dry', autoDropOnConflict: false })
    expect(rConn.ok).toBe(false)
    expect(rRef.ok).toBe(false)
    expect(rStart.ok).toBe(false)
    expect(worker.posted.length).toBe(0)

    const reservedDefault = { ...unconfirmed, accountScope: 'default' } as DesktopSettings
    expect((await controller.connect(reservedDefault)).ok).toBe(false)
    expect((await controller.refreshTabs(reservedDefault)).ok).toBe(false)
    expect((await controller.start(reservedDefault, { mode: 'dry', autoDropOnConflict: false })).ok).toBe(false)
    expect(worker.posted.length).toBe(0)
  })

  it('R03-02: preserves legacy default directory untouched and does not assign it to a new account profile', async () => {
    const dataDir = makeTempDir()
    const base = 'https://jwgl.example.edu.cn/jwglxt'
    const legacyDir = grab.computeScopeDir(dataDir, base, 'default')
    fs.mkdirSync(legacyDir, { recursive: true })
    const legacyStatePath = path.join(legacyDir, 'state.json')
    const legacyContent = JSON.stringify({ cookies: [{ name: 'JSESSIONID', value: 'LEGACY_SECRET_TOKEN' }], origins: [] })
    fs.writeFileSync(legacyStatePath, legacyContent, 'utf8')

    const store = new SettingsStore(dataDir)
    const saved = store.save({
      ...structuredClone(DEFAULT_SETTINGS),
      base,
      accountScope: 'stu_a',
    } as DesktopSettings)
    expect(saved.ok).toBe(true)

    const newScopeDir = grab.computeScopeDir(dataDir, base, 'stu_a')
    expect(newScopeDir).not.toBe(legacyDir)
    // 新档案目录不得自动继承旧默认目录的 state.json
    expect(fs.existsSync(path.join(newScopeDir, 'state.json'))).toBe(false)
    // 旧默认目录必须原样保留，不能被删除或改写
    expect(fs.existsSync(legacyStatePath)).toBe(true)
    expect(fs.readFileSync(legacyStatePath, 'utf8')).toBe(legacyContent)

    const controller = new TaskController({
      createWorker: () => new FakeWorker(),
      getDataDir: () => dataDir,
      onStatus: () => {},
      onLog: () => {},
    })
    controller.syncScope(saved.settings!)
    const snap = controller.getSnapshot()
    expect((snap as any).activeScope?.legacyDefaultExists).toBe(true)
    expect(JSON.stringify(snap)).not.toContain('LEGACY_SECRET_TOKEN')
  })

  it('R03-03: isolates S1/A, S1/B, S2/A across connect, refreshTabs, dry-run, restart, and switch-back; clears stale UI state on switch', async () => {
    const dataDir = makeTempDir()
    const s1 = await startMockSite('S1', 'S1主修课', '710001')
    const s2 = await startMockSite('S2', 'S2通识课', '720001')
    const statuses: StatusEvent[] = []
    const logs: LogEntry[] = []

    const store = new SettingsStore(dataDir, { allowLocalHttp: true })
    const controller = new TaskController({
      createWorker: createNodeWorker,
      getDataDir: () => dataDir,
      allowLocalHttp: true,
      onStatus: (e) => statuses.push(e),
      onLog: (l) => logs.push(l),
    })

    // 预置三个独立虚构会话到各自的隔离目录（模拟各身份分别完成浏览器登录）
    const seedSession = (base: string, acct: string, cookieVal: string) => {
      const dir = grab.computeScopeDir(dataDir, base, acct)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'state.json'),
        JSON.stringify({
          cookies: [{ name: 'JSESSIONID', value: cookieVal, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
          origins: [],
        }),
        'utf8'
      )
      return dir
    }

    const dirS1A = seedSession(s1.base, 'acct_A', 'COOKIE_S1_A_SECRET')
    const dirS1B = seedSession(s1.base, 'acct_B', 'COOKIE_S1_B_SECRET')
    const dirS2A = seedSession(s2.base, 'acct_A', 'COOKIE_S2_A_SECRET')
    expect(new Set([dirS1A, dirS1B, dirS2A]).size).toBe(3)

    try {
      // 1) S1 + A：保存目标 -> connect -> refreshTabs -> start(dry) -> stop
      const saveS1A = store.save({
        ...structuredClone(DEFAULT_SETTINGS),
        base: s1.base,
        accountScope: 'acct_A',
        intervalSec: 1,
        targets: [{ id: 'r_s1a', kch: '710001', kw: 'S1课程', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' }],
      } as DesktopSettings)
      expect(saveS1A.ok).toBe(true)
      controller.syncScope(saveS1A.settings!)

      const connS1A = await controller.connect(saveS1A.settings!)
      expect(connS1A.ok).toBe(true)
      expect(connS1A.authenticated).toBe(true)

      const refS1A = await controller.refreshTabs(saveS1A.settings!)
      expect(refS1A.ok).toBe(true)
      expect(refS1A.tabs?.[0]?.name).toBe('S1主修课')
      expect(fs.existsSync(path.join(dirS1A, 'templates.json'))).toBe(true)
      expect(fs.existsSync(path.join(dirS1B, 'templates.json'))).toBe(false)

      const runS1A = await controller.start(saveS1A.settings!, { mode: 'dry', autoDropOnConflict: false })
      expect(runS1A.ok).toBe(true)
      await new Promise((r) => setTimeout(r, 900))
      await controller.stop('S1A完成')

      const snapS1A = controller.getSnapshot()
      expect(snapS1A.connection).toBe('authenticated')
      expect(snapS1A.tabs.length).toBe(1)
      expect(snapS1A.logs.length).toBeGreaterThan(0)
      expect(JSON.stringify(snapS1A)).not.toContain('COOKIE_S1_A_SECRET')

      // 2) 切换同站账号 S1 + B -> 立即清除旧登录标记、分项、查询时间、目标状态和日志
      const saveS1B = store.save({
        ...saveS1A.settings!,
        accountScope: 'acct_B',
      } as DesktopSettings)
      expect(saveS1B.ok).toBe(true)
      expect(saveS1B.settings!.targets).toEqual([])
      controller.syncScope(saveS1B.settings!)

      const snapAfterSwitchB = controller.getSnapshot()
      expect(snapAfterSwitchB.connection).toBe('disconnected')
      expect(snapAfterSwitchB.tabs).toEqual([])
      expect(snapAfterSwitchB.lastQueryAt).toBeNull()
      expect(snapAfterSwitchB.targetStatuses).toEqual({})
      expect(snapAfterSwitchB.logs).toEqual([])

      // 在 S1 + B 重新验证后显示已登录，并写入独立模板目录
      const refS1B = await controller.refreshTabs(saveS1B.settings!)
      expect(refS1B.ok).toBe(true)
      expect(controller.getSnapshot().connection).toBe('authenticated')
      expect(fs.existsSync(path.join(dirS1B, 'templates.json'))).toBe(true)
      expect(fs.existsSync(path.join(dirS2A, 'templates.json'))).toBe(false)

      // 3) 切换至站点 S2 + A -> 清除旧状态，验证 S2 独立目录与分项
      const saveS2A = store.save({
        ...saveS1B.settings!,
        base: s2.base,
        accountScope: 'acct_A',
      } as DesktopSettings)
      expect(saveS2A.ok).toBe(true)
      controller.syncScope(saveS2A.settings!)
      expect(controller.getSnapshot().connection).toBe('disconnected')
      expect(controller.getSnapshot().tabs).toEqual([])

      const refS2A = await controller.refreshTabs(saveS2A.settings!)
      expect(refS2A.ok).toBe(true)
      expect(refS2A.tabs?.[0]?.name).toBe('S2通识课')
      expect(fs.existsSync(path.join(dirS2A, 'templates.json'))).toBe(true)

      // 4) 重启模拟并切回 S1 + A：恢复 A 的目标配置，但登录状态须重新验证
      await controller.shutdown()
      const store2 = new SettingsStore(dataDir, { allowLocalHttp: true })
      const loadedAfterRestart = store2.load()
      expect((loadedAfterRestart as any).accountScope).toBe('acct_A')
      expect(loadedAfterRestart.base).toBe(s2.base)

      const switchedBack = store2.save({
        ...loadedAfterRestart,
        base: s1.base,
        accountScope: 'acct_A',
      } as DesktopSettings)
      expect(switchedBack.ok).toBe(true)
      expect(switchedBack.settings!.targets.map((t) => t.kch)).toEqual(['710001'])
    } finally {
      await controller.shutdown()
      s1.server.close()
      s2.server.close()
    }
  }, 25000)
})
