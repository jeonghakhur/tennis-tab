'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { getCurrentUser } from '@/lib/auth/actions'
import { hasMinimumRole } from '@/lib/auth/roles'
import { revalidatePath } from 'next/cache'
import {
  sanitizeInput,
  sanitizeObject,
  validateClubInput,
  validateMemberInput,
  hasValidationErrors,
} from '@/lib/utils/validation'
import { decryptProfile } from '@/lib/crypto/profileCrypto'
import { unformatPhoneNumber } from '@/lib/utils/phone'
import { createNotification, createBulkNotifications } from '@/lib/notifications/actions'
import { NotificationType } from '@/lib/notifications/types'
import type {
  Club,
  ClubMember,
  ClubFilters,
  ClubJoinType,
  CreateClubInput,
  UpdateClubInput,
  UnregisteredMemberInput,
  ClubMemberRole,
  MemberWithClub,
  MemberRoleFilter,
} from './types'
import { getDelegateKind } from './delegate'

// ============================================================================
// 검증 헬퍼
// ============================================================================

function validateId(id: string, fieldName: string): string | null {
  if (!id || typeof id !== 'string' || id.trim().length === 0) {
    return `${fieldName}이(가) 유효하지 않습니다.`
  }
  return null
}

/** MANAGER 이상 권한 확인 */
async function checkManagerAuth() {
  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.', user: null }
  if (!hasMinimumRole(user.role, 'MANAGER')) {
    return { error: 'MANAGER 이상 권한이 필요합니다.', user: null }
  }
  return { error: null, user }
}

/** 클럽 owner/admin 권한 확인 */
async function checkClubOwnerAuth(clubId: string) {
  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.', user: null, clubRole: null }

  // 시스템 관리자(SUPER_ADMIN/ADMIN)는 모든 클럽 접근 가능
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') {
    return { error: null, user, clubRole: 'OWNER' as ClubMemberRole }
  }

  const admin = createAdminClient()
  const { data: member } = await admin
    .from('club_members')
    .select('role')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')
    .single()

  if (!member || !['OWNER', 'ADMIN', 'MATCH_DIRECTOR'].includes(member.role)) {
    return { error: '클럽 관리 권한이 없습니다.', user: null, clubRole: null }
  }

  return { error: null, user, clubRole: member.role as ClubMemberRole }
}

/**
 * 대표 클럽 재지정 헬퍼 (탈퇴/제거 시 사용)
 * 남은 ACTIVE 멤버십 중 가장 먼저 가입한 클럽을 대표로 설정.
 * 남은 멤버십이 없으면 profiles.club을 null로 초기화.
 */
