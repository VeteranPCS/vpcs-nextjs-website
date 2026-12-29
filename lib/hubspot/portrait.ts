import { createHash } from 'node:crypto';
import sharp from 'sharp';

const maxBytes = 10 * 1024 * 1024;
const maxPixels = 16_000_000;
const maxSide = 8192;
const extensions = { jpeg: '.jpg', png: '.png', webp: '.webp' } as const;

export type PortraitInspection = {
  format: keyof typeof extensions;
  suggestedExtension: typeof extensions[keyof typeof extensions];
  width: number;
  height: number;
};

// Reject other loaders before invoking Sharp. Some decoders tolerate missing end markers.
function inspectContainer(bytes: Buffer): PortraitInspection['format'] {
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) &&
      bytes.subarray(-2).equals(Buffer.from('ffd9', 'hex'))) return 'jpeg';

  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'
      && bytes.readUInt32LE(4) === bytes.length - 8) return 'webp';

  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    // Sharp can expose only the first frame of an animated PNG.
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const length = bytes.readUInt32BE(offset);
      const type = bytes.toString('latin1', offset + 4, offset + 8);
      if (type === 'acTL') throw new Error('Animated portrait');
      if (type === 'IEND') {
        if (length === 0 && offset + 12 === bytes.length &&
            bytes.readUInt32BE(offset + 8) === 0xae426082) return 'png';
        break;
      }
      offset += length + 12;
    }
  }
  throw new Error('Unsupported or incomplete portrait');
}

/** Inspect an offline byte snapshot against an independent digest. Ownership stays with the caller. */
export async function inspectPortrait(bytes: Buffer, expectedSha256: string): Promise<PortraitInspection> {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > maxBytes) {
    throw new Error('Invalid portrait buffer or size');
  }
  const snapshot = Buffer.from(bytes);
  if (createHash('sha256').update(snapshot).digest('hex') !== expectedSha256) {
    throw new Error('Portrait digest mismatch');
  }

  const format = inspectContainer(snapshot);
  const image = sharp(snapshot, { failOn: 'warning', limitInputPixels: maxPixels });
  const metadata = await image.metadata();
  const { width, height } = metadata;
  if (metadata.format !== format || (metadata.pages ?? 1) !== 1) {
    throw new Error('Expected a single image of the detected format');
  }
  if (!width || !height || width > maxSide || height > maxSide || width * height > maxPixels) {
    throw new Error('Invalid portrait dimensions');
  }

  // Force a full decode without writing or re-encoding the image.
  await image.stats();
  return { format, suggestedExtension: extensions[format], width, height };
}
