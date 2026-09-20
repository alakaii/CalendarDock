import { app, BrowserWindow } from 'electron'
import { spawn } from 'child_process'
import { createWriteStream, promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import Store from 'electron-store'

// Single source of truth for the repo the kiosk updates itself from: both the
// API URL and the accepted asset download path are derived from it.
const REPO_SLUG = 'alakaii/CalendarDock'

// Use /releases (not /releases/latest) so prerelease tags like
// "v1.0.0-build.42" — which GitHub auto-marks as pre-releases — are visible.
const RELEASES_API = `https://api.github.com/repos/${REPO_SLUG}/releases?per_page=10`
const HELPER_PATH  = '/usr/local/bin/calendardock-self-update'

/** Assets are only accepted from this project's own release downloads. */
const ASSET_PATH_PREFIX = `/${REPO_SLUG}/releases/download/`
const ASSET_NAME_RE = /^[A-Za-z0-9._+-]+\.deb$/

/** Upper bound on a downloaded package. Our .deb is ~100 MB. */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024

type Schedule = {
  enabled: boolean
  /** 24h "HH:MM" — local time */
  time: string
}

type UpdatesStore = {
  schedule: Schedule
}

type ReleaseAsset = {
  name: string
  browser_download_url: string
  size: number
}

type Release = {
  tag_name: string
  name?: string
  published_at?: string
  assets?: ReleaseAsset[]
}

export type CheckResult = {
  currentVersion: string
  latestVersion:  string | null
  hasUpdate:      boolean
  debUrl:         string | null
  publishedAt:    string | null
  /** Set when releases-not-supported on this platform / dev mode */
  unavailableReason?: string
}

export type InstallProgress =
  | { phase: 'downloading'; percent: number }
  | { phase: 'installing' }
  | { phase: 'restarting' }
  | { phase: 'error'; message: string }

const store = new Store<UpdatesStore>({
  name: 'updates',
  defaults: {
    schedule: { enabled: false, time: '04:00' },
  },
})

let scheduleTimer: NodeJS.Timeout | null = null
let currentWindow: BrowserWindow | null = null

function isKioskRuntime(): boolean {
  return process.platform === 'linux' && app.isPackaged
}

function stripV(tag: string): string {
  return tag.startsWith('v') ? tag.slice(1) : tag
}

/**
 * GitHub's /releases endpoint isn't reliably sorted (we've seen build.10
 * listed after build.7), so taking the first element gives the wrong
 * result. Parse the build number out of a {base}-build.{n} version, with or
 * without the leading "v" — tags carry it, app.getVersion() does not.
 * Returns null when the version carries no build number at all (a dev or
 * hand-built package).
 */
function buildNumber(version: string): number | null {
  const m = /-build\.(\d+)$/.exec(stripV(version))
  return m ? parseInt(m[1], 10) : null
}

/**
 * An asset is only usable if it is a plainly-named .deb served from this
 * project's own release downloads over https.
 */
function isOwnDebAsset(asset: ReleaseAsset): boolean {
  if (!ASSET_NAME_RE.test(asset.name)) return false
  let url: URL
  try {
    url = new URL(asset.browser_download_url)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.host === 'github.com' &&
    url.pathname.startsWith(ASSET_PATH_PREFIX)
  )
}

/** Redirects land on github.com itself or the objects CDN; nowhere else. */
function isAllowedDownloadHost(finalUrl: string): boolean {
  let url: URL
  try {
    url = new URL(finalUrl)
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  return url.hostname === 'github.com' || url.hostname.endsWith('.githubusercontent.com')
}

async function fetchLatestRelease(): Promise<Release> {
  const res = await fetch(RELEASES_API, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'CalendarDock-Updater',
    },
  })
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}: ${await res.text()}`)
  }
  const list = (await res.json()) as Release[]
  // Releases whose tag doesn't carry a build number can't be ordered against
  // the running version, so they're never candidates.
  const candidates = list.filter(
    (r) =>
      !(r as { draft?: boolean }).draft &&
      buildNumber(r.tag_name) !== null &&
      r.assets?.some(isOwnDebAsset)
  )
  if (candidates.length === 0) throw new Error('No published release with a .deb asset found.')
  candidates.sort((a, b) => (buildNumber(b.tag_name) ?? 0) - (buildNumber(a.tag_name) ?? 0))
  return candidates[0]
}

function pickDebAsset(release: Release): ReleaseAsset | null {
  return release.assets?.find(isOwnDebAsset) ?? null
}

/**
 * Stream the asset to destPath. The file is created exclusively so we never
 * append to or overwrite anything already there, and the transfer is capped
 * both by Content-Length and by what actually arrives. When the API told us
 * the asset's size, the bytes written have to match it exactly.
 */
async function downloadFile(
  url: string,
  destPath: string,
  expectedSize: number | null,
  onProgress: (pct: number) => void
): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status})`)
  }
  if (!isAllowedDownloadHost(res.url)) {
    throw new Error(`Download redirected to an unexpected location: ${res.url}`)
  }
  const total = Number(res.headers.get('content-length') ?? 0)
  if (total > MAX_DOWNLOAD_BYTES) {
    throw new Error(`Package too large (${total} bytes).`)
  }
  let received = 0

  const fileStream = createWriteStream(destPath, { flags: 'wx', mode: 0o600 })
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const nodeStream = new Readable({
    async read() {
      try {
        const { value, done } = await reader.read()
        if (done) {
          this.push(null)
          return
        }
        received += value.byteLength
        if (received > MAX_DOWNLOAD_BYTES) {
          throw new Error(`Package exceeded ${MAX_DOWNLOAD_BYTES} bytes; aborting.`)
        }
        if (total > 0) onProgress(Math.min(99, Math.floor((received / total) * 100)))
        this.push(Buffer.from(value))
      } catch (err) {
        this.destroy(err instanceof Error ? err : new Error(String(err)))
      }
    },
  })
  // pipeline destroys both streams (closing the file handle) on any error.
  await pipeline(nodeStream, fileStream)

  if (expectedSize != null && received !== expectedSize) {
    throw new Error(`Package size mismatch: expected ${expectedSize} bytes, got ${received}.`)
  }
  onProgress(100)
}

