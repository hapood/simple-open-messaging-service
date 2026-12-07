import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deploymentDnsResolver, verifyDeploymentDns } from './dns.mjs';

export function inspectDnsFiles(plan) {
  if (!plan.dns) return null;
  const parent = dirname(plan.nodes[0].root);
  if (plan.nodes.some((node) => dirname(node.root) !== parent)) {
    throw new Error('DNS deployment requires one lab parent');
  }
  const root = join(parent, 'dns');
  if (realpathSync(root) !== root)
    throw new Error('DNS directory must not use symlinks');
  const directory = lstatSync(root);
  if (
    !directory.isDirectory() ||
    directory.uid !== 0 ||
    (directory.mode & 0o7777) !== 0o700
  ) {
    throw new Error('DNS directory must be private and root-owned');
  }
  const expected = {
    Corefile: plan.dns.corefile,
    'test.zone': plan.dns.zone,
    'compose.yaml': `${JSON.stringify(plan.dns.compose, null, 2)}\n`,
  };
  for (const [name, contents] of Object.entries(expected)) {
    const path = join(root, name);
    const stat = lstatSync(path);
    const mode = name === 'compose.yaml' ? 0o600 : 0o644;
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      stat.uid !== 0 ||
      (stat.mode & 0o7777) !== mode ||
      readFileSync(path, 'utf8') !== contents
    ) {
      throw new Error(`DNS file differs from the reviewed layout: ${name}`);
    }
  }
  return { root, project: plan.dns.compose.name };
}

// Queries the explicit DNS address from the runner. The runner must be able to
// reach the acceptance bridge; never fall back to host DNS or publish port 53.
export async function waitForDeploymentDns(
  dns,
  {
    verify = verifyDeploymentDns,
    resolver = deploymentDnsResolver(dns.address),
    attempts = 10,
    pause = () => new Promise((resolve) => setTimeout(resolve, 500)),
  } = {},
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      for (const endpoint of dns.endpoints) {
        await verify(
          {
            domain: endpoint.domain,
            target: endpoint.domain,
            port: 7667,
            addresses: [endpoint.address],
          },
          { ...resolver, timeoutMs: 2000 },
        );
      }
      return;
    } catch {
      if (attempt + 1 === attempts)
        throw new Error('Test DNS did not become ready; app startup refused');
      await pause();
    }
  }
  throw new Error('No DNS verification attempts configured');
}
