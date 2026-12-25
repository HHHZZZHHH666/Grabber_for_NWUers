import { describe, it, expect, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fork, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { TaskController } from '../../electron/main/task-controller'
import type { ManagedWorkerHandle } from '../../electron/main/task-controller'
import { buildCoreConfig, DEFAULT_SETTINGS } from '../../electron/main/validation'
import type { DesktopSettings } from '../../electron/shared/types'

const require = createRequire(import.meta.url)
const coreDir = path.resolve(__dirname, '../../..')
const grab = require(path.join(coreDir, 'grab.js'))

const tempDirs: string[] = []
function makeTempDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-r457-'))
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

describe('R04: Read-only connect & refreshTabs work when specified tabs are empty', () => {
  it('R04-01: allows connect and refreshTabs with empty specified selection while blocking dry/live start and preserving leading zeros', async () => {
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

    const settings: DesktopSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      base: 'https://jwgl.example.edu.cn/jwglxt',
      accountScope: 'stu_r04',
      accountProfiles: ['stu_r04'],
      tabScopeMode: 'specified',
      selectedKklxdm: [],
      targets: [
        { id: 'r1', kch: '910001', kw: '示例课', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
      ],
    }

    // 1) connect 允许执行（使用自动发现配置，不修改原 settings）
    const pConn = controller.connect(settings)
    await new Promise((r) => setTimeout(r, 15))
    const connMsg = worker.posted.find((m) => m.command === 'connect')
    expect(connMsg).toBeTruthy()
    expect('kklxdm' in connMsg.cfg).toBe(false)
    expect(settings.tabScopeMode).toBe('specified')
    expect(settings.selectedKklxdm).toEqual([])
    worker.emitMessage({
      type: 'response',
      requestId: connMsg.requestId,
      ok: true,
      result: { ok: true, authenticated: true, tabs: [{ key: '01|X', kklxdm: '01', name: '主修', count: 5, status: 'ok', updatedAt: Date.now() }] },
    })
    const connRes = await pConn
    expect(connRes.ok).toBe(true)

    // 2) refreshTabs 允许执行（使用自动发现配置，保留用户原选择）
    const pRef = controller.refreshTabs(settings)
    await new Promise((r) => setTimeout(r, 15))
    const refMsg = worker.posted.find((m) => m.command === 'refreshTabs')
    expect(refMsg).toBeTruthy()
    expect('kklxdm' in refMsg.cfg).toBe(false)
    worker.emitMessage({
      type: 'response',
      requestId: refMsg.requestId,
      ok: true,
      result: { ok: true, tabs: [{ key: '01|X', kklxdm: '01', name: '主修', count: 5, status: 'ok', updatedAt: Date.now() }] },
    })
    const refRes = await pRef
    expect(refRes.ok).toBe(true)

    // 3) 模拟与正式监控均禁止启动
    const dryBlocked = await controller.start(settings, { mode: 'dry', autoDropOnConflict: false })
    const liveBlocked = await controller.start(settings, { mode: 'live', autoDropOnConflict: false })
    expect(dryBlocked.ok).toBe(false)
    expect(liveBlocked.ok).toBe(false)
    expect(worker.posted.filter((m) => m.command === 'start').length).toBe(0)

    // 4) 指定编码保留前导零
    const withCodes = { ...settings, selectedKklxdm: ['01', '05'] }
    const built = buildCoreConfig(withCodes, { mode: 'live', autoDropOnConflict: false })
    expect(built.ok).toBe(true)
    expect(built.cfg?.kklxdm).toEqual(['01', '05'])
  })
})

describe('R05: Beep toggle controls actual playback for normal & conflict-reselect success without altering CLI', () => {
  async function runDesktopSuccessCase(opts: { beep: boolean; conflictFlow: boolean }) {
    const dataDir = makeTempDir()
    let submitSeq = 0
    const server = http.createServer((req, res) => {
      const url = (req.url || '/').split('?')[0]
      if (url.includes('YzbIndex')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(
          '<input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/>' +
          '<input type="hidden" id="jg_id_1" value="01"/><input type="hidden" id="zyh_id" value="1001"/>' +
          '<input type="hidden" id="njdm_id" value="2025"/><input type="hidden" id="bh_id" value="B01"/>' +
          '<a onclick="queryCourse(this,\'10\',\'XKZ_R05\',\'2025\',\'1001\',\'1\')">通识课程</a>'
        )
        return
      }
      if (url.includes('YzbDisplay')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<input type="hidden" id="rwlx" value="2"/><input type="hidden" id="xklc" value="1"/>')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      if (url.includes('PartDisplay')) {
        res.end(JSON.stringify({
          tmpList: [{ kch: '950001', kch_id: 'ID_950001', kcmc: '提示音测试课', jxb_id: 'J951', jxbmc: '提示音测试课-01' }],
        }))
        return
      }
      if (url.includes('ChoosedDisplay')) {
        if (opts.conflictFlow) {
          res.end(JSON.stringify([
            { kch: '959999', kch_id: 'ID_959999', kcmc: '可退通识课', kklxdm: '10', rwlx: '2', do_jxb_id: 'DROP_R05', sksj: '星期二第3-4节{1-16周}' },
          ]))
        } else {
          res.end('[]')
        }
        return
      }
      if (url.includes('cxJxbWithKch')) {
        res.end(JSON.stringify([
          { jxb_id: 'J951', jxbmc: '提示音测试课-01', jsxx: '01/甲教师/教授', jxbrl: '50', yxzrs: '10', sksj: '星期二第3-4节{1-16周}', do_jxb_id: 'CRED_R05' },
        ]))
        return
      }
      if (url.includes('tuikBc')) {
        res.end('1')
        return
      }
      if (url.includes('xkBcZyZzxkYzb')) {
        submitSeq++
        if (opts.conflictFlow && submitSeq === 1) {
          res.end(JSON.stringify({ flag: '2', msg: '上课时间冲突' }))
        } else {
          res.end(JSON.stringify({ flag: '1' }))
        }
        return
      }
      res.end('[]')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as any).port}`
    const scopeDir = grab.computeScopeDir(dataDir, base, 'acct_r05')
    fs.mkdirSync(scopeDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopeDir, 'state.json'),
      JSON.stringify({
        cookies: [{ name: 'JSESSIONID', value: 'MOCK_R05', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }],
        origins: [],
      }),
      'utf8'
    )

    let beepCount = 0
    let doneResolved = false
    let resolveDone!: () => void
    const donePromise = new Promise<void>((r) => { resolveDone = r })

    const controller = new TaskController({
      createWorker: createNodeWorker,
      getDataDir: () => dataDir,
      allowLocalHttp: true,
      onBeep: () => { beepCount++ },
      onStatus: (evt) => {
        if (evt.type === 'target_status' && evt.snapshot.targetStatuses['r_beep']?.status === 'submitted') {
          if (!doneResolved) {
            doneResolved = true
            resolveDone()
          }
        }
      },
      onLog: () => {},
    })

    const settings: DesktopSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      base,
      accountScope: 'acct_r05',
      accountProfiles: ['acct_r05'],
      beep: opts.beep,
      intervalSec: 5,
      targets: [
        { id: 'r_beep', kch: '950001', kw: '提示音测试课', teacher: '', cls: '', jxbmc: '', sksj: '', jxdd: '', jxb: '', njdm_id: '' },
      ],
    }

    try {
      const startRes = await controller.start(settings, {
        mode: 'live',
        autoDropOnConflict: opts.conflictFlow,
        beep: opts.beep,
      })
      expect(startRes.ok).toBe(true)
      await Promise.race([
        donePromise,
        new Promise((_, rej) => setTimeout(() => rej(new Error('R05 timeout waiting for submitted')), 10000)),
      ])
      await new Promise((r) => setTimeout(r, 150))
      await controller.stop('R05完成')
      return beepCount
    } finally {
      await controller.shutdown()
      server.close()
    }
  }

  it('R05-01: normal success plays 0 times when beep=false and 1 time when beep=true', async () => {
    expect(await runDesktopSuccessCase({ beep: false, conflictFlow: false })).toBe(0)
    expect(await runDesktopSuccessCase({ beep: true, conflictFlow: false })).toBe(1)
  }, 20000)

  it('R05-02: conflict reselect success plays 0 times when beep=false and 1 time when beep=true', async () => {
    expect(await runDesktopSuccessCase({ beep: false, conflictFlow: true })).toBe(0)
    expect(await runDesktopSuccessCase({ beep: true, conflictFlow: true })).toBe(1)
  }, 20000)

  it('R05-03: CLI grab.createGrabber beep callback behavior remains unchanged', async () => {
    let cliBeeps = 0
    const rc = {
      post: async (url: string) => {
        if (/ZzxkYzbDisplay\.html/.test(url)) return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        if (/PartDisplay/.test(url)) return { status: () => 200, text: async () => JSON.stringify({ tmpList: [{ kch: '950009', kch_id: 'ID_950009', kcmc: 'CLI课', jxb_id: 'J9', jxbmc: 'CLI-01' }] }) }
        if (/ChoosedDisplay/.test(url)) return { status: () => 200, text: async () => '[]' }
        if (/JxbWithKch/.test(url)) return { status: () => 200, text: async () => JSON.stringify([{ jxb_id: 'J9', jxbmc: 'CLI-01', jsxx: '01/老师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'CRED_CLI' }]) }
        if (/xkBcZyZzxkYzb/.test(url)) return { status: () => 200, text: async () => JSON.stringify({ flag: '1' }) }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }
    const app = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: false, targets: [{ kch: '950009' }] },
      templates: {
        pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
        tabs: [{ name: '通识', kklxdm: '10', xkkz_id: 'XKZ_CLI', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_CLI|2025|1001' }],
      },
      beep: () => { cliBeeps++ },
      ensureLogin: async () => rc,
      maxRounds: 1,
    })
    await app.main()
    expect(cliBeeps).toBe(1)
  })
})

describe('R07: verify-package.mjs distinguishes Valid, NotSigned, CheckFailed, and Invalid signatures', () => {
  it.runIf(process.platform === 'win32')('使用系统模块核验签名，不依赖调用方的 PSModulePath', () => {
    const directory = makeTempDir()
    const unsignedFile = path.join(directory, '签名 样例.ps1')
    fs.writeFileSync(unsignedFile, "Write-Output 'sample'\n")
    const result = spawnSync(process.execPath, [
      '--input-type=module',
      '--eval',
      `import { checkAuthenticode } from './scripts/verify-package.mjs'
       console.log(JSON.stringify(checkAuthenticode(process.argv[1])))`,
      unsignedFile,
    ], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, PSModulePath: directory, GRABBER_VERIFY_SIG_MODE: '' },
      encoding: 'utf8',
      timeout: 25000,
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ status: 'NotSigned', acceptable: true })
  }, 30000)

  it('R07-01: classifies all four signature states accurately', async () => {
    const mod = await import('../../scripts/verify-package.mjs')
    expect(typeof mod.classifyAuthenticodeResult).toBe('function')

    const valid = mod.classifyAuthenticodeResult({ ok: true, status: 'Valid', statusMessage: '' })
    expect(valid.category).toBe('valid')
    expect(valid.acceptable).toBe(true)

    const unsigned = mod.classifyAuthenticodeResult({ ok: true, status: 'NotSigned', statusMessage: '' })
    expect(unsigned.category).toBe('not_signed')
    expect(unsigned.acceptable).toBe(true)

    const invalid = mod.classifyAuthenticodeResult({ ok: true, status: 'HashMismatch', statusMessage: 'Tampered' })
    expect(invalid.category).toBe('invalid')
    expect(invalid.acceptable).toBe(false)

    const failed = mod.classifyAuthenticodeResult({ ok: false, status: 'CheckFailed', error: 'module unavailable' })
    expect(failed.category).toBe('check_failed')
    expect(failed.acceptable).toBe(false)
  })

  it('R07-02 & R07-03: verify-package exits non-zero and never reports all-passed when signature check fails or signature is invalid', () => {
    const scriptPath = path.resolve(__dirname, '../../scripts/verify-package.mjs')

    const runUnavailable = spawnSync(process.execPath, [scriptPath], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, GRABBER_VERIFY_SIG_MODE: 'unavailable' },
      encoding: 'utf8',
      timeout: 30000,
    })
    expect(runUnavailable.status).not.toBe(0)
    const out1 = `${runUnavailable.stdout}\n${runUnavailable.stderr}`
    expect(out1).toMatch(/核验未完成|核验失败/)
    expect(out1).not.toContain('全部打包核验通过')

    const runInvalid = spawnSync(process.execPath, [scriptPath], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, GRABBER_VERIFY_SIG_MODE: 'invalid' },
      encoding: 'utf8',
      timeout: 30000,
    })
    expect(runInvalid.status).not.toBe(0)
    const out2 = `${runInvalid.stdout}\n${runInvalid.stderr}`
    expect(out2).toMatch(/无效签名/)
    expect(out2).not.toContain('全部打包核验通过')
  }, 40000)
})
