// /r/<jeton> : valider ou corriger une analyse depuis l'alerte (Teams, Slack, mail), sans se connecter.
// GET n'écrit JAMAIS rien : Teams/Outlook ouvrent les liens pour en faire un aperçu, un GET qui
// validerait serait cliqué par un robot. On affiche la page ; seul un POST du formulaire enregistre.
// Page sans script (CSP stricte) ; le jeton ne donne accès qu'à cette analyse (review-links.ts).
// Langue : celle des alertes du compte (clients.lang), la page continue l'alerte (2026-12-01).
import express, { Router, Request, Response } from 'express'
import { z } from 'zod'
import { asyncHandler } from '../middleware/async-handler'
import { audit } from '../middleware/audit'
import { verifyReviewToken } from '../../services/review-links'
import { findAnalysis, recordFeedback, recordFix, AnalysisRef } from '../../services/analysis-feedback'
import { escapeHtml as e } from '../../services/escape'
import { langOf, type Lang } from '../../services/alerts/i18n'
import { db } from '../../db'
import { REVIEW_CSS } from '../page-styles'

export const reviewRouter = Router()
reviewRouter.use(express.urlencoded({ extended: false, limit: '4kb' }))

const R = {
  fr: {
    invalidTitle: 'Lien invalide', invalidH: 'Lien invalide ou expiré', invalidP: "Ouvrez l'analyse depuis le tableau de bord.",
    pageTitle: 'Votre retour', unknownH: "CronGuard n'a pas reconnu cette panne", knownH: 'Cette analyse était-elle juste ?',
    cause: 'Cause', action: 'Action proposée', fixDone: 'Correction déjà enregistrée',
    validated: 'Analyse déjà validée. Vous pouvez encore préciser la correction.',
    ok: "✅ L'analyse était juste", wrong: "❌ L'analyse était fausse",
    fixLblUnknown: '✏️ La vraie cause, et ce qui a réglé la panne', fixLbl: '✏️ Ce qui a vraiment réglé la panne',
    placeholder: 'Ex. : ajouté --single-transaction au mysqldump', save: 'Enregistrer la correction',
    hintUnknown: "Vous l'écrivez une fois : la même panne sera reconnue la prochaine fois sur ce job. Un admin peut l'étendre à tous vos jobs (Réglages › Apprentissage).",
    hint: 'Elle sera proposée telle quelle si la même panne revient.',
    thanksTitle: 'Merci', thanksH: "Merci, c'est noté.",
    okMsg: "Analyse validée. Elle servira d'exemple pour les pannes semblables.",
    wrongMsg: 'Analyse marquée fausse : elle ne sera pas resservie. Indiquez la vraie correction depuis le lien si vous la connaissez.',
    shortTitle: 'Correction trop courte', shortP: 'Entre 3 et 500 caractères. Revenez en arrière pour la compléter.',
    fixMsg: 'Correction enregistrée, proposée si la même panne revient :',
    fixHint: "Un admin peut en faire une fiche d'équipe (Réglages › Apprentissage) : elle sera alors reconnue sur tous vos jobs.",
  },
  en: {
    invalidTitle: 'Invalid link', invalidH: 'Invalid or expired link', invalidP: 'Open the analysis from the dashboard.',
    pageTitle: 'Your feedback', unknownH: "CronGuard didn't recognise this failure", knownH: 'Was this analysis right?',
    cause: 'Cause', action: 'Suggested action', fixDone: 'Fix already recorded',
    validated: 'Analysis already confirmed. You can still add the fix.',
    ok: '✅ The analysis was right', wrong: '❌ The analysis was wrong',
    fixLblUnknown: '✏️ The real cause, and what fixed it', fixLbl: '✏️ What actually fixed it',
    placeholder: 'E.g. added --single-transaction to mysqldump', save: 'Save the fix',
    hintUnknown: 'You write it once: the same failure will be recognised next time on this job. An admin can extend it to all your jobs (Settings › Learning).',
    hint: 'It will be suggested as is if the same failure comes back.',
    thanksTitle: 'Thanks', thanksH: 'Thanks, noted.',
    okMsg: 'Analysis confirmed. It will serve as an example for similar failures.',
    wrongMsg: 'Analysis marked wrong: it will not be served again. Add the real fix from the link if you know it.',
    shortTitle: 'Fix too short', shortP: 'Between 3 and 500 characters. Go back to complete it.',
    fixMsg: 'Fix saved, suggested if the same failure comes back:',
    fixHint: 'An admin can turn it into a team sheet (Settings › Learning): it will then be recognised on all your jobs.',
  },
} satisfies Record<Lang, Record<string, string>>

