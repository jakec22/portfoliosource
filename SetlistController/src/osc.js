// Minimal OSC 1.0 encoder/decoder: enough for AbletonOSC (i, f, d, s, T, F, N, bundles).

const pad = (n) => (4 - (n % 4)) % 4;

function encStr(s) {
  const b = Buffer.from(s + '\0', 'utf8');
  return Buffer.concat([b, Buffer.alloc(pad(b.length))]);
}

// Wrap a number to force float encoding: osc.f(16) -> sent as 16.0
const f = (value) => ({ f: value });

function encode(address, args = []) {
  let tags = ',';
  const parts = [];
  for (const a of args) {
    if (typeof a === 'string') {
      tags += 's';
      parts.push(encStr(a));
    } else if (typeof a === 'boolean') {
      tags += a ? 'T' : 'F';
    } else if (a && typeof a === 'object' && 'f' in a) {
      tags += 'f';
      const b = Buffer.alloc(4);
      b.writeFloatBE(a.f);
      parts.push(b);
    } else if (Number.isInteger(a)) {
      tags += 'i';
      const b = Buffer.alloc(4);
      b.writeInt32BE(a);
      parts.push(b);
    } else if (typeof a === 'number') {
      tags += 'f';
      const b = Buffer.alloc(4);
      b.writeFloatBE(a);
      parts.push(b);
    } else {
      throw new Error(`Unsupported OSC arg: ${a}`);
    }
  }
  return Buffer.concat([encStr(address), encStr(tags), ...parts]);
}

function readStr(buf, off) {
  const end = buf.indexOf(0, off);
  if (end < 0) throw new Error('Unterminated OSC string');
  const s = buf.toString('utf8', off, end);
  const len = end - off + 1;
  return [s, off + len + pad(len)];
}

// Returns an array of { address, args } (bundles are flattened).
function decode(buf) {
  if (buf.toString('utf8', 0, 8) === '#bundle\0') {
    const out = [];
    let off = 16; // "#bundle\0" + 8-byte timetag
    while (off + 4 <= buf.length) {
      const size = buf.readInt32BE(off);
      out.push(...decode(buf.subarray(off + 4, off + 4 + size)));
      off += 4 + size;
    }
    return out;
  }
  let [address, off] = readStr(buf, 0);
  if (off >= buf.length) return [{ address, args: [] }];
  let tags;
  [tags, off] = readStr(buf, off);
  const args = [];
  for (const t of tags.slice(1)) {
    switch (t) {
      case 'i': args.push(buf.readInt32BE(off)); off += 4; break;
      case 'f': args.push(buf.readFloatBE(off)); off += 4; break;
      case 'd': args.push(buf.readDoubleBE(off)); off += 8; break;
      case 'h': args.push(Number(buf.readBigInt64BE(off))); off += 8; break;
      case 's': { let s; [s, off] = readStr(buf, off); args.push(s); break; }
      case 'b': { const n = buf.readInt32BE(off); args.push(buf.subarray(off + 4, off + 4 + n)); off += 4 + n + pad(n); break; }
      case 'T': args.push(true); break;
      case 'F': args.push(false); break;
      case 'N': args.push(null); break;
      default: throw new Error(`Unsupported OSC type tag: ${t}`);
    }
  }
  return [{ address, args }];
}

module.exports = { encode, decode, f };
