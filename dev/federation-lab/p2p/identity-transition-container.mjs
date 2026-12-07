#!/usr/bin/env node
// Identity-transition checkpoint against a deployed container acceptance lab.
// Certificate rotation and domain re-binding run through the public admin and
// deployment APIs; DNS is updated in the acceptance zone and the DNS container
// is restarted. The peer review and approval flow is the production one.
import { readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Agent, setGlobalDispatcher } from 'undici';
import { Resolver } from 'node:dns/promises';
import { createDeploymentLookup } from '../../deployment-acceptance/dns-lookup.mjs';
import { localDocker } from '../../deployment-acceptance/preflight.mjs';
import { provisionEdge } from '../../deployment-acceptance/provision-edge.mjs';
import { acceptanceParent, federationLabNodes } from '../topology.mjs';

const PREFIX = '[identity-transition]';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let parent;
let plan;
let ca;

function readPlan() {
  return JSON.parse(readFileSync(join(parent, 'input.json'), 'utf8'));
}

async function post(domain, path, body, cookie) {
  const payload = JSON.stringify(body ?? {});
  const response = await fetch(`https://${domain}:7667/api/v1${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: payload,
    signal: AbortSignal.timeout(60000),
  });
  return {
    status: response.status,
    body: await response.json().catch(() => null),
    cookies: response.headers.getSetCookie?.() ?? [],
  };
}

async function waitFor(probe, description, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(500);
  }
  throw new Error(
    `timed out waiting for ${description}${lastError ? `: ${lastError.message}` : ''}`,
  );
}

async function login(name, domain) {
  const password = readFileSync(
    join(parent, name, 'data', 'acceptance_admin_password'),
    'utf8',
  ).trim();
  const response = await post(domain, '/admin/login', {
    account: 'admin',
    password,
  });
  if (response.body?.code !== 0)
    throw new Error(`${domain} admin login failed`);
  const cookie = response.cookies
    .find((value) => value.startsWith('admin_session='))
    ?.split(';')[0];
  if (!cookie) throw new Error(`${domain} admin login returned no session`);
  return cookie;
}

async function recognize(observer, targetDomain) {
  const response = await post(
    observer.domain,
    `/admin/federation/peers/${encodeURIComponent(targetDomain)}/recognize`,
    {},
    observer.cookie,
  );
  if (response.body?.code !== 0)
    throw new Error(`${observer.domain} could not recognize ${targetDomain}`);
}

async function peerDetail(observer, targetDomain) {
  const response = await post(
    observer.domain,
    `/admin/federation/peers/${encodeURIComponent(targetDomain)}`,
    {},
    observer.cookie,
  );
  if (response.body?.code !== 0)
    throw new Error(`${observer.domain} could not read ${targetDomain}`);
  return response.body.data;
}

async function expectAvailable(observer, targetDomain, timeoutMs) {
  return waitFor(
    async () => {
      const detail = await peerDetail(observer, targetDomain);
      return detail?.trustLevel === 'available' ? detail : undefined;
    },
    `${targetDomain} to be available on ${observer.domain}`,
    timeoutMs,
  );
}

async function approveReview(peer, kind, sourceDomain, timeoutMs) {
  const review = await waitFor(
    async () => {
      const response = await post(
        peer.domain,
        '/admin/federation/identity-reviews',
        {},
        peer.cookie,
      );
      if (response.body?.code !== 0)
        throw new Error(`${peer.domain} could not list identity reviews`);
      return response.body.data.find(
        (entry) => entry.kind === kind && entry.nextDomain === sourceDomain,
      );
    },
    `${kind} review for ${sourceDomain} on ${peer.domain}`,
    timeoutMs,
  );
  const approval = await post(
    peer.domain,
    `/admin/federation/identity-reviews/${review.id}/approve`,
    {},
    peer.cookie,
  );
  if (approval.body?.code !== 0)
    throw new Error(
      `${peer.domain} could not approve ${kind} for ${sourceDomain}`,
    );
}

async function establishWithPeers(source, peers, reviewKind, timeoutMs) {
  for (const peer of peers) {
    if (peer.name === source.name) continue;
    console.log(
      `${PREFIX} ${source.domain} recognizing ${peer.domain} (${reviewKind})`,
    );
    await recognize(source, peer.domain);
    await approveReview(peer, reviewKind, source.domain, timeoutMs);
    await recognize(source, peer.domain);
    await expectAvailable(peer, source.domain, timeoutMs);
    await expectAvailable(source, peer.domain, timeoutMs);
  }
}

async function rotateRoot(source, peers, timeoutMs) {
  console.log(
    `${PREFIX} ${source.domain} rotating federation root certificate`,
  );
  const rotation = await post(
    source.domain,
    '/admin/federation/local-root-epochs/rotate',
    {},
    source.cookie,
  );
  if (rotation.body?.code !== 0)
    throw new Error(`${source.domain} root rotation was rejected`);
  await establishWithPeers(source, peers, 'root-rotation', timeoutMs);
  return rotation.body.data;
}

async function addZoneRecords(node, domain) {
  const zonePath = join(parent, 'dns', 'test.zone');
  const zone = await readFile(zonePath, 'utf8');
  if (zone.includes(`${domain}. IN A`)) return;
  const planned = readPlan().dns.nodes.find((entry) => entry.name === node);
  if (!planned) throw new Error(`Acceptance input is missing node ${node}`);
  const updated = `${zone.trimEnd()}\n${domain}. IN A ${planned.address}\n_somfp._tcp.${domain}. IN SRV 0 0 7667 ${domain}.\n`;
  await writeFile(zonePath, updated);
  const container = localDocker(['ps', '--format', '{{.Names}}'])
    .split('\n')
    .find((name) => name.includes('dns'));
  if (!container) throw new Error('Cannot find the acceptance DNS container');
  localDocker(['restart', container.trim()]);
  const resolver = new Resolver({ timeout: 2000, tries: 3 });
  resolver.setServers([readPlan().dns.dnsAddress]);
  await waitFor(
    async () => {
      try {
        const records = await resolver.resolve4(domain);
        return records.length === 1 && records[0] === planned.address;
      } catch {
        return false;
      }
    },
    `DNS to serve ${domain}`,
    30000,
  );
}

async function currentEdgeConfig(source) {
  const response = await post(
    source.domain,
    '/admin/deployment/status',
    {},
    source.cookie,
  );
  if (response.body?.code !== 0)
    throw new Error(`${source.domain} could not read deployment status`);
  const config = response.body.data?.edge?.config;
  if (!config) throw new Error(`${source.domain} has no edge configuration`);
  return config;
}

async function rebindDomain(source, nextDomain, peers, timeoutMs) {
  console.log(`${PREFIX} ${source.domain} re-binding to ${nextDomain}`);
  await addZoneRecords(source.name, nextDomain);
  const previousDomain = source.domain;
  const current = await currentEdgeConfig(source);
  // The candidate config replaces the old domain in Caddy as soon as it loads,
  // so the existing provisioner confirms through the new origin.
  await provisionEdge({
    bootstrapPost: (path, body, options) =>
      post(
        previousDomain,
        path.slice('/api/v1'.length),
        body,
        options?.cookie,
      ).then((response) => ({
        body: response.body,
        setCookies: response.cookies,
      })),
    sessionCookie: source.cookie,
    domain: nextDomain,
    config: {
      mode: current.mode,
      webDomain: nextDomain,
      lanDomain: current.lanDomain,
      httpsPort: current.httpsPort,
      tls: current.tls,
      clientCerts: current.clientCerts,
      adminLanOnly: current.adminLanOnly,
      bootstrapPort: current.bootstrapPort,
      bootstrapAccess: current.bootstrapAccess,
    },
    candidateOrigin: `https://${nextDomain}:7667`,
    candidateCa: ca,
    dnsServer: plan.dns.dnsAddress,
    forceRebind: true,
  });
  source.domain = nextDomain;
  await establishWithPeers(source, peers, 'domain-rebind', timeoutMs);
  return { previousDomain, domain: nextDomain };
}

