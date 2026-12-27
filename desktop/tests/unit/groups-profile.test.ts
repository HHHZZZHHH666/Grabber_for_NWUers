import { describe, it, expect, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { SettingsStore } from '../../electron/main/settings-store'
import { exportProfile, diagnosticLog } from '../../electron/main/portable-data'
import { DEFAULT_SETTINGS } from '../../electron/main/validation'

const grab = createRequire(import.meta.url)('../../../grab.js')
const base = 'https://jwgl.example.edu.cn/jwglxt'
const dirs: string[] = []
function temp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-test-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('课程限选', () => {
  it.each([
    { limit: 1, chosen: [], result: '1', expected: ['B'] },
    { limit: 2, chosen: [], result: '1', expected: ['B', 'A'] },
    { limit: 1, chosen: [{ kch: 'A' }], result: '1', expected: [] },
    { limit: 2, chosen: [{ kch: 'C' }], result: '1', expected: ['B'] },
    { limit: 1, chosen: {}, result: '1', expected: [] },
    { limit: 1, chosen: [], result: 'unknown', expected: ['B'] },
    { limit: 1, chosen: [], result: '0', expected: ['B', 'A'] },
  ])('按优先级与已选状态处理 $limit 门 $chosen $result', async ({ limit, chosen, result, expected }) => {
    const rows = ['A', 'B', 'C'].map(kch => ({ kch, kch_id: 'ID_' + kch, kcmc: '课程' + kch, jxb_id: 'J' + kch, jxbmc: kch + '-01' }))
    const targets = rows.map(({ kch }, index) => ({ id: 'rule_' + kch, kch, priority: [2, 1, 3][index], group: '体育', limit }))
    const submissions: string[] = []
    let now = Date.now()
    const app = grab.createGrabber({
      cfg: { base, dryRun: false, targets, intervalSec: 5 },
      dataDir: temp(), accountScope: 'demo', maxRounds: 2,
      templates: {
        pageParams: { xkxnm: '2026', xkxqm: '3', jg_id_1: '01', zyh_id: '1001', njdm_id: '2025', bh_id: 'B01' },
        tabs: [{ name: '体育', kklxdm: '10', xkkz_id: 'XKZ_F6', njdm_id: '2025', zyh_id: '1001', xkkz_xh: '1', key: '10|XKZ_F6|2025|1001' }],
      },
      clock: { now: () => now, sleep: async (ms: number) => { now += ms } },
      onEvent: (event: any) => { if (event.type === 'submit_result') submissions.push(event.kch) },
      ensureLogin: async () => ({
        dispose: async () => {},
        post: async (url: string) => {
          let body = '[]'
          if (/ZzxkYzbDisplay/.test(url)) body = '<input type="hidden" id="rwlx" value="2"/>'
          if (/PartDisplay/.test(url)) body = JSON.stringify({ tmpList: rows })
          if (/ChoosedDisplay/.test(url)) body = JSON.stringify(chosen)
          if (/JxbWithKch/.test(url)) body = JSON.stringify([{ jxb_id: 'J01', jxbmc: '体育-01', jsxx: '01/甲/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TEST' }])
          if (/xkBcZyZzxkYzb/.test(url)) body = JSON.stringify({ flag: submissions.length ? '1' : result })
          return { status: () => 200, text: async () => body }
        },
      }),
    })
    await app.main()
    expect(submissions).toEqual(expected)
  })
})

it('同站点档案可另存并保留分组，拒绝覆盖、跨站和异常文件', () => {
  const store = new SettingsStore(temp())
  expect(store.save({ ...DEFAULT_SETTINGS, base, accountScope: '初始', tabScopeMode: 'specified', selectedKklxdm: ['01'],
    targets: [{ id: 'example', kch: '001', group: '体育', limit: 2, priority: 3, password: 'omit' }] }).ok).toBe(true)
  const original = store.load()
  const text = exportProfile(original)
  expect(text).not.toMatch(/omit|password|accountProfiles|browserChannel/)
  expect(store.importProfile(text, '初始').ok).toBe(false)
  expect(store.importProfile(text.replace('example.edu', 'other.edu'), '新档案').ok).toBe(false)
  expect(store.importProfile('[]', '新档案').ok).toBe(false)
  expect(store.importProfile(text, '新档案').ok).toBe(true)
  expect(store.load()).toMatchObject({ accountScope: '新档案', targets: original.targets, selectedKklxdm: ['01'] })
})

it('诊断日志只输出固定分类，不输出用户信息和原始文本', () => {
  const report = diagnosticLog([{ ts: 1, seq: 1, level: 'err', runId: 'secret', msg: '登录失败 12345678 https://private/ secret ETIMEDOUT' }], '0.1.3', 'idle', 'dry')
  expect(report).toContain('登录 失败 ETIMEDOUT')
  expect(report).not.toMatch(/secret|private|12345678/)
})
