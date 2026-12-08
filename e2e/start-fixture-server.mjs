import { runNext } from '../scripts/next-with-salesforce.mjs';
import { loopbackHosts } from '../scripts/lib/next-environment.mjs';

const origin = new URL(process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3100');
if (origin.protocol !== 'http:' || !loopbackHosts.has(origin.hostname) || origin.href !== `${origin.origin}/`) {
    throw new Error('Fixture server requires a loopback HTTP origin.');
}

const productionBuild = process.env.E2E_PRODUCTION_BUILD === '1';
if (productionBuild) {
    const buildStatus = await runNext('build', 'mock', [], { fixture: true });
    if (buildStatus !== 0) process.exit(buildStatus);
}
process.exitCode = await runNext(productionBuild ? 'start' : 'dev', 'mock', [
    '--hostname', origin.hostname, '--port', origin.port || '80',
], { fixture: true });
