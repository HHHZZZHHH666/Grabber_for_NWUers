import type {
  BrowserChannel,
  DesktopSettings,
  StartRunParams,
  TabScopeMode,
  TargetRuleInput,
} from '../shared/types'
import { validateAccountScope } from './scope-store'

export const DEFAULT_SETTINGS: DesktopSettings = {
  base: '',
  indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
  gnmkdm: 'N253512',
  accountScope: '',
  accountProfiles: [],
  tabScopeMode: 'auto',
  selectedKklxdm: [],
  targets: [],
  intervalSec: 2.5,
  checkSeat: true,
  minSeat: 1,
  beep: true,
  browserChannel: 'chrome',
  loginTimeoutMin: 5,
  waitOpenMin: 30,
  waitOpenRefreshSec: 5,
}

export interface BaseUrlValidation {
  ok: boolean
  normalized: string
  error?: string
}

export function validateBaseUrl(raw: unknown, allowLocalHttp = false): BaseUrlValidation {
  const text = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!text) {
    return { ok: false, normalized: '', error: '请填写教务系统 HTTPS 地址' }
  }
  let u: URL
  try {
    u = new URL(text)
  } catch {
    return { ok: false, normalized: '', error: '教务系统地址格式不正确，请输入完整 HTTPS 地址' }
  }
  const isHttps = u.protocol === 'https:'
  const isLocalHttp =
    allowLocalHttp &&
    u.protocol === 'http:' &&
    (u.hostname === '127.0.0.1' || u.hostname === 'localhost')
  if (!isHttps && !isLocalHttp) {
    return { ok: false, normalized: '', error: '教务系统地址必须使用 https:// 协议' }
  }
  if (!u.hostname) {
    return { ok: false, normalized: '', error: '教务系统地址缺少有效主机名' }
  }
  if (u.username || u.password) {
    return { ok: false, normalized: '', error: '教务地址中不能包含账号或密码' }
  }
  const root = u.pathname.replace(/\/+$/, '').replace(
    /\/(?:xsxk\/zzxkyzb_cxZzxkYzbIndex|xtgl\/(?:index_initMenu|login_slogin))\.html$/i,
    ''
  )
  if (/\.(?:html?|jsp|aspx?)$/i.test(root)) {
    return { ok: false, normalized: '', error: '请填写教务系统根地址，例如 https://jwgl.example.edu.cn/jwglxt' }
  }
  return { ok: true, normalized: u.origin + root }
}

function cleanStr(v: unknown, maxLen = 200): string {
  return String(v ?? '').trim().slice(0, maxLen)
}

function clampNumber(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function sanitizeTargetRule(raw: unknown, index: number): TargetRuleInput | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const rule: TargetRuleInput = {
    ...(cleanStr(obj.group, 32) ? { group: cleanStr(obj.group, 32), limit: Number(obj.limit ?? 1), priority: Number(obj.priority ?? 1) } : {}),
    id: cleanStr(obj.id, 64) || `rule_${index + 1}`,
    kch: cleanStr(obj.kch, 120),
    kw: cleanStr(obj.kw, 120),
    teacher: cleanStr(obj.teacher, 200),
    cls: cleanStr(obj.cls, 80),
    jxbmc: cleanStr(obj.jxbmc, 160),
    sksj: cleanStr(obj.sksj, 160),
    jxdd: cleanStr(obj.jxdd, 160),
    jxb: cleanStr(obj.jxb, 160).toUpperCase(),
    njdm_id: cleanStr(obj.njdm_id, 60),
  }
  if (!rule.kch && !rule.kw && !rule.jxb && !rule.jxbmc) {
    return null
  }
  return rule
}

export function validateTargetRuleInput(raw: unknown): { ok: boolean; error?: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '目标课程数据格式无效' }
  }
  const obj = raw as Record<string, unknown>
  const kch = cleanStr(obj.kch, 120)
  if (obj.group !== undefined && (typeof obj.group !== 'string' || obj.group.length > 32 ||
      ![obj.limit ?? 1, obj.priority ?? 1].every(value => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 999))) {
    return { ok: false, error: '组名最多 32 字，上限与优先级须为 1 至 999 的整数' }
  }
  const kw = cleanStr(obj.kw, 120)
  const jxb = cleanStr(obj.jxb, 160)
  const jxbmc = cleanStr(obj.jxbmc, 160)
  if (!kch && !kw && !jxb && !jxbmc) {
    return { ok: false, error: '课程名关键词或课程号至少填写一项' }
  }
  return { ok: true }
}

