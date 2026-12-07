import { isIP } from 'node:net';

// One external /28 bridge joins three apps, three independent databases, and
// authoritative DNS. All addresses are explicit to prevent dynamic database
// allocation from consuming an app address before its project starts.
// This module does not select subnets or mutate Docker.
export function planDnsEnvironment({
  network,
  subnet,
  gateway,
  dnsAddress,
  image,
  nodes,
}) {
  if (!/^[a-z][a-z0-9_-]{1,40}$/.test(network) || network === 'soms')
    throw new Error('Invalid test network name');
  if (!/^\d+\.\d+\.\d+\.\d+\/28$/.test(subnet))
    throw new Error('Explicit IPv4 /28 required');
  const number = (address) => {
    if (isIP(address) !== 4) throw new Error('IPv4 address required');
    return address
      .split('.')
      .reduce((value, octet) => value * 256 + Number(octet), 0);
  };
  const base = number(subnet.split('/')[0]);
  if (base % 16) throw new Error('Subnet must be aligned');
  if (
    typeof image !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/.test(image)
  )
    throw new Error('Explicit DNS image required');
  if (!Array.isArray(nodes) || nodes.length !== 3)
    throw new Error('Three app endpoints required');
  const used = new Set();
  for (const address of [
    gateway,
    dnsAddress,
    ...nodes.flatMap((node) => [node.address, node.databaseAddress]),
  ]) {
    const value = number(address);
    if (value <= base || value >= base + 15 || used.has(value))
      throw new Error('Addresses must be distinct usable members of the /28');
    used.add(value);
  }
  const names = new Set();
  for (const node of nodes) {
    if (
      typeof node.domain !== 'string' ||
      node.domain.length > 253 ||
      node.domain === 'ns.test' ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/.test(node.domain) ||
      names.has(node.domain)
    ) {
      throw new Error('Distinct lowercase .test domains required');
    }
    names.add(node.domain);
  }
  // The bootstrap and single-port listener is 7667 inside each app. Host port
  // mappings are solely for operator access, never used in these SRV records.
  const zone = [
    '$ORIGIN test.',
    '$TTL 30',
    '@ IN SOA ns.test. hostmaster.test. ( 1 30 30 60 30 )',
    '@ IN NS ns.test.',
    `ns IN A ${dnsAddress}`,
    ...nodes.flatMap((node) => [
      `${node.domain}. IN A ${node.address}`,
      `_somfp._tcp.${node.domain}. IN SRV 0 0 7667 ${node.domain}.`,
    ]),
    '',
  ].join('\n');
  // No fallback to public or host DNS for the test zone, and no host port 53.
  const corefile = 'test:53 {\n  file /zones/test.zone test\n  errors\n}\n';
  const networkConfig = { external: true, name: network };
  return {
    corefile,
    zone,
    networkCreateArgs: [
      'network',
      'create',
      '--driver',
      'bridge',
      '--subnet',
      subnet,
      '--gateway',
      gateway,
      network,
    ],
    // Relative files belong to a dedicated DNS project directory.
    compose: {
      name: `${network}-dns`,
      services: {
        dns: {
          image,
          command: ['-conf', '/Corefile'],
          volumes: [
            {
              type: 'bind',
              source: './Corefile',
              target: '/Corefile',
              read_only: true,
              bind: { create_host_path: false },
            },
            {
              type: 'bind',
              source: './test.zone',
              target: '/zones/test.zone',
              read_only: true,
              bind: { create_host_path: false },
            },
          ],
          networks: { acceptance: { ipv4_address: dnsAddress } },
        },
      },
      networks: { acceptance: networkConfig },
    },
    appOverrides: nodes.map((node) => ({
      domain: node.domain,
      compose: {
        services: {
          app: {
            dns: [dnsAddress],
            networks: { acceptance: { ipv4_address: node.address } },
          },
        },
        networks: { acceptance: networkConfig },
      },
    })),
  };
}
