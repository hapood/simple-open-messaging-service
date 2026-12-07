# Setup and Database-Managed Edge Configuration

This document records the current ownership and recovery design. Operator commands
and configuration examples are in the [deployment guide](../deployment/deployment.md).
Earlier proposals for environment configuration, database socket sharing, additional
operator subcommands, and silent fallback after Edge failure are superseded.

## Ownership

One installation has one database, one application owner, and one Caddy edge.
PostgreSQL runs in a separate container and communicates with the app over TCP.
The app container supervises Caddy and the backend together; neither is an
independently scalable replica of the other.

- Non-secret startup configuration: the working root's `data/startup.json`.
- Startup credentials and generated keys: private files under `data/`.
- Deployment identity: `IdentityNamespace(0).domain`, explicitly nullable before binding.
- Confirmed routing: `SystemSetting` key `edge.config`.
- Last-known-good routing: `edge.last_known_good`.
- Pending apply: `edge.pending_apply`.
- Identity draft: `deployment.identity_draft`, including an immutable draft ID.
- DNS credentials: encrypted records, never ordinary plaintext settings.

The [operator script](../../deploy/soms.sh) is root-only and interactive-only:
install/reconfigure, administrator password reset, and destructive uninstall with
`DELETE` confirmation are menu choices, not command-line arguments. Installation
loads current values, asks for the complete set of choices, and requires `INSTALL`
before applying them. It does not generate `.env`, import old credentials, or expose
a direct domain-binding command. Domain changes use the authenticated deployment workflow.

All persistent state belongs to one host instance root, default `/var/lib/soms/app`.
Its real `compose.yaml` is discovered through `/etc/soms/compose.yaml`, a symlink.
Absolute bind sources prevent the fixed entry from changing the data location.
The app mounts only `data/` at `/app/data`, including Caddy storage at
`/app/data/caddy`. PostgreSQL mounts the sibling `postgres/` and reads the same
`data/database_password` through a separate read-only mount. The image's program
files stay at `/app`; the instance root is never mounted over those files.
There is no automatic migration from named volumes or old layouts.

Three-node deployment acceptance uses three independent instances with isolated
roots, project names, credentials, ports, and test-owned networks. Its external
test driver owns special provisioning; production installation must not acquire
lab-only parameters, fixed routes, or writes to another instance's registry entry.

## Progressive setup

1. Start the bootstrap HTTPS listener, default port 7667. Do not publish port 80
   or create an HTTP redirect merely to expose onboarding.
2. Sign in as the seeded administrator and replace the initial password.
3. Stage the identity domain and select Edge/TLS settings.
4. Apply the candidate, verify access through the new endpoint, and confirm within
   the token lifetime, normally 120 seconds.
5. Validate DNS/SRV, certificates, and signed federation behavior. DNS preflight
   is advisory, not proof of external reachability.

Binding a domain alone does not provision TLS. Passkeys require appropriate
confirmed HTTPS origins; bootstrap IP access does not satisfy that requirement.
Behind-proxy mode cannot infer an external HTTPS origin from an internal port.

## Apply journal and credentials

[EdgeService](../../src/edge/edge.service.ts) captures the current identity domain
and the staged identity draft when an apply begins. Rendering uses that captured
domain, including when the current identity is unbound. A later staged edit does
not replace an existing apply's domain.

Before loading Caddy, a database transaction saves:

- apply ID and hashed confirmation token;
- creation time and deadline;
- previous and candidate Edge configurations;
- captured identity draft and previous identity domain;
- phase (`loading`, `awaiting-confirmation`, or `rolling-back`);
- candidate DNS credentials under encrypted key `edge:pending-dns:<applyId>`.

Confirmed DNS credentials remain under `edge:dns-credentials`. They are not
overwritten during apply. Candidate secrets are never stored in the pending
plaintext settings JSON or returned in deployment status.

A successful `/load` advances the phase to `awaiting-confirmation`. Communication
failure is ambiguous: Caddy may have loaded the candidate despite losing its
response. The journal therefore remains authoritative for startup recovery.

## Confirmation and concurrency

The backend serializes apply, confirmation, post-commit identity activation,
rollback, and timer recovery through one process-local queue. It rejects a new
apply while another is pending.

Identity mutations use a transaction advisory lock derived with
`hashtextextended(key, 0)` from the canonical key
`["business-scope", "DEPLOYMENT_IDENTITY", 0]`. The key is shared by all writers
and independent of the mutable domain and apply ID. It is defined in
[deployment-identity-lock.ts](../../src/deployment-identity/deployment-identity-lock.ts).

Confirmation validates the apply ID, token, phase, and deadline. Within one
transaction it locks and verifies the expected current identity, binds the
captured draft when present, promotes credentials, saves the confirmed Edge and
last-known-good configuration, and removes the matching candidate records.
Expiry is checked again after identity-lock acquisition and after the writes,
because database lock waits must not extend token validity. Transaction failure
rolls all these writes back.

`expectedDomain = null` means the current identity must still be unbound. It does
not mean "skip checking". A missing namespace-zero record is an error, not an
unbound state. Draft cleanup compares draft IDs so that a later edit is retained.

Only after commit is the in-memory identity published and federation activation
performed. If activation fails, the process exits for supervised restart and
reloads the complete committed state. It must not restore only the old Edge while
leaving the new identity and credentials committed.

These locks do not make multiple application processes safe owners of one Caddy.
The advisory protocol coordinates participating identity writers; it does not
prevent arbitrary direct SQL. Caddy network requests do not run while holding
that identity transaction lock. Multi-process Edge orchestration remains outside
the current ownership model.

## Rollback and restart

A timer initiates ordinary rollback for an unconfirmed candidate. Rollback loads
the previous configuration with confirmed credentials before clearing the pending
journal and its candidate secret. Matching captured drafts are removed; later
staged edits survive.

Startup first launches Caddy from a generated bootstrap file. The backend then
uses HTTP over the private Unix admin socket to load either the recovery target
or the confirmed configuration. This is request/response control, not a persistent
connection. Caddy autosave is disabled; the database is the source of truth.

Caddy communication/load failures, failed rollback, and failed post-commit
activation emit sanitized ERROR output and terminate the backend nonzero. The
supervisor stops the remaining owner, and Docker's restart policy retries cold
startup. Readiness has a bounded initial wait. There is no application-level
five-second recovery loop and no "warn and keep serving bootstrap" fallback for
the bundled container. Invalid candidate configuration is an ordinary rejected
request, not a reason to restart.

An explicit operator stop remains a clean shutdown. An owner exiting on its own
is treated as failure even if it returns zero. Recovery records survive restart;
only successful restoration and database cleanup remove them.

## Validation and remaining work

Behavioral tests cover draft capture, encrypted candidate isolation, transactional
rollback, initial null identity, duplicate confirmation, confirm/rollback races,
and real PostgreSQL lock waits extending past a token deadline. Supervisor tests
exercise real process signaling with isolated simulated children. Caddy client
tests exercise HTTP over a Unix socket, including interrupted responses.

These are not substitutes for production-image testing, a real Docker restart
cycle, certificate issuance, or real three-node DNS/TLS convergence and final
thread sequence/gap audits. External admin provisioning for the isolated lab,
complete public-origin configuration for reverse proxies, and remaining
startup-policy ownership cleanup are separate work. Do not describe those as
implemented merely because the unit and database tests pass.
