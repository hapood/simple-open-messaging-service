// Plans three independent container installations. It does not install, select
// subnets, inspect routes, or write the production registry entry.

import { planDnsEnvironment } from './dns-environment.mjs';

const PRODUCTION_ROOT = '/var/lib/soms/app';
const PRODUCTION_PROJECT = 'soms';
const PRODUCTION_REGISTRY = '/etc/soms';

export function planThreeNodeDeployment(input, template) {
  if (!input || !Array.isArray(input.nodes) || input.nodes.length !== 3) {
    throw new Error('A three-node plan requires exactly three nodes');
  }
  if (
    typeof template !== 'string' ||
    !template.includes('# soms-project-name')
  ) {
    throw new Error('Plan rendering requires the production Compose template');
  }
  const reservedPorts = new Set(readReservedPorts(input.reservedHostPorts));
  const nodes = input.nodes.map((node) => normalizeNode(node, input.image));
  assertDistinct(nodes);
  if (!input.dns)
    throw new Error('Explicit shared test network and DNS required');
  let dns;
  {
    // Endpoint association is by node name, never by incidental array order.
    const endpoints = nodes.map((node) => {
      const matches =
        input.dns.nodes?.filter((endpoint) => endpoint.name === node.name) ??
        [];
      if (matches.length !== 1)
        throw new Error('DNS requires exactly one endpoint for every node');
      return matches[0];
    });
    if (input.dns.nodes.length !== 3)
      throw new Error('Unexpected DNS endpoints');
    dns = planDnsEnvironment({ ...input.dns, nodes: endpoints });
    for (const node of nodes) {
      if (
        input.dns.network === node.project ||
        dns.compose.name === node.project
      ) {
        throw new Error('DNS and node resource names must be distinct');
      }
    }
    dns.network = {
      name: input.dns.network,
      subnet: input.dns.subnet,
      gateway: input.dns.gateway,
    };
    dns.address = input.dns.dnsAddress;
    dns.endpoints = endpoints;
  }
  return {
    registryEntry: null,
    dns,
    nodes: nodes.map((node) => {
      if (reservedPorts.has(node.hostPort)) {
        throw new Error(
          `Host port ${node.hostPort} is reserved and must not be published`,
        );
      }
      return {
        ...node,
        compose: renderInstanceCompose(template, node, dns),
        databaseHost: `${node.name}-db`,
      };
    }),
  };
}

function readReservedPorts(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Reserved host ports must be listed explicitly');
  }
  return value.map((port) => {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Reserved host ports must be integers from 1 to 65535');
    }
    return port;
  });
}

function normalizeNode(node, image) {
  if (
    !node ||
    typeof node.name !== 'string' ||
    !/^[a-z][a-z0-9-]{0,20}$/.test(node.name)
  ) {
    throw new Error('Node name must be a short lowercase identifier');
  }
  const root = canonicalRoot(node.root);
  const project = node.project;
  if (typeof project !== 'string' || !/^[a-z][a-z0-9_-]{1,40}$/.test(project)) {
    throw new Error(`Invalid Compose project name for ${node.name}`);
  }
  if (project === PRODUCTION_PROJECT) {
    throw new Error(
      'Lab nodes must not use the production Compose project name',
    );
  }
  const hostPort = node.hostPort;
  if (!Number.isInteger(hostPort) || hostPort < 1024 || hostPort > 65535) {
    throw new Error(
      `Host port for ${node.name} must be an integer from 1024 to 65535`,
    );
  }
  if ('subnet' in node || 'gateway' in node) {
    throw new Error(
      'Per-node networks are not supported; specify one shared /28',
    );
  }
  return {
    name: node.name,
    root,
    project,
    image: validateImage(image),
    hostPort,
  };
}

