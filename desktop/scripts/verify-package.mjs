// desktop/scripts/verify-package.mjs — 核查打包产物、ASAR 内容、许可、核心依赖解析、Authenticode 签名状态与离线冒烟测试
import crypto from 'node:crypto'
import { execFileSync, fork } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const desktopDir = path.resolve(__dirname, '..')
const desktopPkg = JSON.parse(fs.readFileSync(path.join(desktopDir, 'package.json'), 'utf8'))
const version = desktopPkg.version || '0.1.0'
const releaseDir = path.join(desktopDir, 'release', version)
const unpackedDir = path.join(releaseDir, 'win-unpacked')

const FORBIDDEN_BASENAMES = new Set([
  'config.json',
  'state.json',
  'auto-login.json',
  'templates.json',
  'manual-holds.json',
  'desktop-settings.json',
  'scope-settings.json',
  'self_test.js',
  'HANDOFF_v1.md',
  'HANDOFF_v2.md',
  'HANDOFF_v3.md',
  'frontend_HANDOFF_v1.md',
  'frontend_HANDOFF_v2.md',
  '前端开发交接与行动指南_v1.md',
  '前端修复行动指南_v1.md',
  '修复行动指南_v1.md',
  '修复行动指南_v2.md',
])

const FORBIDDEN_SEGMENTS = new Set(['.git', 'tests', 'stage', '.deploy'])

function fail(msg) {
  console.error(`[verify-package] ✗ ${msg}`)
  process.exit(1)
}

function pass(msg) {
  console.log(`[verify-package] ✓ ${msg}`)
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex').toUpperCase()
}

export function classifyAuthenticodeResult(raw) {
  if (!raw || !raw.ok) {
    const detail = raw && (raw.error || raw.statusMessage) ? String(raw.error || raw.statusMessage) : '签名校验命令执行失败或模块不可用'
    return {
      category: 'check_failed',
      acceptable: false,
      status: 'CheckFailed',
      label: '核验失败 / 核验未完成 (CheckFailed)',
      detail,
    }
  }
  const status = String(raw.status || '').trim()
  const detail = String(raw.statusMessage || '').trim()
  if (!status || status === 'CheckFailed' || status === 'Unknown') {
    return {
      category: 'check_failed',
      acceptable: false,
      status: status || 'CheckFailed',
      label: '核验失败 / 核验未完成 (CheckFailed)',
      detail: detail || '未获得明确的签名核验结果',
    }
  }
  if (status === 'Valid') {
    return {
      category: 'valid',
      acceptable: true,
      status: 'Valid',
      label: '有效签名 (Valid)',
      detail,
    }
  }
  if (status === 'NotSigned') {
    return {
      category: 'not_signed',
      acceptable: true,
      status: 'NotSigned',
      label: '确认未签名 (NotSigned，符合当前本地交付约定)',
      detail,
    }
  }
  return {
    category: 'invalid',
    acceptable: false,
    status,
    label: `无效签名 (${status})`,
    detail: detail || `签名状态异常: ${status}`,
  }
}

export function checkAuthenticode(filePath, opts = {}) {
  const mode = opts.simMode ?? process.env.GRABBER_VERIFY_SIG_MODE ?? ''
  if (mode === 'unavailable') {
    return classifyAuthenticodeResult({
      ok: false,
      status: 'CheckFailed',
      error: '模拟签名校验模块不可用（Get-AuthenticodeSignature unavailable）',
    })
  }
  if (mode === 'invalid') {
    return classifyAuthenticodeResult({
      ok: true,
      status: 'HashMismatch',
      statusMessage: '模拟签名无效（HashMismatch）',
    })
  }
  if (process.platform !== 'win32') {
    return classifyAuthenticodeResult({
      ok: false,
      status: 'CheckFailed',
      error: '非 Windows 平台无法执行 Authenticode 签名核验',
    })
  }
  try {
    const out = execFileSync(
      path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        [
          "$ErrorActionPreference = 'Stop'",
          '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
          "$env:PSModulePath = Join-Path $PSHOME 'Modules'",
          'Import-Module Microsoft.PowerShell.Security',
          '$signature = Get-AuthenticodeSignature -LiteralPath $env:GRABBER_SIG_TARGET',
          '[PSCustomObject]@{ Status = $signature.Status.ToString(); StatusMessage = [string]$signature.StatusMessage } | ConvertTo-Json -Compress',
        ].join('; '),
      ],
      {
        encoding: 'utf8',
        timeout: 20000,
        env: { ...process.env, GRABBER_SIG_TARGET: filePath },
      }
    )
    const trimmed = String(out || '').trim()
    if (!trimmed) {
      return classifyAuthenticodeResult({
        ok: false,
        status: 'CheckFailed',
        error: 'Get-AuthenticodeSignature 返回为空',
      })
    }
    const parsed = JSON.parse(trimmed)
    return classifyAuthenticodeResult({
      ok: true,
      status: parsed?.Status,
      statusMessage: parsed?.StatusMessage,
    })
  } catch (e) {
    return classifyAuthenticodeResult({
      ok: false,
      status: 'CheckFailed',
      error: e && e.message ? e.message : String(e),
    })
  }
}

