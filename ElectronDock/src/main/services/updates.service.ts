import { app, BrowserWindow } from 'electron'
import { spawn } from 'child_process'
import { createWriteStream, statSync, promises as fsp } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pipeline } from 'stream/promises'
import { Readable } from 'stream'
import Store from 'electron-store'
import { helperSpoolUsable, SPOOL_UPDATE_DEB } from './helper-spool'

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

/**
 * Trust anchor for update signatures, owned by root. The root helper installs
 * a package only when its detached signature verifies against this keyring,
 * and refuses everything while the keyring is missing. So the app offers a
 * release only when it carries a signature, and offers nothing at all on a
 * kiosk without a keyring. The app itself never verifies anything: the helper
 * is the enforcement point, and this process runs as the unprivileged kiosk
 * user.
 */
const KEYRING_PATH = '/etc/calendardock/update-keyring.gpg'

/** Shown in Settings, Updates on a kiosk that has no update keyring. */
const NO_KEYRING_REASON =
  'Updates are off on this kiosk: no update keyring is installed ' +
  `(${KEYRING_PATH}), so a downloaded build could not be verified. ` +
  'Install the keyring as described under "Signed updates" in KIOSK_SETUP.md, then check again.'

/** A detached signature is tiny; a huge one is not ours. */
const MAX_SIGNATURE_BYTES = 64 * 1024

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
  /**
   * Why nothing is offered: not a kiosk (other platform, dev mode), no update
   * keyring installed, or the newest build is published without a signature.
   */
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
 * True when a download URL points at this project's own release downloads
 * over https. Shared by every kind of asset we accept; the name rules are
 * separate and specific to each kind.
 */
function isOwnReleaseUrl(downloadUrl: string): boolean {
  let url: URL
  try {
    url = new URL(downloadUrl)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.host === 'github.com' &&
    url.pathname.startsWith(ASSET_PATH_PREFIX)
  )
}

/**
 * An asset is only usable if it is a plainly-named .deb served from this
 * project's own release downloads over https.
 */
function isOwnDebAsset(asset: ReleaseAsset): boolean {
  return ASSET_NAME_RE.test(asset.name) && isOwnReleaseUrl(asset.browser_download_url)
}

/**
 * The detached signature for a package asset named N is published on the same
 * release as exactly "N.sig" (binary) or "N.asc" (armored). Anything else,
 * or an asset served from elsewhere, is ignored.
 */
function pickSignatureAsset(release: Release, debAsset: ReleaseAsset): ReleaseAsset | null {
  const wanted = [`${debAsset.name}.sig`, `${debAsset.name}.asc`]
  return (
    release.assets?.find(
      (a) => wanted.includes(a.name) && isOwnReleaseUrl(a.browser_download_url)
    ) ?? null
  )
}

/**
 * Mirrors the root helper's own test (a regular, non-empty file). Without a
 * keyring the helper refuses every package, so nothing may be offered: the
 * scheduled updater would otherwise retry a failing install every night.
 */
