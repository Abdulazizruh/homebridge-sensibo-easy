import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { SRP, SrpClient } from 'fast-srp-hap';
import { T, decode, encode } from './tlv.js';

/**
 * A small HomeKit controller for one accessory on the home network (HAP over IP): pairing with the
 * accessory's setup code, then an encrypted session to read, write and listen. Written for this
 * plugin so nothing has to be compiled on the Homebridge machine.
 */

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const hkdf = (ikm, salt, info) => Buffer.from(crypto.hkdfSync('sha512', ikm, Buffer.from(salt), Buffer.from(info), 32));
const edPrivate = (seed, pub) => crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', d: b64u(seed), x: b64u(pub) }, format: 'jwk' });
const edPublic = (pub) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: b64u(pub) }, format: 'jwk' });
const nonce = (label) => Buffer.concat([Buffer.alloc(4), Buffer.from(label)]);
const counterNonce = (n) => {
  const buf = Buffer.alloc(12);
  buf.writeBigUInt64LE(BigInt(n), 4);
  return buf;
};

function seal(key, iv, plain, aad) {
  const c = crypto.createCipheriv('chacha20-poly1305', key, iv, { authTagLength: 16 });
  if (aad) {
    c.setAAD(aad, { plaintextLength: plain.length });
  }
  return Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]);
}

function open(key, iv, sealed, aad) {
  const d = crypto.createDecipheriv('chacha20-poly1305', key, iv, { authTagLength: 16 });
  if (aad) {
    d.setAAD(aad, { plaintextLength: sealed.length - 16 });
  }
  d.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([d.update(sealed.subarray(0, sealed.length - 16)), d.final()]);
}

/** An error with a `kind` the settings page can explain: code (wrong setup code), busy, taken (already paired), away, refused. */
export class HapError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

const PAIR_ERRORS = { 2: 'code', 3: 'busy', 4: 'busy', 5: 'busy', 6: 'taken', 7: 'busy' };

