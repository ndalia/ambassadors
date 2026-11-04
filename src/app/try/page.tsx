import type { Metadata } from 'next';
import TryDewEdit from '@/components/TryDewEdit';

export const metadata: Metadata = {
  title: 'Try Dew Edit',
  description: 'A fictional, local browser walkthrough of a Dew Edit recommendation.',
};

export default function TryPage() {
  return <TryDewEdit />;
}
