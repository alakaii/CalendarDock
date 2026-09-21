// Tesla Powerwall — local Gateway access via TEDAPI (direct Wi-Fi connect).
//
// This is the "Direct connect (Wi-Fi)" alternative to the Fleet API (cloud)
// path in tesla.service.ts. PW3 firmware locks the TEDAPI endpoint to clients
// associated to the Powerwall's own access point (TeslaPW_… → 192.168.91.1),
// so this only works when the machine running CalendarDock is on that AP.
//
// Protocol (ported from jasonacox/pypowerwall's tedapi module):
//   GET  https://<host>/tedapi/din   → device id (text, HTTP Basic auth)
//   POST https://<host>/tedapi/v1    → protobuf request, protobuf response
// Auth is HTTP Basic with username "Tesla_Energy_Device" and the Gateway
// Wi-Fi password. The cert is self-signed, so chain verification is off and
// the gateway is identified by a pinned certificate fingerprint instead (see
// the agent comment below).
//
// We hand-roll the tiny slice of protobuf we need (no dependency): the request
// nests a fixed GraphQL "DeviceControllerQuery" plus an opaque `code` blob
// (both extracted verbatim into tedapi-query.ts); the response carries a JSON
// string we pull back out and map to the same TeslaEnergyStatus shape the
// Fleet API path produces — TEDAPI's meterAggregates use the *same* sign
// convention as the cloud (battery negative = charging, site positive =
// importing), so no sign flips are needed.

import https from 'https'
import type { Socket } from 'net'
import type { TLSSocket } from 'tls'
import { gunzipSync } from 'zlib'
import type { TeslaEnergyStatus } from '../../preload/types'
import { STATUS_QUERY, STATUS_CODE_HEX } from './tedapi-query'

const TEDAPI_USER = 'Tesla_Energy_Device'
const REQUEST_TIMEOUT_MS = 6000

/**
 * Ceiling for a single gateway response, applied both to the bytes we read off
 * the socket and to the gunzip output. Real status/config payloads are tens of
 * kilobytes, so this only ever trips on a malfunctioning or unexpected peer.
 */
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

/** Hostname or dotted IPv4, optional :port. No scheme, path, or userinfo. */
const HOST_RE = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/
/** Bracketed IPv6 literal, optional :port, e.g. [fd00::1]:443. */
const HOST_IPV6_RE = /^\[[0-9A-Fa-f:.]{2,45}\](:\d{1,5})?$/

// The gateway's certificate is self-signed, so the usual chain check can never
// pass and is turned off. Identity is established instead by trust-on-first-use
// pinning: request() reads the peer certificate's SHA-256 fingerprint before it
// sends anything, the caller stores the first one it sees after a fully
// successful exchange (see tesla.service.ts), and every later connection must
// present the same fingerprint or the request is abandoned. keepAlive so
// back-to-back din+status reuse one socket; a reused socket carries the same
// certificate, which the same check re-reads. This agent is used only by
// request() below, which only ever talks to the configured Powerwall gateway;
// nothing else in the app shares it.
//
// maxCachedSessions: 0 matters for the check. With the agent's TLS session
// cache on, a second *fresh* connection resumes the earlier session, the peer
// never re-sends its certificate, and getPeerCertificate() comes back empty,
// which would leave nothing to compare the pin against. Turning resumption off
// makes every new connection do a full handshake that carries the certificate.
// The cost is negligible here: steady-state polling reuses the kept-alive
// socket, which skips the handshake entirely.
const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxCachedSessions: 0 })

/** Stable code on the error thrown when the gateway presents a different certificate. */
export const GATEWAY_CERT_CHANGED = 'GATEWAY_CERT_CHANGED'

/**
 * Thrown when the gateway's certificate does not match the pinned one. The
 * request is abandoned before any part of it (including the Authorization
 * header) reaches the peer.
 */
export class GatewayCertChangedError extends Error {
  readonly code = GATEWAY_CERT_CHANGED
  constructor(message: string) {
    super(message)
    this.name = 'GatewayCertChangedError'
  }
}

const CERT_CHANGED_MESSAGE =
  "The Powerwall gateway's certificate changed since it was first connected, so the request was not sent. " +
  'If the gateway was replaced or had a firmware reset, re-trust it in Settings → Powerwall.'

/** Colons stripped, uppercased: the form fingerprints are compared in. */
function normalizeFingerprint(fp: string): string {
  return (fp ?? '').replace(/:/g, '').toUpperCase()
}

