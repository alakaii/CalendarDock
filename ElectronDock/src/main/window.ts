import { BrowserWindow, shell, screen } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { is } from '@electron-toolkit/utils'

// The one document this app is ever supposed to display: the Vite dev server
// in dev, the bundled index.html in a packaged build. Computed once at module
// load so every check below compares against the same string.
const rendererUrl =
  is.dev && process.env['ELECTRON_RENDERER_URL']
    ? process.env['ELECTRON_RENDERER_URL']
    : pathToFileURL(join(__dirname, '../renderer/index.html')).href

/**
 * True when `url` points at our own renderer document.
 *
 * In dev any same-origin URL counts, so Vite HMR full reloads still work. In a
 * packaged build the comparison is against the index.html path only, ignoring
 * query and hash so cache-busting params and in-page anchors still match.
 *
 * Pass `originOnly` for callers that receive a bare origin rather than a full
 * URL (a file:// document reports its origin as the string 'file://').
 */
export function isAppUrl(url: string | null | undefined, originOnly = false): boolean {
  if (!url) return false

  let parsed: URL
  let allowed: URL
  try {
    parsed = new URL(url)
    allowed = new URL(rendererUrl)
  } catch {
    return false
  }

  if (allowed.protocol !== 'file:') {
    return parsed.origin === allowed.origin
  }
  if (parsed.protocol !== 'file:') return false
  // Every file:// document shares the opaque origin 'file://', so an
  // origin-only caller can't distinguish further than the scheme.
  return originOnly ? true : parsed.pathname === allowed.pathname
}

export function createWindow(): BrowserWindow {
  // Use the primary display's actual resolution — works correctly on the
  // 1920×1080 kiosk and still opens a sensible window in dev on other machines
  const { width, height } = screen.getPrimaryDisplay().workAreaSize

  const win = new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    kiosk: !is.dev,      // True kiosk mode in production: fullscreen + no OS chrome
    fullscreen: !is.dev, // Belt-and-suspenders alongside kiosk
    autoHideMenuBar: true,
    backgroundColor: '#111827', // gray-900 — prevents white flash on load
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,     // Preload only uses contextBridge/ipcRenderer, no Node APIs
      webSecurity: true,
      zoomFactor: 1.0,   // Native 1:1 pixel ratio — no browser zoom
    }
  })

  win.on('ready-to-show', () => {
    win.show()
  })

  // Keep the window pinned to our own document. This also covers a file
  // dropped onto the window, which Chromium would otherwise navigate to.
  const blockForeignNavigation = (event: { preventDefault: () => void }, url: string): void => {
    if (isAppUrl(url)) return
    event.preventDefault()
    console.warn('[window] blocked navigation to', url)
  }
  win.webContents.on('will-navigate', blockForeignNavigation)
  win.webContents.on('will-redirect', blockForeignNavigation)

  // Open external links in the system browser, not Electron. Anything that
  // isn't a plain web URL is dropped rather than handed to the OS.
  win.webContents.setWindowOpenHandler(({ url }) => {
    let parsed: URL | null = null
    try {
      parsed = new URL(url)
    } catch {
      parsed = null
    }
    if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
      shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // Load the renderer
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return win
}
