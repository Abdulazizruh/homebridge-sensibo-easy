import os from 'node:os';
import bonjour from 'bonjour-service';

/** This machine's own addresses: HomeKit bridges announced from here are Homebridge's, not devices. */
export function ownAddresses() {
  return Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4').map((i) => i.address);
}

/**
 * Looks on the home network for HomeKit accessories (the same announcement the Home app listens to).
 * The question is asked on every network interface of this machine: with Docker or several
 * interfaces, asking on the default one alone can miss the home network entirely.
 * @returns {Promise<Array<{hapId: string, name: string, model: string, address: string, port: number, paired: boolean, category: number}>>}
 */
export async function discover(ms = 9000) {
  const Bonjour = bonjour.Bonjour ?? bonjour.default ?? bonjour;
  const found = new Map();
  const seen = (svc) => {
    const txt = svc.txt ?? {};
    const address = (svc.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? svc.referer?.address;
    if (txt.id && address) {
      found.set(String(txt.id).toUpperCase(), {
        hapId: String(txt.id).toUpperCase(), name: svc.name, model: String(txt.md ?? ''), address, port: svc.port,
        paired: String(txt.sf ?? '0') !== '1', category: Number(txt.ci) || 0,
      });
    }
  };
  const outside = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  const open = [];
  for (const options of [...outside.map((address) => ({ interface: address, bind: '0.0.0.0' })), {}]) {
    try {
      const instance = new Bonjour(options, () => {});
      open.push([instance, instance.find({ type: 'hap', protocol: 'tcp' }, seen)]);
    } catch { /* that interface cannot be asked: the others still can */ }
  }
  // Asked again every two seconds: small devices often miss, or answer late to, a single question.
  const again = setInterval(() => {
    for (const [, browser] of open) {
      try { browser.update(); } catch { /* closed meanwhile */ }
    }
  }, 2000);
  await new Promise((resolve) => setTimeout(resolve, ms));
  clearInterval(again);
  for (const [instance, browser] of open) {
    try {
      browser.stop();
      instance.destroy();
    } catch { /* already closed */ }
  }
  return [...found.values()];
}

/** Where an accessory is now, when its address changed. */
export async function findAddress(hapId, ms = 5000) {
  const hit = (await discover(ms)).find((d) => d.hapId === String(hapId).toUpperCase());
  return hit ? { address: hit.address, port: hit.port } : null;
}

const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * The 8-digit setup code inside a HomeKit QR code ("X-HM://" followed by nine characters).
 * @returns {string|null} for example "123-45-678"
 */
export function codeFromQr(text) {
  const m = /X-HM:\/\/([0-9A-Z]{9})/i.exec(String(text ?? ''));
  if (!m) {
    return null;
  }
  let n = 0n;
  for (const ch of m[1].toUpperCase()) {
    n = n * 36n + BigInt(BASE36.indexOf(ch));
  }
  const code = String(Number(n & 0x7FFFFFFn)).padStart(8, '0');
  return `${code.slice(0, 3)}-${code.slice(3, 5)}-${code.slice(5)}`;
}
