// Levier 3 (2026-11-08) : sens OFFICIEL des codes, sans modèle.
//   · code de sortie du shell (manuel bash « EXIT STATUS ») : 126, 127, 128+N = tué par le signal N ;
//   · code de curl « curl: (N) » (man curl, EXIT CODES) ;
//   · code de rsync « (code N) » (man rsync, EXIT VALUES).
// Écrit d'après ces tables, AVANT la collecte du jeu de test public5. Les codes trop vagues
// (1, 2…) ne disent rien : on ne conclut pas sur eux.
import type { Finding } from './run-context'

const SIGNALS: Record<number, [string, string, string]> = {   // signal → [nom, mécanisme, action]
  2:  ['SIGINT',  "le job a été interrompu (Ctrl-C ou arrêt demandé par un autre processus)", "Chercher qui interrompt le job (autre script, arrêt manuel) ; relancer."],
  6:  ['SIGABRT', "le programme s'est arrêté lui-même sur une erreur fatale (assertion, double libération mémoire, abort())", "Lire les dernières lignes du log avant l'arrêt ; vérifier une mise à jour récente du programme ou de ses bibliothèques."],
  9:  ['SIGKILL', "le job a été tué sans préavis : le plus souvent par le noyau faute de mémoire (OOM killer), sinon par un timeout dur ou un kill -9", 'Vérifier dmesg -T | grep -i "killed process" ; réduire le pic mémoire ou relever la limite.'],
  11: ['SIGSEGV', "le programme a planté sur un accès mémoire invalide (bug, ou bibliothèque incompatible)", 'Vérifier les mises à jour récentes du programme et des bibliothèques ; reproduire à la main pour obtenir la trace.'],
  13: ['SIGPIPE', "le job écrivait dans un tube dont le lecteur s'est fermé (ex. commande | head), ou une connexion coupée", "Vérifier la commande en aval du tube ; ignorer SIGPIPE si la sortie tronquée est voulue."],
  15: ['SIGTERM', "le job a reçu une demande d'arrêt : timeout (timeout, TimeoutStartSec), arrêt ou redémarrage de la machine ou du conteneur, ou kill", "Chercher l'origine : limite de durée du job, redémarrage planifié, déploiement du conteneur à la même heure."],
}

const CURL: Record<number, [string, string]> = {
  3:  ['L\'URL appelée par curl est mal formée (variable vide ou mal échappée dans la commande).', 'Afficher l\'URL réellement passée à curl (echo) ; mettre l\'URL entre guillemets.'],
  7:  ["curl n'a pas pu se connecter : rien n'écoute sur l'hôte et le port appelés (service arrêté, mauvais port, pare-feu qui refuse).", "Vérifier que le service tourne et écoute (nc -zv <hôte> <port>), puis relancer."],
  18: ['Le transfert curl s\'est terminé avant la fin du fichier : connexion coupée en cours de route.', 'Relancer avec reprise (curl -C -) et des tentatives (--retry).'],
  22: ["Le serveur a répondu par une erreur HTTP ≥ 400 (curl -f) : URL, droits ou service côté serveur.", "Relancer sans -f pour lire le code et le corps de la réponse (curl -i)."],
  23: ["curl n'a pas pu écrire ce qu'il recevait : disque plein ou dossier de destination non inscriptible pour l'utilisateur du cron.", "Vérifier l'espace disque (df -h) et les droits sur le dossier de destination."],
  28: ["L'opération curl a dépassé son délai : le service distant ne répond pas ou trop lentement.", "Vérifier l'état du service distant ; augmenter --max-time seulement si la durée est normale."],
  35: ['La négociation TLS a échoué (protocole ou chiffrement non supporté des deux côtés, ou proxy qui interfère).', 'Tester avec curl -v pour voir l\'étape qui échoue ; mettre à jour curl/OpenSSL.'],
  47: ['Trop de redirections : l\'URL boucle (souvent http ↔ https ou une page de connexion).', 'Appeler directement l\'URL finale ; vérifier une redirection vers une page de connexion.'],
  51: ['Le certificat du serveur ne correspond pas au nom appelé.', 'Appeler l\'hôte par un nom couvert par le certificat ; ne pas désactiver la vérification.'],
  52: ['Le serveur a fermé la connexion sans rien répondre (application plantée derrière, ou mauvais protocole/port).', 'Vérifier les logs du service appelé à la même heure.'],
  56: ['La connexion a été coupée pendant la réception (réinitialisée par le serveur ou un équipement réseau).', 'Relancer avec --retry ; vérifier les logs du serveur.'],
  60: ["Le certificat du serveur n'est pas vérifiable avec les autorités connues de la machine (CA interne, chaîne incomplète, ou magasin de certificats périmé).", "Mettre à jour le magasin (update-ca-certificates) ou passer la CA à curl (--cacert) ; ne pas utiliser -k."],
  67: ['Le serveur FTP/SFTP a refusé l\'identifiant ou le mot de passe.', 'Vérifier les identifiants lus par le job (fichier .netrc de l\'utilisateur du cron, variables).'],
  78: ["Le fichier distant demandé n'existe pas (chemin ou nom calculé faux, ex. date).", 'Afficher le chemin distant réellement demandé ; vérifier son calcul.'],
}

