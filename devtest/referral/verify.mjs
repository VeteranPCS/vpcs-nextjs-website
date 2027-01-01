// Offline, disposable verification only. Never read the site's routing file or app tree.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const project = mkdtempSync(join(here, '.verify-'));
const write = (file, data) => {
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), data, { flag: 'wx' });
};
const read = file => readFileSync(join(here, file), 'utf8');
const run = (entry, args) => execFileSync(process.execPath, [join(root, 'node_modules', entry), ...args], {
  cwd: project, stdio: 'inherit',
  env: {
    PATH: process.env.PATH, HOME: project, TMPDIR: project, CI: '1', NEXT_TELEMETRY_DISABLED: '1',
    NEXT_DISABLE_SWC_WASM: '1', npm_config_offline: 'true', E2E_LEAD_DRY_RUN: '1',
    NODE_OPTIONS: '--require="' + join(root, 'scripts/lib/mock-network-preload.cjs') + '"',
  },
});

try {
  const routes = ['/contact-agent/page', '/colorado/page', '/directory/reviewed-portrait.webp/route',
    '/api/v1/hubspot/agent-reservations/route', '/api/v1/hubspot/agent-confirmations/route',
    '/api/v1/hubspot/agent-presentations/route', '/api/v1/hubspot/agent-status/route'];
  // Resolve only the staged Dev Test app. In particular, never fall back to root/app.
  const entries = ['proxy.ts', 'app/layout.tsx', ...routes.map(route =>
    'app' + route + (route.endsWith('/page') ? '.tsx' : '.ts'))];
  const local = new Set([...entries, 'assembly.ts', 'referral.tsx', 'posts.ts',
    'websiteAssembly.ts', 'websiteStatus.ts', 'websiteObservation.ts', 'WebsiteBoulderPage.tsx', 'WebsiteBoulder.tsx', 'WebsiteReceipt.tsx',
    'captureRoute.ts', 'captureReadback.ts', 'boulderCaptureServer.ts', 'compareOperatorReview.ts',
    'reviewReceiver.ts']);
  const files = new Set([...entries, 'websiteObservation.ts']);
  const shared = /^(lib\/(hubspot\/[\w-]+\.tsx?|leads\/(captcha-types|contact-selection)\.ts|states\.ts|validation\/contactForms\.ts)|components\/ContactAgents\/(ProtectedAgentSelection|ColoradoReview|ColoradoIntakePreview|AreaIntroduction|AreaCardChooser|OperatorAreaSelection|SelectedAgentCapture)\.tsx|constants\/usStates\.ts)$/;
  const routing = 'config/routing/customer-admins.json';
  const states = 'content/_data/us-states.json';
  const packages = new Set(['server-only', 'node:crypto', 'node:util', 'zod', 'yup', 'react', 'next/server', 'next/headers']);
  write('next.config.mjs', read('next.config.mjs'));
  write('WebsiteBoulder.module.css', read('WebsiteBoulder.module.css'));
  const logo = 'public/icon/VeteranPCSlogo.svg';
  write(logo, readFileSync(join(root, logo)));
  for (const file of files) {
    const source = local.has(file) ? read(file) : readFileSync(join(root, file), 'utf8');
    write(file, source);
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (packages.has(fileName)) continue;
      const base = fileName.startsWith('@/') ? fileName.slice(2) : join(dirname(file), fileName);
      if (base === routing || base === states) continue;
      if (['WebsiteBoulder.tsx', 'WebsiteReceipt.tsx'].includes(file) && base === 'WebsiteBoulder.module.css') continue;
      const dependency = ['.ts', '.tsx'].map(ext => base + ext).find(path =>
        local.has(path) || (shared.test(path) && existsSync(join(root, path))));
      if (!dependency) throw new Error('Unexpected dependency in ' + file + ': ' + fileName);
      files.add(dependency);
    }
  }
  write(states, readFileSync(join(root, states)));
  // Only the Colorado stand-in region named by checks/reviewFixture.ts.
  write(routing, JSON.stringify({ defaultAdmin: 'synthetic', territories: { BETH: ['CO'] } }));
  write('package.json', JSON.stringify({ name: 'isolated-referral-check', private: true }));
  write('tsconfig.json', JSON.stringify({ compilerOptions: {
    strict: true, noUncheckedIndexedAccess: true, skipLibCheck: true, noEmit: true, esModuleInterop: true,
    target: 'ES2017', lib: ['dom', 'dom.iterable', 'esnext'], module: 'esnext', moduleResolution: 'bundler',
    resolveJsonModule: true, isolatedModules: true, jsx: 'react-jsx', paths: { '@/*': ['./*'] },
  } }));
  run('next/dist/bin/next', ['build', '--webpack']);
  const manifest = JSON.parse(readFileSync(join(project, '.next/server/app-paths-manifest.json'), 'utf8'));
  for (const route of routes) {
    if (!Object.hasOwn(manifest, route)) throw new Error('Missing route ' + route);
  }
  // Vite places its compiled config in the nearest node_modules. Keep it inside
  // the disposable project even when the dependency installation is read-only.
  mkdirSync(join(project, 'node_modules'), { recursive: true });
  write('vitest.config.mjs', 'export default { envDir:false, resolve:{alias:{"@":process.cwd()}} };');
  const tests = ['checks/posts.spec.ts', '__tests__/referral.test.tsx', '__tests__/captureRoute.test.ts',
    '__tests__/websiteStatus.test.ts', '__tests__/websiteObservation.test.ts', '__tests__/WebsiteBoulder.test.tsx', '__tests__/WebsiteBoulderPage.test.tsx', '__tests__/WebsiteReceipt.test.tsx'];
  for (const file of [...tests, 'checks/reviewFixture.ts']) write(file, read(file));
  write('checks/website.spec.ts', `
    import { expect, it, vi } from 'vitest';
    import { POST } from '../app/api/v1/hubspot/agent-presentations/route';
    import { GET } from '../app/api/v1/hubspot/agent-status/route';
    import { websiteRoutes } from '../websiteAssembly';
    vi.mock('server-only', () => ({}));
    it('keeps both website routes closed until the protected assembler supplies authority', async () => {
      expect(POST).toBe(websiteRoutes.capture);
      expect(GET).toBe(websiteRoutes.status);
      const base = 'https://example.invalid/api/v1/hubspot/';
      const capture = await POST(new Request(base + 'agent-presentations', { method:'POST' }));
      const status = await GET(new Request(base + 'agent-status'));
      expect(capture.status).toBe(409);
      expect(await capture.json()).toEqual({ capture: 'hold' });
      expect(status.status).toBe(409);
      expect(await status.json()).toEqual({ status: 'hold' });
    });
  `);
  run('vitest/vitest.mjs', ['run', '--no-cache', '--maxWorkers=1', ...tests, 'checks/website.spec.ts']);
} finally {
  rmSync(project, { recursive: true, force: true });
}
