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
        <header style={{ background: '#102d46', borderBottom: '4px solid #cda56b', padding: '1rem 5vw', color: '#fff' }}>
          <strong>VeteranPCS</strong> · Protected Dev Test
        </header>
        <main style={{ maxWidth: '68rem', margin: 'auto', padding: 'clamp(1rem, 4vw, 3rem) 5vw' }}>
          {children}
        </main>
      </body>
    </html>
  );
}
