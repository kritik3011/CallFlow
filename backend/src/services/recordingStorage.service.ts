import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { env } from '../config/env';
import { AppError } from '../middleware/errorHandler';

const IV_LENGTH = 16;
const MAX_DB_PERSISTED_BLOB_BYTES = 25 * 1024 * 1024; // 25 MB encrypted audio safety cap for Postgres persistence

export const ALLOWED_AUDIO_MIME_TYPES = new Set([
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/opus',
  'audio/webm',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/3gpp',
  'audio/amr',
]);

export const ALLOWED_AUDIO_EXTENSIONS = new Set([
  '.m4a',
  '.aac',
  '.mp3',
  '.mp4',
  '.ogg',
  '.opus',
  '.webm',
  '.wav',
  '.3gp',
  '.amr',
]);

export function getRecordingsRootDir(): string {
  const custom = env.RECORDINGS_DIR?.trim();
  const root = custom ? path.resolve(custom) : path.resolve(__dirname, '../../secure-recordings');
  if (!fs.existsSync(root)) {
    fs.mkdirSync(root, { recursive: true });
  }
  return root;
}

export function getTempUploadDir(): string {
  const tmpDir = path.join(getRecordingsRootDir(), '_tmp');
  if (!fs.existsSync(tmpDir)) {
    fs.mkdirSync(tmpDir, { recursive: true });
  }
  return tmpDir;
}

function getEncryptionKey(): Buffer {
  const seed = env.RECORDINGS_ENCRYPTION_KEY?.trim() || env.JWT_ACCESS_SECRET;
  return crypto.createHash('sha256').update(seed).digest();
}

export function resolveSafeStoragePath(storageKey: string): string {
  const root = getRecordingsRootDir();
  const normalized = path.normalize(storageKey).replace(/^(\.\.(\/|\\|$))+/, '');
  const fullPath = path.resolve(root, normalized);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error('Invalid recording storage key');
  }
  return fullPath;
}

function incrementCtrIv(baseIv: Buffer, blockOffset: number): Buffer {
  const counter = Buffer.from(baseIv);
  let carry = BigInt(blockOffset);
  for (let i = counter.length - 1; i >= 0 && carry > 0n; i--) {
    const sum = BigInt(counter[i]) + (carry & 0xffn);
    counter[i] = Number(sum & 0xffn);
    carry = (carry >> 8n) + (sum >> 8n);
  }
  return counter;
}

export async function saveEncryptedAudioFile(
  sourceTempPath: string,
  recordingId: string
): Promise<{ storageKey: string; fileSize: number; sha256: string; encryptedBlob: Buffer | null }> {
  const now = new Date();
  const year = String(now.getUTCFullYear());
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const storageKey = path.posix.join(year, month, `${recordingId}.enc`);
  const destPath = resolveSafeStoragePath(storageKey);

  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  const hash = crypto.createHash('sha256');
  let fileSize = 0;

  await new Promise<void>((resolve, reject) => {
    const rs = fs.createReadStream(sourceTempPath);
    rs.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      fileSize += buf.length;
      hash.update(buf);
    });
    rs.on('error', reject);
    rs.on('end', () => resolve());
  });

  if (fileSize <= 0) {
    throw new Error('Uploaded recording file is empty');
  }

  const sha256 = hash.digest('hex');
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = getEncryptionKey();

  const out = fs.createWriteStream(destPath);
  out.write(iv);

  const cipher = crypto.createCipheriv('aes-256-ctr', key, iv);
  await pipeline(fs.createReadStream(sourceTempPath), cipher, out);

  const encryptedBlob =
    fileSize + IV_LENGTH <= MAX_DB_PERSISTED_BLOB_BYTES
      ? await fs.promises.readFile(destPath).catch(() => null)
      : null;

  return { storageKey, fileSize, sha256, encryptedBlob };
}

export async function getEncryptedAudioMetadata(storageKey: string): Promise<{ iv: Buffer; plaintextSize: number }> {
  const fullPath = resolveSafeStoragePath(storageKey);
  const stat = await fs.promises.stat(fullPath);
  if (stat.size <= IV_LENGTH) {
    throw new Error('Encrypted recording file is corrupted');
  }
  const fh = await fs.promises.open(fullPath, 'r');
  try {
    const iv = Buffer.alloc(IV_LENGTH);
    await fh.read(iv, 0, IV_LENGTH, 0);
    return { iv, plaintextSize: stat.size - IV_LENGTH };
  } finally {
    await fh.close();
  }
}