/**
 * Split the configured gateway address into hostname + port, rejecting
 * anything that isn't a plain hostname/IP with an optional port (no scheme,
 * no path, no userinfo). Any range is allowed, since installs vary.
 */
function parseHost(host: string): { hostname: string; port: number } {
  const h = (host ?? '').trim()
  const bad = new Error(
    'Invalid Powerwall gateway address. Use a hostname or IP with an optional port, ' +
    'for example 192.168.91.1, with no http:// prefix and no path.',
  )
  if (!h || !(HOST_RE.test(h) || HOST_IPV6_RE.test(h))) throw bad

  let hostname = h
  let port = 443
  const colon = h.lastIndexOf(':')
  const bracket = h.lastIndexOf(']')
  if (colon > bracket && colon > 0) {
    hostname = h.slice(0, colon)
    port = Number(h.slice(colon + 1))
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw bad
  }
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1)  // node wants the bare IPv6 literal
  }
  return { hostname, port }
}

// ── Minimal protobuf writer ──────────────────────────────────────────────────
// Only the field types we emit: varint (int32), length-delimited (string/bytes/
// nested message). Field numbers come from pypowerwall's tedapi.proto.

class PbWriter {
  private chunks: Buffer[] = []

  private varint(n: number): void {
    const bytes: number[] = []
    let value = n
    while (value >= 0x80) {
      bytes.push((value % 0x80) | 0x80)
      value = Math.floor(value / 0x80)
    }
    bytes.push(value)
    this.chunks.push(Buffer.from(bytes))
  }

  private tag(field: number, wire: number): void {
    this.varint(field * 8 + wire)
  }

  int32(field: number, value: number): this {
    this.tag(field, 0)
    this.varint(value)
    return this
  }

  bytes(field: number, buf: Buffer): this {
    this.tag(field, 2)
    this.varint(buf.length)
    this.chunks.push(buf)
    return this
  }

  string(field: number, s: string): this {
    return this.bytes(field, Buffer.from(s, 'utf8'))
  }

  message(field: number, w: PbWriter): this {
    return this.bytes(field, w.finish())
  }

  finish(): Buffer {
    return Buffer.concat(this.chunks)
  }
}

// ── Minimal protobuf reader ──────────────────────────────────────────────────
// Parses one message into field-number → values. Unknown fields are skipped,
// so firmware adding fields never breaks us.

type PbValue = Buffer | number
type PbFields = Map<number, PbValue[]>

function readVarint(buf: Buffer, pos: number): [number, number] {
  let result = 0
  let shift = 1
  let p = pos
  for (;;) {
    if (p >= buf.length) throw new Error('truncated varint')
    const b = buf[p++]
    result += (b & 0x7f) * shift
    if ((b & 0x80) === 0) break
    shift *= 128
  }
  return [result, p]
}

function parseMessage(buf: Buffer): PbFields {
  const out: PbFields = new Map()
  let pos = 0
  while (pos < buf.length) {
    let key: number
    ;[key, pos] = readVarint(buf, pos)
    const field = Math.floor(key / 8)
    const wire = key % 8
    let val: PbValue
    if (wire === 0) {
      ;[val, pos] = readVarint(buf, pos)
    } else if (wire === 2) {
      let len: number
      ;[len, pos] = readVarint(buf, pos)
      val = buf.subarray(pos, pos + len)
      pos += len
    } else if (wire === 1) {
      val = buf.subarray(pos, pos + 8)
      pos += 8
    } else if (wire === 5) {
      val = buf.subarray(pos, pos + 4)
      pos += 4
    } else {
      throw new Error(`unsupported wire type ${wire}`)
    }
    const arr = out.get(field)
    if (arr) arr.push(val)
    else out.set(field, [val])
  }
  return out
}

function subMessage(fields: PbFields | undefined, field: number): PbFields | undefined {
  const v = fields?.get(field)?.[0]
  return v instanceof Buffer ? parseMessage(v) : undefined
}

function subString(fields: PbFields | undefined, field: number): string | undefined {
  const v = fields?.get(field)?.[0]
  return v instanceof Buffer ? v.toString('utf8') : undefined
}

// ── Request builders ─────────────────────────────────────────────────────────

function envelope(din: string): PbWriter {
  const sender = new PbWriter().int32(3, 1)        // Participant.local = 1
  const recipient = new PbWriter().string(1, din)  // Participant.din
  return new PbWriter()
    .int32(1, 1)                 // deliveryChannel = 1
    .message(2, sender)          // sender
    .message(3, recipient)       // recipient
}

