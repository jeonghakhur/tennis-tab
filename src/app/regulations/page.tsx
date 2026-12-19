import type { Metadata } from 'next'
import Link from 'next/link'
import { getActiveRegulations, getRegulationRevisions } from '@/lib/regulations/queries'
import { formatRegulationDate } from '@/lib/regulations/format'
import { RegulationSections, regulationAnchorId } from '@/components/regulations/RegulationSections'
import { RegulationRevisionTable } from '@/components/regulations/RegulationRevisionTable'

export const metadata: Metadata = {
  title: '대회 운영 규정 | 마포구테니스협회',
  description:
    '마포구테니스협회 주최·주관 대회에 공통 적용되는 경기 규정, 개인 등급 기준표, 협회비·참가비·출전 자격과 개정 이력',
}

// 어드민 저장 시 revalidatePath('/regulations') 로 갱신, 그 외에는 1시간 캐시
export const revalidate = 3600

export default async function RegulationsPage() {
  const [regulations, revisions] = await Promise.all([
    getActiveRegulations(),
    getRegulationRevisions(),
  ])

  // 최신 의결일 — 헤더 "최근 개정" 표시용
  const latestRevision = revisions.length > 0 ? revisions[revisions.length - 1] : null
  const sectionTitleById = Object.fromEntries(regulations.map((r) => [r.id, r.title]))

  return (
    <div className="max-w-content mx-auto px-4 py-8 md:py-12">
      {/* 헤더 */}
      <header className="mb-10">
        <p className="text-sm font-medium mb-2" style={{ color: 'var(--accent-color)' }}>
          마포구테니스협회
        </p>
        <h1 className="text-3xl md:text-4xl font-bold mb-3 leading-tight" style={{ color: 'var(--text-primary)' }}>
          대회 운영 규정
        </h1>
        <p className="max-w-2xl leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          협회가 주최·주관하는 모든 대회에 공통으로 적용되는 규정입니다. 개별 대회의 요강은 이 규정의 범위에서
          정하며, 대회별 안내 사항과 문의처는 각 대회 페이지에서 확인할 수 있습니다.
        </p>
        {latestRevision && (
          <p className="mt-3 text-sm" style={{ color: 'var(--text-muted)' }}>
            최근 개정 {formatRegulationDate(latestRevision.decided_at)} · {latestRevision.decided_by}
          </p>
        )}
      </header>

      {regulations.length === 0 ? (
        <p className="rounded-xl p-8 text-center" style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-muted)' }}>
          등록된 규정이 없습니다.
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
          {/* 목차 — 데스크탑 sticky 사이드, 모바일은 본문 위 */}
          <nav aria-label="규정 목차" className="lg:col-span-1">
            <div
              className="lg:sticky lg:top-24 rounded-xl p-4"
              style={{ backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border-color)' }}
            >
              <p className="text-xs font-semibold uppercase tracking-wide mb-3" style={{ color: 'var(--text-muted)' }}>
                목차
              </p>
              <ol className="space-y-1.5 text-sm">
                {regulations.map((r, idx) => (
                  <li key={r.id}>
                    <a
                      href={`#${regulationAnchorId(r.key)}`}
                      className="flex gap-2 rounded-md px-2 py-1 transition-colors hover:bg-(--bg-card)"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      <span className="tabular-nums flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{idx + 1}.</span>
                      <span>{r.title}</span>
                    </a>
                  </li>
                ))}
                <li>
                  <a
                    href="#revisions"
                    className="flex gap-2 rounded-md px-2 py-1 transition-colors hover:bg-(--bg-card)"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <span className="tabular-nums flex-shrink-0" style={{ color: 'var(--text-muted)' }}>{regulations.length + 1}.</span>
                    <span>개정 이력</span>
                  </a>
                </li>
              </ol>
            </div>
          </nav>

          {/* 본문 */}
          <div className="lg:col-span-3 space-y-12">
            <RegulationSections sections={regulations} variant="page" />

            <section id="revisions" aria-labelledby="revisions-heading" className="scroll-mt-24">
              <h2 id="revisions-heading" className="text-xl md:text-2xl font-bold mb-4" style={{ color: 'var(--text-primary)' }}>
                개정 이력
              </h2>
              <RegulationRevisionTable revisions={revisions} sectionTitleById={sectionTitleById} />
            </section>

            <footer className="text-sm leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              <p>
                이 규정은 협회 회칙에 따라 이사회 의결로 개정하며, 개정 사항은 차기 대의원총회에 보고합니다.
                규정에 대한 문의는{' '}
                <Link href="/support" className="underline underline-offset-2 hover:opacity-80" style={{ color: 'var(--text-secondary)' }}>
                  고객센터
                </Link>
                로 보내 주세요.
              </p>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}
