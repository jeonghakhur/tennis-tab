'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import {
  LayoutDashboard,
  Users,
  Trophy,
  Building2,
  Shield,
  MessageSquare,
  HelpCircle,
  ChevronLeft,
  Menu,
  LogOut,
  UserSearch,
  BookOpen,
  Wallet,
  ScrollText,
} from 'lucide-react'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import type { UserRole } from '@/lib/supabase/types'
import { ROLE_LABELS } from '@/lib/auth/roles'

interface AdminSidebarProps {
  currentRole: UserRole
  isCoach?: boolean
}

const menuItems = [
  {
    name: '대시보드',
    href: '/admin',
    icon: LayoutDashboard,
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as UserRole[],
  },
  {
    name: '회원 관리',
    href: '/admin/users',
    icon: Users,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
  {
    name: '대회 관리',
    href: '/admin/tournaments',
    icon: Trophy,
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as UserRole[],
  },
  {
    name: '협회 관리',
    href: '/admin/associations',
    icon: Building2,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
  {
    name: '클럽 관리',
    href: '/admin/clubs',
    icon: Shield,
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as UserRole[],
    excludePrefix: '/admin/clubs/members',
  },
  {
    name: '클럽 회원 검색',
    href: '/admin/clubs/members',
    icon: UserSearch,
    roles: ['SUPER_ADMIN', 'ADMIN', 'MANAGER'] as UserRole[],
  },
  {
    name: '재정 관리',
    href: '/admin/finance',
    icon: Wallet,
    roles: ['SUPER_ADMIN'] as UserRole[],
  },
  {
    name: '레슨 관리',
    href: '/admin/lessons',
    icon: BookOpen,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
  {
    name: '문의 관리',
    href: '/admin/inquiries',
    icon: MessageSquare,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
  {
    name: 'FAQ 관리',
    href: '/admin/faq',
    icon: HelpCircle,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
  {
    name: '규정 관리',
    href: '/admin/regulations',
    icon: ScrollText,
    roles: ['SUPER_ADMIN', 'ADMIN'] as UserRole[],
  },
]

export function AdminSidebar({ currentRole, isCoach = false }: AdminSidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [isOpen, setIsOpen] = useState(false)

  // 코치는 레슨 관리만 표시
  const filteredMenuItems = isCoach
    ? menuItems.filter((item) => item.href === '/admin/lessons')
    : menuItems.filter((item) => item.roles.includes(currentRole))

  return (
    <>
      {/* Mobile menu button */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="lg:hidden fixed top-4 left-4 z-[60] p-2 rounded-lg bg-(--bg-card) border border-(--border-color) text-(--text-primary)"
      >
        <Menu className="w-5 h-5" />
      </button>

      {/* Overlay for mobile */}
      {isOpen && (
        <div
          className="lg:hidden fixed inset-0 bg-black/50 z-[70]"
          onClick={() => setIsOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`
          fixed top-0 left-0 z-[80] h-screen w-64
          bg-(--bg-secondary) border-r border-(--border-color)
          transform transition-transform duration-300 ease-in-out
          lg:translate-x-0
          ${isOpen ? 'translate-x-0' : '-translate-x-full'}
        `}
      >
        <div className="flex flex-col h-full">
          {/* Logo & Close button */}
          <div className="flex items-center justify-between p-6 border-b border-(--border-color)">
            <Link href="/admin" className="flex items-center gap-2">
              <span className="font-display text-xl font-bold text-(--accent-color)">
                마포구테니스협회
              </span>
              <span className="text-xs px-2 py-0.5 rounded bg-(--accent-color) text-(--bg-primary) font-medium">
                Admin
              </span>
            </Link>
            <button
              onClick={() => setIsOpen(false)}
              className="lg:hidden p-1 rounded hover:bg-(--bg-card)"
            >
              <ChevronLeft className="w-5 h-5 text-(--text-secondary)" />
            </button>
          </div>

          {/* Role Badge */}
          <div className="px-6 py-3 border-b border-(--border-color)">
            <span className="text-xs text-(--text-muted)">권한</span>
            <p className="text-sm font-medium text-(--text-primary)">
              {isCoach ? '코치' : ROLE_LABELS[currentRole]}
            </p>
          </div>

          {/* Navigation */}
          <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
            {filteredMenuItems.map((item) => {
              const isActive =
                pathname === item.href ||
                (item.href !== '/admin' &&
                  pathname.startsWith(item.href) &&
                  !(item.excludePrefix && pathname.startsWith(item.excludePrefix)))
              const Icon = item.icon

              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setIsOpen(false)}
                  className={`
                    flex items-center gap-3 px-4 py-3 rounded-lg
                    transition-all duration-200
                    ${
                      isActive
                        ? 'bg-(--accent-color) text-(--bg-primary)'
                        : 'text-(--text-secondary) hover:bg-(--bg-card) hover:text-(--text-primary)'
                    }
                  `}
                >
                  <Icon className="w-5 h-5" />
                  <span className="font-medium">{item.name}</span>
                </Link>
              )
            })}
          </nav>

          {/* Back to main site & Logout */}
          <div className="p-4 border-t border-(--border-color) space-y-1">
            <Link
              href="/"
              className="flex items-center gap-3 px-4 py-3 rounded-lg text-(--text-secondary) hover:bg-(--bg-card) hover:text-(--text-primary) transition-all duration-200"
            >
              <ChevronLeft className="w-5 h-5" />
              <span className="font-medium">메인 사이트로</span>
            </Link>
            <button
              onClick={async () => {
                const { signOut } = await import('@/lib/auth/actions')
                await signOut()
                router.push('/')
              }}
              className="flex items-center gap-3 px-4 py-3 rounded-lg text-(--text-secondary) hover:bg-red-500/10 hover:text-red-500 transition-all duration-200 w-full"
            >
              <LogOut className="w-5 h-5" />
              <span className="font-medium">로그아웃</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
