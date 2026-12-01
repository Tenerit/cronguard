// Contexte d'exécution réel du cron, relevé SUR LA MACHINE par le SDK au moment de l'échec
// (cg_run / cg_end). Un SaaS ne voit que des logs ; CronGuard, installé chez le client, peut
// constater le PATH, l'utilisateur, la locale… et transformer « marche à la main, pas en cron »
// en fait établi. Aucune valeur secrète : noms, chemins et booléens seulement.
import type { ErrorCategory } from './analyzer'

export interface RunContext {
  user?:      string
  home?:      string
  path?:      string
  shell?:     string
  lang?:      string                  // LC_ALL || LANG, vide si absent
  cwd?:       string
  display?:   boolean                 // DISPLAY défini
  sshAgent?:  boolean                 // SSH_AUTH_SOCK défini
  found?:     Record<string, string>  // commande introuvable dans le PATH → chemin où elle existe sur la machine
  runner?:    Runner                  // qui a lancé le job (relevé par le SDK) : la cause d'une panne en dépend
  // Commandes de test du SDK (2026-11-10) : le shell de connexion = là où le job « marche à la main ».
  loginPath?:     string
  loginOnlyVars?: string[]               // NOMS des variables présentes dans le shell de connexion, absentes sous cron
  loginFound?:    Record<string, string> // commande introuvable sous cron → où le shell de connexion la trouve
  paths?:         PathFact[]             // chemins cités par l'erreur, constatés sur la machine
  changed?:       ChangeFact[]           // ce qui a changé depuis la dernière réussite (empreinte du SDK)
  expect?:        ExpectFact[]           // sorties attendues (CG_EXPECT) vérifiées après un code 0
  resources?:     { oomKills?: number; memMax?: string; memPeak?: string; disk?: Array<{ path: string; free: number; total: number }> }
  net?:           Array<{ host: string; port: number; dns: 'ok' | 'fail'; tcp?: 'open' | 'refused' | 'timeout' | 'unreachable' }>
  steps?:         Array<{ name: string; at: number }>   // cg_step : étapes du job (horodatage ms)
  stepsEnd?:      number
  overlap?:       { pid: number; since: number }        // l'exécution précédente tournait encore
  script?:        { path: string; risks?: string[]; text?: string }  // text : en transit seulement (route ping), remplacé par risks
}

/** « Arrêté pendant l'étape « upload » (dump : 3 min 12 s) » — fait relevé par cg_step, null sans étape. */
export function stepFact(c?: RunContext): string | null {
  const s = c?.steps
  if (!s?.length) return null
  const dur = (ms: number) => ms < 60_000 ? `${Math.round(ms / 1000)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`
  const done = s.slice(0, -1).map((x, i) => `${x.name} : ${dur(s[i + 1].at - x.at)}`)
  const last = s[s.length - 1]
  return `Arrêté pendant l'étape « ${last.name} »${c?.stepsEnd ? ` (après ${dur(c.stepsEnd - last.at)})` : ''}${done.length ? ` — avant : ${done.join(', ')}` : ''}`
}

export interface ChangeFact { kind: 'command' | 'env' | 'var' | 'file' | 'tool'; label: string; before?: string; after?: string }
export interface ExpectFact { pattern: string; ok: boolean; reason?: string; path?: string; size?: number; mtime?: number }

export interface PathFact { path: string; relative: boolean; exists: boolean; owner?: string; mode?: string; readable?: boolean; writable?: boolean }

/** Lanceur du job. container-cron = démon cron DANS un conteneur ; container = conteneur lancé par un ordonnanceur externe. */
export const RUNNERS = ['crontab', 'container-cron', 'container', 'systemd', 'kubernetes', 'launchd'] as const
export type Runner = typeof RUNNERS[number]

