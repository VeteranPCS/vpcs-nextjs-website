import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyPortraitTransfers, type PortraitApproval, type PortraitTransfer } from '../portraitTransfer';

// Model a separate synthetic approval step. Only the designated manifest is pinned.
function pin(profiles: readonly PortraitApproval[], complete = true): [string, string] {
  const json = JSON.stringify({ complete, profiles });
  return [json, createHash('sha256').update(json).digest('hex')];
}

// Opaque synthetic payloads for byte comparison only. No image authorization or decoding.
function fixture() {
  const first = {
    contact: 'a', canonicalKey: 'key-a', sourceReference: 'source-a', allowSharedPortrait: false,
    portrait: { reference: 'file-a', sha256: '2837f3cb32d73c7af7179385f8b1ccc4e76da8f819e5204e71836f42466cf6d2' },
  };
  const second = {
    contact: 'b', canonicalKey: 'key-b', sourceReference: 'source-b', allowSharedPortrait: false,
    portrait: { reference: 'file-b', sha256: '97cf640b87dc8073fc9958e32b154b993e287f95e7ef5e13c9c9b0204b45b2f5' },
  };
  const approved: PortraitApproval = { profile: 'sample', targetVersion: 'v1', agents: [first, second] };
  const sources = new Map([
    ['source-a', Buffer.from('synthetic-source-one')],
    ['source-b', Buffer.from('synthetic-source-two')],
  ]);
  const a: PortraitTransfer = {
    profile: 'sample', targetVersion: 'v1', contact: 'a', role: 'agent', canonicalKey: 'key-a',
    sourceReference: 'source-a', transferred: Buffer.from('synthetic-source-one'),
    target: { reference: 'file-a', verified: true, bytes: Buffer.from('synthetic-source-one') },
  };
  const b: PortraitTransfer = {
    profile: 'sample', targetVersion: 'v1', contact: 'b', role: 'agent', canonicalKey: 'key-b',
    sourceReference: 'source-b', transferred: Buffer.from('synthetic-source-two'),
    target: { reference: 'file-b', verified: true, bytes: Buffer.from('synthetic-source-two') },
  };
  const verify = () => verifyPortraitTransfers(approved, sources, [b, a], ...pin([approved]));
  return { verify, first, second, a, b, approved, sources };
}

describe('verifyPortraitTransfers', () => {
  it('returns detached target bytes by approved reference regardless of observation order', () => {
    const { verify, a } = fixture();
    const result = verify();
    a.target.bytes.fill(0);
    expect(result).toEqual(new Map([
      ['file-a', Buffer.from('synthetic-source-one')],
      ['file-b', Buffer.from('synthetic-source-two')],
    ]));
  });

  it.each(['source', 'transfer', 'target', 'all'])('rejects drift at %s', stage => {
    const { verify, sources, a } = fixture();
    if (stage === 'source' || stage === 'all') sources.set('source-a', Buffer.from('changed'));
    if (stage === 'transfer' || stage === 'all') a.transferred = Buffer.from('changed');
    if (stage === 'target' || stage === 'all') a.target.bytes = Buffer.from('changed');
    expect(verify).toThrow(/byte mismatch/);
  });

  it.each([
    { profile: 'other' }, { targetVersion: 'old' }, { canonicalKey: 'key-b' },
    { role: 'author' }, { sourceReference: 'source-b' },
  ])('rejects a mismatched binding %j', change => {
    const { verify, a } = fixture();
    Object.assign(a, change);
    expect(verify).toThrow(/binding/);
  });

  it('requires complete unique observations and verified target references', () => {
    const { approved, sources, a, b, verify } = fixture();
    for (const rows of [[a], [a, a], [a, b, b]]) {
      expect(() => verifyPortraitTransfers(approved, sources, rows, ...pin([approved]))).toThrow(/inventory/);
    }
    a.target.verified = false;
    expect(verify).toThrow(/binding/);
  });

  it('requires every sharing approval and still forbids swapped or duplicate target references', () => {
    const { first, second, a, b, verify, sources } = fixture();
    sources.set('source-b', Buffer.from('synthetic-source-one'));
    second.portrait.sha256 = first.portrait.sha256;
    b.transferred = Buffer.from('synthetic-source-one');
    b.target.bytes = Buffer.from('synthetic-source-one');
    expect(verify).toThrow(/shared/);
    first.allowSharedPortrait = true;
    expect(verify).toThrow(/shared/);
    second.allowSharedPortrait = true;
    expect(verify().size).toBe(2);
    [a.target, b.target] = [b.target, a.target];
    expect(verify).toThrow(/binding/);
    a.target.reference = 'file-a';
    second.portrait.reference = 'file-a';
    expect(verify).toThrow(/binding/);
  });
  it('blocks both halves of a split transfer across profiles unless both approve sharing', () => {
    const { first, second, a, b } = fixture();
    b.profile = 'other';
    second.portrait.sha256 = first.portrait.sha256;
    b.transferred = Buffer.from('synthetic-source-one');
    b.target.bytes = Buffer.from('synthetic-source-one');
    const profiles = [
      { profile: 'sample', targetVersion: 'v1', agents: [first] },
      { profile: 'other', targetVersion: 'v1', agents: [second] },
    ] as const;

    const verifyPart = (index: 0 | 1) => {
      const row = index === 0 ? a : b;
      const sources = new Map([[row.sourceReference, Buffer.from('synthetic-source-one')]]);
      return verifyPortraitTransfers(profiles[index], sources, [row], ...pin(profiles));
    };
    expect(() => verifyPart(0)).toThrow(/shared/);
    expect(() => verifyPart(1)).toThrow(/shared/);
    first.allowSharedPortrait = true;
    expect(() => verifyPart(0)).toThrow(/shared/);
    second.allowSharedPortrait = true;
    expect(verifyPart(0).has('file-a')).toBe(true);
    expect(verifyPart(1).has('file-b')).toBe(true);
  });

  it('holds an isolated batch without the complete independently pinned eligible set', () => {
    const { first, approved, a } = fixture();
    const [json, digest] = pin([approved]);
    const batch = { ...approved, agents: [first] };
    const sources = new Map([['source-a', Buffer.from('synthetic-source-one')]]);
    const verify = (body: string, hash: string) => verifyPortraitTransfers(batch, sources, [a], body, hash);
    expect(verify(json, digest).size).toBe(1);
    expect(() => verify('', digest)).toThrow(/manifest/);
    expect(() => verify(json, '')).toThrow(/manifest/);
    expect(() => verify(pin([batch])[0], digest)).toThrow(/manifest/);
    expect(() => verify(...pin([approved], false))).toThrow(/Incomplete/);
    expect(() => verify(...pin([{ ...approved, targetVersion: 'old' }]))).toThrow(/version/);
    first.allowSharedPortrait = true;
    expect(() => verify(json, digest)).toThrow(/binding/);
  });

  it('checks photo references and duplicate bindings outside the requested batch', () => {
    const { first, second, approved, a } = fixture();
    const batch = { ...approved, agents: [first] };
    const sources = new Map([['source-a', Buffer.from('synthetic-source-one')]]);
    const verify = () => verifyPortraitTransfers(batch, sources, [a], ...pin([approved]));
    second.sourceReference = first.sourceReference;
    expect(verify).toThrow(/binding/);
    second.sourceReference = 'source-b';
    second.portrait.reference = first.portrait.reference;
    expect(verify).toThrow(/binding/);
  });
});
