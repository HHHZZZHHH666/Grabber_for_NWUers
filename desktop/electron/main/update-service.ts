import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const REPOSITORY = 'HHHZZZHHH666/Grabber_for_NWUers'
const API_URL = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=10`
const SETUP_NAME = /^Grabber_for_NWUers-Windows-x64-(\d+\.\d+\.\d+)-Setup\.exe$/
const MANIFEST_NAME = 'SHA256SUMS.txt'

export interface UpdateInfo {
  available: boolean
  currentVersion: string
  version?: string
  releaseUrl?: string
  publishedAt?: string
  assetName?: string
}

interface ReleaseAsset { name: string; browser_download_url: string; size: number }
interface Release { tag_name: string; html_url: string; published_at: string; draft: boolean; assets: ReleaseAsset[] }

function versionParts(value: string): number[] {
  const match = String(value).replace(/^v/i, '').match(/^\d+\.\d+\.\d+/)
  return match ? match[0].split('.').map(Number) : [0, 0, 0]
}

export function compareVersions(left: string, right: string): number {
  const a = versionParts(left)
  const b = versionParts(right)
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1
  }
  return 0
}

async function request(url: string): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Grabber_for_NWUers' },
    })
  } finally {
    clearTimeout(timer)
  }
}

async function getReleases(): Promise<Release[]> {
  const response = await request(API_URL)
  if (!response.ok) throw new Error(`GitHub 返回 HTTP ${response.status}`)
  const body = await response.json()
  if (!Array.isArray(body)) throw new Error('GitHub Release 数据格式无效')
  return body.filter((item): item is Release =>
    item && typeof item.tag_name === 'string' && !item.draft && Array.isArray(item.assets)
  )
}

export async function checkForUpdate(currentVersion: string): Promise<UpdateInfo> {
  const releases = await getReleases()
  const release = releases
    .filter(item => compareVersions(item.tag_name, currentVersion) > 0)
    .sort((left, right) => compareVersions(right.tag_name, left.tag_name))[0]
  if (!release) return { available: false, currentVersion }
  const asset = release.assets.find(item => SETUP_NAME.test(item.name))
  return {
    available: true,
    currentVersion,
    version: release.tag_name.replace(/^v/i, ''),
    releaseUrl: release.html_url,
    publishedAt: release.published_at,
    assetName: asset?.name,
  }
}

function parseManifest(text: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Fa-f0-9]{64})\s+\*?(.+)$/)
    if (match) result.set(path.basename(match[2]), match[1].toUpperCase())
  }
  return result
}

async function download(url: string, target: string): Promise<void> {
  const response = await request(url)
  if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}`)
  const stream = fs.createWriteStream(target, { flags: 'wx' })
  try {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      if (!stream.write(Buffer.from(chunk))) await new Promise<void>(resolve => stream.once('drain', resolve))
    }
  } finally {
    await new Promise<void>((resolve, reject) => stream.end((error?: Error | null) => error ? reject(error) : resolve()))
  }
}

export async function downloadVerifiedSetup(currentVersion: string) {
  const releases = await getReleases()
  const release = releases
    .filter(item => compareVersions(item.tag_name, currentVersion) > 0)
    .sort((left, right) => compareVersions(right.tag_name, left.tag_name))[0]
  if (!release) throw new Error('当前已经是最新版本')
  const setup = release.assets.find(item => SETUP_NAME.test(item.name))
  const manifestAsset = release.assets.find(item => item.name === MANIFEST_NAME)
  if (!setup || !manifestAsset) throw new Error('新版缺少安装包或 SHA256SUMS.txt')
  const assets = [setup, manifestAsset]
  if (assets.some(asset => !asset.browser_download_url.startsWith('https://github.com/') ||
    !asset.browser_download_url.includes('/releases/download/'))) {
    throw new Error('更新下载地址不是 GitHub Release')
  }
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'Grabber-update-'))
  const manifestPath = path.join(dir, MANIFEST_NAME)
  const setupPath = path.join(dir, setup.name)
  try {
    await download(manifestAsset.browser_download_url, manifestPath)
    const expected = parseManifest(await fs.promises.readFile(manifestPath, 'utf8')).get(setup.name)
    if (!expected) throw new Error('SHA256SUMS.txt 缺少安装包摘要')
    await download(setup.browser_download_url, setupPath)
    const actual = crypto.createHash('sha256').update(await fs.promises.readFile(setupPath)).digest('hex').toUpperCase()
    if (actual !== expected) throw new Error('安装包 SHA-256 校验失败')
    return { version: release.tag_name.replace(/^v/i, ''), filePath: setupPath, releaseUrl: release.html_url }
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}
