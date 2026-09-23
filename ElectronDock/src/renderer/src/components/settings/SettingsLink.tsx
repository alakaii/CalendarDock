import type { ReactNode } from 'react'
import { useUIStore } from '../../store/ui.slice'
import type { SettingsCategory, SettingsTabOf } from './settingsNav'

interface SettingsLinkProps<C extends SettingsCategory> {
  category: C
  tab: SettingsTabOf<C>
  children: ReactNode
  className?: string
  /** Runs after navigating, e.g. to close the modal or overlay the link sits in. */
  onNavigate?: () => void
}

/**
 * Inline, touch-sized link that jumps straight to a Settings category and tab.
 * Used by empty states and hints ("Set up in Settings › Home Systems › Sprinklers").
 */
export default function SettingsLink<C extends SettingsCategory>({ category, tab, children, className, onNavigate }: SettingsLinkProps<C>) {
  const openSettings = useUIStore((s) => s.openSettings)

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation()
        openSettings(category, tab)
        onNavigate?.()
      }}
      className={`inline-flex items-center min-h-[44px] px-1 font-semibold underline-offset-2 hover:underline ${className ?? ''}`}
      style={{ color: '#3b82f6' }}
    >
      {children}
    </button>
  )
}
