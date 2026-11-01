import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { DemoPersonaPicker } from '@/components/DemoPersonaPicker';
import { DemoSessionProvider } from '@/components/DemoSessionProvider';
import { WorkspaceNav } from '@/components/WorkspaceNav';
import { WorkspaceBrand } from '@/components/WorkspaceBrand';
export default function Workspace({children}:{children:React.ReactNode}) { return <DemoSessionProvider><div className="shell"><aside className="sidebar"><Link href="/dashboard" className="brand"><img className="brand-logo" src="/ui/ambassadors-mark.png" alt="" /><span>Ambassadors</span></Link><DemoPersonaPicker /><div className="sidebar-label">WORKSPACE</div><WorkspaceNav /><div className="sidebar-spacer"/><Link className="marketing-link" href="https://tryambassadors.com/" target="_blank" rel="noreferrer">Ambassadors website <ArrowUpRight size={15}/></Link></aside><main className="main-area"><header className="topbar"><WorkspaceBrand /></header><div className="page-content">{children}</div><footer className="workspace-disclosure">Sample workspace · simulated orders</footer></main></div></DemoSessionProvider> }
