# Local Development

This guide covers source checkout, local initialization, database setup, and development commands.
For an operator installation, use the [deployment guide](../deployment/deployment.md) instead.

## Requirements

- Node.js 24
- npm
- Caddy
- A reachable PostgreSQL server

On Ubuntu, install the development edge with:

```bash
sudo apt-get update
sudo apt-get install caddy
```

The system service does not need to run. The development scripts start and stop their own Caddy
process with a repository-owned configuration.

## Initialize the Repository

```bash
git clone https://github.com/hapood/simple-open-messaging-service.git
cd simple-open-messaging-service

npm install
npm install --prefix web
npm install --prefix admin-web

mkdir -p data
chmod 700 data
```

Create `data/startup.json` with non-secret connection settings:

```json
{
  "mode": "development",
  "database": { "host": "127.0.0.1", "port": 5432, "name": "soms", "user": "soms" }
}
```

Store the PostgreSQL password in `data/database_password` using a private editor
or password-manager file export, and set its permissions to `0600`. Do not pass
credentials in command arguments or environment variables. SOMS does not load
`.env`; there is no legacy environment configuration import.

The [startup schema](../../src/common/startup-config.ts) defines validated defaults
for other startup parameters. Each backend owns its working directory's `data/`;
program resources remain relative to the installation. Domain identity is
database-backed, not an environment override. Three-node acceptance uses the
container environment, not a local process lab.

## Initialize the Database

```bash
npm run db:migrate
npm run db:status
```

These commands operate on the database selected by the working root's
`data/startup.json` and `data/database_password`. Container acceptance databases
are created and migrated by that environment, not by these commands.

`database/migrations/0000_base.sql` is the greenfield baseline. It includes database functions,
triggers, the local namespace, and the internal system account. Future changes must use new
migration files. `npm run db:baseline` is only for adopting a compatible schema with no migration
history after reviewing its state.

Before the first server start, create a private `data/admin_bootstrap_password`
file (mode `0600`) to seed the initial `admin` account. The seed does not reset an
existing account. Configure deployment identity through the administration flow;
there is no direct identity-binding operator CLI.

## Run a three-node environment

Do not start a local three-process lab. Build the image, deploy it into the
container acceptance environment, and restart the app containers when the
bundles change. The checks remain the same federation checks: recognition,
relationships, messages, and convergence. Only the transport changes: real DNS,
SRV, and TLS instead of a fixed local route.

`npm run build` remains the backend build entry point. `npm run build:development`
builds the backend and both frontends without starting processes. Use
`npm run build:production` for optimized deployment assets without source maps.

## Build and Test

```bash
npm run build
npm run build:production
npm test
npm run test:e2e
npm run federation:conformance

npm run build --prefix web
npm run build:development --prefix web
npm run test:build --prefix web
npm test --prefix web

npm run build --prefix admin-web
npm run build:development --prefix admin-web
npm test --prefix admin-web
```

The root `build` command compiles only the backend and migration runner. `build:production` checks
version synchronization and builds the backend and both optimized frontends. `build:fe` builds both
frontends using their `build:development` entry points. Frontend scripts use `development` rather
than `debug`; native APK build types retain their `debug`/`release` names.

The Angular client has these one-shot build entry points (run with `npm --prefix web run ...`):

| Script              | Default configuration | Output                        |
| ------------------- | --------------------- | ----------------------------- |
| `build`             | `production`          | `web/dist/web/browser`        |
| `build:development` | `development`         | `web/dist/web/browser`        |
| `build:native`      | `production`          | `web/dist/native/browser`     |
| `build:playground`  | `playground`          | `web/dist/playground/browser` |

All four share the same build runner: generate and type-check the push worker, build with AOT,
validate native artifacts when applicable, then inline emitted source maps in that target's output.
Use `-- --configuration development` or `-- --configuration automation` with `build:native` for
non-production builds. Additional Angular arguments such as `--base-href` are forwarded, but AOT,
output paths, and native bundle metadata are owned by the build runner and cannot be overridden.
`verify:native` separately validates reused native artifacts before packaging.

`start` and `start:playground` share worker preparation and use Angular's development server.
`watch` prepares the worker and delegates continuous builds to Angular. These long-running commands
keep external source maps rather than running one-shot postprocessing against active rebuilds.
Application builds default to AOT; the unit-test configuration explicitly uses JIT where required
by the test runner. `test:build` exercises the build pipeline, native validation and map processing.

`federation:conformance` validates the independently versioned protocol release and is not part of
the development startup chain.

See [AGENTS.md](../../AGENTS.md) for repository layout, coding conventions, and additional commands.