function sanitizeKklxdmList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const s = String(item ?? '').trim()
    if (!s || s.length > 32) continue
    if (!seen.has(s)) {
      seen.add(s)
      out.push(s)
    }
  }
  return out
}

export function sanitizeAccountProfiles(raw: unknown, activeAccount: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const pushOne = (val: unknown) => {
    const check = validateAccountScope(val)
    if (!check.ok) return
    const key = check.normalized.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(check.normalized)
    }
  }
  if (Array.isArray(raw)) {
    for (const item of raw) pushOne(item)
  }
  if (activeAccount) pushOne(activeAccount)
  return out
}

function sanitizeBrowserChannel(raw: unknown): BrowserChannel {
  const s = String(raw ?? '').trim()
  if (s === 'chrome' || s === 'msedge' || s === '') return s
  return 'chrome'
}

function sanitizeTabScopeMode(raw: unknown): TabScopeMode {
  return raw === 'specified' ? 'specified' : 'auto'
}

export function sanitizeSettings(
  raw: unknown,
  opts?: { allowEmptyBase?: boolean; allowLocalHttp?: boolean }
): { ok: boolean; settings?: DesktopSettings; error?: string } {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: '设置内容格式无效' }
  }
  const obj = raw as Record<string, unknown>
  const rawBase = String(obj.base ?? '').trim()
  let normalizedBase = ''
  if (rawBase) {
    const baseCheck = validateBaseUrl(rawBase, !!opts?.allowLocalHttp)
    if (!baseCheck.ok) {
      return { ok: false, error: baseCheck.error }
    }
    normalizedBase = baseCheck.normalized
  } else if (!opts?.allowEmptyBase) {
    return { ok: false, error: '请填写教务系统 HTTPS 地址' }
  }

  const rawAccount = String(obj.accountScope ?? '').trim()
  let accountScope = ''
  if (rawAccount) {
    const acctCheck = validateAccountScope(rawAccount)
    if (!acctCheck.ok) {
      return { ok: false, error: acctCheck.error }
    }
    accountScope = acctCheck.normalized
  }
  const accountProfiles = sanitizeAccountProfiles(obj.accountProfiles, accountScope)

  const rawTargets = Array.isArray(obj.targets) ? obj.targets : []
  const targets: TargetRuleInput[] = []
  for (let i = 0; i < rawTargets.length; i++) {
    const check = validateTargetRuleInput(rawTargets[i])
    if (!check.ok) {
      return { ok: false, error: `第 ${i + 1} 条目标课程无效：${check.error}` }
    }
    const sanitized = sanitizeTargetRule(rawTargets[i], i)
    if (sanitized?.group && targets.some(item => item.group === sanitized.group && item.limit !== sanitized.limit)) {
      return { ok: false, error: '同一选课组的上限必须一致' }
    }
    if (sanitized) targets.push(sanitized)
  }

  const rawIndexPath = cleanStr(obj.indexPath, 200) || DEFAULT_SETTINGS.indexPath
  const safeIndexPath = rawIndexPath.startsWith('/') ? rawIndexPath : `/${rawIndexPath}`
  const safeGnmkdm = cleanStr(obj.gnmkdm, 32) || DEFAULT_SETTINGS.gnmkdm

  const settings: DesktopSettings = {
    base: normalizedBase,
    indexPath: safeIndexPath,
    gnmkdm: safeGnmkdm,
    accountScope,
    accountProfiles,
    tabScopeMode: sanitizeTabScopeMode(obj.tabScopeMode),
    selectedKklxdm: sanitizeKklxdmList(obj.selectedKklxdm),
    targets,
    intervalSec: clampNumber(obj.intervalSec, 1, 60, DEFAULT_SETTINGS.intervalSec),
    checkSeat: typeof obj.checkSeat === 'boolean' ? obj.checkSeat : DEFAULT_SETTINGS.checkSeat,
    minSeat: Math.round(clampNumber(obj.minSeat, 1, 50, DEFAULT_SETTINGS.minSeat)),
    beep: typeof obj.beep === 'boolean' ? obj.beep : DEFAULT_SETTINGS.beep,
    browserChannel: sanitizeBrowserChannel(obj.browserChannel),
    loginTimeoutMin: Math.round(clampNumber(obj.loginTimeoutMin, 1, 30, DEFAULT_SETTINGS.loginTimeoutMin)),
    waitOpenMin: Math.round(clampNumber(obj.waitOpenMin, 1, 180, DEFAULT_SETTINGS.waitOpenMin)),
    waitOpenRefreshSec: Math.round(clampNumber(obj.waitOpenRefreshSec, 3, 60, DEFAULT_SETTINGS.waitOpenRefreshSec)),
  }

  return { ok: true, settings }
}

