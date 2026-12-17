import { Suspense } from 'react';
import { Shell } from '@/components/Shell';

export default async function LinePage({ params }: { params: Promise<{ lineId: string }> }) {
  const { lineId } = await params;
  return (
    <Suspense>
      <Shell view="line" lineId={lineId} />
    </Suspense>
  );
}
