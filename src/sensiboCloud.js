import { API_BASE } from './settings.js';
import { redact } from './redact.js';

/** An error the owner can act on. `kind`: key (wrong or revoked key), busy (asked too often), away (no answer). */
export class CloudError extends Error {
  constructor(message, kind, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

const POD_FIELDS = '*';

/**
 * Sensibo's cloud API. One instance per API key. Every call has a time limit and never puts
 * the key in an error message.
 */
/** Sensibo can accept a command and still report that the device did not take it. That is a refusal, not a success. */
function taken(result) {
  if (String(result?.status ?? '').toLowerCase() === 'failed') {
    throw new CloudError(`The device did not take the command (${result.failureReason ?? 'no reason given'}).`, 'refused');
  }
  return result;
}

/**
 * How a credential travels. An API key goes in Sensibo's own header; a sign-in token (kept as
 * "Bearer …") goes the way Sensibo's apps send theirs. Neither is ever put in an address.
 */
export function authHeaders(credential) {
  return /^Bearer /.test(credential) ? { Authorization: credential } : { 'X-Api-Key': credential };
}

const SIGN_IN_URL = 'https://home.sensibo.com/o/token/';
// The public client id of Sensibo's own apps, as other open-source integrations use it. Not a secret.
const SIGN_IN_CLIENT = 'bcrEwCG2mZTvm1vFJOD51DNdJHEaRemMitH1gCWc';

/**
 * Signs in with the account's email and password, the way Sensibo's apps do. Sensibo documents API keys
 * only, so this way may stop working if Sensibo changes it. The password is used for this one request
 * and kept nowhere; what comes back is a token.
 * @returns {Promise<{credential: string, until: number|null}>}
 */
export async function signIn(email, password, options = {}) {
  const doFetch = options.fetch ?? globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? 15_000);
  let res;
  try {
    res = await doFetch(SIGN_IN_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ username: String(email).trim(), password: String(password), grant_type: 'password', client_id: SIGN_IN_CLIENT, scope: 'read write' }).toString(),
    });
  } catch {
    throw new CloudError('Sensibo did not answer the sign-in.', 'away');
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  try {
    data = await res.json();
  } catch { /* handled below */ }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new CloudError('Sensibo did not accept the email and password.', 'login', res.status);
  }
  if (!res.ok || !data?.access_token) {
    throw new CloudError(`Sensibo's sign-in answered HTTP ${res.status}.`, res.status === 429 ? 'busy' : 'away', res.status);
  }
  const seconds = Number(data.expires_in);
  return { credential: `Bearer ${data.access_token}`, until: Number.isFinite(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : null };
}

export class SensiboCloud {
  /** @param {string} apiKey @param {{fetch?: typeof fetch, base?: string, timeoutMs?: number}} [options] */
  constructor(apiKey, options = {}) {
    this.apiKey = String(apiKey ?? '').trim();
    this.fetch = options.fetch ?? globalThis.fetch;
    this.base = options.base ?? API_BASE;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    // A command is given up before Apple Home's own limit (about 10 s), so the tile answers and, in Local
    // first, the home network can still carry it; reading may take longer.
    this.commandTimeoutMs = Math.min(this.timeoutMs, options.commandTimeoutMs ?? 8_000);
  }

