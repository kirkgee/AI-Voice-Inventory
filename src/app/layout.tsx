import type { Metadata, Viewport } from 'next';
import './globals.css';

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#1e40af',
};

export const metadata: Metadata = {
  metadataBase: new URL('https://ai-voice-inventory.vercel.app'),
  title: 'AI Voice Inventory & Service Suite',
  applicationName: 'AI Voice Inventory & Service Suite',
  description:
    'Offline-first warehouse receiving, inventory management, lot/batch traceability, purchase orders, non-PO invoice intake, and repair execution.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
