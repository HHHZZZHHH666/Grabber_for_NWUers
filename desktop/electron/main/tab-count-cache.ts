// 为 TaskController 按档案保留最近的教学班计数，输入为 shared/types 的 TabInfo。
// 只向 scope-store 指定目录原子写入分项 key、数量、时间，缓存不参与选课判断。
import fs from 'node:fs'
import path from 'node:path'
import type { TabInfo } from '../shared/types'
import { saveJsonAtomic } from './scope-store'

export const COUNT_FILE = 'tab-counts.json'
type CountRecord = Pick<TabInfo, 'key' | 'count' | 'updatedAt'>

// 每次切换档案重建缓存，缺失或损坏时仍允许获取新数据。
export class TabCountCache {
  private records = new Map<string, CountRecord>()
  private file: string

  constructor(directory = '') {
    this.file = directory ? path.join(directory, COUNT_FILE) : ''
    if (!this.file || !fs.existsSync(this.file)) return
    try {
      const rows = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(rows)) return
      for (const row of rows) {
        if (typeof row?.key === 'string' && Number.isSafeInteger(row.count) && row.count >= 0 &&
            Number.isSafeInteger(row.updatedAt) && row.updatedAt > 0) {
          this.records.set(row.key, { key: row.key, count: row.count, updatedAt: row.updatedAt })
        }
      }
    } catch {
      // 可从下次成功查询重建，不阻止登录。
    }
  }

  // 空列表的 0 是有效结果。失败、发现列表和冷却事件都不改变上次成功的时间。
  merge(tab: TabInfo): TabInfo {
    if ((tab.status === 'ok' || tab.status === 'empty') && tab.count !== null) {
      this.records.set(tab.key, { key: tab.key, count: tab.count, updatedAt: tab.updatedAt })
      return { ...tab, cached: false }
    }
    const saved = this.records.get(tab.key)
    return saved ? { ...tab, ...saved, cached: true } : { ...tab }
  }

  // 每轮只读刷新结束或被中断时批量保存，避免逐项写盘阻塞界面。
  flush() {
    if (!this.file || !this.records.size) return
    const recent = [...this.records.values()].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 256)
    saveJsonAtomic(this.file, recent)
  }
}
