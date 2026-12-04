import type {
  AccessRequest,
  AnkiAnswerResult,
  AnkiAnswerStatus,
  AnkiChapterState,
  AnkiHistoryEntry,
  AnkiLevel,
  AnkiLevelAnswer,
  AnkiLevelResult,
  AnkiReviewCard,
  Attempt,
  CompletedHistoryItem,
  CompletedSeriesRow,
  CourseSupport,
  Database,
  ExamSubject,
  GeneratedTicket,
  MedgameAnswerInput,
  MedgameOverview,
  MedgameResult,
  MedgameRunState,
  Question,
  Receipt,
  RequestStatus,
  RequestType,
  Role,
  SeriesFeedback,
  SeriesFeedbackReview,
  SeriesQuota,
  Subject,
  SubjectAssignment,
  TicketInfo,
  TicketItem,
  TicketStatus,
  TicketType,
  User,
  UserStatus,
} from '@/types'
import { requireSupabase } from '@/lib/supabase'
import { AppError, SERIES_LIMIT_MESSAGE, SERIES_SIZE } from '@/lib/utils'
import type {
  SaveChapterSubjectInput,
  SaveSubjectInput,
  ThemePackInput,
} from '@/lib/themes'

interface AccountCleanupResult {
  ok?: boolean
  deleted?: boolean
  receiptsCleaned?: boolean
  removedReceipts?: number
}

/**
 * Appelle l'endpoint serveur qui supprime le compte puis ses reçus Storage.
 * Le client ne peut pas supprimer le bucket `receipts` : les policies Storage
 * n'autorisent pas DELETE, et la clé service doit rester côté serveur.
 */
async function accountCleanup(
  action: 'finalize' | 'delete-tickets' | 'delete-renewal',
  payload: Record<string, unknown> = {},
): Promise<AccountCleanupResult> {
  const client = requireSupabase()
  const { data: sessionData } = await client.auth.getSession()
  const token = sessionData.session?.access_token
  if (!token) throw new AppError('AUTH_REQUIRED', 'Session expirée. Reconnecte-toi.')

  const response = await fetch('/api/account-cleanup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ action, ...payload }),
  })
  const body = (await response.json().catch(() => null)) as
    | (AccountCleanupResult & { error?: string })
    | null
  if (!response.ok) {
    throw new AppError(
      'ACCOUNT_CLEANUP_FAILED',
      body?.error || 'La suppression du compte est momentanément indisponible.',
    )
  }
  return body || {}
}

/* ------------------------------------------------------------------ */
/* Lignes Supabase                                                     */
/* ------------------------------------------------------------------ */

interface ProfileRow {
  id: string
  role: Role
  first_name: string
  last_name: string
  email: string
  status: UserStatus
  created_at: string
  activated_at: string | null
  expires_at: string | null
  rejection_reason: string | null
}

interface AccessRequestRow {
  id: string
  user_id: string
  user_name: string | null
  user_email: string | null
  type: RequestType
  receipt_path: string
  receipt_name: string
  receipt_mime: string
  receipt_size: number | null
  status: RequestStatus
  created_at: string
  reviewed_at: string | null
  note: string | null
  current_subject_id: string | null
  next_subject_id: string | null
  chosen_subject_id: string | null
  chosen_at: string | null
}

interface SubjectRow {
  id: string
  title: string
  description: string
  month_label: string
  published_at: string
  archived: boolean
  question_count: number
  chapter_id?: string | null
  question_file_name?: string | null
  answer_file_name?: string | null
}

interface AssignmentRow {
  id: string
  user_id: string
  subject_id: string | null
  request_id: string | null
  started_at: string
  expires_at: string
}

interface AttemptRow {
  id: string
  user_id: string
  subject_id: string
  question_ids: string[]
  answers: Record<string, string[]>
  score: number
  total: number
  created_at: string
  ue_id?: string | null
  chapter_ids?: string[] | null
  status?: 'in_progress' | 'completed' | 'abandoned' | null
  completed_at?: string | null
}

interface QuestionPayload {
  id: string
  subjectId?: string
  number: number
  matiere: string
  statement: string
  options: { A: string; B: string; C: string; D: string; E?: string }
  correctAnswers?: string[]
  explanation?: string
  selected?: string[]
}

/* ------------------------------------------------------------------ */
/* Mappers                                                             */
/* ------------------------------------------------------------------ */

function optional(value: string | null | undefined) {
  return value ?? undefined
}

export function mapProfile(row: ProfileRow): User {
  return {
    id: row.id,
    role: row.role,
    firstName: row.first_name,
    lastName: row.last_name,
    email: row.email,
    password: '',
    status: row.status,
    createdAt: row.created_at,
    activatedAt: optional(row.activated_at),
    expiresAt: optional(row.expires_at),
    rejectionReason: optional(row.rejection_reason),
  }
}

function mapSubject(row: SubjectRow): Subject {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    monthLabel: row.month_label,
    publishedAt: row.published_at,
    archived: row.archived,
    questionCount: row.question_count,
    chapterId: row.chapter_id ?? undefined,
    questionFileName: row.question_file_name ?? '',
    answerFileName: row.answer_file_name ?? '',
  }
}

function mapAssignment(row: AssignmentRow): SubjectAssignment {
  return {
    id: row.id,
    userId: row.user_id,
    subjectId: row.subject_id,
    requestId: optional(row.request_id),
    startedAt: row.started_at,
    expiresAt: row.expires_at,
  }
}

function mapAttempt(row: AttemptRow): Attempt {
  return {
    id: row.id,
    userId: row.user_id,
    subjectId: row.subject_id,
    questionIds: row.question_ids ?? [],
    answers: row.answers ?? {},
    score: row.score,
    total: row.total,
    createdAt: row.created_at,
    ueId: row.ue_id ?? undefined,
    chapterIds: row.chapter_ids ?? undefined,
    status: row.status ?? undefined,
    completedAt: row.completed_at ?? undefined,
  }
}

function mapRequest(
  row: AccessRequestRow,
  profiles: Map<string, ProfileRow>,
  signedUrls: Map<string, string>,
): AccessRequest {
  const profile = profiles.get(row.user_id)
  const placeholderReceipt = row.receipt_path === 'renewal'
  return {
    id: row.id,
    userId: row.user_id,
    userName:
      row.user_name?.trim() ||
      (profile ? `${profile.first_name} ${profile.last_name}` : 'Étudiant'),
    userEmail: row.user_email?.trim() || profile?.email || '',
    type: row.type,
    receipt: {
      dataUrl: placeholderReceipt ? '' : signedUrls.get(row.receipt_path) ?? '',
      name: row.receipt_name,
      mime: row.receipt_mime,
      size: row.receipt_size ?? 0,
      path: row.receipt_path,
    },
    status: row.status,
    createdAt: row.created_at,
    reviewedAt: optional(row.reviewed_at),
    note: optional(row.note),
    currentSubjectId: optional(row.current_subject_id),
    nextSubjectId: optional(row.next_subject_id),
    chosenSubjectId: optional(row.chosen_subject_id),
    chosenAt: optional(row.chosen_at),
  }
}

/* ------------------------------------------------------------------ */
/* Erreurs lisibles                                                    */
/* ------------------------------------------------------------------ */

