import fs from 'node:fs'
import path from 'node:path'
import type { DesktopSettings, TabScopeMode, TargetRuleInput } from '../shared/types'
import { DEFAULT_SETTINGS, sanitizeSettings, sanitizeTargetRule } from './validation'
import { resolveScope, saveJsonAtomic } from './scope-store'

interface ScopeProfileData {
  tabScopeMode: TabScopeMode
  selectedKklxdm: string[]
  targets: TargetRuleInput[]
}

const SCOPE_SETTINGS_FILENAME = 'scope-settings.json'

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

  save(input: unknown): {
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
      if (nextScope.confirmed && nextScope.storageDir) {
        if (scopeChanged) {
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

      // 根配置仅保存通用非敏感偏好与档案索引，确认档案后不在根文件留存某账号专属目标
      const rootPayload: DesktopSettings = nextScope.confirmed
        ? {
            ...next,
            tabScopeMode: 'auto',
            selectedKklxdm: [],
            targets: [],
          }
        : next
      saveJsonAtomic(this.filePath, rootPayload)
      return { ok: true, settings: next, scopeChanged }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { ok: false, error: `保存设置失败：${msg}` }
    }
  }
}
