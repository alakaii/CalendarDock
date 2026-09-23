import { create } from 'zustand'
import type { AppPage } from '../../../preload/types'
import {
  DEFAULT_SETTINGS_CATEGORY,
  DEFAULT_SETTINGS_TABS,
  type SettingsCategory,
  type SettingsTabOf,
  type SettingsTabSelection,
} from '../components/settings/settingsNav'

type AppMode = 'app' | 'standby'
export type DayMode = 'passive' | 'active'
export type CalView = 'timeGridWeek' | 'dayGridMonth'

interface UIState {
  mode: AppMode
  activePage: AppPage
  dayMode: DayMode
  chipHiddenIds: Set<string>
  /**
   * Manual deep-sleep override. True after the user taps "Deep Sleep Now" in
   * Camera Wake settings — makes DisplayPowerManager treat the system as if
   * inside the deep-sleep time window, so the backlight goes off immediately
   * on entering standby instead of waiting passiveBacklightOffMinutes.
   * Clears on any of: a touch wake (mode → 'app'), the scheduled deep-sleep
   * window exiting (DisplayPowerManager), or sustained daytime motion outside
   * the window (CameraWatcher). Because touch is dead while the panel is dark,
   * the latter two are the only escape paths when the button is pressed and no
   * one ever taps the (unwakeable) screen.
   * StandbyOverlay MUST call setMode('app') — an invalid mode value would
   * skip this auto-clear and leave every later standby cutting the backlight
   * immediately.
   */
  forceDeepSleep: boolean
  /**
   * Timestamp (Date.now()) when forceDeepSleep was last set, or null while it
   * is unset. Read by CameraWatcher to enforce a press-immunity window: the
   * presser's own lingering presence must not instantly undo the button via
   * the motion escape path.
   */
  forceDeepSleepSetAt: number | null
  /**
   * Timestamp (Date.now()) of the last time the backlight was turned OFF, or
   * null while it is on. Written by DisplayPowerManager on every off/on
   * transition; read by StandbyOverlay to enforce a brief wake-immunity window
   * so a verification tap or power-transition phantom touch right after the
   * screen goes dark can't instantly wake it back up.
   */
  backlightOffAt: number | null
  /** Reactive calendar display state — updated by CalendarView, read by AppHeader */
  calendarDate: Date
  calendarView: CalView
  /**
   * True while the user is dragging the whitebox veil slider in Settings (plus a
   * short linger after release). Read by AppShell: on the settings page it mounts
   * a live CalendarView behind the settings UI and cuts out the right third so the
   * real calendar (with art + veil) shows through live. Set/cleared by
   * GeneralSettings' slider pointer handlers; a linger timer + pointer cancel/leave
   * guarantee it never gets stuck on.
   */
  whiteboxPreview: boolean
  /** Settings sidebar category currently shown on the settings page. */
  settingsCategory: SettingsCategory
  /** Last tab viewed in each settings category, restored when returning to it. */
  settingsTabs: SettingsTabSelection
  /** cause is an optional low-noise label for the journal (e.g. 'inactivity-timer'). */
  setMode: (mode: AppMode, cause?: string) => void
  setPage: (page: AppPage) => void
  setDayMode: (mode: DayMode) => void
  setForceDeepSleep: (force: boolean, cause?: string) => void
  setBacklightOffAt: (at: number | null) => void
  toggleChipHidden: (calendarId: string) => void
  setCalendarDate: (date: Date) => void
  setCalendarView: (view: CalView) => void
  setWhiteboxPreview: (active: boolean) => void
  setSettingsCategory: (category: SettingsCategory) => void
  setSettingsTab: <C extends SettingsCategory>(category: C, tab: SettingsTabOf<C>) => void
  /**
   * Navigate to the settings page, optionally jumping to a category and tab
   * (used by deep links such as "Settings › Home Systems › Sprinklers").
   * With no arguments it reopens wherever the user last was.
   */
  openSettings: <C extends SettingsCategory>(category?: C, tab?: SettingsTabOf<C>) => void
}

export const useUIStore = create<UIState>((set) => ({
  mode: 'app',
  activePage: 'calendar',
  dayMode: 'passive',
  chipHiddenIds: new Set(),
  forceDeepSleep: false,
  forceDeepSleepSetAt: null,
  backlightOffAt: null,
  calendarDate: new Date(),
  calendarView: 'timeGridWeek',
  whiteboxPreview: false,
  settingsCategory: DEFAULT_SETTINGS_CATEGORY,
  settingsTabs: DEFAULT_SETTINGS_TABS,
  // Mode change auto-clears the manual deep-sleep override on wake to 'app'.
  // Anything else (going back into standby on its own from the inactivity
  // timer) leaves the flag alone — but it should already be false there,
  // since only the explicit button sets it true.
  setMode: (mode: AppMode, cause?: string) =>
    set((s) => {
      if (mode === s.mode) return {}
      console.warn(`[standby] ${mode === 'standby' ? 'enter' : 'exit'} (cause: ${cause ?? 'unspecified'})`)
      if (mode === 'app' && s.forceDeepSleep) {
        console.warn('[standby] forceDeepSleep cleared (cause: wake-to-app)')
        return { mode, forceDeepSleep: false, forceDeepSleepSetAt: null }
      }
      return { mode }
    }),
  setPage: (page) => set({ activePage: page, mode: 'app' }),
  setDayMode: (dayMode) =>
    set((s) => {
      if (dayMode === s.dayMode) return {}
      console.warn(`[standby] dayMode ${dayMode} (room ${dayMode === 'active' ? 'occupied' : 'empty'})`)
      return { dayMode }
    }),
  // Stamp forceDeepSleepSetAt on set (drives CameraWatcher's press-immunity),
  // null it on clear. `cause` labels the journal for the clear paths
  // (window-exit, motion); a bare set logs without one.
  setForceDeepSleep: (forceDeepSleep, cause) => {
    if (forceDeepSleep) {
      console.warn('[standby] forceDeepSleep set')
      set({ forceDeepSleep: true, forceDeepSleepSetAt: Date.now() })
    } else {
      console.warn(`[standby] forceDeepSleep cleared (cause: ${cause ?? 'unspecified'})`)
      set({ forceDeepSleep: false, forceDeepSleepSetAt: null })
    }
  },
  setBacklightOffAt: (backlightOffAt) => set({ backlightOffAt }),
  toggleChipHidden: (calendarId) =>
    set((s) => {
      const next = new Set(s.chipHiddenIds)
      next.has(calendarId) ? next.delete(calendarId) : next.add(calendarId)
      return { chipHiddenIds: next }
    }),
  setCalendarDate: (calendarDate) => set({ calendarDate }),
  setCalendarView: (calendarView) => set({ calendarView }),
  setWhiteboxPreview: (whiteboxPreview) => set({ whiteboxPreview }),
  setSettingsCategory: (settingsCategory) => set({ settingsCategory }),
  setSettingsTab: (category, tab) =>
    set((s) => ({ settingsTabs: { ...s.settingsTabs, [category]: tab } })),
  openSettings: (category, tab) =>
    set((s) => ({
      activePage: 'settings',
      mode: 'app',
      ...(category ? { settingsCategory: category } : {}),
      ...(category && tab ? { settingsTabs: { ...s.settingsTabs, [category]: tab } } : {}),
    })),
}))