function buildStatusRequest(din: string): Buffer {
  const payload = new PbWriter().int32(1, 1).string(2, STATUS_QUERY)  // PayloadString{value:1,text:query}
  const b = new PbWriter().string(1, '{}')                            // StringValue{value:"{}"}
  const send = new PbWriter()
    .int32(1, 2)                                  // num = 2
    .message(2, payload)                          // payload
    .bytes(3, Buffer.from(STATUS_CODE_HEX, 'hex'))// code
    .message(4, b)                                // b
  const query = new PbWriter().message(1, send)   // QueryType.send
  const env = envelope(din).message(16, query)    // MessageEnvelope.payload
  const tail = new PbWriter().int32(1, 1)
  return new PbWriter().message(1, env).message(2, tail).finish()
}

function buildConfigRequest(din: string): Buffer {
  const send = new PbWriter().int32(1, 1).string(2, 'config.json')  // PayloadConfigSend{num:1,file}
  const config = new PbWriter().message(1, send)                    // ConfigType.send
  const env = envelope(din).message(15, config)                     // MessageEnvelope.config
  const tail = new PbWriter().int32(1, 1)
  return new PbWriter().message(1, env).message(2, tail).finish()
}

// ── Response parsers ─────────────────────────────────────────────────────────

function parseStatusResponse(buf: Buffer): any {
  // Message(1) → MessageEnvelope.payload(16) → QueryType.recv(2) → PayloadString.text(2)
  const root = parseMessage(buf)
  const env = subMessage(root, 1)
  const query = subMessage(env, 16)
  const recv = subMessage(query, 2)
  const text = subString(recv, 2)
  if (!text) throw new Error('TEDAPI status response missing payload')
  return JSON.parse(text)
}

function parseConfigResponse(buf: Buffer): any {
  // Message(1) → MessageEnvelope.config(15) → ConfigType.recv(2) → PayloadConfigRecv.file(1)
  //            → ConfigString.text(100)
  const root = parseMessage(buf)
  const env = subMessage(root, 1)
  const config = subMessage(env, 15)
  const recv = subMessage(config, 2)
  const file = subMessage(recv, 1)
  const text = subString(file, 100)
  if (!text) throw new Error('TEDAPI config response missing payload')
  return JSON.parse(text)
}

// ── HTTP transport ───────────────────────────────────────────────────────────

function authHeader(pwd: string): string {
  return 'Basic ' + Buffer.from(`${TEDAPI_USER}:${pwd}`).toString('base64')
}

function maybeGunzip(buf: Buffer): Buffer {
  // Firmware 25.42.2+ gzip-compresses TEDAPI responses (magic 1f 8b).
  if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    // maxOutputLength bounds how far a small compressed body can expand;
    // zlib throws ERR_BUFFER_TOO_LARGE past it, which we surface as a normal
    // request failure rather than letting the decode run away.
    try {
      return gunzipSync(buf, { maxOutputLength: MAX_RESPONSE_BYTES })
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw new Error('Powerwall gateway response was too large to decode.')
      }
      /* not really gzip, fall through to raw */
    }
  }
  return buf
}

/** A completed gateway exchange plus the certificate the peer presented. */
interface GatewayResponse {
  body: Buffer
  /** SHA-256 of the peer certificate, colon-separated uppercase hex. */
  fingerprint: string
}

/**
 * One request to the gateway.
 *
 * `pinnedFingerprint` is supplied by the caller (this module never reads
 * settings). Empty means "nothing pinned for this host yet": the request goes
 * ahead and the observed fingerprint comes back so the caller can record it.
 * A non-empty pin must match what the gateway presents, or the request is
 * abandoned with a GatewayCertChangedError.
 *
 * Ordering matters here. Node buffers the request head until the first write()
 * or end(), so neither is called until the certificate has been read and
 * accepted: on a mismatch the socket is destroyed with the Authorization header
 * still unsent. For a fresh socket the certificate is available at
 * 'secureConnect'; for a socket the keep-alive agent handed back the handshake
 * is already done, so it is read straight away.
 */
