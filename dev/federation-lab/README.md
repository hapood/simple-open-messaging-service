# Three-node federation workload

This directory holds the federation consistency workload and its final audit. The workload runs
against the three-node container acceptance lab that [the deployment acceptance
driver](../deployment-acceptance/README.md) deploys; nothing here starts a backend. Accounts,
sessions, relationships, and messages are created only through the public HTTP APIs, and the audit
reads the three databases through read-only sessions.

Names, addresses, and credentials come from the lab parent directory passed with
`--acceptance=<lab parent>`: node domains and database addresses from `input.json`, and each node's
`data/startup.json`, `data/database_password`, and `data/acceptance_admin_password`. Requests resolve
names through the lab DNS server and trust the lab CA (`federation-ca.pem` in the lab parent) with
TLS verification enabled. DNS/SRV discovery, HTTP signatures, key pinning, state and message feeds,
media, and persistence are the production implementation.

## Layout

| Node | Federation identity | Transition domain         | API origin                  |
| ---- | ------------------- | ------------------------- | --------------------------- |
| A    | `alpha.test`        | `alpha-transition.test`   | `https://alpha.test:7667`   |
| B    | `bravo.test`        | `bravo-transition.test`   | `https://bravo.test:7667`   |
| C    | `charlie.test`      | `charlie-transition.test` | `https://charlie.test:7667` |

The identities above are the domains of the example input; `input.json` decides them. A transition
domain is always `<node name>-transition.test` and exists only while the identity-transition
checkpoint re-binds a node. Each node has its own database, data directory, S2S root and signing
keys, logs, uploads, and media CAS inside its container. The databases are reachable at the
`databaseAddress` planned for each node and publish no host port.

## Run

The lab must be deployed and healthy, each node's administrator initialized, Edge confirmed, and
every peer recognized and available. The invoking user needs read access to the per-node password
files and network access to the planned database addresses. Docker access is not required.

```bash
node dev/federation-lab/p2p/run.mjs --acceptance=/absolute/lab-parent [--prefix=<name>] [--seed=<integer>]
```

| Option                      | Default  | Meaning                                                           |
| --------------------------- | -------- | ----------------------------------------------------------------- |
| `--acceptance=<parent>`     | required | Lab parent directory created by the deployment acceptance driver. |
| `--prefix=<name>`           | `p2p`    | Account prefix for every user the run creates.                    |
| `--seed=<integer>`          | random   | Seed for every random choice; see below.                          |
| `--users-per-node`          | 5        | Users provisioned and OTP-authenticated on each node.             |
| `--groups-per-node`         | 5        | Groups created on each node.                                      |
| `--operations`              | 600      | Random decisions to submit.                                       |
| `--operations-per-second`   | 10       | Shared admission limit for operation starts.                      |
| `--round-size`              | 10       | Random decisions per batch, capped by the available pair count.   |
| `--concurrency`             | 12       | Provisioning concurrency.                                         |
| `--task-timeout-ms`         | 120000   | Wait limit for one task or fixed-scenario step.                   |
| `--progress-every`          | 25       | Decisions between progress lines.                                 |
| `--convergence-timeout-ms`  | 300000   | Limit for the final audit to observe a stable state.              |
| `--convergence-interval-ms` | 1000     | Delay between convergence samples.                                |
| `--convergence-samples`     | 3        | Consecutive passing samples the final audit requires.             |
| `--verbose`                 | off      | Include per-decision detail in the progress output.               |

The runner provisions users and groups, executes the workload, drains the three durable-task
queues, and then waits for the final consistency audit. It does not stop or reset the lab when it
exits, so the resulting accounts and messages remain on the nodes. `--acceptance` is mandatory for
this runner, the read-only recheck, and the identity-transition checkpoint: without it each one
exits before contacting a node.

### Seeds and account prefixes

The seed is random unless `--seed` is given. The resolved integer is printed in the first progress
line and recorded in `provision.json`; pass it back to replay the same random choices. Asynchronous
timing may still change the observed workload.

The prefix must start with a lowercase letter and contain at most 10 lowercase letters, digits, or
hyphens. Accounts persist on the lab, so every run needs a new prefix; a reused prefix fails during
provisioning because the account already exists. A freshly deployed lab remains the acceptance
baseline because retained data and background work can affect timing.

