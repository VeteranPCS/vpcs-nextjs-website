// Read-only comparison of the reviewed Dev Test observer's sanitized output.
// All times are millisecond offsets from Deal creation. The observer establishes
// the prior revision, complete histories and +1 delta independently.
function field(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

// Require the exact record and tuple shapes, including absent Area and Assignment
// changes. Do not execute accessors or silently discard extra evidence.
function exact(value: unknown, pattern: unknown): boolean {
  if (!pattern || typeof pattern !== 'object') return Object.is(value, pattern);
  if (!value || typeof value !== 'object' || Array.isArray(value) !== Array.isArray(pattern) ||
      Object.getPrototypeOf(value) !== Object.getPrototypeOf(pattern)) return false;
  const keys = Object.keys(pattern);
  return Reflect.ownKeys(value).length === keys.length + (Array.isArray(pattern) ? 1 : 0) &&
    (!Array.isArray(pattern) || field(value, 'length') === pattern.length) &&
    keys.every(key => Object.prototype.propertyIsEnumerable.call(value, key) && exact(field(value, key), field(pattern, key)));
}

export function classifyAgentRevision(observation: unknown): 'candidate-for-independent-review' | 'hold' {
  try {
    const agent = field(field(observation, 'revisions'), 'agent');
    const counterMs = field(field(field(field(agent, 'counter'), 'events'), '0'), '1');
    const revisionMs = field(agent, 'revisionMs');
    if (typeof counterMs !== 'number' || !Number.isSafeInteger(counterMs) || counterMs <= 0 || counterMs > 2000 ||
        typeof revisionMs !== 'number' || !Number.isSafeInteger(revisionMs) ||
        revisionMs <= counterMs || revisionMs - counterMs > 50) return 'hold';
    const matches = exact(observation, {
      selectionRevision: false, priorRevision: true, closed: true, typed: true,
      revisions: {
        agent: {
          priorFound: true, revisionMs, businessEdits: 0, missingHistories: 0,
          clocks: [['CALCULATED', revisionMs, false, true]],
          counter: { plusOne: true, events: [['CALCULATED', counterMs, false]] },
        },
      },
    });
    return matches ? 'candidate-for-independent-review' : 'hold';
  } catch {
    return 'hold';
  }
}
