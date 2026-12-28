import type {
  ConnectionState,
  TabInfo,
  TargetRuleInput,
  TargetRuntimeStatus,
  TaskPhase,
} from '../../electron/shared/types'

export interface StatusMeta {
  label: string
  icon: string
  type: 'default' | 'info' | 'success' | 'warning' | 'error'
}

export function getConnectionMeta(state: ConnectionState): StatusMeta {
  switch (state) {
    case 'authenticated':
      return { label: '已登录', icon: '●', type: 'success' }
    case 'waiting_open':
      return { label: '等待开放', icon: '◷', type: 'warning' }
    case 'connecting':
      return { label: '登录中', icon: '◌', type: 'info' }
    case 'expired':
      return { label: '会话过期', icon: '!', type: 'error' }
    default:
      return { label: '未连接', icon: '○', type: 'default' }
  }
}

export function getPhaseMeta(phase: TaskPhase): StatusMeta {
  switch (phase) {
    case 'scheduled':
      return { label: '已定时', icon: '◷', type: 'info' }
    case 'waiting_login':
      return { label: '等待登录', icon: '◷', type: 'info' }
    case 'waiting_open':
      return { label: '等待开放', icon: '◷', type: 'warning' }
    case 'discovering':
      return { label: '发现分项', icon: '◌', type: 'info' }
    case 'running':
      return { label: '运行中', icon: '▶', type: 'success' }
    case 'stopping':
      return { label: '停止中', icon: '■', type: 'warning' }
    case 'stopped':
      return { label: '已停止', icon: '■', type: 'default' }
    case 'error':
      return { label: '异常', icon: '✕', type: 'error' }
    default:
      return { label: '空闲', icon: '○', type: 'default' }
  }
}

export function getTargetStatusMeta(status?: TargetRuntimeStatus): StatusMeta {
  switch (status) {
    case 'group_full':
      return { label: '组内已满', icon: '✓', type: 'info' }
    case 'selected':
      return { label: '已选（课表已核实）', icon: '✓', type: 'success' }
    case 'submitted':
      return { label: '提交成功（服务器返回）', icon: '✓', type: 'success' }
    case 'manual_hold':
      return { label: '待核对', icon: '⚠', type: 'error' }
    case 'multi_candidate':
      return { label: '多候选', icon: '⚠', type: 'warning' }
    case 'low_seat':
      return { label: '余量不足', icon: '⊘', type: 'warning' }
    case 'unknown_seat':
      return { label: '余量未知', icon: '?', type: 'warning' }
    case 'no_cred':
      return { label: '缺凭据', icon: '!', type: 'warning' }
    case 'unmatched':
      return { label: '未匹配', icon: '—', type: 'default' }
    case 'conflict':
      return { label: '时间冲突', icon: '✕', type: 'error' }
    case 'error':
      return { label: '异常', icon: '✕', type: 'error' }
    default:
      return { label: '等待', icon: '·', type: 'info' }
  }
}

export function formatTabCount(tab: TabInfo): string {
  if (tab.status === 'failed') return '查询失败'
  if (tab.status === 'idle' || tab.count === null) return '—'
  if (tab.count === 0) return '0 条'
  return `${tab.count} 条`
}

export function formatTeacherPreference(teacher: string): string {
  const list = String(teacher || '')
    .split(/[,，\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (!list.length) return '不限'
  if (list.length === 1) return `${list[0]}优先`
  return list.join(' → ')
}

export function formatCourseLabel(rule: TargetRuleInput): { primary: string; secondary: string } {
  if (rule.kw && rule.kch) {
    return { primary: rule.kw, secondary: `课程号 ${rule.kch}` }
  }
  if (rule.kw) {
    return { primary: rule.kw, secondary: '仅按关键词匹配' }
  }
  if (rule.kch) {
    return { primary: `课程号 ${rule.kch}`, secondary: '精确课程号' }
  }
  if (rule.jxbmc) {
    return { primary: rule.jxbmc, secondary: '按教学班名匹配' }
  }
  return { primary: rule.jxb || '未命名目标', secondary: '按教学班标识匹配' }
}

export function formatAdvancedBadges(rule: TargetRuleInput): string[] {
  const badges: string[] = []
  if (rule.cls) badges.push(`班号:${rule.cls}`)
  if (rule.jxdd) badges.push(`地点:${rule.jxdd}`)
  if (rule.jxbmc) badges.push(`教学班:${rule.jxbmc}`)
  if (rule.jxb) badges.push(`标识:${rule.jxb.slice(0, 8)}…`)
  if (rule.njdm_id) badges.push(`年级:${rule.njdm_id}`)
  return badges
}

export function formatTime(ts: number | null | undefined): string {
  if (!ts) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatLogMessage(message: string): string {
  let text = String(message ?? '')
  const replacements: Array<[RegExp, string]> = [
    [/\bkch_id\b/g, '课程编号'],
    [/\bkch\b/g, '课程号'],
    [/\bkcmc\b/g, '课程名称'],
    [/\bkklxdm\b/g, '选课类别代码'],
    [/\bjxb_id\b/g, '教学班编号'],
    [/\bjxbmc\b/g, '教学班名称'],
    [/\bjxb\b/g, '教学班标识'],
    [/\brwlx\b/g, '任务类型'],
    [/\bxkkz_id\b/g, '选课控制编号'],
    [/\bxklc\b/g, '选课轮次'],
    [/\bminSeat\b/g, '最低余量'],
  ]
  for (const [pattern, replacement] of replacements) text = text.replace(pattern, replacement)
  return text
}

export function findDuplicateTarget(
  candidate: TargetRuleInput,
  existing: TargetRuleInput[],
  editingId?: string
): TargetRuleInput | null {
  const candKch = candidate.kch.trim()
  const candKw = candidate.kw.trim().toLowerCase()
  const candJxb = candidate.jxb.trim().toUpperCase()
  for (const item of existing) {
    if (editingId && item.id === editingId) continue
    if (candKch && item.kch.trim() && item.kch.trim() === candKch) return item
    if (candJxb && item.jxb.trim() && item.jxb.trim().toUpperCase() === candJxb) return item
    if (!candKch && candKw && item.kw.trim().toLowerCase() === candKw) return item
  }
  return null
}

export function clonePlain<T>(val: T): T {
  return JSON.parse(JSON.stringify(val)) as T
}

export function isValidHttpsUrl(raw: string): boolean {
  const s = String(raw || '').trim()
  if (!s) return false
  try {
    const u = new URL(s)
    return u.protocol === 'https:' && Boolean(u.hostname)
  } catch {
    return false
  }
}
