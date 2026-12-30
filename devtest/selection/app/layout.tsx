import type { ReactNode } from 'react';

export const metadata = {
  title: 'Colorado agent selection | VeteranPCS Dev Test',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function Layout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: '100vh', background: '#f4f7fb', color: '#132f49', fontFamily: 'system-ui, sans-serif' }}>
        <header style={{ background: '#102d46', borderBottom: '4px solid #cda56b', padding: '1rem 5vw' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '1rem', alignItems: 'center', maxWidth: '68rem', margin: 'auto' }}>
            <strong style={{ fontSize: '1.25rem', color: '#fff' }}>VeteranPCS</strong>
            <span style={{ color: '#e0ecf5', fontSize: '0.85rem' }}>Dev Test · Review only</span>
          </div>
        </header>
        <main style={{ margin: 'auto', padding: 'clamp(1rem, 5vw, 3rem) 5vw', maxWidth: process.env.VPCS_DEV_TEST_INTAKE === 'synthetic' ? '68rem' : '42rem' }}>
          {children}
        </main>
      </body>
    </html>
  );
}
