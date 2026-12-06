import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { promisify } from 'util'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { helperSpoolUsable, SPOOL_BRIDGE_ENV } from './helper-spool'

const execFileAsync = promisify(execFile)
const CONTAINER = 'wyze-bridge'

// The bridge is reachable from this machine only; nothing on the LAN should be
// able to pull the camera streams off a kiosk.
const PORT_BINDINGS = [
  '-p', '127.0.0.1:8554:8554',
  '-p', '127.0.0.1:8888:8888',
]

// Root-owned helper installed by kiosk-bootstrap.sh. Talking to the Docker
// daemon socket directly means full control of the host, so on a provisioned
// kiosk the app doesn't: it runs this helper through a handful of NOPASSWD
// sudoers entries, one per fixed subcommand. Kiosks that predate the helper
// (or desktops where the user is simply in the docker group) fall back to the
// direct docker CLI below, which behaves exactly as it always has.
const HELPER = '/usr/local/bin/calendardock-wyze-bridge'

// The helper's sudoers entry names the env file path in full (sudo-rs
// rejects wildcards), so on a kiosk bootstrapped with the spool the file goes
// to SPOOL_BRIDGE_ENV. Kiosks without the spool still have the older entry
// that allows an env file under /tmp. The service unit doesn't set
// PrivateTmp, so the file the app writes there is the same file root reads.
const HELPER_ENV_DIR = '/tmp'

export type BridgeStatus = 'running' | 'stopped' | 'not-found' | 'docker-unavailable'

function isBridgeStatus(value: string): value is BridgeStatus {
  return value === 'running' || value === 'stopped'
    || value === 'not-found' || value === 'docker-unavailable'
}

// Cached only when it succeeded: a kiosk that has the file but was never
// re-bootstrapped has no sudoers entry for it, and `sudo -n` fails fast there,
// so re-checking a negative each time costs little and picks the helper up as
// soon as the operator re-runs the bootstrap.
let helperUsable = false

async function useHelper(): Promise<boolean> {
  if (helperUsable) return true
  if (process.platform !== 'linux') return false
  if (!existsSync(HELPER)) return false
  try {
    await execFileAsync('sudo', ['-n', HELPER, 'status'])
    helperUsable = true
    return true
  } catch {
    return false
  }
}

function helper(...args: string[]): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('sudo', ['-n', HELPER, ...args])
}

/**
 * True when the existing container publishes a port on anything other than
 * 127.0.0.1 — kiosks set up before the loopback bindings above need the
 * container recreated. Returns false when the bindings can't be read or
 * parsed, so an unexpected docker output never destroys a working container.
 */
