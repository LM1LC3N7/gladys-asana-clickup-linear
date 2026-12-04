// -----------------------------------------------------------------------------
// The manifest is the contract with Gladys and the store: these tests tie it
// to the code, so a key renamed on one side only fails here. When the Gladys
// core is cloned next to this repository (~/code/Gladys), its own manifest
// validator is run too.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ACTIONS,
  BOUNDS,
  BUTTON_BUDGET,
  CONFIG,
  DEFAULTS,
  FEATURES,
  PROVIDER_KEYS,
  PROVIDERS,
  SCENE_ACTION,
  SCENE_BUDGET,
  SCENE_TRIGGERS,
  USER_AGENT,
  VERSION,
} from '../src/constants.js';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../src/app.js';
import { createMemoryStore } from '../src/store.js';
import { ASANA } from './helpers/app.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const manifest = JSON.parse(read('gladys-assistant-integration.json'));
const pkg = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const handlers = read('src/handlers.js');
const field = (key) => manifest.config_schema.find((f) => f.key === key);

function* texts(node, path = '') {
  if (Array.isArray(node)) {
    for (const [i, item] of node.entries()) yield* texts(item, `${path}[${i}]`);
  } else if (node && typeof node === 'object') {
    if ('en' in node || 'fr' in node) {
      yield [path, node];
      return;
    }
    for (const [key, value] of Object.entries(node)) yield* texts(value, `${path}.${key}`);
  }
}

function* objects(node) {
  if (Array.isArray(node)) {
    for (const item of node) yield* objects(item);
  } else if (node && typeof node === 'object') {
    yield node;
    for (const value of Object.values(node)) yield* objects(value);
  }
}

test('the store basics: a device integration, every country, Gladys 5.1', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.equal(manifest.gladys_version, '>=5.1.0', 'scene_actions and scene_triggers need 5.1');
  assert.deepEqual(manifest.categories, ['services']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.countries, undefined, 'the three services serve every country');
  assert.equal(manifest.name, 'asana-clickup-linear');
  assert.ok(manifest.name.length >= 3 && manifest.name.length <= 30, 'the core validator: 3 to 30');
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `description.${lang}: ${length} characters`);
    assert.ok(read(`docs/${lang}.md`).length >= 300, `docs/${lang}.md is too short for the store`);
  }
  assert.match(manifest.description.en, /^Unofficial/);
  assert.match(manifest.description.fr, /^Non officiel/);
  assert.equal(manifest.keywords, undefined);
  assert.equal(manifest.widgets, undefined);
});

test('one version everywhere, semver, never pinned', () => {
  const semver = /^\d+\.\d+\.\d+$/;
  assert.match(pkg.version, semver);
  assert.equal(manifest.version, pkg.version);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(VERSION, pkg.version, 'the User-Agent version');
  assert.ok(USER_AGENT.startsWith(`gladys-asana-clickup-linear/${pkg.version} `));
  assert.equal(
    manifest.docker_image,
    `ghcr.io/lm1lc3n7/gladys-asana-clickup-linear:${pkg.version}`,
  );
  assert.match(manifest.gladys_version, /^>=\d+\.\d+\.\d+$/, 'a range, never one version');
  assert.equal(pkg.scripts.test, 'node --test --test-timeout=60000');
  // The SDK range is read, never pinned here: Dependabot moves it.
  assert.match(pkg.dependencies['@gladysassistant/integration-sdk'], /^\^\d+\.\d+\.\d+$/);
});

test('every text is bilingual, and the words the rules forbid are absent', () => {
  for (const [path, text] of texts(manifest)) {
    assert.ok(text.en?.trim() && text.fr?.trim(), `${path} needs en and fr`);
  }
  const all = [
    'gladys-assistant-integration.json',
    'README.md',
    'docs/en.md',
    'docs/fr.md',
    'src/i18n.js',
    'CHANGELOG.md',
    'TODO.md',
  ]
    .map(read)
    .join('\n');
  // "chiffres" (digits) is a plain word; the forms about encryption are not.
  assert.doesNotMatch(all, /chiffr(?:é|em|er|ag|an)|encrypt/i);
  assert.match('Stockée chiffrée', /chiffr(?:é|em|er|ag|an)/i);
  assert.doesNotMatch('3 à 11 lettres ou chiffres', /chiffr(?:é|em|er|ag|an)/i);
});

test('the configuration matches the code: keys, defaults, bounds, the secrets', () => {
  for (const f of manifest.config_schema) {
    assert.doesNotMatch(f.key, /^gladys_/i);
    if (f.type === 'section') assert.equal(f.default, undefined);
    for (const link of f.links ?? []) assert.match(link.url, /^https:\/\//);
  }
  const keys = manifest.config_schema.filter((f) => f.type !== 'section').map((f) => f.key);
  assert.deepEqual(keys.sort(), Object.values(CONFIG).sort());
  for (const [key, provider] of [
    [CONFIG.ASANA_TOKEN, 'Asana'],
    [CONFIG.CLICKUP_TOKEN, 'ClickUp'],
    [CONFIG.LINEAR_KEY, 'Linear'],
  ]) {
    const secret = field(key);
    assert.equal(secret.type, 'secret');
    assert.equal(secret.required, false, 'only the provider chosen needs its secret');
    assert.equal(secret.default, undefined, 'never a default secret');
    assert.match(
      secret.description.fr,
      new RegExp(`Gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à ${provider}`),
    );
    assert.match(
      secret.description.en,
      new RegExp(`Kept by Gladys in its database, never shown again, sent only to ${provider}`),
    );
  }
  assert.deepEqual(
    field(CONFIG.PROVIDER).options.map((o) => o.value),
    PROVIDER_KEYS,
  );
  for (const key of PROVIDER_KEYS) assert.match(PROVIDERS[key].base, /^https:\/\/[a-z.]+$/);
  for (const [key, value] of Object.entries(DEFAULTS)) assert.equal(field(key).default, value, key);
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    assert.equal(field(key).type, 'number');
    assert.equal(field(key).min, min, key);
    assert.equal(field(key).max, max, key);
    for (const lang of ['en', 'fr'])
      assert.ok(field(key).description[lang].includes(`${max}`), key);
  }
});

