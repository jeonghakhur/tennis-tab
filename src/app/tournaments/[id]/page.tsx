import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { sortDivisions } from "@/lib/tournaments/divisionSort";
import TournamentActions from "@/components/tournaments/TournamentActions";
import { createClient, getUserWithTimeout } from "@/lib/supabase/server";
import { getTournamentForMeta } from "@/lib/meta/fetchers";
import { buildSportsEventJsonLd } from "@/lib/meta/jsonld";
import Link from "next/link";
import { TournamentPosterImage } from "@/components/tournaments/TournamentPosterImage";
import { TournamentStatus, MatchType, type TournamentVisibility } from "@/lib/supabase/types";
import TournamentMap from "@/components/tournaments/TournamentMap";
import TournamentEntryActionsNew from "@/components/tournaments/TournamentEntryActionsNew";
import { DivisionEntryButton } from "@/components/tournaments/DivisionEntryButton";
import { Badge, type BadgeVariant } from "@/components/common/Badge";
import { decryptProfile } from "@/lib/crypto/profileCrypto";
import { TournamentRealtimeRefresher } from "@/components/tournaments/TournamentRealtimeRefresher";
import { PaymentSuccessToast } from "@/components/tournaments/PaymentSuccessToast";
import { KakaoShareButton } from "@/components/common/KakaoShareButton";
import { canViewTournament, VISIBILITY_CONFIG } from "@/lib/tournaments/visibility";
import { getTournamentRegulations } from "@/lib/regulations/queries";
import { RegulationSections } from "@/components/regulations/RegulationSections";

interface Props {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params
  const t = await getTournamentForMeta(id)
  if (!t) return {}

  // start_date가 timestamptz(UTC)로 내려오므로 KST 기준으로 날짜만 포맷 (서버 TZ 무관)
  const formatMetaDate = (dateStr: string) =>
    new Date(dateStr)
      .toLocaleDateString('ko-KR', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      })
      .replace(/\. /g, '.')
      .replace(/\.$/, '')

  const startStr = t.start_date ? formatMetaDate(t.start_date) : ''
  const endStr = t.end_date ? formatMetaDate(t.end_date) : ''
  const dateStr = startStr && endStr
    ? startStr === endStr
      ? startStr
      : `${startStr}-${endStr}`
    : ''
  const description = [dateStr, t.location, t.host].filter(Boolean).join(' · ')

  // 포스터 없으면 동적 OG 이미지 생성
  const baseUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://mapo-tennis.com'
  const ogImageUrl = t.poster_url
    ? t.poster_url
    : `${baseUrl}/api/og?type=tournament&title=${encodeURIComponent(t.title ?? '')}${dateStr ? `&date=${encodeURIComponent(dateStr)}` : ''}`

  return {
    title: t.title,
    description,
    openGraph: {
      title: t.title,
      description,
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: t.title ?? '' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: t.title,
      description,
      images: [ogImageUrl],
    },
  }
}

