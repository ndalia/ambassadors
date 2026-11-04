'use client';

import { useParams } from 'next/navigation';
import { RecoveryWorkflowDetail } from '@/components/RecoveryWorkflowDetail';

export default function RecoveryWorkflowPage() {
  const { id } = useParams<{ id: string }>();
  return <RecoveryWorkflowDetail caseId={id} />;
}
