import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextResponse } from 'next/server'

const bearerGetUser = vi.fn()
const cookieGetUser = vi.fn()

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ auth: { getUser: bearerGetUser } }),
}))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: cookieGetUser } }),
}))

import { requireInternalStaff } from './require-staff'

const req = (headers: Record<string, string> = {}) =>
  new Request('https://funbase.funtoco.jp/api/x', { headers })

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon'
  bearerGetUser.mockReset()
  cookieGetUser.mockReset()
  cookieGetUser.mockResolvedValue({ data: { user: null }, error: null })
})

describe('requireInternalStaff', () => {
  it('ログインしていなければ 401', async () => {
    const res = await requireInternalStaff(req())
    expect(res).toBeInstanceOf(NextResponse)
    expect((res as NextResponse).status).toBe(401)
  })

  it('社員以外のログインなら 403', async () => {
    cookieGetUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'someone@example.com' } }, error: null })
    const res = await requireInternalStaff(req())
    expect((res as NextResponse).status).toBe(403)
  })

  it('社員のCookieログインなら通す', async () => {
    cookieGetUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'a@funtoco.jp' } }, error: null })
    const res = await requireInternalStaff(req())
    expect(res).toEqual({ id: 'u1', email: 'a@funtoco.jp' })
  })

  it('社員のBearerトークン（fun-base-management経由）なら通す', async () => {
    bearerGetUser.mockResolvedValue({ data: { user: { id: 'u2', email: 'b@funtoco.jp' } }, error: null })
    const res = await requireInternalStaff(req({ authorization: 'Bearer tok' }))
    expect(bearerGetUser).toHaveBeenCalledWith('tok')
    expect(res).toEqual({ id: 'u2', email: 'b@funtoco.jp' })
  })

  it('無効なBearerトークンでCookieもなければ 401', async () => {
    bearerGetUser.mockResolvedValue({ data: { user: null }, error: { message: 'bad jwt' } })
    const res = await requireInternalStaff(req({ authorization: 'Bearer bad' }))
    expect((res as NextResponse).status).toBe(401)
  })
})
