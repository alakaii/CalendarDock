import { useState, useEffect, useRef } from 'react'
import { useSettingsStore } from '../../../store/settings.slice'
import { TouchButton } from '../../shared/TouchButton'
import { usePhotoSyncStore, usePhotoSyncBootstrap, refreshIcloudStatus } from './usePhotoSync'

export default function PhotoSourcesSettings() {
  const photoFolderPath      = useSettingsStore((s) => s.photoFolderPath)
  const loadSettings         = useSettingsStore((s) => s.loadFromMain)

  // Dropbox state
  const dropboxEnabled       = useSettingsStore((s) => s.dropboxEnabled)
  const dropboxAccountEmail  = useSettingsStore((s) => s.dropboxAccountEmail)
  const dropboxFolderPaths   = useSettingsStore((s) => s.dropboxFolderPaths)
  const setDropboxFolderPaths = useSettingsStore((s) => s.setDropboxFolderPaths)
  const dropboxPhotoCount    = useSettingsStore((s) => s.dropboxPhotoCount)
  const dropboxLastSync      = useSettingsStore((s) => s.dropboxLastSync)

  const dropboxConnected = !!dropboxAccountEmail

  // iCloud Shared Albums state
  const icloudAlbumUrls        = useSettingsStore((s) => s.icloudAlbumUrls)
  const icloudPhotosEnabled    = useSettingsStore((s) => s.icloudPhotosEnabled)
  const setIcloudAlbumUrls     = useSettingsStore((s) => s.setIcloudAlbumUrls)
  const setIcloudPhotosEnabled = useSettingsStore((s) => s.setIcloudPhotosEnabled)

  // Local mutable Dropbox config state
  const [folderInput, setFolderInput] = useState('')
  const [photoCount, setPhotoCount]   = useState(dropboxPhotoCount ?? 200)

  // Live sync state shared with the Sync tab (see usePhotoSync.ts)
  usePhotoSyncBootstrap()
  const syncing       = usePhotoSyncStore((s) => s.syncing)
  const syncPct       = usePhotoSyncStore((s) => s.syncPct)
  const syncStatus    = usePhotoSyncStore((s) => s.syncStatus)
  const loadedCount   = usePhotoSyncStore((s) => s.loadedCount)
  const icloudSyncing = usePhotoSyncStore((s) => s.icloudSyncing)
  const icloudStatus  = usePhotoSyncStore((s) => s.icloudStatus)
  const resyncing     = usePhotoSyncStore((s) => s.resyncing)
  const setSyncState  = usePhotoSyncStore.setState

  // iCloud local state
  const [icloudUrlInput, setIcloudUrlInput] = useState('')

  // source = 'local' when dropboxEnabled is false, 'dropbox' when true
  const source: 'local' | 'dropbox' = dropboxEnabled ? 'dropbox' : 'local'

  const setSource = (s: 'local' | 'dropbox') => {
    if (s === 'dropbox' && !dropboxConnected) return
    window.api.dropbox.setConfig({ enabled: s === 'dropbox' })
    loadSettings()
  }

  const handleFolderAdd = () => {
    const path = folderInput.trim()
    if (!path || dropboxFolderPaths.includes(path)) return
    setDropboxFolderPaths([...dropboxFolderPaths, path])
    setFolderInput('')
  }

  const handleFolderRemove = (path: string) => {
    setDropboxFolderPaths(dropboxFolderPaths.filter((p) => p !== path))
  }

  // Touch on Wayland sometimes misses onTouchEnd if the finger releases off
  // the slider track, so we don't rely on that — debounce-save whenever the
  // value changes and the user has been still for 250ms.
  const photoCountFirstRun = useRef(true)
  useEffect(() => {
    if (photoCountFirstRun.current) {
      photoCountFirstRun.current = false
      return
    }
    const id = setTimeout(() => {
      window.api.dropbox.setConfig({ photoCount })
      loadSettings()
    }, 250)
    return () => clearTimeout(id)
  }, [photoCount, loadSettings])

  const handleSyncNow = async () => {
    setSyncState({ syncing: true, syncPct: 0, syncStatus: 'Starting…' })
    try {
      await window.api.dropbox.syncNow()
      await loadSettings()
    } catch (_) {
      setSyncState({ syncing: false })
    }
  }

  const handleBrowse = async () => {
    const path = await window.api.settings.browseFolderDialog()
    if (path) {
      await window.api.settings.setPhotoFolder(path)
      await loadSettings()
    }
  }

  // ── iCloud Shared Albums ──
  const handleIcloudAdd = () => {
    const url = icloudUrlInput.trim()
    if (!url || icloudAlbumUrls.includes(url)) return
    setIcloudAlbumUrls([...icloudAlbumUrls, url])
    setIcloudUrlInput('')
    // Adding triggers a background sync in main — refresh status shortly after.
    setTimeout(refreshIcloudStatus, 1000)
  }

  const handleIcloudRemove = (url: string) => {
    setIcloudAlbumUrls(icloudAlbumUrls.filter((u) => u !== url))
    setTimeout(refreshIcloudStatus, 1000)
  }

  const handleToggleIcloud = () => {
    setIcloudPhotosEnabled(!icloudPhotosEnabled)
  }

  const handleIcloudSync = async () => {
    setSyncState({ icloudSyncing: true })
    try {
      const res = await window.api.photos.syncIcloud()
      if (!res.ok) console.warn('[icloud] sync error:', res.error)
    } catch (err) {
      console.warn('[icloud] sync failed:', err)
    } finally {
      setSyncState({ icloudSyncing: false })
      await refreshIcloudStatus()
    }
  }

  /** Compact display label for an album row: the token if parseable, else the raw URL. */
  const icloudAlbumLabel = (url: string) => {
    const hash = url.indexOf('#')
    return hash >= 0 ? url.slice(hash + 1) : url
  }

  const labelStyle = { color: 'var(--text-primary)' }
  const subStyle   = { color: 'var(--text-secondary)' }
  const cardStyle  = { background: 'var(--card-bg)', border: '1px solid var(--card-border)' }

  const formatLastSync = (ts: number) => !ts ? 'Never' : new Date(ts).toLocaleString()

  return (
    <div className="space-y-8 max-w-lg">
      {/* ── Photo source toggle ── */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Photo source</label>
          <p className="text-xs mt-0.5" style={subStyle}>Where the slideshow pulls photos from</p>
        </div>
        <div className="flex gap-2">
          {([
            { id: 'local',   icon: '📁', label: 'Local folder' },
            { id: 'dropbox', icon: '📦', label: 'Dropbox' },
          ] as const).map((opt) => {
            const isSelected = source === opt.id
            const disabled   = opt.id === 'dropbox' && !dropboxConnected
            return (
              <button
                key={opt.id}
                onClick={() => setSource(opt.id)}
                disabled={disabled}
                className="flex-1 flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-semibold border transition-colors disabled:opacity-40"
                style={{
                  background:  isSelected ? 'rgba(59,130,246,0.12)' : 'var(--bg-base)',
                  borderColor: isSelected ? '#3b82f6' : 'var(--border)',
                  color:       isSelected ? '#3b82f6' : 'var(--text-primary)',
                  minHeight: 52,
                }}
              >
                <span>{opt.icon}</span>
                {opt.label}
              </button>
            )
          })}
        </div>
        {!dropboxConnected && (
          <p className="text-xs" style={subStyle}>
            Dropbox not connected. Set it up in the <strong>Connection</strong> tab.
          </p>
        )}
      </section>

      {/* ── Local folder ── */}
      {source === 'local' && (
        <section className="space-y-3">
          <div>
            <label className="text-sm font-medium" style={labelStyle}>Local folder</label>
            <p className="text-xs mt-0.5" style={subStyle}>
              Supports JPG, PNG, GIF, WEBP, HEIC. Changes detected automatically.
            </p>
          </div>

          <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium" style={subStyle}>Current folder</p>
              {loadedCount !== null && (
                <span
                  className="px-2 py-0.5 rounded-full text-xs font-semibold"
                  style={{ background: 'rgba(59,130,246,0.12)', color: '#3b82f6' }}
                >
                  {loadedCount.toLocaleString()} photos
                </span>
              )}
            </div>
            <p
              className="text-sm font-mono break-all"
              style={{ color: 'var(--text-primary)', opacity: photoFolderPath ? 1 : 0.4 }}
            >
              {photoFolderPath || 'Not configured'}
            </p>
          </div>

          <TouchButton variant="primary" onClick={handleBrowse} className="w-full">
            Browse for Folder…
          </TouchButton>

          <div className="p-3 rounded-xl" style={{ background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)' }}>
            <p className="text-xs font-semibold mb-1 text-blue-500">iCloud tip</p>
            <p className="text-xs" style={subStyle}>
              iCloud for Windows shared album photos are typically at{' '}
              <span className="font-mono">C:\Users\[You]\Pictures\iCloud Photos\Shared</span>
            </p>
          </div>
        </section>
      )}

      {/* ── Dropbox config ── */}
      {source === 'dropbox' && dropboxConnected && (
        <section className="space-y-3">
          {/* Status row */}
          <div className="rounded-xl p-4 space-y-1" style={cardStyle}>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-green-400 shrink-0" />
              <span className="text-sm font-medium" style={labelStyle}>Connected</span>
              <span className="text-xs ml-auto font-mono" style={subStyle}>{dropboxAccountEmail}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-xs" style={subStyle}>Last sync</span>
              <span className="text-xs font-mono" style={labelStyle}>{formatLastSync(dropboxLastSync)}</span>
            </div>
            {loadedCount !== null && (
              <div className="flex items-center justify-between pt-0.5">
                <span className="text-xs" style={subStyle}>Photos loaded</span>
                <span
                  className="px-2 py-0.5 rounded-full text-xs font-semibold"
                  style={{ background: 'rgba(59,130,246,0.12)', color: '#3b82f6' }}
                >
                  {loadedCount.toLocaleString()}
                </span>
              </div>
            )}
          </div>

          {/* Folder paths */}
          <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
            <p className="text-sm font-medium" style={labelStyle}>Dropbox folder paths</p>
            <p className="text-xs" style={subStyle}>
              One or more paths inside your Dropbox, e.g. <span className="font-mono">/Photos/Family</span>.
              Add each album folder separately — shortcut links inside a folder are not followed.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="/Photos/Family"
                value={folderInput}
                onChange={(e) => setFolderInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleFolderAdd()}
                className="flex-1 rounded-lg px-3 py-2 text-sm font-mono"
                style={{ background: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
              />
              <TouchButton variant="secondary" onClick={handleFolderAdd} disabled={!folderInput.trim()}>
                Add
              </TouchButton>
            </div>
          </div>

          {/* Folder list */}
          {dropboxFolderPaths.length > 0 && (
            <div className="space-y-2">
              {dropboxFolderPaths.map((path) => (
                <div key={path} className="rounded-xl p-3 flex items-center gap-3" style={cardStyle}>
                  <p className="flex-1 min-w-0 text-sm font-mono truncate" style={labelStyle}>{path}</p>
                  <TouchButton variant="destructive" onClick={() => handleFolderRemove(path)}>
                    Remove
                  </TouchButton>
                </div>
              ))}
            </div>
          )}

          {/* Photo count */}
          <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
            <p className="text-sm font-medium" style={labelStyle}>Photos to sync — {photoCount}</p>
            <p className="text-xs" style={subStyle}>Random selection downloaded at midnight</p>
            <input
              type="range" min={50} max={500} step={50}
              value={photoCount}
              onChange={(e) => setPhotoCount(Number(e.target.value))}
              className="w-full h-2 rounded-full appearance-none cursor-pointer"
              style={{ accentColor: '#3b82f6' }}
            />
            <div className="flex justify-between text-xs" style={subStyle}>
              <span>50</span><span>500</span>
            </div>
          </div>

          {/* Sync */}
          {syncing ? (
            <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
              <div className="flex items-center justify-between text-xs" style={subStyle}>
                <span>{syncStatus}</span><span>{syncPct}%</span>
              </div>
              <div className="w-full h-2 rounded-full" style={{ background: 'var(--border)' }}>
                <div className="h-2 rounded-full transition-all" style={{ width: `${syncPct}%`, background: '#3b82f6' }} />
              </div>
            </div>
          ) : (
            <TouchButton variant="secondary" onClick={handleSyncNow} disabled={resyncing} className="w-full">
              Sync Now
            </TouchButton>
          )}
        </section>
      )}

      {/* ── iCloud Shared Albums (mix into the pool alongside the source above) ── */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <label className="text-sm font-medium" style={labelStyle}>iCloud Shared Albums</label>
            <p className="text-xs mt-0.5" style={subStyle}>
              Mixes public iCloud shared albums into the slideshow, alongside the source above.
            </p>
          </div>
          <button
            onClick={handleToggleIcloud}
            role="switch"
            aria-checked={icloudPhotosEnabled}
            className="relative shrink-0 rounded-full transition-colors"
            style={{
              width: 46, height: 28,
              background: icloudPhotosEnabled ? '#3b82f6' : 'var(--border)',
            }}
          >
            <span
              className="absolute rounded-full bg-white transition-all"
              style={{ width: 22, height: 22, top: 3, left: icloudPhotosEnabled ? 21 : 3 }}
            />
          </button>
        </div>

        {icloudPhotosEnabled && (
          <>
            {/* Add album */}
            <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
              <p className="text-sm font-medium" style={labelStyle}>Add a shared album</p>
              <p className="text-xs" style={subStyle}>
                In Photos, open the shared album → enable <strong>Public Website</strong> → copy the link
                (<span className="font-mono">https://www.icloud.com/sharedalbum/#…</span>).
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="https://www.icloud.com/sharedalbum/#B0abc…"
                  value={icloudUrlInput}
                  onChange={(e) => setIcloudUrlInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleIcloudAdd()}
                  className="flex-1 rounded-lg px-3 py-2 text-sm font-mono break-all"
                  style={{ background: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
                />
                <TouchButton variant="secondary" onClick={handleIcloudAdd} disabled={!icloudUrlInput.trim()}>
                  Add
                </TouchButton>
              </div>
            </div>

            {/* Album list */}
            {icloudAlbumUrls.length > 0 && (
              <div className="space-y-2">
                {icloudAlbumUrls.map((url) => {
                  const st = icloudStatus?.albums.find((a) => a.url === url)
                  const token = icloudAlbumLabel(url)
                  return (
                    <div key={url} className="rounded-xl p-3 flex items-center gap-3" style={cardStyle}>
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold truncate" style={labelStyle}>{st?.name || token}</p>
                        {st?.name && (
                          <p className="text-xs font-mono truncate" style={subStyle}>{token}</p>
                        )}
                        {st?.error ? (
                          <p className="text-xs mt-0.5 break-all" style={{ color: '#ef4444' }}>{st.error}</p>
                        ) : (
                          <p className="text-xs mt-0.5" style={subStyle}>
                            {(st?.photoCount ?? 0).toLocaleString()} photos
                          </p>
                        )}
                      </div>
                      <TouchButton variant="destructive" onClick={() => handleIcloudRemove(url)}>
                        Remove
                      </TouchButton>
                    </div>
                  )
                })}
              </div>
            )}

            {/* Aggregate status */}
            <div className="rounded-xl p-4 space-y-1" style={cardStyle}>
              <div className="flex items-center justify-between">
                <span className="text-xs" style={subStyle}>Last sync</span>
                <span className="text-xs font-mono" style={labelStyle}>
                  {formatLastSync(icloudStatus?.lastSync ?? 0)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-0.5">
                <span className="text-xs" style={subStyle}>Photos cached (all albums)</span>
                <span
                  className="px-2 py-0.5 rounded-full text-xs font-semibold"
                  style={{ background: 'rgba(59,130,246,0.12)', color: '#3b82f6' }}
                >
                  {(icloudStatus?.photoCount ?? 0).toLocaleString()}
                </span>
              </div>
            </div>

            <TouchButton
              variant="secondary"
              onClick={handleIcloudSync}
              disabled={icloudSyncing || resyncing || icloudAlbumUrls.length === 0}
              className="w-full"
            >
              {icloudSyncing ? 'Syncing…' : 'Sync Now'}
            </TouchButton>
          </>
        )}
      </section>
    </div>
  )
}
