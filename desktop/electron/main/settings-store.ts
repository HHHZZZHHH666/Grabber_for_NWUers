// Electron 主进程用 SettingsStore 读写站点和档案配置，依赖 validation 校验与 scope-store 隔离目录。
// 删除档案时只移除已知文件，包含 TaskController 保存的分项计数。
import fs from 'node:fs'
import { COUNT_FILE } from './tab-count-cache'
import path from 'node:path'
import type { DesktopSettings, TabScopeMode, TargetRuleInput } from '../shared/types'
import { readProfile } from './portable-data'
import { DEFAULT_SETTINGS, sanitizeAccountProfiles, sanitizeSettings, sanitizeTargetRule } from './validation'
import { computeScopeDir, inspectManualHoldsInDir, MANUAL_HOLDS_FILENAME, normalizeSiteBase, resolveScope, saveJsonAtomic } from './scope-store'

interface ScopeProfileData {
  tabScopeMode: TabScopeMode
  selectedKklxdm: string[]
  targets: TargetRuleInput[]
}

const SCOPE_SETTINGS_FILENAME = 'scope-settings.json'
const PROFILE_FILES = new Set([SCOPE_SETTINGS_FILENAME, MANUAL_HOLDS_FILENAME, COUNT_FILE, 'state.json', 'templates.json', 'grab.log', 'auto-login.json'])

interface ProfileIndex {
  bySite: Record<string, string[]>
  legacy: string[]
}

function sanitizeScopeData(raw: unknown): ScopeProfileData {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const tabScopeMode: TabScopeMode = obj.tabScopeMode === 'specified' ? 'specified' : 'auto'
  const selectedKklxdm: string[] = []
  if (Array.isArray(obj.selectedKklxdm)) {
    const seen = new Set<string>()
    for (const item of obj.selectedKklxdm) {
      const s = String(item ?? '').trim()
      if (s && s.length <= 32 && !seen.has(s)) {
        seen.add(s)
        selectedKklxdm.push(s)
      }
    }
  }
  const targets: TargetRuleInput[] = []
  if (Array.isArray(obj.targets)) {
    for (let i = 0; i < obj.targets.length; i++) {
      const t = sanitizeTargetRule(obj.targets[i], i)
      if (t) targets.push(t)
    }
  }
  return { tabScopeMode, selectedKklxdm, targets }
}

export class SettingsStore {
  private readonly dataDir: string
  private readonly filePath: string
  private readonly allowLocalHttp: boolean

  constructor(dataDir: string, opts?: { allowLocalHttp?: boolean }) {
    this.dataDir = path.resolve(dataDir)
    this.filePath = path.join(this.dataDir, 'desktop-settings.json')
    this.allowLocalHttp = !!opts?.allowLocalHttp
  }

  getFilePath(): string {
    return this.filePath
  }

  getDataDir(): string {
    return this.dataDir
  }

  private readIndex(): ProfileIndex {
    if (!fs.existsSync(this.filePath)) return { bySite: {}, legacy: [] }
    const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
    return {
      bySite: raw.profilesBySite ?? {},
      legacy: sanitizeAccountProfiles(raw.legacyProfiles ?? raw.accountProfiles, ''),
    }
  }

  private namesForSite(index: ProfileIndex, base: string, active: string) {
    const known = index.bySite[normalizeSiteBase(base)] ?? []
    const existing = index.legacy.filter(name =>
      base && fs.existsSync(computeScopeDir(this.dataDir, base, name))
    )
    return sanitizeAccountProfiles([...known, ...existing], active)
  }

  private writeRoot(settings: DesktopSettings, index: ProfileIndex) {
    const site = normalizeSiteBase(settings.base)
    if (site) index.bySite[site] = settings.accountProfiles
    const root = settings.accountScope && site
      ? { ...settings, tabScopeMode: 'auto', selectedKklxdm: [], targets: [] }
      : settings
    saveJsonAtomic(this.filePath, { ...root, profilesBySite: index.bySite, legacyProfiles: index.legacy })
  }

  private getScopeSettingsPath(storageDir: string): string {
    return path.join(storageDir, SCOPE_SETTINGS_FILENAME)
  }

