import type { Metadata } from 'next';

export const metadata: Metadata = {
  metadataBase: new URL('https://ai-voice-inventory.vercel.app'),
  title: 'AI Voice Inventory & Service Suite',
  applicationName: 'AI Voice Inventory & Service Suite',
  description:
    'Offline-first warehouse inventory management, lot/batch traceability, purchase orders, non-PO invoice intake, and repair execution.',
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