function request(
  host: string,
  pwd: string,
  path: string,
  method: 'GET' | 'POST',
  pinnedFingerprint: string,
  body?: Buffer,
): Promise<GatewayResponse> {
  const { hostname, port } = parseHost(host)
  const pin = normalizeFingerprint(pinnedFingerprint)
  return new Promise((resolve, reject) => {
    let settled = false
    /** Colon-separated form of the certificate this exchange ran against. */
    let observed = ''
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      reject(err)
    }
    const done = (result: GatewayResponse): void => {
      if (settled) return
      settled = true
      resolve(result)
    }

    const req = https.request(
      {
        host: hostname,
        port,
        path,
        method,
        agent,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Authorization: authHeader(pwd),
          'Content-Type': 'application/octet-string',
          ...(body ? { 'Content-Length': body.length } : {}),
        },
      },
      (res) => {
        // Re-read the certificate off the response socket before a single byte
        // of the body is trusted. It is the same socket the pre-send check ran
        // against, so this only ever fires if the peer swapped certificates
        // mid-connection.
        const resCert = (res.socket as TLSSocket | undefined)?.getPeerCertificate?.()
        const resFp = normalizeFingerprint(resCert?.fingerprint256 ?? '')
        if (!resFp || resFp !== normalizeFingerprint(observed)) {
          res.socket?.destroy()
          req.destroy()
          fail(new GatewayCertChangedError(CERT_CHANGED_MESSAGE))
          return
        }

        const status = res.statusCode ?? 0
        const parts: Buffer[] = []
        let received = 0
        let overflowed = false
        res.on('data', (c: Buffer) => {
          if (overflowed) return
          received += c.length
          if (received > MAX_RESPONSE_BYTES) {
            // Stop reading rather than buffering an unbounded body.
            overflowed = true
            parts.length = 0
            req.destroy()
            fail(new Error('Powerwall gateway sent an unexpectedly large response, so the request was aborted.'))
            return
          }
          parts.push(c)
        })
        res.on('end', () => {
          if (overflowed) return
          let raw: Buffer
          try {
            raw = maybeGunzip(Buffer.concat(parts))
          } catch (err) {
            fail(err as Error)
            return
          }
          if (status === 403) {
            fail(new Error('Powerwall rejected the Gateway password (403). Check the password on the gateway sticker.'))
          } else if (status === 429 || status === 503) {
            fail(new Error('Powerwall is rate-limiting requests — try again in a few minutes.'))
          } else if (status !== 200) {
            fail(new Error(`Powerwall gateway returned HTTP ${status}.`))
          } else {
            done({ body: raw, fingerprint: observed })
          }
        })
      },
    )

    // Certificate check, then send. Nothing is written to the socket above this
    // point, so an unexpected certificate costs the peer nothing.
    req.on('socket', (socket: Socket) => {
      const tlsSocket = socket as TLSSocket
      if (typeof tlsSocket.getPeerCertificate !== 'function') {
        socket.destroy()
        req.destroy()
        fail(new Error('The connection to the Powerwall gateway is not a TLS connection.'))
        return
      }

      const checkThenSend = (): void => {
        if (settled) return
        const cert = tlsSocket.getPeerCertificate()
        const fingerprint = cert?.fingerprint256 ?? ''
        if (!normalizeFingerprint(fingerprint)) {
          socket.destroy()
          req.destroy()
          fail(new Error('The Powerwall gateway did not present a certificate, so the request was not sent.'))
          return
        }
        if (pin && normalizeFingerprint(fingerprint) !== pin) {
          // Abandon before the head (which carries the gateway password) is
          // flushed, and drop the socket so the agent cannot hand it out again.
          socket.destroy()
          req.destroy()
          fail(new GatewayCertChangedError(CERT_CHANGED_MESSAGE))
          return
        }
        observed = fingerprint
        if (body) req.write(body)
        req.end()
      }

      // A socket the agent reused has already finished its handshake, so the
      // certificate is readable now and 'secureConnect' will not fire again.
      const existing = tlsSocket.getPeerCertificate()
      if (!socket.connecting && existing && existing.fingerprint256) checkThenSend()
      else tlsSocket.once('secureConnect', checkThenSend)
    })

    req.on('timeout', () => {
      req.destroy(new Error(
        `Timed out reaching the Powerwall gateway at ${host}. The kiosk must be connected to the Powerwall's Wi-Fi (TeslaPW_…).`,
      ))
    })
    req.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED' || err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' || err.code === 'ETIMEDOUT') {
        fail(new Error(
          `Can't reach the Powerwall gateway at ${host}. The kiosk must be connected to the Powerwall's Wi-Fi (TeslaPW_…).`,
        ))
      } else {
        fail(err)
      }
    })
    // The body/end() pair lives in checkThenSend() above, not here: calling
    // either one flushes the request head.
  })
}

// ── DIN cache ────────────────────────────────────────────────────────────────
// The DIN is stable for a given gateway; cache it per host so the steady-state
// poll is a single POST. Cleared automatically on any failure.

let cachedDin: { host: string; din: string } | null = null

