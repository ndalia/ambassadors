'use client';

import { useParams } from 'next/navigation';
import { PlaybookRolloutDetail } from '@/components/PlaybookRolloutDetail';

export default function PlaybookRolloutPage() {
  const { id } = useParams<{ id: string }>();
  return <PlaybookRolloutDetail playbookId={id} />;
}
