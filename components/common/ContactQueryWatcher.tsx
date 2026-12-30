'use client';

import { useEffect } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * Reports the page's current query string, including changes made without a page load (a link
 * to another partner, Back and Forward). It renders nothing and sits in its own Suspense
 * boundary so that only this component opts out of static rendering; the form itself stays in
 * the prerendered HTML.
 */
export default function ContactQueryWatcher({ onChange }: { onChange: (search: string) => void }) {
  const searchParams = useSearchParams();
  const query = searchParams ? searchParams.toString() : null;
  useEffect(() => {
    onChange(query === null ? window.location.search : query ? `?${query}` : '');
  }, [query, onChange]);
  return null;
}
