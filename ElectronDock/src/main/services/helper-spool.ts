import { constants, promises as fsp } from 'fs'

/**
 * Directory the app writes the files it hands to the root helpers
 * (update.deb plus its .sig, and bridge.env). kiosk-bootstrap.sh creates it,
 * owned by the kiosk user with mode 0700, under a root-owned
 * /var/lib/calendardock.
 *
 * The helpers' sudoers rules name each path in full, with no wildcard,
 * because sudo-rs (the sudo on Ubuntu 25.10 and later) rejects wildcards in
 * command arguments and drops the whole rule. Those exact paths only work
 * from here, so callers must use the fixed file names below.
 */
export const HELPER_SPOOL_DIR = '/var/lib/calendardock/spool'
export const SPOOL_UPDATE_DEB = `${HELPER_SPOOL_DIR}/update.deb`
export const SPOOL_BRIDGE_ENV = `${HELPER_SPOOL_DIR}/bridge.env`

/**
 * True when the spool exists and this process can create files in it. A kiosk
 * that has not re-run the bootstrap has no spool, and callers then fall back
 * to the older private directory under /tmp, which its sudoers rule allows.
 */
export async function helperSpoolUsable(): Promise<boolean> {
  try {
    await fsp.access(HELPER_SPOOL_DIR, constants.W_OK | constants.X_OK)
    return true
  } catch {
    return false
  }
}
