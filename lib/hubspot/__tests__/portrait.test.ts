import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { inspectPortrait } from '../portrait';

// Synthetic 1x1 rasters. No file paths or external assets.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const jpeg = Buffer.from(
  'ffd8ffdb004300' + '01'.repeat(64) + 'ffc0000b080001000101011100' +
  'ffc400260001' + '00'.repeat(16) + '1001' + '00'.repeat(16) + 'ffda0008010100003f003fffd9',
  'hex',
);
const webp = Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64');
const animated = Buffer.from(
  'UklGRoAAAABXRUJQVlA4WAoAAAACAAAAAAAAAAAAQU5JTQYAAAAAAAAAAABBTk1GJgAAAAAAAAAAAAAAAAAAAAAAAAJWUDhM' +
  'DQAAAC8AAAAQBxAREYiI/gcAQU5NRiYAAAAAAAAAAAAAAAAAAAAAAAACVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==',
  'base64',
);

function digest(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

describe('inspectPortrait', () => {
  it.each([
    [png, 'png', '.png'],
    [jpeg, 'jpeg', '.jpg'],
    [webp, 'webp', '.webp'],
  ] as const)('reports actual format and rejects a missing final byte (%#)', async (bytes, format, ext) => {
    await expect(inspectPortrait(bytes, digest(bytes))).resolves.toStrictEqual({
      format, suggestedExtension: ext, width: 1, height: 1,
    });
    const short = bytes.subarray(0, -1);
    await expect(inspectPortrait(short, digest(short))).rejects.toThrow();
  });

  it('checks the approved digest and keeps the checked snapshot during decode', async () => {
    await expect(inspectPortrait(png, digest(webp))).rejects.toThrow(/digest/);
    const copy = Buffer.from(png);
    const pending = inspectPortrait(copy, digest(png));
    copy.fill(0);
    await expect(pending).resolves.toMatchObject({ format: 'png' });
  });

  it('rejects non-buffer inputs, empty and oversized buffers before hashing', async () => {
    for (const value of ['sample.png', new Uint8Array(png), Buffer.alloc(0), Buffer.alloc(10 * 1024 * 1024 + 1)]) {
      await expect(inspectPortrait(value as Buffer, '')).rejects.toThrow(/buffer/);
    }
  });

  it('rejects unsupported content, animation and malformed data with matching digests', async () => {
    const corrupt = Buffer.from(png);
    corrupt.fill(0, 41, 52); // Destroy IDAT while retaining the header and end marker.
    const animationControl = Buffer.from('000000086163544c0000000200000000f38d9370', 'hex');
    const apng = Buffer.concat([png.subarray(0, 33), animationControl, png.subarray(33)]);
    await expect(inspectPortrait(animated, digest(animated))).rejects.toThrow(/single image/);
    await expect(inspectPortrait(apng, digest(apng))).rejects.toThrow(/Animated/);
    for (const bytes of [Buffer.from('<svg/>'), Buffer.from('not a portrait'), corrupt]) {
      await expect(inspectPortrait(bytes, digest(bytes))).rejects.toThrow();
    }
  });

  it.each([[8193, 1], [4096, 4096]])('rejects unsafe dimensions %ix%i', async (width, height) => {
    const bytes = Buffer.from(jpeg);
    const start = bytes.indexOf(Buffer.from('ffc0', 'hex'));
    bytes.writeUInt16BE(height, start + 5);
    bytes.writeUInt16BE(width, start + 7);
    await expect(inspectPortrait(bytes, digest(bytes))).rejects.toThrow(/dimensions|pixel limit/i);
  });
});
