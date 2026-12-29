// Herdr provides raw text but no verified link.path on another machine.
// Resolve only Unix file paths. Never interpret a link as a command or URL.
export function remotePath(link,cwd,userHome) {
  let raw = link.raw || '';
  if (raw.startsWith('file://')) {
    if (!/^file:\/\/(?:localhost)?\//.test(raw)) return null;
    try { raw = decodeURIComponent(raw.replace(/^file:\/\/(?:localhost)?/,'')); }
    catch { return null; }
  } else {
    if (link.line) raw = raw.replace(/(?::\d+(?::\d+|[-–]\d+)?|#L\d+(?:-L?\d+)?)$/,'');
    if (raw.startsWith('~/') && userHome?.startsWith('/')) raw = userHome.replace(/\/+$/,'') + raw.slice(1);
    if (/^[a-z][\w+.-]*:|^~/i.test(raw)) return null;
  }
  if (!raw || /[\x00-\x1f\x7f]/.test(raw) || raw.startsWith('//')) return null;
  if (!raw.startsWith('/')) {
    if (!cwd?.startsWith('/') || /[\x00-\x1f\x7f]/.test(cwd)) return null;
    raw = cwd.replace(/\/+$/,'') + '/' + raw;
  }
  return raw;
}

// A 5 MiB image leaves room for base64 wrapping below Herdr's 8 MiB exec limit.
// Pass the path as a separate, quoted positional argument on both macOS and Linux.
const maxBytes = 5 * 1024 * 1024;
const readImage = 'test -f "$1" && n=$(wc -c < "$1") || exit 1\n' +
  'test "$n" -le "$2" || exit 2\nprintf "%s\\n" "$n"\nbase64 < "$1"';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function decodeImage(data,size) {
  if (!(Number.isInteger(size) && size > 0 && size <= maxBytes)) return null;
  const bytes = new Uint8Array(size);
  let buffer = 0, bits = 0, n = 0;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (c === '\n' || c === '\r') continue;
    if (c === '=') {
      if (!/^={1,2}[\r\n]*$/.test(data.slice(i))) return null;
      break;
    }
    const v = alphabet.indexOf(c);
    if (v < 0) return null;
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      if (n >= size) return null;
      bytes[n++] = buffer >> bits;
    }
  }
  return n === size ? bytes : null;
}

export async function remoteImage(machine,file,exec) {
  if (!machine || !file.startsWith('/')) throw Error('Missing remote file');
  const res = await exec('sh',['-c',readImage,'sheet-preview',file,String(maxBytes)],{on:machine,timeout:15000});
  if (res.code === 2) throw Error('Image exceeds 5 MiB');
  if (res.code !== 0) throw Error('Cannot read image on '+machine);
  const line = res.stdout.indexOf('\n');
  const bytes = decodeImage(res.stdout.slice(line+1),Number(res.stdout.slice(0,line)));
  if (bytes) {
    const prefix = String.fromCharCode(...bytes.slice(0,12));
    const n = bytes.length;
    const tag = start => String.fromCharCode(...bytes.slice(start,start+4));
    if (n >= 45 && prefix.startsWith('\x89PNG\r\n\x1a\n') && tag(12) === 'IHDR' &&
        tag(n-8) === 'IEND' && bytes.slice(16,20).some(Boolean) && bytes.slice(20,24).some(Boolean))
      return {bytes,ext:'png'};
    if (n >= 32 && prefix.startsWith('\xff\xd8\xff') && bytes[n-2] === 255 && bytes[n-1] === 217)
      return {bytes,ext:'jpg'};
    if (n >= 20 && (prefix.startsWith('GIF89a') || prefix.startsWith('GIF87a')) && bytes[n-1] === 59)
      return {bytes,ext:'gif'};
    if (n >= 26 && prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP' &&
        new DataView(bytes.buffer).getUint32(4,true)+8 === n && /^VP8[ LX]$/.test(tag(12)))
      return {bytes,ext:'webp'};
  }
  throw Error('Incomplete or unsupported image');
}

export function lineRange(text,line,column) {
  let start = 0;
  for (let n = 1; n < line; n++) {
    const end = text.indexOf('\n',start);
    if (end < 0) return null;
    start = end + 1;
  }
  const next = text.indexOf('\n',start);
  const end = next < 0 ? text.length : text[next-1] === '\r' ? next-1 : next;
  return {start:Math.min(start + Math.max(0,(column || 1) - 1),end),end};
}
