import { describePod } from './describe.js';
import { redact, shortId } from './redact.js';
import { bridgeRunning, readJson } from './storage.js';

/** A text the owner can attach to a report. No API key, no location, no address, short IDs only. */
export function buildReport({ paths, version, config }) {
  const key = readJson(paths.account)?.apiKey ?? null;
  const pods = { ...(readJson(paths.devices)?.pods ?? {}), ...(readJson(paths.homekit)?.pods ?? {}) };
  const local = readJson(paths.local) ?? {};
  const beat = readJson(paths.running);
  const lines = [
    `homebridge-sensibo-easy ${version}`,
    `node ${process.version} on ${process.platform}/${process.arch}`,
    `bridge running: ${bridgeRunning(paths)}`,
    `api key saved: ${Boolean(key)}`,
    `mode: ${config?.mode ?? 'not chosen'}, look: ${config?.look ?? 'ac'}`,
    `matter on this bridge: ${beat ? beat.matter === true : '?'}, all devices shown through: ${config?.via ?? 'homekit'}`,
    `devices in account: ${Object.keys(readJson(paths.devices)?.pods ?? {}).length}, by HomeKit code alone: ${Object.keys(readJson(paths.homekit)?.pods ?? {}).length}, added: ${(config?.devices ?? []).filter((d) => d.enabled !== false).length}`,
  ];
  const sp = beat?.speed;
  if (sp && (sp.local.tries || sp.cloud.tries || sp.local.n || sp.cloud.n)) {
    const one = (r) => {
      const why = [r.refused && `refused ${r.refused}`, r.timedOut && `not confirmed in time ${r.timedOut}`, r.failedAt && `failed at Sensibo ${r.failedAt}`, r.excluded && `left out ${r.excluded}`].filter(Boolean);
      return `${r.n ? `${r.median.toFixed(1)} s` : 'no successful time'} (${r.n} of ${r.tries ?? r.n} done${why.length ? `; ${why.join(', ')}` : ''})`;
    };
    lines.push(`speed test (middle value until Sensibo recorded it): home network ${one(sp.local)}, cloud ${one(sp.cloud)}`);
  }
  lines.push('');
  for (const pod of Object.values(pods)) {
    const d = describePod(pod);
    const entry = (config?.devices ?? []).find((e) => String(e.id) === d.id);
    lines.push(`- ${shortId(d.id)} ${d.model} [${pod.productModel}] kind=${d.kind} alive=${pod.connectionStatus?.isAlive} fw=${pod.firmwareVersion ?? '?'}`);
    lines.push(`  modes=${d.caps.modes.join(',')} fan=${d.caps.fanSteps.join(',')}${d.caps.fanAuto ? '+auto' : ''} swing=${d.caps.swing.join(',')} swingH=${d.caps.swingH.join(',')} light=${d.caps.light.join(',')}`);
    lines.push(`  temps=${JSON.stringify(d.caps.temps)}`);
    // What the AC's own remote offers in each mode (it differs by brand, and often by mode), and how Sensibo
    // describes the remote itself (a power button that toggles, say).
    for (const [mode, m] of Object.entries(pod.remoteCapabilities?.modes ?? {})) {
      const t = (u) => {
        const v = m?.temperatures?.[u]?.values ?? [];
        return v.length ? `${u} ${v[0]}..${v.at(-1)} (${v.length})` : '';
      };
      lines.push(`  mode ${mode}: temps=${[t('C'), t('F')].filter(Boolean).join(' / ') || 'none'} fan=${(m?.fanLevels ?? []).join(',') || '-'} swing=${(m?.swing ?? []).join(',') || '-'} swingH=${(m?.horizontalSwing ?? []).join(',') || '-'} light=${(m?.light ?? []).join(',') || '-'}`);
    }
    const remote = Object.fromEntries(Object.entries(pod).filter(([k]) => /^remote/i.test(k) && k !== 'remoteCapabilities'));
    if (Object.keys(remote).length) {
      lines.push(`  remote=${JSON.stringify(remote)}`);
    }
    lines.push(`  state=${JSON.stringify(pod.acState ?? null)}`);
    lines.push(`  connection=${JSON.stringify(pod.connectionStatus ?? null)} measuredSecondsAgo=${pod.measurements?.time?.secondsAgo ?? '?'}`);
    lines.push(`  measures=${Object.keys(pod.measurements ?? {}).join(',')} sensors=${d.sensors.length}`);
    lines.push(`  localLink=${local[d.id] ? `${local[d.id].shape ?? '?'} answering=${beat?.local?.[d.id] ?? '?'}` : 'none'} homekit=${Boolean(pod.homekitSupported)}`);
    if (entry?.via || entry?.matterGroup === false) {
      lines.push(`  shownThrough=${entry.via ?? 'as all'} matterPartsInOne=${entry.matterGroup !== false}`);
    }
    const waiting = beat?.unconfirmed?.[d.id];
    if (waiting) {
      lines.push(`  notConfirmedYet: "${waiting.change}" taken on the home network at ${new Date(waiting.at).toISOString()} while Sensibo could not confirm the device online; Sensibo has not reported it yet`);
    }
    const drawn = (beat?.drawnWrong ?? []).find((x) => String(x.id) === String(d.id));
    if (drawn) {
      lines.push(`  drawnInHomeAppBy=another part (${drawn.as}), not the main one: its number is higher; "Refresh the Home app" in the settings puts it right`);
    }
    if (beat?.drops?.[d.id]) {
      lines.push(`  homeNetworkDropsSinceStart=${beat.drops[d.id]}`);
    }
    if (beat?.routes?.[d.id]) {
      lines.push(`  lastCommandWent=${beat.routes[d.id]}`);
    }
    if (beat?.offers?.[d.id]) {
      lines.push(`  offersLocally=${beat.offers[d.id]}`);
    }
    lines.push(`  parts=${d.parts.map((p) => p.key).join(',')} ticks=${JSON.stringify(entry?.features ?? {})} added=${Boolean(entry && entry.enabled !== false)}`);
  }
  // A local link's keys never go into the report.
  return redact(lines.join('\n'), [key, ...Object.values(local).flatMap((r) => [r.pairing?.ltsk, r.pairing?.ltpk, r.pairing?.accessoryLtpk])]);
}
