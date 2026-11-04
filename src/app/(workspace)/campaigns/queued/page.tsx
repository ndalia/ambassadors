'use client';
import Link from 'next/link';
import { QueuedCampaignsWorkspace } from '@/components/QueuedCampaignsWorkspace';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
export default function EntryPage() { const { authMode } = useDemoSession(); return authMode === 'supabase' ? <HostedFeatureNotice /> : <><p><Link href="/campaigns/batches">Open synthetic campaign rehearsal</Link></p><QueuedCampaignsWorkspace /></>; }
