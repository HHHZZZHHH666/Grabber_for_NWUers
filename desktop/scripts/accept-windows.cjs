'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const routes = {
  index: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
  tab: '/xsxk/zzxkyzb_cxZzxkYzbDisplay.html',
  courses: '/xsxk/zzxkyzb_cxZzxkYzbPartDisplay.html',
  details: '/xsxk/zzxkyzbjk_cxJxbWithKchZzxkYzb.html',
  chosen: '/xsxk/zzxkyzb_cxZzxkYzbChoosedDisplay.html',
  icon: '/favicon.ico',
}

function mockService(counts) {
  const fields = { iskxk: 1, isinxksj: 1, xkxnm: 2026, xkxqm: 3, jg_id_1: '01', zyh_id: 1001, njdm_id: 2025, bh_id: 'B01' }
  const html = Object.entries(fields).map(([key, value]) => '<input type="hidden" id="' + key + '" value="' + value + '">').join('')
  const body = {
    index: html + '<a id="tab_kklx_01" onclick="queryCourse(this,\'01\',\'XKZ_TEST\',\'2025\',\'1001\',\'1\')">主修课程</a>',
    tab: '<input type="hidden" id="rwlx" value="1"><input type="hidden" id="xklc" value="1">',
    courses: JSON.stringify({ tmpList: [{ kch: '660001', kch_id: 'TEST', kcmc: '验收课程', jxb_id: 'JS1', jxbmc: 'TEST-01' }] }),
    details: JSON.stringify([{ jxb_id: 'JS1', jxbmc: 'TEST-01', jsxx: '01/示例教师/A', jxbrl: '50', yxzrs: '10', do_jxb_id: 'TEST_ONLY' }]),
    chosen: '[]',
    icon: '',
  }
  return http.createServer((request, response) => {
    const key = Object.keys(routes).find(name => routes[name] === request.url.split('?')[0])
    if (!key || !['GET', 'POST'].includes(request.method)) {
      counts.rejected++
      return response.writeHead(404).end()
    }
    counts[key]++
    response.setHeader('Content-Type', ['index', 'tab'].includes(key) ? 'text/html; charset=utf-8' : 'application/json')
    response.setHeader('Set-Cookie', 'mocktest=example; Path=/')
    response.end(body[key])
  })
}

async function until(check, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(150)
  }
  throw new Error(label + '超时')
}

function inventory(root) {
  return fs.readdirSync(root, { recursive: true }).sort().map(relative => {
    const stat = fs.lstatSync(path.join(root, relative))
    return [relative, stat.size, stat.mtimeMs]
  })
}

function exited(pid) {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
    return true
  }
}

