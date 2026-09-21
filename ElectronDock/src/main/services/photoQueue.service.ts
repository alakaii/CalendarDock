/**
 * Rolling photo cache queue manager.
 *
 * Maintains a 500-photo disk cache from Dropbox. As the slideshow advances,
 * it tracks a "viewed" count and evicts + refills in 250-photo batches.
 * Downloads are paused while the user is actively using the app (mode === 'app')
 * so the UI stays snappy. A fresh index is fetched from Dropbox each dawn (06:05).
 */

import { join } from 'path'
import { app } from 'electron'
import type { BrowserWindow } from 'electron'
import { unlink, readdir, stat, mkdir, readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { settingsService } from './settings.service'
import { photosService } from './photos.service'
import { dropboxService, cacheNameForPath } from './dropbox.service'
import { icloudService } from './icloud.service'

// ── Config ────────────────────────────────────────────────────────────────────

const DAWN_HOUR = 6           // hour of daily index refresh (06:05)
const SUPPORTED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.heic', '.heif'])

function getCacheDir(): string {
  return join(app.getPath('userData'), 'dropbox-cache')
}

/** Total photos to keep on disk — driven by the "Photos to sync" slider. */
function cacheSize(): number {
  const n = settingsService.getAll().dropboxPhotoCount
  return Math.max(1, Number.isFinite(n) ? n : 200)
}

/**
 * Evict / download / advance-trigger batch size, scaled to the cache size
 * so a 50-photo cache doesn't sit unchanged for 250 advances. Half the
 * cache (rounded up) — same proportion as the original 250/500 constants.
 */
function batchSize(): number {
  return Math.max(1, Math.ceil(cacheSize() / 2))
}

// ── Interrupted-fill guard ────────────────────────────────────────────────────
// A fill empties the cache dir before downloading, and only records
// dropboxLastSync once the whole thing succeeds. A process that dies mid-fill
// therefore repeats the same fill on every start. The marker below counts
// fills that began but never finished; after MAX_FILL_ATTEMPTS inside
// FILL_BACKOFF_HOURS the automatic fill stands down until the next scheduled
// dawn refresh or a manual "Sync Now". It lives beside the cache dir, never
// inside it, because the fill empties the cache dir.

const MAX_FILL_ATTEMPTS  = 3
const FILL_BACKOFF_HOURS = 6

type FillMarker = { startedAt: number; attempts: number }

function markerPath(): string {
  return join(app.getPath('userData'), 'dropbox-fill-attempts.json')
}

/** Missing, unreadable or malformed markers all read as "no attempt recorded". */
async function readFillMarker(): Promise<FillMarker | null> {
  try {
    const parsed = JSON.parse(await readFile(markerPath(), 'utf8')) as Partial<FillMarker>
    if (!Number.isFinite(parsed?.startedAt) || !Number.isFinite(parsed?.attempts)) return null
    return { startedAt: Number(parsed.startedAt), attempts: Number(parsed.attempts) }
  } catch {
    return null
  }
}

async function recordFillAttempt(): Promise<void> {
  const prev   = await readFillMarker()
  const recent = prev !== null && Date.now() - prev.startedAt < FILL_BACKOFF_HOURS * 3_600_000
  const next: FillMarker = { startedAt: Date.now(), attempts: (recent ? prev!.attempts : 0) + 1 }
  await writeFile(markerPath(), JSON.stringify(next)).catch(() => {})
}

async function clearFillMarker(): Promise<void> {
  await unlink(markerPath()).catch(() => {})
}

/**
 * Drop half-written downloads left behind by an interrupted fill. They already
 * fall outside SUPPORTED_EXTS (a name ending `.jpg.part-abc123` has extension
 * `.part-abc123`), so they were never listed; this just reclaims the space.
 */
async function removePartFiles(cacheDir: string): Promise<void> {
  const files = await readdir(cacheDir).catch(() => [] as string[])
  await Promise.all(
    files.filter((f) => f.includes('.part-')).map((f) => unlink(join(cacheDir, f)).catch(() => {}))
  )
}

/** In-place Fisher-Yates shuffle */
function fisherYates(arr: string[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
}

/**
 * De-duplicate a FIFO name list, keeping the LAST occurrence of each name so a
 * re-downloaded (freshest) photo keeps its position at the back of the queue.
 * Order is otherwise preserved.
 */
function dedupeKeepLast(names: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (let i = names.length - 1; i >= 0; i--) {
    if (!seen.has(names[i])) {
      seen.add(names[i])
      out.unshift(names[i])
    }
  }
  return out
}

// ── Module state ──────────────────────────────────────────────────────────────

let mainWin: BrowserWindow | null = null
let shuffledQueue: string[]   = []  // all Dropbox photo paths, shuffled
let queuePointer              = 0   // next index in shuffledQueue to download
let downloadedFiles: string[] = []  // FIFO filenames on disk (oldest evicted first)
let advanceCount              = 0   // slides shown since last top-up
let isPaused                  = false  // true while user is actively using the app
let topUpPending              = false
let isWorking                 = false
let dawnTimer: ReturnType<typeof setTimeout> | null = null

function emit(pct: number, status: string): void {
  mainWin?.webContents.send('dropbox:progress', { pct, status })
}

/**
 * Push the canonical disk-state into photosService so the renderer's photo list
 * stays correct independent of chokidar watcher health. Called after every bulk
 * disk operation (initial fill, dawn refresh, top-up).
 */
function syncPhotos(): void {
  if (mainWin) photosService.setList(downloadedFiles, mainWin)
}

/**
 * Drop tracked names whose file no longer exists on disk, and collapse any
 * duplicate entries. Self-heals historical drift (e.g. a name unlinked while a
 * phantom second entry lived on) so the renderer never lists a dead file.
 */
function reconcileTracker(cacheDir: string): void {
  const before  = downloadedFiles.length
  const present = downloadedFiles.filter((f) => existsSync(join(cacheDir, f)))
  downloadedFiles = dedupeKeepLast(present)
  const dropped = before - downloadedFiles.length
  if (dropped > 0) console.log(`[photoQueue] reconciled ${dropped} stale entries`)
}

// ── Service ───────────────────────────────────────────────────────────────────

export const photoQueueService = {

  // ── Startup ─────────────────────────────────────────────────────────────────

  async initialize(win: BrowserWindow): Promise<void> {
    mainWin = win
    const settings = settingsService.getAll()

    if (!settings.dropboxEnabled || settings.dropboxFolderPaths.length === 0) {
      // Local folder mode — just start the chokidar watcher
      if (settings.photoFolderPath) {
        photosService.startWatcher(settings.photoFolderPath, win)
      }
      return
    }

    const cacheDir = getCacheDir()
    // Point the photo watcher at the Dropbox cache dir
    settingsService.setPhotoFolder(cacheDir)
    photosService.startWatcher(cacheDir, win)

    const hoursSince  = (Date.now() - (settings.dropboxLastSync ?? 0)) / 3_600_000
    const cacheExists = existsSync(cacheDir)

    if (!cacheExists || hoursSince > 23) {
      const marker  = await readFillMarker()
      const stalled = marker !== null &&
        marker.attempts >= MAX_FILL_ATTEMPTS &&
        Date.now() - marker.startedAt < FILL_BACKOFF_HOURS * 3_600_000
      if (stalled) {
        console.log(
          `[photoQueue] ${marker!.attempts} fills started without finishing, automatic sync paused ` +
          'until the next scheduled sync or a manual "Sync Now"'
        )
        await this._loadExistingCache(cacheDir)
      } else {
        console.log('[photoQueue] Stale / missing cache — running initial fill')
        this._doInitialFill(true).catch(console.error)
      }
    } else {
      console.log('[photoQueue] Cache is fresh — loading existing files')
      await this._loadExistingCache(cacheDir)
    }

    this._scheduleDawn()
  },

  /** Populate downloadedFiles from whatever is already on disk. */
  async _loadExistingCache(cacheDir: string): Promise<void> {
    try {
      const files      = await readdir(cacheDir)
      const photoFiles = files.filter((f) =>
        SUPPORTED_EXTS.has(f.slice(f.lastIndexOf('.')).toLowerCase())
      )

      // Sort by mtime so FIFO eviction order matches actual download order
      const withStats = await Promise.all(
        photoFiles.map(async (f) => {
          const s = await stat(join(cacheDir, f)).catch(() => null)
          return { name: f, mtime: s?.mtimeMs ?? 0 }
        })
      )
      withStats.sort((a, b) => a.mtime - b.mtime)
      downloadedFiles = withStats.map((f) => f.name)
      console.log(`[photoQueue] Loaded ${downloadedFiles.length} files from existing cache`)
    } catch {
      downloadedFiles = []
    }
    syncPhotos()
  },

  // ── Initial fill (also called by "Sync Now") ─────────────────────────────────

  /** `auto` marks the unattended start-up fill; a user-triggered sync clears the backoff. */
  async _doInitialFill(auto = false): Promise<{ ok: boolean; indexed: number; cached: number; error: string }> {
    if (isWorking) {
      return { ok: false, indexed: 0, cached: downloadedFiles.length, error: 'Sync already in progress' }
    }
    isWorking = true
    const cacheDir = getCacheDir()
    let indexed = 0

    try {
      if (!auto) await clearFillMarker()
      await recordFillAttempt()
      emit(0, 'Fetching photo index from Dropbox…')
      const settings  = settingsService.getAll()
      const allPhotos = await dropboxService.listAllPhotosMulti(settings.dropboxFolderPaths)
      indexed = allPhotos.length
      if (allPhotos.length === 0) throw new Error('No photos found in the configured Dropbox folders.')

      shuffledQueue   = [...allPhotos]
      fisherYates(shuffledQueue)
      queuePointer    = 0
      downloadedFiles = []
      advanceCount    = 0

      emit(5, `Found ${allPhotos.length} photos — clearing old cache…`)
      // Empty the cache dir in place rather than rm-rf'ing it. Removing the
      // directory destroys the chokidar inotify watch on Linux; recreating
      // the path doesn't restore it, leaving the renderer with an empty list
      // even after downloads succeed.
      await mkdir(cacheDir, { recursive: true })
      const oldFiles = await readdir(cacheDir).catch(() => [] as string[])
      await Promise.all(oldFiles.map((f) => unlink(join(cacheDir, f)).catch(() => {})))

      const toDownload = shuffledQueue.slice(0, cacheSize())
      queuePointer     = toDownload.length

      await dropboxService.downloadBatch(toDownload, cacheDir, (done, total) => {
        emit(5 + Math.round((done / total) * 90), `Downloaded ${done} / ${total}`)
      })

      // Reload actual filenames from disk (some may have failed to download)
      await this._loadExistingCache(cacheDir)
      settingsService.setDropboxLastSync(Date.now())
      await clearFillMarker()
      emit(100, `Done — ${downloadedFiles.length} photos loaded`)
      console.log(`[photoQueue] Initial fill complete: ${downloadedFiles.length} photos`)
      return { ok: true, indexed, cached: downloadedFiles.length, error: '' }
    } catch (err) {
      const msg = (err as Error).message || String(err)
      console.error('[photoQueue] Initial fill failed:', err)
      emit(-1, `Failed: ${msg}`)
      return { ok: false, indexed, cached: downloadedFiles.length, error: msg }
    } finally {
      isWorking = false
    }
  },

  // ── Slideshow advance signal ──────────────────────────────────────────────────

  advance(): void {
    advanceCount++
    if (advanceCount >= batchSize() && !isWorking) {
      if (isPaused) {
        topUpPending = true
      } else {
        advanceCount = 0
        this._topUp().catch(console.error)
      }
    }
  },

  // ── Pause / resume ────────────────────────────────────────────────────────────
  // Pause while the user is on the main app (downloads would compete with UI).
  // Resume when in standby / passive / deep-sleep (background time is fine).

  setPaused(paused: boolean): void {
    isPaused = paused
    if (!paused && topUpPending && !isWorking) {
      topUpPending = false
      advanceCount = 0
      this._topUp().catch(console.error)
    }
  },

  // ── Dawn signal (end of deep sleep / daily 06:05 cron) ───────────────────────

  wakeFromDeepSleep(): void {
    console.log('[photoQueue] Dawn signal — refreshing index')
    // Refresh the iCloud Shared Album alongside Dropbox. Independent of the
    // Dropbox source and its isWorking guard — an iCloud-only kiosk still syncs.
    icloudService.syncIfEnabled(mainWin ?? undefined).catch((err) => console.warn('[icloud] dawn sync failed:', err))
    if (isWorking) {
      console.log('[photoQueue] Already working, will retry at next dawn')
      return
    }
    this._dawnRefresh().catch(console.error)
  },

  async _dawnRefresh(): Promise<void> {
    if (isWorking) return
    isWorking = true
    const cacheDir = getCacheDir()

    try {
      const settings = settingsService.getAll()
      if (!settings.dropboxEnabled || settings.dropboxFolderPaths.length === 0) {
        isWorking = false
        return
      }

      emit(0, 'Dawn refresh — fetching latest index from Dropbox…')
      await removePartFiles(cacheDir)

      // 1. Evict photos that have been shown since last top-up
      const evictCount = Math.min(advanceCount, downloadedFiles.length)
      const toEvict    = downloadedFiles.splice(0, evictCount)
      advanceCount     = 0
      for (const filename of toEvict) {
        await unlink(join(cacheDir, filename)).catch(() => {})
      }
      emit(10, `Evicted ${toEvict.length} viewed photos`)

      // 2. Fetch a fresh photo index from Dropbox and re-shuffle
      const allPhotos = await dropboxService.listAllPhotosMulti(settings.dropboxFolderPaths)
      shuffledQueue   = [...allPhotos]
      fisherYates(shuffledQueue)
      // Positional skip: only approximate after a full re-shuffle (the first N
      // entries are no longer "what we still have"), so this batch can overlap
      // names we still track. The dedupe-append below makes that harmless.
      queuePointer    = downloadedFiles.length
      emit(20, `Index refreshed — ${allPhotos.length} total photos`)

      // 3. Top up to the configured cache size
      const needed = cacheSize() - downloadedFiles.length
      if (needed > 0 && queuePointer < shuffledQueue.length) {
        const count   = Math.min(needed, shuffledQueue.length - queuePointer)
        const toBatch = shuffledQueue.slice(queuePointer, queuePointer + count)
        queuePointer += toBatch.length

        await dropboxService.downloadBatch(toBatch, cacheDir, (done, total) => {
          emit(20 + Math.round((done / total) * 75), `Downloaded ${done} / ${total}`)
        })

        const newFiles = toBatch
          .map((p) => cacheNameForPath(p))
          .filter((f) => existsSync(join(cacheDir, f)))
        // Dedupe-append: drop any tracked entries this batch re-downloaded
        // before pushing the fresh copies, so a post-shuffle positional
        // overlap can't create duplicate tracker entries.
        const newSet    = new Set(newFiles)
        downloadedFiles = downloadedFiles.filter((f) => !newSet.has(f))
        downloadedFiles.push(...newFiles)
      }

      reconcileTracker(cacheDir)
      settingsService.setDropboxLastSync(Date.now())
      syncPhotos()
      emit(100, `Done — ${downloadedFiles.length} photos in cache`)
      console.log(`[photoQueue] Dawn refresh complete: ${downloadedFiles.length} photos on disk`)
    } catch (err) {
      console.error('[photoQueue] Dawn refresh failed:', err)
      emit(-1, `Dawn refresh failed: ${(err as Error).message}`)
    } finally {
      isWorking = false
    }
  },

  // ── Rolling top-up ────────────────────────────────────────────────────────────

  async _topUp(): Promise<void> {
    if (isWorking) return
    isWorking = true
    const cacheDir = getCacheDir()

    try {
      const settings = settingsService.getAll()
      if (!settings.dropboxEnabled) return

      // 1. Wrap the queue pointer if we've exhausted it — re-shuffle for continued variety
      if (queuePointer >= shuffledQueue.length && shuffledQueue.length > 0) {
        fisherYates(shuffledQueue)
        queuePointer = 0
      }

      // 2. Pick the next batch to download — DON'T evict anything yet.
      //    Previous version evicted before downloading; if Dropbox returned
      //    auth/scope errors, downloadBatch swallowed them per-file (it
      //    "skips silently") and the cache shrunk to zero over time. Now we
      //    only evict in proportion to what we actually managed to download,
      //    so a network/auth outage leaves the cache intact rather than
      //    draining the slideshow.
      const avail   = shuffledQueue.length > 0 ? shuffledQueue.length - queuePointer : 0
      const count   = Math.min(batchSize(), avail)
      const toBatch = shuffledQueue.slice(queuePointer, queuePointer + count)
      if (toBatch.length === 0) {
        console.log('[photoQueue] Top-up: nothing to download (queue empty / Dropbox source missing)')
        return
      }
      queuePointer += toBatch.length

      // 3. Download. Per-file failures are swallowed by downloadBatch.
      await dropboxService.downloadBatch(toBatch, cacheDir, () => {})
      const newFiles = toBatch
        .map((p) => cacheNameForPath(p))
        .filter((f) => existsSync(join(cacheDir, f)))

      if (newFiles.length === 0) {
        console.warn(
          '[photoQueue] Top-up: download landed 0 files — likely Dropbox auth/scope issue. ' +
          'Cache kept intact; will retry on next batch of advances.'
        )
        return
      }

      // 4. Reconcile the tracker against this batch BEFORE evicting anything.
      //    With a Dropbox pool smaller than the cache target the shuffled queue
      //    wraps (see step 1) and this batch can re-download names we're already
      //    tracking. Those files were just refreshed on disk — they are the
      //    FRESHEST, never eviction candidates. Pull any such entries out of the
      //    FIFO now (they get re-appended at the back in step 6), and count only
      //    genuinely-new names toward the eviction budget. Without this, wrap-
      //    around eviction unlinks the very files this batch just downloaded.
      const newSet     = new Set(newFiles)
      const prevSet    = new Set(downloadedFiles)
      const newlyAdded = newFiles.reduce((n, f) => (prevSet.has(f) ? n : n + 1), 0)
      downloadedFiles  = downloadedFiles.filter((f) => !newSet.has(f))

      // 5. Evict up to `newlyAdded` oldest remaining files so the cache stays at
      //    target size — bounded by length so we never under-flow.
      const evictCount = Math.min(newlyAdded, downloadedFiles.length)
      const toEvict    = downloadedFiles.splice(0, evictCount)
      for (const filename of toEvict) {
        await unlink(join(cacheDir, filename)).catch(() => {})
      }

      // 6. Append the freshly-downloaded files at the back (freshest last),
      //    then reconcile so disk + tracker stay consistent and dup-free.
      downloadedFiles.push(...newFiles)
      reconcileTracker(cacheDir)
      console.log(`[photoQueue] Top-up: +${newlyAdded}, -${toEvict.length} → ${downloadedFiles.length} total`)
      syncPhotos()
    } catch (err) {
      console.error('[photoQueue] Top-up failed:', err)
    } finally {
      isWorking = false
    }
  },

  // ── Daily dawn scheduler ──────────────────────────────────────────────────────

  _scheduleDawn(): void {
    if (dawnTimer) clearTimeout(dawnTimer)
    const now  = new Date()
    const dawn = new Date(now)
    // If already past 06:05 today, target tomorrow
    dawn.setDate(dawn.getDate() + (now.getHours() >= DAWN_HOUR ? 1 : 0))
    dawn.setHours(DAWN_HOUR, 5, 0, 0)
    const ms = dawn.getTime() - now.getTime()
    console.log(`[photoQueue] Next dawn refresh in ${Math.round(ms / 60_000)} min`)
    dawnTimer = setTimeout(() => {
      this.wakeFromDeepSleep()
      this._scheduleDawn()
    }, ms)
  },

  /** Stop all timers and reset state (call before reinitializing). */
  stop(): void {
    if (dawnTimer) { clearTimeout(dawnTimer); dawnTimer = null }
  },

  /** Full restart — used when Dropbox config changes at runtime. */
  async restart(win: BrowserWindow): Promise<void> {
    this.stop()
    shuffledQueue   = []
    queuePointer    = 0
    downloadedFiles = []
    advanceCount    = 0
    isPaused        = false
    topUpPending    = false
    isWorking       = false
    await this.initialize(win)
  },
}
