import type { ReactNode } from 'react';

export const metadata = {
  title: 'Colorado agent referral | VeteranPCS Dev Test',
  robots: { index: false, follow: false },
  referrer: 'origin',
};

export default function Layout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: '#f4f7fb', color: '#132f49', fontFamily: 'system-ui, sans-serif' }}>
        {children}
      </body>
    </html>
  );
}
