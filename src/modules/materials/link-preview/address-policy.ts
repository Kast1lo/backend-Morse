import { BlockList, isIP } from 'node:net';

/**
 * Addresses a link preview may never connect to: this host, private networks, cloud metadata
 * (169.254.169.254), carrier NAT, multicast, documentation and reserved ranges, and IPv6
 * forms that lead back to IPv4 (mapped, NAT64, 6to4, Teredo). Otherwise anyone could make the
 * server read its own internal services by posting a link (SSRF).
 */
// Separate lists: a BlockList also matches IPv4 addresses against IPv6 ::ffff: rules.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED_V6.addSubnet(net, prefix, 'ipv6');
}

const LOOPBACK_V4 = new BlockList();
LOOPBACK_V4.addSubnet('127.0.0.0', 8, 'ipv4');

/** "::ffff:10.0.0.1" → "10.0.0.1": checked as the IPv4 address it really is. */
function unmap(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped ? mapped[1] : address;
}

/**
 * True if the address is a public unicast one. `allowLoopback` (tests only) also lets
 * 127.0.0.0/8 and ::1 through, nothing else.
 */
export function isPublicAddress(
  address: string,
  allowLoopback = false,
): boolean {
  const ip = unmap(address.replace(/^\[|\]$/g, '').split('%')[0]);
  const family = isIP(ip);
  if (family === 0) return false;
  if (family === 4) {
    if (allowLoopback && LOOPBACK_V4.check(ip, 'ipv4')) return true;
    return !BLOCKED_V4.check(ip, 'ipv4');
  }
  if (allowLoopback && ip === '::1') return true;
  // Mapped IPv4 in hex form (::ffff:7f00:1) is caught by ::ffff:0:0/96 here.
  return !BLOCKED_V6.check(ip, 'ipv6');
}
