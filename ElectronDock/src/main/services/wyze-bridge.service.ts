import { execFile } from 'child_process'
import { promisify } from 'util'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

const execFileAsync = promisify(execFile)
const CONTAINER = 'wyze-bridge'

// The bridge is reachable from this machine only; nothing on the LAN should be
// able to pull the camera streams off a kiosk.
const PORT_BINDINGS = [
  '-p', '127.0.0.1:8554:8554',
  '-p', '127.0.0.1:8888:8888',
]

export type BridgeStatus = 'running' | 'stopped' | 'not-found' | 'docker-unavailable'

/**
 * True when the existing container publishes a port on anything other than
 * 127.0.0.1 — kiosks set up before the loopback bindings above need the
 * container recreated. Returns false when the bindings can't be read or
 * parsed, so an unexpected docker output never destroys a working container.
 */
async function hasNonLoopbackBindings(): Promise<boolean> {
  let stdout: string
  try {
    ({ stdout } = await execFileAsync('docker', [
      'inspect', '--format', '{{json .HostConfig.PortBindings}}', CONTAINER
    ]))
  } catch {
    return false
  }
  try {
    const bindings = JSON.parse(stdout.trim())
    if (!bindings || typeof bindings !== 'object') return false
    for (const list of Object.values(bindings as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue
      for (const binding of list) {
        const hostIp = (binding as any)?.HostIp
        if (hostIp !== '127.0.0.1') return true
      }
    }
  } catch {
    return false
  }
  return false
}

export const wyzeBridgeService = {
  async checkStatus(): Promise<BridgeStatus> {
    try {
      const { stdout } = await execFileAsync('docker', [
        'inspect', '--format={{.State.Running}}', CONTAINER
      ])
      return stdout.trim() === 'true' ? 'running' : 'stopped'
    } catch (err: any) {
      if (err.code === 'ENOENT') return 'docker-unavailable'
      if (err.stderr?.includes('No such object')) return 'not-found'
      return 'docker-unavailable'
    }
  },

  async start(email: string, password: string, apiId: string, apiKey: string): Promise<void> {
    let status = await this.checkStatus()
    if (status === 'docker-unavailable') throw new Error('Docker is not installed or not running')

    if (status !== 'not-found' && await hasNonLoopbackBindings()) {
      await this.remove()
      status = 'not-found'
    }

    if (status === 'running') return

    if (status === 'stopped') {
      await execFileAsync('docker', ['start', CONTAINER])
      return
    }

    // not-found — create fresh container.
    // mrlt8/wyze-bridge requires API_ID + API_KEY since Wyze deprecated plain
    // email/password login. Get these from https://developer-api-console.wyze.com/
    const env: Record<string, string> = {
      WYZE_EMAIL: email,
      WYZE_PASSWORD: password,
    }
    if (apiId)  env.API_ID  = apiId
    if (apiKey) env.API_KEY = apiKey

    // Credentials go through an env file rather than -e flags so they stay out
    // of the process argument list, which any local user can read.
    const envDir  = await mkdtemp(join(tmpdir(), 'cd-wyze-'))
    const envPath = join(envDir, 'bridge.env')
    try {
      // docker's env-file format is one KEY=VALUE per line with no quoting or
      // escaping, so a newline in a value would silently become another entry.
      const lines: string[] = []
      for (const [key, value] of Object.entries(env)) {
        if (/[\r\n]/.test(value)) {
          throw new Error(`Wyze ${key} contains a line break — remove it and save the credentials again`)
        }
        lines.push(`${key}=${value}`)
      }
      await writeFile(envPath, lines.join('\n') + '\n', { mode: 0o600 })

      const args = [
        'run', '-d', '--restart', 'unless-stopped',
        ...PORT_BINDINGS,
        '--env-file', envPath,
        // A digest would pin this more tightly than a moving :latest tag.
        '--name', CONTAINER, 'mrlt8/wyze-bridge:latest',
      ]
      await execFileAsync('docker', args)
    } finally {
      await rm(envDir, { recursive: true, force: true }).catch(() => { /* ignore */ })
    }
  },

  async stop(): Promise<void> {
    try {
      await execFileAsync('docker', ['stop', CONTAINER])
    } catch { /* ignore */ }
  },

  async remove(): Promise<void> {
    try {
      await execFileAsync('docker', ['rm', '-f', CONTAINER])
    } catch { /* ignore */ }
  },

  /** Called on app launch — silently starts bridge if credentials are stored. */
  async ensureRunning(email: string, password: string, apiId: string, apiKey: string): Promise<void> {
    if (!email || !password) return
    try {
      let status = await this.checkStatus()
      if (status !== 'not-found' && status !== 'docker-unavailable' && await hasNonLoopbackBindings()) {
        await this.remove()
        status = 'not-found'
      }
      if (status === 'stopped') await execFileAsync('docker', ['start', CONTAINER])
      if (status === 'not-found') await this.start(email, password, apiId, apiKey)
    } catch { /* don't crash app if Docker missing */ }
  }
}
