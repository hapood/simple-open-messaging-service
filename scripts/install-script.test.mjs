import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  readlinkSync,
  statSync,
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const installer = fileURLToPath(new URL('../deploy/soms.sh', import.meta.url));
const template = fileURLToPath(
  new URL('../deploy/compose.yaml', import.meta.url),
);
const bundled = readFileSync(template, 'utf8');
const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const startup = JSON.stringify({
  runtime: 'docker',
  database: { host: 'db', port: 5432, name: 'soms', user: 'soms' },
});
const utilities = new Map();
function utility(name) {
  if (!utilities.has(name)) {
    const path = spawnSync('/bin/sh', ['-c', `command -v ${name}`], {
      encoding: 'utf8',
    }).stdout.trim();
    assert.ok(path, `Required test utility is unavailable: ${name}`);
    utilities.set(name, path);
  }
  return utilities.get(name);
}
const python = utility('python3');
assert.ok(
  python,
  'python3 is required: interactive installer tests must not be skipped',
);

const prompts = {
  menu: 'Choose an operation \\[0\\]: ',
  directory: 'Instance data directory \\[[^\\r\\n]+\\]: ',
  image: 'Application image \\[[^\\r\\n]+\\]: ',
  port: 'Bootstrap HTTPS host port \\[[^\\r\\n]+\\]: ',
  url: 'Compose template URL \\(blank: use current or bundled template\\): ',
  install: 'Type INSTALL to apply this configuration: ',
  remove: 'Type DELETE to permanently remove this installation: ',
  password: 'New admin password: ',
  confirmPassword: 'Confirm new admin password: ',
};
const answer = (prompt, value, hidden = false) => ({
  prompt: prompts[prompt],
  value,
  hidden,
});
const eof = (prompt) => ({ prompt: prompts[prompt], eof: true });

// A real controlling terminal is required even for the piped-source case. Each
// answer is sent only after its prompt, so later input cannot hide ordering bugs.
// Hidden input additionally waits for ECHO to be disabled and records that fact.
const ptyHarness = String.raw`
import errno, json, os, pty, re, select, signal, sys, termios, threading, time
config = json.loads(sys.argv[1])
source = open(config['installer'], 'rb').read() if config['piped'] else None
if source is not None:
    source_read, source_write = os.pipe()
pid, fd = pty.fork()
if pid == 0:
    os.chdir(config['cwd'])
    if source is not None:
        os.close(source_write)
        os.dup2(source_read, 0)
        os.close(source_read)
        argv = ['/bin/sh', '-s', '--'] + config['args']
    else:
        argv = ['/bin/sh', config['installer']] + config['args']
    os.execve('/bin/sh', argv, config['env'])
if source is not None:
    os.close(source_read)
    def feed_source():
        try:
            with os.fdopen(source_write, 'wb') as stream:
                stream.write(source)
        except BrokenPipeError:
            pass
    threading.Thread(target=feed_source, daemon=True).start()
output = b''
cursor = 0
sent = 0
echoes = []
error = None
deadline = time.monotonic() + 30
try:
    while True:
        if time.monotonic() > deadline:
            error = 'PTY deadline exceeded waiting for step ' + str(sent)
            os.killpg(pid, signal.SIGKILL)
            break
        ready, _, _ = select.select([fd], [], [], 0.05)
        if not ready:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError as exc:
            if exc.errno == errno.EIO:
                break
            raise
        if not chunk:
            break
        output += chunk
        if sent < len(config['steps']):
            step = config['steps'][sent]
            match = re.search(step['prompt'].encode(), output[cursor:])
            if match:
                cursor += match.end()
                if step.get('hidden'):
                    while termios.tcgetattr(fd)[3] & termios.ECHO:
                        if time.monotonic() > deadline:
                            raise RuntimeError('Password prompt never disabled terminal echo')
                        time.sleep(0.005)
                echoes.append(bool(termios.tcgetattr(fd)[3] & termios.ECHO))
                os.write(fd, b'\x04' if step.get('eof') else (step['value'] + '\n').encode())
                sent += 1
except Exception as exc:
    error = str(exc)
    os.killpg(pid, signal.SIGKILL)
_, status = os.waitpid(pid, 0)
os.close(fd)
print(json.dumps({'status': os.waitstatus_to_exitcode(status),
                  'output': output.decode(errors='replace').replace('\r\n', '\n'),
                  'sent': sent, 'echoes': echoes, 'error': error}))
`;