/** Lanceur : celui relevé par le SDK, sinon déduit des logs (traces propres à chaque lanceur), sinon inconnu. */
export function inferRunner(logs: string, reported?: Runner): Runner | undefined {
  if (reported) return reported
  if (/\bkubectl\b|\bCronJob\b|OOMKilled|BackoffLimitExceeded|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|\bpod\/[\w-]/.test(logs)) return 'kubernetes'
  if (/\bsystemd\[\d+\]|\.timer\b|\.service: (Main process|Failed)|journalctl/.test(logs)) return 'systemd'
  if (/\blaunchd\b|\blaunchctl\b/.test(logs)) return 'launchd'
  if (/\bCRON\[\d+\]|\(CRON\)|\bcrond\[\d+\]|\banacron\b/.test(logs)) return 'crontab'
  return undefined
}

export interface Finding { id: string; category: ErrorCategory; cause: string; action: string }

/** Taille lisible : 1536 → « 1,5 Ko », 67108864 → « 64 Mo ». */
function bytes(n: number, lang: Lang = 'fr'): string {
  const u = lang === 'en' ? ['bytes', 'KB', 'MB', 'GB', 'TB'] : ['octets', 'Ko', 'Mo', 'Go', 'To']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  const v = i ? n.toFixed(n < 10 ? 1 : 0) : String(n)
  return `${lang === 'en' ? v : v.replace('.', ',')} ${u[i]}`
}
type Lang = 'fr' | 'en'