function canonicalRoot(root) {
  if (
    typeof root !== 'string' ||
    !root.startsWith('/') ||
    root.includes('\0')
  ) {
    throw new Error('Instance root must be an absolute path');
  }
  if (
    !/^\/[a-zA-Z0-9/._ -]+$/.test(root) ||
    root.includes('//') ||
    root !== root.trim() ||
    root.endsWith('/') ||
    root.split('/').includes('..') ||
    root.split('/').includes('.')
  ) {
    throw new Error('Instance root must be canonical');
  }
  if (
    root === PRODUCTION_ROOT ||
    root === PRODUCTION_REGISTRY ||
    root.startsWith(`${PRODUCTION_REGISTRY}/`)
  ) {
    throw new Error(
      'Lab nodes must not use the production instance root or registry',
    );
  }
  return root;
}

export function validateImage(image) {
  if (
    typeof image !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,200}$/.test(image)
  ) {
    throw new Error('Invalid application image reference');
  }
  return image;
}

function assertDistinct(nodes) {
  const seen = {
    name: new Set(),
    root: new Set(),
    project: new Set(),
    hostPort: new Set(),
  };
  for (const node of nodes) {
    for (const field of Object.keys(seen)) {
      if (seen[field].has(node[field]))
        throw new Error(`Duplicate node ${field}: ${node[field]}`);
      seen[field].add(node[field]);
    }
    for (const other of nodes) {
      if (
        other !== node &&
        (node.root.startsWith(`${other.root}/`) ||
          other.root.startsWith(`${node.root}/`))
      ) {
        throw new Error('Instance roots must not contain one another');
      }
    }
  }
}

export function renderInstanceCompose(template, node, dns) {
  const replacements = [
    [
      /^name: .* # soms-project-name$/m,
      `name: ${node.project} # soms-project-name`,
    ],
    [
      /^x-soms-instance-root: .* # soms-instance-root$/m,
      `x-soms-instance-root: '${node.root}' # soms-instance-root`,
    ],
    [
      /^ {4}image: .* # soms-app-image$/m,
      `    image: ${node.image} # soms-app-image`,
    ],
    [
      /^ {6}- .* # soms-bootstrap-port$/m,
      `      - '${node.hostPort}:7667' # soms-bootstrap-port`,
    ],
    [
      /^ {8}source: .* # soms-app-data$/m,
      `        source: '${node.root}/data' # soms-app-data`,
    ],
    [
      /^ {8}source: .* # soms-postgres-data$/m,
      `        source: '${node.root}/postgres' # soms-postgres-data`,
    ],
    [
      /^ {8}source: .* # soms-database-password$/m,
      `        source: '${node.root}/data/database_password' # soms-database-password`,
    ],
  ];
  let rendered = template;
  for (const [pattern, value] of replacements) {
    if (!pattern.test(rendered))
      throw new Error(`Compose template is missing ${pattern}`);
    rendered = rendered.replace(pattern, value);
  }
  if (rendered.includes(PRODUCTION_ROOT) || rendered.includes('/etc/soms')) {
    throw new Error(
      'Rendered lab Compose still references production installation paths',
    );
  }
  if (/^networks:/m.test(template) || /^ {4}networks:/m.test(template)) {
    throw new Error('Production template must not carry lab network policy');
  }
  const endpoint = dns.endpoints.find(
    (endpoint) => endpoint.name === node.name,
  );
  // Unique service names avoid a shared Docker DNS alias resolving to another
  // instance's database. PostgreSQL remains unpublished on the host.
  rendered = rendered.replace(/^ {6}db:$/m, `      ${node.name}-db:`);
  const withServices = rendered.replace(/^ {2}(app|db):$/gm, (_, service) =>
    service === 'app'
      ? `  app:\n    dns: ['${dns.address}']\n    networks:\n      acceptance:\n        ipv4_address: '${endpoint.address}'`
      : `  ${node.name}-db:\n    networks:\n      acceptance:\n        ipv4_address: '${endpoint.databaseAddress}'`,
  );
  return `${withServices}\nnetworks:\n  acceptance:\n    external: true\n    name: ${dns.network.name}\n`;
}