async function main() {
  parent = acceptanceParent();
  const timeoutMs = 120000;
  plan = readPlan();
  ca = readFileSync(join(parent, 'federation-ca.pem'), 'utf8');
  const lookup = createDeploymentLookup(plan.dns.dnsAddress);
  setGlobalDispatcher(
    new Agent({ connect: { ca, rejectUnauthorized: true, lookup } }),
  );

  const nodes = federationLabNodes.map((node) => ({
    name: node.name,
    baseDomain: node.domain,
    transitionDomain: node.transitionDomain,
  }));
  const sessions = nodes.map((node) => ({
    ...node,
    domain: node.baseDomain,
    cookie: null,
  }));
  const byName = (name) => {
    const session = sessions.find((entry) => entry.name === name);
    if (!session) throw new Error(`missing admin session for ${name}`);
    return session;
  };
  for (const session of sessions) {
    session.cookie = await login(session.name, session.domain);
  }
  const all = () => sessions;

  // Pre-transition: every pair must be pinned and available.
  for (const source of all()) {
    for (const peer of all()) {
      if (source.name === peer.name) continue;
      await recognize(source, peer.domain);
      const detail = await expectAvailable(source, peer.domain, timeoutMs);
      if (!detail.rootPublicKey || !detail.identityPinnedAt)
        throw new Error(
          `${peer.domain} is not pinned on ${source.domain} before transitions`,
        );
    }
  }

  const report = {
    startedAt: new Date().toISOString(),
    status: 'RUNNING',
    certificateOnly: null,
    domainOnly: null,
    domainAndCertificate: null,
  };
  try {
    // Certificate only, on alpha.
    report.certificateOnly = await rotateRoot(
      byName('alpha'),
      all(),
      timeoutMs,
    );

    // Domain only, on bravo: transition domain and back.
    const bravo = byName('bravo');
    const forward = await rebindDomain(
      bravo,
      bravo.transitionDomain,
      all(),
      timeoutMs,
    );
    const backward = await rebindDomain(
      bravo,
      bravo.baseDomain,
      all(),
      timeoutMs,
    );
    report.domainOnly = { forward, backward };

    // Certificate and domain together, on charlie.
    const charlie = byName('charlie');
    const rotation = await rotateRoot(charlie, all(), timeoutMs);
    const charlieForward = await rebindDomain(
      charlie,
      charlie.transitionDomain,
      all(),
      timeoutMs,
    );
    const charlieBackward = await rebindDomain(
      charlie,
      charlie.baseDomain,
      all(),
      timeoutMs,
    );
    report.domainAndCertificate = {
      rotation,
      forward: charlieForward,
      backward: charlieBackward,
    };
    report.status = 'SUCCEEDED';
  } catch (error) {
    report.status = 'FAILED';
    report.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    console.log(`${PREFIX} report ${JSON.stringify(report)}`);
  }
  console.log(`${PREFIX} certificate, domain, and combined re-entry completed`);
}

await main();