async function run(report) {
  assert.ok(process.versions.electron && process.platform === 'win32' && process.arch === 'x64', '需要 Windows x64 应用内置运行时')
  const binary = process.env.GRABBER_ACCEPT_EXE
  const appDir = path.dirname(process.execPath)
  const { _electron } = require(path.join(appDir, 'resources/core/node_modules/playwright'))
  const env = { ...process.env, GRABBER_ALLOW_LOCAL_HTTP: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const before = inventory(appDir)
  report.executable = path.basename(binary)
  report.sha256 = crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex').toUpperCase()
  report.chineseAndSpace = /[\u4e00-\u9fff]/.test(binary) && binary.includes(' ')
  report.electron = process.versions.electron
  report.hostNodeOnPath = env.GRABBER_ACCEPT_NODE === 'True'
  report.elevated = env.GRABBER_ACCEPT_ELEVATED === 'True'
  const counts = report.requests = { rejected: 0, ...Object.fromEntries(Object.keys(routes).map(key => [key, 0])) }
  const server = mockService(counts)
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'Grabber 离线验收 '))
  let app, page
  const settings = () => page.evaluate(() => window.grabberApi.getSettings())
  const status = () => page.evaluate(() => window.grabberApi.getStatus())
  const launch = async () => {
    app = await _electron.launch({ executablePath: process.execPath, args: ['--user-data-dir=' + userData], env, timeout: 20000 })
    const actual = await app.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(path.relative(actual, userData), '', '临时档案隔离失败')
    page = await app.firstWindow({ timeout: 10000 })
    page.setDefaultTimeout(8000)
    await page.getByTestId('start-btn').waitFor()
    assert.equal((await status()).mode, 'dry')
  }
  const closeWindow = async () => {
    const pids = await app.evaluate(({ app }) => [...new Set([process.pid, ...app.getAppMetrics().map(metric => metric.pid)])])
    assert.ok(pids.length >= 2 && pids.every(pid => Number.isInteger(pid) && pid > 0), '未获取主进程及子进程编号')
    await app.evaluate(({ BrowserWindow }) => { setImmediate(() => BrowserWindow.getAllWindows()[0].close()) })
    await until(() => pids.every(exited), '关窗后应用进程退出')
    app = null
    report.closedProcesses.push(pids.length)
  }
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const base = 'http://127.0.0.1:' + server.address().port
    await launch()
    const demoBase = 'https://portal.example.edu/jwglxt'
    const demoUser = 'offline-demo-11236'
    const demoPassword = 'offline-fixture-22859'
    const demo = await page.evaluate(async base => {
      const api = window.grabberApi
      return api.saveSettings({ ...await api.getSettings(), base, accountScope: 'demo' })
    }, demoBase)
    assert.ok(demo.ok)
    await page.reload()
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('auto-login-setup').click()
    await page.getByTestId('auto-login-form').getByText('仅适配NWU，其余高校页面可能无法使用', { exact: true }).waitFor({ state: 'visible' })
    report.loginNoticeVerified = true
    await page.getByTestId('login-account').fill(demoUser)
    await page.getByTestId('login-password').fill(demoPassword)
    await page.getByTestId('save-login').click()
    await page.getByTestId('auto-login-form').waitFor({ state: 'hidden' })
    const demoScope = (await status()).activeScope.scopeId
    const demoFile = path.join(userData, 'grabber-data', 'sites', demoScope, 'auto-login.json')
    assert.ok(fs.existsSync(demoFile))
    const protectedLogin = await app.evaluate(({ safeStorage }, record) => {
      const result = JSON.parse(safeStorage.decryptString(Buffer.from(record.data, 'base64')))
      return result.username === 'offline-demo-11236' && result.password === 'offline-fixture-22859'
    }, JSON.parse(fs.readFileSync(demoFile, 'utf8')))
    assert.ok(protectedLogin)
    const publicData = JSON.stringify([await settings(), await status()]) + fs.readFileSync(demoFile, 'utf8')
    assert.ok(!publicData.includes(demoPassword) && !publicData.includes(demoUser))
    await page.reload()
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('auto-login-setup').click()
    await page.getByTestId('forget-login').waitFor()
    assert.equal(await page.getByTestId('login-password').inputValue(), '')
    await page.getByTestId('forget-login').click()
    await page.getByTestId('auto-login-form').waitFor({ state: 'hidden' })
    assert.ok(!fs.existsSync(demoFile))
    report.loginStorageVerified = true
    const saved = await page.evaluate(async base => {
      const api = window.grabberApi
      return api.saveSettings({ ...await api.getSettings(), base, accountScope: 'offline_test', intervalSec: 1 })
    }, base + '/xsxk/zzxkyzb_cxZzxkYzbIndex.html?gnmkdm=N253512&layout=default#tab')
    assert.equal(saved.ok, true, '保存测试档案失败')
    await page.reload()
    await page.getByTestId('add-target-btn').click()
    const input = page.getByPlaceholder(/12003190/).first()
    await input.fill('660001')
    await page.locator('#target-group').fill('体育')
    await page.locator('#group-priority').fill('2')
    await input.press('Enter')
    await until(async () => (await settings()).targets[0]?.kch === '660001', '添加示例课')
    const verifyScope = async () => {
      const current = await settings()
      assert.equal(current.base, base)
      assert.equal(current.accountScope, 'offline_test')
      assert.deepEqual(current.targets.map(target => target.kch), ['660001'])
    }
    await verifyScope()
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('new-profile').fill('临时验收')
    await page.getByTestId('create-profile').click()
    await until(async () => (await settings()).accountScope === '临时验收', '新建并使用档案')
    assert.deepEqual((await settings()).targets, [])
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('profile-row').filter({ hasText: 'offline_test' }).getByTestId('use-profile').click()
    await until(async () => (await settings()).accountScope === 'offline_test', '切回原档案')
    await verifyScope()
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    await page.getByTestId('profiles-btn').click()
    const removeTemporary = page.getByTestId('profile-row').filter({ hasText: '临时验收' }).getByTestId('delete-profile')
    await removeTemporary.click()
    await page.getByTestId('cancel-profile-delete').click()
    assert.equal((await settings()).accountProfiles.length, 2)
    await removeTemporary.click()
    await page.getByTestId('confirm-profile-delete').click()
    await until(async () => (await settings()).accountProfiles.length === 1, '删除临时档案')
    await page.keyboard.press('Escape')
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    await verifyScope()
    report.profilesVerified = true
    const profilePath = path.join(userData, 'sample.json')
    const logPath = path.join(userData, 'report.txt')
    await app.evaluate(({ dialog }, files) => {
      dialog.showSaveDialog = async (_owner, options) => ({
        canceled: false, filePath: options.defaultPath.endsWith('.json') ? files.profilePath : files.logPath,
      })
    }, { profilePath, logPath })
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('export-profile').click()
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    const portable = JSON.parse(fs.readFileSync(profilePath, 'utf8'))
    assert.equal(portable.targets[0].group, '体育')
    assert.equal(portable.targets[0].priority, 2)
    assert.equal(portable.targets[0].limit, 1)
    await page.getByTestId('profiles-btn').click()
    await page.locator('input[type=file]').setInputFiles(profilePath)
    await page.getByTestId('import-name').fill('迁移验收')
    await page.getByTestId('confirm-import').click()
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    assert.equal((await settings()).accountScope, '迁移验收')
    assert.deepEqual((await settings()).targets, portable.targets)
    await page.getByTestId('profiles-btn').click()
    await page.getByTestId('profile-row').filter({ hasText: 'offline_test' }).getByTestId('use-profile').click()
    await page.getByTestId('profiles-panel').waitFor({ state: 'hidden' })
    await verifyScope()
    report.profileTransferVerified = true
    const repoLink = page.getByTestId('repo-link')
    assert.equal(await repoLink.getAttribute('href'), 'https://github.com/HHHZZZHHH666/Grabber_for_NWUers')
    assert.equal(await repoLink.getAttribute('target'), '_blank')
    assert.ok(await page.getByText('开发不易，球球给作者点个star', { exact: false }).isVisible())
    const logPanel = await page.locator('.log-panel').boundingBox()
    assert.ok(logPanel && logPanel.height >= 138)
    report.logHeight = logPanel.height
    await page.getByTestId('connect-refresh-btn').click()
    await until(async () => {
      const current = await status()
      return current.connection === 'authenticated' && !current.busy
    }, '虚构登录')
    assert.ok(counts.index > 0)
    const simulate = async () => {
      const previous = counts.details
      await page.getByTestId('start-btn').click()
      await until(() => counts.details > previous, '教学班模拟查询')
      const current = await status()
      assert.ok(current.busy && current.mode === 'dry')
    }
    await simulate()
    await page.getByTestId('export-logs').click()
    await until(() => fs.existsSync(logPath) && fs.statSync(logPath).size > 0, '导出脱敏日志')
    const logText = fs.readFileSync(logPath, 'utf8')
    assert.ok(logText.includes('脱敏事件摘要'))
    assert.ok(!logText.includes('660001') && !logText.includes(base) && !logText.includes('offline_test'))
    report.logExportVerified = true
    const clearSession = page.getByTestId('clear-session-btn')
    assert.ok(await clearSession.isDisabled())
    assert.ok(await page.getByTestId('profiles-btn').isDisabled())
    const blockedDelete = await page.evaluate(base => window.grabberApi.deleteProfile(base, 'offline_test', 'offline_test'), base)
    assert.equal(blockedDelete.ok, false)
    const scopeId = (await status()).activeScope.scopeId
    const blocked = await page.evaluate(id => window.grabberApi.clearSession(id), scopeId)
    assert.equal(blocked.ok, false)
    await page.getByTestId('stop-btn').click()
    await until(async () => {
      const current = await status()
      return !current.busy && current.phase === 'stopped'
    }, '停止任务')
    const stopped = { ...counts }
    await delay(2500)
    assert.deepEqual(counts, stopped, '停止后仍有请求')
    report.stopped = true
    const scopeDir = path.join(userData, 'grabber-data', 'sites', scopeId)
    const stateFiles = ['state.json', 'templates.json'].map(name => path.join(scopeDir, name))
    await clearSession.click()
    await page.getByTestId('cancel-clear-session').click()
    await page.getByTestId('cancel-clear-session').waitFor({ state: 'hidden' })
    assert.ok(stateFiles.every(file => fs.existsSync(file)))
    await clearSession.click()
    await page.getByTestId('confirm-clear-session').click()
    await until(async () => (await status()).connection === 'disconnected', '清除当前登录')
    assert.ok(stateFiles.every(file => !fs.existsSync(file)))
    assert.deepEqual((await status()).tabs, [])
    await verifyScope()
    assert.deepEqual(counts, stopped, '清除登录时发出了网络请求')
    report.sessionCleared = true
    await closeWindow()
    await launch()
    await verifyScope()
    assert.equal((await status()).connection, 'disconnected')
    await page.getByTestId('connect-refresh-btn').click()
    await until(async () => {
      const current = await status()
      return current.connection === 'authenticated' && !current.busy
    }, '清除后重新登录')
    assert.ok(stateFiles.every(file => fs.existsSync(file)))
    report.reconnected = true
    report.restored = true
    const idle = { ...counts }
    await page.evaluate(() => Promise.all([
      window.grabberApi.start({ mode: 'dry', autoDropOnConflict: false }),
      window.grabberApi.stop('快速停止验收'),
    ]))
    await delay(1500)
    assert.deepEqual(counts, idle, '快速停止后仍有请求')
    assert.equal((await status()).busy, false)
    report.fastStop = true
    await simulate()
    await closeWindow()
    const closed = { ...counts }
    await delay(1500)
    assert.deepEqual(counts, closed, '关窗后仍有请求')
    assert.equal(counts.rejected, 0, '出现只读接口以外的请求')
    assert.ok(fs.existsSync(path.join(userData, 'grabber-data', 'desktop-settings.json')))
    assert.deepEqual(inventory(appDir), before, '应用目录内容发生变化')
    report.appDirectoryUnchanged = true
  } finally {
    if (app) await app.close().catch(() => {})
    server.close()
    server.closeAllConnections()
    fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  }
}

const report = { passed: false, closedProcesses: [] }
run(report).then(() => { report.passed = true }).catch(error => {
  report.error = error.message.slice(0, 400)
  process.exitCode = 1
}).finally(() => {
  fs.writeFileSync(process.env.GRABBER_ACCEPT_REPORT, JSON.stringify(report, null, 2), { flag: 'wx' })
})
