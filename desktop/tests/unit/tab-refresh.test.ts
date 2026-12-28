// Vitest 用本地虚构分项和临时目录验证 grab.js 与 TabCountCache 的刷新契约。
// 输入为模拟页面和 shared/types 快照，断言请求范围、切页间隔、事件顺序、历史计数与档案隔离。
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { COUNT_FILE, TabCountCache } from '../../electron/main/tab-count-cache'

const core = createRequire(import.meta.url)('../../../grab.js')
const tab = { key: '05|A|2025|1001', name: '体育', kklxdm: '05', count: null, updatedAt: 10, status: 'idle' as const }

// 0 也是有效结果，失败事件不能覆盖成功时间或混入另一个档案。
it('按档案恢复上次成功的计数，损坏文件按未查询处理', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tab-cache-'))
  try {
    const first = new TabCountCache(dir)
    first.merge({ ...tab, status: 'empty', count: 0 })
    first.flush()
    const restored = new TabCountCache(dir)
    expect(restored.merge({ ...tab, status: 'failed', updatedAt: 100 })).toMatchObject({
      cached: true, status: 'failed', updatedAt: 10, count: 0,
    })
    expect(new TabCountCache(path.join(dir, 'other')).merge(tab).count).toBeNull()
    expect(restored.merge({ ...tab, key: '05|B|2025|1001' }).count).toBeNull()
    fs.writeFileSync(path.join(dir, COUNT_FILE), '{')
    expect(new TabCountCache(dir).merge(tab).count).toBeNull()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// 同类别有多个控制参数时必须精确匹配，过期 key 也不能退化成查询全部。
it('先发布列表，再只查选中的同类分项，并保留跨命令的剩余冷却', async () => {
  const events: string[] = []
  const calls: string[] = []
  const waits: number[] = []
  let now = 2000
  // 显式配置旧间隔，扣除跨命令已过的 1 秒后应只等待 4.2 秒。
  const app = core.createGrabber({
    cfg: { base: 'https://example.edu', dryRun: true, targets: [], tabSwitchIntervalSec: 5.2 },
    noPersist: true, lastSwitchAt: 1000,
    clock: { now: () => now, sleep: async (ms: number) => { waits.push(ms); now += ms } },
    onEvent: (event: { type: string }) => events.push(event.type),
  })
  const response = (body: string) => ({ status: () => 200, text: async () => body })
  const rc = {
    get: async () => response(['A', 'B'].map(id =>
      `<a onclick="queryCourse(this,'05','${id}','2025','1001','1')">体育${id}</a>`).join('')),
    post: async (url: string) => {
      calls.push(url)
      return response(url.includes('PartDisplay') ? '{"tmpList":[]}' : '<input type="hidden" id="rwlx" value="1">')
    },
  }
  const result = await app.refreshTabs({ rc, tabKey: tab.key })
  expect(result.ok).toBe(true)
  expect(result.tabs.map((item: { count: number | null }) => item.count)).toEqual([0, null])
  expect(events.indexOf('tabs')).toBeGreaterThanOrEqual(0)
  expect(events.indexOf('tabs')).toBeLessThan(events.indexOf('tab_query_start'))
  expect(events.indexOf('tab_query_start')).toBeLessThan(events.indexOf('tab_query'))
  expect(waits).toEqual([4200])
  expect((await app.refreshTabs({ rc, tabKey: 'expired' })).ok).toBe(false)
  expect(calls).toHaveLength(2)
})
