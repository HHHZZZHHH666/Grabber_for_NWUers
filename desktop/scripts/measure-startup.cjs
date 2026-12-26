const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

async function measureWindow() {
  const { _electron } = require(path.join(path.dirname(process.execPath), 'resources/core/node_modules/playwright'))
  const env = { ...process.env, GRABBER_STARTUP_TIMING: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  delete env.VITE_DEV_SERVER_URL
  const data = process.env.GRABBER_BENCH_DIR
  const start = Date.now()
  const app = await _electron.launch({ executablePath: process.execPath, args: ['--user-data-dir=' + data], env, timeout: 20000 })
  try {
    assert.equal(path.relative(data, await app.evaluate(({ app }) => app.getPath('userData'))), '')
    const page = await app.firstWindow({ timeout: 10000 })
    await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (!win.isVisible()) await new Promise(resolve => win.once('show', () => resolve()))
    })
    const visible = Date.now() - start
    await page.getByTestId('settings-btn').click({ timeout: 8000 })
    const clicked = Date.now() - start
    await page.locator('#setting-account').waitFor({ timeout: 8000 })
    const settings = Date.now() - start
    fs.writeFileSync(path.join(data, 'result.json'), JSON.stringify({ visible, clicked, settings }))
  } finally {
    await app.close()
  }
}

function runSamples() {
  for (const file of process.argv.slice(2)) {
    const executable = fs.realpathSync(file)
    assert.match(path.basename(executable), /^(Grabber_for_NWUers|Grabber_for_NWUers-Windows-x64-[\d.]+-Portable)\.exe$/)
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'Grabber-timing-'))
    try {
      for (let index = 0; index < 4; index++) {
        const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', GRABBER_BENCH_DIR: data }
        const started = Date.now()
        const child = spawnSync(executable, [__filename], { env, timeout: 60000, encoding: 'utf8' })
        assert.equal(child.status, 0, child.error?.message || child.stderr)
        const result = JSON.parse(fs.readFileSync(path.join(data, 'result.json'), 'utf8'))
        console.log(file, index, { wrapper: fs.statSync(path.join(data, 'entry')).mtimeMs - started, ...result })
      }
    } finally {
      fs.rmSync(data, { recursive: true, force: true })
    }
  }
}

if (process.versions.electron && process.env.GRABBER_BENCH_DIR) {
  fs.writeFileSync(path.join(process.env.GRABBER_BENCH_DIR, 'entry'), '')
  measureWindow().catch(error => { console.error(error); process.exitCode = 1 })
} else {
  runSamples()
}