function walkFiles(dir, rootBase = dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const e of entries) {
    const full = path.join(dir, e.name)
    const rel = path.relative(rootBase, full).replace(/\\/g, '/')
    if (e.isDirectory()) {
      walkFiles(full, rootBase, out)
    } else if (e.isFile()) {
      out.push({ full, rel, name: e.name })
    }
  }
  return out
}

function checkForbiddenList(paths, label) {
  const bad = []
  for (const rel of paths) {
    const norm = rel.replace(/\\/g, '/')
    const segs = norm.split('/')
    const base = segs[segs.length - 1]
    if (FORBIDDEN_BASENAMES.has(base)) bad.push(`${norm} (禁止文件)`)
    else if (base.endsWith('.log')) bad.push(`${norm} (日志文件)`)
    else if (segs.some((s) => FORBIDDEN_SEGMENTS.has(s))) bad.push(`${norm} (禁止目录)`)
  }
  if (bad.length) {
    fail(`${label} 发现禁止打包文件:\n  - ${bad.join('\n  - ')}`)
  }
  pass(`${label} 未发现个人配置、会话、日志、测试夹具或临时仓库`)
}

function readAsarPaths(asarPath) {
  const fd = fs.openSync(asarPath, 'r')
  try {
    const headerBuf = Buffer.alloc(16)
    fs.readSync(fd, headerBuf, 0, 16, 0)
    const jsonSize = headerBuf.readUInt32LE(12)
    const jsonBuf = Buffer.alloc(jsonSize)
    fs.readSync(fd, jsonBuf, 0, jsonSize, 16)
    const tree = JSON.parse(jsonBuf.toString('utf8'))
    const paths = []
    function visit(node, prefix) {
      if (!node || typeof node !== 'object' || !node.files) return
      for (const [name, child] of Object.entries(node.files)) {
        const next = prefix ? `${prefix}/${name}` : name
        if (child.files) visit(child, next)
        else paths.push(next)
      }
    }
    visit(tree, '')
    return paths
  } finally {
    fs.closeSync(fd)
  }
}

