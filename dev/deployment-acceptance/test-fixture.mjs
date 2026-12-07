export function sharedDns() {
  return {
    network: 'lab-shared',
    subnet: '192.0.2.0/28',
    gateway: '192.0.2.1',
    dnsAddress: '192.0.2.2',
    image: 'coredns/coredns:1.12.0',
    nodes: ['alpha', 'bravo', 'charlie'].map((name, i) => ({
      name,
      domain: `${name}.test`,
      address: `192.0.2.${i + 3}`,
      databaseAddress: `192.0.2.${i + 6}`,
    })),
  };
}
