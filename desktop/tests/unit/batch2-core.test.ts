import { describe, it, expect, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import { fork } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const coreDir = path.resolve(__dirname, '../../..')
const grab = require(path.join(coreDir, 'grab.js'))

const tempDirs: string[] = []
function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-desktop-b2-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

describe('Batch 2: Core dataDir, isolation, events, stop & worker', () => {
  it('isolates storage paths by site base and account scope inside dataDir', () => {
    const dataDir = makeTempDir()
    const g1 = grab.createGrabber({
      cfg: { base: 'https://jwgl-a.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
      dataDir,
      accountScope: 'stu1',
    })
    const g2 = grab.createGrabber({
      cfg: { base: 'https://jwgl-b.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
      dataDir,
      accountScope: 'stu1',
    })
    const g3 = grab.createGrabber({
      cfg: { base: 'https://jwgl-a.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '1001' }] },
      dataDir,
      accountScope: 'stu2',
    })

    expect(g1.getDataPaths().storageDir).not.toBe(g2.getDataPaths().storageDir)
    expect(g1.getDataPaths().storageDir).not.toBe(g3.getDataPaths().storageDir)
    expect(g1.getDataPaths().stateFile.startsWith(dataDir)).toBe(true)
  })

  it('guarantees dryRun zero writes when noPersist is set and zero submit/drop calls', async () => {
    const dataDir = makeTempDir()
    let submitCalls = 0
    const events: any[] = []
    const rc = {
      post: async (url: string) => {
        if (/xkBcZyZzxkYzb|tuikBc/.test(url)) submitCalls++
        if (/ZzxkYzbDisplay\.html/.test(url)) {
          return { status: () => 200, text: async () => '<input type="hidden" id="rwlx" value="2"/>' }
        }
        if (/PartDisplay/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify({
              tmpList: [{ kch: '3001', kch_id: 'ID_3001', kcmc: '示例模拟课', jxb_id: 'J3001', jxbmc: '示例模拟课-01' }],
            }),
          }
        }
        if (/JxbWithKch/.test(url)) {
          return {
            status: () => 200,
            text: async () => JSON.stringify([
              { jxb_id: 'J3001', jxbmc: '示例模拟课-01', jsxx: '01/示例教师/教授', jxbrl: '40', yxzrs: '10', do_jxb_id: 'SENSITIVE_DRY_TOKEN' },
            ]),
          }
        }
        return { status: () => 200, text: async () => '[]' }
      },
      dispose: async () => {},
    }

    const app = grab.createGrabber({
      cfg: { base: 'https://jwgl.example.edu.cn/jwglxt', dryRun: true, targets: [{ kch: '3001' }] },
      dataDir,
      noPersist: true,
      templates: {
        pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
        tabs: [{ name: '通识课程', kklxdm: '10', xkkz_id: 'XKZ_DRY', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_DRY|2025|1001' }],
      },
      onEvent: (e: any) => events.push(e),
      ensureLogin: async () => rc,
      maxRounds: 1,
    })

    await app.main()
    expect(submitCalls).toBe(0)
    expect(fs.readdirSync(dataDir)).toEqual([])
    expect(JSON.stringify(events)).not.toContain('SENSITIVE_DRY_TOKEN')
    expect(events.some(e => e.type === 'target_status' && e.status === 'waiting')).toBe(true)
  })

  it('boots managed runner.cjs worker and responds to ping and idempotent stop', async () => {
    const workerPath = path.resolve(__dirname, '../../worker/runner.cjs')
    const child = fork(workerPath, [], {
      env: { ...process.env, GRABBER_CORE_DIR: coreDir },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })

    const waitMessage = (predicate: (m: any) => boolean) =>
      new Promise<any>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('worker timeout')), 5000)
        const onMsg = (m: any) => {
          if (predicate(m)) {
            clearTimeout(timer)
            child.off('message', onMsg)
            resolve(m)
          }
        }
        child.on('message', onMsg)
      })

    try {
      const ready = await waitMessage(m => m && m.type === 'ready')
      expect(ready.coreDir).toBe(coreDir)

      const pingPromise = waitMessage(m => m && m.type === 'response' && m.requestId === 'req-ping')
      child.send({ command: 'ping', requestId: 'req-ping' })
      const pingRes = await pingPromise
      expect(pingRes.ok).toBe(true)
      expect(pingRes.result.pong).toBe(true)

      const stopPromise = waitMessage(m => m && m.type === 'response' && m.requestId === 'req-stop')
      child.send({ command: 'stop', requestId: 'req-stop' })
      const stopRes = await stopPromise
      expect(stopRes.ok).toBe(true)
      expect(stopRes.result.stopped).toBe(true)
    } finally {
      child.kill()
    }
  })
})