// Nothing reaches a real daemon or downloader. All credentials are deterministic
// test strings, and all writes (including harness artifacts) stay in the fixture.
function fixture(t) {
  const directory = mkdtempSync('/tmp/opencode/soms-installer-');
  const bin = join(directory, 'bin');
  const installation = join(directory, 'installation');
  const defaultRoot = join(directory, 'default-instance');
  const configRoot = join(directory, 'registry');
  const configEntry = join(configRoot, 'compose.yaml');
  const lockFile = join(directory, 'installer.lock');
  const copiedInstaller = join(directory, 'soms.sh');
  // Only production's three fixed paths are relocated. No test-only production
  // arguments, environment variables, or privilege bypasses are introduced.
  const source = readFileSync(installer, 'utf8');
  writeFileSync(
    copiedInstaller,
    source
      .replaceAll('/var/lib/soms/app', defaultRoot)
      .replaceAll('/etc/soms/compose.yaml', configEntry)
      .replaceAll('/run/lock/soms-installer.lock', lockFile),
  );
  writeFileSync(join(directory, 'compose.yaml'), bundled);
  const rootTemplate = bundled.replaceAll('/var/lib/soms/app', installation);
  const ownership = join(directory, 'ownership');
  const calls = join(directory, 'calls');
  const downloads = join(directory, 'downloads');
  const downloadTemplate = join(directory, 'download-template.yaml');
  mkdirSync(bin);
  writeFileSync(downloadTemplate, bundled);
  const dockerEnvironment = join(directory, 'docker-environment.jsonl');
  const modelOverride = join(directory, 'model-override.json');
  const mounts = join(directory, 'mounts');
  writeFileSync(mounts, '');
  writeFileSync(
    join(bin, 'docker'),
    `#!${python}
import json, os, re, sys
from pathlib import Path
base = Path(${JSON.stringify(directory)})
args = sys.argv[1:]
with open(${JSON.stringify(calls)}, 'a') as log:
    log.write(' '.join(args) + '\\n')
with open(${JSON.stringify(dockerEnvironment)}, 'a') as log:
    log.write(json.dumps({k:v for k,v in os.environ.items() if k.startswith(('DOCKER_', 'COMPOSE_'))}) + '\\n')
if 'config' in args:
    text = Path(args[args.index('-f') + 1]).read_text()
    if 'REJECT_BY_FAKE_COMPOSE' in text: sys.exit(43)
    if '--format' in args:
        if (base / 'model-override.json').exists():
            print((base / 'model-override.json').read_text())
        else:
            root = re.search(r"^x-soms-instance-root: '(.*)' # soms-instance-root$", text, re.M)[1]
            image = re.search(r'^    image: (.*) # soms-app-image$', text, re.M)[1]
            port = re.search(r"^      - '([0-9]+):7667' # soms-bootstrap-port$", text, re.M)[1]
            bind = lambda suffix, target, ro=False: {'type':'bind', 'source':root+'/'+suffix, 'target':target, 'read_only':ro, 'bind':{'create_host_path':False}}
            print(json.dumps({'name':'soms', 'x-soms-instance-root':root, 'services':{
                'app':{'image':image, 'working_dir':'/app', 'ports':[{'mode':'ingress','target':7667,'published':port,'protocol':'tcp'}], 'volumes':[bind('data','/app/data')]},
                'db':{'image':'postgres:17-alpine', 'environment':{'POSTGRES_DB':'soms','POSTGRES_USER':'soms','POSTGRES_PASSWORD_FILE':'/run/secrets/database_password'}, 'volumes':[bind('postgres','/var/lib/postgresql/data'),bind('data/database_password','/run/secrets/database_password',True)]}
            }}))
elif 'pull' in args and (base / 'docker-error').exists(): sys.exit(42)
elif 'down' in args and (base / 'down-error').exists(): sys.exit(44)
elif 'ps' in args:
    if (base / 'project-containers.json').exists():
        print('\\n'.join(json.loads((base / 'project-containers.json').read_text())))
elif 'inspect' in args:
    print(json.dumps(json.loads((base / 'project-containers.json').read_text())[args[-1]]))
elif 'up' in args:
    if (base / 'up-error').exists(): sys.exit(45)
    root = Path(args[args.index('--project-directory') + 1])
    (root / 'postgres' / 'PG_VERSION').write_text('17\\n')
elif 'exec' in args:
    (base / 'reset-stdin').write_bytes(sys.stdin.buffer.read())
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, 'openssl'), '#!/bin/sh\nprintf 0123456789abcdef\n', {
    mode: 0o755,
  });
  // Curated PATH prevents accidental network access and makes wget-only behavior
  // independent of whether the developer machine happens to have curl installed.
  for (const name of [
    'sh',
    'dirname',
    'mktemp',
    'cp',
    'grep',
    'sed',
    'mv',
    'rm',
    'mkdir',
    'cat',
    'touch',
    'stty',
    'awk',
    'tr',
    'od',
    'chmod',
    'rmdir',
    'head',
    'wc',
    'realpath',
    'readlink',
    'ln',
    'flock',
    'find',
    'sort',
    'basename',
    'cut',
    'date',
    'sleep',
    'jq',
  ]) {
    const path = utility(name);
    writeFileSync(join(bin, name), `#!/bin/sh\nexec ${quote(path)} "$@"\n`, {
      mode: 0o755,
    });
  }
  writeFileSync(
    join(bin, 'id'),
    `#!/bin/sh
if [ -f ${quote(join(directory, 'nonroot'))} ]; then printf '1000\\n'; else printf '0\\n'; fi
`,
    { mode: 0o755 },
  );
  const owners = join(directory, 'owners.json');
  writeFileSync(owners, '{}');
  writeFileSync(
    join(bin, 'chown'),
    `#!${python}
import json, os, sys
args = sys.argv[1:]
with open(${JSON.stringify(ownership)}, 'a') as log: log.write(' '.join(args)+'\\n')
owners_file = ${JSON.stringify(owners)}
owners = json.load(open(owners_file))
identity = next(a for a in args if ':' in a)
uid, gid = map(int, identity.split(':'))
for path in args[args.index(identity)+1:]:
    stat = os.stat(path)
    owners[str(stat.st_ino)] = [uid,gid]
json.dump(owners, open(owners_file, 'w'))
`,
    { mode: 0o755 },
  );
  const realStat = utility('stat');
  writeFileSync(
    join(bin, 'stat'),
    `#!${python}
import json, os, sys
args = sys.argv[1:]
if args[0] == '-c' and args[1] in ('%u', '%g', '%u:%g'):
    owner = json.load(open(${JSON.stringify(owners)})).get(str(os.stat(args[-1]).st_ino), [0,0])
    print(str(owner[0]) if args[1]=='%u' else str(owner[1]) if args[1]=='%g' else str(owner[0])+':'+str(owner[1]))
else: os.execv(${JSON.stringify(realStat)}, [${JSON.stringify(realStat)}]+args)
`,
    { mode: 0o755 },
  );
  writeFileSync(join(bin, 'findmnt'), `#!/bin/sh\ncat ${quote(mounts)}\n`, {
    mode: 0o755,
  });
  const setOwner = (path, uid, gid) => {
    const identities = JSON.parse(readFileSync(owners, 'utf8'));
    identities[String(statSync(path).ino)] = [uid, gid];
    writeFileSync(owners, JSON.stringify(identities));
  };
  const env = { ...process.env, PATH: bin };
  const mockDownloader = (name = 'curl') => {
    rmSync(join(bin, 'curl'), { force: true });
    rmSync(join(bin, 'wget'), { force: true });
    writeFileSync(
      join(bin, name),
      `#!/bin/sh
printf '%s\\n' "$*" >> ${quote(downloads)}
${name === 'curl' ? `cp ${quote(downloadTemplate)} "$4"` : `cp ${quote(downloadTemplate)} "$2"`}
`,
      { mode: 0o755 },
    );
  };
  mockDownloader();
  const run = (steps = [], options = {}) => {
    const result = spawnSync(
      python,
      [
        '-c',
        ptyHarness,
        JSON.stringify({
          installer: copiedInstaller,
          cwd: directory,
          args: [],
          piped: false,
          env,
          ...options,
          steps,
        }),
      ],
      { encoding: 'utf8', timeout: 35000 },
    );
    assert.equal(
      result.status,
      0,
      `PTY harness failed: ${result.stderr}\n${result.stdout}`,
    );
    const report = JSON.parse(result.stdout);
    assert.equal(report.error, null, `${report.error}\n${report.output}`);
    assert.equal(
      report.sent,
      steps.length,
      `Unreached prompts: ${JSON.stringify(steps.slice(report.sent))}\n${report.output}`,
    );
    return report;
  };
  const installSteps = (values = {}) => [
    answer('menu', '1'),
    answer('directory', installation),
    answer('image', values.image ?? ''),
    answer('port', values.port ?? ''),
    answer('url', values.url ?? ''),
    values.eof
      ? eof('install')
      : answer('install', values.confirm ?? 'INSTALL'),
  ];
  const install = (values = {}, options = {}) =>
    run(installSteps(values), options);
  const compose = () =>
    readFileSync(join(installation, 'compose.yaml'), 'utf8');
  const logs = () => (existsSync(calls) ? readFileSync(calls, 'utf8') : '');
  const persisted = (content = rootTemplate, register = true) => {
    mkdirSync(installation, { recursive: true, mode: 0o700 });
    chmodSync(installation, 0o700);
    writeFileSync(
      join(installation, 'compose.yaml'),
      content.replaceAll('/var/lib/soms/app', installation),
    );
    if (!existsSync(join(installation, '.installation-pending')))
      writeFileSync(
        join(installation, '.installation-pending'),
        'soms-install-v1\n',
        { mode: 0o600 },
      );
    chmodSync(join(installation, 'compose.yaml'), 0o600);
    if (register && !existsSync(configEntry)) {
      mkdirSync(configRoot, { recursive: true, mode: 0o700 });
      symlinkSync(join(installation, 'compose.yaml'), configEntry);
    }
  };
  const data = join(installation, 'data');
  const seed = (
    files = {
      'startup.json': startup,
      database_password: 'existing-test-password',
    },
  ) => {
    mkdirSync(data, { recursive: true, mode: 0o700 });
    for (const [name, value] of Object.entries(files))
      writeFileSync(join(data, name), value, { mode: 0o600 });
    setOwner(data, 1000, 1000);
    for (const name of Object.keys(files))
      setOwner(join(data, name), 1000, 1000);
    if (existsSync(join(data, 'database_password'))) {
      chmodSync(join(data, 'database_password'), 0o640);
      setOwner(join(data, 'database_password'), 1000, 70);
    }
    if (files['startup.json'] && files.database_password) {
      const postgres = join(installation, 'postgres');
      mkdirSync(postgres, { mode: 0o700, recursive: true });
      setOwner(postgres, 70, 70);
      writeFileSync(join(postgres, 'PG_VERSION'), '17\n');
      rmSync(join(installation, '.installation-pending'), { force: true });
    }
  };
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    bin,
    installation,
    calls,
    env,
    run,
    install,
    installSteps,
    compose,
    logs,
    persisted,
    mockDownloader,
    downloads,
    downloadTemplate,
    copiedInstaller,
    defaultRoot,
    configRoot,
    configEntry,
    lockFile,
    ownership,
    rootTemplate,
    data,
    seed,
    setOwner,
    mounts,
    modelOverride,
    dockerEnvironment,
  };
}

