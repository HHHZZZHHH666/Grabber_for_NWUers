import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ManualHoldRecord, ScopeInfo } from '../shared/types'

const RESERVED_ACCOUNTS = new Set(['default'])

export function normalizeSiteBase(raw: unknown): string {
  const s = String(raw ?? '').trim().replace(/\/+$/, '')
  if (!s) return ''
  try {
    const u = new URL(s)
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '').toLowerCase()
  } catch {
    return s.toLowerCase()
  }
}

export function validateAccountScope(raw: unknown): {
  ok: boolean
  normalized: string
  error?: string
} {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) {
    return {
      ok: false,
      normalized: '',
      error: '请先确认或选择当前本地账号档案，避免不同账号混用会话与待核对记录',
    }
  }
  if (trimmed.length > 64) {
    return { ok: false, normalized: '', error: '账号档案名称长度不能超过 64 个字符' }
  }
  if (RESERVED_ACCOUNTS.has(trimmed.toLowerCase())) {
    return {
      ok: false,
      normalized: '',
      error: '账号档案名不能使用保留名称 default，请使用独立档案代号',
    }
  }
  if (/[\\/\0\r\n]/.test(trimmed) || trimmed.includes('..')) {
    return { ok: false, normalized: '', error: '账号档案名称包含非法路径字符' }
  }
  return { ok: true, normalized: trimmed }
}

export function computeScopeHash(base: string, accountScope: string): string {
  const normBase = normalizeSiteBase(base)
  const normAcct = String(accountScope || 'default').trim().toLowerCase() || 'default'
  return crypto.createHash('sha256').update(`${normBase}|${normAcct}`).digest('hex').slice(0, 16)
}

export function computeScopeDir(dataDir: string, base: string, accountScope: string): string {
  return path.join(path.resolve(dataDir), 'sites', computeScopeHash(base, accountScope))
}

export function computeLegacyDefaultDir(dataDir: string, base: string): string {
  return computeScopeDir(dataDir, base, 'default')
}

export function hasLegacyDefaultData(dataDir: string, base: string): boolean {
  const normBase = normalizeSiteBase(base)
  if (!normBase) return false
  const legacyDir = computeLegacyDefaultDir(dataDir, normBase)
  try {
    if (!fs.existsSync(legacyDir)) return false
    return (
      fs.existsSync(path.join(legacyDir, 'state.json')) ||
      fs.existsSync(path.join(legacyDir, 'templates.json')) ||
      fs.existsSync(path.join(legacyDir, 'manual-holds.json'))
    )
  } catch {
    return false
  }
}

export interface ResolvedScope extends ScopeInfo {
  storageDir: string
}

export function resolveScope(dataDir: string, base: string, accountScope: string): ResolvedScope {
  const normBase = normalizeSiteBase(base)
  const acctCheck = validateAccountScope(accountScope)
  const legacyDefaultExists = hasLegacyDefaultData(dataDir, normBase)
  if (!normBase || !acctCheck.ok) {
    return {
      base: String(base || '').trim().replace(/\/+$/, ''),
      normalizedBase: normBase,
      accountScope: acctCheck.ok ? acctCheck.normalized : '',
      scopeId: '',
      confirmed: false,
      legacyDefaultExists,
      storageDir: '',
    }
  }
  const scopeId = computeScopeHash(normBase, acctCheck.normalized)
  const storageDir = path.join(path.resolve(dataDir), 'sites', scopeId)
  return {
    base: String(base || '').trim().replace(/\/+$/, ''),
    normalizedBase: normBase,
    accountScope: acctCheck.normalized,
    scopeId,
    confirmed: true,
    legacyDefaultExists,
    storageDir,
  }
}

export function createEmptyScopeInfo(): ScopeInfo {
  return {
    base: '',
    normalizedBase: '',
    accountScope: '',
    scopeId: '',
    confirmed: false,
    legacyDefaultExists: false,
  }
}

export function saveJsonAtomic(filePath: string, obj: unknown): void {
  const dir = path.dirname(filePath)
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8')
    fs.renameSync(tmp, filePath)
  } catch (e) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
    } catch {}
    throw e
  }
}

