'use client';
import { QueuedCampaignsWorkspace } from '@/components/QueuedCampaignsWorkspace';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
export default function EntryPage() { const { authMode } = useDemoSession(); return authMode === 'supabase' ? <HostedFeatureNotice /> : <QueuedCampaignsWorkspace />; }