async function reassignPrimaryClub(
  admin: ReturnType<typeof createAdminClient>,
  userId: string
) {
  // 남은 ACTIVE 멤버십 중 가장 먼저 가입한 클럽
  const { data: nextPrimary } = await admin
    .from('club_members')
    .select('id, club_id')
    .eq('user_id', userId)
    .eq('status', 'ACTIVE')
    .order('joined_at', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (nextPrimary) {
    await admin
      .from('club_members')
      .update({ is_primary: true, updated_at: new Date().toISOString() })
      .eq('id', nextPrimary.id)

    // profiles.club 레거시 필드 동기화
    const { data: club } = await admin
      .from('clubs')
      .select('name, city, district')
      .eq('id', nextPrimary.club_id)
      .single()

    if (club) {
      await admin
        .from('profiles')
        .update({
          club: club.name,
          club_city: club.city,
          club_district: club.district,
          updated_at: new Date().toISOString(),
        })
        .eq('id', userId)
    }
  } else {
    // 남은 클럽 없음 → profiles.club 초기화
    await admin
      .from('profiles')
      .update({
        club: null,
        club_city: null,
        club_district: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
  }
}

// ============================================================================
// 클럽 CRUD
// ============================================================================

/** 클럽 생성 (MANAGER — 협회 소속이면 해당 협회 아래, 미소속이면 독립 클럽) */
export async function createClub(data: CreateClubInput): Promise<{ error?: string }> {
  const { error: authError, user } = await checkManagerAuth()
  if (authError || !user) return { error: authError || '로그인이 필요합니다.' }

  // 입력값 살균 (XSS 방지) + 검증
  const sanitized = sanitizeObject(data)
  const validationErrors = validateClubInput(sanitized)
  if (hasValidationErrors(validationErrors)) {
    const firstError = Object.values(validationErrors).find(Boolean)
    return { error: firstError || '입력값을 확인해주세요.' }
  }

  const admin = createAdminClient()

  // association_id 결정: 명시 전달 > 이름으로 찾기/생성 > 자동 감지
  let associationId: string | null = null
  if (sanitized.association_id !== undefined) {
    // 명시적으로 전달된 경우 — 권한 검증
    if (sanitized.association_id && user.role !== 'SUPER_ADMIN') {
      const { data: mgr } = await admin
        .from('association_managers')
        .select('association_id')
        .eq('user_id', user.id)
        .eq('association_id', sanitized.association_id)
        .maybeSingle()
      if (!mgr) return { error: '해당 협회의 관리자가 아닙니다.' }
    }
    associationId = sanitized.association_id || null
  } else if (sanitized.association_name?.trim()) {
    // 직접 입력: 이름으로 기존 협회 찾기 → 없으면 생성 (SUPER_ADMIN만)
    const trimmedName = sanitized.association_name.trim()
    const { data: found } = await admin
      .from('associations')
      .select('id')
      .eq('name', trimmedName)
      .maybeSingle()
    if (found) {
      associationId = found.id
    } else if (user.role === 'SUPER_ADMIN') {
      const { data: created } = await admin
        .from('associations')
        .insert({ name: trimmedName, created_by: user.id })
        .select('id')
        .single()
      if (created) associationId = created.id
    } else {
      return { error: '해당 이름의 협회를 찾을 수 없습니다.' }
    }
  } else if (sanitized.association_name === undefined) {
    // 하위 호환: 미전달 시 자동 감지
    const { data: managerAssoc } = await admin
      .from('association_managers')
      .select('association_id')
      .eq('user_id', user.id)
      .maybeSingle()
    associationId = managerAssoc?.association_id ?? null
  }

  // 클럽 생성
  const { data: club, error } = await admin
    .from('clubs')
    .insert({
      name: sanitized.name.trim(),
      representative_name: sanitized.representative_name.trim(),
      description: sanitized.description?.trim() || null,
      city: sanitized.city?.trim() || null,
      district: sanitized.district?.trim() || null,
      address: sanitized.address?.trim() || null,
      contact_phone: sanitized.contact_phone.trim(),
      contact_email: sanitized.contact_email.trim(),
      join_type: sanitized.join_type || 'APPROVAL',
      max_members: sanitized.max_members || null,
      association_id: associationId,
      created_by: user.id,
    })
    .select('id')
    .single()

  if (error || !club) return { error: '클럽 생성에 실패했습니다.' }

  // 기존 ACTIVE 멤버십 유무 확인 (대표 클럽 자동 지정용)
  const { count: activeCount } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')

  const isFirstClub = (activeCount ?? 0) === 0

  // 생성자를 OWNER로 등록
  await admin.from('club_members').insert({
    club_id: club.id,
    user_id: user.id,
    is_registered: true,
    name: user.name,
    phone: user.phone ? (unformatPhoneNumber(user.phone) || null) : null,
    start_year: user.start_year,
    rating: user.rating,
    gender: user.gender || null,
    role: 'OWNER',
    status: 'ACTIVE',
    is_primary: isFirstClub,
  })

  // 첫 클럽이면 profiles.club 레거시 필드 동기화
  if (isFirstClub) {
    const clubName = sanitized.name.trim()
    await admin
      .from('profiles')
      .update({
        club: clubName,
        club_city: sanitized.city?.trim() || null,
        club_district: sanitized.district?.trim() || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id)
  }

  revalidatePath('/admin/clubs')
  return {}
}

/** 클럽 수정 (owner/admin) */
export async function updateClub(clubId: string, data: UpdateClubInput): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const { error: authError } = await checkClubOwnerAuth(clubId)
  if (authError) return { error: authError }

  // 입력값 살균 (XSS 방지) + 검증
  const sanitized = sanitizeObject(data)
  // 수정 시 필수 필드가 미전달될 수 있으므로, placeholder로 검증 우회 후 실제 전달된 필드만 별도 검증
  const validationData = {
    ...sanitized,
    name: sanitized.name || 'placeholder',
    representative_name: sanitized.representative_name || 'placeholder',
    contact_phone: sanitized.contact_phone || '01000000000',
    contact_email: sanitized.contact_email || 'placeholder@email.com',
  }
  const validationErrors = validateClubInput(validationData)
  // 실제 전달된 필수 필드는 원본 값으로 개별 검증
  const fullErrors = validateClubInput(sanitized)
  if (sanitized.name !== undefined && fullErrors.name) return { error: fullErrors.name }
  if (sanitized.representative_name !== undefined && fullErrors.representative_name) return { error: fullErrors.representative_name }
  if (sanitized.contact_phone !== undefined && fullErrors.contact_phone) return { error: fullErrors.contact_phone }
  if (sanitized.contact_email !== undefined && fullErrors.contact_email) return { error: fullErrors.contact_email }
  // 나머지 선택 필드 검증
  const fieldErrors = { ...validationErrors }
  delete fieldErrors.name
  delete fieldErrors.representative_name
  delete fieldErrors.contact_phone
  delete fieldErrors.contact_email
  if (hasValidationErrors(fieldErrors)) {
    const firstError = Object.values(fieldErrors).find(Boolean)
    return { error: firstError || '입력값을 확인해주세요.' }
  }

  const admin = createAdminClient()
  const user = await getCurrentUser()

  // association_id / association_name 처리
  let resolvedAssociationId: string | null | undefined = undefined
  if (sanitized.association_id !== undefined) {
    // 기존 협회 선택 — 권한 검증
    if (sanitized.association_id && user?.role !== 'SUPER_ADMIN') {
      const { data: mgr } = await admin
        .from('association_managers')
        .select('association_id')
        .eq('user_id', user!.id)
        .eq('association_id', sanitized.association_id)
        .maybeSingle()
      if (!mgr) return { error: '해당 협회의 관리자가 아닙니다.' }
    }
    resolvedAssociationId = sanitized.association_id || null
  } else if (sanitized.association_name?.trim()) {
    // 직접 입력: 이름으로 찾기 → 없으면 생성 (SUPER_ADMIN만)
    const trimmedName = sanitized.association_name.trim()
    const { data: found } = await admin
      .from('associations')
      .select('id')
      .eq('name', trimmedName)
      .maybeSingle()
    if (found) {
      resolvedAssociationId = found.id
    } else if (user?.role === 'SUPER_ADMIN') {
      const { data: created } = await admin
        .from('associations')
        .insert({ name: trimmedName, created_by: user.id })
        .select('id')
        .single()
      resolvedAssociationId = created?.id ?? null
    } else {
      return { error: '해당 이름의 협회를 찾을 수 없습니다.' }
    }
  } else if (sanitized.association_name === '') {
    // 빈 문자열 = 독립 클럽으로 전환
    resolvedAssociationId = null
  }

  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() }

  if (sanitized.name !== undefined) updateData.name = sanitized.name.trim()
  if (sanitized.representative_name !== undefined) updateData.representative_name = sanitized.representative_name?.trim() || null
  if (sanitized.description !== undefined) updateData.description = sanitized.description?.trim() || null
  if (sanitized.city !== undefined) updateData.city = sanitized.city?.trim() || null
  if (sanitized.district !== undefined) updateData.district = sanitized.district?.trim() || null
  if (sanitized.address !== undefined) updateData.address = sanitized.address?.trim() || null
  if (sanitized.contact_phone !== undefined) updateData.contact_phone = sanitized.contact_phone?.trim() || null
  if (sanitized.contact_email !== undefined) updateData.contact_email = sanitized.contact_email?.trim() || null
  if (sanitized.join_type !== undefined) updateData.join_type = sanitized.join_type
  if (sanitized.max_members !== undefined) updateData.max_members = sanitized.max_members
  if (data.is_recruiting !== undefined) updateData.is_recruiting = data.is_recruiting
  if (resolvedAssociationId !== undefined) updateData.association_id = resolvedAssociationId

  const { error } = await admin
    .from('clubs')
    .update(updateData)
    .eq('id', clubId)

  if (error) return { error: '클럽 수정에 실패했습니다.' }

  revalidatePath('/admin/clubs')
  revalidatePath(`/admin/clubs/${clubId}`)
  return {}
}

/** 클럽 삭제 (OWNER만) */
/** 클럽 비활성화 (soft delete — 회장/총무/경기이사) */
export async function deleteClub(clubId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const { error: authError, clubRole } = await checkClubOwnerAuth(clubId)
  if (authError) return { error: authError }

  // 회장만 비활성화 가능
  if (clubRole !== 'OWNER') return { error: '클럽 소유자만 삭제할 수 있습니다.' }

  const admin = createAdminClient()

  // soft delete: is_active = false
  const { error } = await admin
    .from('clubs')
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq('id', clubId)
  if (error) return { error: '클럽 삭제에 실패했습니다.' }

  revalidatePath('/admin/clubs')
  return {}
}

/** 클럽 영구 삭제 (hard delete — 최고관리자/관리자만) */
export async function permanentlyDeleteClub(clubId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }

  // ADMIN 이상만 실제 삭제 가능
  if (!hasMinimumRole(user.role, 'ADMIN')) {
    return { error: '최고관리자 또는 관리자만 클럽을 영구 삭제할 수 있습니다.' }
  }

  const admin = createAdminClient()

  // CASCADE로 club_members도 삭제됨
  const { error } = await admin.from('clubs').delete().eq('id', clubId)
  if (error) return { error: '클럽 영구 삭제에 실패했습니다.' }

  revalidatePath('/admin/clubs')
  return {}
}

/** 클럽 활성화 (시스템 관리자 또는 클럽 회장) */
export async function reactivateClub(clubId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const { error: authError, clubRole } = await checkClubOwnerAuth(clubId)
  if (authError) return { error: authError }

  if (clubRole !== 'OWNER') return { error: '클럽 소유자 또는 시스템 관리자만 활성화할 수 있습니다.' }

  const admin = createAdminClient()
  const { error } = await admin
    .from('clubs')
    .update({ is_active: true, updated_at: new Date().toISOString() })
    .eq('id', clubId)

  if (error) return { error: '클럽 활성화에 실패했습니다.' }

  revalidatePath('/admin/clubs')
  return {}
}

// ============================================================================
// 클럽 조회 (공개)
// ============================================================================

/** 클럽 목록 조회 (공개 — 필터 + 검색) */
export async function getClubs(
  filters?: ClubFilters
): Promise<{ data: Club[]; error?: string }> {
  const admin = createAdminClient()

  let query = admin
    .from('clubs')
    .select(`
      *,
      associations:association_id (name)
    `)
    .eq('is_active', true)
    .order('created_at', { ascending: false })

  if (filters?.search) {
    query = query.ilike('name', `%${filters.search}%`)
  }
  if (filters?.city) {
    query = query.eq('city', filters.city)
  }
  if (filters?.district) {
    query = query.eq('district', filters.district)
  }
  if (filters?.association_id) {
    query = query.eq('association_id', filters.association_id)
  }

  const { data, error } = await query
  if (error) return { data: [], error: '클럽 목록 조회에 실패했습니다.' }
  return { data: (data || []) as Club[] }
}

/** 클럽 상세 조회 (공개) */
export async function getClub(clubId: string): Promise<{ data: Club | null; error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { data: null, error: idError }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('clubs')
    .select(`
      *,
      associations:association_id (name)
    `)
    .eq('id', clubId)
    .single()

  if (error) return { data: null, error: '클럽 조회에 실패했습니다.' }
  return { data: data as Club }
}

/** 내 클럽 목록 (MANAGER — 내가 OWNER/ADMIN인 클럽) */
export async function getMyClubs(): Promise<{ data: Club[]; error?: string }> {
  const user = await getCurrentUser()
  if (!user) return { data: [], error: '로그인이 필요합니다.' }

  const admin = createAdminClient()

  // 내가 OWNER/ADMIN/MATCH_DIRECTOR로 소속된 클럽 ID 조회
  const { data: memberships } = await admin
    .from('club_members')
    .select('club_id')
    .eq('user_id', user.id)
    .in('role', ['OWNER', 'ADMIN', 'MATCH_DIRECTOR'])
    .eq('status', 'ACTIVE')

  if (!memberships || memberships.length === 0) return { data: [] }

  const clubIds = memberships.map((m) => m.club_id)

  const { data: clubs, error } = await admin
    .from('clubs')
    .select(`
      *,
      associations:association_id (name)
    `)
    .in('id', clubIds)
    .order('created_at', { ascending: false })

  if (error) return { data: [], error: '클럽 목록 조회에 실패했습니다.' }
  return { data: (clubs || []) as Club[] }
}

// ============================================================================
// 회원 관리
// ============================================================================

/** 클럽 회원 목록 조회 */
export async function getClubMembers(
  clubId: string,
  filter?: 'all' | 'registered' | 'unregistered'
): Promise<{ data: ClubMember[]; error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { data: [], error: idError }

  const admin = createAdminClient()

  let query = admin
    .from('club_members')
    .select('*')
    .eq('club_id', clubId)
    .order('role', { ascending: true }) // OWNER, ADMIN, MEMBER 순
    .order('name', { ascending: true })

  if (filter === 'registered') {
    query = query.eq('is_registered', true)
  } else if (filter === 'unregistered') {
    query = query.eq('is_registered', false)
  }

  const { data, error } = await query
  if (error) return { data: [], error: '회원 목록 조회에 실패했습니다.' }
  return { data: (data || []).map((m) => decryptProfile(m as ClubMember)) }
}

/** 비가입 회원 직접 등록 (owner/admin) */
export async function addUnregisteredMember(
  clubId: string,
  data: UnregisteredMemberInput
): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const { error: authError } = await checkClubOwnerAuth(clubId)
  if (authError) return { error: authError }

  // 입력값 살균 (XSS 방지) + 검증
  const sanitized = sanitizeObject(data)
  const validationErrors = validateMemberInput(sanitized)
  if (hasValidationErrors(validationErrors)) {
    const firstError = Object.values(validationErrors).find(Boolean)
    return { error: firstError || '입력값을 확인해주세요.' }
  }

  const admin = createAdminClient()
  const { error } = await admin.from('club_members').insert({
    club_id: clubId,
    user_id: null,
    is_registered: false,
    name: sanitized.name!.trim(),
    birth_year: sanitized.birth_year?.trim() || null,
    gender: sanitized.gender || null,
    // phone 정규화: 하이픈/공백/점 제거하여 숫자 11자리로 통일
    phone: sanitized.phone ? (unformatPhoneNumber(sanitized.phone) || null) : null,
    start_year: sanitized.start_year?.trim() || null,
    rating: sanitized.rating || null,
    address: sanitized.address?.trim() || null,
    role: 'MEMBER',
    status: 'ACTIVE',
  })

  if (error) return { error: '회원 등록에 실패했습니다.' }

  revalidatePath(`/admin/clubs/${clubId}`)
  return {}
}

