import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, sep } from 'node:path';

// Writes one reviewed plan under an existing lab parent. It never creates
// networks, starts containers, or writes /etc/soms.
export function materializeThreeNodePlan(plan, options = {}) {
  const parent = requireLabParent(options.allowedParent);
  const nodes = requirePlan(plan, parent);
  for (const node of nodes) {
    if (lstatSync(node.root, { throwIfNoEntry: false })) {
      throw new Error(
        `Refusing to overwrite existing instance root: ${node.name}`,
      );
    }
  }
  const dnsRoot = join(parent, 'dns');
  if (
    nodes.some((node) => node.root === dnsRoot) ||
    lstatSync(dnsRoot, { throwIfNoEntry: false })
  ) {
    throw new Error('DNS directory conflicts with an existing path or node');
  }
  const staging = mkdtempSync(join(parent, '.materialize-'));
  const published = [];
  try {
    const written = nodes.map((node) => writeNode(staging, node, options));
    const dnsFiles = {
      Corefile: plan.dns.corefile,
      'test.zone': plan.dns.zone,
      'compose.yaml': `${JSON.stringify(plan.dns.compose, null, 2)}\n`,
    };
    {
      const directory = join(staging, 'dns');
      mkdirSync(directory, { mode: 0o700 });
      for (const [name, contents] of Object.entries(dnsFiles)) {
        // Zone/config contain no secrets. Read-only mounts must be readable by
        // the DNS image's non-root user as well as root-based images.
        writeExclusive(
          join(directory, name),
          contents,
          name === 'compose.yaml' ? 0o600 : 0o644,
        );
      }
    }
    for (const node of written) {
      // mkdir is exclusive: never replace an existing directory or dangling link.
      mkdirSync(node.root, { mode: 0o700 });
      published.push(node.root);
      for (const name of ['data', 'postgres', 'compose.yaml']) {
        renameSync(join(node.stagedRoot, name), join(node.root, name));
      }
    }
    {
      mkdirSync(dnsRoot, { mode: 0o700 });
      published.push(dnsRoot);
      for (const name of Object.keys(dnsFiles)) {
        renameSync(join(staging, 'dns', name), join(dnsRoot, name));
      }
    }
    return {
      dnsRoot,
      registryEntry: null,
      ownershipApplied: false,
      networksCreated: false,
      nodes: written.map(({ stagedRoot, ...node }) => node),
    };
  } catch (error) {
    for (const root of published)
      rmSync(root, { recursive: true, force: true });
    throw error;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function requireLabParent(parent) {
  if (typeof parent !== 'string' || !parent.startsWith(sep)) {
    throw new Error(
      'Lab materialization requires an absolute parent directory',
    );
  }
  const resolved = realpathSync(parent);
  if (
    resolved === sep ||
    resolved === '/etc' ||
    resolved === '/var' ||
    resolved === '/var/lib' ||
    resolved === '/var/lib/soms' ||
    resolved === '/etc/soms'
  ) {
    throw new Error('Refusing to materialize under a system directory');
  }
  return resolved;
}

function requirePlan(plan, parent) {
  if (
    !plan?.dns ||
    plan.registryEntry !== null ||
    !Array.isArray(plan.nodes) ||
    plan.nodes.length !== 3
  ) {
    throw new Error(
      'Materialization requires a three-node plan with no registry entry',
    );
  }
  const names = new Set();
  return plan.nodes.map((node) => {
    if (
      !node ||
      typeof node.name !== 'string' ||
      !/^[a-z][a-z0-9-]{0,20}$/.test(node.name)
    ) {
      throw new Error('Invalid node name');
    }
    if (names.has(node.name)) throw new Error('Duplicate node name');
    names.add(node.name);
    const expectedRoot = join(parent, node.name);
    if (node.root !== expectedRoot) {
      throw new Error(
        `Node ${node.name} must stay directly inside the lab parent`,
      );
    }
    if (
      !node.compose.includes(`source: '${expectedRoot}/data'`) ||
      node.compose.includes('/etc/soms') ||
      node.compose.includes('/var/lib/soms/app')
    ) {
      throw new Error(
        `Refusing to write a Compose file that escapes ${node.name}`,
      );
    }
    if (node.databaseHost !== `${node.name}-db`) {
      throw new Error(`Node ${node.name} has an invalid database service name`);
    }
    return node;
  });
}

function writeNode(staging, node, options) {
  const stagedRoot = join(staging, node.name);
  const data = join(stagedRoot, 'data');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  mkdirSync(join(stagedRoot, 'postgres'), { mode: 0o700 });
  const generate =
    options.generateSecret ?? (() => randomBytes(24).toString('hex'));
  const databasePassword = secret(generate('database'));
  const adminPassword = secret(generate('admin'));
  writeExclusive(
    join(data, 'startup.json'),
    `${JSON.stringify({ runtime: 'docker', database: { host: node.databaseHost, port: 5432, name: 'soms', user: 'soms' } })}\n`,
    0o600,
  );
  writeExclusive(
    join(data, 'database_password'),
    `${databasePassword}\n`,
    0o640,
  );
  writeExclusive(
    join(data, 'admin_bootstrap_password'),
    `${adminPassword}\n`,
    0o600,
  );
  writeExclusive(join(stagedRoot, 'compose.yaml'), node.compose, 0o600);
  chmodSync(stagedRoot, 0o700);
  chmodSync(data, 0o700);
  chmodSync(join(stagedRoot, 'postgres'), 0o700);
  return {
    name: node.name,
    root: node.root,
    stagedRoot,
    project: node.project,
    hostPort: node.hostPort,
    databaseHost: node.databaseHost,
  };
}

function secret(value) {
  if (
    typeof value !== 'string' ||
    value.length < 16 ||
    value.includes('\0') ||
    value.includes('\n')
  ) {
    throw new Error('Generated startup secret is unusable');
  }
  return value;
}

function writeExclusive(path, contents, mode) {
  writeFileSync(path, contents, { mode, flag: 'wx' });
  chmodSync(path, mode);
}
