import {
  chmodSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planThreeNodeDeployment, validateImage } from './plan.mjs';
import { materializeThreeNodePlan } from './materialize.mjs';
import { prepareInstanceOwnership } from './ownership.mjs';
import { localDocker, preflightDeployment } from './preflight.mjs';
import { inspectDnsFiles, waitForDeploymentDns } from './dns-startup.mjs';
import { composeArgs } from './start.mjs';

const IMAGE_LINE = /^ {4}image: .* # soms-app-image$/m;

function loadPlan(input) {
  const template = readFileSync(
    new URL('../../deploy/compose.yaml', import.meta.url),
    'utf8',
  );
  return planThreeNodeDeployment(input, template);
}

function sharedNetwork(plan) {
  return { project: plan.dns.network.name, ...plan.dns.network };
}

function filesReady(plan) {
  const parent = dirname(plan.nodes[0].root);
  const present = [
    ...plan.nodes.map((node) => node.root),
    join(parent, 'dns'),
  ].map((path) => Boolean(lstatSync(path, { throwIfNoEntry: false })));
  if (present.every(Boolean)) return true;
  if (present.some(Boolean)) {
    throw new Error('Lab files are only partially present; refusing to repair');
  }
  return false;
}

function topologyAsideFromImage(compose) {
  if (!IMAGE_LINE.test(compose)) {
    throw new Error('Stored Compose is missing the application image marker');
  }
  return compose.replace(IMAGE_LINE, '    image: IMAGE # soms-app-image');
}

// A later image deploy may change only the marked app image. Topology, mounts,
// addresses, and secrets stay those created for this lab.
export function assertReusableTopology(plan, read = readFileSync) {
  for (const node of plan.nodes) {
    const stored = read(join(node.root, 'compose.yaml'), 'utf8');
    if (
      topologyAsideFromImage(stored) !== topologyAsideFromImage(node.compose)
    ) {
      throw new Error(
        `Stored Compose topology differs from the reviewed plan: ${node.name}`,
      );
    }
  }
}

function inspectSharedNetwork(docker, shared) {
  let inspected;
  try {
    inspected = JSON.parse(docker(['network', 'inspect', shared.project]));
  } catch (error) {
    const message = String(error?.stderr ?? error?.message ?? error);
    if (/not found|No such network|missing/i.test(message)) return null;
    throw error;
  }
  const network = inspected.length === 1 ? inspected[0] : null;
  const config = network?.IPAM?.Config;
  if (
    !network ||
    network.Name !== shared.project ||
    network.Driver !== 'bridge' ||
    network.Scope !== 'local' ||
    network.Labels?.['soms.acceptance.project'] !== shared.project ||
    config?.length !== 1 ||
    config[0].Subnet !== shared.subnet ||
    config[0].Gateway !== shared.gateway
  ) {
    throw new Error(
      `Existing network is not this lab environment: ${shared.project}`,
    );
  }
  return network.Id;
}

function createSharedNetwork(docker, shared) {
  const id = docker([
    'network',
    'create',
    '--driver',
    'bridge',
    '--subnet',
    shared.subnet,
    '--gateway',
    shared.gateway,
    '--label',
    `soms.acceptance.project=${shared.project}`,
    shared.project,
  ]).trim();
  if (!id || inspectSharedNetwork(docker, shared) !== id) {
    throw new Error('Created lab network does not match the reviewed plan');
  }
  return id;
}

function projectContainers(docker, project, runningOnly) {
  return docker([
    'ps',
    runningOnly ? '-q' : '-aq',
    '--filter',
    `label=com.docker.compose.project=${project}`,
  ]).trim();
}

