"use client"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { navItems } from "@/lib/dashboard-data"
import { cn } from "@/lib/utils"
export function MobileNav() {
  const pathname = usePathname()
  return (
    <nav aria-label="Navegação" className="fixed inset-x-0 bottom-0 z-40 flex gap-1 overflow-x-auto border-t border-border/70 bg-background/95 p-2 backdrop-blur lg:hidden">
      {navItems.map((i) => (
        <Link key={i.href} href={i.href} aria-current={pathname===i.href?"page":undefined}
          className={cn("shrink-0 rounded-lg px-3 py-2 text-xs font-semibold", pathname===i.href?"bg-primary/15 text-foreground ring-1 ring-inset ring-primary/40":"text-muted-foreground")}>
          {i.label}
        </Link>
      ))}
    </nav>
  )
}
