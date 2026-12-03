import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { FetchedResource } from '../interfaces/material.interface';
import { isPublicAddress } from './address-policy';

export class FetchRefused extends Error {}

export interface SafeFetchOptions {
  /** Content types accepted (prefix match, e.g. "text/html", "image/"). */
  accept: readonly string[];
  /** Most bytes read, after decompression. */
  maxBytes: number;
  timeoutMs?: number;
  maxRedirects?: number;
  allowLoopback?: boolean;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; MorseLinkPreview/1.0)';

/** http(s) only, no credentials in the URL, standard ports (any port for loopback in tests). */
export function checkUrl(raw: string, allowLoopback = false): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchRefused('Not a URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FetchRefused('Only http and https');
  }
  if (url.username || url.password)
    throw new FetchRefused('Credentials in URL');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host, allowLoopback)) {
    throw new FetchRefused('Address not allowed');
  }
  const loopbackTest = allowLoopback && isIP(host) !== 0;
  if (url.port !== '' && !loopbackTest)
    throw new FetchRefused('Port not allowed');
  return url;
}

/**
 * Resolves the host and refuses it if ANY of its addresses is not public; the connection then
 * goes to the address checked here (no second DNS lookup an attacker could answer differently).
 */
function guardedLookup(allowLoopback: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(
      hostname,
      { all: true, family: options.family },
      (err, addresses) => {
        if (err) return callback(err, '', 0);
        const list = addresses as { address: string; family: number }[];
        if (
          list.length === 0 ||
          list.some((a) => !isPublicAddress(a.address, allowLoopback))
        ) {
          return callback(new FetchRefused('Address not allowed'), '', 0);
        }
        if (options.all)
          return (callback as unknown as (e: null, a: typeof list) => void)(
            null,
            list,
          );
        callback(null, list[0].address, list[0].family);
      },
    );
  };
}

/**
 * GET a public web resource for a preview, defensively: public addresses only (checked again on
 * every redirect), no cookies, a short timeout, a size cap that also holds for compressed
 * responses (no zip bombs), and only the content types asked for.
 */
export async function safeFetch(
  rawUrl: string,
  options: SafeFetchOptions,
): Promise<FetchedResource> {
  const allowLoopback = options.allowLoopback ?? false;
  const deadline = AbortSignal.timeout(options.timeoutMs ?? 5000);
  let url = checkUrl(rawUrl, allowLoopback);

  for (let redirects = 0; ; redirects++) {
    const res = await request(url, allowLoopback, deadline);
    const status = res.statusCode ?? 0;
    if ([301, 302, 303, 307, 308].includes(status)) {
      res.resume();
      const location = res.headers.location;
      if (!location || redirects >= (options.maxRedirects ?? 3)) {
        throw new FetchRefused('Too many redirects');
      }
      url = checkUrl(new URL(location, url).toString(), allowLoopback);
      continue;
    }
    if (status !== 200) {
      res.resume();
      throw new FetchRefused(`Status ${status}`);
    }
    const contentType = (res.headers['content-type'] ?? '').toLowerCase();
    if (!options.accept.some((t) => contentType.startsWith(t))) {
      res.destroy();
      throw new FetchRefused('Content type not accepted');
    }
    const declared = Number(res.headers['content-length']);
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      res.destroy();
      throw new FetchRefused('Too large');
    }
    const body = await readCapped(decode(res), options.maxBytes, deadline);
    return { url: url.toString(), contentType, body };
  }
}

function request(
  url: URL,
  allowLoopback: boolean,
  signal: AbortSignal,
): Promise<http.IncomingMessage> {
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(
      url,
      {
        lookup: guardedLookup(allowLoopback),
        signal,
        headers: {
          'user-agent': USER_AGENT,
          accept: '*/*',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'ru,en;q=0.8',
        },
        // A fresh connection every time: nothing pooled between users' links.
        agent: false,
      },
      resolve,
    );
    req.on('error', reject);
  });
}

function decode(res: http.IncomingMessage): Readable {
  switch ((res.headers['content-encoding'] ?? '').toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return res.pipe(zlib.createGunzip());
    case 'deflate':
      return res.pipe(zlib.createInflate());
    case 'br':
      return res.pipe(zlib.createBrotliDecompress());
    case '':
    case 'identity':
      return res;
    default:
      res.destroy();
      throw new FetchRefused('Unknown encoding');
  }
}

async function readCapped(
  stream: Readable,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  const onAbort = () => stream.destroy(new FetchRefused('Timed out'));
  signal.addEventListener('abort', onAbort);
  try {
    for await (const chunk of stream) {
      total += (chunk as Buffer).length;
      if (total > maxBytes) {
        stream.destroy();
        throw new FetchRefused('Too large');
      }
      chunks.push(chunk as Buffer);
    }
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
  return Buffer.concat(chunks);
}
