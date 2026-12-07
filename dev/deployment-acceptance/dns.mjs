import { Resolver, resolve4, resolve6, resolveSrv } from 'node:dns/promises';

export function deploymentDnsResolver(server) {
  if (isIP(server) !== 4)
    throw new Error('Explicit test DNS IPv4 address required');
  const resolver = new Resolver({ timeout: 2000, tries: 2 });
  resolver.setServers([server]);
  return {
    srv: resolver.resolveSrv.bind(resolver),
    ipv4: resolver.resolve4.bind(resolver),
    ipv6: resolver.resolve6.bind(resolver),
  };
}
import { isIP } from 'node:net';

function hostname(value) {
  if (typeof value !== 'string') throw new Error('Expected a DNS hostname');
  const normalized = value.toLowerCase().replace(/\.$/, '');
  if (
    normalized.length > 253 ||
    !normalized.includes('.') ||
    !normalized
      .split('.')
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  ) {
    throw new Error('Expected a DNS hostname');
  }
  return normalized;
}

async function addressRecords(resolve, host) {
  try {
    return await resolve(host);
  } catch (error) {
    // An absent address family is valid; resolver failures are not absence.
    if (error.code === 'ENODATA' || error.code === 'ENOTFOUND') return [];
    throw error;
  }
}

// Strict isolated acceptance: every advertised SRV endpoint must be the
// reviewed endpoint, and every published address must be expected. This is DNS
// evidence only, not proof of reachability, certificate trust, or federation.
export async function verifyDeploymentDns(
  { domain, target, port, addresses },
  {
    srv = resolveSrv,
    ipv4 = resolve4,
    ipv6 = resolve6,
    timeoutMs = 10000,
  } = {},
) {
  domain = hostname(domain);
  target = hostname(target);
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Array.isArray(addresses) ||
    addresses.length === 0 ||
    addresses.some((address) => !isIP(address))
  ) {
    throw new Error(
      'Explicit valid port and expected IP addresses are required',
    );
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
    throw new Error('Invalid DNS timeout');
  const canonicalIp = (address) =>
    isIP(address) === 6 ? new URL(`http://[${address}]`).hostname : address;
  const expected = new Set(addresses.map(canonicalIp));
  let timer;
  try {
    const work = async () => {
      const records = await srv(`_somfp._tcp.${domain}`);
      if (
        !records.length ||
        records.some(
          (record) => hostname(record.name) !== target || record.port !== port,
        )
      ) {
        throw new Error('SRV records do not match the reviewed endpoint');
      }
      const [a, aaaa] = await Promise.all([
        addressRecords(ipv4, target),
        addressRecords(ipv6, target),
      ]);
      const actual = new Set([...a, ...aaaa].map(canonicalIp));
      if (
        !actual.size ||
        actual.size !== expected.size ||
        [...actual].some((address) => !expected.has(address))
      ) {
        throw new Error('DNS addresses do not match the reviewed endpoint');
      }
      return {
        domain,
        target,
        port,
        addresses: [...a, ...aaaa],
        dnsVerified: true,
        connectivityVerified: false,
      };
    };
    return await Promise.race([
      work(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('DNS verification timed out')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