async function getDin(host: string, pwd: string, pin: string): Promise<string> {
  if (cachedDin && cachedDin.host === host) return cachedDin.din
  const { body } = await request(host, pwd, '/tedapi/din', 'GET', pin)
  const din = body.toString('utf8').trim()
  if (!din) throw new Error('Powerwall gateway returned an empty DIN.')
  cachedDin = { host, din }
  return din
}

function clearDinCache(): void {
  cachedDin = null
}

// ── Mapping → TeslaEnergyStatus ──────────────────────────────────────────────

/** Round watts to one decimal of kW — identical to the Fleet path's powerToKw. */
function powerToKw(watts: unknown): number {
  if (typeof watts !== 'number' || !isFinite(watts)) return 0
  return Math.round(watts / 100) / 10
}

function mapGridStatus(status: any): TeslaEnergyStatus['gridStatus'] {
  const alerts = status?.control?.alerts?.active
  if (Array.isArray(alerts) && alerts.includes('SystemConnectedToGrid')) return 'up'
  const gs = status?.esCan?.bus?.ISLANDER?.ISLAND_GridConnection?.ISLAND_GridConnected
  if (gs === 'ISLAND_GridConnected_Connected') return 'up'
  if (gs) return 'down'
  return 'up' // unknown → assume up, matching the Fleet path's default
}

function mapStatus(status: any): TeslaEnergyStatus {
  const meters: any[] = Array.isArray(status?.control?.meterAggregates)
    ? status.control.meterAggregates
    : []
  const power: Record<string, number> = {}
  for (const m of meters) {
    if (m?.location) power[String(m.location).toUpperCase()] = m.realPowerW
  }

  const sys = status?.control?.systemStatus ?? {}
  const full = sys.nominalFullPackEnergyWh
  const remaining = sys.nominalEnergyRemainingWh
  const pct = full && remaining ? (remaining / full) * 100 : 0

  const blocks = status?.control?.batteryBlocks
  const batteryCount = Array.isArray(blocks) ? blocks.length : 0

  return {
    solarKw:      powerToKw(power.SOLAR),
    loadKw:       powerToKw(power.LOAD),
    batteryKw:    powerToKw(power.BATTERY),
    gridKw:       powerToKw(power.SITE),
    percentage:   Math.max(0, Math.min(100, Math.round(pct))),
    batteryCount,
    gridStatus:   mapGridStatus(status),
  }
}

// ── Public surface ───────────────────────────────────────────────────────────

export const tedapiService = {
  /**
   * Single live poll over the local gateway. One POST in steady state (DIN is
   * cached). Throws a user-readable error on auth/network failure.
   *
   * `pin` is the fingerprint already recorded for this host, or '' if none.
   * The returned `fingerprint` is what the gateway actually presented, and it
   * only comes back once the whole exchange succeeded, so a caller storing it
   * can never pin a failed or unauthenticated conversation.
   */
  async getStatus(
    host: string,
    pwd: string,
    pin = '',
  ): Promise<{ status: TeslaEnergyStatus; fingerprint: string }> {
    try {
      const din = await getDin(host, pwd, pin)
      const { body, fingerprint } = await request(host, pwd, '/tedapi/v1', 'POST', pin, buildStatusRequest(din))
      return { status: mapStatus(parseStatusResponse(body)), fingerprint }
    } catch (err) {
      // Drop the DIN cache so the next attempt re-handshakes cleanly.
      clearDinCache()
      throw err
    }
  },

  /**
   * Verify the host + password and return the site name (from config.json) so
   * the Settings panel can confirm which gateway it reached. Used by the
   * "Test connection" button — also primes the DIN cache. Same pin contract as
   * getStatus: the fingerprint is returned only after a successful, authorized
   * status fetch.
   */
  async testConnection(
    host: string,
    pwd: string,
    pin = '',
  ): Promise<{ siteName: string; din: string; fingerprint: string }> {
    try {
      const din = await getDin(host, pwd, pin)
      // A status fetch proves the full request/response path works.
      const { fingerprint } = await request(host, pwd, '/tedapi/v1', 'POST', pin, buildStatusRequest(din))
      let siteName = ''
      try {
        const cfg = await request(host, pwd, '/tedapi/v1', 'POST', pin, buildConfigRequest(din))
        siteName = parseConfigResponse(cfg.body)?.site_info?.site_name ?? ''
      } catch {
        /* site name is best-effort */
      }
      return { siteName, din, fingerprint }
    } catch (err) {
      clearDinCache()
      throw err
    }
  },

  /** Forget the cached DIN (e.g. when host/password change). */
  reset(): void {
    clearDinCache()
  },
}
