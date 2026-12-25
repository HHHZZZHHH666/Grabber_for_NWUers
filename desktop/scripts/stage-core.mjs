// desktop/scripts/stage-core.mjs — 白名单组装核心 CommonJS 运行时、锁定 Playwright 生产依赖与双份 MIT 许可
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const desktopDir = path.resolve(__dirname, '..')
const rootDir = path.resolve(desktopDir, '..')

const stageDir = path.join(desktopDir, 'stage')
const coreOut = path.join(stageDir, 'core')
const licensesOut = path.join(stageDir, 'licenses')

const CORE_FILES_WHITELIST = [
  'grab.js',
  'lib/conflict.js',
  'lib/discovery.js',
  'lib/match.js',
  'lib/notify.js',
  'lib/params.js',
  'lib/schedule.js',
]

const REQUIRED_NODE_MODULES = ['playwright', 'playwright-core']

function ensureCleanDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
}

function copyFileStrict(src, dst) {
  if (!fs.existsSync(src)) {
    throw new Error(`缺少白名单源文件: ${src}`)
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
}

function copyDirFiltered(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  const entries = fs.readdirSync(src, { withFileTypes: true })
  for (const entry of entries) {
    // 排除任何开发缓存、个人日志、本地浏览器大目录或源码测试目录
    if (
      entry.name === '.local-browsers' ||
      entry.name === '.cache' ||
      entry.name.endsWith('.log') ||
      entry.name === 'config.json' ||
      entry.name === 'state.json' ||
      entry.name === 'templates.json'
    ) {
      continue
    }
    const sPath = path.join(src, entry.name)
    const dPath = path.join(dst, entry.name)
    if (entry.isDirectory()) {
      copyDirFiltered(sPath, dPath)
    } else if (entry.isFile()) {
      fs.copyFileSync(sPath, dPath)
    }
  }
}

function main() {
  ensureCleanDir(stageDir)
  fs.mkdirSync(coreOut, { recursive: true })
  fs.mkdirSync(licensesOut, { recursive: true })

  // 1. 白名单复制核心业务文件（显式排除 self_test.js、config.json、state.json、templates.json、*.log）
  for (const rel of CORE_FILES_WHITELIST) {
    copyFileStrict(path.join(rootDir, rel), path.join(coreOut, rel))
  }

  // 2. 复制受管任务进程入口
  copyFileStrict(
    path.join(desktopDir, 'worker', 'runner.cjs'),
    path.join(coreOut, 'worker', 'runner.cjs')
  )

  // 3. 写入 CommonJS 包边界并锁定根仓 package-lock.json 中的 playwright 版本
  const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  const rootLock = JSON.parse(fs.readFileSync(path.join(rootDir, 'package-lock.json'), 'utf8'))
  const lockedPw = rootLock?.packages?.['node_modules/playwright']?.version || rootPkg.dependencies?.playwright || '^1.45.0'
  const corePkg = {
    name: 'grabber-for-nwuers-core-runtime',
    version: rootPkg.version || '0.1.0',
    private: true,
    type: 'commonjs',
    main: 'grab.js',
    dependencies: {
      playwright: lockedPw,
    },
  }
  fs.writeFileSync(path.join(coreOut, 'package.json'), JSON.stringify(corePkg, null, 2) + '\n', 'utf8')

  // 4. 白名单复制根仓已锁定的 Playwright 生产依赖（不整体复制 node_modules）
  const rootNodeModules = path.join(rootDir, 'node_modules')
  for (const modName of REQUIRED_NODE_MODULES) {
    const srcMod = path.join(rootNodeModules, modName)
    if (!fs.existsSync(srcMod)) {
      throw new Error(`根仓缺少生产依赖 node_modules/${modName}，请先在仓库根目录运行 npm install`)
    }
    copyDirFiltered(srcMod, path.join(coreOut, 'node_modules', modName))
  }

  // 5. 分别保存两份 MIT 许可证
  copyFileStrict(path.join(rootDir, 'LICENSE'), path.join(licensesOut, 'LICENSE-UPSTREAM-MIT.txt'))
  copyFileStrict(
    path.join(desktopDir, 'LICENSE-TEMPLATE-MIT.txt'),
    path.join(licensesOut, 'LICENSE-TEMPLATE-MIT.txt')
  )

  console.log(`[stage-core] 已完成核心运行时白名单组装 -> ${coreOut}`)
  console.log(`[stage-core] Playwright 锁定版本: ${lockedPw}`)
  console.log(`[stage-core] 双份 MIT 许可已就绪 -> ${licensesOut}`)
}

main()
