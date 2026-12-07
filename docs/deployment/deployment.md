# Deployment

This guide describes the installer and runtime in this checkout. Use a matching
application image, operator script, and Compose template. Do not assume a published
`latest` image already includes unreleased changes. SOMS is an alpha: use isolated
environments with disposable data until deployment validation is complete.

## Architecture and configuration ownership

The Compose stack has two services:

- `db`: PostgreSQL, with its own data subdirectory inside the instance root.
- `app`: SOMS and Caddy, supervised together in one container. The application
  connects to PostgreSQL over TCP using the `db` service name. PostgreSQL is not
  bundled into the application container, and there is no shared database socket.

SOMS reads configuration from files and the database, not environment variables.
The PostgreSQL image still uses its own standard `POSTGRES_*` settings; these are
third-party initialization settings, not SOMS configuration.

| Configuration | Location | Application |
| --- | --- | --- |
| Database endpoint, username, pool size; backend listener; runtime parameters | `data/startup.json` | Restart after editing |
| Database password | `data/database_password` | Shared with PostgreSQL through a read-only file mount |
| Initial administrator password | `data/admin_bootstrap_password` | Bootstrap only; not an existing-password reset mechanism |
| Generated startup keys, including password pepper and admin signing key | Dedicated files under `data/` | Preserve across restarts and restores |
| Deployment identity and confirmed Edge configuration | Database | Admin deployment workflow |
| DNS provider credentials | Encrypted database records | Candidate credentials become current only on confirmation |
| STUN/TURN configuration, including the REST secret | Encrypted database record `calls:turn-config` | Super-admin Settings panel |
| Federation HTTP concurrency and transport settings | Non-secret database settings | Admin Settings page |

Mutable application files resolve from the working directory's `data/`. The
production container working directory is `/app`; application data is therefore
`/app/data`. An isolated development or test instance uses a different working
root and its own `data/`, database, and ports. Program resources, including
migrations, resolve from the installed program rather than the instance root.

The installer seeds this non-secret startup configuration:

```json
{
  "runtime": "docker",
  "database": {
    "host": "db",
    "port": 5432,
    "name": "soms",
    "user": "soms"
  }
}
```

Omitted startup fields use validated defaults; unknown keys and invalid values
are rejected. For example, `database.poolMax` defaults to 10 and the internal
backend TCP listener defaults to 3000. Database TLS settings are `database.tls`
and `database.caFile`; enabling TLS retains certificate verification. The
complete schema is in [startup-config.ts](../../src/common/startup-config.ts).
The schema currently also contains federation key-lifecycle timing and forwarded
resource policy fields; moving those policies to database-owned settings remains
separate work. Do not use environment-variable overrides for them.

Do not put passwords in startup JSON, Compose arguments, or environment variables.
There is one database password file, not a database URL file plus another copy of
the same password. The installer gives this shared file owner/group `1000:70`
and mode `0640` for the application and `postgres:17-alpine`; other installer
secret files use mode `0600`. Changing database images or user mappings requires
reviewing these permissions.

## Instance directory and fixed configuration entry

The system installer defaults to `/var/lib/soms/app` and lets the operator choose
a dedicated absolute path on another disk. It never derives that path from the
invocation's working directory, changes it based on the invoking user, or falls
back to a different location after a permission failure.

```text
/etc/soms/compose.yaml -> /var/lib/soms/app/compose.yaml

/var/lib/soms/app/
├── compose.yaml
├── data/
│   ├── startup.json
│   ├── database_password
│   ├── admin_bootstrap_password
│   ├── caddy/                 Certificates and other Caddy storage
│   └── ...                    Uploads, signing keys, and other application data
└── postgres/                  PostgreSQL data
```

There is one real Compose file. `/etc/soms/compose.yaml` is only a fixed discovery
link, not a second configuration copy. All persistent bind sources are absolute
paths below the selected instance root; resolving the file through `/etc` cannot
redirect data into `/etc`. The app container has one data mount at `/app/data`,
which also contains Caddy storage. PostgreSQL mounts its own subdirectory and the
single shared password file read-only. No named volumes hold instance state.