const errorMessages: Record<string, string> = {
  ACCESS_EXPIRED: 'Votre accès a expiré. Contactez le docteur pour un nouveau ticket.',
  SERIES_LIMIT_REACHED: SERIES_LIMIT_MESSAGE,
  THEME_NOT_FOUND: 'Ce thème est introuvable dans le catalogue.',
  THEME_UNAVAILABLE:
    'Ce thème sera bientôt disponible : le docteur prépare encore ses questions.',
  INVALID_THEME_PACK: 'Le pack des neuf thèmes est incomplet ou invalide.',
  INVALID_THEME: 'Ce sujet ne correspond à aucun des neuf thèmes PACES.',
  INVALID_SUBJECT: 'Le sujet est incomplet : vérifiez le thème et le mois de publication.',
  INVALID_QUESTION_SET: 'La série envoyée ne correspond pas au thème sélectionné.',
  INVALID_ANSWERS: 'Les réponses envoyées sont invalides.',
  DUPLICATE_QUESTIONS: 'La série contient des questions en double.',
  FORBIDDEN: 'Cette action est réservée au docteur.',
  REQUEST_NOT_FOUND: 'Cette demande est introuvable ou a déjà été traitée.',
  ACTIVE_ASSIGNMENT_EXISTS: 'Cet étudiant dispose déjà d’un cycle actif.',
  SUBJECT_ALREADY_ASSIGNED:
    'Ce thème est lié à un historique : il ne peut plus être retiré du catalogue.',
  SUBJECT_NOT_FOUND: 'Ce thème est introuvable.',
  EMPTY_SUBJECT: 'Aucune question à ajouter au catalogue.',
  INVALID_CORRECTION:
    'Chaque question doit avoir une seule bonne réponse (A, B, C ou D) et une explication avant l’enregistrement.',
  ATTEMPT_NOT_FOUND: 'Ce résultat est introuvable.',
  ATTEMPT_OUT_OF_CYCLE:
    'Ce résultat appartient à un cycle précédent et n’est plus accessible.',
  STUDENT_NOT_FOUND: 'Étudiant introuvable.',
  INVALID_DURATION: 'La durée demandée est invalide.',
  SERIES_NOT_COMPLETE:
    'Vos 30 séries ne sont pas encore terminées. Un nouveau ticket sera disponible à la fin du cycle.',
  REQUEST_PENDING: 'Votre demande est en attente de validation.',
  INVALID_RATING: 'La note doit être entre 1 et 5 étoiles.',
  FEEDBACK_FORBIDDEN: 'Cette action est réservée au docteur.',
  INVALID_FULL_NAME: 'Indiquez votre nom et prénom.',
  INVALID_EMAIL: 'Saisissez une adresse email valide.',
  // MEDGAME
  MEDGAME_RUN_ACTIVE:
    'Une partie MEDGAME est déjà en cours dans cette UE : terminez-la ou abandonnez-la avant d’enregistrer de nouveaux chapitres.',
  MEDGAME_EMPTY_BANK:
    'Ces chapitres ne contiennent aucune question exploitable pour le moment.',
  MEDGAME_NOT_FOUND: 'Cette partie MEDGAME est introuvable.',
  MEDGAME_CLOSED: 'Cette partie MEDGAME est déjà terminée.',
  MEDGAME_EMPTY_LEVEL: 'Ce niveau ne contient aucune question.',
  // Séries Pré-concours
  INVALID_CHAPTER: 'Sélectionnez au moins un chapitre avant de lancer la série.',
  INVALID_COUNT: 'Le nombre de questions demandé est invalide.',
  CHAPTER_UNAVAILABLE:
    'Cette sélection ne contient pas encore assez de questions pour une série complète.',
  ATTEMPT_CLOSED: 'Cette série est déjà terminée.',
  ATTEMPT_INVALID: 'Cette série est introuvable ou a été altérée.',
}

function rawError(error: unknown): { message?: string; code?: string; details?: string } {
  return (error ?? {}) as { message?: string; code?: string; details?: string }
}

/** Message renvoyé par Supabase Auth pour de vrais mauvais identifiants.
 *  Sert de marqueur fiable pour ne compter que ceux-ci dans le verrou ticket
 *  (une coupure réseau ne doit pas consommer d'essai). */
export const INVALID_CREDENTIALS_MESSAGE = 'Email ou mot de passe incorrect.'

function messageFrom(error: unknown): string {
  const value = rawError(error)
  const raw = value.message?.trim() || value.details?.trim() || 'Une erreur est survenue.'
  if (errorMessages[raw]) return errorMessages[raw]
  if (errorMessages[value.code ?? '']) return errorMessages[value.code!]
  if (value.code === '23505') {
    return 'Cette opération existe déjà. Vérifiez la demande ou l’attribution en cours.'
  }
  if (/invalid login credentials/i.test(raw)) return INVALID_CREDENTIALS_MESSAGE
  if (/email not confirmed/i.test(raw)) {
    return 'Confirmez votre adresse email avant de vous connecter.'
  }
  if (/user already registered/i.test(raw)) {
    return 'Un compte existe déjà avec cet email. Connectez-vous pour renouveler.'
  }
  if (/password should be at least/i.test(raw)) {
    return 'Le mot de passe doit contenir au moins 8 caractères.'
  }
  return raw
}

export function asFrenchError(error: unknown): Error {
  const value = rawError(error)
  const raw = value.message?.trim() ?? ''
  const knownCode =
    (errorMessages[raw] && raw) ||
    (value.code && errorMessages[value.code] ? value.code : undefined)
  return new AppError(knownCode ?? value.code ?? 'UNEXPECTED_ERROR', messageFrom(error))
}

/* ------------------------------------------------------------------ */
/* Profil & snapshot                                                   */
/* ------------------------------------------------------------------ */

/**
 * Vrai si le profil existe encore. Sert à détecter un compte supprimé entre
 * deux rafraîchissements (purge automatique après la 30e série) : le JWT peut
 * rester valide environ une heure après la suppression du compte.
 */
export async function accountExists(userId: string): Promise<boolean> {
  const client = requireSupabase()
  const { data, error } = await client
    .from('profiles')
    .select('id')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw asFrenchError(error)
  return Boolean(data)
}

export async function fetchProfile(userId: string, attempts = 4): Promise<User> {
  const client = requireSupabase()
  let lastError: unknown = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const { data, error } = await client
      .from('profiles')
      .select('*')
      .eq('id', userId)
      .maybeSingle()
    if (error) lastError = error
    if (data) {
      // Une connexion plus récente sur le même compte révoque cette session.
      if (!(await isActiveSession())) {
        throw new AppError(
          'SESSION_REVOKED',
          'Cette session a été déconnectée : une nouvelle connexion a été ouverte sur ce compte.',
        )
      }
      return mapProfile(data as ProfileRow)
    }
    if (attempt < attempts - 1) {
      await new Promise((resolve) => window.setTimeout(resolve, 350))
    }
  }
  throw asFrenchError(
    lastError ?? new Error('Votre profil est en cours de création. Réessayez dans un instant.'),
  )
}

async function signReceiptUrls(paths: string[]): Promise<Map<string, string>> {
  const client = requireSupabase()
  const unique = [...new Set(paths.filter(Boolean))]
  const signed = new Map<string, string>()
  for (let offset = 0; offset < unique.length; offset += 50) {
    const batch = unique.slice(offset, offset + 50)
    const { data, error } = await client.storage.from('receipts').createSignedUrls(batch, 3600)
    if (error) continue
    for (const item of data ?? []) {
      if (item.path && item.signedUrl) signed.set(item.path, item.signedUrl)
    }
  }
  return signed
}

export function emptyDatabase(): Database {
  return {
    version: 3,
    users: [],
    requests: [],
    subjects: [],
    assignments: [],
    questions: [],
    attempts: [],
    medgameSeriesUsed: 0,
  }
}