const RSYNC: Record<number, [string, string]> = {
  1:   ['rsync refuse la commande : erreur de syntaxe ou option inconnue (souvent des guillemets manquants autour de -e).', 'Afficher la commande rsync exacte ; mettre -e "ssh …" entre guillemets.'],
  2:   ['Les deux rsync sont incompatibles (versions ou options), ou le shell distant écrit du texte parasite au login.', "Vérifier que rien n'est affiché au login SSH distant (.bashrc) ; aligner les versions."],
  3:   ['rsync ne trouve pas un fichier ou dossier source/destination demandé.', 'Vérifier les chemins (absolus) et les droits de l\'utilisateur du cron.'],
  5:   ['Le protocole rsync n\'a pas pu démarrer côté distant (rsync absent du serveur, ou commande distante refusée).', 'Vérifier que rsync est installé côté distant et que la clé SSH autorise la commande.'],
  10:  ['Erreur réseau entre les deux machines (connexion impossible ou coupée).', 'Tester la connexion SSH seule ; vérifier le réseau et le pare-feu.'],
  11:  ['rsync n\'a pas pu lire ou écrire un fichier (disque plein, droits, système de fichiers en lecture seule).', 'Vérifier l\'espace disque et les droits côté destination.'],
  12:  ['Le flux rsync s\'est interrompu : la connexion SSH a été coupée, le rsync distant a planté, ou le disque distant est plein.', 'Lire les lignes juste au-dessus (côté distant) ; vérifier l\'espace disque distant et la connexion SSH.'],
  14:  ['rsync n\'a pas pu créer de processus (mémoire épuisée, souvent sur de très gros arbres de fichiers).', 'Vérifier la mémoire disponible ; découper la synchronisation par sous-dossiers.'],
  30:  ['rsync a dépassé son délai d\'attente (--timeout) : réseau ou disque trop lent.', 'Vérifier le réseau et la charge disque ; ajuster --timeout si nécessaire.'],
  255: ['La connexion SSH utilisée par rsync a échoué (clé refusée, hôte injoignable, clé d\'hôte inconnue).', 'Tester ssh seul avec la même clé, sous l\'utilisateur du cron.'],
}

