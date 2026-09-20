import { createServer, IncomingMessage, ServerResponse } from 'http'
import { spawn, ChildProcessWithoutNullStreams } from 'child_process'

const STREAM_PORT = 54321
// A dock shows a handful of tiles at most; refuse the rest so a stuck or
// looping renderer can't pile up writers on one ffmpeg pipe.
const MAX_CLIENTS_PER_STREAM = 4
const MAX_CONNECTIONS = 16

interface StreamEntry {
  process: ChildProcessWithoutNullStreams
  clients: Set<ServerResponse>
}

const streams = new Map<string, StreamEntry>()

function streamUrl(cameraId: string): string {
  // 127.0.0.1 rather than localhost: on hosts where localhost resolves to ::1
  // first the URL would not match the address the server is bound to.
  return `http://127.0.0.1:${STREAM_PORT}/stream/${cameraId}`
}

// Single HTTP server that routes all MJPEG streams by camera ID
const server = createServer((req: IncomingMessage, res: ServerResponse) => {
  // Only an exact /stream/<id> path is served; a query string is ignored.
  const path = (req.url ?? '').split('?')[0]
  const match = path.match(/^\/stream\/([^/]+)$/)
  const cameraId = match ? decodeURIComponent(match[1]) : ''
  if (!cameraId || !streams.has(cameraId)) {
    res.writeHead(404)
    res.end()
    return
  }

  const entry = streams.get(cameraId)!

  if (entry.clients.size >= MAX_CLIENTS_PER_STREAM) {
    res.writeHead(503)
    res.end()
    return
  }

  res.writeHead(200, {
    'Content-Type': 'multipart/x-mixed-replace;boundary=ffserver',
    'Cache-Control': 'no-cache, no-store',
    'Connection': 'keep-alive',
  })

  entry.clients.add(res)

  req.on('close', () => {
    entry.clients.delete(res)
  })
})

server.maxConnections = MAX_CONNECTIONS

// A busy port (another instance, or something else on 54321) should cost the
// app its camera tiles, not its startup.
server.on('error', (err: any) => {
  console.error(`[cameras] Stream server error on port ${STREAM_PORT}:`, err.message)
})

server.listen(STREAM_PORT, '127.0.0.1')

export const camerasService = {
  startStream(cameraId: string, rtspUrl: string): string {
    if (streams.has(cameraId)) {
      return streamUrl(cameraId)
    }

    if (!/^rtsps?:\/\//i.test(rtspUrl)) {
      // The URL itself stays out of the message: it usually embeds the
      // camera's username and password.
      throw new Error('Camera stream URL must start with rtsp:// or rtsps://')
    }

    const ffmpegArgs = [
      '-loglevel', 'quiet',
      '-rtsp_transport', 'tcp',
      // Keep ffmpeg to the protocols an RTSP camera actually needs
      '-protocol_whitelist', 'rtsp,rtp,udp,tcp,tls',
      '-i', rtspUrl,
      '-f', 'mpjpeg',
      '-q:v', '5',
      '-r', '10',
      'pipe:1',
    ]

    let proc: ChildProcessWithoutNullStreams
    try {
      proc = spawn('ffmpeg', ffmpegArgs)
    } catch (err: any) {
      if (err.code === 'ENOENT') {
        throw new Error('FFmpeg not found. Install it with: sudo apt install ffmpeg')
      }
      throw err
    }

    const entry: StreamEntry = {
      process: proc,
      clients: new Set(),
    }

    proc.on('error', (err: any) => {
      console.error(`[cameras] FFmpeg error for ${cameraId}:`, err.message)
      for (const client of entry.clients) {
        try { client.end() } catch { /* ignore */ }
      }
      streams.delete(cameraId)
    })

    proc.stdout.on('data', (chunk: Buffer) => {
      for (const client of entry.clients) {
        // A client that can't keep up is dropped rather than buffered: MJPEG
        // frames are worthless once stale, and the queue would only grow.
        let ok = false
        try {
          ok = client.write(chunk)
        } catch {
          ok = false
        }
        if (!ok) {
          entry.clients.delete(client)
          try { client.destroy() } catch { /* ignore */ }
        }
      }
    })

    proc.on('exit', () => {
      streams.delete(cameraId)
    })

    streams.set(cameraId, entry)
    return streamUrl(cameraId)
  },

  stopStream(cameraId: string): void {
    const entry = streams.get(cameraId)
    if (!entry) return
    for (const client of entry.clients) {
      try { client.end() } catch { /* ignore */ }
    }
    entry.process.kill('SIGTERM')
    streams.delete(cameraId)
  },

  stopAllStreams(): void {
    for (const cameraId of streams.keys()) {
      this.stopStream(cameraId)
    }
  }
}
