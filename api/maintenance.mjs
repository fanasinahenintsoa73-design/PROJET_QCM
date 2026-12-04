import { createClient } from '@supabase/supabase-js'

export const config = { maxDuration: 60 }

const RECEIPT_BUCKET = 'receipts'
const PAGE_SIZE = 1000
const MAX_AGE_MS = 24 * 60 * 60 * 1000

function sendJson(res, status, payload) {
  res.status(status)
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function getServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) throw new Error('SUPABASE_NOT_CONFIGURED')
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

function isAuthorized(req) {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const header = req.headers.authorization || ''
  return header === `Bearer ${secret}`
}

async function listReferencedPaths(service) {
  const paths = new Set()
  let from = 0
  while (true) {
    const { data, error } = await service
      .from('access_requests')
      .select('receipt_path')
      .range(from, from + PAGE_SIZE - 1)
    if (error) throw error
    for (const row of data || []) {
      if (row.receipt_path) paths.add(row.receipt_path)
    }
    if (!data || data.length < PAGE_SIZE) break
    from += PAGE_SIZE
  }
  return paths
}

async function listObjects(service, prefix = '', depth = 0) {
  if (depth > 3) return []
  const files = []
  let offset = 0
  while (true) {
    const { data, error } = await service.storage
      .from(RECEIPT_BUCKET)
      .list(prefix, { limit: PAGE_SIZE, offset })
    if (error) throw error
    const entries = data || []
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.id) {
        files.push({ path, createdAt: entry.created_at || entry.updated_at || null })
      } else {
        files.push(...(await listObjects(service, path, depth + 1)))
      }
    }
    if (entries.length < PAGE_SIZE) break
    offset += PAGE_SIZE
  }
  return files
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return sendJson(res, 405, { error: 'Méthode non autorisée.' })
  }
  if (!isAuthorized(req)) {
    return sendJson(res, 401, { error: 'Non autorisé.' })
  }

  try {
    const service = getServiceClient()
    const referenced = await listReferencedPaths(service)
    const objects = await listObjects(service)
    const cutoff = Date.now() - MAX_AGE_MS

    const orphans = objects.filter((object) => {
      if (referenced.has(object.path)) return false
      if (!object.createdAt) return false
      const createdAt = new Date(object.createdAt).getTime()
      return Number.isFinite(createdAt) && createdAt < cutoff
    })

    let removed = 0
    let failed = 0
    for (let index = 0; index < orphans.length; index += 100) {
      const batch = orphans.slice(index, index + 100).map((object) => object.path)
      const { error } = await service.storage.from(RECEIPT_BUCKET).remove(batch)
      if (error) {
        failed += batch.length
        console.error('[maintenance] suppression des reçus impossible', error.message)
      } else {
        removed += batch.length
      }
    }

    return sendJson(res, 200, {
      ok: true,
      scanned: objects.length,
      referenced: referenced.size,
      orphans: orphans.length,
      removed,
      failed,
    })
  } catch (error) {
    console.error('[maintenance]', error instanceof Error ? error.message : error)
    const code = error instanceof Error ? error.message : ''
    if (code === 'SUPABASE_NOT_CONFIGURED') {
      return sendJson(res, 500, { error: 'Configuration Supabase incomplète.' })
    }
    return sendJson(res, 500, { error: 'Maintenance impossible.' })
  }
}