// Creates files, the shared network, and DNS once. Repeating it must not
// recreate those resources or start application containers.
export async function ensureLabEnvironment(
  input,
  {
    docker = localDocker,
    preflight = preflightDeployment,
    materialize = materializeThreeNodePlan,
    ownership = prepareInstanceOwnership,
    inspectDns = inspectDnsFiles,
    waitDns = waitForDeploymentDns,
    getuid = () => process.getuid(),
    chmod = chmodSync,
    read = readFileSync,
  } = {},
) {
  if (getuid() !== 0) throw new Error('Lab environment requires root');
  const plan = loadPlan(input);
  const parent = dirname(plan.nodes[0].root);
  const shared = sharedNetwork(plan);
  const existingNetwork = inspectSharedNetwork(docker, shared);
  if (!filesReady(plan)) {
    if (existingNetwork) {
      throw new Error('Lab network exists without its instance files');
    }
    await preflight(plan, { docker });
    materialize(plan, { allowedParent: parent });
    ownership(plan);
  }
  inspectDns(plan);
  assertReusableTopology(plan, read);
  // Compose contains paths, not secrets. The instance root must be traversable
  // by the non-root deploy user; secret files remain private.
  for (const node of plan.nodes) {
    chmod(node.root, 0o755);
    chmod(join(node.root, 'compose.yaml'), 0o644);
  }
  const networkId = existingNetwork ?? createSharedNetwork(docker, shared);
  const dnsProject = plan.dns.compose.name;
  if (!projectContainers(docker, dnsProject, true)) {
    if (projectContainers(docker, dnsProject, false)) {
      throw new Error(
        'DNS project exists but is not running; inspect it instead of recreating the lab',
      );
    }
    docker(
      composeArgs(
        { root: join(parent, 'dns'), project: dnsProject },
        'up',
        '-d',
        '--wait',
        '--wait-timeout',
        '120',
      ),
    );
  }
  await waitDns(plan.dns);
  return {
    ready: true,
    appsStarted: false,
    networkId,
    dnsProject,
  };
}

function imageOverride(image) {
  return `services:\n  app:\n    image: '${image}'\n`;
}

function composeInvocation(node, override, ...args) {
  return [
    'compose',
    '--env-file',
    '/dev/null',
    '--project-directory',
    node.root,
    '-p',
    node.project,
    '-f',
    join(node.root, 'compose.yaml'),
    '-f',
    override,
    ...args,
  ];
}

// Empties only this node's PostgreSQL bind mount, via the Docker daemon. The
// non-root caller cannot delete uid 70 files on the host. Credentials, Caddy
// data, DNS, and the shared network are not touched.
function resetDatabase(docker, node, override) {
  docker(
    composeInvocation(
      node,
      override,
      'stop',
      '--timeout',
      '30',
      'app',
      node.databaseHost,
    ),
  );
  docker(
    composeInvocation(
      node,
      override,
      'run',
      '--rm',
      '--no-deps',
      '--user',
      '0',
      '--entrypoint',
      '/bin/sh',
      node.databaseHost,
      '-c',
      'find /var/lib/postgresql/data -mindepth 1 -delete',
    ),
  );
}

// Deploys a locally present image without root and without rewriting instance
// files. Each run clears the three lab databases so acceptance starts empty.
// The network, DNS, and credential files stay in place.
export async function deployLabImage(
  input,
  image,
  {
    docker = localDocker,
    waitDns = waitForDeploymentDns,
    read = readFileSync,
    mkdirTemp = () => mkdtempSync(join(tmpdir(), 'soms-deploy-')),
  } = {},
) {
  const reference = validateImage(image);
  const plan = loadPlan({ ...input, image: reference });
  if (!filesReady(plan))
    throw new Error('Lab environment has not been created');
  assertReusableTopology(plan, read);
  const networkId = inspectSharedNetwork(docker, sharedNetwork(plan));
  if (!networkId) throw new Error('Lab network is not available');
  if (!projectContainers(docker, plan.dns.compose.name, true)) {
    throw new Error('Lab DNS is not running; deploy does not recreate it');
  }
  await waitDns(plan.dns);
  const imageId = docker([
    'image',
    'inspect',
    '--format',
    '{{.Id}}',
    reference,
  ]).trim();
  if (!imageId.startsWith('sha256:'))
    throw new Error('Local image was not found');
  const overrideDir = mkdirTemp();
  const override = join(overrideDir, 'image.yaml');
  try {
    writeFileSync(override, imageOverride(reference), { mode: 0o600 });
    const started = [];
    for (const node of plan.nodes) resetDatabase(docker, node, override);
    for (const node of plan.nodes) {
      docker(
        composeInvocation(
          node,
          override,
          'up',
          '-d',
          '--wait',
          '--wait-timeout',
          '180',
          '--force-recreate',
          'app',
        ),
      );
      started.push(node.project);
    }
    return { ready: true, image: reference, imageId, networkId, started };
  } finally {
    rmSync(overrideDir, { recursive: true, force: true });
  }
}
