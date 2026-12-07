import {
  chownSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

// Only freshly materialized, stopped instances are supported here. Never walk
// recursively through database files or uploads to repair an established node.
export function prepareInstanceOwnership(
  plan,
  { getuid = () => process.getuid(), chown = chownSync, stat = lstatSync } = {},
) {
  if (getuid() !== 0) throw new Error('Ownership preparation requires root');
  const changes = inspectFreshInstances(plan, stat);
  for (const { path, uid, gid } of changes) chown(path, uid, gid);
  // Do not report success after a partial chown failure. Retrying is safe for
  // these exact files; no service has been started by this function.
  return { ownershipApplied: true, instances: plan.nodes.length };
}

export function inspectFreshInstances(plan, inspectStat = lstatSync) {
  if (plan?.registryEntry !== null || plan.nodes?.length !== 3) {
    throw new Error(
      'Expected three independent instances without a registry entry',
    );
  }
  const roots = new Set();
  const changes = [];
  for (const node of plan.nodes) {
    const root = node.root;
    if (typeof root !== 'string' || realpathSync(root) !== root) {
      throw new Error(
        'Instance root must be canonical and contain no symlinks',
      );
    }
    if (
      root === '/etc/soms' ||
      root.startsWith('/etc/soms/') ||
      root === '/var/lib/soms/app' ||
      root.startsWith('/var/lib/soms/app/')
    ) {
      throw new Error(
        'Production directories cannot be used for acceptance tests',
      );
    }
    for (const previous of roots) {
      if (
        root === previous ||
        root.startsWith(`${previous}/`) ||
        previous.startsWith(`${root}/`)
      ) {
        throw new Error('Instance roots must be distinct and non-nested');
      }
    }
    roots.add(root);
    // Root-owned leaves alone are insufficient if another user can replace an
    // ancestor. A sticky root-owned temporary directory protects its children.
    for (let parent = root; ; parent = dirname(parent)) {
      const stat = inspectStat(parent);
      if (stat.uid !== 0 || (stat.mode & 0o022 && !(stat.mode & 0o1000))) {
        throw new Error(`Untrusted control directory: ${parent}`);
      }
      if (parent === '/') break;
    }
    const entries = [
      ['', true, 0o700, 0, 0],
      ['compose.yaml', false, 0o600, 0, 0],
      ['data', true, 0o700, 1000, 1000],
      ['data/startup.json', false, 0o600, 1000, 1000],
      ['data/database_password', false, 0o640, 1000, 70],
      ['data/admin_bootstrap_password', false, 0o600, 1000, 1000],
      ['postgres', true, 0o700, 70, 70],
    ];
    for (const [suffix, directory, mode, uid, gid] of entries) {
      const path = join(root, suffix);
      const stat = inspectStat(path);
      if (
        stat.isSymbolicLink() ||
        (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      ) {
        throw new Error(`Unexpected file type: ${path}`);
      }
      if ((stat.mode & 0o7777) !== mode)
        throw new Error(`Unexpected permissions: ${path}`);
      if (!directory && stat.size === 0)
        throw new Error(`Empty instance file: ${path}`);
      changes.push({ path, uid, gid });
    }
    if (readdirSync(join(root, 'postgres')).length !== 0) {
      throw new Error(
        'Ownership preparation only supports an empty PostgreSQL directory',
      );
    }
    if (
      readdirSync(root).sort().join(',') !== 'compose.yaml,data,postgres' ||
      readdirSync(join(root, 'data')).sort().join(',') !==
        'admin_bootstrap_password,database_password,startup.json'
    ) {
      throw new Error(
        'Ownership preparation only supports freshly generated instances',
      );
    }
    if (readFileSync(join(root, 'compose.yaml'), 'utf8') !== node.compose) {
      throw new Error('Installed Compose differs from the reviewed plan');
    }
    const startup = JSON.parse(
      readFileSync(join(root, 'data/startup.json'), 'utf8'),
    );
    if (
      startup.runtime !== 'docker' ||
      startup.database?.host !== `${node.name}-db` ||
      startup.database?.port !== 5432 ||
      startup.database?.name !== 'soms' ||
      startup.database?.user !== 'soms'
    ) {
      throw new Error(
        'Startup database configuration does not match the instance layout',
      );
    }
  }
  return changes;
}
