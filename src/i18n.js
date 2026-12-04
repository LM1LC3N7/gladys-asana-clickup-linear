// -----------------------------------------------------------------------------
// Texts shown to the user (status, button, scene errors), English and French.
// "%P" stands for the provider chosen (Asana, ClickUp or Linear), filled by
// `named()`. None of them ever holds a token or what the provider answered
// in free text.
// -----------------------------------------------------------------------------

/** The message with "%P" replaced by the provider's name. */
export function named(message, provider) {
  return { en: message.en.replaceAll('%P', provider), fr: message.fr.replaceAll('%P', provider) };
}

const TARGET = {
  en: '(Asana: the project gid; ClickUp: the list id; Linear: the team id)',
  fr: "(Asana : le gid du projet ; ClickUp : l'identifiant de la liste ; Linear : l'identifiant de l'équipe)",
};

export const T = {
  status: {
    bad_provider: {
      en: 'Choose the provider (Asana, ClickUp or Linear) in the configuration.',
      fr: 'Choisissez le fournisseur (Asana, ClickUp ou Linear) dans la configuration.',
    },
    no_token: {
      en: 'Type your personal %P token in the configuration.',
      fr: 'Saisissez votre jeton personnel %P dans la configuration.',
    },
    bad_token: {
      en: 'The %P token holds characters it never has (spaces, accents): copy it again.',
      fr: "Le jeton %P contient des caractères qu'il n'a jamais (espaces, accents) : copiez-le à nouveau.",
    },
    no_target: {
      en: `Type where the tasks are read and created ${TARGET.en}.`,
      fr: `Saisissez où les tâches sont lues et créées ${TARGET.fr}.`,
    },
    bad_target: {
      en: `The target does not read ${TARGET.en}: nothing is read nor created until it is fixed.`,
      fr: `La cible est illisible ${TARGET.fr} : rien n'est lu ni créé tant qu'elle n'est pas corrigée.`,
    },
    bad_time_zone: {
      en: 'The time zone is not a known IANA name (Europe/Paris, America/New_York): nothing is read nor created until it is fixed.',
      fr: "Le fuseau horaire n'est pas un nom IANA connu (Europe/Paris, America/New_York) : rien n'est lu ni créé tant qu'il n'est pas corrigé.",
    },
    config_unread: (seconds) => ({
      en: `The configuration could not be read from Gladys: new try in ${seconds} s.`,
      fr: `La configuration n'a pas pu être lue depuis Gladys : nouvel essai dans ${seconds} s.`,
    }),
    refused: {
      en: '%P refused the token (401): nothing is read nor created with it any more. Type another one, or check it with "Test the account".',
      fr: "%P a refusé le jeton (401) : plus rien n'est lu ni créé avec lui. Saisissez-en un autre, ou vérifiez-le avec « Tester le compte ».",
    },
    paused: (time, why) => ({
      en: `%P ${why === 'rate_limited' ? 'asked to slow down (429)' : 'is failing (5xx)'}: no request before ${time}.`,
      fr: `%P ${why === 'rate_limited' ? 'a demandé de ralentir (429)' : 'est en panne (5xx)'} : aucune requête avant ${time}.`,
    }),
    forbidden: {
      en: '%P accepts the token but refuses the target (no access, or it does not exist): check the project, list or team.',
      fr: "%P accepte le jeton mais refuse la cible (pas d'accès, ou elle n'existe pas) : vérifiez le projet, la liste ou l'équipe.",
    },
    too_many: {
      en: '%P lists more than 1000 open tasks in the target: the counters are not published (choose a smaller project, list or team).',
      fr: '%P liste plus de 1000 tâches ouvertes dans la cible : les compteurs ne sont pas publiés (choisissez un projet, une liste ou une équipe plus petits).',
    },
    read_failed: (why) => ({
      en: `The last reading of %P failed (${why.en}): new try at the next interval.`,
      fr: `La dernière lecture de %P a échoué (${why.fr}) : nouvel essai à l'intervalle suivant.`,
    }),
    waiting: {
      en: 'Connected (%P): first reading of the tasks soon.',
      fr: 'Connecté (%P) : première lecture des tâches bientôt.',
    },
    ready: (dueToday, overdue, time, cap) => ({
      en: `Connected (%P): ${dueToday} task(s) due today, ${overdue} overdue (read at ${time}). ${cap} task(s) created per 24 hours at most.`,
      fr: `Connecté (%P) : ${dueToday} tâche(s) du jour, ${overdue} en retard (lu à ${time}). ${cap} tâche(s) créée(s) par 24 heures au plus.`,
    }),
    data_unwritable: {
      en: ' /data could not be written: until it is, no trigger fires, and 2 tasks per 24 hours at most are created (counted in memory only: each restart gives them back).',
      fr: " /data n'a pas pu être écrit : tant qu'il ne l'est pas, aucun déclencheur ne part, et 2 tâches par 24 heures au plus sont créées (comptées en mémoire seulement : chaque redémarrage les rend).",
    },
    data_unreadable: {
      en: ' /data is unreadable: until it is read, no trigger fires, and 2 tasks per 24 hours at most are created (counted in memory only: each restart gives them back).',
      fr: " /data est illisible : tant qu'il n'est pas lu, aucun déclencheur ne part, et 2 tâches par 24 heures au plus sont créées (comptées en mémoire seulement : chaque redémarrage les rend).",
    },
  },

  // Why a task was not created, or may have been.
  reason: {
    bad_provider: { en: 'no provider chosen', fr: 'aucun fournisseur choisi' },
    no_token: { en: 'no %P token', fr: 'pas de jeton %P' },
    bad_token: { en: 'the %P token does not read', fr: 'le jeton %P est illisible' },
    no_target: { en: 'no target in the configuration', fr: 'pas de cible dans la configuration' },
    bad_target: {
      en: 'the target of the configuration does not read',
      fr: 'la cible de la configuration est illisible',
    },
    bad_time_zone: {
      en: 'the time zone of the configuration does not read',
      fr: 'le fuseau horaire de la configuration est illisible',
    },
    data_pending: { en: '/data is not read yet', fr: "/data n'est pas encore lu" },
    data_unsafe: {
      en: '/data is unreadable or could not be written: 2 tasks per 24 hours at most',
      fr: "/data est illisible ou n'a pas pu être écrit : 2 tâches par 24 heures au plus",
    },
    config_unread: {
      en: 'the configuration is not read yet',
      fr: "la configuration n'est pas encore lue",
    },
    empty_name: { en: 'the task name is empty', fr: 'le nom de la tâche est vide' },
    long_name: {
      en: 'the task name is longer than 500 characters',
      fr: 'le nom de la tâche dépasse 500 caractères',
    },
    long_notes: {
      en: 'the notes are longer than 5000 characters',
      fr: 'les notes dépassent 5000 caractères',
    },
    bad_due: {
      en: 'the due date does not read (YYYY-MM-DD, or a number of days from 0 to 365)',
      fr: "l'échéance est illisible (AAAA-MM-JJ, ou un nombre de jours de 0 à 365)",
    },
    queue_full: {
      en: 'too many requests waiting for their turn',
      fr: 'trop de requêtes attendent leur tour',
    },
    time: { en: 'no time left for the request', fr: 'plus le temps de faire la requête' },
    stopped: { en: 'the integration stopped', fr: "l'intégration s'est arrêtée" },
    paused: { en: '%P asked for a pause', fr: '%P a demandé une pause' },
    cap: {
      en: 'the cap of tasks created per 24 hours is reached',
      fr: 'le plafond de tâches créées par 24 heures est atteint',
    },
    refused: { en: 'the %P token was refused (401)', fr: 'le jeton %P a été refusé (401)' },
    forbidden: { en: 'refused by %P (no access)', fr: "refusé par %P (pas d'accès)" },
    not_found: { en: 'target not found by %P (404)', fr: 'cible introuvable chez %P (404)' },
    invalid: { en: 'refused by %P as invalid', fr: 'refusé par %P comme invalide' },
    rate_limited: { en: '%P asked to slow down (429)', fr: '%P a demandé de ralentir (429)' },
    server: { en: '%P failed (5xx)', fr: '%P en panne (5xx)' },
    timeout: { en: '%P did not answer in time', fr: "%P n'a pas répondu à temps" },
    network: { en: 'network error', fr: 'erreur réseau' },
    redirect: { en: 'unexpected redirect', fr: 'redirection inattendue' },
    http: { en: 'unexpected answer', fr: 'réponse inattendue' },
    graphql: { en: 'unexpected GraphQL error', fr: 'erreur GraphQL inattendue' },
    too_large: { en: 'answer too large', fr: 'réponse trop grande' },
    unreadable: { en: 'answer that does not read', fr: 'réponse illisible' },
    too_many: { en: 'more than 1000 open tasks', fr: 'plus de 1000 tâches ouvertes' },
    spacing: {
      en: 'the button was used less than 10 s ago',
      fr: 'le bouton a servi il y a moins de 10 s',
    },
  },

  created: {
    en: 'Task created in %P.',
    fr: 'Tâche créée dans %P.',
  },
  /** A creation that may have been done: never tried again. */
  uncertain: (why) => ({
    en: `The task may have been created in %P without confirmation (${why.en}): not tried again, to avoid a second task.`,
    fr: `La tâche a pu être créée dans %P sans confirmation (${why.fr}) : pas de nouvel essai, pour éviter une seconde tâche.`,
  }),

  check: {
    ok: (account, counts) => ({
      en: `%P accepted the token${account ? ` (account: ${account})` : ''}.${counts ? ` Last reading: ${counts.dueToday} task(s) due today, ${counts.overdue} overdue.` : ' The tasks are read at the next interval.'}`,
      fr: `%P a accepté le jeton${account ? ` (compte : ${account})` : ''}.${counts ? ` Dernière lecture : ${counts.dueToday} tâche(s) du jour, ${counts.overdue} en retard.` : ' Les tâches sont lues à l’intervalle suivant.'}`,
    }),
    refused: {
      en: '%P refused the token (401): type another one in the configuration.',
      fr: '%P a refusé le jeton (401) : saisissez-en un autre dans la configuration.',
    },
  },
};

/** An Error for a scene log: English first, then French. */
export function sceneError(message) {
  return new Error(`${message.en} | ${message.fr}`);
}

/** A reason alone, as a two-language message. */
export function reasonMessage(code, prefix = { en: 'Nothing created', fr: 'Rien créé' }) {
  const r = T.reason[code] ?? { en: code, fr: code };
  return { en: `${prefix.en}: ${r.en}.`, fr: `${prefix.fr} : ${r.fr}.` };
}

/** A reason as a two-language object (for a longer message). */
export const reasonOf = (code) => T.reason[code] ?? { en: code, fr: code };
