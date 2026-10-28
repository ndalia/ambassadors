'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BrainCircuit, ContactRound, LayoutDashboard, LifeBuoy, Megaphone, Network } from 'lucide-react';

const links = [
  { href: '/dashboard', match: '/dashboard', label: 'Overview', icon: LayoutDashboard },
  { href: '/campaigns', match: '/campaigns', label: 'Campaigns', icon: Megaphone },
  { href: '/customers/maya', match: '/customers', label: 'Customer Experience', icon: ContactRound },
  { href: '/operator', match: '/operator', label: 'Operator Inbox', icon: LifeBuoy },
  { href: '/agent-lab', match: '/agent-lab', label: 'Agent Lab', icon: Network },
  { href: '/intelligence', match: '/intelligence', label: 'Intelligence', icon: BrainCircuit },
];

export function WorkspaceNav() {
  const pathname = usePathname() ?? '';
  return (
    <nav aria-label="Workspace">
      {links.map(({ href, match, label, icon: Icon }) => {
        const active = pathname === match || pathname.startsWith(`${match}/`);
        return (
          <Link key={href} href={href} aria-current={active ? 'page' : undefined}>
            <Icon size={17} aria-hidden="true" />{label}
          </Link>
        );
      })}
    </nav>
  );
}

export function BrandMark() {
  return (
    <span className="brandmark" aria-hidden="true">
      <svg width="21" height="21" viewBox="0 0 23 23" fill="none">
        <path d="M4 17.5 10.2 5h2.4L19 17.5M6.6 13h9.8" stroke="#B8F2D6" strokeWidth="1.7" strokeLinecap="round" />
        <circle cx="18.8" cy="4.3" r="1.5" fill="#B8F2D6" />
      </svg>
    </span>
  );
}
