# Container deployment acceptance

This is an isolated test driver, not an alternative production installer.
`deploy/soms.sh` remains interactive-only and manages the registered production
installation. This driver never registers `/etc/soms` and never automatically
stops, deletes, or adopts existing projects.

## Current scope

The intended operator path is two steps: a root-only environment command creates
the shared network, instance files, and CoreDNS once; a non-root deploy command
then starts the three applications from a locally built image tag or digest.
`plan`, `check`, `prepare`, and `start` remain available. `start` still creates
everything in one shot and refuses an existing lab.

**A successful `start` is not federation acceptance.** Administrator onboarding,
Edge confirmation, and HTTPS clients exist as library modules with tests
(`initialize-admin.mjs`, `provision-edge.mjs`), but are not yet exposed through
this CLI. A lab also needs its peers recognized and a certificate trust
arrangement before it can federate. Then run
[the federation workload](../federation-lab/README.md) with
`--acceptance=<lab parent>`: it covers real DNS/SRV discovery, certificate trust
between all three nodes, message convergence under a random 600-operation
workload, and, through its standalone checkpoint, root certificate rotation and
domain re-binding over the admin APIs. A freshly deployed Linux lab running a
locally built image has passed those checks once; they are not part of any
automated suite. Restart and recovery acceptance and TURN relay acceptance still
need independent validation.

## Topology

- One explicit `/28` acceptance bridge is shared by three apps, three independent
  PostgreSQL containers, and CoreDNS. Each app/database pair retains its own
  Compose project, instance root, PostgreSQL data directory, and credentials.
- Database services are uniquely named `alpha-db`, `bravo-db`, and `charlie-db`;
  each instance's `startup.json` uses its own service name as `database.host`.
  PostgreSQL publishes no host ports. The bridge is a shared test trust boundary,
  not per-node network isolation; database authentication remains independent.
- CoreDNS joins that shared bridge at an explicit address. It serves the `.test`
  zone without public DNS forwarding; no host port 53 is published.
- Apps use the test DNS. Docker's embedded resolver still handles service names
  such as `alpha-db` on the shared network.
- A records point to shared-bridge app addresses. SRV records advertise port
  **7667**, the container listener reachable on that bridge. Host mappings are
  for operator bootstrap access and are not advertised as federation endpoints.
- The runner must reach the shared bridge and DNS address. No route or host DNS
  settings are changed to make this work. An unreachable DNS fails startup.
- DNS supplies names, not certificate trust. `.test` domains require an explicit
  test trust arrangement; do not disable TLS verification. Separate per-node
  Caddy internal CAs do not automatically trust one another. The validated lab
  trusted one shared test CA through each node's `startup.json`
  `federation.additionalCaFile`; this driver does not create it.

## Input

Copy [input.example.json](input.example.json) outside the repository and review it.
The example uses the documentation-only `192.0.2.0/24` range and an intentionally
unusable application registry. **It is a schema example, not a deployable plan.**
Replace the image, shared subnet, gateway, and addresses with explicitly reviewed
test allocations. The driver does not choose production subnet policy. Pin images
to the intended test build, preferably by digest; the example DNS image version is
not a claim of a validated deployment or a current security recommendation.

Choose one `/28` network that does not overlap existing Docker, LAN, VPN, or
policy-table routes. The `dns` input owns the shared network configuration; nodes
must not specify per-node subnets or gateways. Reserve eight distinct usable
addresses: gateway, DNS, three apps (`address`), and three databases
(`databaseAddress`). Explicit database addresses prevent Docker's dynamic IPAM
from consuming a later app's address while projects start sequentially.
Keep `reservedHostPorts` inclusive of all protected services; port 7668 must
remain protected in this environment.

All three roots must be direct children of one existing, canonical, root-controlled
lab parent. Their names must match their final path components. `prepare` creates
the roots, not the parent. Do not select a live instance or a directory containing
unrelated work. The sibling `dns/` directory is reserved for this driver.

Input has no passwords or DNS provider credentials. Preparation generates six
independent random secrets in private instance files. Do not commit generated
files or copy passwords into shell arguments.

## Commands

Create the lab once, then deploy a locally built image into it. The two commands
are separate because only environment setup needs root.

```sh
# Root required, once. Writes instance files, creates the shared network, and
# starts DNS. It does not start the three application projects.
sudo node dev/deployment-acceptance/environment.mjs /absolute/path/input.json ENVIRONMENT

# No root. Requires access to the local Docker socket, normally the docker
# group. The image must already be present locally; this command does not pull.
node dev/deployment-acceptance/deploy.mjs /absolute/path/input.json soms:built-locally DEPLOY
node dev/deployment-acceptance/deploy.mjs /absolute/path/input.json 'soms@sha256:…' DEPLOY
```

`deploy` overrides only the app image. It does not read the `image` field from
the input file. Each run stops the three apps and databases, deletes only the
PostgreSQL data directory contents through Docker, then starts them again. This
makes acceptance repeatable. It does not remove the shared network, DNS,
credential files, or Caddy data. A restart or recovery check must not use this
command, because it intentionally discards database state.

`plan` and `check` remain read-only. `prepare` and `start` remain the one-shot
new-deployment path; they refuse an existing lab instead of updating it. Use
`environment` and `deploy` for repeated image runs.

```sh
node dev/deployment-acceptance/run.mjs plan /absolute/path/input.json
node dev/deployment-acceptance/run.mjs check /absolute/path/input.json
```

The local system Docker socket is selected explicitly. Docker/Compose environment
controls are removed from child commands. Startup requires Linux `ip`, Docker
Engine and Compose v2 with JSON configuration output and health waits. Use a Node
version compatible with this checkout.

Generated layout:

```text
lab-parent/
  alpha/{compose.yaml,data/,postgres/}
  bravo/{compose.yaml,data/,postgres/}
  charlie/{compose.yaml,data/,postgres/}
  dns/{compose.yaml,Corefile,test.zone}
```

Each app has only its `/app/data` persistent mount, including Caddy storage.
Application ownership is UID/GID `1000:1000`; PostgreSQL Alpine uses `70:70`.
The shared database password is `1000:70`, mode `0640`. Preparation alone does
not apply these identities; startup validates all fresh instances before doing so.

## Failures and recovery

`prepare` and `start` are new-deployment-only. Existing target directories cause
preparation to fail, and existing project or network resources cause startup to
fail rather than being adopted. `environment` may be repeated only when the
files and shared network already match this lab; it does not repair a partial
lab or recreate DNS. `deploy` clears lab database contents and updates application containers. Nonempty
PostgreSQL data is not recursively repaired or re-owned.

A failed start preserves created resources and reports known network IDs, started
projects, and the attempted project. A daemon may complete a request even when its
response is lost, so that report may not describe every created resource. Inspect
Docker labels, actual mounts, and network membership before any manual cleanup.
There is no automatic `down`, prune, or deletion, and no automatic restart after
partial failure. Do not rerun `prepare` or delete data to make an error disappear.

Keep host port 7668, the phone, `registry-wg-gateway-1`, and WireGuard configuration
untouched. Tests must not infer ownership from a familiar project name alone.

## Tests

```sh
npm run test:tooling
```

These tests also run as part of `npm run test:tooling`. They use temporary
directories, simulated Docker/ownership operations, simulated DNS, and
disposable local HTTPS listeners. They do not prove a real Docker rollout or
cross-container DNS/TLS behavior. Never describe these passing tests as a
completed three-node federation run.