The instance root and Compose file are controlled by root. The app data directory
uses UID/GID `1000:1000`, and PostgreSQL data uses `70:70` for the selected Alpine
image. New data directories are private (`0700`); the image's program files remain
at container `/app` and are not covered by a host-root bind mount. Backups cover the
whole instance root, including its configuration and secrets, not just `data/`.
The fixed `/etc` link can be reconstructed from that backup.

The operator script manages one registered system installation with stable Compose
project name `soms`. A different instance directory does not implicitly migrate or
replace it. A fresh instance directory must be absent or empty; a nonempty directory
must contain a recognized existing installation. Control directories and their
ancestor chain must be root-controlled, not replaceable through another user's
writable home directory. Choose a dedicated subdirectory below a data-disk mount,
not the mountpoint itself. The installer rejects mountpoints at or beneath the
instance before actions and checks existing data ownership/modes instead of
recursively changing them.
Broken links, unexpected existing files, and unsupported layouts fail with an
explicit error. Independent test nodes use their own directories and
project identities without registering in the host's `/etc/soms`.

## Install and initial login

Requirements:

- Root privileges, normally obtained by starting the script with `sudo`.
- Linux with a local system Docker Engine, Compose v2 supporting health waits and
  JSON configuration output, OpenSSL, `jq`, `flock`, `findmnt`, and GNU core utilities.
- A controlling terminal for interactive choices and confirmation.
- Access to the selected application image and a matching Compose template.
- A reachable host and control of DNS for later public HTTPS/federation setup.

Run the single [operator script](../../deploy/soms.sh) **without arguments**:

```sh
sudo sh deploy/soms.sh
```

Select **Install / reconfigure**, **Reset administrator password**, **Uninstall**,
or **Exit** from the menu. There are no configuration flags, subcommands, or
noninteractive compatibility modes. Root is checked at entry; the script does
not invoke `sudo` internally. Normal application operation still uses the
non-root container user.

For a streamed invocation, use a trusted release URL:

```sh
curl -fsSL https://YOUR_RELEASE_HOST/soms.sh | sudo sh
# Alternatively:
wget -qO- https://YOUR_RELEASE_HOST/soms.sh | sudo sh
```

These are placeholder URLs, not verified published endpoints. Inspect or verify
the script before executing it as root. Prompts read `/dev/tty`, never script
stdin; the installer therefore works with either downloader without consuming
script text as answers. A noninteractive session fails instead of guessing choices.

Installation discovers the registered root through the fixed entry and asks the
operator to confirm that directory. It loads the selected root's current Compose
configuration, or uses first-install defaults if the directory is new or empty.
It then asks for the application image, bootstrap HTTPS host port, and an optional
matching Compose template URL. Image and port questions therefore show the current
values, not defaults that silently override an existing installation. The complete resolved installer configuration is
displayed and requires `INSTALL` before execution. Empty or different confirmation
cancels; end-of-input fails without proceeding. A new template replaces the Compose
base, not the already confirmed image and port values. Normal reconfiguration
retains operator-owned settings in the current base.

The rendered Compose file is parsed by Compose and its effective JSON model is
checked before replacing the installed file or starting services. The confirmed
image/port and all service mounts must match the supported two-service layout;
includes, environment interpolation, extra persistent mounts, and named volumes
are rejected. All Docker operations target the local system socket explicitly,
not an inherited remote Docker context. Existing project containers must have the
expected instance bind sources before installation, password reset, or uninstall
can target them; a colliding project name does not establish ownership.

Image pull failure does not generate new credentials. The installer seeds startup
files on the host with restrictive permissions; it does not depend on named-volume
copy-up. A private first-install journal distinguishes preparation from a startup
that may already have created a database. Before requesting startup, the journal
is advanced to that second phase. If startup or the health wait is interrupted,
retry preserves credentials and requires PostgreSQL's initialized data; missing
database files do not authorize an empty replacement. Explicit repair is required
if Docker failed before initialization could begin. The journal is cleared only
after both services pass the startup health wait and PostgreSQL has created its
expected data directory. Initial credentials are printed only to the controlling
terminal. Keep that output private.