export const MANUAL_HOLDS_FILENAME = 'manual-holds.json'

function trimStr(v: unknown): string {
  return v == null ? '' : String(v).trim()
}

export function isSameCourseIdentity(
  a: { kch_id?: string; kch?: string; holdId?: string; jxb_id?: string },
  b: { kch_id?: string; kch?: string; holdId?: string; jxb_id?: string }
): boolean {
  if (!a || !b) return false
  const aId = trimStr(a.kch_id)
  const bId = trimStr(b.kch_id)
  if (aId && bId) return aId === bId
  const aKch = trimStr(a.kch)
  const bKch = trimStr(b.kch)
  if (aKch && bKch) return aKch === bKch
  // 规则里的 kch 可能填写了 kch_id 或 kch
  if (aKch && bId && aKch === bId) return true
  if (bKch && aId && bKch === aId) return true
  const aJxb = trimStr(a.jxb_id).toUpperCase()
  const bJxb = trimStr(b.jxb_id).toUpperCase()
  if (aJxb && bJxb) return aJxb === bJxb
  const aHold = trimStr(a.holdId)
  const bHold = trimStr(b.holdId)
  if (aHold && bHold) return aHold === bHold
  return false
}

export function normalizeManualHoldRecord(raw: unknown): ManualHoldRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const kch_id = trimStr(obj.kch_id)
  const kch = trimStr(obj.kch)
  const kcmc = trimStr(obj.kcmc)
  const jxb_id = trimStr(obj.jxb_id).toUpperCase()
  const holdId = trimStr(obj.holdId) || kch_id || kch || jxb_id || kcmc
  if (!holdId) return null
  const status = obj.status === 'pending_write' ? 'pending_write' : 'manual_hold'
  const createdAt = typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now()
  const updatedAt = typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt
  return {
    holdId,
    kch_id,
    kch,
    kcmc,
    jxb_id: jxb_id || undefined,
    status,
    reason: trimStr(obj.reason) || '存在未确认的选/退课操作，请登录教务系统核对课表',
    createdAt,
    updatedAt,
    ruleId: trimStr(obj.ruleId) || undefined,
  }
}

export interface ManualHoldsLoadResult {
  ok: boolean
  exists: boolean
  corrupted: boolean
  filePath: string
  holds: ManualHoldRecord[]
  error?: string
}

function buildCorruptedHoldMessage(filePath: string, detail: string): string {
  return `待核对记录文件不可读或格式损坏（${filePath}：${detail || '格式异常'}）。已保留原文件并阻止该档案的正式写操作（仍允许只读核对）；请先登录教务系统核对课表，确认后再手动检查、备份并修复或移走该文件。`
}