/**
 * Charge le snapshot visible par l'utilisateur connecté. Les questions ne
 * sont jamais incluses : les corrigés passent uniquement par les RPC.
 */
export async function fetchDatabase(currentProfile?: User): Promise<Database> {
  const client = requireSupabase()
  let profile = currentProfile
  if (!profile) {
    const { data, error } = await client.auth.getUser()
    if (error || !data.user) return emptyDatabase()
    profile = await fetchProfile(data.user.id)
  }

  const professor = profile.role === 'professor'

  const profilesQuery = professor
    ? client.from('profiles').select('*').order('created_at', { ascending: false })
    : client.from('profiles').select('*').eq('id', profile.id)
  const requestsQuery = professor
    ? client.from('access_requests').select('*').order('created_at', { ascending: false })
    : client
        .from('access_requests')
        .select('*')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false })
  const subjectsQuery = client
    .from('subjects')
    .select('*')
    .order('published_at', { ascending: true })
  const assignmentsQuery = professor
    ? client.from('subject_assignments').select('*').order('started_at', { ascending: false })
    : client
        .from('subject_assignments')
        .select('*')
        .eq('user_id', profile.id)
        .order('started_at', { ascending: false })
  const attemptsQuery = professor
    ? client.from('attempts').select('*').order('created_at', { ascending: false })
    : client
        .from('attempts')
        .select('*')
        .eq('user_id', profile.id)
        .order('created_at', { ascending: false })

  const [profilesResult, requestsResult, subjectsResult, assignmentsResult, attemptsResult] =
    await Promise.all([
      profilesQuery,
      requestsQuery,
      subjectsQuery,
      assignmentsQuery,
      attemptsQuery,
    ])

  for (const result of [
    profilesResult,
    requestsResult,
    subjectsResult,
    assignmentsResult,
    attemptsResult,
  ]) {
    if (result.error) throw asFrenchError(result.error)
  }

  const profiles = (profilesResult.data ?? []) as ProfileRow[]
  const profileMap = new Map(profiles.map((row) => [row.id, row]))
  const requestRows = (requestsResult.data ?? []) as AccessRequestRow[]

  // Le docteur ne signe que les reçus à traiter ; les anciens sont résolus à
  // la demande depuis l'interface. L'étudiant voit tous ses propres reçus.
  const paths = requestRows
    .filter(
      (row) =>
        (professor === false || row.status === 'pending') && row.receipt_path !== 'renewal',
    )
    .map((row) => row.receipt_path)
  const signedUrls = await signReceiptUrls(paths)

  const assignments = ((assignmentsResult.data ?? []) as AssignmentRow[]).map(mapAssignment)
  const allAttempts = ((attemptsResult.data ?? []) as AttemptRow[]).map(mapAttempt)
  // L'étudiant ne voit que les séries de son cycle courant. Les lignes restent
  // en base pour l'audit et le docteur, mais l'historique est remis à zéro à
  // chaque renouvellement.
  const currentAssignment = assignments
    .slice()
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())[0]
  let attempts: Attempt[] = []
  if (professor) {
    attempts = allAttempts
  } else if (currentAssignment) {
    attempts = allAttempts.filter(
      (attempt) =>
        new Date(attempt.createdAt).getTime() >=
        new Date(currentAssignment.startedAt).getTime(),
    )
  }

  // Séries consommées par MEDGAME : elles partagent le quota de 30 séries
  // avec Pré-concours, donc le compteur du tableau de bord doit les inclure.
  let medgameSeriesUsed = 0
  if (!professor) {
    const { count, error: consumptionError } = await client
      .from('series_consumptions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', profile.id)
      .is('archived_at', null)
    if (consumptionError) throw asFrenchError(consumptionError)
    medgameSeriesUsed = count ?? 0
  }

  return {
    version: 3,
    users: profiles.map(mapProfile),
    requests: requestRows.map((row) => mapRequest(row, profileMap, signedUrls)),
    subjects: ((subjectsResult.data ?? []) as SubjectRow[]).map(mapSubject),
    assignments,
    attempts,
    questions: [],
    medgameSeriesUsed,
  }
}

/* ------------------------------------------------------------------ */
/* Authentification                                                    */
/* ------------------------------------------------------------------ */

const APP_SESSION_KEY = 'medqcm.appSessionId'

