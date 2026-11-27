import type { Metadata } from 'next';
import './globals.css';
import { I18nProvider } from '@/lib/i18n';
import { SessionProvider } from '@/components/Session';
import Shell from '@/components/Shell';

export const metadata: Metadata = {
  title: 'Student Registration',
  description: 'Course registration with academic rules and transactional consistency (synthetic data).',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ru" suppressHydrationWarning>
      <body>
        <I18nProvider>
          <SessionProvider>
            <Shell>{children}</Shell>
          </SessionProvider>
        </I18nProvider>
      </body>
    </html>
  );
}