The bootstrap HTTPS host port defaults to **7667**, mapped to container port 7667.
Choose a different host port at the prompt when necessary. Installation does not
publish port 80 or create an HTTP redirect. Network subnet planning belongs to the
operator: the production installer does not select a private subnet, inspect VPN
routes, or rewrite Docker address pools. Test-specific subnets belong only to the
isolated test network setup.

Open `https://HOST:7667/admin` (or the selected host port). Initial TLS uses a
self-signed certificate; validate that you are reaching your own host before
accepting the warning. Sign in as `admin` and set a permanent password. Domain
binding and HTTPS configuration continue through the administration console, not
installer arguments. Restrict bootstrap reachability until setup is complete.

Every run resolves and confirms the full installer configuration. Existing
credentials and startup files are not reset by reconfiguration. Partial credential
sets or a retained database without matching credentials fail instead of generating
replacements. Legacy `.env`, `database_url`, `postgres_password`, and named-volume
layouts are not imported or migrated automatically. Plan migration separately;
do not run the new installer over an old deployment as an upgrade shortcut.

## Configure domains and HTTPS

Use **Deployment & Edge** in the admin console:

1. Stage the identity domain. Staging does not activate federation under it.
2. Select the Edge configuration and apply it. SOMS captures that domain draft
   for this specific apply, validates the Caddy configuration, persists recovery
   state, and loads the candidate configuration.
3. Open the confirmation entry and explicitly confirm within its deadline
   (normally 120 seconds). A later domain edit cannot replace the domain captured
   by an existing apply.

Confirmation commits the captured identity, Edge settings, and DNS credentials
in one database transaction. Post-commit runtime activation completes before the
same backend instance accepts its next deployment operation. An unconfirmed
apply is rolled back at expiry or during the next startup.

Available Edge modes are:

| Mode | Behavior |
| --- | --- |
| `bootstrap` | Temporary HTTPS entry using the bootstrap certificate |
| `standard` | Direct HTTPS configuration, ordinarily on port 443 |
| `single-port` | Direct HTTPS on a chosen port; use DNS-01 or internal TLS, not `acme-http` |
| `behind-proxy` | Caddy accepts HTTP on its configured internal port; an external proxy owns public TLS |

TLS choices are `internal`, `acme-http`, and `acme-dns`. Internal certificates are
not automatically trusted by remote clients. DNS-01 providers currently supported
by the renderer are Cloudflare, AliDNS, DNSPod, Route53, and DuckDNS. Grant provider
credentials only the DNS permissions required for certificate issuance.

**Changing Edge ports does not change Docker publication, router forwarding, or
firewall rules.** Edit the installed Compose mappings explicitly before switching
to a different listener. The installer’s bootstrap host-port choice only renders a mapping to
container 7667; it does not change the backend listener or the final public SRV
port. Standard ACME challenges also require the appropriate public challenge
ports to be reachable. HTTP redirects remain disabled by the generated direct
Caddy configuration; any challenge listener is not a bootstrap redirect service.

In proxy mode, the public SRV port need not equal the internal HTTP listener port.
DNS preflight results are advisory; they do not prove end-to-end TLS or routing.
The current origin helper does not infer a public HTTPS origin from proxy-mode
listener settings, so do not assume passkeys or advertised client origins are
fully configured simply by selecting proxy mode.

### Identity routing and DNS

Federation discovery is `/somfp/discovery`; versioned endpoints are
`/somfp/v1/*`. When the web domain differs from the identity domain, the identity
host serves only `/somfp/*`, and application hosts reject that surface. When the
same host is used, it serves both. SRV delegation changes the network destination,
not the logical identity host, TLS SNI, or HTTP authority.

Example for identity `example.com` and an externally reachable port 7667:

```dns
soms.example.com.        300 IN A   192.0.2.10
_somfp._tcp.example.com. 300 IN SRV 10 0 7667 soms.example.com.
```

