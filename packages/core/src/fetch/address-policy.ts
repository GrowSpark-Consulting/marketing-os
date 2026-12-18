/**
 * Which IP addresses the website reader may connect to (Week 2 plan day 9: "refuse private,
 * loopback, link-local and cloud-metadata IPs"). Only public unicast addresses are allowed:
 * everything in the IANA special-purpose registries below is refused, including the cloud metadata
 * addresses (169.254.169.254 and fd00:ec2::254 are link-local / unique-local; Alibaba's
 * 100.100.100.200 is in the shared 100.64.0.0/10 range).
 *
 * IPv6 forms that embed an IPv4 address (IPv4-mapped, IPv4-compatible, NAT64, 6to4, Teredo) are
 * refused outright: they could reach an internal IPv4 address through a translator.
 */
import { BlockList, isIP } from 'node:net';

// One list per family: a BlockList also matches IPv4 addresses against IPv6 subnets (as
// IPv4-mapped addresses), so a single list with ::/3 would refuse every IPv4 address.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();

// IPv4 (RFC 6890 and the IANA IPv4 special-purpose registry).
for (const [network, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // shared address space (CGNAT; Alibaba metadata 100.100.100.200)
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local (cloud metadata 169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments (incl. 192.0.0.192 Oracle metadata)
  ['192.0.2.0', 24], // documentation
  ['192.31.196.0', 24], // AS112
  ['192.52.193.0', 24], // AMT
  ['192.88.99.0', 24], // 6to4 relay anycast
  ['192.168.0.0', 16], // private
  ['192.175.48.0', 24], // AS112
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, and 255.255.255.255 broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, 'ipv4');
}

// IPv6 (IANA IPv6 special-purpose registry), plus everything outside global unicast 2000::/3.
for (const [network, prefix] of [
  ['::', 3], // ::, ::1, IPv4-compatible, IPv4-mapped (::ffff:0:0/96), 64:ff9b::/96 NAT64, 100::/64 discard
  ['2001::', 23], // IETF protocol assignments (Teredo 2001::/32, …)
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
  ['4000::', 2], // not global unicast (4000::/2 … 7fff)
  ['8000::', 1], // not global unicast: incl. fc00::/7 unique-local (fd00:ec2::254), fe80::/10, ff00::/8
] as const) {
  blockedV6.addSubnet(network, prefix, 'ipv6');
}

/**
 * True only for a public unicast IPv4 or IPv6 address. Anything that is not an IP address (or has a
 * zone ID such as fe80::1%eth0) is refused.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) return !blockedV6.check(address, 'ipv6');
  return false;
}
