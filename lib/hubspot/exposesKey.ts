// Match literal inventory identifiers, including punctuation within a key, without
// treating a short key inside a longer word or number as a disclosure.
export function exposesKey(value: string, privateKeys: Set<string>) {
  const lower = value.toLowerCase();
  for (const key of privateKeys) {
    if (!key) continue;
    for (let start = lower.indexOf(key); start !== -1; start = lower.indexOf(key, start + 1)) {
      const before = lower.charAt(start - 1);
      const after = lower.charAt(start + key.length);
      if (!/[\p{L}\p{N}]/u.test(before) && !/[\p{L}\p{N}]/u.test(after)) return true;
    }
  }
  return false;
}
