import type { Context } from "hono";
import { getConnInfo } from "hono/bun";
import { BlockList, isIP, isIPv6 } from "node:net";

// Cloudflare's published addresses, which change rarely
const CLOUDFLARE_NETWORKS: Array<[string, number]> = [
  ["103.21.244.0", 22],
  ["103.22.200.0", 22],
  ["103.31.4.0", 22],
  ["104.16.0.0", 13],
  ["104.24.0.0", 14],
  ["108.162.192.0", 18],
  ["131.0.72.0", 22],
  ["141.101.64.0", 18],
  ["162.158.0.0", 15],
  ["172.64.0.0", 13],
  ["173.245.48.0", 20],
  ["188.114.96.0", 20],
  ["190.93.240.0", 20],
  ["197.234.240.0", 22],
  ["198.41.128.0", 17],
  ["2400:cb00::", 32],
  ["2405:8100::", 32],
  ["2405:b500::", 32],
  ["2606:4700::", 32],
  ["2803:f800::", 32],
  ["2a06:98c0::", 29],
  ["2c0f:f248::", 32],
];

const cloudflare = new BlockList();
CLOUDFLARE_NETWORKS.forEach(([network, prefix]) => cloudflare.addSubnet(network, prefix, isIPv6(network) ? "ipv6" : "ipv4"));

const isCloudflareAddress = (address: string) => {
  // A connection over IPv6 can report an IPv4 address as `::ffff:a.b.c.d`
  const unmapped = address.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
  const family = isIP(unmapped);

  return family !== 0 && cloudflare.check(unmapped, family === 6 ? "ipv6" : "ipv4");
};

// The address the app, or the proxy in front of it, was connected from
const getPeerAddress = (c: Context): string | null => {
  const header = process.env.CLIENT_IP_HEADER;
  if (header) {
    // A proxy adds the address it was connected from after whatever the client sent
    return c.req.header(header)?.split(",").at(-1)?.trim() || null;
  }

  try {
    return getConnInfo(c).remote.address ?? null;
  } catch {
    // A request that didn't come through the server, such as in a test
    return null;
  }
};

/**
 * The address the request came from. Behind a proxy, `CLIENT_IP_HEADER` names the
 * header the proxy puts the address it was connected from in, such as
 * `x-forwarded-for` behind kamal-proxy, and only its last entry is read, since a
 * client can set any header itself. Without it, the address of the connection.
 *
 * When that address is one of Cloudflare's, the request came through Cloudflare,
 * which reports the client's own address in `cf-connecting-ip` and replaces any
 * value the client sent. From any other address the header is ignored: a client
 * that connects to the server directly could put any address in it, and get
 * around every limit counted per address.
 *
 * @see https://developers.cloudflare.com/fundamentals/reference/http-headers/#cf-connecting-ip
 * @see https://www.cloudflare.com/ips/
 */
export const getClientIp = (c: Context): string | null => {
  const peer = getPeerAddress(c);
  const forwarded = peer && isCloudflareAddress(peer) ? c.req.header("cf-connecting-ip")?.trim() : undefined;

  return forwarded || peer;
};

// The first four groups of an IPv6 address, which one connection usually gets all of
const ipv6Network = (address: string) => {
  const [head = "", tail] = address.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const groups = tail === undefined ? headGroups : [...headGroups, ...Array(8 - headGroups.length - tailGroups.length).fill("0"), ...tailGroups];

  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
};

/**
 * The client's address to count requests per: an IPv6 address by its /64 network,
 * since one subscriber usually gets a whole /64 and could otherwise use a new
 * address for every request.
 */
export const getClientNetwork = (c: Context): string | null => {
  const address = getClientIp(c);

  return address && isIPv6(address) && !address.includes(".") ? ipv6Network(address) : address;
};
