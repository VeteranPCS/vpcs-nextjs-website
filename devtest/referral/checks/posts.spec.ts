import { expect, it, vi } from 'vitest';
import { POST as reserve } from '../app/api/v1/hubspot/agent-reservations/route';
import { POST as confirm } from '../app/api/v1/hubspot/agent-confirmations/route';
import { posts } from '../posts';

vi.mock('server-only', () => ({}));

it('maps each path directly to the reviewed handler and holds both without server authority', async () => {
  expect(reserve).toBe(posts.reserve);
  expect(confirm).toBe(posts.confirm);
  const origin = 'https://example.invalid';
  for (const [path, handler, body] of [
    ['agent-reservations', reserve, [['email', 'sample@example.invalid']]],
    ['agent-confirmations', confirm, { requestRef: 'a'.repeat(32) }],
  ] as const) {
    const response = await handler(new Request(origin + '/api/v1/hubspot/' + path, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'hold' });
  }
});
