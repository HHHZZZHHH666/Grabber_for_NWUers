import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { LoginStore, LOGIN_FILE } from '../../electron/main/login-store'
import { resolveScope } from '../../electron/main/scope-store'

const require = createRequire(import.meta.url)
const grab = require('../../../grab.js')
const base = 'https://portal.example.edu/jwglxt'
const login = { username: 'sample-student', password: 'sample-only-5567' }

describe('档案自动登录', () => {
  it('只使用当前站点和档案的登录记录，禁止明文回退', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-test-'))
    try {
      const first = resolveScope(dir, base, 'first')
      const second = resolveScope(dir, base, 'second')
      let available = false
      const store = new LoginStore({
        isEncryptionAvailable: () => available,
        encryptString: text => Buffer.from(text),
        decryptString: buffer => buffer.toString(),
      })
      expect(store.has(first)).toBe(false)
      expect(() => store.save(first, login)).toThrow()
      expect(store.has(first)).toBe(false)
      available = true
      expect(() => store.save(resolveScope(dir, 'http://localhost', 'testing'), login)).toThrow()
      store.save(first, login)
      expect(store.read(first)).toEqual(login)
      expect(store.read(second)).toBeNull()
      fs.mkdirSync(second.storageDir, { recursive: true })
      fs.copyFileSync(path.join(first.storageDir, LOGIN_FILE), path.join(second.storageDir, LOGIN_FILE))
      expect(() => store.read(second)).toThrow()
      store.remove(first)
      expect(store.read(first)).toBeNull()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each(['normal', 'legacyArray', 'delayed', 'manual', 'verification', 'lateVerification', 'external', 'otherAction', 'otherButton'])('虚构登录表单 %s', async scenario => {
    const { chromium } = require('playwright')
    const browser = await chromium.launch({ channel: 'chrome', headless: true })
      .catch(() => chromium.launch({ channel: 'msedge', headless: true }))
    const context = await browser.newContext()
    const target = (scenario === 'external' ? 'https://identity.example.edu' : base) + '/xtgl/login_slogin.html'
    const destination = scenario === 'otherAction' ? 'https://identity.example.edu/submit' : target
    const delayed = scenario === 'delayed' || scenario === 'lateVerification'
    const buttonAttrs = scenario === 'otherButton' ? 'formaction="https://identity.example.edu/submit"' : delayed ? 'disabled' : ''
    await context.route('**/*', async (route: any) => {
      const request = route.request().url()
      if (request.includes('ZzxkYzbIndex.html')) {
        return route.fulfill({ contentType: 'text/html', body: '<script>location.replace(' + JSON.stringify(target) + ')</script>' })
      }
      if (request === target) return route.fulfill({
        contentType: 'text/html',
        body: '<form action="' + destination + '"><input id="yhm"><input type="password" id="mm">' +
          (scenario === 'verification' ? '<input id="yzm">' : '') +
          '<button id="dl" type="button" ' + buttonAttrs + ' onclick="window.clicked++">登 录</button></form>' +
          '<input type="hidden" name="dlsfbxyzm" value="0">' +
          '<script>window.clicked=0; fetch("login_getPublicKey.html");' +
          (scenario === 'legacyArray' || scenario === 'verification' ? 'Array.prototype.some=function(test){return test(0,this[0])};' : '') +
          (delayed ? 'document.querySelector("#mm").oninput=()=>setTimeout(()=>{' +
            (scenario === 'lateVerification' ? 'document.querySelector("form").insertAdjacentHTML("beforeend","<input id=yzm>");' : '') +
            'document.querySelector("#dl").disabled=false},400);' : '') +
          (scenario === 'manual' ? 'document.querySelector("#mm").oninput=()=>setTimeout(()=>document.querySelector("#dl").click(),10);' : '') +
          '</script>',
      })
      return route.fulfill({ status: 200, body: '{}' })
    })
    const page = await context.newPage()
    const events: unknown[] = []
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-browser-'))
    const testApp = grab.createGrabber({
      dataDir,
      cfg: { base, login, dryRun: true, targets: [] }, noPersist: true,
      onEvent: (event: unknown) => events.push(event),
      launchBrowser: async () => ({
        newContext: async () => ({ newPage: async () => page }),
        close: () => browser.close(),
      }),
    })
    const run = testApp.connect({ forceLogin: true })
    try {
      await page.waitForSelector('#yhm', { timeout: 5000 })
      const autoClick = scenario === 'normal' || scenario === 'legacyArray' || scenario === 'delayed'
      if (autoClick) await page.waitForFunction('window.clicked === 1', null, { timeout: 6000 })
      else await page.waitForTimeout(1000)
      const sameSite = scenario !== 'external' && scenario !== 'otherAction'
      expect(await page.locator('#yhm').inputValue()).toBe(sameSite ? login.username : '')
      expect(await page.locator('#mm').inputValue()).toBe(sameSite ? login.password : '')
      expect(await page.evaluate('window.clicked')).toBe(autoClick || scenario === 'manual' ? 1 : 0)
      if (scenario === 'verification' || scenario === 'lateVerification') expect(JSON.stringify(events)).toContain('需要额外验证')
      expect(JSON.stringify(events)).not.toContain(login.password)
      expect(JSON.stringify(events)).not.toContain(login.username)
    } finally {
      await testApp.stop('结束虚构登录测试')
      await run
      await browser.close()
      fs.rmSync(dataDir, { recursive: true, force: true })
    }
  }, 16000)
})
