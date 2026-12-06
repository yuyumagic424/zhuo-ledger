import { afterEach, describe, expect, it } from 'vitest'
import { locale, setLocale, t } from '../src/i18n/strings'
import { backupDirOf, inboxDirOf } from '../src/platform/data-paths'

describe('ledger folder labels', () => {
  const prior = locale()
  afterEach(() => setLocale(prior))

  it.each(['zh', 'en'] as const)('uses actual backup and inbox destinations in %s', (language) => {
    setLocale(language)
    for (const root of ['zhuo-ledger', 'ob-personal-finance', '帳本/自訂']) {
      const backup = t('settings.data.backup.desc', { path: backupDirOf(root) })
      const inbox = t('settings.inbox.enable.desc', { path: inboxDirOf(root) })
      expect(backup).toContain(root + '/backup/')
      expect(inbox).toContain(root + '/inbox/')
      expect(backup).not.toContain('bz-bill')
      expect(inbox).not.toContain('bz-bill')
    }
  })
})
