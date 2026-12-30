import { describe, expect, it } from 'vitest';
import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { remarkArticleTables } from '../remarkArticleTables';

const parser = createProcessor({ remarkPlugins: [remarkGfm] });

function comparison(body: string) {
  const tree = parser.parse(body);
  remarkArticleTables()(tree);
  const table = tree.children.find(node => node.type === 'table');
  if (!table || table.type !== 'table') throw new Error('Test fixture did not parse as a table');
  return table;
}

describe('reader comparisons', () => {
  it('carries the section title, actual column names and link content into narrow records', () => {
    const table = comparison('## Where to look\n\n| **Post** | Compare |\n| --- | --- |\n| Rucker | [Ozark](/alabama) |');
    expect(table.data?.hProperties).toMatchObject({ 'data-comparison': 'records', 'aria-label': 'Where to look' });
    const [header, row] = table.children;
    expect(header?.children[0]?.data?.hProperties).toMatchObject({ scope: 'col' });
    expect(row?.children[0]?.data).toMatchObject({ hName: 'th', hProperties: { scope: 'row', 'data-column': 'Post' } });
    expect(row?.children[1]?.data?.hProperties).toMatchObject({ 'data-column': 'Compare' });
    expect(row?.children[1]?.children[0]).toMatchObject({ type: 'link', url: '/alabama' });
  });

  it('preserves comparable rates as a grid and supplies missing corner labels', () => {
    const table = comparison('| | With | Without |\n| --- | --- | --- |\n| E-5 | $2,800 | $2,150 |');
    expect(table.data?.hProperties).toMatchObject({ 'data-comparison': 'grid', 'aria-label': 'Feature, With, Without' });
    expect(table.children[0]?.children[0]?.children[0]).toMatchObject({ value: 'Feature' });
    expect(table.children[1]?.children[0]?.data?.hProperties).toMatchObject({ scope: 'row' });
    expect(table.children[1]?.children[1]?.data?.hProperties).not.toHaveProperty('data-column');
  });

  it('opts the embedded rate snapshot into the same reader treatment', () => {
    const tree = parser.parse('<BahRateTable base="Fort Bliss" year="2025" />');
    remarkArticleTables()(tree);
    const block = tree.children[0];
    if (block?.type !== 'mdxJsxFlowElement') throw new Error('Expected an embedded rate snapshot');
    expect(block.attributes).toContainEqual({ type: 'mdxJsxAttribute', name: 'readerLayout', value: null });
  });

  it('leaves custom comparisons under their existing component styles', () => {
    const raw = '<div data-pcs-benefits-comparison="">\n\n| A | B |\n| --- | --- |\n| One | Two |\n\n</div>';
    const tree = parser.parse(raw);
    const original = structuredClone(tree);
    remarkArticleTables()(tree);
    expect(tree).toEqual(original);
  });
});
