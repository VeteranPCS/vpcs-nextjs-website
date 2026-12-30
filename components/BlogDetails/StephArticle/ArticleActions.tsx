'use client';
import Image from 'next/image';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import LeadCaptureDialog from '@/components/redesign/LeadCaptureDialog';
import type { TocHeading } from '@/lib/blog/mdx';
import styles from './StephArticle.module.css';
export function ArticleCapture({ kind='newsletter', button='Subscribe', compact=false }: { kind?:'newsletter'|'homebuyer-guide'; button?:string; compact?:boolean }) {
  const [email, setEmail] = useState(''); const id=useId();
  return <div className={`${styles.capture} ${compact ? styles.compactCapture : ''}`}><label htmlFor={id} className={styles.srOnly}>Email address</label><input id={id} value={email} onChange={event=>setEmail(event.target.value)} type="email" autoComplete="email" maxLength={200} placeholder="Enter your email address"/><LeadCaptureDialog key={email} kind={kind} initialEmail={email} triggerLabel={button} className={styles.button}/></div>;
}
export function ArticleToc({ headings, mobile=false }: { headings:TocHeading[]; mobile?:boolean }) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  if (!headings.length) return null;
  // Next needs a router history entry to restore this article after a reader follows another link.
  const list = <ol>{headings.map(({ id, text }) => (
    <li key={id}>
      <Link href={`#${id}`} prefetch={false} onNavigate={event => {
        // Returning to this page restores the scroll offset with the mobile list closed.
        if (disclosure.current) disclosure.current.open = false;
        const target = document.getElementById(id);
        target?.focus({ preventScroll: true });
        if (target && window.location.hash === `#${id}`) {
          event.preventDefault();
          target.scrollIntoView();
        }
      }}>{text}</Link>
    </li>
  ))}</ol>;
  return mobile ? <details ref={disclosure} className={styles.mobileToc}><summary>Table of Contents</summary><nav aria-label="Article contents">{list}</nav></details> : <nav className={styles.desktopToc} aria-label="Table of Contents"><h2>Table of Contents</h2>{list}</nav>;
}
export function ArticleShare({ title, url, image }: { title:string; url:string; image:string }) {
  const encoded=encodeURIComponent(url), text=encodeURIComponent(title);
  const links=[['Facebook',`https://www.facebook.com/sharer/sharer.php?u=${encoded}`,'facebook'],['X',`https://twitter.com/intent/tweet?url=${encoded}&text=${text}`,'x'],['LinkedIn',`https://www.linkedin.com/sharing/share-offsite/?url=${encoded}`,'linkedin'],['Pinterest',`https://pinterest.com/pin/create/button/?url=${encoded}&media=${encodeURIComponent(image)}&description=${text}`,'pinterest'],['Email',`mailto:?subject=${text}&body=${encoded}`,'share-email']] as const;
  return <div className={styles.share}><strong>Share this article:</strong>{links.map(([name,href,icon])=><a key={name} href={href} aria-label={`Share by ${name}`} target={name==='Email'?undefined:'_blank'} rel={name==='Email'?undefined:'noopener noreferrer'}><Image src={"/images/steph/vet-679/" + icon + ".svg"} width={32} height={32} alt="" /></a>)}</div>;
}
type Quote={name:string; text:string};
export function ArticleTestimonial({ quotes }: { quotes:Quote[] }) {
  const [index,setIndex]=useState(0);const quote=quotes[index];if(!quote)return null;
  return <section className={styles.testimonial} aria-label="Customer reviews" aria-roledescription="carousel"><button aria-label="Previous customer review" onClick={()=>setIndex((index+quotes.length-1)%quotes.length)}>‹</button><div className={styles.quote} aria-live="polite"><span aria-hidden="true" className={styles.avatar}>{quote.name.charAt(0)}</span><div><blockquote>“{quote.text}”</blockquote><strong>{quote.name}</strong><p>Google review</p></div></div><button aria-label="Next customer review" onClick={()=>setIndex((index+1)%quotes.length)}>›</button></section>;
}

// The fixed footer would otherwise sit over the last property-state choice
// or a table value on a short screen. Retain focus during keyboard use.
export function BuyerActionClearance() {
  useEffect(() => {
    const article = document.querySelector('[data-steph-article]');
    const bar = article?.querySelector<HTMLElement>('[data-buyer-footer]');
    const controls = article?.querySelectorAll('#buyer-help, #installation-finder, [data-comparison], [data-reader-visual], header > img, [data-article-body] img');
    if (!bar || !controls?.length || typeof IntersectionObserver === 'undefined') return;
    const visible = new Set<Element>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
      }
      bar.toggleAttribute('data-in-action', visible.size > 0);
    });
    controls.forEach(section => observer.observe(section));
    return () => {
      observer.disconnect();
      bar.removeAttribute('data-in-action');
    };
  }, []);
  return null;
}
