/**
 * Modified UTF-7 (RFC 3501 section 5.1.3). SOGo's saveAction stores mail label keys lowercased and,
 * when a key is not 7-bit safe, IMAP-folder-name encoded (UIxPreferences.m, "We sanitize mail labels").
 */

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+,';
const PRINTABLE_MIN = 0x20;
const PRINTABLE_MAX = 0x7e;

function encodeRun(run) {
  const bytes = [];
  for (let index = 0; index < run.length; index += 1) {
    const unit = run.charCodeAt(index);
    bytes.push(unit >> 8, unit & 0xff);
  }
  let out = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const b = bytes[index + 1];
    const c = bytes[index + 2];
    out += BASE64[a >> 2];
    out += BASE64[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += BASE64[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += BASE64[c & 63];
  }
  return `&${out}-`;
}

/** Encodes a name for use as an IMAP folder / keyword name. */
export function encodeImapName(text) {
  let out = '';
  let run = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    const printable = code >= PRINTABLE_MIN && code <= PRINTABLE_MAX;
    if (printable) {
      if (run !== '') {
        out += encodeRun(run);
        run = '';
      }
      out += char === '&' ? '&-' : char;
    } else {
      run += char;
    }
  }
  if (run !== '') out += encodeRun(run);
  return out;
}

/** True when every character is 7-bit ASCII. */
export function is7bitSafe(text) {
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) > 0x7f) return false;
  }
  return true;
}
