import type { Root, RootContent } from 'mdast';

// Build visible mobile labels from the actual column headers, not a second
// table or CSS-generated strings. Preserve emphasis and links in the cells.
function text(node: RootContent): string {
  if (node.type === 'text' || node.type === 'inlineCode') return node.value;
  if ('children' in node) return node.children.map(text).join('');
  return '';
}

export function remarkArticleTables() {
  return (tree: Root) => {
    let heading = '';
    // Custom MDX owns its markup. Ask the rate snapshot to use the same
    // accessible comparison frame only when this reader plugin is active.
    for (const block of tree.children) {
      if (block.type === 'heading') heading = text(block).trim();
      if (block.type === 'mdxJsxFlowElement' && block.name === 'BahRateTable') {
        block.attributes.push({ type: 'mdxJsxAttribute', name: 'readerLayout', value: null });
      }
      if (block.type !== 'table') continue;
      const headers = block.children[0]?.children;
      if (!headers?.length) continue;
      // Empty corner cells occur in side-by-side comparison tables.
      const labels = headers.map((cell, column) => {
        const label = text(cell).trim();
        if (label || cell.children.length) return label;
        const fallback = column === 0 ? 'Feature' : `Column ${column + 1}`;
        cell.children.push({ type: 'text', value: fallback });
        return fallback;
      });
      // Preserve side-by-side comparisons of amounts. Short descriptive
      // records, such as towns and routes, can be read one row at a time.
      const rates = block.children.slice(1).some(row =>
        row.children.filter(cell => /^[$£€]?[0-9][0-9,.]*%?(?:$|\s+\/)/.test(text(cell).trim())).length >= 2,
      );
      const records = labels.length <= 4 && !rates && labels.every(Boolean)
        && block.children.every(row => row.children.length === labels.length);
      block.data = {
        ...block.data,
        hProperties: {
          ...block.data?.hProperties,
          'data-comparison': records ? 'records' : 'grid',
          'aria-label': heading || labels.filter(Boolean).join(', ') || 'Comparison',
          role: 'table',
        },
      };
      block.children.forEach((row, rowIndex) => {
        row.data = { ...row.data, hProperties: { ...row.data?.hProperties, role: 'row' } };
        row.children.forEach((cell, column) => {
          const header = rowIndex === 0;
          const rowLabel = !header && column === 0 && (records || rates);
          cell.data = {
            ...cell.data,
            ...(rowLabel && { hName: 'th' }),
            hProperties: {
              ...cell.data?.hProperties,
              ...(header || rowLabel ? { scope: header ? 'col' : 'row' } : {}),
              role: header ? 'columnheader' : rowLabel ? 'rowheader' : 'cell',
              ...(!header && records && { 'data-column': labels[column] }),
            },
          };
        });
      });
    }
  };
}
