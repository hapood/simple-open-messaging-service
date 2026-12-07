/**
 * Topology of the deployed container acceptance lab, read once from the lab parent directory
 * named with --acceptance. Keeping this in one module prevents a runner from silently targeting
 * different domains, ports, or databases than the deployed lab.
 *
 * Without a lab parent the module exposes a fixed loopback layout. It carries neither database
 * addresses nor administrator credentials: the unit specs use it as fixture data, and every
 * workload entry point rejects it through acceptanceParent().
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const NODE_NAMES = ['alpha', 'bravo', 'charlie'];

/** Fixture data for the unit specs. No service listens at these addresses. */
const FIXTURE_NODES = NODE_NAMES.map((name, index) => ({
  name,
  domain: `${name}.test`,
  backendBaseUrl: `http://127.0.0.1:${3201 + index}`,
}));

/** The lab parent named by --acceptance; a workload cannot run without it. */
export function acceptanceParent() {
  const argument = process.argv.find((value) =>
    value.startsWith('--acceptance='),
  );
  const parent = argument?.slice('--acceptance='.length);
  if (!parent)
    throw new Error(
      'the federation workload runs only against a deployed container acceptance lab; pass --acceptance=<lab parent>',
    );
  return parent;
}

function acceptanceNodes(parent) {
  const input = JSON.parse(readFileSync(join(parent, 'input.json'), 'utf8'));
  const byName = new Map(input.dns.nodes.map((node) => [node.name, node]));
  return NODE_NAMES.map((name) => {
    const planned = byName.get(name);
    if (!planned?.domain || !planned.databaseAddress)
      throw new Error(`Acceptance input is missing ${name}`);
    const startup = JSON.parse(
      readFileSync(join(parent, name, 'data', 'startup.json'), 'utf8'),
    );
    const database = startup.database;
    const password = readFileSync(
      join(parent, name, 'data', 'database_password'),
      'utf8',
    ).trim();
    const url = new URL('postgresql://localhost');
    url.username = database.user;
    url.password = password;
    url.hostname = planned.databaseAddress;
    url.port = String(database.port);
    url.pathname = `/${database.name}`;
    return {
      name,
      domain: planned.domain,
      databaseUrl: url.toString(),
      adminPasswordFile: join(
        parent,
        name,
        'data',
        'acceptance_admin_password',
      ),
      dataRoot: join(parent, name, 'data'),
      backendBaseUrl: `https://${planned.domain}:7667`,
      browserBaseUrl: `https://${planned.domain}:7667`,
    };
  });
}

const parent = process.argv
  .find((value) => value.startsWith('--acceptance='))
  ?.slice('--acceptance='.length);

export const federationLabNodes = Object.freeze(
  (parent ? acceptanceNodes(parent) : FIXTURE_NODES).map((node) =>
    Object.freeze({
      ...node,
      transitionDomain: `${node.name}-transition.test`,
    }),
  ),
);

export function federationLabNodeForDomain(domain) {
  const node = federationLabNodes.find(
    (candidate) =>
      candidate.domain === domain || candidate.transitionDomain === domain,
  );
  if (!node) throw new Error(`unknown federation lab domain: ${domain}`);
  return node;
}

export function federationLabNode(name) {
  const node = federationLabNodes.find((candidate) => candidate.name === name);
  if (!node) throw new Error(`unknown federation lab node: ${name}`);
  return node;
}
