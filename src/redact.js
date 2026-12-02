/** A short, safe form of an ID for logs. */
export const shortId = (id) => String(id ?? '').slice(0, 4) + '…';

/** Removes anything that looks like an API key from a text before it is logged or downloaded. */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (s && String(s).length >= 6) {
      out = out.split(String(s)).join('[removed]');
    }
  }
  return out.replace(/apiKey=[^&\s"']+/gi, 'apiKey=[removed]');
}
