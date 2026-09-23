import type { ComponentType } from 'react'
import { useUIStore } from '../../store/ui.slice'
import SettingsTabs from '../settings/SettingsTabs'
import type { SettingsCategory, SettingsTabOf } from '../settings/settingsNav'
// General
import AppearanceSettings from '../settings/general/AppearanceSettings'
import ImagesSettings from '../settings/general/ImagesSettings'
import ClocksSettings from '../settings/ClocksSettings'
import WeatherSettings from '../settings/WeatherSettings'
// Calendar
import CalendarVisibilitySettings from '../settings/calendar/CalendarVisibilitySettings'
import CalendarViewSettings from '../settings/calendar/CalendarViewSettings'
import GoogleConnection from '../settings/calendar/GoogleConnection'
// Photos
import PhotoSourcesSettings from '../settings/photos/PhotoSourcesSettings'
import SlideshowSettings from '../settings/photos/SlideshowSettings'
import DropboxConnection from '../settings/photos/DropboxConnection'
import PhotoSyncSettings from '../settings/photos/PhotoSyncSettings'
// Household
import ChoresSettings from '../settings/ChoresSettings'
import MealsSettings from '../settings/MealsSettings'
import ListsSettings from '../settings/ListsSettings'
// Cameras
import CameraSettings from '../settings/CameraSettings'
import RingSettings from '../settings/RingSettings'
// Home Systems
import TeslaSettings from '../settings/TeslaSettings'
import SprinklerSettings from '../settings/SprinklerSettings'
import WaterHeaterSettings from '../settings/WaterHeaterSettings'
// Slideshow Standby
import StandbyGeneralSettings from '../settings/standby/StandbyGeneralSettings'
import StandbyWidgetsSettings from '../settings/standby/StandbyWidgetsSettings'
// Sleep Mode
import DeepSleepSettings from '../settings/sleep/DeepSleepSettings'
import CameraWakeSettings from '../settings/sleep/CameraWakeSettings'
import CalibrationSettings from '../settings/sleep/CalibrationSettings'
// System
import UpdatesSettings from '../settings/UpdatesSettings'
import ActivityLog from '../settings/ActivityLog'

interface SettingsTabConfig<C extends SettingsCategory> {
  id: SettingsTabOf<C>
  label: string
  Component: ComponentType
}

interface SettingsCategoryConfig<C extends SettingsCategory> {
  id: C
  label: string
  icon: string
  tabs: SettingsTabConfig<C>[]
}

/** One entry per category; the mapped type ties each tab id to its own category. */
type AnyCategoryConfig = { [C in SettingsCategory]: SettingsCategoryConfig<C> }[SettingsCategory]