  async #call(method, path, body, query = {}) {
    if (!this.apiKey) {
      throw new CloudError('No API key yet.', 'key');
    }
    // The timer lives under version 1 of the API; everything else under version 2.
    const url = new URL((path.includes('/timer') ? this.base.replace(/\/v2$/, '/v1') : this.base) + path);
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), method === 'GET' ? this.timeoutMs : this.commandTimeoutMs);
    let res;
    try {
      res = await this.fetch(url, {
        method,
        signal: ctrl.signal,
        // The key travels in a header, as Sensibo recommends, so it never appears in an address.
        headers: { ...authHeaders(this.apiKey), Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      throw new CloudError(`Sensibo did not answer (${redact(err?.cause?.code ?? err?.name ?? err?.message, [this.apiKey, this.apiKey.replace(/^Bearer /, '')])}).`, 'away');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) {
      throw new CloudError('Sensibo refused the API key.', 'key', res.status);
    }
    if (res.status === 429 || res.status === 503) {
      const err = new CloudError('Sensibo asks to wait; trying again later.', 'busy', res.status);
      err.retryAfterMs = (Number(res.headers?.get?.('retry-after')) || 60) * 1000;
      throw err;
    }
    let data = null;
    try {
      data = await res.json();
    } catch { /* not JSON: handled below */ }
    if (!res.ok || !data || data.status !== 'success') {
      const why = data?.reason ?? data?.message ?? data?.failureReason ?? `HTTP ${res.status}`;
      if (/TooManyPendingCommands/i.test(String(why))) {
        // Sensibo keeps commands for a device that has not picked them up; they may still reach it later.
        throw new CloudError('Sensibo still holds earlier commands the device has not picked up yet (TooManyPendingCommands)', 'pending', res.status);
      }
      throw new CloudError(`Sensibo answered: ${redact(why, [this.apiKey, this.apiKey.replace(/^Bearer /, '')])}`, res.status >= 500 ? 'away' : 'refused', res.status);
    }
    return data.result;
  }

  /** Every device of the account with everything about it. */
  pods() {
    return this.#call('GET', '/users/me/pods', null, { fields: POD_FIELDS });
  }

  /** One device with everything about it. */
  pod(id) {
    return this.#call('GET', `/pods/${id}`, null, { fields: POD_FIELDS });
  }

  /** The whole state of the air conditioner in one command (one beep). */
  async setAcState(id, acState) {
    return taken(await this.#call('POST', `/pods/${id}/acStates`, { acState }));
  }

  /** The newest entries in the device's command history, newest first (used by the speed test). */
  async recentAcStates(id, limit = 5) {
    const r = await this.#call('GET', `/pods/${id}/acStates`, null, { limit, fields: 'id,status,reason,failureReason' });
    return Array.isArray(r) ? r : [];
  }

  /** One part of the state alone (the light, say), the way Sensibo's own apps change it. */
  async setAcProperty(id, name, value) {
    return taken(await this.#call('PATCH', `/pods/${id}/acStates/${name}`, { newValue: value }));
  }

  /** Tell Sensibo the AC is really on or off, without sending it a command. */
  assumePower(id, currentAcState, on) {
    return this.#call('PATCH', `/pods/${id}/acStates/on`, { currentAcState, newValue: on, reason: 'StateCorrectionByUser' });
  }

  setClimateReact(id, enabled) {
    return this.#call('PUT', `/pods/${id}/smartmode`, { enabled });
  }

  /** Climate React's limits and what it does at each: {enabled, lowTemperatureThreshold, lowTemperatureState, highTemperatureThreshold, highTemperatureState}. */
  setClimateReactConfig(id, config) {
    return this.#call('POST', `/pods/${id}/smartmode`, config);
  }

  /** Correction added to the device's own readings: {temperature} and/or {humidity}. */
  setCalibration(id, values) {
    return this.#call('POST', `/pods/${id}/calibration/`, values);
  }

  /** Pure Boost with its options kept: {enabled, sensitivity: 'N' | 'S', …}. */
  setPureBoostConfig(id, config) {
    return this.#call('PUT', `/pods/${id}/pureboost`, config);
  }

  setPureBoost(id, enabled) {
    return this.#call('PUT', `/pods/${id}/pureboost`, { enabled });
  }

  /** A timer that flips the AC's power after some minutes. */
  setTimer(id, minutesFromNow, acState) {
    return this.#call('PUT', `/pods/${id}/timer/`, { minutesFromNow, acState });
  }

  clearTimer(id) {
    return this.#call('DELETE', `/pods/${id}/timer/`);
  }

  resetFilter(id) {
    return this.#call('DELETE', `/pods/${id}/cleanFiltersNotification`);
  }
}
