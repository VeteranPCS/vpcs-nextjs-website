// Offline only. Print three filter edits for the existing GTM trigger.
// The website validates article / destination pairs before emitting a message.
import assert from 'node:assert/strict';
import markets from '../../lib/blog/referral-markets.json' with { type: 'json' };
import routes from '../../content/_registry/journey-paths.json' with { type: 'json' };

const states = Object.keys(markets).sort();
const slugs = Object.values(markets).flat().sort();
assert.deepEqual(states, ['alabama', 'florida', 'georgia', 'indiana', 'louisiana', 'nebraska']);
assert.equal(slugs.length, 60);
assert.equal(new Set(slugs).size, slugs.length);
for (const slug of slugs) assert.match(slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);

const directories = [...states, 'contact-agent', 'contact-lender'];
const paths = [...directories.map(s => '/' + s), ...slugs.map(s => '/blog/' + s)];
for (const path of paths) assert.ok(routes.includes(path), 'Unregistered path ' + path);

function filter(key, pattern, allowed, candidates) {
  const regex = new RegExp(pattern);
  for (const value of [...allowed, ...candidates, '', 'other', '/contact']) {
    assert.equal(regex.test(value), allowed.includes(value), value);
    for (const bad of [value + '?id=1', value + '#agents', value + '/', 'x' + value]) {
      assert.equal(regex.test(bad), false, bad);
    }
  }
  return { variable: 'Maxwell - ' + key, operator: 'matches RegEx (case-sensitive)', pattern };
}

const articles = '(' + slugs.join('|') + ')';
const filters = [
  filter('source_page_path', '^/(blog/' + articles + '|' + directories.join('|') + ')$', paths, routes),
  filter('state_slug', '^(' + states.join('|') + ')$', states, routes.map(p => p.slice(1))),
  filter('blog_slug', '^' + articles + '$', slugs, routes.filter(p => p.startsWith('/blog/')).map(p => p.slice(6))),
];
console.log(JSON.stringify({
  instruction: 'Edit only these existing filters in GTM-TNWKSN77 trigger 108 (Maxwell - Referral actions). Keep all other conditions, tags, variables and consent settings unchanged.',
  filters,
}, null, 2));
