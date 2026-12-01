import { describe, it, expect } from 'vitest'
import { analysisWithoutModel } from '../src/services/llm/analyzer'

// Langue des alertes (2026-12-01) : un compte en anglais reçoit causes, actions et vérifications en anglais,
// quelle que soit la source (fiche, constat du SDK, code de sortie, commande, cause non établie).
const FRENCH = /[éèàçêù«»]|\b(le|la|les|une|pour|avec|dans|sous)\b/i
const en = (ctx: Parameters<typeof analysisWithoutModel>[0]) => analysisWithoutModel({ ...ctx, lang: 'en' })
const textOf = (a: ReturnType<typeof analysisWithoutModel>) => [a.cause, a.action, a.prevention, ...a.checks].join('\n')

describe('analyse en anglais', () => {
  it('fiche connue', () => {
    const a = en({ logs: 'pg_dump: error: connection to server at "db" (10.0.0.5), port 5432 failed: Connection refused' })
    expect(a.knownFix?.id).toBe('pg-connection-refused')
    expect(a.cause).toMatch(/not listening/)
    expect(textOf(a)).not.toMatch(FRENCH)
  })

  it('constat du SDK (shell de connexion contre cron)', () => {
    const a = en({ logs: '/opt/search/reindex.sh: line 4: es-reindex: command not found',
      runContext: { path: '/usr/bin:/bin', loginFound: { 'es-reindex': '/home/search/.local/bin/es-reindex' } } })
    expect(a.finding).toBe('ctx-login-path')
    expect(a.cause).toMatch(/Your login shell finds "es-reindex"/)
    expect(textOf(a)).not.toMatch(FRENCH)
  })

  it('code de sortie seul, sans log', () => {
    const a = en({ logs: '', exitCode: 137, command: 'curl -s https://example.com', runContext: undefined })
    expect(textOf(a)).not.toMatch(FRENCH)
  })

  it('cause non établie : commandes de test en anglais', () => {
    const a = en({ logs: 'ledger: fatal reconciliation drift after 3s, delta 12', command: '/opt/ledger/run.sh',
      runContext: { path: '/usr/bin:/bin', home: '/root', user: 'root' } })
    expect(a.cause).toMatch(/^Cause not established/)
    expect(textOf(a)).not.toMatch(FRENCH)
  })

  it('compte en français : inchangé', () => {
    const a = analysisWithoutModel({ logs: 'pg_dump: error: connection to server at "db" (10.0.0.5), port 5432 failed: Connection refused' })
    expect(a.cause).toMatch(/PostgreSQL n'écoute pas/)
  })
})