// Codes de sortie de wget (man wget, « EXIT STATUS »).
const WGET: Record<number, [string, string]> = {
  // 1 = erreur générique : ne dit rien de la cause, pas de fiche (labo public5 : « status 5 » SSL masqué par « code 1 »).
  2: ['wget refuse la ligne de commande (option inconnue ou mal écrite, ou .wgetrc invalide).', 'Afficher la commande exacte ; vérifier les options et les guillemets autour de l\'URL.'],
  3: ['wget ne peut pas écrire le fichier de sortie (droits, disque plein, dossier absent).', 'Vérifier le dossier de destination (-O / -P) et les droits de l\'utilisateur du cron.'],
  4: ['wget : échec réseau (nom introuvable, connexion refusée ou expirée).', 'Tester l\'URL avec curl -v sous l\'utilisateur du cron ; vérifier le DNS et le pare-feu.'],
  5: ['wget : le certificat TLS du serveur n\'est pas vérifié.', 'Installer les certificats (ca-certificates) ou corriger le certificat du serveur ; éviter --no-check-certificate.'],
  6: ['wget : identifiant ou mot de passe refusé par le serveur.', 'Vérifier --user / --password ou le fichier .netrc lu par l\'utilisateur du cron.'],
  7: ['wget : erreur de protocole (réponse inattendue du serveur).', 'Relancer sans -q pour voir l\'échange ; vérifier l\'URL et le proxy.'],
  8: ['wget : le serveur a répondu par une erreur (404, 500, 403…).', 'Ouvrir l\'URL appelée : la page n\'existe pas, ou le serveur refuse ce chemin.'],
}
// English text of the tables above, same keys (alert language = English).
const SIGNALS_EN: Record<number, [string, string]> = {
  2:  ['the job was interrupted (Ctrl-C or a stop requested by another process)', 'Find what interrupts the job (another script, a manual stop); rerun.'],
  6:  ['the program stopped itself on a fatal error (assertion, double free, abort())', 'Read the last log lines before the stop; check for a recent update of the program or its libraries.'],
  9:  ['the job was killed without warning: most often by the kernel for lack of memory (OOM killer), otherwise by a hard timeout or a kill -9', 'Check dmesg -T | grep -i "killed process"; lower the memory peak or raise the limit.'],
  11: ['the program crashed on an invalid memory access (bug, or incompatible library)', 'Check recent updates of the program and libraries; reproduce by hand to get the trace.'],
  13: ['the job was writing to a pipe whose reader closed (e.g. command | head), or a cut connection', 'Check the command downstream of the pipe; ignore SIGPIPE if truncated output is intended.'],
  15: ['the job received a stop request: timeout (timeout, TimeoutStartSec), machine or container shutdown or restart, or kill', "Find the origin: the job's time limit, a scheduled restart, a container deployment at the same time."],
}
const CURL_EN: Record<number, [string, string]> = {
  3:  ['The URL given to curl is malformed (empty or badly escaped variable in the command).', 'Print the URL actually passed to curl (echo); quote the URL.'],
  7:  ['curl could not connect: nothing is listening on the host and port called (service stopped, wrong port, firewall refusing).', 'Check that the service is running and listening (nc -zv <host> <port>), then rerun.'],
  18: ['The curl transfer ended before the end of the file: the connection was cut midway.', 'Rerun with resume (curl -C -) and retries (--retry).'],
  22: ['The server answered with an HTTP error >= 400 (curl -f): URL, permissions or the service on the server side.', 'Rerun without -f to read the response code and body (curl -i).'],
  23: ['curl could not write what it received: disk full or destination directory not writable for the cron user.', 'Check disk space (df -h) and permissions on the destination directory.'],
  28: ['The curl operation timed out: the remote service does not answer, or too slowly.', 'Check the remote service state; raise --max-time only if the duration is normal.'],
  35: ['The TLS handshake failed (protocol or cipher not supported on both sides, or an interfering proxy).', 'Test with curl -v to see the failing step; update curl/OpenSSL.'],
  47: ['Too many redirects: the URL loops (often http <-> https or a login page).', 'Call the final URL directly; check for a redirect to a login page.'],
  51: ["The server's certificate does not match the name called.", 'Call the host by a name the certificate covers; do not disable verification.'],
  52: ['The server closed the connection without answering (application crashed behind it, or wrong protocol/port).', 'Check the called service logs at the same time.'],
  56: ['The connection was cut while receiving (reset by the server or a network device).', 'Rerun with --retry; check the server logs.'],
  60: ["The server's certificate cannot be verified with the machine's known authorities (internal CA, incomplete chain, or outdated certificate store).", 'Update the store (update-ca-certificates) or pass the CA to curl (--cacert); do not use -k.'],
  67: ['The FTP/SFTP server refused the user name or password.', "Check the credentials the job reads (the cron user's .netrc file, variables)."],
  78: ['The requested remote file does not exist (wrongly computed path or name, e.g. a date).', 'Print the remote path actually requested; check how it is computed.'],
}
const RSYNC_EN: Record<number, [string, string]> = {
  1:   ['rsync rejects the command: syntax error or unknown option (often missing quotes around -e).', 'Print the exact rsync command; quote -e "ssh …".'],
  2:   ['The two rsync are incompatible (versions or options), or the remote shell prints stray text at login.', 'Check that nothing is printed at the remote SSH login (.bashrc); align the versions.'],
  3:   ['rsync cannot find a requested source/destination file or directory.', "Check the paths (absolute) and the cron user's permissions."],
  5:   ['The rsync protocol could not start on the remote side (rsync missing on the server, or remote command refused).', 'Check that rsync is installed on the remote side and that the SSH key allows the command.'],
  10:  ['Network error between the two machines (connection impossible or cut).', 'Test the SSH connection alone; check the network and the firewall.'],
  11:  ['rsync could not read or write a file (disk full, permissions, read-only filesystem).', 'Check disk space and permissions on the destination.'],
  12:  ['The rsync stream was interrupted: the SSH connection was cut, the remote rsync crashed, or the remote disk is full.', 'Read the lines just above (remote side); check remote disk space and the SSH connection.'],
  14:  ['rsync could not create a process (memory exhausted, often on very large file trees).', 'Check available memory; split the sync by subdirectory.'],
  30:  ['rsync timed out (--timeout): network or disk too slow.', 'Check the network and disk load; adjust --timeout if needed.'],
  255: ['The SSH connection used by rsync failed (key refused, host unreachable, unknown host key).', 'Test ssh alone with the same key, as the cron user.'],
}
const WGET_EN: Record<number, [string, string]> = {
  2: ['wget rejects the command line (unknown or mistyped option, or invalid .wgetrc).', 'Print the exact command; check the options and the quotes around the URL.'],
  3: ['wget cannot write the output file (permissions, disk full, missing directory).', "Check the destination directory (-O / -P) and the cron user's permissions."],
  4: ['wget: network failure (name not found, connection refused or timed out).', 'Test the URL with curl -v as the cron user; check DNS and the firewall.'],
  5: ["wget: the server's TLS certificate is not verified.", "Install the certificates (ca-certificates) or fix the server's certificate; avoid --no-check-certificate."],
  6: ['wget: user name or password refused by the server.', 'Check --user / --password or the .netrc file read by the cron user.'],
  7: ['wget: protocol error (unexpected answer from the server).', 'Rerun without -q to see the exchange; check the URL and the proxy.'],
  8: ['wget: the server answered with an error (404, 500, 403…).', 'Open the called URL: the page does not exist, or the server refuses that path.'],
}
type Lang = 'fr' | 'en'
const pick = <T>(lang: Lang, fr: T, en: T): T => lang === 'en' ? en : fr
const WGET_VALUE_OPTS = new Set(['-O', '-o', '-a', '-P', '-t', '-T', '-U', '-e', '-i', '-B', '-w', '-Q', '-l', '--header', '--user', '--password', '--post-data', '--output-document', '--directory-prefix', '--tries', '--timeout'])