  private loadScopeData(storageDir: string): ScopeProfileData | null {
    if (!storageDir) return null
    const p = this.getScopeSettingsPath(storageDir)
    if (!fs.existsSync(p)) return null
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
      return sanitizeScopeData(raw)
    } catch {
      return null
    }
  }

  load(): DesktopSettings {
    try {
      if (!fs.existsSync(this.filePath)) {
        return structuredClone(DEFAULT_SETTINGS)
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'))
      const res = sanitizeSettings(raw, {
        allowEmptyBase: true,
        allowLocalHttp: this.allowLocalHttp,
      })
      if (!res.ok || !res.settings) {
        return structuredClone(DEFAULT_SETTINGS)
      }
      const settings = res.settings
      settings.accountProfiles = this.namesForSite(this.readIndex(), settings.base, settings.accountScope)
      const scope = resolveScope(this.dataDir, settings.base, settings.accountScope)
      if (scope.confirmed && scope.storageDir) {
        const scoped = this.loadScopeData(scope.storageDir)
        if (scoped) {
          settings.tabScopeMode = scoped.tabScopeMode
          settings.selectedKklxdm = scoped.selectedKklxdm
          settings.targets = scoped.targets
        } else {
          // 新档案或尚未保存过范围配置时，不继承其他身份或全局残留目标
          settings.tabScopeMode = 'auto'
          settings.selectedKklxdm = []
          settings.targets = []
        }
      }
      return settings
    } catch {
      return structuredClone(DEFAULT_SETTINGS)
    }
  }

  deleteProfile(base: string, name: string, expectedActive: string) {
    const current = this.load()
    if (!base || current.base !== base || current.accountScope !== expectedActive ||
        !current.accountProfiles.includes(name)) {
      return { ok: false, error: '站点或档案已变更，请重新打开档案管理。' }
    }
    const scope = resolveScope(this.dataDir, base, name)
    const sites = path.join(this.dataDir, 'sites')
    const directory = scope.storageDir
    if (!scope.confirmed || path.dirname(directory) !== sites || !/^[a-f0-9]{16}$/.test(scope.scopeId)) {
      return { ok: false, error: '档案目录无效。' }
    }
    try {
      const index = this.readIndex()
      const active = resolveScope(this.dataDir, base, current.accountScope)
      const scopeChanged = active.scopeId === scope.scopeId
      const next = { ...current, accountProfiles: current.accountProfiles.filter(item => item !== name) }
      if (scopeChanged) {
        next.accountScope = ''
        next.targets = []
        next.selectedKklxdm = []
        next.tabScopeMode = 'auto'
      }
      if (fs.existsSync(directory)) {
        if (fs.lstatSync(sites).isSymbolicLink() || fs.lstatSync(directory).isSymbolicLink() ||
            fs.realpathSync(directory) !== path.join(fs.realpathSync(sites), scope.scopeId)) {
          return { ok: false, error: '档案路径异常，已取消删除。' }
        }
        const files = fs.readdirSync(directory, { withFileTypes: true })
        if (files.some(file => !file.isFile() || !PROFILE_FILES.has(file.name))) {
          return { ok: false, error: '档案中有无法识别的文件，已取消删除。' }
        }
        const holds = inspectManualHoldsInDir(directory, false)
        if (holds.corrupted || holds.holds.length) {
          return { ok: false, error: '请先使用该档案处理待核对记录，再删除档案。' }
        }
        for (const file of files) fs.unlinkSync(path.join(directory, file.name))
        fs.rmdirSync(directory)
      }
      this.writeRoot(next, index)
      return { ok: true, settings: next, scopeChanged }
    } catch {
      return { ok: false, error: '档案未能完整删除，请检查文件占用和目录权限后重试。' }
    }
  }

  importProfile(text: string, name: string) {
    try {
      const current = this.load()
      const next = readProfile(text, current, name, this.allowLocalHttp)
      const scope = resolveScope(this.dataDir, next.base, next.accountScope)
      if (!scope.confirmed || fs.existsSync(scope.storageDir) ||
          current.accountProfiles.some(item => item.toLowerCase() === next.accountScope.toLowerCase())) {
        return { ok: false, error: '档案已存在，请换一个新名称' }
      }
      return this.save(next, true)
    } catch (error) {
      return { ok: false, error: error instanceof SyntaxError ? '档案 JSON 格式不正确' : (error as Error).message }
    }
  }

  save(input: unknown, importing = false): {
    ok: boolean
    settings?: DesktopSettings
    scopeChanged?: boolean
    error?: string
  } {
    const prev = this.load()
    const prevScope = resolveScope(this.dataDir, prev.base, prev.accountScope)

    const res = sanitizeSettings(input, {
      allowEmptyBase: true,
      allowLocalHttp: this.allowLocalHttp,
    })
    if (!res.ok || !res.settings) {
      return { ok: false, error: res.error || '配置校验失败' }
    }

    const next = res.settings
    const nextScope = resolveScope(this.dataDir, next.base, next.accountScope)
    const scopeChanged = prevScope.scopeId !== nextScope.scopeId

    try {
      const index = this.readIndex()
      next.accountProfiles = this.namesForSite(index, next.base, next.accountScope)
      next.accountScope = next.accountProfiles.find(name => name.toLowerCase() === next.accountScope.toLowerCase()) ?? next.accountScope
      if (nextScope.confirmed && nextScope.storageDir) {
        if (scopeChanged && !importing) {
          const existingScoped = this.loadScopeData(nextScope.storageDir)
          if (existingScoped) {
            next.tabScopeMode = existingScoped.tabScopeMode
            next.selectedKklxdm = existingScoped.selectedKklxdm
            next.targets = existingScoped.targets
          } else if (
            prevScope.confirmed &&
            JSON.stringify(next.targets) === JSON.stringify(prev.targets)
          ) {
            // 从一个已确认档案切换至另一个全新档案时，不把旧档案目标/分项带入新档案
            next.tabScopeMode = 'auto'
            next.selectedKklxdm = []
            next.targets = []
          }
        }
        saveJsonAtomic(this.getScopeSettingsPath(nextScope.storageDir), {
          tabScopeMode: next.tabScopeMode,
          selectedKklxdm: next.selectedKklxdm,
          targets: next.targets,
        })
      }

      this.writeRoot(next, index)
      return { ok: true, settings: next, scopeChanged }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, error: `保存设置失败：${msg}` }
    }
  }
}
