import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { planThreeNodeDeployment } from './plan.mjs';
import { prepareInstanceOwnership } from './ownership.mjs';
import { localDocker, preflightDeployment } from './preflight.mjs';
import { inspectDnsFiles, waitForDeploymentDns } from './dns-startup.mjs';

export function composeArgs(node, ...args) {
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
    ...args,
  ];
}

function verifyNetwork(docker, node, id, allowedMembers = []) {
  // Resolve by name too: Compose uses the external network name, not the ID
  // returned by create. A replacement must not be silently adopted.
  const inspected = JSON.parse(docker(['network', 'inspect', node.project]));
  const network = inspected.length === 1 ? inspected[0] : null;
  const config = network?.IPAM?.Config;
  if (
    !network ||
    network.Id !== id ||
    network.Name !== node.project ||
    network.Driver !== 'bridge' ||
    network.Scope !== 'local' ||
    network.Labels?.['soms.acceptance.project'] !== node.project ||
    config?.length !== 1 ||
    config[0].Subnet !== node.subnet ||
    config[0].Gateway !== node.gateway ||
    Object.keys(network.Containers ?? {}).some((containerId) => {
      if (allowedMembers.length === 0) return true;
      const containers = JSON.parse(
        docker(['container', 'inspect', containerId]),
      );
      const labels =
        containers.length === 1 ? containers[0].Config?.Labels : null;
      return !allowedMembers.some(
        ({ project, services }) =>
          labels?.['com.docker.compose.project'] === project &&
          services.includes(labels?.['com.docker.compose.service']),
      );
    })
  ) {
    throw new Error(
      `Created network no longer matches this deployment: ${node.project}`,
    );
  }
}

// New deployments only. Failure preserves evidence and never invokes down,
// prune, or filesystem cleanup. The caller must explicitly review any retry.
export async function startDeployment(
  input,
  {
    docker = localDocker,
    preflight = preflightDeployment,
    ownership = prepareInstanceOwnership,
    getuid = () => process.getuid(),
    inspectDns = inspectDnsFiles,
    waitDns = waitForDeploymentDns,
  } = {},
) {
  if (getuid() !== 0) throw new Error('Deployment startup requires root');
  // Rebuild from supported inputs instead of trusting supplied Compose text or
  // executable network argument arrays from a serialized plan.
  const template = readFileSync(
    new URL('../../deploy/compose.yaml', import.meta.url),
    'utf8',
  );
  const plan = planThreeNodeDeployment(input, template);
  const dnsNode = inspectDns(plan);
  const projects = [dnsNode, ...plan.nodes];
  const shared = { project: plan.dns.network.name, ...plan.dns.network };
  const progress = {
    networks: [],
    startedProjects: [],
    attemptedProject: null,
  };
  try {
    await preflight(plan, { docker });
    ownership(plan);
    for (const node of projects) {
      docker(composeArgs(node, 'config', '--quiet'));
    }
    for (const node of projects) docker(composeArgs(node, 'pull'));
    // Pulls can take minutes: repeat collision checks before creating anything.
    await preflight(plan, { docker });
    {
      const node = shared;
      const id = docker([
        'network',
        'create',
        '--driver',
        'bridge',
        '--subnet',
        node.subnet,
        '--gateway',
        node.gateway,
        '--label',
        `soms.acceptance.project=${node.project}`,
        node.project,
      ]).trim();
      if (!id) throw new Error('Docker did not return a created network ID');
      progress.networks.push({ id, name: node.project });
      verifyNetwork(docker, node, id);
    }
    {
      verifyNetwork(docker, shared, progress.networks[0].id);
      if (
        docker([
          'ps',
          '-aq',
          '--filter',
          `label=com.docker.compose.project=${dnsNode.project}`,
        ]).trim()
      ) {
        throw new Error('DNS project appeared during startup');
      }
      inspectDns(plan);
      progress.attemptedProject = dnsNode.project;
      docker(
        composeArgs(dnsNode, 'up', '-d', '--wait', '--wait-timeout', '120'),
      );
      progress.startedProjects.push(dnsNode.project);
      progress.attemptedProject = null;
      await waitDns(plan.dns);
    }
    const allowedMembers = [{ project: dnsNode.project, services: ['dns'] }];
    for (const node of plan.nodes) {
      verifyNetwork(docker, shared, progress.networks[0].id, allowedMembers);
      // Refuse project adoption if another actor started it after preflight.
      if (
        docker([
          'ps',
          '-aq',
          '--filter',
          `label=com.docker.compose.project=${node.project}`,
        ]).trim()
      ) {
        throw new Error(
          `Compose project appeared during startup: ${node.project}`,
        );
      }
      progress.attemptedProject = node.project;
      docker(composeArgs(node, 'up', '-d', '--wait', '--wait-timeout', '120'));
      progress.startedProjects.push(node.project);
      allowedMembers.push({
        project: node.project,
        services: ['app', node.databaseHost],
      });
      progress.attemptedProject = null;
    }
    return { ...progress, ready: true, adminProvisioned: false };
  } catch (cause) {
    // Do not include raw command stderr in the public error: it can contain
    // instance configuration. Keep the original error available as the cause.
    const error = new Error(
      'Deployment stopped; inspect retained resources before retrying',
      { cause },
    );
    error.progress = progress;
    throw error;
  }
}
