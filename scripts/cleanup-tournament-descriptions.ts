/**
 * 대회 description 에서 협회 공통 규정 블록을 떼어내는 일회성 정리 스크립트
 *
 *   제거 대상: "경기 규정 (개인전·단체전 공동 적용)" 1~7절, "마포구 대회 개인 등급 기준표"
 *   유지 대상: 대회 안내 사항, 대회문의, 그 사이에 끼어 있는 대회별 내용(예: 부서별 참가조건)
 *   판별 로직은 src/lib/regulations/html.ts (stripCommonRegulations) — vitest 로 실데이터 검증됨
 *
 * 실행 (프로젝트 루트):
 *   npx tsx scripts/cleanup-tournament-descriptions.ts                 # dry-run: 변경 내용만 출력 + 백업 파일 생성
 *   npx tsx scripts/cleanup-tournament-descriptions.ts --id <uuid>     # 특정 대회만 (반복 가능)
 *   npx tsx scripts/cleanup-tournament-descriptions.ts --apply         # 실제 UPDATE
 *
 * 환경변수: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (.env.local 에서 자동 로드)
 * 백업: backup/description-cleanup/<timestamp>/ 에 대회별 before/after HTML + summary.json
 *       (.gitignore 에 포함) — 되돌릴 때는 summary.json 의 before 를 그대로 UPDATE 하면 된다.
 *
 * 안전장치:
 *   - 기본은 dry-run. --apply 없이는 DB 를 바꾸지 않는다.
 *   - UPDATE 시 description 이 읽어 온 원문과 아직 같은지(.eq) 확인 → 그 사이 누가 수정했으면 건너뜀.
 *   - 공통 규정이 없는 대회는 대상에서 제외.
 */

import fs from 'fs'
import path from 'path'
import { createClient } from '@supabase/supabase-js'
import { hasCommonRegulations, stripCommonRegulations } from '../src/lib/regulations/html'

// ────────────────────────────────────────────────────────────
// env 로드 (.env.local → process.env, 이미 있는 값은 유지)
// ────────────────────────────────────────────────────────────

function loadEnvLocal(): void {
  const envPath = path.join(process.cwd(), '.env.local')
  if (!fs.existsSync(envPath)) return
  for (const rawLine of fs.readFileSync(envPath, 'utf-8').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (!(key in process.env)) process.env[key] = value
  }
}

// ────────────────────────────────────────────────────────────
// 인자
// ────────────────────────────────────────────────────────────

interface CliOptions {
  apply: boolean
  ids: string[]
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = { apply: false, ids: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') options.apply = true
    else if (arg === '--id') {
      const id = argv[i + 1]
      if (!id) throw new Error('--id 다음에 대회 UUID 가 필요합니다.')
      options.ids.push(id)
      i += 1
    } else {
      throw new Error(`알 수 없는 인자: ${arg}`)
    }
  }
  return options
}

// ────────────────────────────────────────────────────────────
// 메인
// ────────────────────────────────────────────────────────────

interface TournamentRow {
  id: string
  title: string
  description: string | null
}

interface CleanupEntry {
  id: string
  title: string
  removedMatchRules: boolean
  removedRatingTable: boolean
  beforeLength: number
  afterLength: number
  before: string
  after: string
}

async function main(): Promise<void> {
  loadEnvLocal()
  const options = parseArgs(process.argv.slice(2))

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !serviceKey) {
    throw new Error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY 가 없습니다. (.env.local 확인)')
  }

  const supabase = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

  let query = supabase.from('tournaments').select('id, title, description').not('description', 'is', null)
  if (options.ids.length > 0) query = query.in('id', options.ids)
  const { data, error } = await query.order('start_date', { ascending: false })
  if (error) throw new Error(`대회 조회 실패: ${error.message}`)

  const rows = (data ?? []) as TournamentRow[]
  const targets = rows.filter((row) => hasCommonRegulations(row.description))

  process.stdout.write(`대회 ${rows.length}건 중 공통 규정이 포함된 대회 ${targets.length}건\n`)
  if (targets.length === 0) return

  const entries: CleanupEntry[] = targets.map((row) => {
    const before = row.description ?? ''
    const result = stripCommonRegulations(before)
    return {
      id: row.id,
      title: row.title,
      removedMatchRules: result.removedMatchRules,
      removedRatingTable: result.removedRatingTable,
      beforeLength: before.length,
      afterLength: result.html.length,
      before,
      after: result.html,
    }
  })

  // 백업 — dry-run 에서도 남겨 검토용으로 쓴다
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDir = path.join(process.cwd(), 'backup', 'description-cleanup', stamp)
  fs.mkdirSync(backupDir, { recursive: true })
  for (const entry of entries) {
    const safeTitle = entry.title.replace(/[/\\?%*:|"<>]/g, '_')
    fs.writeFileSync(path.join(backupDir, `${safeTitle}_${entry.id.slice(0, 8)}.before.html`), entry.before, 'utf-8')
    fs.writeFileSync(path.join(backupDir, `${safeTitle}_${entry.id.slice(0, 8)}.after.html`), entry.after, 'utf-8')
  }
  fs.writeFileSync(path.join(backupDir, 'summary.json'), JSON.stringify(entries, null, 2), 'utf-8')

  // 요약 출력
  for (const entry of entries) {
    const flags = [
      entry.removedMatchRules ? '경기규정' : null,
      entry.removedRatingTable ? '등급표' : null,
    ].filter(Boolean).join('+')
    process.stdout.write(
      `  - ${entry.title} (${entry.id.slice(0, 8)}): 제거 [${flags}] ${entry.beforeLength.toLocaleString()} → ${entry.afterLength.toLocaleString()}자\n`,
    )
  }
  process.stdout.write(`백업: ${backupDir}\n`)

  if (!options.apply) {
    process.stdout.write('\ndry-run 입니다. 실제 반영하려면 --apply 를 붙여 다시 실행하세요.\n')
    return
  }

  // 실제 반영 — 원문이 그대로일 때만 UPDATE
  // description 전문을 .eq() 필터로 보내면 PostgREST 쿼리스트링 한도를 넘어 400 이 나므로,
  // id 로 다시 읽어 JS 에서 비교한 뒤 id 조건만으로 UPDATE 한다
  let updated = 0
  let skipped = 0
  for (const entry of entries) {
    const { data: current, error: readError } = await supabase
      .from('tournaments')
      .select('description')
      .eq('id', entry.id)
      .single()
    if (readError || !current) {
      process.stdout.write(`  ✗ ${entry.title}: 재조회 실패 (${readError?.message ?? 'no row'})\n`)
      skipped += 1
      continue
    }
    if (current.description !== entry.before) {
      process.stdout.write(`  ↷ ${entry.title}: 조회 후 description 이 바뀌어 건너뜀\n`)
      skipped += 1
      continue
    }
    const { error: updateError } = await supabase
      .from('tournaments')
      .update({ description: entry.after })
      .eq('id', entry.id)
    if (updateError) {
      process.stdout.write(`  ✗ ${entry.title}: ${updateError.message}\n`)
      skipped += 1
      continue
    }
    updated += 1
    process.stdout.write(`  ✓ ${entry.title}\n`)
  }
  process.stdout.write(`\n반영 ${updated}건, 건너뜀 ${skipped}건\n`)
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  process.stderr.write(`오류: ${message}\n`)
  process.exit(1)
})