function succeeds(result) {
  assert.equal(result.status, 0, result.output);
}
function noServiceActions(f) {
  assert.doesNotMatch(f.logs(), /(?:pull|run --|up -d|exec -T|down --)/);
}

test('menu offers interactive operations and exit has no side effects', (t) => {
  const f = fixture(t);
  const result = f.run([answer('menu', '0')]);
  succeeds(result);
  assert.match(result.output, /1[^\n]*Install \/ reconfigure/);
  assert.match(result.output, /2[^\n]*Reset administrator password/);
  assert.match(result.output, /3[^\n]*Uninstall/);
  assert.match(result.output, /0[^\n]*Exit/);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(f.installation), false);
});

test('default directory prompt is absolute and independent of working directory; cancel never writes it', (t) => {
  const f = fixture(t);
  const other = join(f.directory, 'another-cwd');
  mkdirSync(other);
  const steps = [answer('menu', '1'), eof('directory')];
  const first = f.run(steps);
  const second = f.run(steps, { cwd: other });
  const pattern = /Instance data directory \[([^\n]+)\]: /;
  const initialDefault = first.output.match(pattern)?.[1];
  assert.equal(initialDefault, f.defaultRoot, first.output);
  assert.equal(second.output.match(pattern)?.[1], initialDefault);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(f.installation), false);
});

for (const args of [
  ['install'],
  ['reset-admin-password'],
  ['uninstall', 'DELETE'],
  ['--help'],
  ['--install-dir', '/unused'],
  ['--image', 'soms:old'],
  ['--bootstrap-port', '8767'],
  ['--compose-url', 'https://example.invalid/compose.yaml'],
  ['--unknown'],
]) {
  test(`retired invocation ${JSON.stringify(args)} is rejected before prompts or Docker`, (t) => {
    const f = fixture(t);
    const result = f.run([], { args });
    assert.notEqual(result.status, 0, result.output);
    assert.doesNotMatch(
      result.output,
      /Choose an operation|Instance data directory/,
    );
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.installation), false);
  });
}

