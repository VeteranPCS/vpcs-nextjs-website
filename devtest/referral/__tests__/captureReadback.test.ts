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

function contactRows() {
  const current = { conversionId: 'original-one', pageUrl: null, submittedAt: 20,
    values: pairs().reverse().map(pair => ({ ...pair, objectTypeId: '0-1' })) };
  const prior = { ...current, conversionId: 'previous', submittedAt: 9,
    values: current.values.map(item => item.name === 'synthetic_join' ? { ...item, value: '0'.repeat(32) } : item) };
  return { current, prior };
}

it('matches the complete Contact response while keeping trusted dispatch fields untyped', () => {
  const { current, prior } = contactRows();
  const input = { ...evidence(), results: [prior, current], submissionId: current.conversionId };
  expect(verifyCaptureReadback(input)).toStrictEqual(verified);
  expect(verifyCaptureReadback({ ...input, results: [current, prior] })).toStrictEqual(verified);
  for (const override of [
    { expected: current.values }, { source: 'browser' }, { coverage: 'partial' }, { submissionId: 'other' },
    { throughMs: 19 }, { fromMs: 21 }, { results: [{ ...prior, values: current.values }, current] },
    { results: [current, { ...prior, submittedAt: 10 }] }, { results: [current, { ...prior, conversionId: current.conversionId }] },
  ]) expect(verifyCaptureReadback({ ...input, ...override })).toStrictEqual(hold);
});

it('rejects mixing the null-page Contact and string-page legacy formats within or between rows', () => {
  const { current, prior } = contactRows();
  const legacy = { ...current, pageUrl: '', values: pairs() };
  const { pageUrl, ...noPage } = current;
  for (const results of [
    [noPage], [{ ...current, pageUrl: '' }], [{ ...legacy, pageUrl }], [prior, legacy],
    [{ ...legacy, submittedAt: 9, conversionId: 'previous', values: pairs().slice(0, 1) }, current],
    [{ ...current, extra: true }], [{ ...current, values: [...current.values.slice(1), pairs().at(-1)] }],
  ]) expect(verifyCaptureReadback({ ...evidence(), results })).toStrictEqual(hold);
});

it('requires every Contact row to include exactly twelve distinct, strictly typed fields', () => {
  const { current, prior } = contactRows();
  for (const row of [prior, current]) {
    const [first, ...rest] = row.values;
    if (!first) throw Error();
    const { name, value } = first;
    for (const values of [
      rest, [...row.values, first], [...rest, rest[0]], [...rest, { name, value }],
      [...rest, { ...first, name: 'unknown' }], [...rest, { ...first, value: null }],
      [...rest, { ...first, extra: 'unexpected' }], [...rest, { ...first, objectTypeId: '0-3' }],
      [...rest, { ...first, objectTypeId: 1 }], [...rest, { ...first, objectTypeId: null }],
    ]) {
      const changed = { ...row, values };
      const results = row === prior ? [changed, current] : [prior, changed];
      expect(verifyCaptureReadback({ ...evidence(), results })).toStrictEqual(hold);
    }
  }
});

it.each(Object.keys(fields))('holds a changed Contact value for %s', name => {
  const { current, prior } = contactRows();
  const answer = current.values.find(item => item.name === name);
  if (!answer) throw Error();
  answer.value = name === 'synthetic_join' ? '1'.repeat(32) : answer.value + ' ';
  expect(verifyCaptureReadback({ ...evidence(), results: [prior, current] })).toStrictEqual(hold);
});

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