test('the device has two features, every column Gladys stores NOT NULL', async () => {
  const gladys = createFakeGladys({ selector: 'asana-clickup-linear', config: ASANA });
  const app = new App({
    gladys,
    store: createMemoryStore(),
    logger: { info() {}, warn() {}, error() {} },
  });
  app.config = (await import('../src/config.js')).normalizeConfig(ASANA);
  const device = app.device();
  assert.ok(device.name.length <= 30);
  assert.deepEqual(
    device.features.map((f) => f.external_id.split(':').at(-1)),
    Object.values(FEATURES),
  );
  for (const f of device.features) {
    for (const column of ['name', 'min', 'max', 'read_only', 'has_feedback']) {
      assert.notEqual(f[column], undefined, column);
    }
  }
});

test('the button, the scene action and the triggers match the handlers and their budgets', () => {
  assert.deepEqual(
    manifest.actions.map((a) => a.key),
    [ACTIONS.TEST],
  );
  assert.ok(handlers.includes('ACTIONS.TEST') && handlers.includes('onSceneAction(SCENE_ACTION'));
  assert.ok(manifest.actions[0].timeout_seconds * 1000 > BUTTON_BUDGET + 2000);
  assert.deepEqual(
    manifest.scene_actions.map((a) => a.key),
    [SCENE_ACTION],
  );
  const scene = manifest.scene_actions[0];
  assert.ok(scene.timeout_seconds * 1000 > SCENE_BUDGET + 2000);
  assert.deepEqual(
    scene.fields.map((f) => [f.key, f.type, f.required]),
    [
      ['name', 'string', true],
      ['notes', 'string', false],
      ['due', 'string', false],
    ],
  );
  assert.deepEqual(
    scene.outputs.map((o) => [o.key, o.type]),
    [
      ['id', 'string'],
      ['url', 'string'],
      ['name', 'string'],
    ],
  );
  assert.deepEqual(
    manifest.scene_triggers.map((t) => t.key),
    Object.values(SCENE_TRIGGERS),
  );
  for (const trigger of manifest.scene_triggers) {
    assert.deepEqual(
      trigger.variables.map((v) => [v.key, v.type]),
      [
        ['name', 'string'],
        ['due', 'string'],
        ['all_day', 'boolean'],
        ['url', 'string'],
        ['provider', 'string'],
      ],
    );
  }
});

test('every select option follows the core rules (label, value, unique)', () => {
  for (const node of objects(manifest)) {
    if (node.type !== 'select' || !Array.isArray(node.options)) continue;
    const values = node.options.map((o) => o.value);
    assert.equal(new Set(values).size, values.length);
    for (const option of node.options) {
      assert.ok(typeof option.value === 'string' || Number.isInteger(option.value));
      for (const lang of ['en', 'fr']) {
        const label = option.label[lang];
        assert.equal(typeof label, 'string');
        assert.ok(label.length > 0 && label === label.trim());
      }
      assert.deepEqual(Object.keys(option).sort(), ['label', 'value']);
    }
  }
  assert.equal(JSON.stringify(manifest).includes('supported_options'), false, 'no option list');
});

test('the licence and the notices ship in the image; LICENSE names nobody', () => {
  const dockerfile = read('Dockerfile');
  assert.match(dockerfile, /COPY LICENSE THIRD_PARTY_NOTICES\.md/);
  assert.doesNotMatch(read('LICENSE'), /Copyright \d{4} [A-Z]/, 'no personal name');
  for (const file of ['README.md', 'docs/en.md', 'docs/fr.md', 'THIRD_PARTY_NOTICES.md']) {
    for (const key of PROVIDER_KEYS) assert.ok(read(file).includes(PROVIDERS[key].host), file);
  }
});

const core = join(homedir(), 'code/Gladys/server/lib/external-integration');
test(
  'the Gladys core validator accepts the manifest',
  { skip: !existsSync(core) && 'Gladys core not cloned' },
  async (t) => {
    // In a child process and a temporary directory: requiring the core opens
    // its database files in the working directory.
    const dir = await mkdtemp(join(tmpdir(), 'asana-clickup-linear-core-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const script = `
      const mod = require(${JSON.stringify(join(core, 'externalIntegration.validateManifest.js'))});
      const validate = mod.validateManifest ?? mod;
      try { validate(${JSON.stringify(manifest)}); process.exit(0); }
      catch (err) { console.log('INVALID', err.message, JSON.stringify(err.properties ?? err.errors ?? '')); process.exit(3); }
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
      cwd: dir,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(
      result.status,
      0,
      result.stdout
        .split('\n')
        .filter((l) => /INVALID/.test(l))
        .join('\n'),
    );
  },
);
