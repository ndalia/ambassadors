'use client';

import { PageTitle } from '@/components/PageTitle';
import { TeamAccessPanel } from '@/components/team/TeamAccessPanel';

export default function TeamPage() {
  return <>
    <PageTitle eyebrow="ADMINISTRATION" title="Team access" description="Review staff access for this workspace." />
    <TeamAccessPanel />
  </>;
}
