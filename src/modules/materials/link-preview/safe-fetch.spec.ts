import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { checkUrl, FetchRefused, safeFetch } from './safe-fetch';

describe('checkUrl', () => {
  it('accepts public http(s) URLs on standard ports', () => {
    expect(checkUrl('https://example.com/a?b=1').hostname).toBe('example.com');
    expect(checkUrl('http://example.com:80/').port).toBe('');
  });

  it.each([
    'ftp://example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pw@example.com/',
    'https://example.com:8443/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://[::1]/',
    'http://169.254.169.254/',
    'not a url',
  ])('refuses %s', (url) => {
    expect(() => checkUrl(url)).toThrow(FetchRefused);
  });
});

describe('safeFetch (against a local server, loopback allowed as in tests)', () => {
  let server: Server;
  let base: string;
  const opts = {
    accept: ['text/html'],
    maxBytes: 1000,
    allowLoopback: true,
    timeoutMs: 2000,
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/ok') {
        res.setHeader('Content-Type', 'text/html');
        return res.end('<title>hi</title>');
      }
      if (req.url === '/hop') {
        res.statusCode = 302;
        res.setHeader('Location', '/ok');
        return res.end();
      }
      if (req.url === '/loop') {
        res.statusCode = 302;
        res.setHeader('Location', '/loop');
        return res.end();
      }
      if (req.url === '/inside') {
        res.statusCode = 301;
        res.setHeader('Location', 'http://192.168.0.1/');
        return res.end();
      }
      if (req.url === '/big') {
        res.setHeader('Content-Type', 'text/html');
        return res.end('x'.repeat(5000));
      }
      if (req.url === '/bomb') {
        res.setHeader('Content-Type', 'text/html');
        res.setHeader('Content-Encoding', 'gzip');
        return res.end(gzipSync(Buffer.alloc(1_000_000)));
      }
      if (req.url === '/json') {
        res.setHeader('Content-Type', 'application/json');
        return res.end('{}');
      }
      if (req.url === '/slow') {
        res.setHeader('Content-Type', 'text/html');
        res.write('<');
        return; // never ends
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('fetches, following a redirect', async () => {
    const res = await safeFetch(`${base}/hop`, opts);
    expect(res.body.toString()).toBe('<title>hi</title>');
    expect(res.url).toBe(`${base}/ok`);
  });

  it.each([
    ['endless redirects', '/loop'],
    ['a redirect into a private network', '/inside'],
    ['too large', '/big'],
    ['a compression bomb', '/bomb'],
    ['a content type not asked for', '/json'],
    ['an error status', '/missing'],
  ])('refuses %s', async (_name, path) => {
    await expect(safeFetch(`${base}${path}`, opts)).rejects.toThrow(
      FetchRefused,
    );
  });

  it('gives up on a server that never finishes', async () => {
    await expect(
      safeFetch(`${base}/slow`, { ...opts, timeoutMs: 300 }),
    ).rejects.toThrow();
  });

  it('without the test switch, loopback is refused before connecting', async () => {
    await expect(
      safeFetch(`${base}/ok`, { ...opts, allowLoopback: false }),
    ).rejects.toThrow(FetchRefused);
  });
});