Replace the documentation address with a reachable address, or use AAAA for
IPv6. The SRV target must resolve to the intended server. Caddy must obtain a
certificate covering the identity host as well as any separate application host.
Custom ports, NAT, CGNAT, and split-horizon LAN DNS require explicit network
planning. Publishing a Docker port alone does not establish internet reachability.

### Administration source restrictions

`adminLanOnly` restricts administration by the source address Caddy observes,
including supported private IPv4/IPv6 ranges. It is not a hostname-only rule, and
spoofed forwarding headers are not a substitute for an allowed source address.
A router or proxy that rewrites public traffic to a private source can invalidate
this distinction. Proxy mode with `adminLanOnly` fails closed; establish source
restrictions at a trusted external boundary instead of assuming forwarded headers
are safe. Administrative authentication remains required.

## Startup, hot loading, and failure recovery

The bundled supervisor first waits for PostgreSQL and applies migrations. It then:

1. Renders a minimal bootstrap Caddyfile and starts Caddy from that file.
2. Waits for the local Caddy admin socket, with a bounded readiness period.
3. Starts the backend, which loads the database-backed configuration using an
   HTTP `POST /load` over the local Unix socket.

This is ordinary request/response HTTP, not a persistent control connection.
Caddy continues serving its loaded configuration after a request finishes.
The admin socket is not a published network port. Caddy configuration autosave
is disabled; the database is authoritative, not an autosaved Caddy configuration.
Every generated profile uses `/app/data/caddy` for Caddy file storage, including
bootstrap and hot-loaded profiles, so certificates remain inside the instance backup root.
Merely overwriting a Caddyfile does not reconfigure the running process.

Before a candidate load, the database retains the previous confirmed configuration
and an apply-scoped recovery record. Confirmed DNS credentials use encrypted key
`edge:dns-credentials`; a candidate uses `edge:pending-dns:<applyId>`. Successful
confirmation promotes the candidate, while successful rollback deletes it without
replacing the confirmed credentials. These are encrypted records, not plaintext
values in the ordinary settings table.

A Caddy communication/load failure, failed rollback, or failed post-commit
activation produces a sanitized `ERROR` and terminates the backend nonzero.
The supervisor stops the other child process. Compose's `restart: unless-stopped`
restarts the container with Docker's backoff. There is no separate five-second
application retry loop. Ordinary configuration validation rejection is returned
to the operator and does not trigger a restart.

On restart, an unconfirmed apply is rolled back before serving normal traffic;
otherwise the confirmed configuration is loaded. Recovery records are cleared
only after loading the recovery target and completing database cleanup. Failure
exits again rather than silently continuing with bootstrap routing. If activation
failed after the confirmation transaction committed, restart loads the new,
fully committed configuration; it does not partially revert only the Edge settings.

If the container repeatedly restarts, inspect its logs and correct the underlying
failure. Do not delete pending records or replace credential files to suppress it:
that can destroy recovery information. The supported ownership model is one
backend owner per Caddy instance. Process-local deployment serialization is not
cross-process coordination for multiple application replicas managing one edge.

## Operations

Run Compose explicitly against the fixed configuration entry with the stable
project identity, without implicit `.env` or override discovery:

```sh
sudo docker compose --env-file /dev/null -p soms -f /etc/soms/compose.yaml ps
sudo docker compose --env-file /dev/null -p soms -f /etc/soms/compose.yaml logs --tail 100 app
```

The commands above work independently of the current directory because the
installed bind sources are absolute.

### Reset the initial administrator account

Run `sudo sh deploy/soms.sh`, select **Reset administrator password**, and confirm
the discovered instance directory. Enter the new password twice; both prompts
hide terminal echo. A mismatch or interrupted input does not execute the reset.

The password is sent to the backend reset process through stdin, not command
arguments or environment variables. The reset changes
the `admin` account password and revokes its existing console sessions in one
transaction; the next login must set a permanent password. It does not reset MFA
or other administrators. The app container must be running for this command.

### TURN and push

