"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const pages = [
  ["/", "Overview"],
  ["/incidents", "Incidents"],
  ["/architecture", "Architecture"],
  ["/demo", "Demo"],
];

export function Nav() {
  const path = usePathname();
  return (
    <header className="mast">
      <div className="shell mast-inner">
        <Link href="/" className="brand">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <rect width="32" height="32" rx="4" fill="var(--color-pine)" />
            <path d="M4 17h6l3-9 5.5 16L22 14l1.5 3H28" fill="none" stroke="var(--color-signal)" strokeWidth="2.5" strokeLinejoin="bevel" />
          </svg>
          PulseDeck
        </Link>
        <nav aria-label="Main navigation">
          {pages.map(([href, label]) => (
            <Link href={href} key={href} aria-current={path === href ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
