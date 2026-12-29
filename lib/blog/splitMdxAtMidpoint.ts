import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';

const parser = createProcessor({ remarkPlugins: [remarkGfm] });
/** Insert only between complete top-level MDX nodes, preserving the source byte for byte. */
export function splitMdxAtMidpoint(body: string, keepTableContext = true): { first: string; second: string } {
  if (body.trim().length < 800) return { first: body, second: '' };
  try {
    const tree = parser.parse(body);
    // Imports, exports and reference definitions have document-wide scope. Keep
    // those documents intact rather than compiling fragments with missing scope.
    if (tree.children.some(node => node.type === 'mdxjsEsm' || node.type === 'definition')) return { first: body, second: '' };
    const candidates = tree.children.slice(0, -1)
      .map((node, index) => ({ node, index, offset: node.position?.end.offset ?? 0 }))
      .filter(({ node, offset }) => node.type !== 'heading' && offset > body.length * .25 && offset < body.length * .75);
    const closest = candidates.sort((a, b) => Math.abs(a.offset - body.length / 2) - Math.abs(b.offset - body.length / 2))[0];
    if (!closest) return { first: body, second: '' };
    let index = closest.index;
    // A promo at the end of a lead-in or worksheet belongs after the
    // comparison section, including its examples, sources and caveats.
    const comparison = (node?: typeof closest.node) => node?.type === 'table'
      || (node?.type === 'mdxJsxFlowElement' && node.name === 'BahRateTable');
    if (keepTableContext && (comparison(closest.node) || comparison(tree.children[index + 1]))) {
      while (index + 1 < tree.children.length && tree.children[index + 1]?.type !== 'heading') index += 1;
    }
    const boundary = tree.children[index]?.position?.end.offset;
    if (boundary === undefined || index === tree.children.length - 1) return { first: body, second: '' };
    return { first: body.slice(0, boundary), second: body.slice(boundary) };
  } catch {
    // The renderer owns syntax diagnostics; never make invalid MDX worse by
    // guessing where to split an unparseable document.
    return { first: body, second: '' };
  }
}
