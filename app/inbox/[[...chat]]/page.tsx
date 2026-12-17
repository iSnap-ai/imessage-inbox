import { Suspense } from 'react';
import { Shell } from '@/components/Shell';

export default async function InboxPage({ params }: { params: Promise<{ chat?: string[] }> }) {
  const { chat } = await params;
  return (
    <Suspense>
      <Shell view="thread" chatId={chat?.[0]} />
    </Suspense>
  );
}
