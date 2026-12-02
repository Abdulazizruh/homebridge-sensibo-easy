import bonjour from 'bonjour-service';

/**
 * Looks on the home network for HomeKit accessories (the same announcement the Home app listens to).
 * @returns {Promise<Array<{hapId: string, name: string, model: string, address: string, port: number, paired: boolean}>>}
 */
export async function discover(ms = 4000) {
  const Bonjour = bonjour.Bonjour ?? bonjour.default ?? bonjour;
  const instance = new Bonjour();
  const found = new Map();
  const browser = instance.find({ type: 'hap', protocol: 'tcp' }, (svc) => {
    const txt = svc.txt ?? {};
    const address = (svc.addresses ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a)) ?? svc.referer?.address;
    if (txt.id && address) {
      found.set(String(txt.id).toUpperCase(), {
        hapId: String(txt.id).toUpperCase(), name: svc.name, model: String(txt.md ?? ''), address, port: svc.port, paired: String(txt.sf ?? '0') !== '1',
      });
    }
  });
  await new Promise((resolve) => setTimeout(resolve, ms));
  try {
    browser.stop();
    instance.destroy();
  } catch { /* already closed */ }
  return [...found.values()];
}

/** Where an accessory is now, when its address changed. */
export async function findAddress(hapId, ms = 4000) {
  const hit = (await discover(ms)).find((d) => d.hapId === String(hapId).toUpperCase());
  return hit ? { address: hit.address, port: hit.port } : null;
}