export default async function TournamentDetailPage({ params }: Props) {
  const { id } = await params;
  const supabase = await createClient();

  // 사용자 + 대회 데이터 + 협회 공통 규정 병렬 조회
  const [{ data: { user } }, { data: tournament, error }, commonRegulations] = await Promise.all([
    getUserWithTimeout(supabase, 3000),
    supabase
      .from("tournaments")
      .select(
        `
        *,
        profiles (name, email),
        tournament_divisions (*)
      `,
      )
      .eq("id", id)
      .single(),
    getTournamentRegulations(),
  ]);

  if (error || !tournament) {
    notFound();
  }

  // 조인 select 때문에 tournament가 any로 추론되므로 공개 범위만 명시 타입으로 고정
  const tournamentVisibility = (tournament.visibility ?? "PUBLIC") as TournamentVisibility;

  // 비공개(HIDDEN) 대회: 대회 관리 권한(MANAGER 이상)이 없으면 404 — 존재 자체를 노출하지 않음
  if (tournamentVisibility === "HIDDEN") {
    const { data: viewerProfile } = user
      ? await supabase.from("profiles").select("role").eq("id", user.id).single()
      : { data: null };
    if (!canViewTournament("HIDDEN", viewerProfile?.role)) {
      notFound();
    }
  }

  const divisionIds = (tournament.tournament_divisions || []).map(
    (d: { id: string }) => d.id,
  );

  // 대진표 공개 여부 + 사용자 관련 데이터를 병렬 조회
  type DivisionEntryItem = {
    id: string
    division_id: string | null
    player_name: string | null
    club_name: string | null
    status: string
    applicant_participates: boolean | null
    partner_data: { name: string; club?: string; rating?: number } | null
    team_members: Array<{ name: string; rating?: number; club?: string }> | null
    profile_name: string | null
    profile_club: string | null
  }

  let hasBracket = false;
  let userProfile = null;
  let myEntries: unknown[] = [];
  let isAdmin = false;
  let isSuperAdmin = false;
  let divisionEntriesMap: Record<string, DivisionEntryItem[]> = {};

  // 대진표 조회 (divisionIds가 있을 때만)
  const bracketPromise = divisionIds.length > 0
    ? supabase
        .from("bracket_configs")
        .select("id", { count: "exact", head: true })
        .in("division_id", divisionIds)
        .or("publish_groups.eq.true,publish_preliminary.eq.true,publish_main.eq.true")
    : Promise.resolve({ count: 0 });

  if (user) {
    // 프로필 + 내 신청 + 전체 신청순번 + 부서별 신청현황 + 대진표 여부를 한번에 병렬 조회
    const [bracketResult, { data: profile }, { data: entries }, { data: allEntryIds }, { data: allEntries }] = await Promise.all([
      bracketPromise,
      supabase
        .from("profiles")
        .select("name, phone, rating, club, role")
        .eq("id", user.id)
        .single(),
      supabase
        .from("tournament_entries")
        .select("*")
        .eq("tournament_id", id)
        .eq("user_id", user.id)
        .neq("status", "CANCELLED")
        .order("created_at", { ascending: true }),
      supabase
        .from("tournament_entries")
        .select("id, created_at")
        .eq("tournament_id", id)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      supabase
        .from('tournament_entries')
        .select('id, division_id, player_name, club_name, status, applicant_participates, partner_data, team_members, profiles:user_id(name, club)')
        .eq('tournament_id', id)
        .in('status', ['PENDING', 'CONFIRMED', 'WAITLISTED'])
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }),
    ]);

    hasBracket = (bracketResult.count ?? 0) > 0;
    userProfile = profile ? decryptProfile(profile) : null;
    isAdmin = profile?.role === "ADMIN" || profile?.role === "SUPER_ADMIN";
    isSuperAdmin = profile?.role === "SUPER_ADMIN";

    const rankMap = new Map(
      (allEntryIds ?? []).map((e, idx) => [e.id, idx + 1])
    );
    myEntries = (entries ?? []).map((entry) => ({
      ...entry,
      current_rank: rankMap.get(entry.id) ?? null,
    }));

    ;(allEntries ?? []).forEach((entry) => {
      const entryProfile = (Array.isArray(entry.profiles) ? entry.profiles[0] : entry.profiles) as { name: string; club: string | null } | null
      const item: DivisionEntryItem = {
        id: entry.id,
        division_id: entry.division_id,
        player_name: entry.player_name,
        club_name: entry.club_name,
        status: entry.status,
        applicant_participates: entry.applicant_participates ?? null,
        partner_data: entry.partner_data as DivisionEntryItem['partner_data'],
        team_members: entry.team_members as DivisionEntryItem['team_members'],
        profile_name: entryProfile?.name ?? null,
        profile_club: entryProfile?.club ?? null,
      }
      const key = entry.division_id ?? '__none__'
      if (!divisionEntriesMap[key]) divisionEntriesMap[key] = []
      divisionEntriesMap[key].push(item)
    })
  } else {
    // 비로그인 사용자: 대진표 여부만 조회
    const bracketResult = await bracketPromise;
    hasBracket = (bracketResult.count ?? 0) > 0;
  }

  // 주최자 본인인지 확인
  const isOrganizer = user && tournament.organizer_id === user.id;

  const organizerName = tournament.profiles
    ? // @ts-ignore: Supabase types join
      tournament.profiles.name || "Unknown Organizer"
    : "Unknown";

  // Date formatter helper (서버 컴포넌트는 UTC timezone이 기본 → KST 명시 필요)
  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return "-";
    return new Date(dateStr).toLocaleDateString("ko-KR", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const formatSimpleDate = (dateStr: string | null) => {
    if (!dateStr) return "-";
    return new Date(dateStr).toLocaleDateString("ko-KR", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "long",
      day: "numeric",
      weekday: "short",
    });
  };

  const formatCurrency = (amount: number) => {
    return amount === 0 ? "무료" : `${amount.toLocaleString()}원`;
  };

  const MATCH_TYPE_LABELS: Record<string, string> = {
    INDIVIDUAL_SINGLES: "개인전 단식",
    INDIVIDUAL_DOUBLES: "개인전 복식",
    TEAM_SINGLES: "단체전 단식",
    TEAM_DOUBLES: "단체전 복식",
  };

  const isTeamMatch =
    tournament.match_type === "TEAM_SINGLES" ||
    tournament.match_type === "TEAM_DOUBLES";
  const matchSuffix = tournament.match_type?.includes("SINGLES")
    ? "단식"
    : "복식";

  const formattedMatchType = tournament.match_type
    ? isTeamMatch && tournament.team_match_count
      ? `단체전 ${tournament.team_match_count}${matchSuffix}`
      : MATCH_TYPE_LABELS[tournament.match_type] || tournament.match_type
    : "";

  // 상태 배지 variant
  const statusBadgeVariant = (() => {
    const map: Record<string, BadgeVariant> = {
      DRAFT: "secondary",
      UPCOMING: "purple",
      OPEN: "success",
      CLOSED: "orange",
      IN_PROGRESS: "info",
      COMPLETED: "secondary",
      CANCELLED: "danger",
    };
    return map[tournament.status] || "secondary";
  })();

  const statusLabel = (() => {
    switch (tournament.status) {
      case "UPCOMING":    return "접수 예정";
      case "OPEN":        return "접수중";
      case "CLOSED":      return "마감";
      case "IN_PROGRESS": return "진행중";
      case "COMPLETED":   return "종료";
      default:            return tournament.status;
    }
  })();

  return (
    <div className="max-w-content mx-auto px-4 py-8 pb-24 lg:pb-8">
      {/* SportsEvent 구조화 데이터 — 구글 리치 결과용 */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(buildSportsEventJsonLd(tournament)),
        }}
      />
      {/* 대회 상태 변경 실시간 감지 */}
      <TournamentRealtimeRefresher
        tournamentIds={[tournament.id]}
        divisionIds={divisionIds}
      />
      {/* 결제 완료 토스트 (?paid=1 쿼리 감지) */}
      <PaymentSuccessToast />

      {/* Header / Breadcrumb */}
      <div className="mb-6">
        <Link
          href="/tournaments"
          className="text-sm transition-colors inline-flex items-center gap-1 mb-4 hover:opacity-80"
          style={{ color: "var(--text-muted)" }}
        >
          <svg
            className="w-4 h-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M10 19l-7-7m0 0l7-7m-7 7h18"
            />
          </svg>
          목록으로 돌아가기
        </Link>

        <div className="flex flex-col md:flex-row md:items-start justify-between gap-6">
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-3 mb-3">
              <Badge variant={statusBadgeVariant}>
                {statusLabel}
              </Badge>
              {/* 공개 범위 배지 — 관리자/주최자에게만, PUBLIC이 아닐 때 */}
              {(isAdmin || isOrganizer) && tournamentVisibility !== "PUBLIC" && (
                <Badge variant={VISIBILITY_CONFIG[tournamentVisibility].variant}>
                  {VISIBILITY_CONFIG[tournamentVisibility].label}
                </Badge>
              )}
              <span
                className="text-sm"
                style={{ color: "var(--text-muted)" }}
              >
                {formattedMatchType}
              </span>
            </div>
            <h1
              className="text-3xl md:text-4xl font-bold mb-2 leading-tight"
              style={{ color: "var(--text-primary)" }}
            >
              {tournament.title}
            </h1>
            <div className="flex items-center gap-4 flex-wrap">
              <p className="flex items-center gap-2" style={{ color: "var(--text-muted)" }}>
                <span>주최: <span className="font-medium" style={{ color: "var(--text-primary)" }}>{tournament.host || organizerName}</span></span>
                {tournament.organizer_name && (
                  <>
                    <span style={{ color: "var(--border-color)" }}>|</span>
                    <span>주관: {tournament.organizer_name}</span>
                  </>
                )}
              </p>
              <KakaoShareButton
                title={tournament.title}
                description={[
                  tournament.start_date
                    ? new Date(tournament.start_date).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' })
                    : '',
                  tournament.location,
                ].filter(Boolean).join(' · ')}
                imageUrl={tournament.poster_url ?? undefined}
                pageUrl={`/tournaments/${tournament.id}`}
              />
            </div>
          </div>

          <div className="flex-shrink-0 flex flex-col gap-3">
            {hasBracket && (
              <Link
                href={`/tournaments/${tournament.id}/bracket`}
                className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg font-medium transition-opacity hover:opacity-80"
                style={{
                  backgroundColor: "var(--accent-color)",
                  color: "var(--bg-primary)",
                }}
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12l2 2 4-4M7.835 4.697a3.42 3.42 0 001.946-.806 3.42 3.42 0 014.438 0 3.42 3.42 0 001.946.806 3.42 3.42 0 013.138 3.138 3.42 3.42 0 00.806 1.946 3.42 3.42 0 010 4.438 3.42 3.42 0 00-.806 1.946 3.42 3.42 0 01-3.138 3.138 3.42 3.42 0 00-1.946.806 3.42 3.42 0 01-4.438 0 3.42 3.42 0 00-1.946-.806 3.42 3.42 0 01-3.138-3.138 3.42 3.42 0 00-.806-1.946 3.42 3.42 0 010-4.438 3.42 3.42 0 00.806-1.946 3.42 3.42 0 013.138-3.138z"
                  />
                </svg>
                대진표 보기
              </Link>
            )}
            {isOrganizer && (
              <TournamentActions
                tournamentId={tournament.id}
                currentStatus={tournament.status as 'DRAFT' | 'UPCOMING' | 'OPEN' | 'CLOSED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED'}
                canCreate={isSuperAdmin}
                hideStatusChange
              />
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Main Content Column */}
        <div className="lg:col-span-2 space-y-8">
          {/* Poster Image */}
          {tournament.poster_url && (
            <div className="rounded-2xl overflow-hidden" style={{ backgroundColor: "var(--bg-card)" }}>
              <TournamentPosterImage
                src={tournament.poster_url}
                alt={tournament.title}
              />
            </div>
          )}

          {/* Key Info Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div
              className="rounded-2xl p-5"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <h3
                className="text-sm font-medium mb-1"
                style={{ color: "var(--text-muted)" }}
              >
                대회 일시
              </h3>
              <p
                className="font-semibold text-lg"
                style={{ color: "var(--text-primary)" }}
              >
                {formatSimpleDate(tournament.start_date)}
              </p>
              <p className="text-sm" style={{ color: "var(--text-muted)" }}>
                {tournament.start_date &&
                  tournament.end_date &&
                  tournament.start_date !== tournament.end_date &&
                  `~ ${formatSimpleDate(tournament.end_date)}`}
              </p>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <h3
                className="text-sm font-medium mb-1"
                style={{ color: "var(--text-muted)" }}
              >
                장소
              </h3>
              <p
                className="font-semibold text-lg"
                style={{ color: "var(--text-primary)" }}
              >
                {tournament.location}
              </p>
              <p className="text-sm truncate" style={{ color: "var(--text-muted)" }}>
                {tournament.address}
              </p>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <h3
                className="text-sm font-medium mb-1"
                style={{ color: "var(--text-muted)" }}
              >
                접수 기간
              </h3>
              <p className="font-medium" style={{ color: "var(--text-primary)" }}>
                {formatDate(tournament.entry_start_date)} ~
              </p>
              <p className="font-medium" style={{ color: "var(--text-primary)" }}>
                {formatDate(tournament.entry_end_date)}
              </p>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <h3
                className="text-sm font-medium mb-1"
                style={{ color: "var(--text-muted)" }}
              >
                참가비 / 계좌
              </h3>
              <p
                className="font-semibold text-lg"
                style={{ color: "var(--text-primary)" }}
              >
                {formatCurrency(tournament.entry_fee)}
              </p>
              <p className="text-sm truncate" style={{ color: "var(--text-muted)" }}>
                {tournament.bank_account || "-"}
              </p>
            </div>
          </div>

          {/* 모바일 전용 지도 - 대회 요강 위에 표시 */}
          <div className="lg:hidden">
            <TournamentMap
              address={tournament.address}
              location={tournament.location}
            />
          </div>

          {/* 대회 요강 */}
          <section>
            <h2
              className="text-2xl font-bold mb-6 flex items-center gap-2"
              style={{ color: "var(--text-primary)" }}
            >
              <span
                className="w-1.5 h-8 rounded-full"
                style={{ backgroundColor: "var(--accent-color)" }}
              />
              대회 요강
            </h2>

            <div
              className="rounded-xl overflow-hidden"
              style={{
                backgroundColor: "var(--bg-secondary)",
                border: "1px solid var(--border-color)",
              }}
            >
              <dl>
                {[
                  { label: "경기 방식", value: formattedMatchType || "-", alt: false },
                  { label: "사용구", value: tournament.ball_type || "-", alt: true },
                  { label: "참가 자격", value: tournament.eligibility || "-", alt: false },
                  { label: "개회식", value: formatDate(tournament.opening_ceremony), alt: false },
                ].map((item) => (
                  <div
                    key={item.label}
                    className="grid grid-cols-3 gap-4 px-6 py-4"
                    style={{
                      backgroundColor: item.alt ? "var(--bg-card)" : "transparent",
                      borderBottom: "1px solid var(--border-color)",
                    }}
                  >
                    <dt
                      className="text-sm font-medium"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {item.label}
                    </dt>
                    <dd
                      className="text-sm col-span-2"
                      style={{ color: "var(--text-primary)" }}
                    >
                      {item.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>

          {/* 참가 부서 */}
          <section>
            <h2
              className="text-2xl font-bold mb-6 flex items-center gap-2"
              style={{ color: "var(--text-primary)" }}
            >
              <span
                className="w-1.5 h-8 rounded-full"
                style={{ backgroundColor: "var(--accent-color)" }}
              />
              참가 부서
            </h2>

            {tournament.tournament_divisions &&
            tournament.tournament_divisions.length > 0 ? (
              <div className="grid gap-4">
                {sortDivisions(tournament.tournament_divisions as Array<{ name: string; display_order?: number | null }>).map((division: any) => (
                  <div
                    key={division.id}
                    className="rounded-xl p-6 transition-colors"
                    style={{
                      backgroundColor: "var(--bg-secondary)",
                      border: "1px solid var(--border-color)",
                    }}
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
                      <div>
                        <h3
                          className="text-xl font-bold mb-1 flex items-center gap-2"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {division.name}
                          {division.solo_entry && tournament.match_type === "INDIVIDUAL_DOUBLES" && (
                            <span className="text-xs font-semibold px-2 py-0.5 rounded-md bg-blue-500/15 text-blue-700 dark:text-blue-400 border border-blue-500/30">
                              개인 접수
                            </span>
                          )}
                        </h3>
                        <div
                          className="flex items-center gap-3 text-sm"
                          style={{ color: "var(--text-muted)" }}
                        >
                          {division.max_teams && (
                            <span>
                              {division.max_teams}
                              {division.solo_entry && tournament.match_type === "INDIVIDUAL_DOUBLES" ? "명" : "팀"} 모집
                            </span>
                          )}
                          {/* 단체전에서만 팀당 인원 표시 — 개인전(SINGLES/DOUBLES)은 의미 없음 */}
                          {isTeamMatch && division.team_member_limit > 0 && (
                            <span>• 팀당 {division.team_member_limit}명</span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-2">
                        <span className="text-sm" style={{ color: "var(--text-muted)" }}>
                          우승 상금
                        </span>
                        <span
                          className="font-bold text-lg"
                          style={{ color: "var(--accent-color)" }}
                        >
                          {division.prize_winner || "-"}
                        </span>
                        {user && (
                          <DivisionEntryButton
                            divisionName={division.name}
                            entries={divisionEntriesMap[division.id] ?? []}
                            matchType={tournament.match_type ?? ''}
                          />
                        )}
                      </div>
                    </div>

                    <div
                      className="rounded-lg p-4 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm"
                      style={{ backgroundColor: "var(--bg-card)" }}
                    >
                      <div className="flex gap-2">
                        <span className="min-w-16" style={{ color: "var(--text-muted)" }}>
                          경기 일시
                        </span>
                        <span className="font-medium" style={{ color: "var(--text-primary)" }}>
                          {formatDate(division.match_date)}
                        </span>
                      </div>
                      <div className="flex gap-2">
                        <span className="min-w-16" style={{ color: "var(--text-muted)" }}>
                          경기 장소
                        </span>
                        <span className="font-medium" style={{ color: "var(--text-primary)" }}>
                          {division.match_location || tournament.location}
                        </span>
                      </div>
                      {division.prize_runner_up && (
                        <div className="flex gap-2">
                          <span className="min-w-16" style={{ color: "var(--text-muted)" }}>
                            준우승
                          </span>
                          <span style={{ color: "var(--text-primary)" }}>
                            {division.prize_runner_up}
                          </span>
                        </div>
                      )}
                      {division.prize_third && (
                        <div className="flex gap-2">
                          <span className="min-w-16" style={{ color: "var(--text-muted)" }}>
                            3위
                          </span>
                          <span style={{ color: "var(--text-primary)" }}>
                            {division.prize_third}
                          </span>
                        </div>
                      )}
                    </div>

                    {division.notes && (
                      <div
                        className="mt-4 pt-4 text-sm prose prose-sm max-w-none"
                        style={{
                          borderTop: "1px solid var(--border-color)",
                          color: "var(--text-secondary)",
                        }}
                        dangerouslySetInnerHTML={{ __html: division.notes }}
                      />
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div
                className="rounded-xl p-8 text-center"
                style={{
                  backgroundColor: "var(--bg-card)",
                  color: "var(--text-muted)",
                }}
              >
                등록된 참가 부서가 없습니다.
              </div>
            )}
          </section>

          {/* 상세 내용 — 대회별 안내 사항·문의처 */}
          {tournament.description && (
            <section>
              <div
                className="rounded-xl p-8 editor-content"
                style={{
                  backgroundColor: "var(--bg-secondary)",
                  border: "1px solid var(--border-color)",
                }}
              >
                <div
                  className="prose max-w-none prose-headings:font-bold"
                  style={{ color: "var(--text-primary)" }}
                  dangerouslySetInnerHTML={{ __html: tournament.description }}
                />
              </div>
            </section>
          )}

          {/* 협회 공통 규정 — /regulations 와 같은 데이터 (경기 규정·등급 기준표·총회 의결 사항) */}
          {commonRegulations.length > 0 && (
            <section aria-labelledby="common-regulations-heading">
              <h2
                id="common-regulations-heading"
                className="text-2xl font-bold mb-2 flex items-center gap-2"
                style={{ color: "var(--text-primary)" }}
              >
                <span
                  className="w-1.5 h-8 rounded-full"
                  style={{ backgroundColor: "var(--accent-color)" }}
                />
                대회 규정
              </h2>
              <p className="text-sm mb-6" style={{ color: "var(--text-muted)" }}>
                마포구테니스협회 주최 대회에 공통 적용되는 규정입니다. 항목을 누르면 내용이 펼쳐집니다.{" "}
                <Link
                  href="/regulations"
                  className="underline underline-offset-2 hover:opacity-80"
                  style={{ color: "var(--text-secondary)" }}
                >
                  전문·개정 이력 보기
                </Link>
              </p>
              <RegulationSections sections={commonRegulations} variant="tournament" />
            </section>
          )}
        </div>

        {/* Sidebar - 데스크탑에서만 표시, 모바일은 플로팅 바로 대체 */}
        <div className="hidden lg:block space-y-6">
          <div className="sticky top-24 space-y-6">
            {/* Entry Actions */}
            <TournamentEntryActionsNew
              tournamentId={tournament.id}
              tournamentTitle={tournament.title}
              tournamentStatus={tournament.status}
              matchType={tournament.match_type}
              teamMatchCount={tournament.team_match_count ?? null}
              divisions={tournament.tournament_divisions || []}
              myEntries={myEntries}
              isLoggedIn={!!user}
              userProfile={userProfile}
              entryFee={tournament.entry_fee}
              bankAccount={tournament.bank_account}
              entryStartDate={tournament.entry_start_date}
              entryEndDate={tournament.entry_end_date}
              isOrganizer={false}
              isAdmin={isAdmin}
            />

            {/* Map */}
            <TournamentMap
              address={tournament.address}
              location={tournament.location}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