export async function createDecryptedAudioStream(
  storageKey: string,
  start: number,
  end: number
): Promise<Readable> {
  const { iv, plaintextSize } = await getEncryptedAudioMetadata(storageKey);
  if (start < 0 || end >= plaintextSize || start > end) {
    throw new Error('Requested byte range is invalid');
  }

  const fullPath = resolveSafeStoragePath(storageKey);
  const blockIndex = Math.floor(start / IV_LENGTH);
  const skipInFirstBlock = start % IV_LENGTH;
  const totalBytesWanted = end - start + 1;

  const diskStart = IV_LENGTH + blockIndex * IV_LENGTH;
  const diskEnd = IV_LENGTH + end;

  const adjustedIv = incrementCtrIv(iv, blockIndex);
  const decipher = crypto.createDecipheriv('aes-256-ctr', getEncryptionKey(), adjustedIv);

  let dropped = 0;
  let emitted = 0;

  const slicer = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      let buf = chunk;
      if (dropped < skipInFirstBlock) {
        const toSkip = Math.min(skipInFirstBlock - dropped, buf.length);
        buf = buf.subarray(toSkip);
        dropped += toSkip;
      }
      if (buf.length === 0) {
        callback();
        return;
      }
      const remaining = totalBytesWanted - emitted;
      if (remaining <= 0) {
        callback();
        return;
      }
      if (buf.length > remaining) {
        buf = buf.subarray(0, remaining);
      }
      emitted += buf.length;
      callback(null, buf);
    },
  });

  const fileStream = fs.createReadStream(fullPath, { start: diskStart, end: diskEnd });
  fileStream.pipe(decipher).pipe(slicer);
  fileStream.on('error', (err) => slicer.destroy(err));
  decipher.on('error', (err) => slicer.destroy(err));

  return slicer;
}

export async function getEncryptedAudioMetadataFromSource(
  storageKey: string | null | undefined,
  encryptedBlob: Uint8Array | Buffer | null | undefined
): Promise<{ iv: Buffer; plaintextSize: number; fromBlob: boolean }> {
  if (storageKey) {
    try {
      const meta = await getEncryptedAudioMetadata(storageKey);
      return { ...meta, fromBlob: false };
    } catch {
      // Fall through to Postgres encryptedBlob if ephemeral disk was wiped across redeploys
    }
  }

  if (encryptedBlob && encryptedBlob.length > IV_LENGTH) {
    const buf = Buffer.isBuffer(encryptedBlob) ? encryptedBlob : Buffer.from(encryptedBlob);
    // Warm disk cache asynchronously when possible
    if (storageKey) {
      const fullPath = resolveSafeStoragePath(storageKey);
      fs.promises
        .mkdir(path.dirname(fullPath), { recursive: true })
        .then(() => fs.promises.writeFile(fullPath, buf))
        .catch(() => {});
    }
    return {
      iv: buf.subarray(0, IV_LENGTH),
      plaintextSize: buf.length - IV_LENGTH,
      fromBlob: true,
    };
  }

  throw new AppError(
    'Recording audio file is no longer present on server storage. Please record a new call.',
    404,
    'RECORDING_FILE_MISSING'
  );
}

export async function createDecryptedAudioStreamFromSource(
  storageKey: string | null | undefined,
  encryptedBlob: Uint8Array | Buffer | null | undefined,
  start: number,
  end: number
): Promise<Readable> {
  if (storageKey) {
    try {
      await getEncryptedAudioMetadata(storageKey);
      return await createDecryptedAudioStream(storageKey, start, end);
    } catch {
      // Fall through to Postgres encryptedBlob
    }
  }

  if (!encryptedBlob || encryptedBlob.length <= IV_LENGTH) {
    throw new AppError(
      'Recording audio file is no longer present on server storage.',
      404,
      'RECORDING_FILE_MISSING'
    );
  }

  const buf = Buffer.isBuffer(encryptedBlob) ? encryptedBlob : Buffer.from(encryptedBlob);
  const plaintextSize = buf.length - IV_LENGTH;
  if (start < 0 || end >= plaintextSize || start > end) {
    throw new AppError('Requested byte range is invalid', 416, 'INVALID_RANGE');
  }

  const iv = buf.subarray(0, IV_LENGTH);
  const blockIndex = Math.floor(start / IV_LENGTH);
  const skipInFirstBlock = start % IV_LENGTH;
  const totalBytesWanted = end - start + 1;
  const diskStart = IV_LENGTH + blockIndex * IV_LENGTH;
  const diskEnd = IV_LENGTH + end;

  const adjustedIv = incrementCtrIv(iv, blockIndex);
  const decipher = crypto.createDecipheriv('aes-256-ctr', getEncryptionKey(), adjustedIv);
  const decryptedChunk = Buffer.concat([decipher.update(buf.subarray(diskStart, diskEnd + 1)), decipher.final()]);
  const slice = decryptedChunk.subarray(skipInFirstBlock, skipInFirstBlock + totalBytesWanted);

  return Readable.from(slice);
}

export async function deleteEncryptedAudioFile(storageKey: string | null | undefined): Promise<void> {
  if (!storageKey) return;
  try {
    const fullPath = resolveSafeStoragePath(storageKey);
    if (fs.existsSync(fullPath)) {
      await fs.promises.unlink(fullPath);
    }
  } catch {
    // ignore missing files during cleanup
  }
}

export function inferAudioMimeType(fileName: string, providedMime?: string): string {
  const cleanMime = providedMime?.split(';')[0].trim().toLowerCase() ?? '';
  if (cleanMime && ALLOWED_AUDIO_MIME_TYPES.has(cleanMime)) {
    return cleanMime === 'audio/m4a' || cleanMime === 'audio/x-m4a' ? 'audio/mp4' : cleanMime;
  }
  const ext = path.extname(fileName).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.ogg' || ext === '.opus') return 'audio/ogg';
  if (ext === '.webm') return 'audio/webm';
  if (ext === '.aac') return 'audio/aac';
  if (ext === '.3gp') return 'audio/3gpp';
  if (ext === '.amr') return 'audio/amr';
  return 'audio/mp4';
}
