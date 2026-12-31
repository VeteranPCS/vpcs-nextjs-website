import { expect, it, vi } from 'vitest';
import { verifyCaptureReadback } from '../captureReadback';

vi.mock('server-only', () => ({}));

const fields = {
  firstname: 'Alex', lastname: 'Example', email: 'alex@example.test', mobilephone: '+12025550101',
  vpcs_current_base: 'North / A', vpcs_destination_state: 'co', vpcs_destination_base: 'Base B',
  vpcs_customer_intake_bucket: 'chose_an_agent', vpcs_how_heard: 'Other',
  vpcs_how_heard_details: 'Synthetic selection', vpcs_additional_comments: 'One & two',
  synthetic_join: 'abcdef0123456789abcdef0123456789',
};
const pairs = () => Object.entries(fields).map(([name, value]) => ({ name, value }));
function evidence() {
  const row = { conversionId: 'original-one', pageUrl: '', submittedAt: 20, values: pairs().reverse() };
  return { source: 'independent-server', coverage: 'complete', expected: pairs(),
    fromMs: 10, throughMs: 30, results: [row] };
}
const verified = { status: 'verified', conversionId: 'original-one' };
const hold = { status: 'hold' };

it.each([10, 20, 30])('matches all twelve answers in any provider order at %i without leaking values', submittedAt => {
  const input = evidence();
  const [original] = input.results;
  if (!original) throw Error();
  original.submittedAt = submittedAt;
  const before = structuredClone(input);
  expect(verifyCaptureReadback(input)).toStrictEqual(verified);
  expect(verifyCaptureReadback({ ...input, submissionId: 'original-one' })).toStrictEqual(verified);
  expect(input).toEqual(before);
});

it.each(Object.keys(fields))('holds a changed original %s', name => {
  const input = evidence();
  const answer = input.results[0]?.values.find(field => field.name === name);
  if (!answer) throw Error();
  answer.value += ' ';
  expect(verifyCaptureReadback(input)).toStrictEqual(hold);
});

it('requires complete independent evidence and valid time and transport correlation', () => {
  const input = evidence();
  for (const override of [
    { source: 'browser' }, { coverage: 'partial' }, { results: [] }, { fromMs: 21 },
    { throughMs: 19 }, { throughMs: 9 }, { fromMs: 9.5 }, { submissionId: 'other' },
    { submissionId: '' }, { submissionId: null }, { expected: input.expected.slice(1) },
  ]) expect(verifyCaptureReadback({ ...input, ...override })).toStrictEqual(hold);
});

it('refuses duplicated or replaced names, extra fields and untrusted marker shapes even if both sides agree', () => {
  const input = evidence();
  const [row] = input.results;
  if (!row) throw Error();
  for (const values of [
    [...pairs(), { name: 'email', value: fields.email }],
    [...pairs().slice(1), { name: 'email', value: fields.email }],
    [...pairs().slice(1), { name: 'submission_attempt_id', value: 'other' }],
    pairs().map(field => field.name === 'synthetic_join' ? { ...field, value: 'bad' } : field),
  ]) {
    const results = [{ ...row, values }];
    expect(verifyCaptureReadback({ ...input, results })).toStrictEqual(hold);
    expect(verifyCaptureReadback({ ...input, results, expected: values })).toStrictEqual(hold);
  }
  expect(verifyCaptureReadback({ ...input, results: [{ ...row, conversionId: fields.synthetic_join }] })).toEqual(hold);
});

it('examines the full array, rejecting stale reuse, repeated keys and every other fresh or later row', () => {
  const input = evidence();
  const [row] = input.results;
  if (!row) throw Error();
  const earlier = { ...row, conversionId: 'previous', submittedAt: 9,
    values: [{ name: 'synthetic_join', value: '0'.repeat(32) }] };
  expect(verifyCaptureReadback({ ...input, results: [earlier, row] })).toStrictEqual(verified);
  for (const other of [row, { ...row, conversionId: 'other' }, { ...earlier, values: pairs() },
    { ...earlier, conversionId: row.conversionId }, { ...earlier, submittedAt: 20 },
    { ...earlier, submittedAt: 31 }]) {
    for (const results of [[row, other], [other, row]]) {
      expect(verifyCaptureReadback({ ...input, results, submissionId: 'original-one' })).toStrictEqual(hold);
    }
  }
});