test('absence of a controlling terminal fails before Docker or files', (t) => {
  const f = fixture(t);
  const result = spawnSync('/bin/sh', [f.copiedInstaller], {
    cwd: f.directory,
    env: f.env,
    input: '1\nINSTALL\n',
    detached: true,
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.notEqual(result.status, 0);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(f.installation), false);
});

test('interactive answers override defaults and environment; reinstall loads selected values and preserves credentials', (t) => {
  const f = fixture(t);
  const first = f.install(
    { image: 'registry.example:5000/soms:test', port: '17667' },
    {
      env: {
        ...f.env,
        SOMS_IMAGE: 'ignored',
        SOMS_BOOTSTRAP_PORT: '80',
        SOMS_INSTALL_DIR: '/ignored',
        SOMS_COMPOSE_URL: 'https://ignored.invalid/',
      },
    },
  );
  succeeds(first);
  assert.match(first.output, /https:\/\/127\.0\.0\.1:17667\/admin/);
  assert.match(first.output, /3\. Open Deployment & Edge/);
  assert.match(
    first.output,
    /Later edge port changes require explicit Compose port mappings/,
  );
  const compose = f.compose();
  assert.match(compose, /image: registry\.example:5000\/soms:test/);
  assert.match(compose, /'17667:7667'/);
  assert.doesNotMatch(compose, /\$\{|SOMS_|env_file/);
  assert.equal(existsSync(join(f.installation, '.env')), false);
  const credentials = readFileSync(join(f.data, 'database_password'), 'utf8');
  assert.equal(credentials.trim(), '0123456789abcdef');
  assert.equal(
    readFileSync(join(f.data, 'admin_bootstrap_password'), 'utf8').trim(),
    '0123456789abcdef',
  );
  const second = f.install();
  succeeds(second);
  assert.match(
    second.output,
    /Application image \[registry\.example:5000\/soms:test\]/,
  );
  assert.match(second.output, /Bootstrap HTTPS host port \[17667\]/);
  assert.match(second.output, /already seeded/);
  assert.match(second.output, /127\.0\.0\.1:17667/);
  assert.equal(f.compose(), compose);
  assert.equal(
    readFileSync(join(f.data, 'database_password'), 'utf8'),
    credentials,
  );
  assert.match(
    f.logs(),
    /compose --env-file \/dev\/null --project-directory .* -p soms -f .* up -d/,
  );
  assert.doesNotMatch(f.logs(), /0123456789abcdef|^compose.*(?: -e |--env )/m);
  const ownership = readFileSync(f.ownership, 'utf8');
  assert.match(ownership, /1000:70 .*database_password/);
  assert.match(ownership, /1000:1000 .*data/);
  assert.match(ownership, /70:70 .*postgres/);
  for (const [path, mode] of [
    [f.installation, 0o700],
    [f.data, 0o700],
    [join(f.installation, 'postgres'), 0o700],
    [join(f.data, 'database_password'), 0o640],
    [join(f.data, 'admin_bootstrap_password'), 0o600],
  ])
    assert.equal(statSync(path).mode & 0o777, mode, path);
  assert.equal(
    readlinkSync(f.configEntry),
    join(f.installation, 'compose.yaml'),
  );
  assert.match(
    compose,
    /POSTGRES_PASSWORD_FILE: \/run\/secrets\/database_password/,
  );
  assert.doesNotMatch(f.logs(), /run --/);
  assert.doesNotMatch(
    f.logs(),
    /> \/app\/data\/(?:database_url|postgres_password)/,
  );
});

test('summary describes directory, image, port and template before explicit confirmation', (t) => {
  const f = fixture(t);
  const result = f.install({
    image: 'soms:summary',
    port: '8767',
    confirm: '',
  });
  succeeds(result);
  const summary = result.output
    .split('Type INSTALL to apply this configuration: ')[0]
    .split(
      'Compose template URL (blank: use current or bundled template): ',
    )[1];
  assert.ok(summary, result.output);
  assert.ok(summary.includes(f.installation), summary);
  assert.match(summary, /soms:summary/);
  assert.match(summary, /8767/);
  assert.match(summary, /template|bundled|current|compose/i);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(f.installation), false);
});

for (const confirm of ['', 'install', 'yes', 'INSTALL ']) {
  test(`install confirmation ${JSON.stringify(confirm)} cancels without Docker or writes`, (t) => {
    const f = fixture(t);
    succeeds(f.install({ confirm }));
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.installation), false);
  });
}

for (const stop of ['menu', 'directory', 'image', 'port', 'url', 'install']) {
  test(`EOF at ${stop} does not perform installation actions`, (t) => {
    const f = fixture(t);
    const steps = f.installSteps();
    const index = [
      'menu',
      'directory',
      'image',
      'port',
      'url',
      'install',
    ].indexOf(stop);
    f.run([...steps.slice(0, index), eof(stop)]);
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.installation), false);
  });
}

test('relative deployment directories are rejected without actions', (t) => {
  const f = fixture(t);
  const result = f.run([
    answer('menu', '1'),
    answer('directory', './relative'),
  ]);
  assert.notEqual(result.status, 0, result.output);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(join(f.directory, 'relative')), false);
});

test('blank defaults use 7667; later answers replace mappings and retain operator fields', (t) => {
  const f = fixture(t);
  succeeds(f.install());
  assert.match(f.compose(), /'7667:7667'/);
  const operatorBase = `${f.compose()}\nx-operator-setting: keep-me\n`;
  f.persisted(operatorBase);
  const result = f.install({ port: '8767', image: 'soms:changed' });
  succeeds(result);
  assert.match(f.compose(), /'8767:7667'/);
  assert.match(f.compose(), /image: soms:changed/);
  assert.match(f.compose(), /x-operator-setting: keep-me/);
  assert.doesNotMatch(f.compose(), /'7667:7667'|\$\{/);
  assert.ok(
    f.logs().indexOf('config --format json') < f.logs().indexOf('pull'),
    f.logs(),
  );
});

test('registry discovers root independently of cwd and refuses automatic rebinding', (t) => {
  const f = fixture(t);
  succeeds(f.install({ image: 'soms:first', port: '8767' }));
  const first = f.compose();
  const second = join(f.directory, 'second-installation');
  const blocked = f.run([answer('menu', '1'), answer('directory', second)]);
  assert.notEqual(blocked.status, 0, blocked.output);
  assert.equal(existsSync(second), false);
  assert.equal(
    readlinkSync(f.configEntry),
    join(f.installation, 'compose.yaml'),
  );
  const otherCwd = join(f.directory, 'other-cwd');
  mkdirSync(otherCwd);
  const third = f.install({}, { cwd: otherCwd });
  succeeds(third);
  assert.ok(
    third.output.includes(`Instance data directory [${f.installation}]: `),
  );
  assert.match(third.output, /Application image \[soms:first\]/);
  assert.match(third.output, /Bootstrap HTTPS host port \[8767\]/);
  assert.equal(f.compose(), first);
});

for (const [field, value] of [
  ['port', '0'],
  ['port', '65536'],
  ['port', '80;touch bad'],
  ['port', '07667'],
  ['image', 'x$(touch bad)'],
  ['image', "x' bad"],
  ['image', 'x|bad'],
  ['url', 'file:///tmp/compose.yaml'],
]) {
  test(`unsafe interactive ${field} ${JSON.stringify(value)} fails without actions`, (t) => {
    const f = fixture(t);
    const steps = f.installSteps({ [field]: value });
    const last = { image: 2, port: 3, url: 4 }[field];
    const result = f.run(steps.slice(0, last + 1));
    assert.notEqual(result.status, 0, result.output);
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.installation), false);
    assert.equal(existsSync(join(f.directory, 'bad')), false);
  });
}