/** 가입 회원 클럽 가입 (프로필에서 클럽 선택 → profiles 데이터로 자동 채움) */
export async function joinClubAsRegistered(clubId: string, introduction?: string): Promise<{ error?: string; result?: 'linked' | 'joined' | 'pending' }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }

  const admin = createAdminClient()

  // 클럽 존재 확인 + join_type 확인
  const { data: club } = await admin
    .from('clubs')
    .select('id, name, join_type, city, district, is_active')
    .eq('id', clubId)
    .single()

  if (!club) return { error: '클럽을 찾을 수 없습니다.' }
  if (!club.is_active) return { error: '비활성화된 클럽입니다.' }
  if (!user.phone) return { error: '가입 신청에는 연락처가 필요합니다. 프로필에서 연락처를 먼저 등록해주세요.' }

  // 가입 방식에 따른 상태 결정
  let status: 'ACTIVE' | 'PENDING'
  if (club.join_type === 'INVITE_ONLY') {
    return { error: '이 클럽은 초대로만 가입할 수 있습니다.' }
  }
  status = club.join_type === 'OPEN' ? 'ACTIVE' : 'PENDING'

  // 자기소개 검증 + 살균
  let sanitizedIntro: string | null = null
  if (introduction && introduction.trim()) {
    sanitizedIntro = sanitizeInput(introduction.trim())
    if (sanitizedIntro.length > 500) {
      return { error: '자기소개는 500자 이내로 작성해주세요.' }
    }
  }

  // 기존 ACTIVE 멤버십 유무 확인 (대표 클럽 자동 지정용)
  const { count: activeCount } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')

  const isFirstClub = (activeCount ?? 0) === 0
  const shouldBePrimary = isFirstClub && status === 'ACTIVE'

  const normalizedUserPhone = unformatPhoneNumber(user.phone ?? '')

  // ── 가입 신청 알림 헬퍼 (클럽 OWNER/ADMIN + SUPER_ADMIN) ──────────────
  const notifyPendingJoin = async () => {
    try {
      // 클럽 OWNER/ADMIN
      const { data: clubAdmins } = await admin
        .from('club_members')
        .select('user_id')
        .eq('club_id', clubId)
        .in('role', ['OWNER', 'ADMIN'])
        .eq('status', 'ACTIVE')
      // SUPER_ADMIN
      const { data: superAdmins } = await admin
        .from('profiles')
        .select('id')
        .eq('role', 'SUPER_ADMIN')

      const notifyIds = [
        ...((clubAdmins ?? []).map(a => a.user_id).filter(Boolean) as string[]),
        ...((superAdmins ?? []).map(a => a.id)),
      ]
      const uniqueIds = [...new Set(notifyIds)]
      if (uniqueIds.length > 0) {
        await createBulkNotifications({
          user_ids: uniqueIds,
          type: NotificationType.CLUB_JOIN_REQUESTED,
          title: '클럽 가입 신청',
          message: `${user.name}님이 ${club.name} 클럽 가입을 신청했습니다.`,
          club_id: clubId,
          metadata: { link: `/admin/clubs/${clubId}` },
        })
      }
    } catch { /* 알림 실패가 메인 기능을 막지 않음 */ }
  }

  // ── user_id 기반 기존 멤버십 직접 조회 (status 무관) ──────────────────
  // LEFT/REMOVED면 재가입(UPDATE), 그 외면 중복 가입 차단
  const { data: ownMembership } = await admin
    .from('club_members')
    .select('id, status')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .maybeSingle()

  if (ownMembership) {
    if (ownMembership.status !== 'LEFT' && ownMembership.status !== 'REMOVED') {
      return { error: '이미 가입된 클럽입니다.' }
    }

    // LEFT/REMOVED → 기존 레코드 재활용하여 재가입
    const { error: updateError } = await admin
      .from('club_members')
      .update({
        status,
        is_primary: shouldBePrimary,
        introduction: sanitizedIntro ?? null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', ownMembership.id)

    if (updateError) return { error: '클럽 가입에 실패했습니다.' }

    if (status === 'PENDING') await notifyPendingJoin()

    if (shouldBePrimary) {
      await admin.from('profiles').update({
        club: club.name, club_city: club.city, club_district: club.district,
        updated_at: new Date().toISOString(),
      }).eq('id', user.id)
    }

    revalidatePath('/my/profile')
    revalidatePath(`/clubs/${clubId}`)
    return { result: status === 'ACTIVE' ? 'joined' as const : 'pending' as const }
  }

  // ── 이름 우선 매칭: 동일 이름의 비가입 회원 탐색 → 전화번호로 검증 ──
  // 클럽 관리자가 이름으로 사전 등록한 비가입 회원을 실계정과 연동
  const { data: nameMatches } = await admin
    .from('club_members')
    .select('id, phone, introduction, status')
    .eq('club_id', clubId)
    .eq('name', user.name)
    .is('user_id', null)
    .neq('status', 'REMOVED')
    .neq('status', 'LEFT')

  if (nameMatches && nameMatches.length > 0) {
    // 전화번호 검증: 클럽 레코드에 전화번호 없으면 이름만으로 매칭
    const nameMatch = nameMatches.find(m => {
      if (!m.phone) return true
      return unformatPhoneNumber(m.phone) === normalizedUserPhone
    })

    if (nameMatch) {
      const { error: updateError } = await admin
        .from('club_members')
        .update({
          user_id: user.id,
          is_registered: true,
          phone: normalizedUserPhone || null,
          start_year: user.start_year,
          rating: user.rating,
          gender: user.gender || null,
          status,
          is_primary: shouldBePrimary,
          introduction: sanitizedIntro ?? nameMatch.introduction,
          updated_at: new Date().toISOString(),
        })
        .eq('id', nameMatch.id)

      if (updateError) return { error: '클럽 가입에 실패했습니다.' }

      if (status === 'PENDING') await notifyPendingJoin()

      if (shouldBePrimary) {
        await admin.from('profiles').update({
          club: club.name, club_city: club.city, club_district: club.district,
          updated_at: new Date().toISOString(),
        }).eq('id', user.id)
      }

      revalidatePath('/my/profile')
      revalidatePath(`/clubs/${clubId}`)
      return { result: status === 'ACTIVE' ? 'linked' as const : 'pending' as const }
    }
  }

  // ── 전화번호 기반 매칭 (기존 로직 — 이름 매칭 실패 시 폴백) ────────────
  // 정규화 전략: DB에 하이픈/숫자 포맷이 공존 → 양쪽 동시 매칭
  if (normalizedUserPhone) {
    const hyphenFormatted = normalizedUserPhone.replace(
      /^(\d{3})(\d{4})(\d{4})$/,
      '$1-$2-$3',
    )

    const { data: existingList } = await admin
      .from('club_members')
      .select('id, is_registered, user_id, introduction, status, phone')
      .eq('club_id', clubId)
      .or(`phone.eq.${normalizedUserPhone},phone.eq.${hyphenFormatted}`)
      .neq('status', 'REMOVED')
      .neq('status', 'LEFT')

    // 자기 자신이 이미 등록된 경우 조기 차단
    const ownRegistered = existingList?.find((m) => m.user_id === user.id)
    if (ownRegistered) return { error: '이미 가입된 클럽입니다.' }

    // 연결 가능한 레코드 찾기 — 가입/비가입 모두, user_id 미연결된 것
    const existingUnregistered = existingList?.find(
      (m) => m.user_id === null,
    )

    if (existingUnregistered) {
      const { error: updateError } = await admin
        .from('club_members')
        .update({
          user_id: user.id,
          is_registered: true,
          name: user.name,
          // 매칭된 기존 레코드의 phone도 정규화된 값으로 덮어써서 마이그레이션 가속
          phone: normalizedUserPhone,
          start_year: user.start_year,
          rating: user.rating,
          gender: user.gender || null,
          status,
          is_primary: shouldBePrimary,
          // 사용자가 자기소개를 새로 입력했으면 덮어쓰고, 없으면 기존 값 보존
          introduction: sanitizedIntro ?? existingUnregistered.introduction,
        })
        .eq('id', existingUnregistered.id)

      if (updateError) return { error: '클럽 가입에 실패했습니다.' }

      if (status === 'PENDING') await notifyPendingJoin()

      if (shouldBePrimary) {
        await admin.from('profiles').update({
          club: club.name, club_city: club.city, club_district: club.district,
          updated_at: new Date().toISOString(),
        }).eq('id', user.id)
      }

      revalidatePath('/my/profile')
      revalidatePath(`/clubs/${clubId}`)
      return { result: status === 'ACTIVE' ? 'linked' as const : 'pending' as const }
    }
  }

  // 매칭되는 비가입 레코드 없음 → 신규 INSERT
  const { error } = await admin.from('club_members').insert({
    club_id: clubId,
    user_id: user.id,
    is_registered: true,
    name: user.name,
    phone: normalizedUserPhone || null,
    start_year: user.start_year,
    rating: user.rating,
    gender: user.gender || null,
    role: 'MEMBER',
    status,
    is_primary: shouldBePrimary,
    introduction: sanitizedIntro,
  })

  if (error) {
    if (error.code === '23505') return { error: '이미 가입된 클럽입니다.' }
    return { error: '클럽 가입에 실패했습니다.' }
  }

  if (status === 'PENDING') await notifyPendingJoin()

  if (shouldBePrimary) {
    await admin.from('profiles').update({
      club: club.name, club_city: club.city, club_district: club.district,
      updated_at: new Date().toISOString(),
    }).eq('id', user.id)
  }

  revalidatePath('/my/profile')
  revalidatePath(`/clubs/${clubId}`)
  return { result: status === 'ACTIVE' ? 'joined' as const : 'pending' as const }
}

/** 비로그인 사용자 가입 신청 (이름+연락처 입력 → PENDING) */
export async function joinClubAsGuest(
  clubId: string,
  guestName: string,
  guestPhone: string,
  introduction?: string,
): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const sanitizedName = sanitizeInput(guestName.trim())
  // 정규화: 하이픈/공백/점 전부 제거 → 숫자만
  const normalizedPhone = unformatPhoneNumber(sanitizeInput(guestPhone.trim()))
  if (!sanitizedName) return { error: '이름을 입력해주세요.' }
  if (!normalizedPhone) return { error: '연락처를 입력해주세요.' }
  if (sanitizedName.length > 50) return { error: '이름은 50자 이내로 입력해주세요.' }
  // 휴대폰 or 유선 9~11자리 허용
  if (!/^[0-9]{9,11}$/.test(normalizedPhone)) return { error: '유효한 연락처를 입력해주세요.' }

  let sanitizedIntro: string | null = null
  if (introduction && introduction.trim()) {
    sanitizedIntro = sanitizeInput(introduction.trim())
    if (sanitizedIntro.length > 500) return { error: '소개는 500자 이내로 입력해주세요.' }
  }

  const admin = createAdminClient()

  const { data: club } = await admin
    .from('clubs')
    .select('id, name, join_type, is_active')
    .eq('id', clubId)
    .single()

  if (!club) return { error: '클럽을 찾을 수 없습니다.' }
  if (!club.is_active) return { error: '비활성화된 클럽입니다.' }
  if (club.join_type === 'INVITE_ONLY') return { error: '이 클럽은 초대로만 가입할 수 있습니다.' }

  const { error } = await admin.from('club_members').insert({
    club_id: clubId,
    user_id: null,
    is_registered: false,
    name: sanitizedName,
    phone: normalizedPhone,
    role: 'MEMBER',
    status: 'PENDING',
    introduction: sanitizedIntro,
  })

  if (error) return { error: '가입 신청에 실패했습니다.' }

  // 클럽 OWNER/ADMIN에게 가입 신청 알림
  try {
    const { data: admins } = await admin
      .from('club_members')
      .select('user_id')
      .eq('club_id', clubId)
      .in('role', ['OWNER', 'ADMIN'])
      .eq('status', 'ACTIVE')
    const adminUserIds = (admins ?? []).map(a => a.user_id).filter(Boolean) as string[]
    if (adminUserIds.length > 0) {
      await createBulkNotifications({
        user_ids: adminUserIds,
        type: NotificationType.CLUB_JOIN_REQUESTED,
        title: '클럽 가입 신청',
        message: `${sanitizedName}님이 클럽 가입을 신청했습니다.`,
        club_id: clubId,
        metadata: { link: `/admin/clubs/${clubId}` },
      })
    }
  } catch { /* 알림 실패가 메인 기능을 막지 않음 */ }

  return {}
}

