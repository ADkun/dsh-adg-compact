import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { Config, name as pluginName } from '../index.js'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const source = readFileSync(join(pkg, 'client.js'), 'utf8')

/** Load client.js the way the Web UI loader does, with React stubbed out. */
function loadClient() {
  let exports
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
  }
  const require_ = createRequire(import.meta.url)
  const sandbox = {
    window: { __ModuleLoader__: { load: ({ factory }) => { exports = factory((id) => (id === 'react' ? react : require_(id))) } } },
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  return exports
}

function fakeContext() {
  const registered = []
  const ctx = {
    locale: {
      bind: (ns) => (key) => ns + ':' + key,
      register: (ns, dictionaries) => { ctx.dictionaries = dictionaries; return () => {} },
    },
    configForms: {
      get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: {}, writable: true, revision: 1 }), subscribe: () => () => {}, mutate: async () => true }),
      whileServed: (namespaces, fn) => fn(),
    },
    slots: {
      inject: (name, fn) => fn(),
      register: (meta, component) => {
        registered.push({ meta, component })
        return () => {}
      },
    },
    effect: (fn) => fn(),
  }
  return { ctx, registered }
}

test('the client names the same plugin the server does', () => {
  const client = loadClient()
  assert.equal(client.NS, pluginName)
  // The array comes from another realm, so compare its contents as text.
  assert.equal([...client.inject].join(','), 'slots,locale,configForms,remote,remote.session')
})

test('it offers both languages for every label it renders', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  const keys = Object.keys(zh).sort()
  assert.deepEqual(Object.keys(en).sort(), keys)
  for (const key of keys) assert.ok(zh[key] && en[key], key + ' is missing a translation')
})

test('the form shows every setting the plugin reads, and no key it would ignore', () => {
  // An unknown key is passed through by the host and silently ignored by the
  // plugin, so the two lists have to be the same list.
  const client = loadClient()
  // The array comes from another realm, so compare its contents as text.
  const shown = client.FIELDS.map((field) => field.key).sort()
  assert.equal(shown.join(','), Object.keys(Config.dict).sort().join(','))
})

test('every field it shows says what it does, in both languages', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  for (const field of client.FIELDS) {
    for (const dictionary of [zh, en]) {
      assert.ok(dictionary[field.key], field.key + ' has no label')
      assert.ok(dictionary[field.key + 'Hint'], field.key + ' has no explanation')
    }
  }
})

test('the form refuses exactly what the schema refuses', () => {
  // One table of floors, two readers. Drift here is invisible: the form says
  // "Saved", the plugin clamps the value back to its default, and nothing is set.
  // Percent fields are stored as a share (0.8) and shown as 80, so their floor is
  // read in percent.
  const client = loadClient()
  for (const field of client.FIELDS) {
    if (field.kind !== 'number' && field.kind !== 'percent') continue
    const meta = (Config.dict[field.key] && Config.dict[field.key].meta) || {}
    const expected = field.kind === 'percent' ? Math.round((meta.min === undefined ? 0.01 : meta.min) * 100) : meta.min === undefined ? 1 : meta.min
    assert.equal(field.min, expected, field.key + ' floor')
  }
})

test('the hints that changed with the behaviour say so in both languages', () => {
  // The English side drifted once already (it still promised that the effort always
  // follows the session after the default became "lowest"). These three phrases are
  // the load-bearing half of the sentence, so they are pinned.
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  assert.match(zh.summaryEffortHint, /最低档/)
  assert.match(en.summaryEffortHint, /lowest level/)
  assert.match(zh.summaryModelHint, /回退/)
  assert.match(en.summaryModelHint, /fallback/)
  assert.match(zh.coldCompactAfterMinutesHint, /估计/)
  assert.match(en.coldCompactAfterMinutesHint, /estimate/)
  // "Enter 0 to turn it off" was offered on fields whose floor is 100, 200 or 1000:
  // obeying it earned a second refusal. One sentence per kind of field.
  assert.match(zh.numberRequiredOff, /填 0/)
  assert.doesNotMatch(zh.numberRequiredMin, /填 0/)
  assert.match(en.numberRequiredOff, /enter 0 to turn it off/i)
  assert.doesNotMatch(en.numberRequiredMin, /turn it off/i)
  assert.match(zh.forceFoldAtHint, /100/)
  assert.match(en.forceFoldAtHint, /100/)
  // The reminder's tone is the same promise in both languages: firmer, but never
  // "wrap up". The English side drifted here too (it still said "harder reminder").
  assert.match(zh.noticeStepHint, /不会让你收工/)
  assert.match(en.noticeStepHint, /asks you to stop working/)
  for (const hint of [zh.noticeStepHint, en.noticeStepHint]) {
    assert.doesNotMatch(hint, /更硬|更严厉|harder|sterner/i)
  }
})