### Identity-transition checkpoint

The workload never changes node identity. Run the checkpoint separately:

```bash
node dev/federation-lab/p2p/identity-transition-container.mjs --acceptance=/absolute/lab-parent
```

It rotates the federation root certificate on alpha, re-binds bravo to its transition domain and
back, and rotates and re-binds charlie the same way. Every step goes through the deployment and
federation admin APIs, and each peer administrator approves the resulting identity review. Adding a
transition domain edits the acceptance DNS zone and restarts the DNS container, so this command
needs Docker socket access in addition to the password files. Each run adds a new root epoch on
alpha and charlie. A re-binding that is not confirmed leaves that node's previous domain without
service until the Edge apply deadline triggers the automatic rollback.

## Artifacts

Reports are token-free and written below `dev/federation-lab/runtime/p2p-runs/<run-id>/`:
`provision.json`, `execution.json`, `coverage.json`, `audit.json`, the resolved namespace and
profile checks, an append-only `operations.jsonl`, an atomic `operations.json`, and
`execution-failure.json` snapshots when a comparison fails. Every progress or error line is also
appended with a UTC timestamp to `progress.jsonl`, which is written independently of the backend
log level and remains available when the workload fails. The journal contains no credentials, OTPs,
cookies, or session tokens. Coverage includes membership re-entry, re-established friendships,
operation types, and fixed-scenario results.

To recheck a run without creating accounts or changing state:

```bash
node dev/federation-lab/p2p/audit-run.mjs path/to/operations.json --acceptance=/absolute/lab-parent
```

This read-only diagnostic does not exercise lazy profile APIs or claim complete workload coverage.

## What the workload checks

The runner provisions and OTP-authenticates 5 users on each node and creates 5 groups per node.
The seed selects two distinct users and reserves one group for each as an active group. All other
groups remain ordinary groups. Activity belongs to the group, so a new owner inherits its behavior
after an ownership transfer.

The selector samples a three-user/three-group window, weights active groups more heavily, and retains
a stateful group when possible. Group candidates are weighted by attraction, pending management work,
and whether the user previously left that active group. Active owners and administrators favor
accepting applications. Active members rarely leave; a pending applicant usually waits instead of
immediately revoking the request. A retained roster MEMBER_UPSERT alone never grants membership: the user's
relationship must also be active, with only the local owner's missing-pair fallback allowed.

Group messages include text, quotes, direct forwards, history forwards, files, and galleries.
Established P2P friends usually send text or media and occasionally withdraw a message or remove the
relationship. Re-established friendships retain their prior messages in the consistency comparison.
The baseline admits at most one ordinary operation per group or P2P pair in a round.

After half the random-operation budget has been submitted, the runner selects one active group and asks its
current owner to dissolve it. The other active group survives until the end. Clients that observe
dissolution stop selecting group actions; discovery returning NOT_FOUND or an explicit GROUP_DISSOLVED
result is recorded as observed unavailability, not an unexplained admission failure. Other failures,
including an unexpected permission rejection or transport ambiguity, still fail the run.

Once an active group has members on different nodes, a bounded scenario sends one original, creates
a remote quote plus DIRECT and HISTORY forwards, and withdraws the original after each step converges.
It verifies public message reads and the forward bundle afterward. The scenario also repeats identical
requests concurrently and after success using the same idempotency key. Ordinary eligible sends may
also be retried. Attempts remain one logical operation. Scenario operations are additional to the
random-operation budget. Failure to reach the scenario's membership preconditions is reported as
missing coverage.

Before random admissions, three mandatory relay cases use four dedicated accounts across all three
nodes: B sends two originals to A, A combines them with its own message and forwards back to B,
then B relays the bundle to C using DIRECT, HISTORY, or additional B-to-A-to-B HISTORY nesting.
These cases run on every workload invocation and do not consume `--operations`.
Each case uses a fresh avatar, verifies that C has neither its CAS row nor file before delivery,
changes B's profile after capture, and checks the complete original author/profile/content snapshot,
descendant closure, deduplicated asset descriptors, local files, and authenticated download bytes.
C never resolves A's profile. Digest-only requests, an unrelated message coordinate, an unrelated
authenticated account, and anonymous requests must all fail to download the existing snapshot avatar.
Evidence and the dedicated operation journal are stored under `forwardRelayScenario` in
`operations.json` and `forwardRelay` in `coverage.json`; any case failure fails execution.