for (const [name, corrupt] of [
  ['missing image marker', (s) => s.replace(' # soms-app-image', '')],
  [
    'duplicate image marker',
    (s) => `${s}\n    image: soms:duplicate # soms-app-image\n`,
  ],
  ['missing port marker', (s) => s.replace(' # soms-bootstrap-port', '')],
  [
    'duplicate port marker',
    (s) => `${s}\n      - '8767:7667' # soms-bootstrap-port\n`,
  ],
  [
    'invalid image scalar',
    (s) =>
      s.replace(
        /^    image: .* # soms-app-image$/m,
        '    image: x$(touch bad) # soms-app-image',
      ),
  ],
  [
    'invalid port scalar',
    (s) =>
      s.replace(
        /^      - .* # soms-bootstrap-port$/m,
        "      - '07667:7667' # soms-bootstrap-port",
      ),
  ],
  ['environment interpolation', (s) => `${s}\nx-extra: \${UNSUPPORTED}\n`],
  ['named volume declaration', (s) => `${s}\nvolumes:\n  old-data: {}\n`],
  ['missing instance marker', (s) => s.replace(' # soms-instance-root', '')],
  ['wrong project identity', (s) => s.replace('name: soms #', 'name: other #')],
  [
    'external app data bind',
    (s) =>
      s.replace(
        /^        source: .* # soms-app-data$/m,
        "        source: '/outside/data' # soms-app-data",
      ),
  ],
  [
    'automatic host path creation',
    (s) => s.replace('create_host_path: false', 'create_host_path: true'),
  ],
]) {
  test(`persisted ${name} fails before offering overrides and remains untouched`, (t) => {
    const f = fixture(t);
    const original = corrupt(f.rootTemplate);
    f.persisted(original);
    const result = f.run([
      answer('menu', '1'),
      answer('directory', f.installation),
    ]);
    assert.notEqual(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /Application image \[/);
    assert.equal(f.compose(), original);
    assert.equal(f.logs(), '');
  });
}

for (const operation of ['1', '2', '3']) {
  test(`operation ${operation} refuses legacy .env without executing or mutating it`, (t) => {
    const f = fixture(t);
    f.persisted();
    const legacy = `touch ${quote(join(f.directory, 'executed'))}\nSOMS_IMAGE=legacy\n`;
    writeFileSync(join(f.installation, '.env'), legacy);
    const result = f.run([
      answer('menu', operation),
      answer('directory', f.installation),
    ]);
    assert.notEqual(result.status, 0, result.output);
    assert.match(result.output, /Legacy .env installation is unsupported/);
    assert.equal(readFileSync(join(f.installation, '.env'), 'utf8'), legacy);
    assert.equal(f.compose(), f.rootTemplate);
    assert.equal(f.logs(), '');
    assert.equal(existsSync(join(f.directory, 'executed')), false);
  });
}

for (const downloader of ['curl', 'wget']) {
  test(`piped source reads separate tty answers and supports ${downloader} URL replacement`, (t) => {
    const f = fixture(t);
    f.mockDownloader(downloader);
    succeeds(f.install({ image: 'soms:retained', port: '8767' }));
    f.persisted(`${f.compose()}\nx-old-base: discard-me\n`);
    writeFileSync(f.downloadTemplate, `${bundled}\nx-new-base: replacement\n`);
    const result = f.install(
      { url: 'https://example.invalid/compose.yaml' },
      { piped: true },
    );
    succeeds(result);
    assert.match(f.compose(), /soms:retained/);
    assert.match(f.compose(), /'8767:7667'/);
    assert.match(f.compose(), /x-new-base: replacement/);
    assert.doesNotMatch(f.compose(), /x-old-base/);
    assert.match(
      readFileSync(f.downloads, 'utf8'),
      /https:\/\/example\.invalid\/compose.yaml/,
    );
    const summary = result.output
      .split('Type INSTALL to apply this configuration: ')[0]
      .split(
        'Compose template URL (blank: use current or bundled template): ',
      )[1];
    assert.match(summary, /https:\/\/example\.invalid\/compose.yaml/);
  });
  test(`piped source with blank URL uses default download through ${downloader}`, (t) => {
    const f = fixture(t);
    f.mockDownloader(downloader);
    succeeds(f.install({}, { piped: true }));
    assert.match(f.compose(), /'7667:7667'/);
    assert.match(
      readFileSync(f.downloads, 'utf8'),
      /https:\/\/[^\s]+\/deploy\/compose.yaml/,
    );
  });
}

for (const [name, replacement, validates] of [
  ['missing marker', bundled.replace(' # soms-app-image', ''), false],
  ['duplicate marker', `${bundled}\n    image: bad # soms-app-image\n`, false],
  [
    'Docker config failure',
    `${bundled}\nx-invalid: REJECT_BY_FAKE_COMPOSE\n`,
    true,
  ],
]) {
  test(`replacement ${name} cannot overwrite installed Compose or touch services`, (t) => {
    const f = fixture(t);
    f.persisted(`${bundled}\nx-original: preserve\n`);
    const original = f.compose();
    writeFileSync(f.downloadTemplate, replacement);
    const result = f.install({
      url: 'https://example.invalid/replacement.yaml',
    });
    assert.notEqual(result.status, 0, result.output);
    assert.equal(f.compose(), original);
    noServiceActions(f);
    assert.equal(
      /config --(?:quiet|format json)/.test(f.logs()),
      validates,
      f.logs(),
    );
  });
}

test('failed Docker pull never generates host secrets, registers an instance, or starts services', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.directory, 'docker-error'), '');
  const result = f.install();
  assert.notEqual(result.status, 0, result.output);
  assert.equal(existsSync(f.data), false);
  assert.equal(existsSync(f.configEntry), false);
  assert.doesNotMatch(f.logs(), /up -d/);
});

test('reset reads both passwords with echo disabled and sends the match only on stdin', (t) => {
  const f = fixture(t);
  f.persisted();
  const password = 'test-reset-!$-password';
  const result = f.run([
    answer('menu', '2'),
    answer('directory', f.installation),
    answer('password', password, true),
    answer('confirmPassword', password, true),
  ]);
  succeeds(result);
  assert.deepEqual(result.echoes.slice(-2), [false, false]);
  assert.ok(!result.output.includes(password), result.output);
  assert.equal(
    readFileSync(join(f.directory, 'reset-stdin'), 'utf8'),
    password,
  );
  assert.ok(!f.logs().includes(password));
  assert.doesNotMatch(f.logs(), /pull|run --|up -d|down --/);
});

for (const mode of ['mismatch', 'empty', 'password EOF', 'confirmation EOF']) {
  test(`reset ${mode} never executes the reset command`, (t) => {
    const f = fixture(t);
    f.persisted();
    const steps = [answer('menu', '2'), answer('directory', f.installation)];
    if (mode === 'password EOF') steps.push(eof('password'));
    else {
      steps.push(
        answer('password', mode === 'empty' ? '' : 'first-test-password', true),
      );
      if (mode !== 'empty')
        steps.push(
          mode === 'confirmation EOF'
            ? eof('confirmPassword')
            : answer('confirmPassword', 'different-test-password', true),
        );
    }
    const result = f.run(steps);
    assert.doesNotMatch(
      result.output,
      /first-test-password|different-test-password/,
    );
    assert.equal(existsSync(join(f.directory, 'reset-stdin')), false);
    noServiceActions(f);
    assert.equal(f.compose(), f.rootTemplate);
  });
}