const NOT_FOUND = /(?:^|\s)([\w.+-]+): (?:command )?not found|exec: "?([\w.+-]+)"?: executable file not found/m
// Identifiants ABSENTS (pas faux) : un mauvais mot de passe ne dit rien de l'utilisateur du cron.
const CREDS     = /fe_sendauth: no password supplied|\(using password: NO\)|Unable to locate credentials|NoCredentialsError|Permission denied \(publickey|gpg: .*(No secret key|No public key)/i

// Le compteur oom_kill est celui du cgroup ENTIER (conteneur, ou cron.service pour tous les jobs d'un hôte systemd) :
// un OOM d'un autre job qui tourne en même temps le fait monter aussi. On ne l'attribue à CE job que s'il en porte la
// trace : code 137 (tué par le signal 9) ou « Killed » dans sa propre sortie (labo clients du 12/11 : cause fausse sinon).
export const killedTrace = (logs: string, exitCode?: number) =>
  exitCode === 137 || exitCode === -9 || /\bKilled\b|SIGKILL|signal 9|exit status 137/i.test(logs)

export function contextFinding(logs: string, c?: RunContext, exitCode?: number, lang: Lang = 'fr'): Finding | null {
  const E = lang === 'en'
  // Sans log aussi : un job tué par OOM n'écrit souvent rien, et c'est le constat du SDK qui parle (labo du 11/11).
  if (!c) return null

  // 0. Le job a réussi (code 0)… sans produire ce qui est attendu : le constat le plus grave pour une sauvegarde.
  const bad = c.expect?.filter(e => !e.ok) ?? []
  if (bad.length) {
    const what = bad.map(e => E ? `${e.path ?? e.pattern}: ${e.reason ?? 'not as expected'}` : `${e.path ?? e.pattern} : ${e.reason ?? 'non conforme'}`).join(E ? '; ' : ' ; ')
    return { id: 'ctx-expect', category: 'data',
      cause: E ? `The job finished without error (code 0), but what it must produce is not there: ${what}.`
        : `Le job s'est terminé sans erreur (code 0), mais ce qu'il doit produire n'est pas là : ${what}.`,
      action: E ? 'Check the step that writes this file (destination, permissions, filter, empty source): a code 0 does not prove the backup exists.'
        : "Vérifier l'étape qui écrit ce fichier (destination, droits, filtre, source vide) : un code 0 ne prouve pas que la sauvegarde existe." }
  }

  // Mémoire : le compteur oom_kill du cgroup a bougé pendant l'exécution — le noyau a tué un processus du job.
  const r = c.resources
  if (r?.oomKills && killedTrace(logs, exitCode)) {
    const lim = r.memMax && /^\d+$/.test(r.memMax) ? `, ${E ? 'limit' : 'limite'} ${bytes(+r.memMax, lang)}` : ''
    const peak = r.memPeak && /^\d+$/.test(r.memPeak) ? `, ${E ? 'peak' : 'pic'} ${bytes(+r.memPeak, lang)}` : ''
    return { id: 'ctx-oom', category: 'resources',
      cause: E ? `The kernel killed a process of the job for lack of memory (OOM): the cgroup's oom_kill counter went up by ${r.oomKills} during the run${lim}${peak}.`
        : `Le noyau a tué un processus du job faute de mémoire (OOM) : compteur oom_kill du cgroup +${r.oomKills} pendant l'exécution${lim}${peak}.`,
      action: E ? "Raise the container's or service's memory limit, or reduce the job's memory use (smaller batches, streaming)."
        : 'Augmenter la limite mémoire du conteneur ou du service, ou réduire la consommation du job (lots plus petits, traitement en flux).' }
  }
  // Disque plein : l'erreur le dit ET le SDK l'a constaté sur le volume concerné.
  const full = /No space left|ENOSPC|disk full|Disk quota exceeded/i.test(logs)
    ? r?.disk?.find(d => d.total > 0 && (d.free / d.total < 0.02 || d.free < 64 * 1024 ** 2)) : undefined
  if (full) {
    return { id: 'ctx-disk-full', category: 'resources',
      cause: E ? `The volume of ${full.path} is full: ${bytes(full.free, lang)} free out of ${bytes(full.total, lang)} (${(100 * full.free / full.total).toFixed(1)}%), observed by the SDK at the time of the failure.`
        : `Le volume de ${full.path} est plein : ${bytes(full.free)} libres sur ${bytes(full.total)} (${(100 * full.free / full.total).toFixed(1).replace(".", ",")} %), constaté par le SDK au moment de la panne.`,
      action: E ? 'Free space or grow the volume; check the rotation of backups, logs and temporary files.'
        : 'Libérer de la place ou agrandir le volume ; vérifier la rotation des sauvegardes, des logs et des fichiers temporaires.' }
  }
  // Réseau : DNS puis TCP vers l'hôte cité par l'erreur, au moment de la panne.
  const n = c.net?.[0]
  if (n) {
    const at = `${n.host}:${n.port}`
    if (n.dns === 'fail') return { id: 'ctx-net-dns', category: 'network',
      cause: E ? `The name "${n.host}" does not resolve from the job's machine (observed by the SDK at the time of the failure).`
        : `Le nom « ${n.host} » ne se résout pas depuis la machine du job (constaté par le SDK au moment de la panne).`,
      action: E ? "Check the name, the machine's DNS (/etc/resolv.conf) and the container's network."
        : 'Vérifier le nom, le DNS de la machine (/etc/resolv.conf) et le réseau du conteneur.' }
    if (n.tcp === 'refused') return { id: 'ctx-net-refused', category: 'network',
      cause: E ? `Nothing is listening on ${at}: connection refused, observed by the SDK at the time of the failure.`
        : `Rien n'écoute sur ${at} : connexion refusée, constatée par le SDK au moment de la panne.`,
      action: E ? 'Check that the target service is running and listening on that port (systemctl status, ss -ltnp), or that the port is right.'
        : 'Vérifier que le service cible tourne et écoute sur ce port (systemctl status, ss -ltnp), ou que le port est le bon.' }
    if (n.tcp === 'timeout' || n.tcp === 'unreachable') return { id: 'ctx-net-timeout', category: 'network',
      cause: E ? `${at} does not answer (${n.tcp === 'timeout' ? 'no answer within 2 s' : 'host unreachable'}): firewall, network filtering or machine off.`
        : `${at} ne répond pas (${n.tcp === 'timeout' ? 'aucune réponse en 2 s' : 'hôte injoignable'}) : pare-feu, filtrage réseau ou machine éteinte.`,
      action: E ? "Check the route and firewall rules between the job's machine and the target, and that the target is on."
        : 'Vérifier la route et les règles de pare-feu entre la machine du job et la cible, et que la cible est allumée.' }
    if (n.tcp === 'open') return { id: 'ctx-net-open', category: 'network',
      cause: E ? `${at} answers at the time of the check: the failure was transient, or happens after connecting (authentication, request).`
        : `${at} répond au moment de la vérification : la panne était passagère, ou vient d'après la connexion (authentification, requête).`,
      action: E ? 'Rerun the job; if it happens again, look at the target service at the time of the failure (restart, saturation).'
        : 'Relancer le job ; si ça recommence, regarder le service cible au moment de la panne (redémarrage, saturation).' }
  }

  if (!logs) return overlapFinding(c, lang)

  // 1. Commande introuvable… mais présente ailleurs sur la machine : le fait, pas une hypothèse.
  const nf = NOT_FOUND.exec(logs)
  const cmd = nf?.[1] ?? nf?.[2]
  if (cmd && c.loginFound?.[cmd]) {   // vu par la commande de test : votre shell de connexion la trouve
    const dir = c.loginFound[cmd].replace(/\/[^/]+$/, '')
    return { id: 'ctx-login-path', category: 'dependency',
      cause: E ? `Your login shell finds "${cmd}" in ${dir}, cron doesn't: its PATH (${c.path ?? 'minimal'}) doesn't include that folder.`
        : `Votre shell de connexion trouve « ${cmd} » dans ${dir}, le cron non : son PATH (${c.path ?? 'minimal'}) ne contient pas ce dossier.`,
      action: E ? `Call ${c.loginFound[cmd]} by its absolute path, or add PATH=${dir}:${c.path ?? '/usr/bin:/bin'} at the top of the crontab.`
        : `Appeler ${c.loginFound[cmd]} en chemin absolu, ou ajouter PATH=${dir}:${c.path ?? '/usr/bin:/bin'} en tête de la crontab.` }
  }

  // 1b. Variable présente dans votre shell de connexion, absente sous cron, et citée par l'erreur.
  const missingVar = c.loginOnlyVars?.find(v => v.length >= 3 && new RegExp(`\\b${v}\\b`).test(logs))
  if (missingVar) {
    const where = E
      ? (c.runner === 'container-cron' ? "the container's cron daemon does not pass on the container's environment"
        : c.runner === 'systemd' ? 'the systemd unit does not read your login shell'
        : 'cron does not read .bashrc / .profile')
      : (c.runner === 'container-cron' ? "le démon cron du conteneur ne transmet pas l'environnement du conteneur"
        : c.runner === 'systemd' ? "l'unité systemd ne lit pas votre shell de connexion"
        : 'cron ne lit pas .bashrc / .profile')
    return { id: 'ctx-env-missing', category: 'dependency',
      cause: E ? `The variable ${missingVar} exists in your login shell but not in the job's environment: ${where}.`
        : `La variable ${missingVar} existe dans votre shell de connexion mais pas dans l'environnement du job : ${where}.`,
      action: E
        ? (c.runner === 'systemd' ? `Declare ${missingVar} in the unit (Environment= or EnvironmentFile=).`
          : c.runner === 'container-cron' ? "Write the container's environment at startup (printenv > /etc/environment) and read it in the job."
          : `Set ${missingVar} in a file the script reads explicitly (mode 600 if it is a secret), or at the top of the crontab.`)
        : (c.runner === 'systemd' ? `Déclarer ${missingVar} dans l'unité (Environment= ou EnvironmentFile=).`
          : c.runner === 'container-cron' ? `Écrire l'environnement du conteneur au démarrage (printenv > /etc/environment) et le lire dans le job.`
          : `Définir ${missingVar} dans un fichier lu explicitement par le script (droits 600 si c'est un secret), ou en tête de la crontab.`) }
  }

  // 1c. Chemin relatif cherché depuis le dossier courant du cron, où il n'existe pas (constaté).
  const rel = /No such file|can't open|cannot open|cannot access|cannot stat/i.test(logs) && c.paths?.find(p => p.relative && !p.exists)
  if (rel) {
    return { id: 'ctx-relative-path', category: 'code',
      cause: E ? `The relative path "${rel.path}" is looked up from ${c.cwd ?? "cron's current directory"} (the job's current directory), where it does not exist.`
        : `Le chemin relatif « ${rel.path} » est cherché depuis ${c.cwd ?? 'le dossier courant du cron'} (dossier courant du job), où il n'existe pas.`,
      action: E ? "Use an absolute path, or cd into the script's directory at the start of the job."
        : 'Utiliser un chemin absolu, ou faire cd vers le dossier du script en début de job.' }
  }

  // 1d. Droits constatés : le fichier existe, l'utilisateur du job ne peut pas le lire ou y écrire.
  const perm = /Permission denied|EACCES/i.test(logs) && c.paths?.find(p => p.exists && (p.readable === false || p.writable === false))
  if (perm) {
    return { id: 'ctx-permission', category: 'dependency',
      cause: E ? `"${perm.path}" belongs to ${perm.owner ?? '?'} (mode ${perm.mode ?? '?'}): the job runs as ${c.user || '?'}, who cannot ${perm.readable === false ? 'read' : 'write to'} it.`
        : `« ${perm.path} » appartient à ${perm.owner ?? '?'} (droits ${perm.mode ?? '?'}) : le job tourne sous ${c.user || '?'}, qui ne peut pas ${perm.readable === false ? 'le lire' : 'y écrire'}.`,
      action: E ? `Give ${c.user || 'the job user'} that permission on ${perm.path}, or run the job as ${perm.owner ?? 'the owner'}.`
        : `Donner ce droit à ${c.user || "l'utilisateur du job"} sur ${perm.path}, ou lancer le job sous ${perm.owner ?? 'le propriétaire'}.` }
  }

  if (cmd && c.found?.[cmd]) {
    const dir = c.found[cmd].replace(/\/[^/]+$/, '')
    return { id: 'ctx-path-missing', category: 'dependency',
      cause: E ? `"${cmd}" exists in ${dir}, but that folder is not in cron's PATH (${c.path ?? 'minimal PATH'}).`
        : `« ${cmd} » existe dans ${dir}, mais ce dossier n'est pas dans le PATH du cron (${c.path ?? 'PATH minimal'}).`,
      action: E ? `Call ${c.found[cmd]} by its absolute path, or add PATH=${dir}:${c.path ?? '/usr/bin:/bin'} at the top of the crontab.`
        : `Appeler ${c.found[cmd]} en chemin absolu, ou ajouter PATH=${dir}:${c.path ?? '/usr/bin:/bin'} en tête de la crontab.` }
  }

  // 1 bis. Pas d'agent SSH : testé AVANT les identifiants du HOME (labo terrain 2 : une clé à phrase de passe sans agent
  // recevait « identifiants d'un autre compte », alors que le compte était le même).
  if (c.sshAgent === false && /Permission denied \(publickey|Could not read from remote repository|agent refused|Could not open a connection to your authentication agent/i.test(logs)) {
    return { id: 'ctx-no-ssh-agent', category: 'network',
      cause: E ? "SSH_AUTH_SOCK is missing from cron's environment: the key loaded in your session's agent is not available."
        : "SSH_AUTH_SOCK est absent dans l'environnement du cron : la clé chargée dans l'agent de votre session n'est pas disponible.",
      action: E ? 'Use a key dedicated to the job, without a passphrase, named explicitly (ssh -i / IdentityFile, GIT_SSH_COMMAND="ssh -i …").'
        : 'Utiliser une clé dédiée au job, sans passphrase, indiquée explicitement (ssh -i / IdentityFile, GIT_SSH_COMMAND="ssh -i …").' }
  }

  // 2. Identifiants lus dans le HOME : le cron tourne sous un autre compte que le vôtre.
  if (CREDS.test(logs) && c.user && c.home) {
    return { id: 'ctx-other-user', category: 'dependency',
      cause: E ? `Credentials not found for the cron's account: "${c.user}" (HOME=${c.home}) looks for them in ${c.home} (.pgpass, .my.cnf, .aws, .ssh, GPG keyring). If they are in another account's HOME (the one where the command works by hand), cron does not see them.`
        : `Identifiants introuvables pour le compte du cron : « ${c.user} » (HOME=${c.home}) les cherche dans ${c.home} (.pgpass, .my.cnf, .aws, .ssh, trousseau GPG). S'ils sont dans le HOME d'un autre compte (celui où la commande marche à la main), le cron ne les voit pas.`,
      action: E ? `Put the credentials in ${c.home} for ${c.user} (mode 600), or install the job in the right user's crontab (crontab -u <user> -e).`
        : `Placer les identifiants dans ${c.home} pour ${c.user} (droits 600), ou installer le job dans la crontab du bon utilisateur (crontab -u <user> -e).` }
  }

  // 3. Locale C / POSIX : pas d'UTF-8 sous cron.
  if (/UnicodeEncodeError|UnicodeDecodeError: 'ascii'|'ascii' codec can't/.test(logs) && (!c.lang || /^(C|POSIX)(\.|$)/i.test(c.lang))) {
    return { id: 'ctx-locale', category: 'dependency',
      cause: E ? `Cron runs without a UTF-8 locale (LANG/LC_ALL = ${c.lang || 'empty'}): the program falls back to ASCII.`
        : `Le cron s'exécute sans locale UTF-8 (LANG/LC_ALL = ${c.lang || 'vide'}) : le programme retombe en ASCII.`,
      action: E ? 'Add LC_ALL=C.UTF-8 (or LANG=en_US.UTF-8) at the top of the crontab; for Python, PYTHONIOENCODING=utf-8.'
        : 'Ajouter LC_ALL=C.UTF-8 (ou LANG=fr_FR.UTF-8) en tête de la crontab ; pour Python, PYTHONIOENCODING=utf-8.' }
  }

  // 4. Pas de session graphique.
  if (c.display === false && /cannot open display|could not open display|Can't open display|\$DISPLAY|Cannot autolaunch D-Bus/i.test(logs)) {
    return { id: 'ctx-no-display', category: 'dependency',
      cause: E ? "DISPLAY is missing from cron's environment: the graphical program has no X session to connect to."
        : "La variable DISPLAY est absente dans l'environnement du cron : le programme graphique n'a aucune session X à laquelle se connecter.",
      action: E ? "Set DISPLAY=:0 and XAUTHORITY (the session's .Xauthority file) in the crontab, or use a headless mode (headless, xvfb-run)."
        : 'Définir DISPLAY=:0 et XAUTHORITY (fichier .Xauthority de la session) dans la crontab, ou utiliser un mode sans affichage (headless, xvfb-run).' }
  }


  // 6. Script bash exécuté par /bin/sh.
  if (c.shell && /\/(da)?sh$/.test(c.shell) && /Syntax error: "?\(|\[\[: not found|source: not found|Bad substitution|failed to open files-from <\(/.test(logs)) {
    return { id: 'ctx-sh-not-bash', category: 'code',
      cause: E ? `Cron runs the command with ${c.shell}, which rejects bash syntax ([[ ]], source, <( ), arrays).`
        : `Le cron exécute la commande avec ${c.shell}, qui refuse la syntaxe bash ([[ ]], source, <( ), tableaux).`,
      action: E ? 'Put SHELL=/bin/bash at the top of the crontab, or run the script with bash and a #!/bin/bash shebang.'
        : 'Mettre SHELL=/bin/bash en tête de la crontab, ou lancer le script avec bash et un shebang #!/bin/bash.' }
  }

  // 7. Chemin absolu cité par l'erreur et absent de la machine (constaté) : le fait, sans deviner pourquoi.
  const gone = /No such file/i.test(logs) && c.paths?.find(p => !p.relative && !p.exists)
  if (gone) {
    return { id: 'ctx-path-absent', category: 'dependency',
      cause: E ? `"${gone.path}" does not exist on the machine at the time of the failure (checked by CronGuard).`
        : `« ${gone.path} » n'existe pas sur la machine au moment de l'échec (vérifié par CronGuard).`,
      action: E ? `Check what should create or mount "${gone.path}" (previous step, mount, name computed from the date).`
        : `Vérifier ce qui doit créer ou monter « ${gone.path} » (étape précédente, montage, nom calculé à partir de la date).` }
  }
  return overlapFinding(c, lang)
}

// Chevauchement : constaté, mais en dernier — il explique un verrou ou un doublon, pas une commande introuvable.
function overlapFinding(c: RunContext, lang: Lang = 'fr'): Finding | null {
  if (!c.overlap) return null
  const since = new Date(c.overlap.since * 1000).toISOString().slice(11, 16)
  return { id: 'ctx-overlap', category: 'timeout',
    cause: lang === 'en' ? `The previous run of this job was still going (pid ${c.overlap.pid}, started at ${since} UTC): the two overlapped.`
      : `L'exécution précédente de ce job tournait encore (pid ${c.overlap.pid}, lancée à ${since} UTC) : les deux se sont chevauchées.`,
    action: lang === 'en' ? 'Space out the schedule or shorten the job; CG_SKIP_IF_RUNNING=1 skips a run while the previous one is going (or use a flock lock).'
      : 'Espacer le planning ou raccourcir le job ; CG_SKIP_IF_RUNNING=1 saute une exécution tant que la précédente tourne (verrou flock en alternative).' }
}

/** Commandes de test à lancer soi-même quand rien n'établit la cause : reproduire la panne dans
 *  l'environnement exact du cron, et les différences constatées avec votre shell. Aucune déduction. */
export function diagnosticChecks(command: string | undefined, c?: RunContext, lang: Lang = 'fr'): string[] {
  const out: string[] = [], E = lang === 'en'
  if (command) {
    const q = command.replace(/'/g, `'\\''`)
    out.push(`${E ? "Reproduce with cron's environment:" : "Reproduire avec l'environnement du cron :"} env -i HOME=${c?.home || '$HOME'} LOGNAME=${c?.user || '$USER'} PATH=${c?.path || '/usr/bin:/bin'} SHELL=/bin/sh /bin/sh -c '${q}'`)
  }
  if (c?.loginOnlyVars?.length) out.push(`${E ? 'Variables present in your shell but missing under cron:' : 'Variables présentes dans votre shell mais absentes sous cron :'} ${c.loginOnlyVars.slice(0, 12).join(', ')}`)
  if (c?.loginPath && c.path && c.loginPath !== c.path) out.push(E ? `Your shell's PATH: ${c.loginPath.slice(0, 200)} — cron's PATH: ${c.path.slice(0, 200)}` : `PATH de votre shell : ${c.loginPath.slice(0, 200)} — PATH du cron : ${c.path.slice(0, 200)}`)
  if (!command) out.push(E ? "Rerun the job by hand as the cron user: sudo -u <user> env -i /bin/sh -c '<command>'" : "Relancer le job à la main sous l'utilisateur du cron : sudo -u <utilisateur> env -i /bin/sh -c '<commande>'")
  return out
}
