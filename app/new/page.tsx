import { Suspense } from 'react';
import { Shell } from '@/components/Shell';

export default function NewConversationPage() {
  return (
    <Suspense>
      <Shell view="new" />
    </Suspense>
  );
}
