/**
 * Horizontal tab strip that sits across the top of the settings content panel,
 * one tab per sub-section of the selected sidebar category. Scrolls sideways
 * when the tabs do not fit; the active tab uses the same blue accent as the
 * settings sidebar plus an underline.
 */

export interface SettingsTabItem<T extends string = string> {
  id: T
  label: string
}

interface SettingsTabsProps<T extends string> {
  tabs: readonly SettingsTabItem<T>[]
  active: T
  onChange: (id: T) => void
}

export default function SettingsTabs<T extends string>({ tabs, active, onChange }: SettingsTabsProps<T>) {
  return (
    <div
      role="tablist"
      className="flex flex-shrink-0 overflow-x-auto px-4 gap-1"
      style={{
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border)',
        scrollbarWidth: 'none',
      }}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === active
        return (
          <button
            key={tab.id}
            role="tab"
            aria-selected={isActive}
            onClick={() => onChange(tab.id)}
            className="flex-shrink-0 px-5 text-sm font-medium whitespace-nowrap transition-colors min-h-[48px] rounded-t-lg"
            style={{
              background: isActive ? 'rgba(59,130,246,0.12)' : 'transparent',
              color: isActive ? '#3b82f6' : 'var(--text-secondary)',
              // Inset shadow draws the underline without shifting layout.
              boxShadow: isActive ? 'inset 0 -3px 0 #3b82f6' : 'none',
            }}
          >
            {tab.label}
          </button>
        )
      })}
    </div>
  )
}