/** 가입 회원 초대 (owner/admin) */
export async function inviteMember(clubId: string, userId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID') || validateId(userId, '사용자 ID')
  if (idError) return { error: idError }

  const { error: authError, user } = await checkClubOwnerAuth(clubId)
  if (authError || !user) return { error: authError || '로그인이 필요합니다.' }

  const admin = createAdminClient()

  // 대상 사용자 확인
  const { data: targetProfile } = await admin
    .from('profiles')
    .select('id, name, phone, start_year, rating, gender')
    .eq('id', userId)
    .single()

  if (!targetProfile) return { error: '사용자를 찾을 수 없습니다.' }

  // profiles.phone은 암호화 저장 — club_members에 저장 전 복호화 필요
  const decryptedProfile = decryptProfile(targetProfile)

  const { data: inserted, error } = await admin.from('club_members').insert({
    club_id: clubId,
    user_id: userId,
    is_registered: true,
    name: decryptedProfile.name,
    phone: decryptedProfile.phone ? (unformatPhoneNumber(decryptedProfile.phone) || null) : null,
    start_year: targetProfile.start_year,
    rating: targetProfile.rating,
    gender: targetProfile.gender || null,
    role: 'MEMBER',
    status: 'INVITED',
    invited_by: user.id,
  }).select('id').single()

  if (error) {
    if (error.code === '23505') return { error: '이미 해당 클럽에 등록된 사용자입니다.' }
    return { error: '회원 초대에 실패했습니다.' }
  }

  // 알림: 초대받은 사용자에게 클럽 초대 알림 (member_id 포함 → 알림에서 바로 수락 가능)
  try {
    const { data: club } = await admin.from('clubs').select('name').eq('id', clubId).single()
    await createNotification({
      user_id: userId,
      type: NotificationType.CLUB_INVITED,
      title: '클럽 초대',
      message: `${club?.name ?? '클럽'}에 초대되었습니다.`,
      club_id: clubId,
      metadata: { link: `/clubs/${clubId}`, member_id: inserted?.id },
    })
  } catch { /* 알림 실패가 메인 기능을 막지 않음 */ }

  revalidatePath(`/admin/clubs/${clubId}`)
  return {}
}

