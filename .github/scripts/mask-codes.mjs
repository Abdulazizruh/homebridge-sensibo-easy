/**
 * Pairing codes and Sensibo keys pasted into an issue or a comment are replaced with stars.
 *
 * Homebridge prints the HomeKit setup code of every bridge and TV in its log, and a pasted log
 * carries it onto a public page. This runs on every new or edited issue and comment and rewrites
 * the text where it finds one. It prints how many it replaced, never the text.
 *
 * What it cannot do: the text as first written stays in the comment's edit history until the
 * repository owner deletes that revision, and the notification e-mails had already gone out.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const RULES = [
  // HomeKit setup payload, as in a QR code: X-HM://0123ABCDE
  [/X-HM:\/\/[0-9A-Za-z]{6,}/g, 'X-HM://*********'],
  // Matter QR payload: MT:Y.K90AFN00KA0648G00
  [/\bMT:[0-9A-Z.\-]{10,}/g, 'MT:**********'],
  // HomeKit setup code: 123-45-678
  [/(?<![\d-])\d{3}-\d{2}-\d{3}(?![\d-])/g, '***-**-***'],
  // Matter manual pairing code: 1234-567-8901
  [/(?<![\d-])\d{4}-\d{3}-\d{4}(?![\d-])/g, '****-***-****'],
  // A code written without dashes, right after its label: "Setup Code: 12345678"
  [/((?:setup|pairing|pin)[ _-]?code\b[^0-9\n*]{0,12})\d[\d ]{6,22}\d/gi, '$1********'],
  // Sensibo: an API key after its label, as in a web address or a pasted file: apiKey=AbCd…, "apiKey": "AbCd…"
  [/(\bapi[ _-]?key\b["']?\s*[:=]\s*["']?)[0-9A-Za-z]{16,}/gi, '$1********'],
  // Sensibo: the token of a sign-in with e-mail and password: Bearer AbCd…
  [/(\bBearer\s+)[0-9A-Za-z._~+\/-]{16,}=*/g, '$1********'],
];

/** The text with every pairing code and key replaced, and how many were replaced. */
export function maskCodes(text) {
  let count = 0;
  let out = String(text ?? '');
  for (const [pattern, stars] of RULES) {
    out = out.replace(pattern, (...found) => {
      count += 1;
      return stars.replace('$1', found[1] ?? '');
    });
  }
  return { text: out, count };
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const repo = process.env.GITHUB_REPOSITORY;
  const api = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  const comment = event.comment;
  const target = comment
    ? { url: `${api}/repos/${repo}/issues/comments/${comment.id}`, fields: { body: comment.body } }
    : { url: `${api}/repos/${repo}/issues/${event.issue.number}`, fields: { title: event.issue.title, body: event.issue.body } };
  const change = {};
  let total = 0;
  for (const [name, value] of Object.entries(target.fields)) {
    const { text, count } = maskCodes(value);
    if (count > 0) {
      change[name] = text;
      total += count;
    }
  }
  if (total === 0) {
    console.log('No pairing code or key found.');
    return;
  }
  const res = await fetch(target.url, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify(change),
  });
  if (!res.ok) {
    throw new Error(`The text could not be rewritten (HTTP ${res.status}).`);
  }
  console.log(`Replaced ${total} pairing code${total === 1 ? '' : 's'} or key${total === 1 ? '' : 's'} with stars.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}
