import fs from 'node:fs'
import path from 'node:path'
import { saveJsonAtomic, type ResolvedScope } from './scope-store'

export const LOGIN_FILE = 'auto-login.json'

interface Encryption {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export interface LoginInput {
  username: string
  password: string
}

export class LoginStore {
  constructor(private readonly encryption: Encryption) {}

  private file(scope: ResolvedScope) {
    if (!scope.confirmed || !scope.storageDir || !scope.scopeId || !scope.base.startsWith('https://')) {
      throw new Error('请先设置 HTTPS 教务站点并确认档案。')
    }
    return path.join(scope.storageDir, LOGIN_FILE)
  }

  has(scope: ResolvedScope) {
    return scope.confirmed && scope.base.startsWith('https://') && fs.existsSync(this.file(scope))
  }

  save(scope: ResolvedScope, input: LoginInput) {
    const file = this.file(scope)
    if (!this.encryption.isEncryptionAvailable()) throw new Error('本机加密不可用')
    if (typeof input?.username !== 'string' || !input.username.trim() || input.username.length > 128 ||
        typeof input.password !== 'string' || !input.password || input.password.length > 512) {
      throw new Error('账号或密码无效')
    }
    const encrypted = this.encryption.encryptString(JSON.stringify({
      scopeId: scope.scopeId, base: scope.base, username: input.username.trim(), password: input.password,
    }))
    saveJsonAtomic(file, { version: 1, data: encrypted.toString('base64') })
  }

  read(scope: ResolvedScope): LoginInput | null {
    if (!this.has(scope)) return null
    if (!this.encryption.isEncryptionAvailable()) throw new Error('本机加密不可用')
    const payload = JSON.parse(fs.readFileSync(this.file(scope), 'utf8'))
    if (payload.version !== 1 || typeof payload.data !== 'string') throw new Error('登录记录不可用')
    const saved = JSON.parse(this.encryption.decryptString(Buffer.from(payload.data, 'base64')))
    if (saved.scopeId !== scope.scopeId || saved.base !== scope.base ||
        typeof saved.username !== 'string' || !saved.username || typeof saved.password !== 'string' || !saved.password) {
      throw new Error('登录记录与当前档案不匹配')
    }
    return { username: saved.username, password: saved.password }
  }

  remove(scope: ResolvedScope) {
    fs.rmSync(this.file(scope), { force: true })
  }
}