TURN remains external infrastructure. A super administrator can configure STUN
URLs, TURN URLs, TTL, and the TURN REST secret in **Settings**. The secret must
match the external TURN server. Saved secrets are never returned to the UI;
leaving the secret blank preserves it, while explicitly disabling TURN clears
the TURN URLs and secret. Configuring TURN does not install a TURN server.

Optional Firebase files live under `data/`: `firebase-service-account.json` is
private server-side push credentials; `google-services.json` is the Android
client configuration. Restart after changing these files. No environment-based
Google credential fallback is used by SOMS.

### Updates and backups

Pin an application image version appropriate for your deployment. Run the
interactive operator script, choose **Install / reconfigure**, review the loaded
values, select the new image, and confirm the resolved configuration. Alternatively,
a knowledgeable operator can edit the real Compose file and use:

```sh
sudo docker compose --env-file /dev/null -p soms -f /etc/soms/compose.yaml pull
sudo docker compose --env-file /dev/null -p soms -f /etc/soms/compose.yaml up -d
```

Keep the same instance root and Compose project identity. Read release migration
notes first; the application applies pending SQL migrations at startup. Changing
a bind source or registry link is a storage migration, not an ordinary update.

The entire instance root is the backup boundary: `compose.yaml`, `data/` (including
credentials, keys, uploads, bootstrap TLS, and Caddy storage), and `postgres/`.
Do not copy live PostgreSQL data files as a backup. For a filesystem copy, stop the
app first and then PostgreSQL, verify both have stopped, copy the complete root
while preserving numeric ownership and permissions, then restart the services.
For online backups, use PostgreSQL-aware tooling and coordinate application data
consistency explicitly.

Keep backups outside the instance root because uninstall deletes that root.
Secret files and encrypted database records belong together: losing encryption
keys can make database secrets unusable. Restore initially with the original image
version and compatible PostgreSQL major version. A same-path restore can recreate
`/etc/soms/compose.yaml` as a symlink to the real file. Moving the root requires
reviewing every absolute bind source and the declared instance root before
registering it. The installer does not silently rewrite relocated state.

Test restoration in a separate project and network, with different exposed ports
and copied data. Do not point a test restore at live directories or register it
over the production `/etc/soms/compose.yaml` entry.

### Destructive uninstall

Run `sudo sh deploy/soms.sh`, choose **Uninstall**, verify the instance root and
project name displayed, and type the exact word `DELETE` at the terminal prompt.
Other input cancels; end-of-input never approves deletion.

Uninstall stops and removes the selected Compose project's containers and network,
then deletes that instance root, including its database, uploads, certificates,
credentials, and real Compose file. Only the matching fixed configuration link is
removed; unrelated files in `/etc/soms` are retained. It does not prune global
Docker networks, volumes, or images. If Compose shutdown fails, instance files
are retained. Keep verified backups outside the root before confirming deletion.

## Validation boundaries

Installer tests use a real controlling PTY with fixture-local paths, mocked root
ownership, and a fake Docker daemon. They cover interactive-only operation,
configuration loading, confirmation, credential seeding, registry discovery,
normalized-model rejection, filesystem boundaries, and safe deletion scope. These
are not a live privileged installation test. Unit tests and isolated PostgreSQL
tests cover candidate capture, atomic confirmation, token deadlines under lock
contention, and recovery records. Supervisor tests exercise real process signals
with disposable simulated children.
These tests do not establish a successful production-image rollout, a full Docker
restart/recovery cycle, real certificate issuance, real TURN relay operation, or
three-node DNS/TLS federation convergence. Validate those separately in an isolated
installation before deployment; do not infer readiness from unit-test success.

Three-node container acceptance is not a mode of `deploy/soms.sh`. The production
script owns one registered instance and project name `soms`. The separate planner
in `dev/deployment-acceptance/plan.mjs` only checks an explicit three-node plan:
independent roots, project names, host ports, and caller-supplied `/29` networks.
It does not select subnets, inspect routes, create networks, or write
`/etc/soms/compose.yaml`. `materialize.mjs` can write that plan into an existing
lab parent as three instance directories. It still does not create networks,
start containers, change ownership, or provision domains. Those remain separate
reviewed steps.
