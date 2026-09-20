import { ipcMain } from 'electron'
import { camerasService } from '../services/cameras.service'
import { settingsService } from '../services/settings.service'
import { wyzeBridgeService } from '../services/wyze-bridge.service'

/** Same shapes settings:set-cameras enforces — stored lists predate that check. */
const CAMERA_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
const RTSP_URL_RE  = /^rtsps?:\/\//i

export function registerCamerasHandlers(): void {
  ipcMain.handle('cameras:start-stream', async (_event, { cameraId }: { cameraId: unknown }) => {
    if (typeof cameraId !== 'string' || !CAMERA_ID_RE.test(cameraId)) {
      throw new Error('Invalid camera id')
    }
    const cameras = settingsService.get('cameras') ?? []
    const camera = cameras.find((c) => c.id === cameraId)
    if (!camera) throw new Error(`Camera ${cameraId} not found`)
    // The URL goes straight to ffmpeg, so re-check it even though it came from
    // the store: entries saved by older builds were never validated.
    if (typeof camera.rtspUrl !== 'string' || !RTSP_URL_RE.test(camera.rtspUrl)) {
      throw new Error(`Camera ${cameraId} has an unsupported stream URL`)
    }
    return camerasService.startStream(cameraId, camera.rtspUrl)
  })

  ipcMain.handle('cameras:stop-stream', async (_event, { cameraId }: { cameraId: string }) => {
    camerasService.stopStream(cameraId)
  })

  ipcMain.handle('cameras:stop-all', async () => {
    camerasService.stopAllStreams()
  })

  ipcMain.handle('cameras:bridge-status', async () => {
    return wyzeBridgeService.checkStatus()
  })

  ipcMain.handle('cameras:bridge-start', async () => {
    const email    = settingsService.get('wyzeBridgeEmail')    ?? ''
    const password = settingsService.get('wyzeBridgePassword') ?? ''
    const apiId    = settingsService.get('wyzeBridgeApiId')    ?? ''
    const apiKey   = settingsService.get('wyzeBridgeApiKey')   ?? ''
    await wyzeBridgeService.start(email, password, apiId, apiKey)
  })

  ipcMain.handle('cameras:bridge-stop', async () => {
    await wyzeBridgeService.stop()
  })

  ipcMain.handle('cameras:bridge-remove', async () => {
    await wyzeBridgeService.remove()
  })
}