/** 초대 수락/거절 (초대받은 본인) */
export async function respondInvitation(
  memberId: string,
  accept: boolean
): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }

  const admin = createAdminClient()

  // 초대 확인 (본인 + INVITED 상태)
  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, user_id, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '초대 정보를 찾을 수 없습니다.' }
  if (member.user_id !== user.id) return { error: '본인의 초대만 응답할 수 있습니다.' }
  if (member.status !== 'INVITED') return { error: '대기 중인 초대가 아닙니다.' }

  if (accept) {
    // 기존 ACTIVE 멤버십 유무 확인 (대표 클럽 자동 지정용)
    const { count: activeCount } = await admin
      .from('club_members')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .eq('status', 'ACTIVE')

    const isFirstClub = (activeCount ?? 0) === 0

    const { error } = await admin
      .from('club_members')
      .update({
        status: 'ACTIVE',
        is_primary: isFirstClub,
        joined_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', memberId)

    if (error) return { error: '초대 수락에 실패했습니다.' }

    // 첫 클럽이면 profiles.club 레거시 필드 동기화
    if (isFirstClub) {
      const { data: club } = await admin
        .from('clubs')
        .select('name, city, district')
        .eq('id', member.club_id)
        .single()

      if (club) {
        await admin
          .from('profiles')
          .update({
            club: club.name,
            club_city: club.city,
            club_district: club.district,
            updated_at: new Date().toISOString(),
          })
          .eq('id', user.id)
      }
    }
  } else {
    // 거절 시 레코드 삭제
    await admin.from('club_members').delete().eq('id', memberId)
  }

  revalidatePath('/my/profile')
  revalidatePath(`/clubs/${member.club_id}`)
  return {}
}

/** 가입 신청 승인/거절 (owner/admin — APPROVAL 모드) */
export async function respondJoinRequest(
  memberId: string,
  approve: boolean
): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const admin = createAdminClient()

  // 신청 정보 조회 (phone 포함: 좀비 감지용)
  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, user_id, status, phone')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '가입 신청을 찾을 수 없습니다.' }
  if (member.status !== 'PENDING') return { error: '대기 중인 신청이 아닙니다.' }

  const { error: authError } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  if (approve) {
    // 기존 ACTIVE 멤버십 유무 확인 (대표 클럽 자동 지정용)
    let isFirstClub = false
    if (member.user_id) {
      const { count: activeCount } = await admin
        .from('club_members')
        .select('*', { count: 'exact', head: true })
        .eq('user_id', member.user_id)
        .eq('status', 'ACTIVE')
      isFirstClub = (activeCount ?? 0) === 0
    }

    // 좀비 감지: 같은 club+phone으로 남아있는 is_registered=false 레코드 찾아 DELETE
    // (joinClubAsRegistered의 phone 매칭이 실패했던 과거 버그의 잔재 정리)
    if (member.phone) {
      const normalizedPhone = unformatPhoneNumber(member.phone)
      if (normalizedPhone) {
        const hyphenFormatted = normalizedPhone.replace(
          /^(\d{3})(\d{4})(\d{4})$/,
          '$1-$2-$3',
        )
        const { data: zombies } = await admin
          .from('club_members')
          .select('id')
          .eq('club_id', member.club_id)
          .or(`phone.eq.${normalizedPhone},phone.eq.${hyphenFormatted}`)
          .eq('is_registered', false)
          .is('user_id', null)
          .neq('id', memberId)
          .neq('status', 'REMOVED')
          .neq('status', 'LEFT')

        if (zombies && zombies.length > 0) {
          const zombieIds = zombies.map((z) => z.id)
          // FK 참조 없음 전제. 운영 중 FK가 생기면 Design §7.1 헬퍼 함수 호출 필요.
          await admin.from('club_members').delete().in('id', zombieIds)
        }
      }
    }

    const { error } = await admin
      .from('club_members')
      .update({
        status: 'ACTIVE',
        // 승인 시점에 phone도 정규화된 값으로 덮어쓰기 (마이그레이션 가속)
        phone: member.phone ? (unformatPhoneNumber(member.phone) || null) : null,
        is_primary: isFirstClub,
        joined_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', memberId)

    if (error) return { error: '승인 처리에 실패했습니다.' }

    // 첫 클럽이면 profiles.club 레거시 필드 동기화
    if (isFirstClub && member.user_id) {
      const { data: club } = await admin
        .from('clubs')
        .select('name, city, district')
        .eq('id', member.club_id)
        .single()

      if (club) {
        await admin
          .from('profiles')
          .update({
            club: club.name,
            club_city: club.city,
            club_district: club.district,
            updated_at: new Date().toISOString(),
          })
          .eq('id', member.user_id)
      }
    }
  } else {
    // 거절 시 레코드 삭제
    await admin.from('club_members').delete().eq('id', memberId)
  }

  // 알림: 신청자에게 승인/거절 알림
  if (member.user_id) {
    try {
      const { data: club } = await admin.from('clubs').select('name').eq('id', member.club_id).single()
      await createNotification({
        user_id: member.user_id,
        type: approve ? NotificationType.CLUB_MEMBER_APPROVED : NotificationType.CLUB_MEMBER_REJECTED,
        title: approve ? '클럽 가입 승인' : '클럽 가입 거절',
        message: approve
          ? `${club?.name ?? '클럽'} 가입이 승인되었습니다.`
          : `${club?.name ?? '클럽'} 가입이 거절되었습니다.`,
        club_id: member.club_id,
        metadata: { link: approve ? `/clubs/${member.club_id}` : '/clubs' },
      })
    } catch { /* 알림 실패가 메인 기능을 막지 않음 */ }
  }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 회원 역할 변경 (OWNER만 가능) */
export async function updateMemberRole(
  memberId: string,
  newRole: ClubMemberRole
): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, role, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }
  if (member.status !== 'ACTIVE') return { error: '활성 회원만 역할을 변경할 수 있습니다.' }

  const { error: authError, clubRole, user: authUser } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  const isSystemAdmin = hasMinimumRole(authUser?.role, 'ADMIN')

  // 클럽 내 역할 기반 제한 (시스템 관리자는 제외)
  if (!isSystemAdmin && (!clubRole || !['OWNER', 'ADMIN', 'MATCH_DIRECTOR'].includes(clubRole))) {
    return { error: '회장, 총무 또는 경기이사만 역할을 변경할 수 있습니다.' }
  }

  const { error } = await admin
    .from('club_members')
    .update({ role: newRole, updated_at: new Date().toISOString() })
    .eq('id', memberId)

  if (error) return { error: '역할 변경에 실패했습니다.' }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 대의원 지정/해제 (클럽 회장·총무 또는 시스템 관리자) */
export async function setMemberDelegate(
  memberId: string,
  isDelegate: boolean
): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }
  if (typeof isDelegate !== 'boolean') return { error: '잘못된 요청입니다.' }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }
  if (member.status !== 'ACTIVE') return { error: '활성 회원만 대의원으로 지정할 수 있습니다.' }

  const { error: authError, clubRole } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  // checkClubOwnerAuth는 경기이사도 통과시키므로 회장/총무로 한정 (시스템 관리자는 clubRole=OWNER로 반환됨)
  if (!clubRole || !['OWNER', 'ADMIN'].includes(clubRole)) {
    return { error: '회장 또는 총무만 대의원을 지정할 수 있습니다.' }
  }

  const { error } = await admin
    .from('club_members')
    .update({ is_delegate: isDelegate, updated_at: new Date().toISOString() })
    .eq('id', memberId)

  if (error) return { error: '대의원 변경에 실패했습니다.' }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 회원 정보 수정 (owner/admin/match_director) */
export async function updateMemberInfo(
  memberId: string,
  data: Partial<UnregisteredMemberInput>
): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }

  const { error: authError } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  // 입력값 살균
  const sanitized = sanitizeObject(data)

  // 전달된 필드만 검증
  if (sanitized.name !== undefined) {
    const errors = validateMemberInput(sanitized as UnregisteredMemberInput)
    if (errors.name) return { error: errors.name }
  }
  if (sanitized.phone !== undefined && sanitized.phone) {
    const errors = validateMemberInput({ name: 'temp', ...sanitized } as UnregisteredMemberInput)
    if (errors.phone) return { error: errors.phone }
  }
  if (sanitized.birth_year !== undefined && sanitized.birth_year) {
    const errors = validateMemberInput({ name: 'temp', ...sanitized } as UnregisteredMemberInput)
    if (errors.birth_year) return { error: errors.birth_year }
  }
  if (sanitized.address !== undefined && sanitized.address) {
    const errors = validateMemberInput({ name: 'temp', ...sanitized } as UnregisteredMemberInput)
    if (errors.address) return { error: errors.address }
  }

  // 업데이트할 필드만 추출
  const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (sanitized.name !== undefined) updateData.name = sanitized.name
  if (sanitized.birth_year !== undefined) updateData.birth_year = sanitized.birth_year || null
  if (sanitized.gender !== undefined) updateData.gender = sanitized.gender || null
  if (sanitized.phone !== undefined) updateData.phone = sanitized.phone || null
  if (sanitized.start_year !== undefined) updateData.start_year = sanitized.start_year || null
  if (sanitized.rating !== undefined) updateData.rating = sanitized.rating || null
  if (sanitized.address !== undefined) updateData.address = sanitized.address.trim() || null

  const { error } = await admin
    .from('club_members')
    .update(updateData)
    .eq('id', memberId)

  if (error) return { error: '회원 정보 수정에 실패했습니다.' }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 회원 제거 (owner/admin — 사유 필수) */
