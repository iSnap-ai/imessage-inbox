import type { Metadata, Viewport } from 'next';
import '@/styles/theme.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'iSnap Inbox',
  description: 'A forkable inbox for iMessage, SMS and RCS on iSnap lines.',
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