async function smokeTestPackagedCore(coreDir) {
  const require = createRequire(path.join(coreDir, 'package.json'))
  const pwPath = require.resolve('playwright')
  if (!pwPath.startsWith(coreDir)) {
    fail(`Playwright 解析路径逃逸出打包目录: ${pwPath}`)
  }
  const pw = require('playwright')
  if (!pw || !pw.chromium || !pw.request) {
    fail('打包目录中的 Playwright 未导出 chromium/request')
  }
  pass(`Playwright 生产依赖可从打包目录独立解析 (${path.relative(coreDir, pwPath)})`)

  // 在含中文与空格的独立临时数据目录中对打包后的 worker/runner.cjs 做离线冒烟
  const tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'NWU 选课验收 '))
  let mockServer
  try {
    const indexHtml =
      '<input type="hidden" id="xkxnm" value="2026"/><input type="hidden" id="xkxqm" value="3"/>' +
      '<input type="hidden" id="jg_id_1" value="01"/><input type="hidden" id="zyh_id" value="1001"/>' +
      '<input type="hidden" id="njdm_id" value="2025"/><input type="hidden" id="bh_id" value="B01"/>' +
      '<a onclick="queryCourse(this,\'01\',\'XKZ_SMOKE_01\',\'2025\',\'1001\',\'1\')">主修课程</a>'

    mockServer = http.createServer((req, res) => {
      const url = req.url || '/'
      if (url.includes('zzxkyzb_cxZzxkYzbIndex.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(indexHtml)
        return
      }
      if (url.includes('zzxkyzb_cxZzxkYzbDisplay.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<input type="hidden" id="rwlx" value="1"/><input type="hidden" id="xklc" value="1"/>')
        return
      }
      if (url.includes('zzxkyzb_cxZzxkYzbPartDisplay.html')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({
          tmpList: [{ kch: '660001', kch_id: 'ID_660001', kcmc: '打包冒烟示例课', jxb_id: 'JS1', jxbmc: '打包冒烟示例课-01' }],
        }))
        return
      }
      if (url.includes('cxJxbWithKchZzxkYzb.html')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify([
          { jxb_id: 'JS1', jxbmc: '打包冒烟示例课-01', jsxx: '01/示例教师/教授', jxbrl: '50', yxzrs: '10', do_jxb_id: 'SMOKE_DO_NOT_LEAK' },
        ]))
        return
      }
      if (url.includes('ChoosedDisplay')) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end('[]')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end('{}')
    })

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve))
    const port = mockServer.address().port
    const base = `http://127.0.0.1:${port}`

    const grabCore = require(path.join(coreDir, 'grab.js'))
    const scopeDir = grabCore.computeScopeDir(tmpData, base, 'smoke_acct')
    fs.mkdirSync(scopeDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopeDir, 'state.json'),
      JSON.stringify({
        cookies: [
          {
            name: 'JSESSIONID',
            value: 'MOCK_ONLY',
            domain: '127.0.0.1',
            path: '/',
            expires: -1,
            httpOnly: true,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      }),
      'utf8'
    )

    const workerScript = path.join(coreDir, 'worker', 'runner.cjs')
    const child = fork(workerScript, [], {
      env: { ...process.env, GRABBER_CORE_DIR: coreDir },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    })

    const receivedEvents = []
    const waitFor = (pred, timeoutMs = 15000) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('worker smoke timeout')), timeoutMs)
        const onMsg = (m) => {
          if (m && m.type === 'event') receivedEvents.push(m.event)
          if (pred(m)) {
            clearTimeout(t)
            child.off('message', onMsg)
            resolve(m)
          }
        }
        child.on('message', onMsg)
      })

    try {
      await waitFor((m) => m && m.type === 'ready')

      const pRefresh = waitFor((m) => m && m.type === 'response' && m.requestId === 'smoke-refresh')
      child.send({
        command: 'refreshTabs',
        requestId: 'smoke-refresh',
        runId: 'smoke_1',
        dataDir: tmpData,
        accountScope: 'smoke_acct',
        storageDir: scopeDir,
        cfg: {
          base,
          indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
          gnmkdm: 'N253512',
          dryRun: true,
          checkSeat: true,
          targets: [{ id: 'rule_1', kch: '660001', kw: '打包冒烟示例课' }],
        },
        allowLogin: false,
        queryCounts: true,
      })
      const refreshRes = await pRefresh
      if (!refreshRes.ok || !refreshRes.result?.ok || refreshRes.result.tabs?.length !== 1) {
        fail(`打包核心 refreshTabs 冒烟失败: ${JSON.stringify(refreshRes)}`)
      }

      const pStart = waitFor((m) => m && m.type === 'response' && m.requestId === 'smoke-start')
      const pTargetHit = waitFor(
        (m) => m && m.type === 'event' && m.event?.type === 'target_status' && m.event?.status === 'waiting',
        15000
      )
      child.send({
        command: 'start',
        requestId: 'smoke-start',
        runId: 'smoke_2',
        dataDir: tmpData,
        accountScope: 'smoke_acct',
        storageDir: scopeDir,
        cfg: {
          base,
          indexPath: '/xsxk/zzxkyzb_cxZzxkYzbIndex.html',
          gnmkdm: 'N253512',
          dryRun: true,
          checkSeat: true,
          intervalSec: 5,
          targets: [{ id: 'rule_1', kch: '660001', kw: '打包冒烟示例课' }],
        },
      })
      await pStart
      await pTargetHit

      const pStop = waitFor((m) => m && m.type === 'response' && m.requestId === 'smoke-stop')
      child.send({ command: 'stop', requestId: 'smoke-stop', runId: 'smoke_2', reason: '冒烟停止' })
      const stopRes = await pStop
      if (!stopRes.ok) fail(`打包核心 stop 失败: ${JSON.stringify(stopRes)}`)
      if (JSON.stringify(receivedEvents).includes('SMOKE_DO_NOT_LEAK')) {
        fail('打包冒烟事件泄露了提交凭据')
      }
      pass('打包核心离线冒烟通过（中文空格路径数据目录 + 虚构服务 refreshTabs / 模拟运行 / 停止 / 零凭据泄露）')
    } finally {
      child.kill()
    }
  } finally {
    if (mockServer) mockServer.close()
    try { fs.rmSync(tmpData, { recursive: true, force: true }) } catch {}
  }
}

