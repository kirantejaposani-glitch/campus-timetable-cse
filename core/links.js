// Request and reply files carried inside a web link, so an HOD can send them in an ordinary
// email with nothing to attach. The file is compressed and put after "#" in the address: the
// part after "#" stays in the browser and is never sent to the web server.

const toB64url = (bytes) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64url = (text) => {
  const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

async function pipe(bytes, stream) {
  const out = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function packFile(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return toB64url(await pipe(bytes, new CompressionStream("deflate-raw")));
}

export async function unpackFile(text) {
  try {
    const bytes = await pipe(fromB64url(text), new DecompressionStream("deflate-raw"));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

// kind is "request" or "reply"; base is the receiving site's address.
export async function fileLink(base, kind, obj) {
  const url = new URL(base);
  url.hash = `${kind}=${await packFile(obj)}`;
  return url.toString();
}

// Reads "#request=..." or "#reply=..." from an address's hash part.
export async function readFileLink(hash) {
  const m = /^#?(request|reply)=([A-Za-z0-9_-]+)$/.exec(hash ?? "");
  if (!m) return null;
  const file = await unpackFile(m[2]);
  return file ? { kind: m[1], file } : { kind: m[1], file: null };
}

// An email the HOD sends from their own mail. Nothing here sends anything.
export function emailDraft({ to, subject, body }) {
  const q = (s) => encodeURIComponent(s);
  return {
    to, subject, body,
    gmail: `https://mail.google.com/mail/?view=cm&fs=1&to=${q(to ?? "")}&su=${q(subject)}&body=${q(body)}`,
    mailto: `mailto:${q(to ?? "")}?subject=${q(subject)}&body=${q(body)}`,
  };
}