/** Outil appelé par la commande (après VAR=…, sudo, time, nice, env) et ses arguments, jusqu'au premier opérateur. */
function toolArgs(command: string | undefined): { tool: string; args: string[] } | null {
  const words = (command ?? '').trim().split(/\s+/)
  let i = 0
  while (i < words.length && (/^\w+=/.test(words[i]) || ['sudo', 'time', 'nice', 'env', 'nohup', '/usr/bin/time'].includes(words[i]))) i++
  if (i >= words.length) return null
  const tool = words[i].split('/').pop() ?? ''
  const args: string[] = []
  for (const w of words.slice(i + 1)) { if (/^(;|\||&&|\|\||&|[0-9]?>>?|<|2>&1)/.test(w)) break; args.push(w) }
  return { tool, args }
}

/** wget ou curl sans message (-q, -s) : la commande et le code de sortie suffisent. Mot isolé pris pour une 2e adresse. */
export function commandToolFinding(command: string | undefined, exitCode: number | undefined, lang: Lang = 'fr'): Finding | null {
  const t = toolArgs(command)
  if (!t) return null
  if (t.tool === 'wget') {
    const pos: string[] = []
    for (let i = 0; i < t.args.length; i++) {
      const a = t.args[i]
      if (WGET_VALUE_OPTS.has(a)) { i++; continue }
      if (a.startsWith('-')) continue
      pos.push(a.replace(/^['"]|['"]$/g, ''))
    }
    const stray = pos.find(p => !/:\/\//.test(p))
    if (stray && pos.length > 1 && exitCode !== 0) return { id: 'wget-stray-arg', category: 'code',
      cause: pick(lang, `wget a reçu « ${stray.slice(0, 80)} » comme une adresse de plus : la ligne contient sans doute un espace au lieu d'un « / » (ou d'un « ? ») dans l'URL.`,
        `wget received "${stray.slice(0, 80)}" as one more address: the line probably has a space instead of a "/" (or a "?") in the URL.`),
      action: pick(lang, "Écrire l'URL d'un seul tenant et la mettre entre guillemets.", 'Write the URL in one piece and quote it.') }
    if (exitCode !== undefined && WGET[exitCode]) return { id: `wget-${exitCode}`, category: exitCode === 3 ? 'resources' : exitCode === 2 ? 'code' : 'network',
      cause: pick(lang, `Code ${exitCode} de wget : ${WGET[exitCode][0]}`, `wget exit code ${exitCode}: ${WGET_EN[exitCode][0]}`), action: pick(lang, WGET, WGET_EN)[exitCode][1] }
  }
  if (t.tool === 'curl' && exitCode !== undefined && CURL[exitCode])
    return { id: `curl-${exitCode}`, category: exitCode === 23 ? 'resources' : exitCode === 22 || exitCode === 67 ? 'dependency' : 'network', cause: pick(lang, CURL, CURL_EN)[exitCode][0], action: pick(lang, CURL, CURL_EN)[exitCode][1] }
  return null
}

/** Code de curl ou de rsync lu dans les logs (prioritaire : plus précis qu'un code de sortie). */
export function toolCodeFinding(logs: string, lang: Lang = 'fr'): Finding | null {
  const c = /curl: \((\d+)\)|\[curl\] (\d+):/.exec(logs)
  const cn = c ? Number(c[1] ?? c[2]) : NaN
  if (CURL[cn]) return { id: `curl-${cn}`, category: cn === 23 ? 'resources' : cn === 22 || cn === 67 ? 'dependency' : 'network', cause: pick(lang, CURL, CURL_EN)[cn][0], action: pick(lang, CURL, CURL_EN)[cn][1] }
  const r = /rsync (?:error|warning):[^\n]*\(code (\d+)\)/.exec(logs)
  const rn = r ? Number(r[1]) : NaN
  if (RSYNC[rn]) return { id: `rsync-${rn}`, category: rn === 11 || rn === 14 ? 'resources' : rn === 1 || rn === 3 ? 'code' : 'network', cause: pick(lang, RSYNC, RSYNC_EN)[rn][0], action: pick(lang, RSYNC, RSYNC_EN)[rn][1] }
  // Code de sortie rapporté par cron lui-même (syslog) ou par run-parts (cron.daily…) : même sens que 126/127/128+N.
  const c2 = /grandchild #\d+ failed with exit status (\d+)|exited with return code (\d+)/.exec(logs)
  const viaCron = c2 ? exitCodeFinding(Number(c2[1] ?? c2[2]), lang) : null
  if (viaCron) return { ...viaCron, id: `cron-${viaCron.id}` }
  return null
}

/** Code de sortie du job : seulement les codes qui ont un sens précis (126, 127, 128+N). */
export function exitCodeFinding(exitCode: number | undefined, lang: Lang = 'fr'): Finding | null {
  if (exitCode === 126) return { id: 'exit-126', category: 'code',
    cause: pick(lang, "Code 126 : la commande a été trouvée mais ne peut pas être exécutée (droit d'exécution manquant, volume monté noexec, ou fichier qui n'est pas un exécutable).",
      'Code 126: the command was found but cannot be executed (missing execute permission, volume mounted noexec, or a file that is not an executable).'),
    action: pick(lang, 'Vérifier les droits (chmod +x) et le montage (findmnt -T <fichier>), ou lancer via son interpréteur (bash script.sh).',
      'Check the permissions (chmod +x) and the mount (findmnt -T <file>), or run it through its interpreter (bash script.sh).') }
  if (exitCode === 127) return { id: 'exit-127', category: 'dependency',
    cause: pick(lang, "Code 127 : la commande est introuvable dans le PATH du cron (PATH minimal /usr/bin:/bin) ou son nom est faux.",
      "Code 127: the command cannot be found in cron's PATH (minimal PATH /usr/bin:/bin) or its name is wrong."),
    action: pick(lang, 'Appeler la commande en chemin absolu (command -v <outil>) ou définir PATH= en tête de la crontab.',
      'Call the command by its absolute path (command -v <tool>) or set PATH= at the top of the crontab.') }
  if (exitCode !== undefined && exitCode > 128 && SIGNALS[exitCode - 128]) {
    const [name, why, fix] = SIGNALS[exitCode - 128]
    if (lang === 'en') return { id: `exit-${exitCode}`, category: exitCode === 137 ? 'resources' : exitCode === 143 ? 'timeout' : 'code',
      cause: `Code ${exitCode} = ${name}: ${SIGNALS_EN[exitCode - 128][0]}.`, action: SIGNALS_EN[exitCode - 128][1] }
    return { id: `exit-${exitCode}`, category: exitCode === 137 ? 'resources' : exitCode === 143 ? 'timeout' : 'code',
      cause: `Code ${exitCode} = ${name} : ${why}.`, action: fix }
  }
  return null
}