function keyringInstalled(): boolean {
  try {
    const st = statSync(KEYRING_PATH)
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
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

/** Every usable release, newest build first. */
async function fetchReleaseCandidates(): Promise<Release[]> {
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
  return candidates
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
  onProgress: (pct: number) => void,
  maxBytes: number = MAX_DOWNLOAD_BYTES
): Promise<void> {
  const res = await fetch(url, { redirect: 'follow' })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status})`)
  }
  if (!isAllowedDownloadHost(res.url)) {
    throw new Error(`Download redirected to an unexpected location: ${res.url}`)
  }
  const total = Number(res.headers.get('content-length') ?? 0)
  if (total > maxBytes) {
    throw new Error(`Download too large (${total} bytes).`)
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
        if (received > maxBytes) {
          throw new Error(`Download exceeded ${maxBytes} bytes; aborting.`)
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
  signature: ReleaseAsset | null
}> {
  // No keyring: the helper would refuse whatever we downloaded, so don't look
  // for a release at all and say why instead.
  if (!keyringInstalled()) {
    return {
      result: {
        currentVersion,
        latestVersion: null,
        hasUpdate: false,
        debUrl: null,
        publishedAt: null,
        unavailableReason: NO_KEYRING_REASON,
      },
      asset: null,
      signature: null,
    }
  }

  const candidates = await fetchReleaseCandidates()
  const newest = candidates[0]

  // Only a signed release can actually be installed, so walk down to the
  // highest build that carries a signature. A newer unsigned build must not
  // hide a signed one that is still newer than what's running.
  const signed = candidates.find((r) => {
    const deb = pickDebAsset(r)
    return !!deb && !!pickSignatureAsset(r, deb)
  })
  const newestIsUnsigned = signed !== newest
  const release = signed ?? newest

  const latestVersion = stripV(release.tag_name)
  const asset = pickDebAsset(release)
  const signature = asset ? pickSignatureAsset(release, asset) : null

  // Never move to a lower build than the one running. When the running
  // version carries no build number (dev or hand-built), fall back to simply
  // offering the newest published build.
  const currentBuild = buildNumber(currentVersion)
  const latestBuild = buildNumber(release.tag_name)
  const isNewer =
    currentBuild === null
      ? latestVersion !== currentVersion
      : latestBuild !== null && latestBuild > currentBuild

  const hasUpdate = !!asset && isNewer && !!signature

  const result: CheckResult = {
    currentVersion,
    latestVersion,
    hasUpdate,
    debUrl: asset?.browser_download_url ?? null,
    publishedAt: release.published_at ?? null,
  }
  if (!hasUpdate && newestIsUnsigned) {
    const newestBuild = buildNumber(newest.tag_name)
    result.unavailableReason = `Build ${newestBuild ?? stripV(newest.tag_name)} is published but not signed yet.`
  }

  return { result, asset, signature }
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

    const { result, asset, signature } = await resolveUpdate(app.getVersion())
    if (!result.hasUpdate || !result.debUrl || !asset || !signature) {
      throw new Error(result.unavailableReason ?? 'No update available.')
    }

    // The sudoers rule names the package path in full (sudo-rs rejects
    // wildcards), so on a kiosk bootstrapped with the spool the download goes
    // to its fixed name there. The spool is private to the kiosk user (0700).
    // Stale copies from an earlier failed run are removed first, because the
    // download refuses to overwrite an existing file. Only the two files are
    // ever removed, never the spool directory itself.
    //
    // A kiosk without the spool still has the older rule allowing any .deb
    // under /tmp: download into a fresh private directory (mkdtemp is 0700)
    // directly under /tmp, exactly as before.
    let debPath: string
    let cleanup: () => Promise<void>
    if (await helperSpoolUsable()) {
      debPath = SPOOL_UPDATE_DEB
      cleanup = async (): Promise<void> => {
        await fsp.rm(debPath, { force: true }).catch(() => { /* ignore */ })
        await fsp.rm(`${debPath}.sig`, { force: true }).catch(() => { /* ignore */ })
      }
      await cleanup()
    } else {
      const workDir = await fsp.mkdtemp(join(tmpdir(), 'calendardock-update-'))
      debPath = join(workDir, 'update.deb')
      cleanup = async (): Promise<void> => {
        try { await fsp.rm(workDir, { recursive: true, force: true }) } catch { /* ignore */ }
      }
    }

    try {
      emitProgress({ phase: 'downloading', percent: 0 })
      await downloadFile(
        result.debUrl,
        debPath,
        typeof asset.size === 'number' && asset.size > 0 ? asset.size : null,
        (pct) => emitProgress({ phase: 'downloading', percent: pct })
      )

      // The detached signature goes next to the package under the name the
      // root helper looks for. It's a few hundred bytes, so it reports no
      // progress of its own. The app doesn't check it: the helper does, as
      // root, against a keyring this process can't write.
      await downloadFile(
        signature.browser_download_url,
        `${debPath}.sig`,
        typeof signature.size === 'number' && signature.size > 0 ? signature.size : null,
        () => { /* no progress events for the signature */ },
        MAX_SIGNATURE_BYTES
      )

      emitProgress({ phase: 'installing' })
      await runHelper(debPath)
    } catch (err) {
      await cleanup()
      const message = err instanceof Error ? err.message : String(err)
      emitProgress({ phase: 'error', message })
      throw err
    }

    // The helper removes the .deb and .sig itself; clear whatever is left (the
    // now-empty /tmp directory, or nothing in the spool).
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
