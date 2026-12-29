"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { LayoutDashboard, Radar, Waves, ScanSearch, Crosshair, GraduationCap, NotebookPen, BarChart3 } from "lucide-react"
import { navItems } from "@/lib/dashboard-data"
import { cn } from "@/lib/utils"
import { Logo } from "./logo"

// Map string keys from the data layer to actual icon components.
const icons = { LayoutDashboard, Radar, Waves, ScanSearch, Crosshair, GraduationCap, NotebookPen, BarChart3 } as const

export function Sidebar() {
  const pathname = usePathname()

  return (
    <aside className="flex h-full w-[240px] shrink-0 flex-col border-r border-border/70 bg-panel/40">
      {/* Brand */}
      <div className="flex h-[68px] items-center gap-2.5 px-5">
        <Logo className="h-7 w-7 text-primary" />
        <div className="leading-none">
          <p className="text-lg font-bold tracking-wide">HERMES</p>
          <p className="text-[9px] font-medium uppercase tracking-[0.2em] text-muted-foreground">
            Trading Ecosystem
          </p>
        </div>
      </div>

      {/* Navigation */}
      <nav className="scrollbar-thin flex-1 overflow-y-auto px-3 py-2">
        <ul className="flex flex-col gap-1">
          {navItems.map((item) => {
            const Icon = icons[item.icon as keyof typeof icons]
            const isActive = pathname === item.href
            return (
              <li key={item.label}>
                <Link
                  href={item.href}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "group flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors",
                    isActive
                      ? "bg-primary/10 text-foreground ring-1 ring-inset ring-primary/30"
                      : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                  )}
                >
                  <Icon
                    className={cn(
                      "h-[18px] w-[18px] shrink-0 transition-colors",
                      isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground",
                    )}
                  />
                  <span className="min-w-0">
                    <span className="block truncate text-[13px] font-medium leading-tight">
                      {item.label}
                    </span>
                    <span className="block truncate text-[10.5px] leading-tight text-muted-foreground/80">
                      {item.sub}
                    </span>
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      </nav>
    </aside>
  )
}
