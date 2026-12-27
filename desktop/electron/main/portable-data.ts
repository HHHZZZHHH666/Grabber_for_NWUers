import type { DesktopSettings, LogEntry } from '../shared/types'
import { normalizeSiteBase } from './scope-store'
import { sanitizeSettings } from './validation'

export function exportProfile(settings: DesktopSettings) {
  const { base, accountScope, targets, selectedKklxdm, tabScopeMode } = settings
  if (!accountScope || !base) throw new Error('请先选择档案')
  return JSON.stringify({
    format: 'grabber-profile', version: 1, site: normalizeSiteBase(base), name: accountScope,
    targets, selectedKklxdm, tabScopeMode,
  }, null, 2)
}

export function readProfile(text: string, current: DesktopSettings, name: string, allowLocalHttp: boolean) {
  if (!text || Buffer.byteLength(text) > 2 * 1024 * 1024) throw new Error('档案为空或超过 2 MiB')
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (raw?.format !== 'grabber-profile' || raw.version !== 1 ||
      !Array.isArray(raw.targets) || !Array.isArray(raw.selectedKklxdm) ||
      !['auto', 'specified'].includes(raw.tabScopeMode) || typeof raw.name !== 'string') {
    throw new Error('不支持的档案文件或版本')
  }
  if (!current.base || raw.site !== normalizeSiteBase(current.base)) throw new Error('请先切换到导出档案时的教务站点')
  if (!name.trim()) throw new Error('请填写新档案名')
  const result = sanitizeSettings({
    ...current, accountScope: name.trim(), tabScopeMode: raw.tabScopeMode,
    selectedKklxdm: raw.selectedKklxdm, targets: raw.targets,
  }, { allowLocalHttp })
  if (!result.ok || !result.settings) throw new Error(result.error || '档案内容无效')
  const settings = result.settings
  const ids = new Set<string>()
  for (const [index, target] of settings.targets.entries()) {
    const source = raw.targets[index]
    if (ids.has(target.id) || !/^[\w-]+$/.test(target.id) || target.id in Object.prototype ||
        Object.entries(target).some(([key, value]) => source[key] !== value)) {
      throw new Error('档案中有无效的课程字段或重复标识')
    }
    ids.add(target.id)
  }
  if (settings.targets.length !== raw.targets.length ||
      JSON.stringify(settings.selectedKklxdm) !== JSON.stringify(raw.selectedKklxdm)) throw new Error('课程或分项数据无效')
  return settings
}

const categories = ['登录', '连接', '会话', '验证码', '分项', '页签', '查询', '余量', '候选', '选课组', '提交', '冲突', '退课', '人工核对', '选课', '停止', '启动']
const outcomes = ['超时', '失效', '失败', '异常', '拒绝', '暂停', '未确认', '跳过', '成功', '完成', '等待', '重试']

export function diagnosticLog(entries: LogEntry[], version: string, phase: string, mode: string) {
  const lines = entries.slice(-500).map(entry => {
    const level = ['info', 'ok', 'warn', 'err', 'error', 'hit', 'dim'].includes(entry.level) ? entry.level : 'info'
    const label = categories.find(word => entry.msg.includes(word)) || '运行'
    const outcome = outcomes.find(word => entry.msg.includes(word)) || ''
    const code = entry.msg.match(/\b(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EACCES|EPERM|ENOENT|ECONNREFUSED|HTTP [45]\d\d)\b/)?.[0] || ''
    return [new Date(entry.ts).toISOString(), level, label, outcome, code].filter(Boolean).join(' ')
  })
  return ['Grabber_for_NWUers v' + version, process.platform + ' ' + process.arch + ' / Electron ' + process.versions.electron,
    '阶段 ' + phase + ' / 模式 ' + mode, '脱敏事件摘要，未包含原始消息。提交 Issue 前请检查文件。', ...lines].join('\r\n')
}