test('uninstall names selected target, ignores environment confirmation, and requires exact DELETE', (t) => {
  const f = fixture(t);
  f.persisted();
  for (const value of ['', 'no', 'delete', 'DELETE ']) {
    const result = f.run(
      [
        answer('menu', '3'),
        answer('directory', f.installation),
        answer('remove', value),
      ],
      { env: { ...f.env, SOMS_UNINSTALL_CONFIRM: 'DELETE' } },
    );
    succeeds(result);
    assert.ok(
      result.output.split('Type DELETE')[0].includes(f.installation),
      result.output,
    );
    assert.equal(existsSync(f.installation), true);
    assert.equal(f.logs(), '');
  }
  f.run([
    answer('menu', '3'),
    answer('directory', f.installation),
    eof('remove'),
  ]);
  assert.equal(f.logs(), '');
  assert.equal(existsSync(f.installation), true);
  const removed = f.run([
    answer('menu', '3'),
    answer('directory', f.installation),
    answer('remove', 'DELETE'),
  ]);
  succeeds(removed);
  assert.match(
    f.logs(),
    /compose --env-file \/dev\/null --project-directory .* -p soms -f .* down --remove-orphans/,
  );
  assert.doesNotMatch(f.logs(), /--volumes|prune/);
  assert.equal(existsSync(f.configEntry), false);
  assert.equal(existsSync(f.installation), false);
});

test('host seed owns startup configuration and every persistent bind stays in the backup root', (t) => {
  const f = fixture(t);
  succeeds(f.install());
  assert.deepEqual(
    JSON.parse(readFileSync(join(f.data, 'startup.json'), 'utf8')),
    {
      runtime: 'docker',
      database: { host: 'db', port: 5432, name: 'soms', user: 'soms' },
    },
  );
  const sources = [...f.compose().matchAll(/^        source: '(.*)' # /gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    sources.sort(),
    [
      join(f.installation, 'postgres'),
      f.data,
      join(f.data, 'database_password'),
    ].sort(),
  );
  assert.equal((f.compose().match(/create_host_path: false/g) ?? []).length, 3);
  assert.doesNotMatch(f.compose(), /^volumes:/m);
  assert.match(f.compose(), /^name: soms # soms-project-name$/m);
});

for (const scenario of [
  { name: 'fresh root', files: {}, state: 'new' },
  {
    name: 'startup only is incomplete',
    files: { 'startup.json': startup },
    error: /Incomplete/i,
  },
  {
    name: 'complete existing volume',
    files: {
      'startup.json': startup,
      database_password: 'test-password',
      admin_bootstrap_password: 'test-admin',
    },
    state: 'ready',
  },
  {
    name: 'admin password removed after login',
    files: { 'startup.json': startup, database_password: 'test-password' },
    state: 'ready',
  },
  {
    name: 'empty database password',
    files: { 'startup.json': startup, database_password: '' },
    error: /Incomplete/,
  },
  {
    name: 'missing database password',
    files: { 'startup.json': startup, admin_bootstrap_password: 'test-admin' },
    error: /Incomplete/,
  },
  {
    name: 'missing startup config',
    files: { database_password: 'test-password' },
    error: /Incomplete/,
  },
  {
    name: 'empty startup config',
    files: { 'startup.json': '' },
    error: /Incomplete/,
  },
  {
    name: 'unsupported old database URL',
    files: { database_url: 'test-legacy' },
    error: /Unsupported legacy/,
  },
]) {
  test(`secret inspection preserves files: ${scenario.name}`, (t) => {
    const f = fixture(t);
    f.persisted();
    f.seed(scenario.files);
    const result = scenario.error
      ? f.run(f.installSteps().slice(0, 5))
      : f.install();
    if (scenario.error) {
      assert.notEqual(result.status, 0, result.output);
      assert.match(result.output, scenario.error);
      assert.equal(f.logs(), '');
    } else succeeds(result);
    for (const [name, value] of Object.entries(scenario.files))
      assert.equal(readFileSync(join(f.data, name), 'utf8'), value);
    if (
      scenario.state === 'ready' &&
      !('admin_bootstrap_password' in scenario.files)
    )
      assert.equal(existsSync(join(f.data, 'admin_bootstrap_password')), false);
  });
}

test('nonroot is refused before menu, lock, Docker, or instance writes', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.directory, 'nonroot'), '');
  const result = f.run();
  assert.notEqual(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /Choose an operation/);
  assert.equal(existsSync(f.lockFile), false);
  assert.equal(existsSync(f.installation), false);
  assert.equal(f.logs(), '');
});

for (const entry of ['regular file', 'broken symlink']) {
  test(`protected registry ${entry} fails without fallback or mutation`, (t) => {
    const f = fixture(t);
    mkdirSync(f.configRoot, { mode: 0o700 });
    if (entry === 'regular file')
      writeFileSync(f.configEntry, 'operator-owned');
    else
      symlinkSync(join(f.directory, 'missing', 'compose.yaml'), f.configEntry);
    const result = f.run([answer('menu', '1')]);
    assert.notEqual(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /Instance data directory/);
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.installation), false);
    assert.equal(
      lstatSync(f.configEntry).isSymbolicLink(),
      entry === 'broken symlink',
    );
    if (entry === 'regular file')
      assert.equal(readFileSync(f.configEntry, 'utf8'), 'operator-owned');
  });
}

test('restored unregistered backup is adopted only after confirmation and keeps credentials', (t) => {
  const f = fixture(t);
  f.persisted(undefined, false);
  f.seed();
  const original = f.compose();
  succeeds(f.install({ confirm: '' }));
  assert.equal(existsSync(f.configEntry), false);
  assert.equal(f.compose(), original);
  assert.equal(f.logs(), '');
  succeeds(f.install());
  assert.equal(
    readlinkSync(f.configEntry),
    join(f.installation, 'compose.yaml'),
  );
  assert.equal(
    readFileSync(join(f.data, 'database_password'), 'utf8'),
    'existing-test-password',
  );
});

for (const name of [
  'unrelated app data',
  'orphan PostgreSQL data',
  'secret symlink',
  'insecure instance',
]) {
  test(`unsafe host state ${name} is refused before confirmation and writes`, (t) => {
    const f = fixture(t);
    f.persisted();
    if (name === 'unrelated app data') f.seed({ uploads: 'existing-content' });
    if (name === 'orphan PostgreSQL data') {
      mkdirSync(join(f.installation, 'postgres'), { mode: 0o700 });
      writeFileSync(join(f.installation, 'postgres', 'PG_VERSION'), '17');
    }
    if (name === 'secret symlink') {
      f.seed({ 'startup.json': startup });
      symlinkSync(
        join(f.directory, 'missing-secret'),
        join(f.data, 'database_password'),
      );
    }
    if (name === 'insecure instance') chmodSync(f.installation, 0o777);
    const steps =
      name === 'insecure instance'
        ? [answer('menu', '1')]
        : f.installSteps().slice(0, 5);
    const result = f.run(steps);
    assert.notEqual(result.status, 0, result.output);
    assert.doesNotMatch(result.output, /Type INSTALL/);
    assert.equal(f.logs(), '');
    assert.equal(f.compose(), f.rootTemplate);
  });
}