export function buildCoreConfig(
  settings: DesktopSettings,
  runParams: StartRunParams,
  opts?: { allowLocalHttp?: boolean }
): { ok: boolean; cfg?: Record<string, unknown>; error?: string } {
  const baseCheck = validateBaseUrl(settings.base, !!opts?.allowLocalHttp)
  if (!baseCheck.ok) {
    return { ok: false, error: baseCheck.error }
  }

  const acctCheck = validateAccountScope(settings.accountScope)
  if (!acctCheck.ok) {
    return { ok: false, error: acctCheck.error }
  }

  const mode = runParams?.mode
  if (mode !== 'dry' && mode !== 'live') {
    return { ok: false, error: '无效的运行模式' }
  }
  const dryRun = mode !== 'live'
  const autoDropOnConflict = Boolean(runParams?.autoDropOnConflict)
  if (dryRun && autoDropOnConflict) {
    return { ok: false, error: '模拟运行模式下禁止开启冲突自动退课' }
  }

  if (!dryRun && settings.targets.length === 0) {
    return { ok: false, error: '正式选课模式至少需要配置 1 条目标课程' }
  }

  const tabScopeMode = runParams?.tabScopeMode ?? settings.tabScopeMode
  const selectedKklxdm = sanitizeKklxdmList(runParams?.selectedKklxdm ?? settings.selectedKklxdm)
  if (tabScopeMode === 'specified' && selectedKklxdm.length === 0) {
    return { ok: false, error: '指定分项模式下请至少勾选 1 个分项，或切回自动发现全部' }
  }

  const cfg: Record<string, unknown> = {
    base: baseCheck.normalized,
    indexPath: settings.indexPath,
    gnmkdm: settings.gnmkdm,
    targets: settings.targets.map((t) => ({
      ...(t.group ? { group: t.group, limit: t.limit, priority: t.priority } : {}),
      id: t.id,
      kch: t.kch,
      kw: t.kw,
      teacher: t.teacher,
      cls: t.cls,
      jxbmc: t.jxbmc,
      sksj: t.sksj,
      jxdd: t.jxdd,
      jxb: t.jxb,
      njdm_id: t.njdm_id,
    })),
    intervalSec: settings.intervalSec,
    pageSize: 50,
    maxPages: 10,
    checkSeat: typeof runParams.checkSeat === 'boolean' ? runParams.checkSeat : settings.checkSeat,
    minSeat: settings.minSeat,
    autoDropOnConflict,
    dryRun,
    headless: false,
    browserChannel: settings.browserChannel,
    loginTimeoutMin: settings.loginTimeoutMin,
    waitOpenMin: settings.waitOpenMin,
    waitOpenRefreshSec: settings.waitOpenRefreshSec,
    logFile: 'grab.log',
    stateFile: 'state.json',
    templatesFile: 'templates.json',
    notify: {
      webhook: '',
      beep: typeof runParams.beep === 'boolean' ? runParams.beep : settings.beep,
    },
  }

  // 自动模式省略 kklxdm，指定模式传保留前导零的字符串数组
  if (tabScopeMode === 'specified') {
    cfg.kklxdm = selectedKklxdm
  }

  return { ok: true, cfg }
}

export function isAllowedSenderUrl(senderUrl: string, devServerUrl?: string): boolean {
  if (!senderUrl) return false
  if (devServerUrl) {
    try {
      const a = new URL(senderUrl)
      const b = new URL(devServerUrl)
      if (a.origin === b.origin) return true
    } catch {
      return false
    }
  }
  return senderUrl.startsWith('file://')
}
