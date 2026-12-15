import { ValidationError } from '@aster/core';

export type AllowedMimeType = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const MAX_FILE_BYTES = 15_728_640; // 15 MiB matching file_object CHECK constraint

export function detectAllowedMimeType(buf: Buffer): AllowedMimeType {
  if (buf.length < 12) {
    throw new ValidationError('File is too small or empty');
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // PDF: %PDF-
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  throw new ValidationError('Unsupported file format; only JPEG, PNG, WebP, and PDF are allowed');
}

/**
 * Strips EXIF/XMP/IPTC/comment metadata chunks from JPEG, PNG, and WebP buffers
 * without requiring native image libraries.
 */
export function stripImageMetadata(buf: Buffer, mime: AllowedMimeType): Buffer {
  if (mime === 'application/pdf') return buf;
  if (mime === 'image/jpeg') return stripJpegMetadata(buf);
  if (mime === 'image/png') return stripPngMetadata(buf);
  if (mime === 'image/webp') return stripWebpMetadata(buf);
  return buf;
}

function stripJpegMetadata(buf: Buffer): Buffer {
  const chunks: Buffer[] = [buf.subarray(0, 2)]; // SOI FF D8
  let offset = 2;

  while (offset < buf.length) {
    if (buf[offset] !== 0xff) {
      chunks.push(buf.subarray(offset));
      break;
    }
    const marker = buf[offset + 1];
    if (marker === undefined) break;

    // SOS (FF DA) starts entropy-coded scan data until EOI
    if (marker === 0xda) {
      chunks.push(buf.subarray(offset));
      break;
    }
    // Standalone markers (TEM, RSTn, EOI)
    if (marker === 0xd9 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(buf.subarray(offset, offset + 2));
      offset += 2;
      if (marker === 0xd9) break;
      continue;
    }

    if (offset + 4 > buf.length) break;
    const segmentLen = buf.readUInt16BE(offset + 2);
    const segmentEnd = offset + 2 + segmentLen;
    if (segmentLen < 2 || segmentEnd > buf.length) {
      throw new ValidationError('Malformed JPEG file');
    }

    // Drop APP1 (EXIF/XMP), APP12, APP13 (IPTC), APP14, COM (FE)
    const isMetadataMarker =
      marker === 0xe1 || marker === 0xec || marker === 0xed || marker === 0xee || marker === 0xfe;

    if (!isMetadataMarker) {
      chunks.push(buf.subarray(offset, segmentEnd));
    }
    offset = segmentEnd;
  }

  return Buffer.concat(chunks);
}

function stripPngMetadata(buf: Buffer): Buffer {
  const chunks: Buffer[] = [buf.subarray(0, 8)];
  let offset = 8;
  const DROP_TYPES = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const totalLen = 12 + length;
    if (offset + totalLen > buf.length) {
      throw new ValidationError('Malformed PNG file');
    }
    if (!DROP_TYPES.has(type)) {
      chunks.push(buf.subarray(offset, offset + totalLen));
    }
    offset += totalLen;
    if (type === 'IEND') break;
  }

  return Buffer.concat(chunks);
}

function stripWebpMetadata(buf: Buffer): Buffer {
  const outChunks: Buffer[] = [];
  let offset = 12;

  while (offset + 8 <= buf.length) {
    const fourCc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const paddedSize = size + (size % 2);
    const end = offset + 8 + paddedSize;
    if (end > buf.length) {
      throw new ValidationError('Malformed WebP file');
    }
    if (fourCc !== 'EXIF' && fourCc !== 'XMP ') {
      outChunks.push(buf.subarray(offset, end));
    }
    offset = end;
  }

  const body = Buffer.concat(outChunks);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(4 + body.length, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, body]);
}