test('failed uninstall leaves root and registry; success preserves unrelated registry files', (t) => {
  const f = fixture(t);
  f.persisted();
  f.seed();
  const unrelated = join(f.configRoot, 'operator-note');
  writeFileSync(unrelated, 'keep');
  const failure = join(f.directory, 'down-error');
  writeFileSync(failure, '');
  const steps = [
    answer('menu', '3'),
    answer('directory', f.installation),
    answer('remove', 'DELETE'),
  ];
  assert.notEqual(f.run(steps).status, 0);
  assert.equal(existsSync(f.installation), true);
  assert.equal(
    readlinkSync(f.configEntry),
    join(f.installation, 'compose.yaml'),
  );
  rmSync(failure);
  succeeds(f.run(steps));
  assert.equal(existsSync(f.installation), false);
  assert.equal(existsSync(f.configEntry), false);
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep');
});

test('Docker uses the local system socket and discards inherited Docker/Compose controls', (t) => {
  const f = fixture(t);
  succeeds(
    f.install(
      {},
      {
        env: {
          ...f.env,
          DOCKER_HOST: 'tcp://untrusted.invalid:2376',
          DOCKER_CONTEXT: 'remote',
          DOCKER_TLS_VERIFY: '1',
          DOCKER_CERT_PATH: '/untrusted',
          COMPOSE_FILE: '/untrusted.yaml',
          COMPOSE_PROJECT_NAME: 'other',
          COMPOSE_PROFILES: 'unexpected',
        },
      },
    ),
  );
  for (const line of f.logs().trim().split('\n'))
    assert.ok(line.startsWith('--host unix:///var/run/docker.sock '), line);
  for (const line of readFileSync(f.dockerEnvironment, 'utf8')
    .trim()
    .split('\n'))
    assert.deepEqual(JSON.parse(line), {});
  assert.match(f.logs(), /up -d --wait --wait-timeout 120/);
});

test('piped source ignores cwd files named sh and compose.yaml', (t) => {
  const f = fixture(t);
  writeFileSync(join(f.directory, 'sh'), 'not the installer');
  writeFileSync(join(f.directory, 'compose.yaml'), 'malicious cwd template');
  succeeds(f.install({}, { piped: true }));
  assert.match(readFileSync(f.downloads, 'utf8'), /https:/);
  assert.doesNotMatch(f.compose(), /malicious/);
});

for (const state of [
  'insecure ancestor',
  'nested mount',
  'nonempty root without compose',
]) {
  test(`refuses unsafe filesystem layout: ${state}`, (t) => {
    const f = fixture(t);
    if (state === 'insecure ancestor') chmodSync(f.directory, 0o777);
    if (state === 'nested mount')
      writeFileSync(f.mounts, `${f.installation}/postgres\n`);
    if (state === 'nonempty root without compose') {
      mkdirSync(f.installation, { mode: 0o700 });
      writeFileSync(join(f.installation, 'unrelated'), 'do not adopt');
    }
    const result = f.run(
      state === 'insecure ancestor'
        ? []
        : [answer('menu', '1'), answer('directory', f.installation)],
    );
    assert.notEqual(result.status, 0, result.output);
    assert.equal(f.logs(), '');
    assert.equal(existsSync(f.configEntry), false);
  });
}

for (const damage of [
  'lost postgres',
  'empty postgres',
  'wrong PostgreSQL version',
  'wrong data owner',
  'wrong password group',
  'insecure startup mode',
]) {
  test(`established installation fails closed for ${damage}`, (t) => {
    const f = fixture(t);
    f.persisted();
    f.seed();
    const postgres = join(f.installation, 'postgres');
    if (damage === 'lost postgres') rmSync(postgres, { recursive: true });
    if (damage === 'empty postgres') rmSync(join(postgres, 'PG_VERSION'));
    if (damage === 'wrong PostgreSQL version')
      writeFileSync(join(postgres, 'PG_VERSION'), '16\n');
    if (damage === 'wrong data owner') f.setOwner(f.data, 0, 0);
    if (damage === 'wrong password group')
      f.setOwner(join(f.data, 'database_password'), 1000, 1000);
    if (damage === 'insecure startup mode')
      chmodSync(join(f.data, 'startup.json'), 0o644);
    const result = f.run(f.installSteps().slice(0, 5));
    assert.notEqual(result.status, 0, result.output);
    assert.equal(f.logs(), '');
    assert.equal(
      readFileSync(join(f.data, 'database_password'), 'utf8'),
      'existing-test-password',
    );
    assert.equal(
      existsSync(join(f.installation, '.installation-pending')),
      false,
    );
  });
}

test('failed first startup retains protected pending marker and credentials for safe retry', (t) => {
  const f = fixture(t);
  const failure = join(f.directory, 'up-error');
  writeFileSync(failure, '');
  assert.notEqual(f.install().status, 0);
  const pending = join(f.installation, '.installation-pending');
  assert.equal(statSync(pending).mode & 0o777, 0o600);
  const credentials = readFileSync(join(f.data, 'database_password'), 'utf8');
  assert.equal(
    existsSync(join(f.installation, 'postgres', 'PG_VERSION')),
    false,
  );
  rmSync(failure);
  assert.equal(readFileSync(pending, 'utf8').trim(), 'soms-start-requested-v1');
  const beforeRetry = f.logs();
  const refused = f.run(f.installSteps().slice(0, 5));
  assert.notEqual(refused.status, 0, refused.output);
  assert.equal(f.logs(), beforeRetry);
  assert.equal(
    existsSync(join(f.installation, 'postgres', 'PG_VERSION')),
    false,
  );
  assert.equal(readFileSync(pending, 'utf8').trim(), 'soms-start-requested-v1');
  // Simulate an operator verifying/recovering an existing PG17 database. The
  // installer must not fabricate a new database to recover this journal phase.
  writeFileSync(join(f.installation, 'postgres', 'PG_VERSION'), '17\n');
  succeeds(f.install());
  assert.equal(
    readFileSync(join(f.data, 'database_password'), 'utf8'),
    credentials,
  );
  assert.equal(existsSync(pending), false);
  assert.equal(
    readFileSync(join(f.installation, 'postgres', 'PG_VERSION'), 'utf8').trim(),
    '17',
  );
});

