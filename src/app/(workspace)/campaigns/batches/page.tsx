'use client';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
import { CampaignBatchWorkspace } from '@/components/CampaignBatchWorkspace';
export default function CampaignBatchPage() { const { authMode } = useDemoSession(); return authMode === 'supabase' ? <HostedFeatureNotice /> : <CampaignBatchWorkspace />; }