/**
 * Resolve the newest usable release against the running version. Returns the
 * public check result plus the asset itself, which install() needs for the
 * expected size.
 */
async function resolveUpdate(currentVersion: string): Promise<{
  result: CheckResult
  asset: ReleaseAsset | null
}> {
  const release = await fetchLatestRelease()
  const latestVersion = stripV(release.tag_name)
  const asset = pickDebAsset(release)

  // Never move to a lower build than the one running. When the running
  // version carries no build number (dev or hand-built), fall back to simply
  // offering the newest published build.
  const currentBuild = buildNumber(currentVersion)
  const latestBuild = buildNumber(release.tag_name)
  const isNewer =
    currentBuild === null
      ? latestVersion !== currentVersion
      : latestBuild !== null && latestBuild > currentBuild

  return {
    result: {
      currentVersion,
      latestVersion,
      hasUpdate: !!asset && isNewer,
      debUrl: asset?.browser_download_url ?? null,
      publishedAt: release.published_at ?? null,
    },
    asset,
  }
}

function emitProgress(p: InstallProgress): void {
  currentWindow?.webContents.send('updates:progress', p)
}

function runHelper(debPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('sudo', ['-n', HELPER_PATH, debPath], { stdio: 'pipe' })
    let stderr = ''
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Installer exited ${code}: ${stderr.trim() || '(no stderr)'}`))
    })
  })
}

function nextScheduledFireTime(time: string): number {
  const [hh, mm] = time.split(':').map((n) => parseInt(n, 10))
  if (Number.isNaN(hh) || Number.isNaN(mm)) return Date.now() + 24 * 3600 * 1000
  const now  = new Date()
  const fire = new Date()
  fire.setHours(hh, mm, 0, 0)
  if (fire.getTime() <= now.getTime()) fire.setDate(fire.getDate() + 1)
  return fire.getTime()
}

function clearSchedule(): void {
  if (scheduleTimer) {
    clearTimeout(scheduleTimer)
    scheduleTimer = null
  }
}

function armSchedule(): void {
  clearSchedule()
  const sched = store.get('schedule')
  if (!sched.enabled) return

  const delay = nextScheduledFireTime(sched.time) - Date.now()
  scheduleTimer = setTimeout(async () => {
    try {
      const result = await updatesService.check()
      if (result.hasUpdate && result.debUrl) {
        await updatesService.install()
        return
      }
    } catch (err) {
      console.warn('[updates] scheduled check failed:', err)
    }
    armSchedule()
  }, delay)
}

export const updatesService = {
  init(win: BrowserWindow): void {
    currentWindow = win
    armSchedule()
  },

  async check(): Promise<CheckResult> {
    const currentVersion = app.getVersion()

    if (!isKioskRuntime()) {
      return {
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        debUrl: null,
        publishedAt: null,
        unavailableReason: 'Auto-update only runs on the installed kiosk (Linux).',
      }
    }

    return (await resolveUpdate(currentVersion)).result
  },

  async install(): Promise<void> {
    if (!isKioskRuntime()) {
      throw new Error('Updates only run on the installed kiosk (Linux).')
    }

    const { result, asset } = await resolveUpdate(app.getVersion())
    if (!result.hasUpdate || !result.debUrl || !asset) {
      throw new Error('No update available.')
    }

    // Download into a fresh private directory (mkdtemp is 0700) rather than a
    // fixed, predictable filename. The path still lives directly under /tmp,
    // which is what the root helper and its sudoers rule accept.
    const workDir = await fsp.mkdtemp(join(tmpdir(), 'calendardock-update-'))
    const debPath = join(workDir, 'update.deb')
    const cleanup = async (): Promise<void> => {
      try { await fsp.rm(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }

    try {
      emitProgress({ phase: 'downloading', percent: 0 })
      await downloadFile(
        result.debUrl,
        debPath,
        typeof asset.size === 'number' && asset.size > 0 ? asset.size : null,
        (pct) => emitProgress({ phase: 'downloading', percent: pct })
      )

      emitProgress({ phase: 'installing' })
      await runHelper(debPath)
    } catch (err) {
      await cleanup()
      const message = err instanceof Error ? err.message : String(err)
      emitProgress({ phase: 'error', message })
      throw err
    }

    // The helper removes the .deb itself; clear the now-empty directory.
    await cleanup()

    emitProgress({ phase: 'restarting' })
    // The helper restarts the systemd service, which will replace our process shortly.
  },

  getSchedule(): Schedule {
    return store.get('schedule')
  },

  setSchedule(schedule: Schedule): Schedule {
    const cleaned: Schedule = {
      enabled: !!schedule.enabled,
      time: /^\d{2}:\d{2}$/.test(schedule.time) ? schedule.time : '04:00',
    }
    store.set('schedule', cleaned)
    armSchedule()
    return cleaned
  },
}