export async function main() {
  if (!fs.existsSync(releaseDir)) {
    fail(`未找到构建输出目录: ${releaseDir}，请先执行 npm run build:win`)
  }
  if (!fs.existsSync(unpackedDir)) {
    fail(`未找到 win-unpacked 目录: ${unpackedDir}`)
  }

  const setupName = `Grabber_for_NWUers-Windows-x64-${version}-Setup.exe`
  const portableName = `Grabber_for_NWUers-Windows-x64-${version}-Portable.exe`
  const setupPath = path.join(releaseDir, setupName)
  const portablePath = path.join(releaseDir, portableName)
  const zipName = `Grabber_for_NWUers-Windows-x64-${version}-Green.zip`
  const zipPath = path.join(releaseDir, zipName)

  if (!fs.existsSync(setupPath)) fail(`缺少 NSIS 安装版产物: ${setupPath}`)
  if (!fs.existsSync(portablePath)) fail(`缺少 Portable 免安装版产物: ${portablePath}`)
  if (setupName === portableName) fail('安装版与免安装版文件名相同')
  if (!fs.existsSync(zipPath)) fail(`缺少绿色版产物: ${zipPath}`)
  pass(`发现三种产物：${setupName}、${portableName} 与 ${zipName}`)

  // 校验核心目录与双份许可
  const resDir = path.join(unpackedDir, 'resources')
  const coreDir = path.join(resDir, 'core')
  const licensesDir = path.join(resDir, 'licenses')
  const asarPath = path.join(resDir, 'app.asar')

  const requiredCoreFiles = [
    'grab.js',
    'package.json',
    'worker/runner.cjs',
    'lib/conflict.js',
    'lib/discovery.js',
    'lib/match.js',
    'lib/notify.js',
    'lib/params.js',
    'lib/schedule.js',
    'node_modules/playwright/package.json',
    'node_modules/playwright-core/package.json',
  ]
  for (const rel of requiredCoreFiles) {
    if (!fs.existsSync(path.join(coreDir, rel))) {
      fail(`resources/core 缺少必要文件: ${rel}`)
    }
  }
  const corePkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8'))
  if (corePkg.type !== 'commonjs') {
    fail(`resources/core/package.json 必须声明 "type": "commonjs"，当前为 ${corePkg.type}`)
  }
  pass('resources/core 白名单文件与 CommonJS 边界校验通过')

  for (const lic of ['LICENSE-UPSTREAM-MIT.txt', 'LICENSE-TEMPLATE-MIT.txt']) {
    const p = path.join(licensesDir, lic)
    if (!fs.existsSync(p) || fs.statSync(p).size < 200) {
      fail(`resources/licenses 缺少或异常: ${lic}`)
    }
  }
  pass('双份 MIT 许可（原项目 + 桌面模板）已独立打包')

  // 扫描 unpacked 目录与 app.asar，拒绝敏感/开发文件
  const unpackedFiles = walkFiles(unpackedDir).map((f) => f.rel)
  checkForbiddenList(unpackedFiles, 'win-unpacked 外部资源')
  const zipEntries = JSON.parse(execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      $zip = [System.IO.Compression.ZipFile]::OpenRead($env:GRABBER_ZIP)
      $sha = [System.Security.Cryptography.SHA256]::Create()
      try {
        $zip.Entries | Where-Object { $_.Name } | ForEach-Object {
          $stream = $_.Open()
          try {
            [PSCustomObject]@{ path = $_.FullName; hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
          } finally { $stream.Dispose() }
        } | ConvertTo-Json -Compress
      } finally { $sha.Dispose(); $zip.Dispose() }
    `,
  ], { encoding: 'utf8', env: { ...process.env, GRABBER_ZIP: zipPath } }))
  const expected = new Set(unpackedFiles)
  expected.delete('resources/elevate.exe')
  for (const entry of zipEntries) {
    if (!expected.delete(entry.path) || entry.hash !== sha256File(path.join(unpackedDir, entry.path))) {
      fail(`绿色版文件与 win-unpacked 不一致: ${entry.path}`)
    }
  }
  if (expected.size) fail(`绿色版缺少文件: ${[...expected].join(', ')}`)
  pass(`绿色版 ${zipEntries.length} 个文件与 win-unpacked 逐一匹配`)

  if (!fs.existsSync(asarPath)) fail(`缺少 app.asar: ${asarPath}`)
  const asarFiles = readAsarPaths(asarPath)
  checkForbiddenList(asarFiles, 'app.asar 内部清单')
  if (!asarFiles.includes('dist/index.html') || !asarFiles.includes('dist-electron/preload/index.cjs')) {
    fail('app.asar 缺少 dist/index.html 或 dist-electron/preload/index.cjs')
  }
  pass(`app.asar 结构核验通过（共 ${asarFiles.length} 个文件）`)

  // 打包核心冒烟测试
  await smokeTestPackagedCore(coreDir)

  // 输出产物清单与签名状态（严格区分有效签名、确认未签名、核验失败、无效签名）
  console.log('\n=== 构建产物清单 ===')
  const sigIssues = []
  let unsignedCount = 0
  const sums = []
  for (const item of [
    { label: '绿色版 ZIP（检查包内主程序签名）', name: zipName, file: zipPath, executable: path.join(unpackedDir, 'Grabber_for_NWUers.exe') },
    { label: 'NSIS 安装版', name: setupName, file: setupPath },
    { label: 'Portable 免安装版', name: portableName, file: portablePath },
  ]) {
    const sizeBytes = fs.statSync(item.file).size
    const sizeMB = (sizeBytes / (1024 * 1024)).toFixed(2)
    const hash = sha256File(item.file)
    sums.push(`${hash}  ${item.name}`)
    const sig = checkAuthenticode(item.executable ?? item.file)
    console.log(`- ${item.label}: ${item.name}`)
    console.log(`  大小: ${sizeBytes} bytes (${sizeMB} MB)`)
    console.log(`  SHA-256: ${hash}`)
    console.log(`  签名状态: ${sig.label}`)
    if (sig.detail) {
      console.log(`  签名详情: ${sig.detail}`)
    }
    if (sig.category === 'not_signed') {
      unsignedCount++
    } else if (!sig.acceptable) {
      sigIssues.push(`${item.name}: ${sig.label}${sig.detail ? ' - ' + sig.detail : ''}`)
    }
  }
  console.log(`- 测试环境: ${os.type()} ${os.release()} (${os.arch()}) | Node ${process.version}`)

  if (sigIssues.length > 0) {
    fail(`签名核验未完成或存在无效签名（禁止判定通过）：\n  - ${sigIssues.join('\n  - ')}`)
  }
  fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
  pass(`三种产物核验通过，未签名的可执行文件共 ${unsignedCount} 个，已生成 SHA256SUMS.txt`)
}

const isMainModule = Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename)
if (isMainModule) {
  main().catch((err) => {
    fail(err && err.stack ? err.stack : String(err))
  })
}