const categories: AnyCategoryConfig[] = [
  {
    id: 'general', label: 'General', icon: '⚙️',
    tabs: [
      { id: 'appearance', label: 'Appearance', Component: AppearanceSettings },
      { id: 'images',     label: 'Images',     Component: ImagesSettings },
      { id: 'clocks',     label: 'Clocks',     Component: ClocksSettings },
      { id: 'weather',    label: 'Weather',    Component: WeatherSettings },
    ],
  },
  {
    id: 'calendar', label: 'Calendar', icon: '📅',
    tabs: [
      { id: 'visibility', label: 'Visibility', Component: CalendarVisibilitySettings },
      { id: 'view',       label: 'View',       Component: CalendarViewSettings },
      { id: 'connection', label: 'Connection', Component: GoogleConnection },
    ],
  },
  {
    id: 'photos', label: 'Photos', icon: '🖼',
    tabs: [
      { id: 'sources',    label: 'Sources',    Component: PhotoSourcesSettings },
      { id: 'slideshow',  label: 'Slideshow',  Component: SlideshowSettings },
      { id: 'connection', label: 'Connection', Component: DropboxConnection },
      { id: 'sync',       label: 'Sync',       Component: PhotoSyncSettings },
    ],
  },
  {
    id: 'household', label: 'Household', icon: '🏠',
    tabs: [
      { id: 'chores', label: 'Chores', Component: ChoresSettings },
      { id: 'meals',  label: 'Meals',  Component: MealsSettings },
      { id: 'lists',  label: 'Lists',  Component: ListsSettings },
    ],
  },
  {
    id: 'cameras', label: 'Cameras', icon: '📹',
    tabs: [
      { id: 'wyze', label: 'Wyze', Component: CameraSettings },
      { id: 'ring', label: 'Ring', Component: RingSettings },
    ],
  },
  {
    id: 'home', label: 'Home Systems', icon: '🔌',
    tabs: [
      { id: 'powerwall',   label: 'Powerwall',    Component: TeslaSettings },
      { id: 'sprinklers',  label: 'Sprinklers',   Component: SprinklerSettings },
      { id: 'waterheater', label: 'Water Heater', Component: WaterHeaterSettings },
    ],
  },
  {
    id: 'standby', label: 'Slideshow Standby', icon: '💤',
    tabs: [
      { id: 'general', label: 'General', Component: StandbyGeneralSettings },
      { id: 'widgets', label: 'Widgets', Component: StandbyWidgetsSettings },
    ],
  },
  {
    id: 'sleep', label: 'Sleep Mode', icon: '🌙',
    tabs: [
      { id: 'deepsleep',   label: 'Deep Sleep',  Component: DeepSleepSettings },
      { id: 'camerawake',  label: 'Camera Wake', Component: CameraWakeSettings },
      { id: 'calibration', label: 'Calibration', Component: CalibrationSettings },
    ],
  },
  {
    id: 'system', label: 'System', icon: '🛠',
    tabs: [
      { id: 'updates',  label: 'Updates',      Component: UpdatesSettings },
      { id: 'activity', label: 'Activity Log', Component: ActivityLog },
    ],
  },
]

export default function SettingsPage() {
  const settingsCategory    = useUIStore((s) => s.settingsCategory)
  const settingsTabs        = useUIStore((s) => s.settingsTabs)
  const setSettingsCategory = useUIStore((s) => s.setSettingsCategory)
  const setSettingsTab      = useUIStore((s) => s.setSettingsTab)

  const category = categories.find((c) => c.id === settingsCategory) ?? categories[0]
  const tabs: SettingsTabConfig<SettingsCategory>[] = category.tabs
  // Fall back to the first tab if the remembered id is somehow not in this category.
  const activeTab = tabs.find((t) => t.id === settingsTabs[category.id]) ?? tabs[0]
  const ActiveComponent = activeTab.Component

  return (
    <div className="flex h-full overflow-hidden" style={{ background: 'var(--bg-base)' }}>

      {/* Sidebar: categories */}
      <nav
        className="w-48 flex flex-col flex-shrink-0 py-2 overflow-y-auto"
        style={{ background: 'var(--bg-surface)', borderRight: '1px solid var(--border)' }}
      >
        {categories.map((item) => (
          <button
            key={item.id}
            onClick={() => setSettingsCategory(item.id)}
            className={`
              flex items-center gap-3 px-4 py-3 text-sm font-medium text-left
              transition-colors min-h-[48px]
            `}
            style={{
              background: category.id === item.id ? 'rgba(59,130,246,0.12)' : 'transparent',
              color: category.id === item.id ? '#3b82f6' : 'var(--text-primary)',
            }}
          >
            <span className="text-base">{item.icon}</span>
            {item.label}
          </button>
        ))}
      </nav>

      {/* Content: category title, tab strip, active tab */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden" style={{ color: 'var(--text-primary)' }}>
        <div className="flex-shrink-0 px-6 pt-5 pb-3" style={{ background: 'var(--bg-surface)' }}>
          <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>{category.label}</h2>
        </div>

        <SettingsTabs
          tabs={tabs}
          active={activeTab.id}
          onChange={(id) => setSettingsTab(category.id, id)}
        />

        {/* key remounts the scroll area per tab so each tab opens scrolled to the top */}
        <div key={`${category.id}/${activeTab.id}`} className="flex-1 overflow-y-auto p-6">
          <ActiveComponent />
        </div>
      </div>
    </div>
  )
}
