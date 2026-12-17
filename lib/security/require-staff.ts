/**
 * Server-only.
 * 管理系APIの入口で「Funtoco社員としてログインしているか」を確かめる。
 *
 * 受け付ける本人確認は2通り:
 *  1. ブラウザのログインCookie（FunBaseの管理画面から呼ぶ場合）
 *  2. Authorization: Bearer <Supabaseのアクセストークン>
 *     （fun-base-management など、同じSupabaseでログインした社員の
 *       トークンをサーバー間で転送してくる場合）
 *
 * 使い方:
 *   const auth = await requireInternalStaff(request)
 *   if (auth instanceof NextResponse) return auth
 */
import { NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createClient as createCookieClient } from '@/lib/supabase/server'
import { isInternalStaffEmail } from '@/lib/tenant-access'

export type StaffUser = { id: string; email: string }

async function getUserFromBearer(request: Request): Promise<StaffUser | null> {
  const header = request.headers.get('authorization')
  if (!header?.startsWith('Bearer ')) return null
  const token = header.slice(7).trim()
  if (!token) return null

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) return null

  const supabase = createSupabaseClient(url, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user?.email) return null
  return { id: data.user.id, email: data.user.email }
}

async function getUserFromCookie(): Promise<StaffUser | null> {
  try {
    const supabase = await createCookieClient()
    const { data, error } = await supabase.auth.getUser()
    if (error || !data.user?.email) return null
    return { id: data.user.id, email: data.user.email }
  } catch {
    return null
  }
}

export async function requireInternalStaff(
  request: Request
): Promise<StaffUser | NextResponse> {
  const user = (await getUserFromBearer(request)) ?? (await getUserFromCookie())

  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  if (!isInternalStaffEmail(user.email)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return user
}
