import { execFileSync } from 'node:child_process';
import net from 'node:net';

export function localDocker(args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('DOCKER_') || key.startsWith('COMPOSE_'))
      delete env[key];
  }
  return execFileSync(
    'docker',
    ['--host', 'unix:///var/run/docker.sock', ...args],
    {
      encoding: 'utf8',
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
}

async function portAvailable(port) {
  for (const host of ['0.0.0.0', '::']) {
    const available = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', (error) => {
        if (error.code === 'EADDRINUSE' || error.code === 'EACCES')
          resolve(false);
        else if (host === '::' && error.code === 'EAFNOSUPPORT') resolve(true);
        else reject(error);
      });
      server.listen(port, host, () => server.close(() => resolve(true)));
    });
    if (!available) return false;
  }
  return true;
}

function range(cidr) {
  const match = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(cidr);
  if (!match || Number(match[2]) > 32)
    throw new Error('Invalid IPv4 network in preflight');
  const octets = match[1].split('.').map(Number);
  if (octets.some((part) => part > 255))
    throw new Error('Invalid IPv4 network in preflight');
  const address = octets.reduce((value, part) => value * 256 + part, 0);
  const size = 2 ** (32 - Number(match[2]));
  const start = Math.floor(address / size) * size;
  return [start, start + size - 1];
}

function overlaps(left, right) {
  const [a, b] = range(left);
  const [c, d] = range(right);
  return a <= d && c <= b;
}

// Read-only preflight for NEW installations, not an adoption/restart path.
// Results are a point-in-time check; execution must still handle Docker races.
export async function preflightDeployment(
  plan,
  {
    docker = localDocker,
    routes = () =>
      JSON.parse(
        execFileSync('ip', ['-j', '-4', 'route', 'show', 'table', 'all'], {
          encoding: 'utf8',
        }),
      ),
    available = portAvailable,
  } = {},
) {
  if (plan?.registryEntry !== null || plan.nodes?.length !== 3) {
    throw new Error('Expected a reviewed three-node deployment plan');
  }
  for (const node of plan.nodes) {
    if (
      !Number.isInteger(node.hostPort) ||
      node.hostPort < 1024 ||
      node.hostPort > 65535 ||
      'subnet' in node ||
      'gateway' in node ||
      !/^[a-z][a-z0-9_-]{1,40}$/.test(node.project) ||
      node.project === 'soms'
    ) {
      throw new Error('Invalid node in deployment plan');
    }
  }
  for (let i = 0; i < 3; i += 1) {
    for (let j = i + 1; j < 3; j += 1) {
      if (
        plan.nodes[i].project === plan.nodes[j].project ||
        plan.nodes[i].hostPort === plan.nodes[j].hostPort
      ) {
        throw new Error('Deployment nodes have conflicting resources');
      }
    }
  }
  const resources = [...plan.nodes];
  if (!plan.dns)
    throw new Error('Explicit shared test network and DNS required');
  {
    const shared = plan.dns.network;
    const project = plan.dns.compose?.name;
    if (
      !shared ||
      !/^[a-z][a-z0-9_-]{1,40}$/.test(shared.name) ||
      typeof project !== 'string' ||
      !/^[a-z][a-z0-9_-]{1,44}$/.test(project) ||
      shared.name === 'soms' ||
      project === 'soms' ||
      !/^\d+\.\d+\.\d+\.\d+\/28$/.test(shared.subnet)
    ) {
      throw new Error('Invalid shared DNS network');
    }
    const [networkBase] = range(shared.subnet);
    const suppliedBase = shared.subnet
      .split('/')[0]
      .split('.')
      .reduce((value, octet) => value * 256 + Number(octet), 0);
    if (networkBase !== suppliedBase)
      throw new Error('Shared /28 network must be aligned');
    if (
      resources.some(
        (node) => node.project === project || node.project === shared.name,
      )
    ) {
      throw new Error('Shared DNS resources conflict with deployment nodes');
    }
    resources.push({
      project,
      networkName: shared.name,
      subnet: shared.subnet,
    });
  }
  docker(['info', '--format', '{{.ServerVersion}}']);
  const ids = docker(['network', 'ls', '--quiet'])
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const networks = ids.length
    ? JSON.parse(docker(['network', 'inspect', ...ids]))
    : [];
  const hostRoutes = routes();
  for (const node of resources) {
    if (
      docker([
        'ps',
        '-aq',
        '--filter',
        `label=com.docker.compose.project=${node.project}`,
      ]).trim()
    ) {
      throw new Error(`Compose project already exists: ${node.project}`);
    }
    if (node.hostPort !== undefined && !(await available(node.hostPort)))
      throw new Error(`Host port is unavailable: ${node.hostPort}`);
    if (!node.networkName) continue;
    for (const network of networks) {
      if (network.Name === node.networkName)
        throw new Error(`Network name already exists: ${node.networkName}`);
      for (const config of network.IPAM?.Config ?? []) {
        if (
          config.Subnet &&
          !config.Subnet.includes(':') &&
          overlaps(node.subnet, config.Subnet)
        ) {
          throw new Error(
            `Subnet conflicts with Docker network: ${network.Name}`,
          );
        }
      }
    }
    for (const route of hostRoutes) {
      // Default routes carry all traffic and are not allocation conflicts. More
      // specific routes, including VPN routes and policy tables, are protected.
      if (!route.dst || route.dst === 'default' || route.dst === '0.0.0.0/0')
        continue;
      const cidr = route.dst.includes('/') ? route.dst : `${route.dst}/32`;
      if (overlaps(node.subnet, cidr))
        throw new Error(`Subnet conflicts with host route: ${route.dst}`);
    }
  }
  return { checkedNodes: 3, resourcesCreated: false };
}