async function hasNonLoopbackBindings(): Promise<boolean> {
  if (await useHelper()) {
    try {
      await helper('bindings-ok')
      return false
    } catch (err: any) {
      // Exit 1 is the helper's "a port is published somewhere other than
      // loopback". Anything else means the check itself couldn't run.
      return err?.code === 1
    }
  }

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

/** Writes the credentials env file and hands its path to the helper. */
async function startViaHelper(env: Record<string, string>): Promise<void> {
  if (await helperSpoolUsable()) {
    // Remove any stale copy first so the 0600 mode below applies to a fresh
    // file. Only the file is ever removed, never the spool directory.
    await rm(SPOOL_BRIDGE_ENV, { force: true })
    try {
      await writeFile(SPOOL_BRIDGE_ENV, envFileBody(env), { mode: 0o600, flag: 'wx' })
      await helper('start', SPOOL_BRIDGE_ENV)
    } finally {
      await rm(SPOOL_BRIDGE_ENV, { force: true }).catch(() => { /* ignore */ })
    }
    return
  }

  const envDir  = await mkdtemp(join(HELPER_ENV_DIR, 'cd-wyze-'))
  const envPath = join(envDir, 'bridge.env')
  try {
    await writeFile(envPath, envFileBody(env), { mode: 0o600 })
    await helper('start', envPath)
  } finally {
    await rm(envDir, { recursive: true, force: true }).catch(() => { /* ignore */ })
  }
}

/**
 * docker's env-file format is one KEY=VALUE per line with no quoting or
 * escaping, so a newline in a value would silently become another entry.
 */
function envFileBody(env: Record<string, string>): string {
  const lines: string[] = []
  for (const [key, value] of Object.entries(env)) {
    if (/[\r\n]/.test(value)) {
      throw new Error(`Wyze ${key} contains a line break — remove it and save the credentials again`)
    }
    lines.push(`${key}=${value}`)
  }
  return lines.join('\n') + '\n'
}

export const wyzeBridgeService = {
  async checkStatus(): Promise<BridgeStatus> {
    if (await useHelper()) {
      try {
        const { stdout } = await helper('status')
        const status = stdout.trim()
        return isBridgeStatus(status) ? status : 'docker-unavailable'
      } catch {
        return 'docker-unavailable'
      }
    }

    try {
      const { stdout } = await execFileAsync('docker', [
        'inspect', '--format={{.State.Running}}', CONTAINER
      ])
      return stdout.trim() === 'true' ? 'running' : 'stopped'
    } catch (err: any) {
      if (err.code === 'ENOENT') return 'docker-unavailable'
      // Docker changed the capitalisation of this message ("No such object"
      // before v29, "no such object" since), so match it case-insensitively.
      // Missing it reads as docker-unavailable and the bridge never gets created.
      if (/no such (object|container)/i.test(String(err.stderr ?? ''))) return 'not-found'
      return 'docker-unavailable'
    }
  },

  async start(email: string, password: string, apiId: string, apiKey: string): Promise<void> {
    let status = await this.checkStatus()
    if (status === 'docker-unavailable') throw new Error('Docker is not installed or not running')

    // mrlt8/wyze-bridge requires API_ID + API_KEY since Wyze deprecated plain
    // email/password login. Get these from https://developer-api-console.wyze.com/
    const env: Record<string, string> = {
      WYZE_EMAIL: email,
      WYZE_PASSWORD: password,
    }
    if (apiId)  env.API_ID  = apiId
    if (apiKey) env.API_KEY = apiKey

    // The helper does the whole dance itself (reuse, recreate on stale port
    // bindings, or create fresh), so hand it the credentials and let it decide.
    if (await useHelper()) {
      if (status === 'running') return
      await startViaHelper(env)
      return
    }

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
    // Credentials go through an env file rather than -e flags so they stay out
    // of the process argument list, which any local user can read.
    const envDir  = await mkdtemp(join(tmpdir(), 'cd-wyze-'))
    const envPath = join(envDir, 'bridge.env')
    try {
      await writeFile(envPath, envFileBody(env), { mode: 0o600 })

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
    if (await useHelper()) {
      try {
        await helper('stop')
      } catch { /* ignore */ }
      return
    }
    try {
      await execFileAsync('docker', ['stop', CONTAINER])
    } catch { /* ignore */ }
  },

  async remove(): Promise<void> {
    if (await useHelper()) {
      try {
        await helper('remove')
      } catch { /* ignore */ }
      return
    }
    try {
      await execFileAsync('docker', ['rm', '-f', CONTAINER])
    } catch { /* ignore */ }
  },

  /** Called on app launch — silently starts bridge if credentials are stored. */
  async ensureRunning(email: string, password: string, apiId: string, apiKey: string): Promise<void> {
    if (!email || !password) return
    try {
      let status = await this.checkStatus()
      if (status === 'docker-unavailable') return

      if (await useHelper()) {
        if (status !== 'running') await this.start(email, password, apiId, apiKey)
        return
      }

      if (status !== 'not-found' && await hasNonLoopbackBindings()) {
        await this.remove()
        status = 'not-found'
      }
      if (status === 'stopped') await execFileAsync('docker', ['start', CONTAINER])
      if (status === 'not-found') await this.start(email, password, apiId, apiKey)
    } catch { /* don't crash app if Docker missing */ }
  }
}
