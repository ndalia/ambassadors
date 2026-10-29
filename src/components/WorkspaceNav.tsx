'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowUpRight, BrainCircuit, CheckCheck, ContactRound, LifeBuoy, MessagesSquare, ShoppingBag } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';

export function WorkspaceNav() {
  const pathname = usePathname();
  const { selectedCustomerId } = useDemoSession();
  const links = [
    { href: '/customers', label: 'Customers', icon: ContactRound },
    { href: '/agent-lab', label: 'Conversations', icon: MessagesSquare },
    { href: '/customers/' + encodeURIComponent(selectedCustomerId), label: 'Customer experience', icon: ShoppingBag },
    { href: '/operator', label: 'Operator inbox', icon: LifeBuoy },
    { href: '/approvals', label: 'Approvals', icon: CheckCheck },
    { href: '/intelligence', label: 'Intelligence', icon: BrainCircuit },
  ];
  return <nav aria-label="Workspace">{links.map(({ href, label, icon: Icon }) => <Link key={href} href={href} aria-current={pathname === href || href.startsWith('/customers/') && pathname.startsWith('/customers/') ? 'page' : undefined}><Icon size={17} />{label}</Link>)}<a className="storefront-nav-link" href={'/shop/' + encodeURIComponent(selectedCustomerId)} target="_blank" rel="noreferrer"><ShoppingBag size={17} />Open customer storefront<ArrowUpRight size={13} /></a></nav>;
}