/** The setup code as HomeKit wants it: 123-45-678. */
export function formatPin(text) {
  const digits = String(text ?? '').replace(/\D/g, '');
  if (digits.length !== 8) {
    throw new HapError('The setup code has 8 digits.', 'code');
  }
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

/** Reads HTTP answers and HomeKit events from a stream of bytes. */
class Reader {
  constructor(onMessage) {
    this.buf = Buffer.alloc(0);
    this.onMessage = onMessage;
  }

  push(data) {
    this.buf = Buffer.concat([this.buf, data]);
    for (;;) {
      const end = this.buf.indexOf('\r\n\r\n');
      if (end < 0) {
        return;
      }
      const head = this.buf.subarray(0, end).toString('latin1').split('\r\n');
      const [proto, status] = head[0].split(' ');
      const headers = Object.fromEntries(head.slice(1).map((l) => [l.slice(0, l.indexOf(':')).trim().toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]));
      let at = end + 4;
      let body;
      if (/chunked/i.test(headers['transfer-encoding'] ?? '')) {
        const parts = [];
        for (;;) {
          const nl = this.buf.indexOf('\r\n', at);
          if (nl < 0) {
            return;
          }
          const size = parseInt(this.buf.subarray(at, nl).toString('latin1'), 16);
          if (this.buf.length < nl + 2 + size + 2) {
            return;
          }
          parts.push(this.buf.subarray(nl + 2, nl + 2 + size));
          at = nl + 2 + size + 2;
          if (size === 0) {
            break;
          }
        }
        body = Buffer.concat(parts);
      } else {
        const len = Number(headers['content-length'] ?? 0);
        if (this.buf.length < at + len) {
          return;
        }
        body = Buffer.from(this.buf.subarray(at, at + len));
        at += len;
      }
      this.buf = this.buf.subarray(at);
      this.onMessage({ event: proto.startsWith('EVENT'), status: Number(status), headers, body });
    }
  }
}

export class HapClient extends EventEmitter {
  /** @param {{address: string, port: number, timeoutMs?: number}} where */
  constructor(where) {
    super();
    this.address = where.address;
    this.port = where.port;
    this.timeoutMs = where.timeoutMs ?? 8000;
    this.socket = null;
    this.keys = null; // {write, read} once the session is verified
    this.counts = { write: 0, read: 0 };
    this.cipherBuf = Buffer.alloc(0);
    this.waiting = []; // answers expected, in order
    this.queue = Promise.resolve();
  }

  get connected() {
    return Boolean(this.socket && !this.socket.destroyed && this.keys);
  }

  #connect() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.address, port: this.port });
      const timer = setTimeout(() => socket.destroy(new Error('timeout')), this.timeoutMs);
      const reader = new Reader((msg) => {
        if (msg.event) {
          try {
            this.emit('event', JSON.parse(msg.body.toString('utf8')).characteristics ?? []);
          } catch { /* not ours */ }
          return;
        }
        this.waiting.shift()?.resolve(msg);
      });
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30_000);
      socket.once('connect', () => {
        clearTimeout(timer);
        this.socket = socket;
        resolve();
      });
      socket.on('data', (data) => {
        if (!this.keys) {
          reader.push(data);
          return;
        }
        this.cipherBuf = Buffer.concat([this.cipherBuf, data]);
        while (this.cipherBuf.length >= 2) {
          const len = this.cipherBuf.readUInt16LE(0);
          if (this.cipherBuf.length < 2 + len + 16) {
            break;
          }
          const aad = this.cipherBuf.subarray(0, 2);
          const sealed = this.cipherBuf.subarray(2, 2 + len + 16);
          this.cipherBuf = this.cipherBuf.subarray(2 + len + 16);
          try {
            reader.push(open(this.keys.read, counterNonce(this.counts.read++), sealed, aad));
          } catch {
            socket.destroy(new Error('The session with the accessory is no longer valid.'));
            return;
          }
        }
      });
      const gone = (err) => {
        clearTimeout(timer);
        const was = this.socket === socket;
        if (was) {
          this.socket = null;
          this.keys = null;
        }
        const error = new HapError(`The accessory is not reachable (${err?.code ?? err?.message ?? 'closed'}).`, 'away');
        this.waiting.splice(0).forEach((w) => w.reject(error));
        reject(error);
        if (was) {
          this.emit('close');
        }
      };
      socket.once('error', gone);
      socket.once('close', () => gone());
    });
  }

  close() {
    this.socket?.destroy();
    this.socket = null;
    this.keys = null;
  }

  /** One request at a time; resolves with {status, body}. */
  #request(method, path, body, type) {
    const run = () => new Promise((resolve, reject) => {
      if (!this.socket || this.socket.destroyed) {
        reject(new HapError('The accessory is not reachable (not connected).', 'away'));
        return;
      }
      const payload = body ? Buffer.from(body) : Buffer.alloc(0);
      const head = `${method} ${path} HTTP/1.1\r\nHost: ${this.address}:${this.port}\r\n`
        + (body ? `Content-Type: ${type}\r\nContent-Length: ${payload.length}\r\n` : '') + '\r\n';
      let data = Buffer.concat([Buffer.from(head, 'latin1'), payload]);
      if (this.keys) {
        const frames = [];
        for (let at = 0; at < data.length; at += 1024) {
          const piece = data.subarray(at, at + 1024);
          const aad = Buffer.alloc(2);
          aad.writeUInt16LE(piece.length);
          frames.push(aad, seal(this.keys.write, counterNonce(this.counts.write++), piece, aad));
        }
        data = Buffer.concat(frames);
      }
      const timer = setTimeout(() => {
        this.socket?.destroy(new Error('timeout'));
      }, this.timeoutMs);
      this.waiting.push({
        resolve: (msg) => { clearTimeout(timer); resolve(msg); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      this.socket.write(data);
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async #pairingStep(path, items) {
    const res = await this.#request('POST', path, encode(items), 'application/pairing+tlv8');
    const tlv = decode(res.body);
    if (tlv.has(T.Error)) {
      const code = tlv.get(T.Error)[0];
      const kind = PAIR_ERRORS[code] ?? 'refused';
      const text = { code: 'The setup code is not right.', busy: 'The accessory is busy or asks to wait; try again in a minute.', taken: 'The accessory is already linked to another controller.' }[kind];
      throw new HapError(text ?? `The accessory refused (error ${code}).`, kind);
    }
    return tlv;
  }

  /**
   * Pairs with the accessory using its setup code. Returns what must be kept to talk to it later.
   * @returns {Promise<{clientId: string, ltsk: string, ltpk: string, accessoryId: string, accessoryLtpk: string}>}
   */
  async pairSetup(pinText) {
    const pin = formatPin(pinText);
    await this.#connect();
    try {
      const m2 = await this.#pairingStep('/pair-setup', [[T.State, 1], [T.Method, 0]]);
      const salt = m2.get(T.Salt);
      const secret = await SRP.genKey(32);
      const srp = new SrpClient(SRP.params.hap, salt, Buffer.from('Pair-Setup'), Buffer.from(pin), secret, true);
      srp.setB(m2.get(T.PublicKey));
      const m4 = await this.#pairingStep('/pair-setup', [[T.State, 3], [T.PublicKey, srp.computeA()], [T.Proof, srp.computeM1()]]);
      try {
        srp.checkM2(m4.get(T.Proof));
      } catch {
        throw new HapError('The accessory did not prove it knows the setup code.', 'refused');
      }
      const K = srp.computeK();
      const sessionKey = hkdf(K, 'Pair-Setup-Encrypt-Salt', 'Pair-Setup-Encrypt-Info');
      const pair = crypto.generateKeyPairSync('ed25519');
      const jwk = pair.privateKey.export({ format: 'jwk' });
      const ltsk = Buffer.from(jwk.d, 'base64url');
      const ltpk = Buffer.from(jwk.x, 'base64url');
      const clientId = crypto.randomUUID().toUpperCase();
      const mine = Buffer.concat([hkdf(K, 'Pair-Setup-Controller-Sign-Salt', 'Pair-Setup-Controller-Sign-Info'), Buffer.from(clientId), ltpk]);
      const inner = encode([[T.Identifier, Buffer.from(clientId)], [T.PublicKey, ltpk], [T.Signature, crypto.sign(null, mine, pair.privateKey)]]);
      const m6 = await this.#pairingStep('/pair-setup', [[T.State, 5], [T.EncryptedData, seal(sessionKey, nonce('PS-Msg05'), inner)]]);
      const theirs = decode(open(sessionKey, nonce('PS-Msg06'), m6.get(T.EncryptedData)));
      const accessoryId = theirs.get(T.Identifier);
      const accessoryLtpk = theirs.get(T.PublicKey);
      const signed = Buffer.concat([hkdf(K, 'Pair-Setup-Accessory-Sign-Salt', 'Pair-Setup-Accessory-Sign-Info'), accessoryId, accessoryLtpk]);
      if (!crypto.verify(null, signed, edPublic(accessoryLtpk), theirs.get(T.Signature))) {
        throw new HapError('The accessory\'s identity could not be verified.', 'refused');
      }
      return { clientId, ltsk: ltsk.toString('hex'), ltpk: ltpk.toString('hex'), accessoryId: accessoryId.toString('utf8'), accessoryLtpk: accessoryLtpk.toString('hex') };
    } finally {
      this.close();
    }
  }

  /** Opens an encrypted session with an accessory paired earlier. */
  async verify(pairing) {
    this.close();
    this.counts = { write: 0, read: 0 };
    this.cipherBuf = Buffer.alloc(0);
    await this.#connect();
    try {
      const mine = crypto.generateKeyPairSync('x25519');
      const minePub = Buffer.from(mine.publicKey.export({ format: 'jwk' }).x, 'base64url');
      const m2 = await this.#pairingStep('/pair-verify', [[T.State, 1], [T.PublicKey, minePub]]);
      const theirPub = m2.get(T.PublicKey);
      const shared = crypto.diffieHellman({ privateKey: mine.privateKey, publicKey: crypto.createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: b64u(theirPub) }, format: 'jwk' }) });
      const sessionKey = hkdf(shared, 'Pair-Verify-Encrypt-Salt', 'Pair-Verify-Encrypt-Info');
      const inner = decode(open(sessionKey, nonce('PV-Msg02'), m2.get(T.EncryptedData)));
      const proof = Buffer.concat([theirPub, inner.get(T.Identifier), minePub]);
      if (!crypto.verify(null, proof, edPublic(Buffer.from(pairing.accessoryLtpk, 'hex')), inner.get(T.Signature))) {
        throw new HapError('This is not the accessory that was linked.', 'refused');
      }
      const ltpk = Buffer.from(pairing.ltpk, 'hex');
      const sig = crypto.sign(null, Buffer.concat([minePub, Buffer.from(pairing.clientId), theirPub]), edPrivate(Buffer.from(pairing.ltsk, 'hex'), ltpk));
      const sealed = seal(sessionKey, nonce('PV-Msg03'), encode([[T.Identifier, Buffer.from(pairing.clientId)], [T.Signature, sig]]));
      try {
        await this.#pairingStep('/pair-verify', [[T.State, 3], [T.EncryptedData, sealed]]);
      } catch (err) {
        // The accessory no longer knows this controller: it was reset or linked elsewhere.
        throw err.kind === 'code' ? new HapError('The accessory no longer accepts this link; link it again.', 'unlinked') : err;
      }
      this.keys = { write: hkdf(shared, 'Control-Salt', 'Control-Write-Encryption-Key'), read: hkdf(shared, 'Control-Salt', 'Control-Read-Encryption-Key') };
    } catch (err) {
      this.close();
      throw err;
    }
  }

  async #json(method, path, body) {
    const res = await this.#request(method, path, body ? JSON.stringify(body) : null, 'application/hap+json');
    const data = res.body.length ? JSON.parse(res.body.toString('utf8')) : null;
    const failed = (data?.characteristics ?? []).find((c) => c.status);
    if (res.status >= 400 || (res.status === 207 && failed)) {
      throw new HapError(`The accessory refused the request (${failed?.status ?? res.status}).`, 'refused');
    }
    return data;
  }

  /** Everything the accessory offers. */
  accessories() {
    return this.#json('GET', '/accessories');
  }

  /** @param {Array<{aid: number, iid: number}>} ids */
  async read(ids) {
    const data = await this.#json('GET', `/characteristics?id=${ids.map((c) => `${c.aid}.${c.iid}`).join(',')}`);
    return data?.characteristics ?? [];
  }

  /** @param {Array<{aid: number, iid: number, value: any}>} values */
  write(values) {
    return this.#json('PUT', '/characteristics', { characteristics: values });
  }

  /** Asks the accessory to tell us when these change. */
  subscribe(ids) {
    return this.#json('PUT', '/characteristics', { characteristics: ids.map((c) => ({ aid: c.aid, iid: c.iid, ev: true })) });
  }

  /** Makes the accessory forget this controller, so it can be linked elsewhere. Needs a verified session. */
  async unpair(pairing) {
    await this.#pairingStep('/pairings', [[T.State, 1], [T.Method, 4], [T.Identifier, Buffer.from(pairing.clientId)]]);
    this.close();
  }
}
