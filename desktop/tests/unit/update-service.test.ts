import { describe, expect, it } from 'vitest'
import { compareVersions } from '../../electron/main/update-service'

describe('GitHub 自动更新版本判断', () => {
  it('按语义版本比较，不接受旧版本或同版本', () => {
    expect(compareVersions('v0.1.5', '0.1.4')).toBe(1)
    expect(compareVersions('0.1.4', '0.1.4')).toBe(0)
    expect(compareVersions('0.1.3', '0.1.4')).toBe(-1)
    expect(compareVersions('v1.0.0', '0.9.99')).toBe(1)
  })
})