Admissions are globally paced at 10 operation starts per second by default, with slow requests allowed
to overlap. Random batches do not wait for the durable queue to drain or invoke the global convergence
oracle. They observe current state and completed task outcomes only to select later operations; these
observations are not intermediate assertions. Random relationship decisions use only the acting node's
Pair and Intent view.

An outgoing pending request can be cancelled by its sender; it does not schedule an accept/reject on
the remote recipient. Accept/reject submits immediately, without waiting for an incoming request to
reappear. Expected races retain their original result codes, while admission failures, execution
failures (`FAILED`), and unfinished tasks fail the run. Fixed scenarios retain narrow prerequisite waits
when a quote, forward, or withdrawal cannot be submitted until its target is visible; these waits do not
invoke the global convergence oracle.

After all operations, the harness drains all three durable-task queues, including child fanout work.
Task-level business rejections (`REJECTED`) remain in the report but do not prevent the final consistency
audit. The single final audit waits for stable convergence and checks coverage, profiles, seq/originSeq,
message content, tombstones, and actual media digests and lengths. Intermediate states that later
operations overwrite are intentionally not asserted. Midpoint dissolution is submitted without a queue
barrier; the final profile audit remains mandatory.

The default random batch size is 10 (capped by the available pair count), with a
shared admission pacer limiting submission starts to 10 operations per second
across batches. With full batches, round 50 means 500 random operations submitted;
fixed scenarios do not increment the random round number. Progress is printed after
submission, not with the previous round's count. State reads, slow API calls, and
fixed-scenario prerequisites can lower actual throughput; the pacer does not burst
to catch up after a pause. A final partial batch or insufficient eligible operations
can contain fewer than 10 operations.

FILE, IMAGE, VIDEO, AUDIO, and GALLERY carrier URLs are checked against each
node's local thread/sequence before cross-node comparison uses their portable
CAS paths. Metadata, item order, asset digests, and byte lengths remain exact checks.

Each node's administrator password is read from
`<lab parent>/<node>/data/acceptance_admin_password`. The runner temporarily changes the OTP login
rate-limit policy and request-quota defaults through the admin API and restores the previous
configuration before exiting. After operations stop, the final auditor repeatedly reads all three
databases. It compares P2P active pairs and directed intents, and current group rosters and roles. For
each surviving group, it assembles the original-message set from the home databases of CURRENT active
roster members, then compares that set with the authority and all current member peers. Historical
authors and former member peers are excluded from message equality. Dissolved groups have terminal
membership checks but no current-member message equality requirement. For active P2P pairs, both
authors' original messages are compared on both endpoint nodes, including messages predating removal
and re-addition. Selected messages must have positive integer coordinates, unique local seq within the
owning thread, and seq at or below curSeq. Message identity is the author address and the author's
immutable local seq. For a remote group submission, the authority's originSeq identifies that
author-local seq, while the author's confirmed originSeq and other mirrors' originSeq identify the
authority's seq. The auditor checks both directions and the source namespace; it does not require
equal originSeq across all copies. A submission withdrawn before confirmation may retain its
provisional coordinate because the message feed no longer returns its body. P2P author coordinates
remain local. Selected-author seq values need not be contiguous because system messages, withdrawn
messages, and historical authors occupy other slots. Retained deleted messages must agree with the
author and have local tombstones. A missing withdrawn body is accepted only with a deletion fact at
the group authority (or P2P author), completed receiver history scanning with no active or
recoverable history gap, caught-up message and deletion positions, and no pending deletion recovery.
This does not exempt an undeleted retained copy after friendship reauthorization. Live message sets
remain strict.

