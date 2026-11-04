'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowUpRight, BrainCircuit, ChartNoAxesCombined, CheckCheck, ContactRound, Inbox, Layers3, LifeBuoy, ListFilter, Megaphone, MessagesSquare, Settings2, ShoppingBag, Users, Workflow } from 'lucide-react';
import { useDemoSession } from '@/components/DemoSessionProvider';

export function WorkspaceNav() {
  const pathname = usePathname();
  const { authMode, selectedCustomerId, workspaceRole, customers: audience } = useDemoSession();
  const customers = { href: '/customers', label: 'Customers', icon: ContactRound };
  const conversations = { href: '/agent-lab', label: 'Conversations', icon: MessagesSquare };
  const workflows = { href: '/workflows', label: 'Workflows', icon: Workflow };
  const replies = { href: '/customer-replies', label: 'Customer replies', icon: Inbox };
  const catalog = { href: '/catalog', label: 'Catalog', icon: Layers3 };
  const campaigns = { href: '/campaigns/queued', label: 'Campaigns', icon: Megaphone };
  const intelligence = { href: '/intelligence', label: 'Intelligence & playbooks', icon: BrainCircuit };
  const outcomes = { href: '/dashboard', label: 'Team outcomes', icon: ChartNoAxesCombined };
  const growth = { href: '/growth', label: 'Promotions', icon: Megaphone };
  const analytics = { href: '/analytics', label: 'Analytics', icon: ChartNoAxesCombined };
  const demoLoop = { href: '/demo-loop', label: 'Customer journey', icon: ShoppingBag };
  const exceptionInbox = { href: '/operator', label: 'Exception inbox', icon: LifeBuoy };
  const triageQueue = { href: '/operator/triage', label: 'Triage queue', icon: ListFilter };
  const integrations = { href: '/integrations', label: 'Integrations', icon: Settings2 };
  const teamAccess = { href: '/team', label: 'Team access', icon: Users };
  const growthLinks = audience?.some(customer => customer.beauty) ? [growth] : [];
  const roleLinks = workspaceRole === 'manager' ? [
    analytics, ...(growthLinks.length ? [demoLoop] : []), ...growthLinks, { href: '/approvals', label: 'Approvals', icon: CheckCheck }, workflows,
    exceptionInbox, triageQueue, intelligence,
    outcomes, campaigns, customers, catalog, integrations, teamAccess, conversations, replies,
  ] : [analytics, ...(growthLinks.length ? [demoLoop] : []), ...growthLinks, conversations, replies, customers, campaigns, exceptionInbox, triageQueue, workflows, intelligence, catalog, integrations, outcomes];
  const links = authMode === 'supabase' ? roleLinks.filter(link => !['/agent-lab', '/campaigns/queued'].includes(link.href)) : roleLinks;
  const groups = [
    { label: 'Operations', paths: ['/workflows', '/operator', '/operator/triage', '/customer-replies', '/approvals', '/integrations', '/team'] },
    { label: 'Customers & growth', paths: ['/customers', '/growth', '/campaigns/queued', '/catalog', '/agent-lab'] },
    { label: 'Learning & performance', paths: ['/intelligence', '/analytics', '/dashboard'] },
    { label: 'Walkthrough', paths: ['/demo-loop'] },
  ];
  return <nav aria-label="Workspace">{groups.map(group => <div className="workspace-nav-group" key={group.label}><span className="workspace-nav-group-label">{group.label}</span>{group.paths.flatMap(path => links.filter(link => link.href === path)).map(({ href, label, icon: Icon }) => <Link key={href} href={href} aria-current={pathname === href || href === '/customers' && pathname.startsWith('/customers/') ? 'page' : undefined}><Icon size={17} />{label}</Link>)}</div>)}{authMode !== 'supabase' && <a className="storefront-nav-link" href={'/shop/' + encodeURIComponent(selectedCustomerId)} target="_blank" rel="noreferrer"><ShoppingBag size={17} />Open storefront<ArrowUpRight size={13} /></a>}</nav>;
}
