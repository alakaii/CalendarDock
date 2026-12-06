import { useSettingsStore } from '../../store/settings.slice'
import { useGoogleTaskLists } from '../../hooks/useGoogleTasks'
import { useCalendars } from '../../hooks/useCalendars'
import type { MealsSource } from '../../../../preload/types'

const sectionLabelStyle = {
  color: 'var(--text-secondary)',
  fontSize: '0.8rem',
  fontWeight: 600,
  textTransform: 'uppercase' as const,
  letterSpacing: '0.05em',
}

/**
 * Meal source toggle plus, when "Google Calendar" is chosen, a picker of
 * writable calendars. The strip under the week view reads each day's
 * all-day event title from that calendar as the day's dinner.
 */
function MealsSourceSection({ accounts }: { accounts: { id: string; email: string }[] }) {
  const mealsSource            = useSettingsStore((s) => s.mealsSource)
  const setMealsSource         = useSettingsStore((s) => s.setMealsSource)
  const mealsCalendarAccountId = useSettingsStore((s) => s.mealsCalendarAccountId)
  const mealsCalendarId        = useSettingsStore((s) => s.mealsCalendarId)
  const setMealsCalendar       = useSettingsStore((s) => s.setMealsCalendar)
  const { data: calendars = [], isLoading } = useCalendars()

  const writable = calendars.filter((c) => c.accessRole === 'owner' || c.accessRole === 'writer')
  const hasChoice = !!mealsCalendarAccountId && !!mealsCalendarId
  const currentValue = hasChoice ? `${mealsCalendarAccountId}::${mealsCalendarId}` : ''
  const linked = writable.find((c) => c.accountId === mealsCalendarAccountId && c.id === mealsCalendarId)
  const linkedAccount = accounts.find((a) => a.id === mealsCalendarAccountId)

  const handleChange = (value: string) => {
    if (!value) { setMealsCalendar('', ''); return }
    // Calendar ids can contain '@' but not '::'; split on the first separator only
    const sep = value.indexOf('::')
    setMealsCalendar(value.slice(0, sep), value.slice(sep + 2))
  }

  const options: { value: MealsSource; label: string }[] = [
    { value: 'local',    label: 'On this device only' },
    { value: 'calendar', label: 'Google Calendar' },
  ]

  return (
    <div className="space-y-2">
      <p style={sectionLabelStyle}>Meal source</p>
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
        Keep dinners on this dock, or use a Google Calendar: each day's all-day event title on that calendar is shown as that day's meal, and editing a day on the dock updates the calendar.
      </p>

      {/* Two-option segmented toggle */}
      <div
        className="flex rounded-xl p-1 gap-1"
        style={{ background: 'var(--input-bg)', border: '1px solid var(--input-border)' }}
        role="radiogroup"
        aria-label="Meal source"
      >
        {options.map((o) => {
          const active = mealsSource === o.value
          return (
            <button
              key={o.value}
              role="radio"
              aria-checked={active}
              onClick={() => setMealsSource(o.value)}
              className="flex-1 text-sm font-semibold rounded-lg min-h-[44px] px-3 transition-colors"
              style={{
                background: active ? '#f59e0b' : 'transparent',
                color: active ? '#fff' : 'var(--text-primary)',
              }}
            >
              {o.label}
            </button>
          )
        })}
      </div>

      {mealsSource === 'calendar' && (
        <div className="space-y-2 pt-2">
          <p style={sectionLabelStyle}>Meals calendar</p>
          {accounts.length === 0 ? (
            <p className="text-sm" style={{ color: '#f59e0b' }}>
              No Google accounts connected. Add one in Accounts settings.
            </p>
          ) : isLoading ? (
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading…</p>
          ) : (
            <select
              value={linked ? currentValue : ''}
              onChange={(e) => handleChange(e.target.value)}
              className="w-full text-sm px-3 py-2 rounded-xl outline-none min-h-[44px]"
              style={{
                background: 'var(--input-bg)',
                border: '1px solid var(--input-border)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="" disabled>Choose a calendar</option>
              {writable.map((c) => {
                const key     = `${c.accountId}::${c.id}`
                const account = accounts.find((a) => a.id === c.accountId)
                return (
                  <option key={key} value={key}>
                    {c.summary}{account ? ` (${account.email})` : ''}
                  </option>
                )
              })}
            </select>
          )}

          {!hasChoice && (
            <p className="text-sm" style={{ color: '#f59e0b' }}>
              Meals stay on this device until you choose a calendar.
            </p>
          )}

          {/* Status card (also shown for a remembered calendar that is no longer listed, so it can be unlinked) */}
          {hasChoice && (linked || !isLoading) && (
            <div
              className="flex items-center gap-3 px-4 py-3 rounded-xl"
              style={{ background: 'var(--card-bg)', border: '1px solid #3b82f6' }}
            >
              <div
                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{ background: linked ? '#22c55e' : '#f59e0b' }}
              />
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {linked ? linked.summary : 'Calendar not available'}
                </p>
                {linkedAccount && (
                  <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                    {linkedAccount.email}
                  </p>
                )}
              </div>
              <button
                onClick={() => setMealsCalendar('', '')}
                className="text-xs px-3 py-1.5 rounded-lg font-semibold transition-colors min-h-[44px]"
                style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', color: '#ef4444' }}
              >
                Unlink
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** Reusable task-list selector row used for both Meals Tasks and Fridge Panels. */
function TaskListSelector({
  label,
  description,
  currentAccountId,
  currentTaskListId,
  onChange,
  accounts,
  googleTaskLists,
  isLoading,
  reservedIds = new Set(),
}: {
  label: string
  description: string
  currentAccountId: string
  currentTaskListId: string
  onChange: (accountId: string, taskListId: string) => void
  accounts: { id: string; email: string }[]
  googleTaskLists: { id: string; title: string; accountId: string }[]
  isLoading: boolean
  reservedIds?: Set<string>
}) {
  const currentValue =
    currentAccountId && currentTaskListId
      ? `${currentAccountId}::${currentTaskListId}`
      : ''

  const handleChange = (value: string) => {
    if (!value) { onChange('', ''); return }
    const [accountId, taskListId] = value.split('::')
    onChange(accountId, taskListId)
  }

  const linked = googleTaskLists.find(
    (tl) => tl.accountId === currentAccountId && tl.id === currentTaskListId
  )
  const linkedAccount = accounts.find((a) => a.id === currentAccountId)

  const labelStyle = {
    color: 'var(--text-secondary)',
    fontSize: '0.8rem',
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.05em',
  }

  return (
    <div className="space-y-2">
      <p style={labelStyle}>{label}</p>
      <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>{description}</p>

      {accounts.length === 0 ? (
        <p className="text-sm" style={{ color: '#f59e0b' }}>
          No Google accounts connected — add one in Accounts settings.
        </p>
      ) : isLoading ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading…</p>
      ) : (
        <select
          value={currentValue}
          onChange={(e) => handleChange(e.target.value)}
          className="w-full text-sm px-3 py-2 rounded-xl outline-none min-h-[44px]"
          style={{
            background: 'var(--input-bg)',
            border: '1px solid var(--input-border)',
            color: 'var(--text-primary)',
          }}
        >
          <option value="">— no linked list (local only) —</option>
          {googleTaskLists.map((tl) => {
            const key      = `${tl.accountId}::${tl.id}`
            const account  = accounts.find((a) => a.id === tl.accountId)
            const reserved = reservedIds.has(key)
            return (
              <option key={key} value={key} disabled={reserved}>
                {tl.title}{account ? ` (${account.email})` : ''}{reserved ? ' — reserved' : ''}
              </option>
            )
          })}
        </select>
      )}

      {/* Status card */}
      {linked && (
        <div
          className="flex items-center gap-3 px-4 py-3 rounded-xl"
          style={{ background: 'var(--card-bg)', border: '1px solid #3b82f6' }}
        >
          <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ background: '#22c55e' }} />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-medium truncate" style={{ color: 'var(--text-primary)' }}>
              {linked.title}
            </p>
            {linkedAccount && (
              <p className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                {linkedAccount.email}
              </p>
            )}
          </div>
          <button
            onClick={() => onChange('', '')}
            className="text-xs px-3 py-1.5 rounded-lg font-semibold transition-colors"
            style={{ background: 'var(--card-bg)', border: '1px solid var(--card-border)', color: '#ef4444' }}
          >
            Unlink
          </button>
        </div>
      )}
    </div>
  )
}

export default function MealsSettings() {
  const accounts              = useSettingsStore((s) => s.accounts)
  const choresLists           = useSettingsStore((s) => s.choresLists)
  const mealsGoogleAccountId  = useSettingsStore((s) => s.mealsGoogleAccountId)
  const mealsGoogleTaskListId = useSettingsStore((s) => s.mealsGoogleTaskListId)
  const setMealsGoogleTaskList = useSettingsStore((s) => s.setMealsGoogleTaskList)
  const fridgeGoogleAccountId  = useSettingsStore((s) => s.fridgeGoogleAccountId)
  const fridgeGoogleTaskListId = useSettingsStore((s) => s.fridgeGoogleTaskListId)
  const setFridgeGoogleTaskList = useSettingsStore((s) => s.setFridgeGoogleTaskList)

  const accountIds = accounts.map((a) => a.id)
  const { data: googleTaskLists = [], isLoading } = useGoogleTaskLists(accountIds)

  // IDs reserved by Chores — cannot be double-selected
  const reservedByChores = new Set<string>(
    choresLists
      .filter((cl) => cl.googleAccountId && cl.googleTaskListId)
      .map((cl) => `${cl.googleAccountId}::${cl.googleTaskListId}`)
  )

  return (
    <div className="space-y-10 max-w-xl">
      <h2 className="text-xl font-bold" style={{ color: 'var(--text-primary)' }}>Meals</h2>

      {/* ── Meal source: this device or a Google Calendar ── */}
      <MealsSourceSection accounts={accounts} />

      {/* ── Meals Tasks tab ── */}
      <TaskListSelector
        label="Meal planner — Tasks tab (optional)"
        description="Link a Google Tasks list to show a Tasks tab alongside the weekly meal grid — useful for a shared grocery or prep list."
        currentAccountId={mealsGoogleAccountId}
        currentTaskListId={mealsGoogleTaskListId}
        onChange={setMealsGoogleTaskList}
        accounts={accounts}
        googleTaskLists={googleTaskLists}
        isLoading={isLoading}
        reservedIds={reservedByChores}
      />

      {/* ── Fridge panels ── */}
      <TaskListSelector
        label="Fridge panels — Google Tasks list (optional)"
        description="Link a Google Tasks list to both fridge panels. When linked, both House Fridge and Garage Fridge show a shared checklist instead of free-text fields."
        currentAccountId={fridgeGoogleAccountId}
        currentTaskListId={fridgeGoogleTaskListId}
        onChange={setFridgeGoogleTaskList}
        accounts={accounts}
        googleTaskLists={googleTaskLists}
        isLoading={isLoading}
        reservedIds={reservedByChores}
      />
    </div>
  )
}
