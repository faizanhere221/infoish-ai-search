import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { rateLimit } from '@/lib/rate-limit'
import { logActivity } from '@/lib/activity'
import { validateEmail } from '@/utils/validateEmail'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET
  if (!secret) {throw new Error('JWT_SECRET environment variable is required')}
  return secret
}

export async function POST(request: NextRequest) {
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
    const { allowed, retryAfterMs } = await rateLimit(`login:${ip}`, 5, 15 * 60 * 1000)
    if (!allowed) {
      return NextResponse.json(
        { error: 'Too many login attempts. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(Math.ceil(retryAfterMs / 1000)) } }
      )
    }

    const body = await request.json()
    const { email, password } = body

    // Validate required fields
    if (!email || !password) {
      return NextResponse.json(
        { error: 'Email and password are required' },
        { status: 400 }
      )
    }

    if (!validateEmail(email).valid) {
      return NextResponse.json(
        { error: 'Invalid email format' },
        { status: 400 }
      )
    }

    const supabase = createServerSupabase()

    // Find user by email
    const { data: user, error } = await supabase
      .from('users')
      .select('*')
      .eq('email', email.toLowerCase())
      .single()

    if (error || !user) {
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 }
      )
    }

    // Check if user is active
    if (!user.is_active) {
      return NextResponse.json(
        { error: 'Account is deactivated. Please contact support.' },
        { status: 403 }
      )
    }

    // Verify password
    const isValidPassword = await bcrypt.compare(password, user.password_hash)
    if (!isValidPassword) {
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 }
      )
    }

    // Agent service accounts never sign in (their password is random and
    // unknown; they use agent keys). Refused even if a password matched.
    if (user.role === 'agent') {
      return NextResponse.json(
        { error: 'Invalid email or password' },
        { status: 401 }
      )
    }

    // Outreach-only team accounts (no brand / creator account behind them)
    // sign in through the admin login only. A brand or creator who is also
    // on the outreach team signs in here as usual. Checked after the
    // password so this message never reveals an account exists.
    if (user.role === 'outreach' && user.user_type !== 'brand' && user.user_type !== 'creator') {
      return NextResponse.json(
        { error: 'This is an Infoishai team account. Sign in at /admin/login.' },
        { status: 403 }
      )
    }

    // Update last login
    await supabase
      .from('users')
      .update({ last_login_at: new Date().toISOString() })
      .eq('id', user.id)

    void logActivity({
      userId: user.id,
      action: 'login',
      entityType: 'user',
      entityId: user.id,
      details: { email: user.email, user_type: user.user_type },
      ipAddress: ip,
      userAgent: request.headers.get('user-agent') ?? undefined,
    })

    // Get profile based on user type
    let profile = null
    if (user.user_type === 'creator') {
      const { data } = await supabase
        .from('creators')
        .select('*')
        .eq('user_id', user.id)
        .single()
      profile = data
    } else if (user.user_type === 'brand') {
      const { data } = await supabase
        .from('brands')
        .select('*')
        .eq('user_id', user.id)
        .single()
      profile = data
    }

    // Generate JWT token
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        userType: user.user_type,
        role: user.role ?? 'user',
        profileId: profile?.id,
      },
      getJwtSecret(),
      { expiresIn: '7d' }
    )

    // Return user without sensitive data
    const { password_hash: _, ...safeUser } = user

    const response = NextResponse.json({
      message: 'Login successful',
      token,
      user: safeUser,
      profile,
    })

    // Set HTTP-only cookie
    response.cookies.set('auth_token', token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7, // 7 days
      path: '/',
    })

    return response

  } catch (error) {
    console.error('Login error:', error)
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    )
  }
}