import { expect, it } from 'vitest';
import { classifyAgentRevision } from '../agentRevision';

function observation(counterMs = 1685, revisionMs = 1716) {
  return {
    selectionRevision: false, priorRevision: true, closed: true, typed: true,
    revisions: { agent: {
      priorFound: true, revisionMs, businessEdits: 0, missingHistories: 0,
      clocks: [['CALCULATED', revisionMs, false, true]],
      counter: { plusOne: true, events: [['CALCULATED', counterMs, false]] },
    } },
  };
}

it.each([[1685, 1716], [1337, 1363], [1, 2], [2000, 2050]])(
  'only proposes independent review at counter %i and clock %i ms', (counter, clock) => {
    const input = observation(counter, clock);
    expect(classifyAgentRevision(input)).toBe('candidate-for-independent-review');
    expect(input).toStrictEqual(observation(counter, clock));
  });

it.each([[-1, 0], [0, 0], [0, 1], [1, 1], [2000, 2000], [2001, 2002], [1, 0], [50, 101], [1.5, 2], [1, 2.5], [NaN, 2], [1, Infinity]])(
  'holds outside the millisecond constraints (%s, %s)', (counter, clock) => {
    expect(classifyAgentRevision(observation(counter, clock))).toBe('hold');
  });

it.each(['selectionRevision', 'priorRevision', 'closed', 'typed'] as const)(
  'requires the exact %s evidence', key => {
    const input = observation();
    input[key] = !input[key];
    expect(classifyAgentRevision(input)).toBe('hold');
  });

it.each(['area', 'assignment', 'other'])('holds any additional %s change', key => {
  const input = observation();
  Object.assign(input.revisions, { [key]: {} });
  expect(classifyAgentRevision(input)).toBe('hold');
});

it.each(['prior', 'business', 'missing history', 'counter delta', 'clock source', 'clock actor', 'clock mismatch',
  'clock revision', 'counter source', 'counter actor', 'duplicate clock', 'duplicate counter', 'missing clock',
  'missing counter', 'extra clock field', 'unexpected field', 'accessor'])('holds for %s', defect => {
  const input = observation();
  const agent = input.revisions.agent;
  const { clocks, counter } = agent;
  const { events } = counter;
  if (defect === 'prior') agent.priorFound = false;
  if (defect === 'business') agent.businessEdits = 1;
  if (defect === 'missing history') agent.missingHistories = 1;
  if (defect === 'counter delta') counter.plusOne = false;
  if (defect === 'clock source') clocks[0]![0] = 'INTERNAL';
  if (defect === 'clock actor') clocks[0]![2] = true;
  if (defect === 'clock mismatch') clocks[0]![3] = false;
  if (defect === 'clock revision') agent.revisionMs++;
  if (defect === 'counter source') events[0]![0] = 'FORM';
  if (defect === 'counter actor') events[0]![2] = true;
  if (defect === 'duplicate clock') clocks.push(clocks[0]!);
  if (defect === 'duplicate counter') events.push(events[0]!);
  if (defect === 'missing clock') clocks.pop();
  if (defect === 'missing counter') events.pop();
  if (defect === 'extra clock field') clocks[0]!.push(false);
  if (defect === 'unexpected field') Object.defineProperty(events, 'other', { value: true });
  if (defect === 'accessor') Object.defineProperty(agent, 'revisionMs', { get: () => 1716 });
  expect(classifyAgentRevision(input)).toBe('hold');
});

it('holds for absent or incomplete evidence', () => {
  for (const value of [undefined, null, true, {}, { revisions: {} }, { revisions: { agent: null } }]) {
    expect(classifyAgentRevision(value)).toBe('hold');
  }
});
