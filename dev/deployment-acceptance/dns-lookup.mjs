import { deploymentDnsResolver } from './dns.mjs';

// Node HTTPS lookup adapter backed by the same explicit resolver as SRV checks.
// The URL hostname remains unchanged for SNI and certificate verification.
export function createDeploymentLookup(
  server,
  resolver = deploymentDnsResolver(server),
) {
  return (hostname, options, callback) => {
    const family =
      typeof options === 'number' ? options : (options?.family ?? 0);
    const all = typeof options === 'object' && options.all;
    const read = async (method, family) => {
      try {
        return (await method(hostname)).map((address) => ({ address, family }));
      } catch (error) {
        if (['ENODATA', 'ENOTFOUND'].includes(error.code)) return [];
        throw error;
      }
    };
    if (![0, 4, 6].includes(family)) {
      callback(new Error('Unsupported DNS address family'));
      return;
    }
    Promise.all([
      family === 6 ? [] : read(resolver.ipv4, 4),
      family === 4 ? [] : read(resolver.ipv6, 6),
    ]).then(
      (groups) => {
        const addresses = groups.flat();
        if (!addresses.length) {
          callback(
            Object.assign(new Error('No address from test DNS'), {
              code: 'ENOTFOUND',
            }),
          );
        } else if (all) callback(null, addresses);
        else callback(null, addresses[0].address, addresses[0].family);
      },
      (error) => callback(error),
    );
  };
}
