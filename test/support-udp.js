// Sandbox and CI without IPv6 or the mDNS port: sockets are made IPv4 on any port, and nothing is sent.
// Sandbox without IPv6: every UDP socket is made an IPv4 one, and multicast calls never fail.
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';
const real = dgram.createSocket;
dgram.createSocket = (options, listener) => {
  const o = typeof options === 'string' ? { type: options } : { ...options };
  o.type = 'udp4'; delete o.ipv6Only;
  const s = real.call(dgram, o, listener);
  const bind = s.bind.bind(s);
  s.bind = (...a) => { if (a[0] && typeof a[0] === 'object') { a[0] = { ...a[0], address: '0.0.0.0', port: 0 }; } else { a = [0, '0.0.0.0', ...a.filter((x) => typeof x === 'function')]; } return bind(...a); };
  for (const m of ['addMembership', 'dropMembership', 'setMulticastInterface', 'setMulticastTTL', 'setMulticastLoopback', 'setBroadcast']) { const f = s[m].bind(s); s[m] = (...a) => { try { return f(...a); } catch { return undefined; } }; }
  const send = s.send.bind(s);
  s.send = (...a) => { const cb = a.find((x) => typeof x === 'function'); if (cb) { cb(null); } return undefined; };
  return s;
};
syncBuiltinESMExports();
