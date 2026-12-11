import { randomBytes } from 'crypto'
import bcrypt from 'bcryptjs'
import { createServerSupabase } from '@/lib/db'
import {
  agentEmail, agentFromEmail, agentKeyPrefix, DEFAULT_AGENT_SCOPES, generateAgentKey, hashAgentKey, type AgentName,
} from '@/lib/agent-access'

type Supabase = ReturnType<typeof createServerSupabase>

// Agent service accounts and their keys (Team page, super admins).
// An agent account is a users row with role 'agent', user_type 'admin', no
// brand / creator profile and email <agent>@agents.invalid. Its password
// hash is bcrypt of 32 random bytes nobody ever sees, so it can't sign in
// anywhere (and both login routes refuse role 'agent' anyway). It reaches
// the API only with a key from agent_keys.

export interface AgentKeyRow {
  id: string
  agent: string
  label: string | null
  key_prefix: string
  scopes: string[]
  created_at: string
  created_by: string | null
  revoked_at: string | null
  last_used_at: string | null
}

export interface AgentAccount {
  user_id: string
  agent: string
  email: string
  is_active: boolean
  role: string
  keys: AgentKeyRow[]
}

export async function loadAgents(supabase: Supabase): Promise<AgentAccount[]> {
  const { data: users, error } = await supabase
    .from('users').select('id, email, role, is_active, deleted_at').eq('role', 'agent').is('deleted_at', null).order('email')
  if (error) {throw error}
  const ids = (users ?? []).map((u) => u.id as string)
  const { data: keys, error: kError } = ids.length > 0
    ? await supabase.from('agent_keys')
      .select('id, user_id, agent, label, key_prefix, scopes, created_at, created_by, revoked_at, last_used_at')
      .in('user_id', ids).order('created_at', { ascending: false })
    : { data: [], error: null }
  if (kError) {throw kError}
  return (users ?? []).map((u) => ({
    user_id: u.id as string,
    agent: agentFromEmail(u.email as string) ?? String(u.email),
    email: u.email as string,
    is_active: u.is_active !== false,
    role: u.role as string,
    keys: (keys ?? []).filter((k) => k.user_id === u.id).map((k) => {
      const { user_id: _userId, ...rest } = k as AgentKeyRow & { user_id: string }
      void _userId
      return rest
    }),
  }))
}

// Creates the service account, or returns the existing one. Throws the DB
// error (23514 before the migration: the role check doesn't allow 'agent').
export async function ensureAgentAccount(supabase: Supabase, agent: AgentName): Promise<{ userId: string; created: boolean }> {
  const email = agentEmail(agent)
  const { data: existing, error } = await supabase.from('users').select('id, role, deleted_at').eq('email', email).maybeSingle()
  if (error) {throw error}
  if (existing && !existing.deleted_at) {
    if (existing.role !== 'agent') {throw new Error('agent_email_taken')}
    const { error: upError } = await supabase.from('users').update({ is_active: true, updated_at: new Date().toISOString() }).eq('id', existing.id)
    if (upError) {throw upError}
    return { userId: existing.id as string, created: false }
  }
  if (existing) {throw new Error('agent_email_taken')}
  const unusable = await bcrypt.hash(randomBytes(32).toString('hex'), 12)
  const { data, error: insError } = await supabase.from('users').insert({
    email,
    password_hash: unusable,
    user_type: 'admin',
    role: 'agent',
    is_active: true,
    email_verified: false,
    email_preferences: { work: false, offers: false, messages: false, payments: false, contracts: false, daily_summary: false },
  }).select('id').single()
  if (insError) {throw insError}
  return { userId: data.id as string, created: true }
}

// A new key. The full key is returned once and never stored.
export async function createAgentKey(
  supabase: Supabase,
  input: { userId: string; agent: string; label: string | null; scopes: string[] | null; createdBy: string },
): Promise<{ key: string; row: AgentKeyRow }> {
  const key = generateAgentKey()
  const scopes = input.scopes ?? DEFAULT_AGENT_SCOPES[input.agent as AgentName] ?? []
  const { data, error } = await supabase.from('agent_keys').insert({
    agent: input.agent,
    user_id: input.userId,
    label: input.label,
    key_prefix: agentKeyPrefix(key),
    key_hash: await hashAgentKey(key),
    scopes,
    created_by: input.createdBy,
  }).select('id, agent, label, key_prefix, scopes, created_at, created_by, revoked_at, last_used_at').single()
  if (error) {throw error}
  return { key, row: data as AgentKeyRow }
}
