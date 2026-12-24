import type { Metadata, Viewport } from 'next';
import { Newsreader, Plus_Jakarta_Sans } from 'next/font/google';
import './globals.css';
import { Providers } from './providers';

const plusJakartaSans = Plus_Jakarta_Sans({
  subsets: ['latin', 'vietnamese'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-plus-jakarta',
  display: 'swap',
});

const newsreader = Newsreader({
  subsets: ['latin', 'vietnamese'],
  weight: ['500', '600'],
  variable: '--font-newsreader',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Cà Phê Học Bài | Quản lý thẻ & Doanh thu',
  description:
    'Hệ thống quản lý thẻ bàn, lượt sử dụng, thanh toán, phiếu mã QR điện tử, kho nguyên liệu và nhân sự của Cà Phê Học Bài.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#244736',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="vi"
      className={`${plusJakartaSans.variable} ${newsreader.variable}`}
    >
      <body className="min-h-screen bg-[#ECEAE2] text-[#1E2521] antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
