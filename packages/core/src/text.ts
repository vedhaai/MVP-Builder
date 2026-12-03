/**
 * Decode a file the way a person would read it. Agents on Windows often write files with a shell
 * redirect or `Out-File`, which makes UTF-16 (with a byte-order mark); some editors add a UTF-8 BOM.
 * Reading those as plain UTF-8 turns a good file into "corrupted" text and fails JSON parsing, so the
 * CLI accepts all of them and treats the content as UTF-8.
 */
export function decodeText(buf: Uint8Array): string {
  const b = buf;
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder("utf-8").decode(b.subarray(3));
  // UTF-16 without a BOM: mostly ASCII text, so every other byte is zero.
  if (b.length >= 4 && b.length % 2 === 0) {
    const sample = Math.min(b.length, 200);
    let oddZero = 0;
    let evenZero = 0;
    for (let i = 0; i < sample; i++) {
      if (b[i] !== 0) continue;
      if (i % 2 === 1) oddZero++;
      else evenZero++;
    }
    const half = sample / 2;
    if (oddZero >= half * 0.8 && evenZero === 0) return new TextDecoder("utf-16le").decode(b);
    if (evenZero >= half * 0.8 && oddZero === 0) return new TextDecoder("utf-16be").decode(b);
  }
  return new TextDecoder("utf-8").decode(b);
}
