import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { TaskController } from '../../electron/main/task-controller'
import { DEFAULT_SETTINGS } from '../../electron/main/validation'

describe('scheduled task control', () => {
  it('schedules a run and cancels it before dispatching a worker command', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grabber-schedule-'))
    try {
      const controller = new TaskController({
        createWorker: () => {
          throw new Error('worker should not be created while scheduling')
        },
        getDataDir: () => dataDir,
        onStatus: () => {},
        onLog: () => {},
      })
      const settings = {
        ...structuredClone(DEFAULT_SETTINGS),
        base: 'https://jwgl.example.edu.cn/jwglxt',
        accountScope: 'schedule_test',
        accountProfiles: ['schedule_test'],
      }

      const scheduled = await controller.schedule(settings, {
        mode: 'dry',
        autoDropOnConflict: false,
        scheduledAt: Date.now() + 500,
      })
      expect(scheduled.ok).toBe(true)
      expect(controller.getSnapshot().phase).toBe('scheduled')
      expect(controller.getSnapshot().scheduledAt).toBeGreaterThan(Date.now())

      const stopped = await controller.stop('测试取消')
      expect(stopped.ok).toBe(true)
      expect(controller.getSnapshot().phase).toBe('stopped')
      expect(controller.getSnapshot().scheduledAt).toBeNull()
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  })
})
