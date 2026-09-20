import { ipcMain } from 'electron'
import { backgroundArtService } from '../services/background-art.service'

/** Largest fullscreen art upload we accept. A 4K photo is a few MB. */
const MAX_ART_BYTES = 25 * 1024 * 1024

/**
 * Normalise the renderer's payload to a Buffer. Structured clone can deliver
 * the bytes as Uint8Array, ArrayBuffer or Buffer depending on how the caller
 * built them; anything else is rejected rather than handed to writeFileSync.
 */
function toImageBuffer(value: unknown): Buffer {
  let buf: Buffer
  if (Buffer.isBuffer(value)) {
    buf = value
  } else if (value instanceof Uint8Array) {
    buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  } else if (value instanceof ArrayBuffer) {
    buf = Buffer.from(value)
  } else {
    throw new Error('Background art upload must be image bytes')
  }
  if (buf.byteLength === 0) throw new Error('Background art upload is empty')
  if (buf.byteLength > MAX_ART_BYTES) {
    throw new Error(`Background art must be ${Math.floor(MAX_ART_BYTES / (1024 * 1024))} MB or smaller`)
  }
  return buf
}

export function registerArtHandlers(): void {
  ipcMain.handle('art:get-fullscreen', async () => backgroundArtService.getUrl())

  ipcMain.handle(
    'art:set-fullscreen',
    async (_event, payload: { bytes: Uint8Array; ext: string }) => {
      const bytes = toImageBuffer(payload?.bytes)
      const ext   = typeof payload?.ext === 'string' ? payload.ext : ''
      backgroundArtService.save(bytes, ext)
      return backgroundArtService.getUrl()
    }
  )

  ipcMain.handle('art:clear-fullscreen', async () => {
    backgroundArtService.clear()
  })
}
