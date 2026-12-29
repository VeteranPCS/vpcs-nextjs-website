// One short-lived test process per reservation. The parent supplies a private working directory.
import { linkSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

if (!process.send || !basename(process.cwd()).startsWith('agent-claim-test-') ||
    (statSync('.').mode & 0o777) !== 0o700) throw new Error('Expected private test directory');

process.once('message', ({ requestId, claim, loseAck }) => {
    if (!/^sample-[a-z]+$/.test(requestId)) throw new Error('Expected a synthetic request');
    const row = requestId + '.json';
    const staged = 'stage-' + process.pid;
    writeFileSync(staged, JSON.stringify({ requestId, claim }), { flag: 'wx', mode: 0o600, flush: true });
    process.once('message', signal => {
        if (signal !== 'publish') throw new Error('Unexpected test signal');
        let created = false;
        try {
            // Publish a complete file atomically. An existing request is never replaced.
            linkSync(staged, row);
            created = true;
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
        } finally {
            unlinkSync(staged);
        }

        // Crash after publication without sending the outcome.
        if (created && loseAck) process.exit(73);
        const result = created
            ? { status: 'created', ...JSON.parse(readFileSync(row, 'utf8')) }
            : { status: 'exists' };
        process.send(result, () => process.disconnect());
    });
    process.send('ready');
});