Quote targets are compared by author address and immutable author-local seq. Each server retains the
coordinate kind it received or published: the author's server keeps its local `seq`, a mirror keeps
`seq` with a `namespaceId`, and the group authority keeps an `originSeq` in its own timeline. The
audit resolves all three to the same author identity. An unresolved local quote uses its publisher
namespace and sourceSeq to resolve the target in the publisher's database, rather than requiring a
local row for a previously withdrawn target. Audit snapshots include source namespaces, sync state,
history gaps, and pending tombstones. FILE/GALLERY assets require live MediaAsset bindings and actual
CAS bytes matching the submitted SHA-256 digest and size; retained transfer-task rows are not
required after completed batches have been cleaned up. The complete oracle also resolves every
positive profile reference through the same authorization-scoped client API used by the UI. Before
issuing profile requests, the harness opens an authenticated SSE stream per viewer. A `PENDING`
response is completed by a `PROFILE_AVAILABLE` wake followed by another database-backed resolution
request; `PROFILE_UNAVAILABLE` reports the returned profile key and reason. Streams are closed when
profile checks finish or fail. It compares the exact revision's name and biography, requires every
referenced avatar file to exist and compares its exact SHA-256 digest. Accepted avatars are stored and
federated byte-for-byte, so any transformation or corruption is a consistency failure. Current P2P
display falls back to its effective relationship reference when there is no later message; group
member display selects the latest member-authored message reference and otherwise the current roster
reference; the group thread profile follows the latest Group Meta group-profile reference. The oracle
must pass for the configured number of consecutive samples. Console output includes provisioning,
per-round selections, admission throughput, active task IDs, convergence samples, audit differences,
the random seed, and artifact paths.

Three concurrent read workers each own a database connection and a REPEATABLE READ, READ ONLY
transaction, giving one internally consistent snapshot per node. These are not a global snapshot;
repeated convergence samples remain necessary. Successful command effects are checked after a round
converges, before subsequent commands can supersede them.

## Logs and timing diagnostics

Backend business and access logs are separate from the workload's `[p2p]` progress output. Each node
writes JSON records to `<lab parent>/<node>/data/logs/soms.log` and rotated files in the same
directory; the same pipeline also writes them to the container's stdout, next to the supervisor's own
lines. Use the node's admin console under Logs → Live tail to change its output level in memory; a
restart restores the startup level. Select `debug` or `trace` to see `execution_measurement`
summaries for annotated business operations and durable-task executions. Correlate backend
timestamps, request IDs, and durable task IDs with `operations.jsonl` and `operations.json`. The
operation journal records admission and terminal outcomes; the interval from `admittedAt` to
`finishedAt` includes queueing and execution and is not the time spent by the runner waiting for
global idleness.

A drain barrier requires two consecutive samples with no pending, processing, or asynchronously
processing tasks on any node. Each sample concurrently issues four status requests per node
(twelve requests for the default topology), including a check for failed tasks, then waits 500
milliseconds before the next sample. The final idle sample returns without another sleep. Drain
progress includes:

| Field                          | Meaning                                                             |
| ------------------------------ | ------------------------------------------------------------------- |
| `elapsed`                      | Total wall-clock time since this barrier began.                     |
| `sample`, `idleSamples`        | Sample number and consecutive idle samples out of two required.     |
| `sampleMs`                     | Wall-clock time for the current sample across all nodes.            |
| Per-node `queryMs`             | Wall-clock time for that node's concurrent status requests.         |
| Per-node `statusMs`            | Individual `PENDING`, `PROCESSING`, and `FAILED` request durations. |
| `queryTotalMs`, `sleepTotalMs` | Cumulative sample time and actual polling sleep time.               |

Concurrent request durations must not be added to estimate elapsed time. Request measurements
include response decoding and any administrator session renewal/retry; they do not isolate SQL
execution. Use backend request logs for that distinction. State changes, slow samples, periodic
progress, and the second idle sample produce drain logs. Two empty-queue lines alone do not mean the
dissolution itself took the entire reported interval.

## Verify changes to the runner

```bash
node --test "dev/federation-lab/**/*.spec.mjs"
npm run test:e2e -- test/federation-lab-snapshot.e2e-spec.ts
```

The unit specs also run as part of `npm run test:tooling`. The PostgreSQL regression test stays
under `test/` to use the repository's isolated, migrated E2E databases. It exercises the lab readers
against the account/profile schema, including local and mirrored groups, addressed members, request
projections, and publisher-scoped profiles. Runner queries must evolve with the schema: groups use
`MessageThread` plus `GroupAccount` and `Profile`; foreign members are addressed references, not
local account rows.
