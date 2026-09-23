import { useEffect } from 'react'
import { create } from 'zustand'
import type { IcloudStatus, PhotoResyncResult } from '../../../../../preload/types'

/**
 * Photo sync state shared by the Sources and Sync tabs.
 *
 * Kept in a tiny module-level store (not component state) so that:
 *  - switching tabs mid-sync does not lose the live progress / resync result,
 *  - the Dropbox progress and photo-list IPC listeners are registered only once
 *    per renderer (the preload exposes no unsubscribe, so per-mount registration
 *    would stack a new listener on every tab switch).
 */
interface PhotoSyncState {
  /** Dropbox sync in progress (fed by dropbox:progress). */
  syncing: boolean
  syncPct: number
  syncStatus: string
  /** Number of photos currently in the slideshow pool. */
  loadedCount: number | null
  icloudSyncing: boolean
  icloudStatus: IcloudStatus | null
  /** Unified "Resync All Photos" run in flight. */
  resyncing: boolean
  resyncResult: PhotoResyncResult | null
}

export const usePhotoSyncStore = create<PhotoSyncState>(() => ({
  syncing: false,
  syncPct: 0,
  syncStatus: '',
  loadedCount: null,
  icloudSyncing: false,
  icloudStatus: null,
  resyncing: false,
  resyncResult: null,
}))

const set = usePhotoSyncStore.setState

export const refreshIcloudStatus = () =>
  window.api.photos.getIcloudStatus().then((st) => {
    set({ icloudStatus: st, icloudSyncing: st.isSyncing })
  })

export const refreshLoadedCount = () =>
  window.api.photos.getList().then((list) => set({ loadedCount: list.length }))

let listenersRegistered = false
function ensureListeners() {
  if (listenersRegistered) return
  listenersRegistered = true
  window.api.dropbox.onProgress((pct, status) => {
    set(pct >= 100 ? { syncPct: pct, syncStatus: status, syncing: false } : { syncPct: pct, syncStatus: status })
  })
  window.api.photos.onListUpdated((list) => set({ loadedCount: list.length }))
}

/**
 * Call once from each tab that shows sync state. Re-reads the current status
 * from main on mount (matches the old PhotoSettings mount behaviour).
 */
export function usePhotoSyncBootstrap() {
  useEffect(() => {
    window.api.dropbox.getStatus().then((s) => set({ syncing: s.isSyncing }))
    ensureListeners()
    refreshLoadedCount()
    refreshIcloudStatus()
  }, [])
}

/** Which sources a resync would actually touch, derived from settings. */
export function resyncTargets(opts: {
  dropboxEnabled: boolean
  dropboxFolderPaths: string[]
  icloudPhotosEnabled: boolean
  icloudAlbumUrls: string[]
}) {
  return {
    dropboxWillSync: opts.dropboxEnabled && opts.dropboxFolderPaths.length > 0,
    icloudWillSync:  opts.icloudPhotosEnabled && opts.icloudAlbumUrls.length > 0,
  }
}
