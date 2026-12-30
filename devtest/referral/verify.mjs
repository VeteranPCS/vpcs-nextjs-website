// Offline, disposable verification only. Never read the site's routing file or app tree.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const revision = '8f93bb005a6a3150b6e628e0a0da3181464af738';
const project = mkdtempSync(join(here, '.verify-'));
const write = (file, data) => {
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), data, { flag: 'wx' });
};
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const pinned = file => git('show', revision + ':' + file);
const read = file => readFileSync(join(here, file), 'utf8');
const run = (entry, args) => execFileSync(process.execPath, [join(root, 'node_modules', entry), ...args], {
  cwd: project, stdio: 'inherit',
  env: {
    PATH: process.env.PATH, HOME: project, TMPDIR: project, CI: '1', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DISABLE_SWC_WASM: '1', npm_config_offline: 'true',
    NODE_OPTIONS: '--require="' + join(root, 'scripts/lib/mock-network-preload.cjs') + '"',
  },
});

try {
  const local = ['next.config.mjs', 'assembly.ts', 'referral.tsx', 'proxy.ts', 'posts.ts', 'app/layout.tsx',
    'app/contact-agent/page.tsx', 'app/directory/reviewed-portrait.webp/route.ts',
    'app/api/v1/hubspot/agent-reservations/route.ts', 'app/api/v1/hubspot/agent-confirmations/route.ts'];
  for (const file of local) write(file, read(file));
  const files = new Set(['lib/hubspot/devTestReferralRoutes.ts', 'components/ContactAgents/ProtectedAgentSelection.tsx']);
  const tracked = new Set(git('ls-tree', '-r', '--name-only', revision, 'lib', 'components/ContactAgents', 'constants').split('\n'));
  const routing = 'config/routing/customer-admins.json';
  const states = 'content/_data/us-states.json';
  const packages = new Set(['server-only', 'node:crypto', 'node:util', 'zod', 'yup', 'react']);
  for (const file of files) {
    const source = pinned(file);
    write(file, source);
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (packages.has(fileName)) continue;
      const base = fileName.startsWith('@/') ? fileName.slice(2) : join(dirname(file), fileName);
      if (base === routing || base === states) continue;
      const dependency = ['.ts', '.tsx'].map(ext => base + ext).find(path => tracked.has(path));
      if (!dependency || !/^(lib\/(hubspot\/|leads\/(captcha-types|contact-selection)\.ts$|states\.ts$|validation\/contactForms\.ts$)|components\/ContactAgents\/|constants\/usStates\.ts$)/.test(dependency))
        throw new Error('Unexpected dependency in ' + file);
      files.add(dependency);
    }
  }
  write(states, pinned(states));
  write(routing, JSON.stringify({ defaultAdmin: 'synthetic', territories: { synthetic: ['CO'] } }));
  write('package.json', JSON.stringify({ name: 'isolated-referral-check', private: true }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: {
    strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true, noEmit: true, esModuleInterop: true,
    target: 'ES2017', lib: ['dom', 'dom.iterable', 'esnext'], module: 'esnext', moduleResolution: 'bundler',
    resolveJsonModule: true, isolatedModules: true, jsx: 'react-jsx', paths: { '@/*': ['./*'] },
  } }));
  run('next/dist/bin/next', ['build', '--webpack']);
  const manifest = JSON.parse(readFileSync(join(project, '.next/server/app-paths-manifest.json'), 'utf8'));
  for (const route of ['/contact-agent/page', '/directory/reviewed-portrait.webp/route',
    '/api/v1/hubspot/agent-reservations/route', '/api/v1/hubspot/agent-confirmations/route']) {
    if (!Object.hasOwn(manifest, route)) throw new Error('Missing route ' + route);
  }
  write('vitest.config.mjs', 'export default { envDir:false, resolve:{alias:{"@":process.cwd()}} };');
  write('checks/posts.spec.ts', read('checks/posts.spec.ts'));
  write('__tests__/referral.test.tsx', read('__tests__/referral.test.tsx'));
  run('vitest/vitest.mjs', ['run', '--no-cache', '--maxWorkers=1', 'checks/posts.spec.ts', '__tests__/referral.test.tsx']);
} finally {
  rmSync(project, { recursive: true, force: true });
}