export function inspectManualHoldsInDir(
  storageDir: string,
  promotePending = true
): ManualHoldsLoadResult {
  if (!storageDir) {
    return { ok: true, exists: false, corrupted: false, filePath: '', holds: [] }
  }
  const filePath = path.join(storageDir, MANUAL_HOLDS_FILENAME)
  if (!fs.existsSync(filePath)) {
    return { ok: true, exists: false, corrupted: false, filePath, holds: [] }
  }
  let rawText: string
  try {
    rawText = fs.readFileSync(filePath, 'utf8')
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      exists: true,
      corrupted: true,
      filePath,
      holds: [],
      error: buildCorruptedHoldMessage(filePath, detail),
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(rawText)
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    return {
      ok: false,
      exists: true,
      corrupted: true,
      filePath,
      holds: [],
      error: buildCorruptedHoldMessage(filePath, `JSON 解析失败: ${detail}`),
    }
  }
  let arr: unknown[] | null = null
  if (Array.isArray(raw)) {
    arr = raw
  } else if (raw && typeof raw === 'object' && Array.isArray((raw as { holds?: unknown }).holds)) {
    arr = (raw as { holds: unknown[] }).holds
  } else {
    return {
      ok: false,
      exists: true,
      corrupted: true,
      filePath,
      holds: [],
      error: buildCorruptedHoldMessage(filePath, '缺少有效的 holds 数组结构'),
    }
  }

  let changed = false
  const out: ManualHoldRecord[] = []
  for (let i = 0; i < arr.length; i++) {
    const item = arr[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        ok: false,
        exists: true,
        corrupted: true,
        filePath,
        holds: [],
        error: buildCorruptedHoldMessage(filePath, `第 ${i + 1} 条待核对记录不是有效对象`),
      }
    }
    const rawStatus = (item as Record<string, unknown>).status
    if (rawStatus != null && rawStatus !== 'pending_write' && rawStatus !== 'manual_hold') {
      return {
        ok: false,
        exists: true,
        corrupted: true,
        filePath,
        holds: [],
        error: buildCorruptedHoldMessage(filePath, `第 ${i + 1} 条待核对记录状态非法(${String(rawStatus)})`),
      }
    }
    const rec = normalizeManualHoldRecord(item)
    if (!rec) {
      return {
        ok: false,
        exists: true,
        corrupted: true,
        filePath,
        holds: [],
        error: buildCorruptedHoldMessage(filePath, `第 ${i + 1} 条待核对记录缺少课程标识`),
      }
    }
    if (promotePending && rec.status === 'pending_write') {
      rec.status = 'manual_hold'
      rec.reason = rec.reason.includes('异常')
        ? rec.reason
        : `${rec.reason}（上次任务在请求发出后异常中断，结果未知，已保持待核对暂停）`
      rec.updatedAt = Date.now()
      changed = true
    }
    out.push(rec)
  }

  if (changed) {
    try {
      saveJsonAtomic(filePath, {
        version: 1,
        updatedAt: Date.now(),
        holds: out,
      })
    } catch {}
  }

  return { ok: true, exists: true, corrupted: false, filePath, holds: out }
}

export function loadManualHoldsFromDir(storageDir: string, promotePending = true): ManualHoldRecord[] {
  return inspectManualHoldsInDir(storageDir, promotePending).holds
}

export function saveManualHoldsToDir(storageDir: string, holds: ManualHoldRecord[]): void {
  if (!storageDir) {
    throw new Error('未确定账号存储目录，无法保存待核对记录')
  }
  const existing = inspectManualHoldsInDir(storageDir, false)
  if (existing.corrupted) {
    throw new Error(existing.error || '待核对记录文件已损坏，已保留原件并拒绝覆盖写入')
  }
  const filePath = path.join(storageDir, MANUAL_HOLDS_FILENAME)
  saveJsonAtomic(filePath, {
    version: 1,
    updatedAt: Date.now(),
    holds,
  })
}

export function upsertManualHoldInDir(storageDir: string, input: ManualHoldRecord): ManualHoldRecord[] {
  const inspected = inspectManualHoldsInDir(storageDir, false)
  if (inspected.corrupted) {
    throw new Error(inspected.error || '待核对记录文件已损坏，已保留原件并拒绝覆盖写入')
  }
  const existing = inspected.holds
  const idx = existing.findIndex((h) => isSameCourseIdentity(h, input))
  if (idx >= 0) {
    existing[idx] = {
      ...existing[idx],
      kch_id: input.kch_id || existing[idx].kch_id,
      kch: input.kch || existing[idx].kch,
      kcmc: input.kcmc || existing[idx].kcmc,
      jxb_id: input.jxb_id || existing[idx].jxb_id,
      status: input.status,
      reason: input.reason || existing[idx].reason,
      updatedAt: input.updatedAt || Date.now(),
      ruleId: input.ruleId || existing[idx].ruleId,
    }
  } else {
    existing.push(input)
  }
  saveManualHoldsToDir(storageDir, existing)
  return existing
}

export function removeManualHoldInDir(storageDir: string, holdId: string): ManualHoldRecord[] {
  const inspected = inspectManualHoldsInDir(storageDir, false)
  if (inspected.corrupted) {
    throw new Error(inspected.error || '待核对记录文件已损坏，已保留原件并拒绝覆盖写入')
  }
  const existing = inspected.holds
  const target = trimStr(holdId)
  const next = existing.filter(
    (h) => h.holdId !== target && h.kch !== target && h.kch_id !== target
  )
  saveManualHoldsToDir(storageDir, next)
  return next
}
