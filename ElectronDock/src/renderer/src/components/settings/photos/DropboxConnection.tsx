import { useState, useEffect } from 'react'
import { useSettingsStore } from '../../../store/settings.slice'
import { TouchButton } from '../../shared/TouchButton'
import SettingsLink from '../SettingsLink'

const labelStyle = {
  color: 'var(--text-secondary)',
  fontSize: '0.8rem',
  fontWeight: 600 as const,
  textTransform: 'uppercase' as const,
  letterSpacing: '0.05em',
}

const cardStyle = {
  background: 'var(--card-bg)',
  border: '1px solid var(--card-border)',
  borderRadius: '0.75rem',
  padding: '1rem',
}

/** Photos › Connection: Dropbox account used by the photo sync. */
export default function DropboxConnection() {
  const loadSettings        = useSettingsStore((s) => s.loadFromMain)
  const dropboxAccountEmail = useSettingsStore((s) => s.dropboxAccountEmail)
  const dropboxAppKey       = useSettingsStore((s) => s.dropboxAppKey)

  const [appKeyInput, setAppKeyInput]       = useState(dropboxAppKey || '')
  const [connecting, setConnecting]         = useState(false)
  const [connectError, setConnectError]     = useState('')
  const [connected, setConnected]           = useState(false)
  const [connectedEmail, setConnectedEmail] = useState(dropboxAccountEmail || '')

  useEffect(() => {
    window.api.dropbox.getStatus().then((s) => {
      setConnected(s.connected)
      setConnectedEmail(s.email || '')
    })
  }, [])

  const handleConnect = async () => {
    if (!appKeyInput.trim()) { setConnectError('Enter your Dropbox App Key first.'); return }
    setConnecting(true)
    setConnectError('')
    try {
      const result = await window.api.dropbox.connect(appKeyInput.trim())
      setConnected(true)
      setConnectedEmail(result.email)
      await loadSettings()
    } catch (err) {
      setConnectError(err instanceof Error ? err.message : String(err))
    } finally {
      setConnecting(false)
    }
  }

  const handleDisconnect = async () => {
    await window.api.dropbox.disconnect()
    setConnected(false)
    setConnectedEmail('')
    await loadSettings()
  }

  return (
    <div className="space-y-4 max-w-xl">
      <div className="space-y-1">
        <p style={labelStyle}>Dropbox</p>
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Sync photos from a Dropbox folder for the slideshow.
        </p>
      </div>

      <div
        className="rounded-xl p-3 space-y-1.5"
        style={{ background: 'rgba(59,130,246,0.08)', border: '1px solid rgba(59,130,246,0.2)' }}
      >
        <p className="text-xs font-semibold text-blue-500">One-time Dropbox app setup</p>
        <ol className="text-xs space-y-1" style={{ color: 'var(--text-secondary)' }}>
          <li>1. Go to <span className="font-mono text-blue-400">dropbox.com/developers</span> → My Apps → Create app</li>
          <li>2. Choose <strong>Scoped access</strong> → <strong>Full Dropbox</strong> (or App folder)</li>
          <li>3. Under <strong>OAuth 2 → Redirect URIs</strong>, add exactly:</li>
        </ol>
        <div
          className="rounded-lg px-3 py-2 font-mono text-sm select-all"
          style={{ background: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
        >
          http://127.0.0.1:47391
        </div>
        <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
          4. Copy the <strong>App key</strong> from the Settings tab and paste it below.
        </p>
      </div>

      {!connected ? (
        /* ── Not connected ── */
        <div className="space-y-3">
          <div className="rounded-xl p-4 space-y-3" style={cardStyle}>
            <div>
              <p className="text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>App Key</p>
              <input
                type="text"
                placeholder="e.g. abc123xyz"
                value={appKeyInput}
                onChange={(e) => setAppKeyInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleConnect()}
                className="w-full rounded-lg px-3 py-2 text-sm font-mono"
                style={{ background: 'var(--bg-base)', border: '1px solid var(--border)', color: 'var(--text-primary)' }}
              />
            </div>
            {connectError && <p className="text-xs text-red-400">{connectError}</p>}
          </div>
          <TouchButton variant="primary" onClick={handleConnect} disabled={connecting} className="w-full">
            {connecting ? 'Opening browser…' : 'Connect Dropbox Account'}
          </TouchButton>
        </div>
      ) : (
        /* ── Connected ── */
        <div className="space-y-3">
          <div className="rounded-xl p-4 space-y-1" style={cardStyle}>
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-green-400 shrink-0" />
              <span className="text-sm font-medium" style={{ color: 'var(--text-primary)' }}>Connected</span>
              <span className="text-xs ml-auto font-mono" style={{ color: 'var(--text-secondary)' }}>{connectedEmail}</span>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Folder, photo count, and sync are managed in{' '}
              <SettingsLink category="photos" tab="sources">Photos › Sources</SettingsLink>.
            </p>
          </div>

          <TouchButton variant="destructive" onClick={handleDisconnect} className="w-full">
            Disconnect Dropbox
          </TouchButton>
        </div>
      )}
    </div>
  )
}