for (const mutation of [
  'extra service',
  'extra bind',
  'short-syntax volume',
  'altered target',
  'writable secret',
  'wrong image',
  'wrong port',
  'named volume',
  'top-level secret',
  'top-level config',
]) {
  test(`rejects unsafe normalized Compose model: ${mutation}`, (t) => {
    const f = fixture(t);
    const bind = (suffix, target, readOnly = false) => ({
      type: 'bind',
      source: join(f.installation, suffix),
      target,
      read_only: readOnly,
      bind: { create_host_path: false },
    });
    const model = {
      name: 'soms',
      'x-soms-instance-root': f.installation,
      services: {
        app: {
          image: 'ghcr.io/simple-open-chat/soms:latest',
          working_dir: '/app',
          ports: [
            {
              target: 7667,
              published: '7667',
              protocol: 'tcp',
              mode: 'ingress',
            },
          ],
          volumes: [bind('data', '/app/data')],
        },
        db: {
          image: 'postgres:17-alpine',
          environment: {
            POSTGRES_DB: 'soms',
            POSTGRES_USER: 'soms',
            POSTGRES_PASSWORD_FILE: '/run/secrets/database_password',
          },
          volumes: [
            bind('postgres', '/var/lib/postgresql/data'),
            bind(
              'data/database_password',
              '/run/secrets/database_password',
              true,
            ),
          ],
        },
      },
    };
    if (mutation === 'extra service')
      model.services.extra = { image: 'unexpected' };
    if (mutation === 'extra bind')
      model.services.app.volumes.push(bind('outside', '/unexpected'));
    if (mutation === 'short-syntax volume')
      model.services.app.volumes.push('/outside:/injected');
    if (mutation === 'altered target')
      model.services.app.volumes[0].target = '/wrong';
    if (mutation === 'writable secret')
      model.services.db.volumes[1].read_only = false;
    if (mutation === 'wrong image') model.services.app.image = 'wrong:image';
    if (mutation === 'wrong port')
      model.services.app.ports[0].published = '8767';
    if (mutation === 'named volume')
      model.services.app.volumes[0] = {
        type: 'volume',
        source: 'outside',
        target: '/app/data',
      };
    if (mutation === 'top-level secret')
      model.secrets = { injected: { file: '/outside' } };
    if (mutation === 'top-level config')
      model.configs = { injected: { file: '/outside' } };
    writeFileSync(f.modelOverride, JSON.stringify(model));
    const result = f.install();
    assert.notEqual(result.status, 0, result.output);
    noServiceActions(f);
    assert.equal(existsSync(f.data), false);
    assert.equal(existsSync(f.configEntry), false);
  });
}

test('escaped-space mount target is rejected before install writes', (t) => {
  const f = fixture(t);
  const root = join(f.directory, 'space root');
  writeFileSync(f.mounts, `${root.replaceAll(' ', '\\x20')}/postgres\n`);
  const result = f.run([answer('menu', '1'), answer('directory', root)]);
  assert.notEqual(result.status, 0, result.output);
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(f.configEntry), false);
  assert.equal(f.logs(), '');
});

test('instance directory that is itself a mountpoint is rejected', (t) => {
  const f = fixture(t);
  writeFileSync(f.mounts, `${f.installation}\n`);
  const result = f.run([
    answer('menu', '1'),
    answer('directory', f.installation),
  ]);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /mountpoint itself/);
  assert.equal(existsSync(f.installation), false);
  assert.equal(f.logs(), '');
});

for (const operation of ['1', '2', '3']) {
  for (const foreign of [false, true]) {
    test(`project ownership ${foreign ? 'foreign rejected' : 'matching accepted'} for operation ${operation}`, (t) => {
      const f = fixture(t);
      f.persisted();
      f.seed();
      const sourceRoot = foreign
        ? join(f.directory, 'foreign-root')
        : f.installation;
      const mount = (suffix, destination, writable = true) => ({
        Type: 'bind',
        Source: join(sourceRoot, suffix),
        Destination: destination,
        RW: writable,
      });
      const container = (service, mounts) => [
        {
          Config: {
            Labels: {
              'com.docker.compose.project': 'soms',
              'com.docker.compose.service': service,
            },
          },
          Mounts: mounts,
        },
      ];
      writeFileSync(
        join(f.directory, 'project-containers.json'),
        JSON.stringify({
          'fixture-app': container('app', [mount('data', '/app/data')]),
          'fixture-db': container('db', [
            mount('postgres', '/var/lib/postgresql/data'),
            mount(
              'data/database_password',
              '/run/secrets/database_password',
              false,
            ),
          ]),
        }),
      );
      const original = f.compose();
      const credentials = readFileSync(
        join(f.data, 'database_password'),
        'utf8',
      );
      const steps =
        operation === '1'
          ? f.installSteps()
          : [
              answer('menu', operation),
              answer('directory', f.installation),
              ...(operation === '2'
                ? [
                    answer('password', 'fixture-password', true),
                    answer('confirmPassword', 'fixture-password', true),
                  ]
                : [answer('remove', 'DELETE')]),
            ];
      const result = f.run(steps);
      assert.match(
        f.logs(),
        /ps -a --filter label=com\.docker\.compose\.project=soms --format/,
      );
      assert.match(f.logs(), /inspect fixture-app/);
      if (foreign) {
        assert.notEqual(result.status, 0, result.output);
        noServiceActions(f);
        assert.equal(f.compose(), original);
        assert.equal(
          readFileSync(join(f.data, 'database_password'), 'utf8'),
          credentials,
        );
        assert.equal(
          readlinkSync(f.configEntry),
          join(f.installation, 'compose.yaml'),
        );
        assert.equal(existsSync(join(f.directory, 'reset-stdin')), false);
      } else succeeds(result);
    });
  }
}

test('private pre-start journal resumes before compose registration exists', (t) => {
  const f = fixture(t);
  mkdirSync(f.installation, { mode: 0o700 });
  const pending = join(f.installation, '.installation-pending');
  writeFileSync(pending, 'soms-install-v1\n', { mode: 0o600 });
  succeeds(f.install());
  assert.equal(existsSync(pending), false);
  assert.equal(
    readFileSync(join(f.installation, 'postgres', 'PG_VERSION'), 'utf8').trim(),
    '17',
  );
  assert.equal(
    readlinkSync(f.configEntry),
    join(f.installation, 'compose.yaml'),
  );
});

test('supervisor and Docker healthcheck use file configuration without app environment', () => {
  const root = new URL('../', import.meta.url);
  for (const path of [
    'docker/supervisor.sh',
    'docker/bootstrap.mjs',
    'docker/healthcheck.mjs',
    'docker/caddy-render.check.mjs',
  ]) {
    assert.doesNotMatch(
      readFileSync(new URL(path, root), 'utf8'),
      /process\.env|\$\{(?:SOMS_|PORT|CADDYFILE|SHUTDOWN_GRACE_SEC)/,
    );
  }
  assert.match(
    readFileSync(new URL('docker/supervisor.sh', root), 'utf8'),
    /cd \/app/,
  );
  assert.doesNotMatch(
    readFileSync(new URL('Dockerfile', root), 'utf8'),
    /^ENV /m,
  );
});
