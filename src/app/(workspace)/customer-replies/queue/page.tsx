'use client';
import { CustomerReplyQueue } from '@/components/CustomerReplyQueue';
import { useDemoSession } from '@/components/DemoSessionProvider';
import { HostedFeatureNotice } from '@/components/HostedFeatureNotice';
export default function EntryPage() { const { authMode } = useDemoSession(); return authMode === 'supabase' ? <HostedFeatureNotice /> : <CustomerReplyQueue />; }