function page(lang: Lang, title: string, body: string): string {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${e(title)} — CronGuard</title><style>${REVIEW_CSS}</style></head><body><main>${body}</main></body></html>`
}

async function langFor(a: AnalysisRef): Promise<Lang> {
  const { rows: [c] } = await db.query(`SELECT lang FROM clients WHERE id = $1`, [a.client_id])
  return langOf(c?.lang)
}

async function resolve(req: Request, res: Response): Promise<AnalysisRef | null> {
  const id = await verifyReviewToken(req.params.token)
  const a = id ? await findAnalysis(id) : null
  // Sans analyse, la langue du compte est inconnue : les deux langues.
  if (!a) res.status(404).type('html').send(page('fr', `${R.fr.invalidTitle} / ${R.en.invalidTitle}`,
    `<h1>${R.fr.invalidH}</h1><p>${R.fr.invalidP}</p><h1 lang="en">${R.en.invalidH}</h1><p lang="en">${R.en.invalidP}</p>`))
  return a
}

async function analysisText(id: string): Promise<{ cause: string; action: string; unknown: boolean }> {
  const { rows: [r] } = await db.query(`SELECT cause, action, recognized_by FROM analyses WHERE id = $1`, [id])
  // Panne que rien n'a reconnue (ni fiche, ni constat, ni correction validée) : la page demande la VRAIE cause.
  return { cause: r?.cause ?? '', action: r?.action ?? '', unknown: !!r && !r.recognized_by }
}

reviewRouter.get('/:token', asyncHandler(async (req, res) => {
  const a = await resolve(req, res)
  if (!a) return
  const lang = await langFor(a), T = R[lang]
  const { cause, action, unknown } = await analysisText(a.id)
  const wantFix = req.query.v === 'fix'
  const state = a.verified_fix ? `<div class="box done"><p class="lbl">${T.fixDone}</p>${e(a.verified_fix)}</div>`
    : a.user_feedback === 'positive' ? `<div class="box done">${T.validated}</div>` : ''
  res.type('html').send(page(lang, T.pageTitle, `
<h1>${unknown ? T.unknownH : T.knownH}</h1><p class="job">${e(a.job_name)}</p>
<div class="box"><p class="lbl">${T.cause}</p>${e(cause)}</div>
<div class="box"><p class="lbl">${T.action}</p>${e(action)}</div>
${state}
<form method="post" action="/r/${e(req.params.token)}/ok"><button class="ok">${T.ok}</button></form>
<form method="post" action="/r/${e(req.params.token)}/fix" class="box" style="margin-top:14px">
  <p class="lbl">${unknown ? T.fixLblUnknown : T.fixLbl}</p>
  <textarea name="fix" maxlength="500" required ${wantFix ? 'autofocus' : ''} placeholder="${e(T.placeholder)}"></textarea>
  <button class="fix">${T.save}</button>
  <p style="font-size:12px;color:#8b949e;margin:6px 0 0">${unknown ? T.hintUnknown : T.hint}</p>
</form>
<form method="post" action="/r/${e(req.params.token)}/wrong"><button class="bad">${T.wrong}</button></form>`))
}))

async function done(res: Response, a: AnalysisRef, lang: Lang, msg: string, action: string) {
  res.locals.clientId = a.client_id
  res.locals.authVia  = 'lien signé'
  await audit(res, action, 'monitor', a.monitor_id, { analysisId: a.id })
  const T = R[lang]
  res.type('html').send(page(lang, T.thanksTitle, `<h1>${T.thanksH}</h1><p class="job">${e(a.job_name)}</p><div class="box done">${msg}</div>`))
}

reviewRouter.post('/:token/ok', asyncHandler(async (req, res) => {
  const a = await resolve(req, res)
  if (!a) return
  const lang = await langFor(a)
  await recordFeedback(a, 'positive')
  await done(res, a, lang, R[lang].okMsg, 'analysis.validated')
}))

reviewRouter.post('/:token/wrong', asyncHandler(async (req, res) => {
  const a = await resolve(req, res)
  if (!a) return
  const lang = await langFor(a)
  await recordFeedback(a, 'negative')
  await done(res, a, lang, R[lang].wrongMsg, 'analysis.rejected')
}))

reviewRouter.post('/:token/fix', asyncHandler(async (req, res) => {
  const a = await resolve(req, res)
  if (!a) return
  const lang = await langFor(a), T = R[lang]
  const parsed = z.object({ fix: z.string().trim().min(3).max(500) }).safeParse(req.body)
  if (!parsed.success) return res.status(400).type('html').send(page(lang, T.shortTitle, `<h1>${T.shortTitle}</h1><p>${T.shortP}</p>`))
  const fix = await recordFix(a, parsed.data.fix)
  await done(res, a, lang, `${T.fixMsg}<br><br>${e(fix)}<br><br>` +
    `<span style="font-size:12px;color:#8b949e">${T.fixHint}</span>`, 'analysis.fix_recorded')
}))