export async function removeMember(memberId: string, reason: string): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  if (!reason?.trim()) return { error: '제거 사유를 입력해주세요.' }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, role, user_id, is_primary')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }
  if (member.role === 'OWNER') return { error: '클럽 소유자는 제거할 수 없습니다.' }

  const { error: authError } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  const { error } = await admin
    .from('club_members')
    .update({
      status: 'REMOVED',
      is_primary: false,
      status_reason: reason.trim(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', memberId)

  if (error) return { error: '회원 제거에 실패했습니다.' }

  // 가입 회원인 경우 대표 클럽 재지정
  if (member.user_id && member.is_primary) {
    await reassignPrimaryClub(admin, member.user_id)
  }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 제거/탈퇴 회원 영구 삭제 (SUPER_ADMIN 전용) */
export async function permanentlyDeleteMember(memberId: string): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }
  if (!hasMinimumRole(user.role, 'SUPER_ADMIN')) return { error: '최고 관리자 권한이 필요합니다.' }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }
  if (member.status !== 'REMOVED' && member.status !== 'LEFT') {
    return { error: '제거 또는 탈퇴 상태인 회원만 삭제할 수 있습니다.' }
  }

  const { error } = await admin.from('club_members').delete().eq('id', memberId)
  if (error) return { error: '회원 삭제에 실패했습니다.' }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 제거/탈퇴 회원 원복 (owner/admin) */
export async function restoreMember(memberId: string): Promise<{ error?: string }> {
  const idError = validateId(memberId, '회원 ID')
  if (idError) return { error: idError }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, club_id, user_id, status')
    .eq('id', memberId)
    .single()

  if (!member) return { error: '회원을 찾을 수 없습니다.' }
  if (member.status !== 'REMOVED' && member.status !== 'LEFT') {
    return { error: '제거/탈퇴 상태의 회원만 원복할 수 있습니다.' }
  }

  const { error: authError } = await checkClubOwnerAuth(member.club_id)
  if (authError) return { error: authError }

  // 가입 회원인 경우 기존 ACTIVE 멤버십 유무 확인 (대표 클럽 자동 지정용)
  let shouldBePrimary = false
  if (member.user_id) {
    const { count: activeCount } = await admin
      .from('club_members')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', member.user_id)
      .eq('status', 'ACTIVE')
    shouldBePrimary = (activeCount ?? 0) === 0
  }

  const { error } = await admin
    .from('club_members')
    .update({
      status: 'ACTIVE',
      is_primary: shouldBePrimary,
      status_reason: null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', memberId)

  if (error) return { error: '회원 원복에 실패했습니다.' }

  // 첫 클럽이면 profiles.club 레거시 필드 동기화
  if (shouldBePrimary && member.user_id) {
    const { data: club } = await admin
      .from('clubs')
      .select('name, city, district')
      .eq('id', member.club_id)
      .single()

    if (club) {
      await admin
        .from('profiles')
        .update({
          club: club.name,
          club_city: club.city,
          club_district: club.district,
          updated_at: new Date().toISOString(),
        })
        .eq('id', member.user_id)
    }
  }

  revalidatePath(`/admin/clubs/${member.club_id}`)
  return {}
}

/** 자발적 탈퇴 (본인) */
export async function leaveClub(clubId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }

  const admin = createAdminClient()

  const { data: member } = await admin
    .from('club_members')
    .select('id, role, is_primary')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')
    .single()

  if (!member) return { error: '해당 클럽의 회원이 아닙니다.' }
  if (member.role === 'OWNER') return { error: '클럽 소유자는 탈퇴할 수 없습니다. 클럽을 삭제하거나 소유권을 이전해주세요.' }

  const wasPrimary = member.is_primary

  const { error } = await admin
    .from('club_members')
    .update({
      status: 'LEFT',
      is_primary: false,
      updated_at: new Date().toISOString(),
    })
    .eq('id', member.id)

  if (error) return { error: '탈퇴 처리에 실패했습니다.' }

  // 대표 클럽이었으면 남은 클럽 중 자동 재지정
  if (wasPrimary) {
    await reassignPrimaryClub(admin, user.id)
  }

  revalidatePath('/my/profile')
  revalidatePath(`/clubs/${clubId}`)
  return {}
}

/** 사용자 검색 (회원 초대용) */
export async function searchUsersForInvite(
  clubId: string,
  query: string
): Promise<{ data: Array<{ id: string; name: string; email: string }>; error?: string }> {
  if (!query || query.trim().length < 2) {
    return { data: [], error: '검색어를 2글자 이상 입력해주세요.' }
  }

  const { error: authError } = await checkClubOwnerAuth(clubId)
  if (authError) return { data: [], error: authError }

  const admin = createAdminClient()
  const searchTerm = `%${query.trim()}%`

  // 이미 클럽에 등록된 사용자 ID 제외
  const { data: existingMembers } = await admin
    .from('club_members')
    .select('user_id')
    .eq('club_id', clubId)
    .not('user_id', 'is', null)

  const excludeIds = existingMembers?.map((m) => m.user_id).filter(Boolean) || []

  let profileQuery = admin
    .from('profiles')
    .select('id, name, email')
    .or(`name.ilike.${searchTerm},email.ilike.${searchTerm}`)
    .limit(20)

  if (excludeIds.length > 0) {
    profileQuery = profileQuery.not('id', 'in', `(${excludeIds.join(',')})`)
  }

  const { data, error } = await profileQuery
  if (error) return { data: [], error: '사용자 검색에 실패했습니다.' }
  return { data: data || [] }
}

/** 클럽 공개 회원 목록 (이름, 역할만 — 상세 페이지용) */
export async function getClubPublicMembers(
  clubId: string
): Promise<{ data: Array<{ id: string; name: string; role: ClubMemberRole; is_registered: boolean }>; error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { data: [], error: idError }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('club_members')
    .select('id, name, role, is_registered')
    .eq('club_id', clubId)
    .eq('status', 'ACTIVE')
    .order('role', { ascending: true })
    .order('name', { ascending: true })

  if (error) return { data: [], error: '회원 목록 조회에 실패했습니다.' }
  return { data: data || [] }
}

/** 사용자의 현재 클럽 멤버십 조회 (프로필용 — 하위 호환) */
export async function getMyClubMembership(): Promise<{
  data: { club: Club; membership: ClubMember } | null
  error?: string
}> {
  const result = await getMyClubMemberships()
  if (!result.data || result.data.length === 0) return { data: null }

  // 대표 클럽 우선, 없으면 첫 번째
  const primary = result.data.find((m) => m.membership.is_primary) || result.data[0]
  return { data: { club: primary.club, membership: primary.membership } }
}

/** 사용자의 모든 ACTIVE 클럽 멤버십 조회 (다중 클럽용) */
export async function getMyClubMemberships(): Promise<{
  data: Array<{ club: Club; membership: ClubMember }>
  error?: string
}> {
  const user = await getCurrentUser()
  if (!user) return { data: [] }

  const admin = createAdminClient()

  // ACTIVE + PENDING + INVITED 멤버십 조회 (LEFT·REMOVED 제외)
  const { data: members } = await admin
    .from('club_members')
    .select('*')
    .eq('user_id', user.id)
    .not('status', 'in', '("LEFT","REMOVED")')
    .order('is_primary', { ascending: false }) // 대표 클럽 먼저
    .order('joined_at', { ascending: true, nullsFirst: false })

  if (!members || members.length === 0) return { data: [] }

  // 클럽 정보 일괄 조회
  const clubIds = members.map((m) => m.club_id)
  const { data: clubs } = await admin
    .from('clubs')
    .select(`*, associations:association_id (name)`)
    .in('id', clubIds)

  if (!clubs) return { data: [] }

  const clubMap = new Map(clubs.map((c) => [c.id, c as Club]))

  return {
    data: members
      .map((m) => {
        const club = clubMap.get(m.club_id)
        if (!club) return null
        return { club, membership: decryptProfile(m as ClubMember) }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null),
  }
}

/** 대표 클럽 지정 */
export async function setPrimaryClub(clubId: string): Promise<{ error?: string }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }

  const admin = createAdminClient()

  // 해당 클럽의 ACTIVE 멤버십 확인
  const { data: targetMember } = await admin
    .from('club_members')
    .select('id')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')
    .single()

  if (!targetMember) return { error: '해당 클럽의 활성 회원이 아닙니다.' }

  // 기존 대표 해제
  await admin
    .from('club_members')
    .update({ is_primary: false, updated_at: new Date().toISOString() })
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')
    .eq('is_primary', true)

  // 새 대표 지정
  const { error } = await admin
    .from('club_members')
    .update({ is_primary: true, updated_at: new Date().toISOString() })
    .eq('id', targetMember.id)

  if (error) return { error: '대표 클럽 지정에 실패했습니다.' }

  // profiles.club 레거시 필드 동기화
  const { data: club } = await admin
    .from('clubs')
    .select('name, city, district')
    .eq('id', clubId)
    .single()

  if (club) {
    await admin
      .from('profiles')
      .update({
        club: club.name,
        club_city: club.city,
        club_district: club.district,
        updated_at: new Date().toISOString(),
      })
      .eq('id', user.id)
  }

  revalidatePath('/my/profile')
  return {}
}

/** 클럽 검색 (프로필에서 클럽 선택용 — INVITE_ONLY 제외)
 * 이름 검색만 수행. is_non_member 판단은 클라이언트에서 getMyNonMemberClubIds() 결과로 처리.
 */
export async function searchClubsForJoin(
  query: string
): Promise<{ data: Array<{ id: string; name: string; city: string | null; district: string | null; join_type: ClubJoinType; association_name: string | null }>; error?: string }> {
  if (!query || query.trim().length < 1) return { data: [] }

  const admin = createAdminClient()

  const { data, error } = await admin
    .from('clubs')
    .select(`id, name, city, district, join_type, associations:association_id (name)`)
    .eq('is_active', true)
    .neq('join_type', 'INVITE_ONLY')
    .ilike('name', `%${query.trim()}%`)
    .limit(20)

  if (error) return { data: [], error: '클럽 검색에 실패했습니다.' }

  return {
    data: (data || []).map((c) => ({
      id: c.id,
      name: c.name,
      city: c.city,
      district: c.district,
      join_type: c.join_type as ClubJoinType,
      association_name: (c.associations as unknown as { name: string } | null)?.name ?? null,
    })),
  }
}

/** 전화번호 매칭 비가입 클럽 ID 목록 조회 (ClubSelector 마운트 시 1회 호출) */
export async function getMyNonMemberClubIds(): Promise<string[]> {
  const user = await getCurrentUser()
  if (!user?.phone) return []

  const admin = createAdminClient()
  const normalizedPhone = unformatPhoneNumber(user.phone)
  if (!normalizedPhone) return []

  const hyphenPhone = normalizedPhone.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3')

  const [{ data: myMemberships }, { data: nonMemberMatches }] = await Promise.all([
    admin
      .from('club_members')
      .select('club_id')
      .eq('user_id', user.id)
      .eq('status', 'ACTIVE'),
    admin
      .from('club_members')
      .select('club_id')
      .is('user_id', null)
      .or(`phone.eq.${normalizedPhone},phone.eq.${hyphenPhone}`)
      .neq('status', 'REMOVED')
      .neq('status', 'LEFT'),
  ])

  const myClubIds = new Set((myMemberships || []).map((m) => m.club_id))

  return (nonMemberMatches || [])
    .map((m) => m.club_id)
    .filter((id) => !myClubIds.has(id))
}

/** 전화번호 기반 비가입 레코드 일괄 연동 (프로필 저장 시 호출)
 * user_id=null 이고 전화번호가 일치하는 club_members 레코드를 현재 계정과 연결
 */
/** 특정 클럽의 비가입 레코드를 현재 계정과 즉시 연동 (status 항상 ACTIVE — join_type 무시)
 *
 * UNIQUE(club_id, user_id) 제약 처리:
 * - LEFT/REMOVED 기존 레코드 있으면 → 그 레코드를 재활성화 + 비가입 레코드 삭제
 * - 기존 레코드 없으면 → 비가입 레코드에 user_id 직접 연동
 */
export async function linkNonMemberToClub(clubId: string): Promise<{ error?: string; result?: 'linked' }> {
  const idError = validateId(clubId, '클럽 ID')
  if (idError) return { error: idError }

  const user = await getCurrentUser()
  if (!user) return { error: '로그인이 필요합니다.' }
  if (!user.phone) return { error: '연락처가 필요합니다. 프로필에서 연락처를 먼저 등록해주세요.' }

  const admin = createAdminClient()
  const normalizedPhone = unformatPhoneNumber(user.phone)
  if (!normalizedPhone) return { error: '유효한 연락처를 등록해주세요.' }

  const hyphenPhone = normalizedPhone.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3')

  // 기존 user_id 기반 레코드 확인 (UNIQUE 충돌 방지)
  const { data: existingMembership } = await admin
    .from('club_members')
    .select('id, status')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .maybeSingle()

  if (existingMembership) {
    if (existingMembership.status !== 'LEFT' && existingMembership.status !== 'REMOVED') {
      return { error: '이미 가입된 클럽입니다.' }
    }
  }

  // 이름+전화번호 우선, 전화번호만 폴백
  const { data: candidates } = await admin
    .from('club_members')
    .select('id, name, introduction')
    .eq('club_id', clubId)
    .is('user_id', null)
    .or(`phone.eq.${normalizedPhone},phone.eq.${hyphenPhone}`)
    .neq('status', 'REMOVED')
    .neq('status', 'LEFT')

  if (!candidates || candidates.length === 0) return { error: '연동 가능한 비가입 레코드가 없습니다.' }

  const target = candidates.find((m) => m.name === user.name) ?? candidates[0]

  const { count: activeCount } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')

  const isFirstClub = (activeCount ?? 0) === 0

  const memberFields = {
    is_registered: true,
    name: user.name,
    phone: normalizedPhone,
    start_year: user.start_year ?? null,
    rating: user.rating ?? null,
    gender: user.gender ?? null,
    status: 'ACTIVE' as const,
    is_primary: isFirstClub,
    updated_at: new Date().toISOString(),
  }

  if (existingMembership) {
    // LEFT/REMOVED 레코드를 재활성화 + 비가입 레코드 삭제 (UNIQUE 충돌 회피)
    const { error } = await admin
      .from('club_members')
      .update(memberFields)
      .eq('id', existingMembership.id)

    if (error) return { error: '가입 연동에 실패했습니다.' }

    await admin.from('club_members').delete().eq('id', target.id)
  } else {
    // user_id 기반 레코드 없음 → 비가입 레코드에 직접 연동
    const { error } = await admin
      .from('club_members')
      .update({ user_id: user.id, ...memberFields })
      .eq('id', target.id)

    if (error) return { error: '가입 연동에 실패했습니다.' }
  }

  if (isFirstClub) {
    const { data: club } = await admin
      .from('clubs')
      .select('name, city, district')
      .eq('id', clubId)
      .single()

    if (club) {
      await admin
        .from('profiles')
        .update({
          club: club.name,
          club_city: club.city,
          club_district: club.district,
          updated_at: new Date().toISOString(),
        })
        .eq('id', user.id)
    }
  }

  revalidatePath('/my/profile')
  revalidatePath(`/clubs/${clubId}`)
  return { result: 'linked' }
}

export async function linkNonMembersByPhone(): Promise<{ count: number; error?: string }> {
  const user = await getCurrentUser()
  if (!user || !user.phone) return { count: 0 }

  const admin = createAdminClient()
  const normalizedPhone = unformatPhoneNumber(user.phone)
  if (!normalizedPhone) return { count: 0 }

  const hyphenPhone = normalizedPhone.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3')

  // 전화번호 일치 비가입 레코드 탐색
  const { data: nonMembers } = await admin
    .from('club_members')
    .select('id, club_id, introduction, status')
    .is('user_id', null)
    .or(`phone.eq.${normalizedPhone},phone.eq.${hyphenPhone}`)
    .neq('status', 'REMOVED')
    .neq('status', 'LEFT')

  if (!nonMembers || nonMembers.length === 0) return { count: 0 }

  // 현재 ACTIVE 멤버십 수 (첫 클럽 여부 판단용)
  const { count: activeCount } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')

  let linked = 0

  for (const member of nonMembers) {
    // 이미 해당 클럽에 user_id 기반 멤버십 있으면 스킵
    const { data: existing } = await admin
      .from('club_members')
      .select('id')
      .eq('club_id', member.club_id)
      .eq('user_id', user.id)
      .maybeSingle()

    if (existing) continue

    const isFirstClub = (activeCount ?? 0) + linked === 0 && member.status === 'ACTIVE'

    const { error: updateError } = await admin
      .from('club_members')
      .update({
        user_id: user.id,
        is_registered: true,
        name: user.name,
        phone: normalizedPhone,
        start_year: user.start_year ?? null,
        rating: user.rating ?? null,
        gender: user.gender ?? null,
        is_primary: isFirstClub,
        updated_at: new Date().toISOString(),
      })
      .eq('id', member.id)

    if (updateError) continue

    // 첫 클럽이면 profiles.club 레거시 필드 동기화
    if (isFirstClub) {
      const { data: club } = await admin
        .from('clubs')
        .select('name, city, district')
        .eq('id', member.club_id)
        .single()

      if (club) {
        await admin
          .from('profiles')
          .update({
            club: club.name,
            club_city: club.city,
            club_district: club.district,
            updated_at: new Date().toISOString(),
          })
          .eq('id', user.id)
      }
    }

    linked++
  }

  if (linked > 0) {
    revalidatePath('/my/profile')
    revalidatePath('/my/profile/edit')
  }

  return { count: linked }
}

/** 클럽 회원 수 조회 */
export async function getClubMemberCount(clubId: string): Promise<number> {
  const admin = createAdminClient()
  const { count } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('club_id', clubId)
    .eq('status', 'ACTIVE')

  return count || 0
}

/** 특정 클럽에서 내 멤버십 조회 — admin 클라이언트 사용으로 브라우저 세션 무관하게 안정적 */
export async function getMyMembershipInClub(clubId: string): Promise<{
  data: { id: string; name: string; role: ClubMemberRole; is_registered: boolean } | null
  error?: string
}> {
  const user = await getCurrentUser()
  if (!user) return { data: null }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('club_members')
    .select('id, name, role, is_registered')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .eq('status', 'ACTIVE')
    .maybeSingle()

  if (error) return { data: null, error: error.message }
  return { data: data as { id: string; name: string; role: ClubMemberRole; is_registered: boolean } | null }
}

/** 특정 클럽에서 내 INVITED 상태 멤버십 조회 (초대 수락/거절용) */
export async function getMyPendingInvitation(clubId: string): Promise<{
  data: { id: string } | null
}> {
  const user = await getCurrentUser()
  if (!user) return { data: null }

  const admin = createAdminClient()
  const { data } = await admin
    .from('club_members')
    .select('id')
    .eq('club_id', clubId)
    .eq('user_id', user.id)
    .eq('status', 'INVITED')
    .maybeSingle()

  return { data: data ?? null }
}

/** 여러 클럽의 활성 회원 수를 단일 쿼리로 일괄 조회 */
export async function getClubMemberCountsBatch(
  clubIds: string[]
): Promise<Record<string, number>> {
  if (clubIds.length === 0) return {}

  const admin = createAdminClient()
  const { data } = await admin
    .from('club_members')
    .select('club_id')
    .in('club_id', clubIds)
    .eq('status', 'ACTIVE')

  const counts: Record<string, number> = {}
  if (data) {
    for (const row of data) {
      counts[row.club_id] = (counts[row.club_id] || 0) + 1
    }
  }
  return counts
}

/**
 * 현재 사용자가 임원(OWNER/ADMIN/MATCH_DIRECTOR)인 클럽이 있는지 확인
 * UserAvatar 드롭다운에서 "클럽 관리" 메뉴 표시 여부 판단용
 */
export async function hasOfficerClubs(): Promise<boolean> {
  const user = await getCurrentUser()
  if (!user) return false

  const admin = createAdminClient()
  const { count } = await admin
    .from('club_members')
    .select('*', { count: 'exact', head: true })
    .eq('user_id', user.id)
    .in('role', ['OWNER', 'ADMIN', 'MATCH_DIRECTOR'])
    .eq('status', 'ACTIVE')

  return (count || 0) > 0
}

/** 클럽 목록 + 내 멤버십 역할 맵을 한 번에 조회 (라운드트립 1회) */
export async function getClubsWithMyRoles(
  filters?: ClubFilters
): Promise<{ clubs: Club[]; myClubRoles: Map<string, ClubMemberRole>; myNonMemberClubIds: Set<string>; myPendingClubIds: Set<string> }> {
  const admin = createAdminClient()
  const user = await getCurrentUser()

  let query = admin
    .from('clubs')
    .select('*, associations:association_id (name)')
    .eq('is_active', true)
    .order('created_at', { ascending: false })

  if (filters?.search) query = query.ilike('name', `%${filters.search}%`)
  if (filters?.city) query = query.eq('city', filters.city)
  if (filters?.district) query = query.eq('district', filters.district)
  if (filters?.association_id) query = query.eq('association_id', filters.association_id)

  // 전화번호 정규화 (복호화된 user.phone 기반)
  const normalizedUserPhone = user?.phone ? unformatPhoneNumber(user.phone) : ''
  const hyphenUserPhone = normalizedUserPhone.replace(/^(\d{3})(\d{4})(\d{4})$/, '$1-$2-$3')

  const [{ data: clubs }, { data: members }, { data: memberCounts }, { data: nonMemberMatches }, { data: pendingMembers }] = await Promise.all([
    query,
    user
      ? admin
          .from('club_members')
          .select('club_id, role')
          .eq('user_id', user.id)
          .eq('status', 'ACTIVE')
      : Promise.resolve({ data: [] }),
    admin
      .from('club_members')
      .select('club_id')
      .eq('status', 'ACTIVE'),
    // 전화번호로 미연결 레코드 탐색 — 가입/비가입 모두, user_id 없고 전화번호 일치
    user && normalizedUserPhone
      ? admin
          .from('club_members')
          .select('club_id')
          .is('user_id', null)
          .or(`phone.eq.${normalizedUserPhone},phone.eq.${hyphenUserPhone}`)
          .neq('status', 'REMOVED')
          .neq('status', 'LEFT')
      : Promise.resolve({ data: [] }),
    // LEFT 제외한 모든 상태 — ACTIVE 이외(PENDING·INVITED·REMOVED)도 가입된 것으로 처리
    user
      ? admin
          .from('club_members')
          .select('club_id')
          .eq('user_id', user.id)
          .not('status', 'in', '("ACTIVE","LEFT")')
      : Promise.resolve({ data: [] }),
  ])

  // 클럽별 활성 회원 수 집계
  const countMap = new Map<string, number>()
  for (const row of memberCounts || []) {
    countMap.set(row.club_id, (countMap.get(row.club_id) ?? 0) + 1)
  }

  const myClubRoles = new Map(
    ((members || []) as { club_id: string; role: ClubMemberRole }[]).map((m) => [m.club_id, m.role])
  )

  // ACTIVE 회원인 클럽은 제외 (연결 후 중복 표시 방지)
  const myNonMemberClubIds = new Set(
    ((nonMemberMatches || []) as { club_id: string }[])
      .map((m) => m.club_id)
      .filter((id) => !myClubRoles.has(id))
  )

  // PENDING/INVITED 클럽 — ACTIVE·미연결 양쪽 제외
  const myPendingClubIds = new Set(
    ((pendingMembers || []) as { club_id: string }[])
      .map((m) => m.club_id)
      .filter((id) => !myClubRoles.has(id) && !myNonMemberClubIds.has(id))
  )

  const clubsWithCount = ((clubs || []) as Club[]).map((c) => ({
    ...c,
    _member_count: countMap.get(c.id) ?? 0,
  }))

  return { clubs: clubsWithCount, myClubRoles, myNonMemberClubIds, myPendingClubIds }
}

/** 전체 클럽 회원 통합 조회 (페이지네이션 + 이름/전화번호 검색)
 * - ADMIN 이상: 전체 클럽 회원
 * - MANAGER: 자신이 OWNER/ADMIN/MATCH_DIRECTOR인 클럽의 회원만
 */
const CLUB_ROLES: readonly ClubMemberRole[] = ['OWNER', 'ADMIN', 'VICE_PRESIDENT', 'ADVISOR', 'MATCH_DIRECTOR', 'MEMBER']

/**
 * 직책 필터 → PostgREST or 표현식
 * - 대의원: 명시 지정(ACTIVE) 또는 지정자 없는 클럽의 회장
 * - 화이트리스트 밖 값은 무시 (URL 파라미터에서 오므로)
 */
function buildRoleFilterExpr(filters: MemberRoleFilter[], clubsWithExplicit: ReadonlySet<string>): string | null {
  const roles = filters.filter((f): f is ClubMemberRole => CLUB_ROLES.includes(f as ClubMemberRole))
  const conds: string[] = []
  if (roles.length > 0) conds.push(`role.in.(${roles.join(',')})`)
  if (filters.includes('DELEGATE')) {
    conds.push('and(is_delegate.eq.true,status.eq.ACTIVE)')
    const excluded = [...clubsWithExplicit]
    conds.push(
      excluded.length > 0
        ? `and(role.eq.OWNER,status.eq.ACTIVE,club_id.not.in.(${excluded.join(',')}))`
        : 'and(role.eq.OWNER,status.eq.ACTIVE)',
    )
  }
  return conds.length > 0 ? conds.join(',') : null
}

export async function getAllClubMembers(
  page = 1,
  pageSize = 50,
  searchQuery = '',
  roleFilters: MemberRoleFilter[] = [],
): Promise<{
  data: MemberWithClub[]
  total: number
  error?: string
}> {
  const { error: authError, user } = await checkManagerAuth()
  if (authError || !user) return { data: [], total: 0, error: authError ?? '로그인이 필요합니다.' }

  const admin = createAdminClient()
  const isSystemAdmin = hasMinimumRole(user.role, 'ADMIN')

  let clubIds: string[] | null = null

  // MANAGER: 관리 클럽 ID 목록 추출
  if (!isSystemAdmin) {
    const { data: memberships } = await admin
      .from('club_members')
      .select('club_id')
      .eq('user_id', user.id)
      .in('role', ['OWNER', 'ADMIN', 'MATCH_DIRECTOR'])
      .eq('status', 'ACTIVE')

    clubIds = memberships?.map((m) => m.club_id) ?? []
    if (clubIds.length === 0) return { data: [], total: 0 }
  }

  // 대의원 지정자가 있는 클럽 — 회장 겸직 판정과 필터에 공통 사용
  let explicitQuery = admin
    .from('club_members')
    .select('club_id')
    .eq('is_delegate', true)
    .eq('status', 'ACTIVE')
  if (clubIds !== null) explicitQuery = explicitQuery.in('club_id', clubIds)
  const { data: explicitRows, error: explicitError } = await explicitQuery
  if (explicitError) return { data: [], total: 0, error: '회원 목록 조회에 실패했습니다.' }
  const clubsWithExplicit = new Set((explicitRows ?? []).map((r) => r.club_id as string))

  const from = (page - 1) * pageSize
  const to = from + pageSize - 1

  let query = admin
    .from('club_members')
    .select(`*, clubs:club_id ( name )`, { count: 'exact' })
    .not('status', 'in', '("REMOVED","LEFT")')
    .order('club_id')
    .order('name')
    .range(from, to)

  if (clubIds !== null) {
    query = query.in('club_id', clubIds)
  }

  // 직책 필터: 선택된 직책 OR 대의원 (여러 .or()는 PostgREST에서 AND로 결합됨)
  const roleExpr = buildRoleFilterExpr(roleFilters, clubsWithExplicit)
  if (roleExpr) query = query.or(roleExpr)

  // PostgREST 필터 구문 문자(, ( ) 등)는 검색어에서 제거
  const q = searchQuery.replace(/[,()*\\]/g, '').trim()
  if (q) {
    query = query.or(`name.ilike.%${q}%,phone.ilike.%${q}%`)
  }

  const { data, count, error } = await query

  if (error) return { data: [], total: 0, error: '회원 목록 조회에 실패했습니다.' }

  const result: MemberWithClub[] = (data ?? []).map((row) => ({
    ...(row as unknown as ClubMember),
    club_name: (row.clubs as { name: string } | null)?.name ?? '알 수 없는 클럽',
    delegate_kind: getDelegateKind(row as unknown as ClubMember, clubsWithExplicit),
  }))

  return { data: result, total: count ?? 0 }
}
