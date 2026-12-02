/** TLV8 as HomeKit pairing uses it: one byte type, one byte length, values over 255 bytes split in pieces. */
export const T = { Method: 0, Identifier: 1, Salt: 2, PublicKey: 3, Proof: 4, EncryptedData: 5, State: 6, Error: 7, Signature: 10 };

/** @param {Array<[number, Buffer|number]>} items */
export function encode(items) {
  const out = [];
  for (const [type, value] of items) {
    const buf = typeof value === 'number' ? Buffer.from([value]) : Buffer.from(value);
    let at = 0;
    do {
      const piece = buf.subarray(at, at + 255);
      out.push(Buffer.from([type, piece.length]), piece);
      at += 255;
    } while (at < buf.length);
  }
  return Buffer.concat(out);
}

/** @returns {Map<number, Buffer>} pieces of the same type that follow each other are joined */
export function decode(buf) {
  const map = new Map();
  let last = -1;
  for (let i = 0; i + 2 <= buf.length;) {
    const type = buf[i];
    const len = buf[i + 1];
    const value = buf.subarray(i + 2, i + 2 + len);
    map.set(type, type === last && map.has(type) ? Buffer.concat([map.get(type), value]) : Buffer.from(value));
    last = type;
    i += 2 + len;
  }
  return map;
}
