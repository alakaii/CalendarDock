/**
 * Settings navigation ids: sidebar categories and the tabs inside each one.
 *
 * Lives on its own (no React, no store imports) so both the UI store and
 * SettingsPage can import it without a cycle. SettingsPage maps these ids to
 * labels and components; the store remembers the active category and the last
 * tab used in each category.
 */

export const SETTINGS_TABS = {
  general:   ['appearance', 'images', 'clocks', 'weather'],
  calendar:  ['visibility', 'view', 'connection'],
  photos:    ['sources', 'slideshow', 'connection', 'sync'],
  household: ['chores', 'meals', 'lists'],
  cameras:   ['wyze', 'ring'],
  home:      ['powerwall', 'sprinklers', 'waterheater'],
  standby:   ['general', 'widgets'],
  sleep:     ['deepsleep', 'camerawake', 'calibration'],
  system:    ['updates', 'activity'],
} as const

export type SettingsCategory = keyof typeof SETTINGS_TABS

/** Tab ids valid inside category C. */
export type SettingsTabOf<C extends SettingsCategory> = (typeof SETTINGS_TABS)[C][number]

/** Any tab id from any category. */
export type SettingsTab = SettingsTabOf<SettingsCategory>

/** One remembered tab per category. */
export type SettingsTabSelection = { [C in SettingsCategory]: SettingsTabOf<C> }

export const DEFAULT_SETTINGS_CATEGORY: SettingsCategory = 'general'

/** First tab of every category. */
export const DEFAULT_SETTINGS_TABS: SettingsTabSelection = {
  general:   'appearance',
  calendar:  'visibility',
  photos:    'sources',
  household: 'chores',
  cameras:   'wyze',
  home:      'powerwall',
  standby:   'general',
  sleep:     'deepsleep',
  system:    'updates',
}
