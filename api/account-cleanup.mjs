import { createClient } from '@supabase/supabase-js'

const RECEIPT_BUCKET = 'receipts'

function sendJson(res, status, payload) {
  res.status(status)
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function getCredentials() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY
  if (!url || !anonKey) throw new Error('SUPABASE_NOT_CONFIGURED')
  return { url, anonKey }
}

function getServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) return null
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function authenticate(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  if (!token) return null

  const { url, anonKey } = getCredentials()
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  })

  const { data, error } = await client.auth.getUser(token)
  if (error || !data.user) return null

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('id, role')
    .eq('id', data.user.id)
    .maybeSingle()

  if (profileError || !profile) return null
  return { client, user: data.user, profile }
}

async function removeReceipts(service, paths) {
  const unique = [...new Set((paths || []).filter((path) => typeof path === 'string' && path))]
  if (unique.length === 0) return { ok: true, removed: 0 }
  if (!service) {
    console.warn('[account-cleanup] SUPABASE_SERVICE_ROLE_KEY absent : reçus non supprimés')
    return { ok: false, removed: 0, reason: 'SERVICE_ROLE_NOT_CONFIGURED' }
  }

  let removed = 0
  for (let index = 0; index < unique.length; index += 100) {
    const batch = unique.slice(index, index + 100)
    const { error } = await service.storage.from(RECEIPT_BUCKET).remove(batch)
    if (error) {
      console.error('[account-cleanup] suppression des reçus impossible', error.message)
      return { ok: false, removed, reason: 'STORAGE_DELETE_FAILED' }
    }
    removed += batch.length
  }
  return { ok: true, removed }
}

async function receiptPathsForUsers(client, userIds) {
  if (userIds.length === 0) return []
  const { data, error } = await client
    .from('access_requests')
    .select('receipt_path')
    .in('user_id', userIds)
  if (error) throw error
  return (data || []).map((row) => row.receipt_path)
}

async function finalizeStudent(auth, service) {
  if (auth.profile.role !== 'student') {
    return { status: 403, body: { error: 'Action réservée aux étudiants.' } }
  }

  // Récupérer les chemins avant la suppression du compte : après le DELETE,
  // les lignes access_requests auront disparu en cascade.
  const { data: requests, error: requestError } = await auth.client
    .from('access_requests')
    .select('receipt_path')
    .eq('user_id', auth.user.id)
  if (requestError) throw requestError

  const { data, error } = await auth.client.rpc('finalize_completed_account')
  if (error) throw error
  const deleted = Boolean(data)
  if (!deleted) {
    return { status: 200, body: { ok: true, deleted: false, receiptsCleaned: true } }
  }

  const cleanup = await removeReceipts(
    service,
    (requests || []).map((row) => row.receipt_path),
  )
  return {
    status: 200,
    body: { ok: true, deleted: true, receiptsCleaned: cleanup.ok, removedReceipts: cleanup.removed },
  }
}

async function deleteTickets(auth, service, codes) {
  if (auth.profile.role !== 'professor') {
    return { status: 403, body: { error: 'Action réservée au docteur.' } }
  }
  if (!Array.isArray(codes) || codes.length === 0) {
    return { status: 400, body: { error: 'Aucun ticket sélectionné.' } }
  }

  // `tickets` est protégée par RLS sans policy de lecture directe. Le service
  // role est nécessaire pour retrouver les propriétaires des reçus ; sans lui,
  // la suppression des comptes reste possible mais les reçus ne sont pas
  // nettoyés (le balayage des orphelins prendra le relais).
  let userIds = []
  let paths = []
  if (service) {
    const { data: tickets, error: ticketError } = await service
      .from('tickets')
      .select('user_id')
      .in('code', codes)
    if (ticketError) throw ticketError
    userIds = [...new Set((tickets || []).map((row) => row.user_id))]
    paths = await receiptPathsForUsers(service, userIds)
  } else {
    console.warn('[account-cleanup] SUPABASE_SERVICE_ROLE_KEY absent : reçus des tickets non supprimés')
  }

  const { error } = await auth.client.rpc('delete_tickets', { p_codes: codes })
  if (error) throw error

  const cleanup = await removeReceipts(service, paths)
  return {
    status: 200,
    body: {
      ok: true,
      deleted: service ? userIds.length : codes.length,
      receiptsCleaned: service ? cleanup.ok : false,
      removedReceipts: cleanup.removed,
    },
  }
}

async function deleteRenewal(auth, service, requestId) {
  if (auth.profile.role !== 'professor') {
    return { status: 403, body: { error: 'Action réservée au docteur.' } }
  }
  if (typeof requestId !== 'string' || !requestId) {
    return { status: 400, body: { error: 'Demande introuvable.' } }
  }

  const { data: request, error: requestError } = await auth.client
    .from('access_requests')
    .select('receipt_path, type, status')
    .eq('id', requestId)
    .maybeSingle()
  if (requestError) throw requestError
  if (!request || request.type !== 'renewal' || request.status !== 'approved') {
    return { status: 404, body: { error: 'Renouvellement introuvable ou non approuvé.' } }
  }

  const { error } = await auth.client.rpc('delete_renewal', { p_request_id: requestId })
  if (error) throw error

  const cleanup = await removeReceipts(service, [request.receipt_path])
  return {
    status: 200,
    body: { ok: true, deleted: 1, receiptsCleaned: cleanup.ok, removedReceipts: cleanup.removed },
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return sendJson(res, 405, { error: 'Méthode non autorisée.' })
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {}
    const action = body.action
    const auth = await authenticate(req)
    if (!auth) return sendJson(res, 401, { error: 'Session invalide.' })

    const service = getServiceClient()

    if (action === 'finalize') {
      const result = await finalizeStudent(auth, service)
      return sendJson(res, result.status, result.body)
    }
    if (action === 'delete-tickets') {
      const result = await deleteTickets(auth, service, body.codes)
      return sendJson(res, result.status, result.body)
    }
    if (action === 'delete-renewal') {
      const result = await deleteRenewal(auth, service, body.requestId)
      return sendJson(res, result.status, result.body)
    }

    return sendJson(res, 400, { error: 'Action inconnue.' })
  } catch (error) {
    console.error('[account-cleanup]', error instanceof Error ? error.message : error)
    const code = error instanceof Error ? error.message : ''
    if (code === 'SUPABASE_NOT_CONFIGURED') {
      return sendJson(res, 500, { error: 'Configuration Supabase incomplète.' })
    }
    if (code.includes('FORBIDDEN') || code.includes('Réservé')) {
      return sendJson(res, 403, { error: 'Action non autorisée.' })
    }
    return sendJson(res, 500, { error: 'Suppression impossible.' })
  }
}
