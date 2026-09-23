import { useSettingsStore } from '../../../store/settings.slice'
import { TouchButton } from '../../shared/TouchButton'
import {
  usePhotoSyncStore, usePhotoSyncBootstrap, refreshIcloudStatus, refreshLoadedCount, resyncTargets,
} from './usePhotoSync'

export default function PhotoSyncSettings() {
  const loadSettings        = useSettingsStore((s) => s.loadFromMain)
  const dropboxEnabled      = useSettingsStore((s) => s.dropboxEnabled)
  const dropboxFolderPaths  = useSettingsStore((s) => s.dropboxFolderPaths)
  const icloudAlbumUrls     = useSettingsStore((s) => s.icloudAlbumUrls)
  const icloudPhotosEnabled = useSettingsStore((s) => s.icloudPhotosEnabled)

  // Live sync state shared with the Sources tab (see usePhotoSync.ts)
  usePhotoSyncBootstrap()
  const syncing       = usePhotoSyncStore((s) => s.syncing)
  const syncPct       = usePhotoSyncStore((s) => s.syncPct)
  const syncStatus    = usePhotoSyncStore((s) => s.syncStatus)
  const icloudSyncing = usePhotoSyncStore((s) => s.icloudSyncing)
  const icloudStatus  = usePhotoSyncStore((s) => s.icloudStatus)
  const resyncing     = usePhotoSyncStore((s) => s.resyncing)
  const resyncResult  = usePhotoSyncStore((s) => s.resyncResult)
  const setSyncState  = usePhotoSyncStore.setState

  // ── Unified resync across every configured source ──
  const { dropboxWillSync, icloudWillSync } = resyncTargets({
    dropboxEnabled, dropboxFolderPaths, icloudPhotosEnabled, icloudAlbumUrls,
  })

  const handleResyncAll = async () => {
    // Read from the store, not the render closure, so a double tap can't slip through.
    if (usePhotoSyncStore.getState().resyncing) return
    setSyncState({ resyncResult: null, resyncing: true })
    // Prime the per-source live indicators. Dropbox reuses its own progress
    // stream (dropbox:progress); iCloud is polled while the run is in flight.
    if (dropboxWillSync) setSyncState({ syncing: true, syncPct: 0, syncStatus: 'Starting…' })
    if (icloudWillSync) setSyncState({ icloudSyncing: true })
    const poll = icloudWillSync ? setInterval(refreshIcloudStatus, 1500) : null
    try {
      const res = await window.api.photos.resyncAll()
      setSyncState({ resyncResult: res })
    } catch (err) {
      console.warn('[resync] failed:', err)
    } finally {
      // Runs even if this tab has been unmounted meanwhile; state lives in the
      // shared store so the poll is always cleared and the flags always reset.
      if (poll) clearInterval(poll)
      setSyncState({ resyncing: false, syncing: false, icloudSyncing: false })
      await loadSettings()
      await refreshIcloudStatus()
      refreshLoadedCount()
    }
  }

  const labelStyle = { color: 'var(--text-primary)' }
  const subStyle   = { color: 'var(--text-secondary)' }
  const cardStyle  = { background: 'var(--card-bg)', border: '1px solid var(--card-border)' }

  return (
    <div className="space-y-8 max-w-lg">
      {/* ── Resync all photos (verifies every source end to end) ── */}
      <section className="space-y-3">
        <div>
          <label className="text-sm font-medium" style={labelStyle}>Resync all photos</label>
          <p className="text-xs mt-0.5" style={subStyle}>
            Re-checks connections, re-indexes every source (picking up newly added folders and
            albums), and re-downloads anything missing — Dropbox and iCloud together.
          </p>
        </div>

        <TouchButton
          variant="primary"
          onClick={handleResyncAll}
          disabled={resyncing || syncing || icloudSyncing || (!dropboxWillSync && !icloudWillSync)}
          className="w-full"
        >
          {resyncing ? 'Resyncing all photos…' : 'Resync All Photos'}
        </TouchButton>

        {!dropboxWillSync && !icloudWillSync && (
          <p className="text-xs" style={subStyle}>
            No photo source is enabled. Set up Dropbox or an iCloud shared album in the Sources tab first.
          </p>
        )}

        {/* Live per-source status while running */}
        {resyncing && (
          <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-medium" style={labelStyle}>Dropbox</span>
              <span className="font-mono text-right truncate" style={subStyle}>
                {dropboxWillSync
                  ? `${syncStatus || 'Syncing…'} · ${syncPct}%`
                  : 'Not configured — skipped'}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-medium" style={labelStyle}>iCloud</span>
              <span className="font-mono text-right truncate" style={subStyle}>
                {icloudWillSync
                  ? `Syncing… · ${(icloudStatus?.photoCount ?? 0).toLocaleString()} photos`
                  : 'Not configured — skipped'}
              </span>
            </div>
          </div>
        )}

        {/* Final result summary */}
        {!resyncing && resyncResult && (
          <div className="rounded-xl p-4 space-y-2" style={cardStyle}>
            <p className="text-xs font-semibold" style={labelStyle}>Last resync</p>
            {/* Dropbox line */}
            <div className="flex items-start justify-between gap-3 text-xs">
              <span className="font-medium shrink-0" style={labelStyle}>Dropbox</span>
              {resyncResult.dropbox.skipped ? (
                <span className="text-right" style={subStyle}>Skipped — not configured</span>
              ) : resyncResult.dropbox.error ? (
                <span className="text-right break-all" style={{ color: '#ef4444' }}>
                  {resyncResult.dropbox.error}
                </span>
              ) : (
                <span className="text-right" style={subStyle}>
                  {resyncResult.dropbox.indexed.toLocaleString()} indexed ·{' '}
                  {resyncResult.dropbox.cached.toLocaleString()} cached
                </span>
              )}
            </div>
            {/* iCloud line */}
            <div className="flex items-start justify-between gap-3 text-xs">
              <span className="font-medium shrink-0" style={labelStyle}>iCloud</span>
              {resyncResult.icloud.skipped ? (
                <span className="text-right" style={subStyle}>Skipped — not configured</span>
              ) : resyncResult.icloud.error ? (
                <span className="text-right break-all" style={{ color: '#ef4444' }}>
                  {resyncResult.icloud.error}
                </span>
              ) : (
                <span className="text-right" style={subStyle}>
                  {resyncResult.icloud.count.toLocaleString()} photos cached
                </span>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
