import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createBlogMdxComponents } from '@/mdx-components';

vi.mock('server-only', () => ({}));

const src = '/images/blog/base-guide/inline-1.webp';
function renderImage(body: 'standalone' | 'caption' | 'linked' | 'inline', enabled = true, path = src) {
  const components = createBlogMdxComponents({ fullSizeImages: enabled });
  type Wrapper = ComponentType<{ children: ReactNode }>;
  const P = components.p as Wrapper;
  const Caption = components.em as Wrapper;
  const Illustration = components.img as ComponentType<{ src: string; alt: string }>;
  const image = <Illustration src={path} alt="Travel times" />;
  if (body === 'caption') return renderToStaticMarkup(<P>{image}{'\n'}<Caption>Source</Caption></P>);
  if (body === 'linked') return renderToStaticMarkup(<P><a href="https://example.org/guide">{image}</a></P>);
  if (body === 'inline') return renderToStaticMarkup(<P>{image} Details</P>);
  return renderToStaticMarkup(<P>{image}</P>);
}

it('opens the local original once for a standalone image, including an italic caption', () => {
  for (const body of ['standalone','caption'] as const) {
    const html = renderImage(body);
    expect(html.match(/View full-size image/g)).toHaveLength(1);
    expect(html).toContain('href="' + src + '" target="_blank" rel="noopener noreferrer"');
    if (body === 'caption') expect(html).toMatch(/Source<\/em>.*View full-size/);
  }
});

it('leaves the legacy reader, existing links, inline prose and decorated paths alone', () => {
  for (const html of [renderImage('standalone', false), renderImage('linked'),
    renderImage('inline'), renderImage('standalone', true, src + '?id=1')]) {
    expect(html).not.toContain('View full-size');
  }
});
