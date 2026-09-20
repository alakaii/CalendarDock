import { net } from 'electron'
import { resolve, extname, parse, sep } from 'path'
import { readFile } from 'fs/promises'
import { settingsService } from './services/settings.service'
import { backgroundArtService } from './services/background-art.service'
import { icloudService } from './services/icloud.service'

const MIME_MAP: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif'
}

export async function photosProtocolHandler(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url)
    // URL format: cdphoto://photo/filename.jpg (slideshow)
    //          or cdphoto://art/fullscreen.png (fullscreen background art)
    const filename = decodeURIComponent(url.pathname.replace(/^\//, ''))

    // Every name in the slideshow pool is a flat basename: photos.service and
    // icloud.service publish readdir/basename results, and the renderer only
    // ever encodes one of those into the URL. Anything with a separator in it
    // didn't come from us.
    if (filename.includes('/') || filename.includes('\\') || filename === '.' || filename === '..') {
      return new Response('Forbidden', { status: 403 })
    }

    let baseFolder: string
    if (url.hostname === 'art') {
      baseFolder = backgroundArtService.dir()
    } else if (icloudService.owns(filename)) {
      // iCloud Shared Album photos live in their own cache folder, outside the
      // configured/Dropbox photo folder. Route by the 'icloud-' filename prefix.
      baseFolder = icloudService.cacheDir()
    } else {
      const configuredFolder = settingsService.getAll().photoFolderPath
      if (!configuredFolder) {
        return new Response('No photo folder configured', { status: 404 })
      }
      baseFolder = configuredFolder
    }

    // A misconfigured folder setting could resolve to / (or C:\), which would
    // turn this handler into a reader for the whole disk. Never serve from one.
    const base = resolve(baseFolder)
    if (parse(base).root === base) {
      return new Response('Forbidden', { status: 403 })
    }

    // Ensure the resolved path is the base folder itself or sits underneath it.
    // Comparing with the trailing separator keeps sibling folders that merely
    // share a name prefix (photos-backup next to photos) out.
    const fullPath = resolve(base, filename)
    if (fullPath !== base && !fullPath.startsWith(base + sep)) {
      return new Response('Forbidden', { status: 403 })
    }

    // Only image types the slideshow actually displays are served; no generic
    // byte-stream fallback for whatever else happens to be in the folder.
    const ext = extname(filename).toLowerCase()
    const contentType = MIME_MAP[ext]
    if (!contentType) {
      return new Response('Forbidden', { status: 403 })
    }

    const data = await readFile(fullPath)

    return new Response(data, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff'
      }
    })
  } catch (err) {
    return new Response('Not found', { status: 404 })
  }
}