function createAppSessionId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID()
  }
  return `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export function getAppSessionId(): string {
  try {
    const existing = localStorage.getItem(APP_SESSION_KEY)
    if (existing) return existing
    const created = createAppSessionId()
    localStorage.setItem(APP_SESSION_KEY, created)
    return created
  } catch {
    return createAppSessionId()
  }
}

function clearAppSessionId() {
  try {
    localStorage.removeItem(APP_SESSION_KEY)
  } catch {
    /* noop */
  }
}

/**
 * Enregistre la session courante côté serveur et révoque les anciennes
 * sessions du même compte. Si la migration n'est pas encore appliquée, on
 * ignore l'erreur pour ne pas bloquer la connexion.
 */
export async function registerActiveSession(): Promise<void> {
  const client = requireSupabase()
  const sessionId = getAppSessionId()
  const { error } = await client.rpc('register_active_session', {
    p_session_id: sessionId,
  })
  if (error) return
}

export async function isActiveSession(): Promise<boolean> {
  const client = requireSupabase()
  const sessionId = getAppSessionId()
  const { data, error } = await client.rpc('is_active_session', {
    p_session_id: sessionId,
  })
  if (error) return true // Migration absente : on ne déconnecte pas.
  return data !== false
}

export async function revokeActiveSession(): Promise<void> {
  const client = requireSupabase()
  const sessionId = getAppSessionId()
  await client.rpc('revoke_active_session', { p_session_id: sessionId })
  clearAppSessionId()
}

export async function signIn(email: string, password: string): Promise<User> {
  const client = requireSupabase()
  const { data, error } = await client.auth.signInWithPassword({
    email: email.trim().toLowerCase(),
    password,
  })
  if (error) throw asFrenchError(error)
  if (!data.user) throw new Error('Connexion impossible. Réessayez.')
  await registerActiveSession()
  return fetchProfile(data.user.id)
}

/* ------------------------------------------------------------------ */
/* Verrou progressif de la connexion par ticket (passe 2 sécurité)      */
/* ------------------------------------------------------------------ */

export interface TicketLoginGate {
  blocked: boolean
  retrySeconds: number
  message: string
}

/** Contrôle avant la tentative : le ticket est-il temporairement verrouillé ? */
export async function ticketLoginCheck(email: string): Promise<TicketLoginGate | null> {
  try {
    const client = requireSupabase()
    const { data, error } = await client.rpc('ticket_login_check', { p_email: email })
    if (error) return null // Migration absente : on ne bloque pas l'étudiant.
    return data as TicketLoginGate
  } catch {
    return null
  }
}

/** Enregistre un échec et renvoie l'état du verrou (éventuellement déclenché). */
export async function ticketLoginFailure(email: string): Promise<TicketLoginGate | null> {
  try {
    const client = requireSupabase()
    const { data, error } = await client.rpc('ticket_login_failure', { p_email: email })
    if (error) return null
    return data as TicketLoginGate
  } catch {
    return null
  }
}

/** Connexion réussie : remise à zéro du compteur et du niveau d'escalade. */
export async function ticketLoginSuccess(email: string): Promise<void> {
  try {
    const client = requireSupabase()
    await client.rpc('ticket_login_success', { p_email: email })
  } catch {
    // Migration absente ou erreur réseau : on ne bloque pas l'étudiant.
  }
}

export async function signOut() {
  const client = requireSupabase()
  await revokeActiveSession()
  await client.auth.signOut()
}

/** Enregistre l'historique puis supprime le compte si les 30 séries sont terminées. */
export async function finalizeCompletedAccount(): Promise<boolean> {
  const result = await accountCleanup('finalize')
  return Boolean(result.deleted)
}

interface CompletedHistoryRow {
  id: string
  ticket_code: string
  student_label: string
  started_at: string | null
  completed_at: string | null
  deleted_at: string
  series_summary: unknown
  average: number | null
  created_at: string
}

function mapCompletedHistory(row: CompletedHistoryRow): CompletedHistoryItem {
  return {
    id: row.id,
    ticketCode: row.ticket_code,
    studentLabel: row.student_label,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    deletedAt: row.deleted_at,
    series: Array.isArray(row.series_summary)
      ? (row.series_summary as CompletedSeriesRow[])
      : [],
    average: row.average ?? 0,
    createdAt: row.created_at,
  }
}

export async function listCompletedHistory(): Promise<CompletedHistoryItem[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('list_completed_history')
  if (error) throw asFrenchError(error)
  return ((data ?? []) as CompletedHistoryRow[]).map(mapCompletedHistory)
}

export async function deleteCompletedHistory(id: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('delete_completed_history', { p_id: id })
  if (error) throw asFrenchError(error)
}

export interface StudentRegistration {
  firstName: string
  lastName: string
  email: string
  password: string
  receipt: Receipt
}

async function uploadReceipt(userId: string, receipt: Receipt): Promise<string> {
  const client = requireSupabase()
  const response = await fetch(receipt.dataUrl)
  const blob = await response.blob()
  const safeName =
    receipt.name
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(-90) || 'recu'
  const path = `${userId}/${Date.now()}-${safeName}`
  const { error } = await client.storage.from('receipts').upload(path, blob, {
    contentType: receipt.mime,
    cacheControl: '3600',
    upsert: false,
  })
  if (error) throw asFrenchError(error)
  return path
}

async function insertRequest(
  userId: string,
  type: RequestType,
  receipt: Receipt,
): Promise<void> {
  const client = requireSupabase()
  const path = await uploadReceipt(userId, receipt)
  const { error } = await client.from('access_requests').insert({
    user_id: userId,
    type,
    receipt_path: path,
    receipt_name: receipt.name,
    receipt_mime: receipt.mime,
    receipt_size: receipt.size,
    status: 'pending',
  })
  if (error) throw asFrenchError(error)
}

export async function registerStudent(input: StudentRegistration): Promise<User> {
  const client = requireSupabase()
  const { data, error } = await client.auth.signUp({
    email: input.email.trim().toLowerCase(),
    password: input.password,
    options: {
      data: {
        first_name: input.firstName.trim(),
        last_name: input.lastName.trim(),
      },
    },
  })
  if (error) throw asFrenchError(error)
  if (!data.user) throw new Error('La création du compte a échoué. Réessayez.')
  if (!data.session) {
    throw new Error(
      'La confirmation d’email est encore activée dans Supabase. Désactivez-la (Authentication → Providers → Email) pour que l’inscription puisse déposer le reçu.',
    )
  }
  await registerActiveSession()
  const profile = await fetchProfile(data.user.id)
  await insertRequest(profile.id, 'initial', input.receipt)
  return profile
}

export async function submitRenewal(receipt: Receipt): Promise<void> {
  const client = requireSupabase()
  const { data, error } = await client.auth.getUser()
  if (error || !data.user) throw new Error('Votre session a expiré. Reconnectez-vous.')
  await insertRequest(data.user.id, 'renewal', receipt)
}

export async function renewNow(fullName: string, email: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('renew_now', {
    p_full_name: fullName.trim(),
    p_email: email.trim(),
  })
  if (error) throw asFrenchError(error)
}

/* ------------------------------------------------------------------ */
/* Actions docteur                                                     */
/* ------------------------------------------------------------------ */

export async function approveRequest(requestId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('approve_access_request', {
    p_request_id: requestId,
  })
  if (error) throw asFrenchError(error)
}

export async function rejectRequest(requestId: string, note?: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('reject_access_request', {
    p_request_id: requestId,
    p_note: note?.trim() || null,
  })
  if (error) throw asFrenchError(error)
}

export async function deleteRenewal(requestId: string): Promise<void> {
  await accountCleanup('delete-renewal', { requestId })
}

export async function assignSubjectToStudent(
  subjectId: string,
  userId: string,
): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('assign_subject_to_student', {
    p_user_id: userId,
    p_subject_id: subjectId,
  })
  if (error) throw asFrenchError(error)
}

export async function revokeAccess(userId: string, note?: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('revoke_access', {
    p_user_id: userId,
    p_note: note?.trim() || null,
  })
  if (error) throw asFrenchError(error)
}

export async function extendAccess(userId: string, days = 30): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('extend_access', {
    p_user_id: userId,
    p_days: days,
  })
  if (error) throw asFrenchError(error)
}

export interface SubjectQuestionInput {
  number: number
  matiere: string
  statement: string
  options: { A: string; B: string; C: string; D: string; E?: string }
  correctAnswers: string[]
  explanation: string
}

export interface PublishSubjectInput {
  title: string
  description: string
  monthLabel: string
  questions: SubjectQuestionInput[]
}

export async function publishThemePack(input: ThemePackInput): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('publish_theme_pack', { p_pack: input })
  if (error) throw asFrenchError(error)
}

/**
 * Enregistre un sujet unique par thème. La fonction SQL met à jour le sujet
 * existant (même titre officiel) et remplace ses questions dans la même
 * transaction ; les tentatives conservent leur copie figée du corrigé.
 */
export async function saveSubject(input: SaveSubjectInput): Promise<Subject> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('save_subject', {
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_month_label: input.monthLabel.trim(),
    p_questions: input.questions ?? null,
    p_question_file_name: input.questionFileName?.trim() || null,
    p_answer_file_name: input.answerFileName?.trim() || null,
  })
  if (error) throw asFrenchError(error)
  const payload = data as {
    id: string
    title?: string
    description?: string
    monthLabel?: string
    publishedAt?: string
    archived?: boolean
    questionCount?: number
    questionFileName?: string | null
    answerFileName?: string | null
  }
  return {
    id: String(payload.id),
    title: payload.title ?? input.title.trim(),
    description: payload.description ?? input.description.trim(),
    monthLabel: payload.monthLabel ?? input.monthLabel.trim(),
    publishedAt: payload.publishedAt ?? new Date().toISOString(),
    archived: payload.archived ?? false,
    questionCount: payload.questionCount ?? input.questions?.length ?? 0,
    questionFileName:
      payload.questionFileName ?? input.questionFileName?.trim() ?? '',
    answerFileName:
      payload.answerFileName ?? input.answerFileName?.trim() ?? '',
  }
}

export async function saveChapterSubject(input: SaveChapterSubjectInput): Promise<Subject> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('save_chapter_subject', {
    p_subject_id: input.subjectId ?? null,
    p_ue_id: input.themeId,
    p_chapter_id: input.chapterId,
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_month_label: input.monthLabel.trim(),
    p_questions: input.questions ?? null,
    p_question_file_name: input.questionFileName?.trim() || null,
    p_answer_file_name: input.answerFileName?.trim() || null,
  })
  if (error) throw asFrenchError(error)
  const payload = data as {
    id: string
    title?: string
    description?: string
    monthLabel?: string
    publishedAt?: string
    archived?: boolean
    questionCount?: number
    chapterId?: string | null
    questionFileName?: string | null
    answerFileName?: string | null
  }
  return {
    id: String(payload.id),
    title: payload.title ?? input.title.trim(),
    description: payload.description ?? input.description.trim(),
    monthLabel: payload.monthLabel ?? input.monthLabel.trim(),
    publishedAt: payload.publishedAt ?? new Date().toISOString(),
    archived: payload.archived ?? false,
    questionCount: payload.questionCount ?? input.questions?.length ?? 0,
    chapterId: payload.chapterId ?? input.chapterId,
    questionFileName:
      payload.questionFileName ?? input.questionFileName?.trim() ?? '',
    answerFileName:
      payload.answerFileName ?? input.answerFileName?.trim() ?? '',
  }
}

export async function publishSubject(input: PublishSubjectInput): Promise<Subject> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('publish_subject', {
    p_title: input.title.trim(),
    p_description: input.description.trim(),
    p_month_label: input.monthLabel.trim(),
    p_questions: input.questions,
  })
  if (error) throw asFrenchError(error)
  return {
    id: String(data),
    title: input.title.trim(),
    description: input.description.trim(),
    monthLabel: input.monthLabel.trim(),
    publishedAt: new Date().toISOString(),
    archived: false,
    questionCount: input.questions.length,
  }
}

export async function removeSubject(subjectId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('remove_subject', { p_subject_id: subjectId })
  if (error) throw asFrenchError(error)
}

/* ------------------------------------------------------------------ */
/* Quiz                                                                */
/* ------------------------------------------------------------------ */

export interface QuizPayload {
  assignmentId: string
  assignmentExpiresAt: string
  /**
   * Tentative ouverte au lancement de la série : elle permet de compter la
   * série même si l'étudiant quitte sans répondre, et de reprendre la série
   * après un rafraîchissement de la page.
   */
  attemptId?: string
  subject: Subject
  questions: Question[]
}

export interface ChapterQuizPayload {
  attemptId: string
  assignmentId: string
  assignmentExpiresAt: string
  ueId: string
  chapterIds: string[]
  questions: Question[]
}

export async function startChapterQuiz(
  ueId: string,
  chapterIds: string[],
  count = SERIES_SIZE,
): Promise<ChapterQuizPayload> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('start_chapter_quiz', {
    p_ue_id: ueId,
    p_chapter_ids: chapterIds,
    p_count: count,
  })
  if (error) throw asFrenchError(error)
  const payload = data as {
    attemptId: string
    assignmentId: string
    assignmentExpiresAt: string
    ueId: string
    chapterIds: string[]
    questions: QuestionPayload[]
  }
  return {
    attemptId: payload.attemptId,
    assignmentId: payload.assignmentId,
    assignmentExpiresAt: payload.assignmentExpiresAt,
    ueId: payload.ueId ?? ueId,
    chapterIds: payload.chapterIds ?? chapterIds,
    questions: (payload.questions ?? []).map((question) => ({
      id: question.id,
      subjectId: question.subjectId ?? '',
      number: question.number,
      matiere: question.matiere,
      statement: question.statement,
      options: question.options,
      correctAnswers: [],
      explanation: '',
    })),
  }
}

export async function startQuiz(
  subjectId: string,
  count = SERIES_SIZE,
): Promise<QuizPayload> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('start_quiz', {
    p_subject_id: subjectId,
    p_count: count,
  })
  if (error) throw asFrenchError(error)
  const payload = data as {
    assignmentId: string
    assignmentExpiresAt: string
    attemptId?: string
    subject: {
      id: string
      title: string
      description: string
      monthLabel: string
      publishedAt: string
      questionCount: number
    }
    questions: QuestionPayload[]
  }
  return {
    assignmentId: payload.assignmentId,
    assignmentExpiresAt: payload.assignmentExpiresAt,
    attemptId: payload.attemptId,
    subject: {
      id: payload.subject.id,
      title: payload.subject.title,
      description: payload.subject.description,
      monthLabel: payload.subject.monthLabel,
      publishedAt: payload.subject.publishedAt,
      archived: false,
      questionCount: payload.subject.questionCount,
    },
    questions: (payload.questions ?? []).map((question) => ({
      id: question.id,
      subjectId: payload.subject.id,
      number: question.number,
      matiere: question.matiere,
      statement: question.statement,
      options: question.options,
      correctAnswers: [],
      explanation: '',
    })),
  }
}

export interface SubmitAttemptResult {
  attemptId: string
  score: number
  total: number
  subjectId: string
  assignmentExpiresAt: string
  ueId?: string
  chapterIds?: string[]
}

export async function saveChapterAttempt(input: {
  attemptId: string
  answers: Record<string, string[]>
}): Promise<SubmitAttemptResult> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('submit_chapter_attempt', {
    p_attempt_id: input.attemptId,
    p_answers: input.answers,
  })
  if (error) throw asFrenchError(error)
  const payload = data as SubmitAttemptResult
  return {
    attemptId: payload.attemptId,
    score: payload.score,
    total: payload.total,
    subjectId: payload.subjectId,
    assignmentExpiresAt: payload.assignmentExpiresAt,
    ueId: payload.ueId,
    chapterIds: payload.chapterIds,
  }
}

export async function abandonSeries(attemptId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('abandon_series', { p_attempt_id: attemptId })
  if (error) throw asFrenchError(error)
}

export async function saveAttempt(input: {
  subjectId: string
  questionIds: string[]
  answers: Record<string, string[]>
}): Promise<SubmitAttemptResult> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('submit_attempt', {
    p_subject_id: input.subjectId,
    p_question_ids: input.questionIds,
    p_answers: input.answers,
  })
  if (error) throw asFrenchError(error)
  const payload = data as SubmitAttemptResult
  return {
    attemptId: payload.attemptId,
    score: payload.score,
    total: payload.total,
    subjectId: payload.subjectId,
    assignmentExpiresAt: payload.assignmentExpiresAt,
    ueId: payload.ueId,
    chapterIds: payload.chapterIds,
  }
}

export interface AttemptReview {
  attempt: Attempt
  questions: Question[]
}

export async function getAttemptReview(attemptId: string): Promise<AttemptReview> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('get_attempt_review', {
    p_attempt_id: attemptId,
  })
  if (error) throw asFrenchError(error)
  const payload = data as {
    attempt: {
      id: string
      userId: string
      subjectId: string
      score: number
      total: number
      createdAt: string
      ueId?: string | null
      chapterIds?: string[] | null
      status?: 'in_progress' | 'completed' | 'abandoned' | null
      completedAt?: string | null
    }
    questions: QuestionPayload[]
  }
  const questions: Question[] = (payload.questions ?? []).map((question) => ({
    id: question.id,
    subjectId: payload.attempt.subjectId,
    number: question.number,
    matiere: question.matiere,
    statement: question.statement,
    options: question.options,
    correctAnswers: question.correctAnswers ?? [],
    explanation: question.explanation ?? '',
  }))
  const answers: Record<string, string[]> = {}
  for (const question of payload.questions ?? []) {
    answers[question.id] = question.selected ?? []
  }
  return {
    attempt: {
      id: payload.attempt.id,
      userId: payload.attempt.userId,
      subjectId: payload.attempt.subjectId,
      questionIds: questions.map((question) => question.id),
      answers,
      score: payload.attempt.score,
      total: payload.attempt.total,
      createdAt: payload.attempt.createdAt,
      ueId: payload.attempt.ueId ?? undefined,
      chapterIds: payload.attempt.chapterIds ?? undefined,
      status: payload.attempt.status ?? undefined,
      completedAt: payload.attempt.completedAt ?? undefined,
    },
    questions,
  }
}

/* ------------------------------------------------------------------ */
/* Avis des étudiants sur les séries                                   */
/* ------------------------------------------------------------------ */

function mapFeedback(payload: {
  attemptId: string
  userId: string
  rating: number
  comment?: string | null
  createdAt: string
  updatedAt?: string | null
}): SeriesFeedback {
  return {
    attemptId: payload.attemptId,
    userId: payload.userId,
    rating: payload.rating,
    comment: payload.comment ?? '',
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt ?? undefined,
  }
}

/**
 * Enregistre (ou met à jour) l'avis d'une série terminée.
 * Lève si la migration `series_feedback` n'est pas encore appliquée :
 * l'appelant garde alors le repli local.
 */
export async function saveSeriesFeedback(input: {
  attemptId: string
  rating: number
  comment: string
}): Promise<SeriesFeedback> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('save_series_feedback', {
    p_attempt_id: input.attemptId,
    p_rating: Math.min(5, Math.max(1, Math.round(input.rating))),
    p_comment: input.comment.trim().slice(0, 500),
  })
  if (error) throw asFrenchError(error)
  return mapFeedback(data as Parameters<typeof mapFeedback>[0])
}

export async function getMySeriesFeedback(attemptId: string): Promise<SeriesFeedback | null> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('get_my_series_feedback', {
    p_attempt_id: attemptId,
  })
  if (error) throw asFrenchError(error)
  if (!data) return null
  return mapFeedback(data as Parameters<typeof mapFeedback>[0])
}

/** Tous les avis, réservé au docteur. */
export async function listSeriesFeedbacks(): Promise<SeriesFeedbackReview[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('list_series_feedbacks')
  if (error) throw asFrenchError(error)
  const rows = (data ?? []) as Array<{
    attemptId: string
    userId: string
    userName?: string | null
    userEmail?: string | null
    rating: number
    comment?: string | null
    createdAt: string
    updatedAt?: string | null
    ueId?: string | null
    chapterIds?: string[] | null
    score: number
    total: number
    attemptCreatedAt: string
  }>
  return rows.map((row) => ({
    attemptId: row.attemptId,
    userId: row.userId,
    rating: row.rating,
    comment: row.comment ?? '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? undefined,
    userName: row.userName ?? 'Étudiant',
    userEmail: row.userEmail ?? '',
    ueId: row.ueId ?? undefined,
    chapterIds: row.chapterIds ?? undefined,
    score: row.score,
    total: row.total,
    attemptCreatedAt: row.attemptCreatedAt,
  }))
}

/* ------------------------------------------------------------------ */
/* Justificatifs                                                       */
/* ------------------------------------------------------------------ */

export async function resolveReceiptUrl(path: string): Promise<string> {
  const client = requireSupabase()
  const { data, error } = await client.storage.from('receipts').createSignedUrl(path, 3600)
  if (error) throw asFrenchError(error)
  return data.signedUrl
}

/* ------------------------------------------------------------------ */
/* Tickets d'accès (1 ticket = 30 séries)                              */
/* ------------------------------------------------------------------ */

/**
 * Génère un lot de tickets (docteur uniquement).
 * Retourne les codes + numéros en clair : à copier immédiatement,
 * ils ne seront plus jamais lisibles (hash bcrypt côté Auth).
 */
export async function generateTickets(
  count: number,
  type: TicketType = 'series',
): Promise<GeneratedTicket[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('generate_tickets_typed', {
    p_count: count,
    p_type: type,
  })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{ code: string; secret: string; type: TicketType }>).map((row) => ({
    code: row.code,
    secret: row.secret,
    type: row.type ?? type,
  }))
}

/** Tous les tickets (docteur uniquement). */
export async function listTickets(): Promise<TicketItem[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('list_tickets')
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    code: string
    status: TicketStatus
    series_used: number
    created_at: string
    used_at: string | null
    last_login_at: string | null
    secret: string | null
    type: TicketType
    expires_at: string | null
    anki_chapters: number
    anki_completed: number
    archived_at?: string | null
    last_activity_at?: string | null
  }>).map((row) => ({
    code: row.code,
    secret: row.secret,
    status: row.status,
    type: row.type ?? 'series',
    expiresAt: row.expires_at ?? null,
    ankiChapters: row.anki_chapters ?? 0,
    ankiCompleted: row.anki_completed ?? 0,
    seriesUsed: row.series_used,
    createdAt: row.created_at,
    usedAt: row.used_at,
    lastLoginAt: row.last_login_at,
    archivedAt: row.archived_at ?? null,
    lastActivityAt: row.last_activity_at ?? row.last_login_at ?? null,
  }))
}

/** Suspend un ticket, ou le réactive (statut 'active'). */
export async function setTicketStatus(code: string, status: 'suspended' | 'active'): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('set_ticket_status', { p_code: code, p_status: status })
  if (error) throw asFrenchError(error)
}

/**
 * Supprime les tickets choisis (docteur uniquement). La suppression du
 * compte auth entraîne en cascade la suppression du profil, du ticket,
 * des assignations, des séries et des avis.
 */
export async function deleteTickets(codes: string[]): Promise<void> {
  await accountCleanup('delete-tickets', { codes })
}

/** Archive des tickets : ils disparaissent des listes actives, sans perte de données. */
export async function archiveTickets(codes: string[]): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('archive_tickets', { p_codes: codes })
  if (error) throw asFrenchError(error)
}

/** Restaure des tickets archivés. */
export async function unarchiveTickets(codes: string[]): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('unarchive_tickets', { p_codes: codes })
  if (error) throw asFrenchError(error)
}

/** Horodatage des connexions d'un ticket (docteur uniquement). */
export async function ticketHistory(code: string): Promise<string[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('ticket_history', { p_code: code })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{ created_at: string }>).map((row) => row.created_at)
}

/** Enregistre une connexion réussie par ticket. */
export async function recordTicketLogin(): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('record_ticket_login')
  if (error) throw asFrenchError(error)
}

/** Statut du ticket de l'utilisateur connecté, null si ce n'est pas un ticket. */
export async function myTicketStatus(): Promise<TicketStatus | null> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('my_ticket_status')
  if (error) throw asFrenchError(error)
  return (data as TicketStatus | null) ?? null
}

/** Type et expiration du ticket connecté (Anki ou 30 séries). */
export async function myTicketInfo(): Promise<TicketInfo | null> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('my_ticket_info')
  if (error) throw asFrenchError(error)
  const row = (Array.isArray(data) ? data[0] : data) as
    | { status: TicketStatus; type: TicketType; expires_at: string | null }
    | null
  if (!row) return null
  return {
    status: row.status,
    type: row.type ?? 'series',
    expiresAt: row.expires_at ?? null,
  }
}

/* ------------------------------------------------------------------ */
/* Mode Anki                                                           */
/* ------------------------------------------------------------------ */

export async function getAnkiChapters(): Promise<AnkiChapterState[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_chapters')
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    chapter_id: string
    level: number
    completed_blocks: number
    correct_answers: number
    completed_at: string | null
    total_questions: number
    answered_questions: number
    new_questions: number
    review_questions: number
    total_levels: number
    levels_passed: number
    stars: number
  }>).map((row) => ({
    chapterId: row.chapter_id,
    level: row.level,
    correctAnswers: row.correct_answers ?? row.completed_blocks,
    completedAt: row.completed_at,
    totalQuestions: row.total_questions,
    answeredQuestions: row.answered_questions,
    newQuestions: row.new_questions ?? 0,
    reviewQuestions: row.review_questions ?? 0,
    totalLevels: row.total_levels ?? 0,
    levelsPassed: row.levels_passed ?? 0,
    stars: row.stars ?? 0,
  }))
}

export async function selectAnkiChapters(chapterIds: string[]): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('anki_select_chapters', {
    p_chapter_ids: chapterIds,
  })
  if (error) throw asFrenchError(error)
}

export async function addAnkiChapter(chapterId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('anki_add_chapter', {
    p_chapter_id: chapterId,
  })
  if (error) throw asFrenchError(error)
}

export async function getAnkiQuestions(chapterId: string): Promise<Question[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_next_questions', {
    p_chapter_id: chapterId,
  })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    id: string
    subject_id: string
    number: number
    matiere: string
    statement: string
    options: Question['options']
    correct_answers: string[]
    explanation: string | null
  }>).map((row) => ({
    id: row.id,
    subjectId: row.subject_id,
    number: row.number,
    matiere: row.matiere,
    statement: row.statement,
    options: row.options,
    correctAnswers: row.correct_answers ?? [],
    explanation: row.explanation ?? '',
  }))
}

export async function recordAnkiAnswer(input: {
  chapterId: string
  questionId: string
  givenAnswers: string[]
  status: AnkiAnswerStatus
}): Promise<AnkiAnswerResult> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_record_answer', {
    p_chapter_id: input.chapterId,
    p_question_id: input.questionId,
    p_given_answers: input.givenAnswers,
    p_status: input.status,
  })
  if (error) throw asFrenchError(error)
  const row = data as { level: number; correctAnswers: number; completedBlocks?: number; completed: boolean }
  return {
    level: row.level,
    correctAnswers: row.correctAnswers ?? row.completedBlocks ?? 0,
    completed: row.completed,
  }
}

export async function restartAnkiChapter(chapterId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('anki_restart_chapter', {
    p_chapter_id: chapterId,
  })
  if (error) throw asFrenchError(error)
}

export async function getAnkiHistory(): Promise<AnkiHistoryEntry[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_get_history')
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    id: number | string
    chapter_id: string
    question_id: string
    statement: string
    given_answers: string[]
    correct_answers: string[]
    explanation: string | null
    status: AnkiHistoryEntry['status']
    created_at: string
  }>).map((row) => ({
    id: String(row.id),
    chapterId: row.chapter_id,
    questionId: row.question_id,
    statement: row.statement,
    givenAnswers: row.given_answers ?? [],
    correctAnswers: row.correct_answers ?? [],
    explanation: row.explanation ?? '',
    status: row.status,
    createdAt: row.created_at,
  }))
}

/** Une fiche unique par question, pour la révision rapide. */
export async function getAnkiReviewCards(): Promise<AnkiReviewCard[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_get_review_cards')
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    chapter_id: string
    question_id: string
    statement: string
    correct_answers: string[]
    explanation: string | null
    status: AnkiHistoryEntry['status']
    last_given_answers: string[] | null
    attempts: number
    misses: number
    first_seen_at: string
    last_seen_at: string
    state: 'pending' | 'review' | null
    options: Question['options'] | null
  }>).map((row) => ({
    chapterId: row.chapter_id,
    questionId: row.question_id,
    statement: row.statement,
    correctAnswers: row.correct_answers ?? [],
    explanation: row.explanation ?? '',
    status: row.status,
    lastGivenAnswers: row.last_given_answers ?? [],
    attempts: row.attempts ?? 1,
    misses: row.misses ?? 0,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    state: row.state ?? null,
    options: row.options ?? {},
  }))
}

/** Les questions à réviser d'un chapitre : celles déjà réussies, en QCM. */
export async function getAnkiReviewQuestions(chapterId: string): Promise<Question[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_next_review_questions', {
    p_chapter_id: chapterId,
  })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    id: string
    subject_id: string
    number: number
    matiere: string
    statement: string
    options: Question['options']
    correct_answers: string[]
    explanation: string | null
  }>).map((row) => ({
    id: row.id,
    subjectId: row.subject_id,
    number: row.number,
    matiere: row.matiere,
    statement: row.statement,
    options: row.options,
    correctAnswers: row.correct_answers ?? [],
    explanation: row.explanation ?? '',
  }))
}

/* ------------------------------------------------------------------ */
/* MEDGAME : les niveaux                                                */
/* ------------------------------------------------------------------ */

/** La trajectoire des niveaux d'un chapitre (réussis / ouverts / fermés). */
export async function getAnkiLevels(chapterId: string): Promise<AnkiLevel[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_levels', {
    p_chapter_id: chapterId,
  })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    level: number
    total_levels: number
    status: AnkiLevel['status']
    best_stars: number
    attempts: number
    passed_at: string | null
  }>).map((row) => ({
    level: row.level,
    totalLevels: row.total_levels,
    status: row.status,
    bestStars: row.best_stars ?? 0,
    attempts: row.attempts ?? 0,
    passedAt: row.passed_at,
  }))
}

/** Les 5 questions tirées au hasard pour un niveau. */
export async function getAnkiLevelQuestions(chapterId: string, level: number): Promise<Question[]> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_level_questions', {
    p_chapter_id: chapterId,
    p_level: level,
  })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as Array<{
    id: string
    subject_id: string
    number: number
    matiere: string
    statement: string
    options: Question['options']
    correct_answers: string[]
    explanation: string | null
  }>).map((row) => ({
    id: row.id,
    subjectId: row.subject_id,
    number: row.number,
    matiere: row.matiere,
    statement: row.statement,
    options: row.options,
    correctAnswers: row.correct_answers ?? [],
    explanation: row.explanation ?? '',
  }))
}

/** Enregistre une tentative de niveau et renvoie son bilan. */
export async function recordAnkiLevel(input: {
  chapterId: string
  level: number
  answers: AnkiLevelAnswer[]
}): Promise<AnkiLevelResult> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('anki_record_level', {
    p_chapter_id: input.chapterId,
    p_level: input.level,
    p_answers: input.answers.map((answer) => ({
      question_id: answer.questionId,
      given: answer.given,
    })),
  })
  if (error) throw asFrenchError(error)
  const row = (data ?? {}) as Partial<AnkiLevelResult>
  return {
    level: row.level ?? input.level,
    stars: row.stars ?? 0,
    correct: row.correct ?? 0,
    total: row.total ?? input.answers.length,
    passed: row.passed ?? false,
    nextUnlocked: row.nextUnlocked ?? false,
    bestStars: row.bestStars ?? 0,
    totalLevels: row.totalLevels ?? 0,
  }
}

/* ------------------------------------------------------------------ */
/* MEDGAME — parcours, runs et quota partagé                           */
/* ------------------------------------------------------------------ */

export async function getMedgameOverview(): Promise<MedgameOverview> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_overview')
  if (error) throw asFrenchError(error)
  return data as MedgameOverview
}

/**
 * Nombre de questions réellement disponibles dans les chapitres choisis.
 *
 * Les questions ne sont pas lisibles par l'étudiant (politique RLS) : le
 * décompte revient donc du serveur, qui applique la même règle que
 * `medgame_create_progress` (énoncés dédoublonnés, une seule bonne réponse).
 *
 * Renvoie `null` quand la fonction n'est pas encore déployée : l'appelant
 * garde alors son estimation locale.
 */
export async function getMedgameBankSize(
  chapterIds: string[],
): Promise<number | null> {
  if (chapterIds.length === 0) return 0
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_bank_size', {
    p_chapter_ids: chapterIds,
  })
  if (error) {
    // Fonction absente sur une base pas encore migrée : estimation locale.
    if (error.code === '42883' || error.code === 'PGRST202') return null
    throw asFrenchError(error)
  }
  return typeof data === 'number' ? data : Number(data ?? 0)
}

export async function createMedgameProgress(
  ueId: string,
  chapterIds: string[],
): Promise<MedgameOverview> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_create_progress', {
    p_ue_id: ueId,
    p_chapter_ids: chapterIds,
  })
  if (error) throw asFrenchError(error)
  return data as MedgameOverview
}

export async function startMedgameRun(progressId: string): Promise<MedgameRunState> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_start_run', {
    p_progress_id: progressId,
  })
  if (error) throw asFrenchError(error)
  return data as MedgameRunState
}

export async function getMedgameRun(runId: string): Promise<MedgameRunState> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_run_state', { p_run_id: runId })
  if (error) throw asFrenchError(error)
  return data as MedgameRunState
}

export async function submitMedgameLevel(
  runId: string,
  answers: MedgameAnswerInput[],
): Promise<MedgameResult> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_submit_level', {
    p_run_id: runId,
    p_answers: answers,
  })
  if (error) throw asFrenchError(error)
  return data as MedgameResult
}

export async function heartbeatMedgameRun(runId: string): Promise<void> {
  const client = requireSupabase()
  const { error } = await client.rpc('medgame_heartbeat', { p_run_id: runId })
  if (error) throw asFrenchError(error)
}

/**
 * Abandonne une run MEDGAME. La fonction renvoie le quota partagé à jour :
 * l'étudiant voit immédiatement le nombre de séries restantes.
 */
export async function abandonMedgameRun(runId: string): Promise<SeriesQuota | null> {
  const client = requireSupabase()
  const { data, error } = await client.rpc('medgame_abandon', { p_run_id: runId })
  if (error) throw asFrenchError(error)
  return (data ?? null) as SeriesQuota | null
}

/* ------------------------------------------------------------------ */
/* Supports de cours et sujets de concours                                */
/* ------------------------------------------------------------------ */

const CONTENT_BUCKET = 'course-content'

interface ContentRow {
  id: string
  ue_id: string
  chapter_id?: string | null
  year?: number | null
  title: string
  description: string
  storage_path: string
  mime_type: string
  file_name: string
  created_at: string
}

function mapCourseSupport(row: ContentRow): CourseSupport {
  return {
    id: row.id,
    ueId: row.ue_id,
    chapterId: row.chapter_id ?? '',
    title: row.title,
    description: row.description,
    fileName: row.file_name,
    mimeType: row.mime_type,
    storagePath: row.storage_path,
    createdAt: row.created_at,
  }
}

function mapExamSubject(row: ContentRow): ExamSubject {
  return {
    id: row.id,
    year: row.year ?? new Date(row.created_at).getFullYear(),
    ueId: row.ue_id,
    title: row.title,
    description: row.description,
    fileName: row.file_name,
    mimeType: row.mime_type,
    storagePath: row.storage_path,
    createdAt: row.created_at,
  }
}

function safeFileName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(-120)
}

async function uploadContentFile(
  folder: string,
  fileName: string,
  dataUrl: string,
  fallbackMime = 'application/pdf',
): Promise<string> {
  const client = requireSupabase()
  const blob = await (await fetch(dataUrl)).blob()
  const path = `${folder}/${crypto.randomUUID()}-${safeFileName(fileName)}`
  const { error } = await client.storage.from(CONTENT_BUCKET).upload(path, blob, {
    contentType: blob.type || fallbackMime,
    upsert: false,
  })
  if (error) throw asFrenchError(error)
  return path
}

export async function resolveContentUrl(path: string): Promise<string> {
  const client = requireSupabase()
  const { data, error } = await client.storage
    .from(CONTENT_BUCKET)
    .createSignedUrl(path, 3600)
  if (error) throw asFrenchError(error)
  return data.signedUrl
}

export async function listCourseSupports(): Promise<CourseSupport[]> {
  const client = requireSupabase()
  const { data, error } = await client
    .from('course_supports')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as ContentRow[]).map(mapCourseSupport)
}

export async function saveCourseSupport(input: {
  id?: string
  ueId: string
  chapterId: string
  title: string
  description: string
  fileName: string
  mimeType: string
  dataUrl?: string
  storagePath?: string
}): Promise<CourseSupport> {
  const client = requireSupabase()
  const mimeType = input.mimeType || 'application/pdf'
  let storagePath = input.storagePath ?? null
  if (input.dataUrl) {
    storagePath = await uploadContentFile('supports', input.fileName, input.dataUrl, mimeType)
  }
  if (!storagePath) throw new AppError('CONTENT_INVALID', 'Ajoutez un fichier PDF ou image.')

  const row = {
    ue_id: input.ueId,
    chapter_id: input.chapterId,
    title: input.title.trim(),
    description: input.description.trim(),
    storage_path: storagePath,
    mime_type: mimeType,
    file_name: input.fileName,
  }
  const { data, error } = input.id
    ? await client.from('course_supports').update(row).eq('id', input.id).select('*').single()
    : await client.from('course_supports').insert(row).select('*').single()
  if (error) throw asFrenchError(error)
  return mapCourseSupport(data as ContentRow)
}

export async function deleteCourseSupport(id: string): Promise<void> {
  const client = requireSupabase()
  const { data, error } = await client
    .from('course_supports')
    .select('storage_path')
    .eq('id', id)
    .maybeSingle()
  if (error) throw asFrenchError(error)
  const { error: deleteError } = await client.from('course_supports').delete().eq('id', id)
  if (deleteError) throw asFrenchError(deleteError)
  const path = (data as { storage_path?: string } | null)?.storage_path
  if (path) await client.storage.from(CONTENT_BUCKET).remove([path])
}

export async function listExamSubjects(): Promise<ExamSubject[]> {
  const client = requireSupabase()
  const { data, error } = await client
    .from('exam_subjects')
    .select('*')
    .order('created_at', { ascending: false })
  if (error) throw asFrenchError(error)
  return ((data ?? []) as ContentRow[]).map(mapExamSubject)
}

export async function saveExamSubject(input: {
  id?: string
  year: number
  ueId: string
  title: string
  description: string
  fileName: string
  mimeType: string
  dataUrl?: string
  storagePath?: string
}): Promise<ExamSubject> {
  const client = requireSupabase()
  const mimeType = input.mimeType || 'application/pdf'
  let storagePath = input.storagePath ?? null
  if (input.dataUrl) {
    storagePath = await uploadContentFile('examens', input.fileName, input.dataUrl, mimeType)
  }
  if (!storagePath) throw new AppError('CONTENT_INVALID', 'Ajoutez un fichier PDF ou image.')

  const row = {
    year: input.year,
    ue_id: input.ueId,
    title: input.title.trim(),
    description: input.description.trim(),
    storage_path: storagePath,
    mime_type: mimeType,
    file_name: input.fileName,
  }
  const { data, error } = input.id
    ? await client.from('exam_subjects').update(row).eq('id', input.id).select('*').single()
    : await client.from('exam_subjects').insert(row).select('*').single()
  if (error) throw asFrenchError(error)
  return mapExamSubject(data as ContentRow)
}

export async function deleteExamSubject(id: string): Promise<void> {
  const client = requireSupabase()
  const { data, error } = await client
    .from('exam_subjects')
    .select('storage_path')
    .eq('id', id)
    .maybeSingle()
  if (error) throw asFrenchError(error)
  const { error: deleteError } = await client.from('exam_subjects').delete().eq('id', id)
  if (deleteError) throw asFrenchError(deleteError)
  const path = (data as { storage_path?: string } | null)?.storage_path
  if (path) await client.storage.from(CONTENT_BUCKET).remove([path])
}