test('it lands in all four places the UI can show it', () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  client.apply(ctx)
  const names = registered.map((entry) => entry.meta.name).sort()
  assert.deepEqual(names, ['plugins.bundle.config', 'plugins.row.config', 'settings.section', 'settings.section.icon'])
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  assert.equal(section.meta.id, client.NS)
  assert.equal(typeof section.component, 'function')
})

test('the update namespace is mounted with the four zero-argument calls the service answers', () => {
  const client = loadClient()
  const contribution = client.UPDATE_CONTRIBUTION
  assert.equal(contribution.package, client.NS)
  assert.equal(contribution.descriptors.map((entry) => entry.method).join(','), 'status,checkUpdate,downloadCore,installUpdate')
  for (const descriptor of contribution.descriptors) {
    assert.equal(descriptor.namespace, 'adgcUpdate')
    assert.equal(descriptor.invocation.kind, 'direct')
    assert.equal([...descriptor.parameters].length, 0)
    // A src-json result is what a plain-JavaScript source service publishes;
    // a strict result would need a create() factory the registry can call.
    assert.equal(descriptor.result.mode, 'src-json')
  }
})


/** Render a stubbed element tree the way React would, to surface render crashes. */
function renderToText(node, out = []) {
  if (node == null || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) renderToText(child, out); return out }
  if (typeof node === 'object' && node.type) {
    if (typeof node.type === 'function') renderToText(node.type(node.props || {}), out)
    else renderToText(node.children, out)
  }
  return out
}

test('renders the settings section even when the guarded remote proxy throws on adgcUpdate', async () => {
  // Regression: UpdateCard used to read ctx.remote.adgcUpdate, which the host's
  // Cordis proxy rejects with "cannot get property ... without inject"; that
  // threw during render and blanked the whole settings.section slot.
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  const fakeUpdate = { status: () => Promise.resolve({ ok: true, value: { version: '0.2.0', target: 'x' } }) }
  ctx.remote = {
    $mount: async () => () => {},
    session: { modelCatalog: async () => ({ ok: true, value: { groups: [] } }) },
    get adgcUpdate() { throw new Error('cannot get property "remote.adgcUpdate" without inject') },
  }
  ctx.inject = (deps, callback) => {
    const scope = { remote: { adgcUpdate: fakeUpdate } }
    const dispose = callback(scope)
    return { dispose: () => { if (typeof dispose === 'function') dispose() } }
  }
  client.apply(ctx)
  await Promise.resolve(); await Promise.resolve()

  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  let text
  assert.doesNotThrow(() => { text = renderToText(section.component(props)).join('') })
  assert.match(text, /title/, 'the section still renders its heading')
  // The guarded read is gone: the only remaining adgcUpdate access is the safe one inside ctx.inject.
  assert.doesNotMatch(source, /ctx\.remote\.adgcUpdate/)
})

test('only noteFoldRatio treats an empty box as 0', () => {
  // The empty-box-means-0 path (see save()) must stay scoped to the one field whose 0
  // already means "use the reminder threshold"; every other number still rejects empty.
  const client = loadClient()
  // The array comes from another realm, so compare its contents as text.
  const allow = client.FIELDS.filter((field) => field.allowEmpty).map((field) => field.key)
  assert.equal(allow.join(','), 'noteFoldRatio')
})
