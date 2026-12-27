import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { Config, name as pluginName } from '../index.js'
import { CONFIG_KEYS } from '../lib/config.mjs'
import { CHECKS, CONTRACTS, seatKey } from '../lib/health.mjs'
import { createIdleWarnings, registerIdleService } from '../lib/idle-warning.mjs'

const pkg = fileURLToPath(new URL('..', import.meta.url))
const source = readFileSync(join(pkg, 'client.js'), 'utf8')

/** Load client.js the way the Web UI loader does, with React stubbed out. */
function loadClient() {
  let exports
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
  }
  const require_ = createRequire(import.meta.url)
  const sandbox = {
    window: { __ModuleLoader__: { load: ({ factory }) => { exports = factory((id) => (id === 'react' ? react : require_(id))) } } },
    console,
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  return exports
}

/**
 * A browser context with the namespaces a Host may or may not have mounted.
 * `ctx.get` is how the client asks for one without tripping Cordis' inject guard,
 * so the fake carries it and hands back exactly the namespaces named here.
 */
function fakeContext(namespaces) {
  const registered = []
  const ctx = {
    get: (name) => (namespaces || {})[name],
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
  const visible = CONFIG_KEYS.filter((k) => !k.legacy).map((k) => k.key).sort()
  assert.equal(shown.join(','), visible.join(','))
  assert.equal(Object.keys(Config.dict).length, CONFIG_KEYS.length)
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
  // follows the session after the default became "lowest"). These phrases are the
  // load-bearing half of the sentence, so they are pinned.
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  assert.match(zh.summaryEffortHint, /默认 minimal/)
  assert.match(zh.summaryEffortHint, /就用 low/)
  assert.match(en.summaryEffortHint, /Default minimal/)
  assert.match(en.summaryEffortHint, /left empty: low/)
  assert.match(zh.summaryModelHint, /回退/)
  assert.match(en.summaryModelHint, /fallback/)
  assert.match(zh.idleWarnWarm, /还没过期/)
  assert.match(en.idleWarnWarm, /not expired/)
  assert.match(zh.idleWarnCold, /已经过期/)
  assert.match(en.idleWarnCold, /already expired/)
  assert.doesNotMatch(zh.idleWarnWarm, /避免过早触发折叠/)
  assert.match(zh.idleFoldAfterMinutesHint, /最小 1/)
  assert.equal(zh.idleFoldMode_off, '关')
  assert.equal(zh.idleFoldMode_warm, '闲置预热折叠')
  assert.equal(zh.idleFoldMode_cold, '闲置唤醒冷折叠')
  assert.equal(en.idleFoldMode_warm, 'Idle pre-warm fold')
  assert.equal(en.idleFoldMode_cold, 'Idle wake cold fold')
  assert.equal(zh.idleFoldWarmTrigger_session, '会话模型发起（默认）')
  assert.equal(zh.idleFoldWarmTrigger_direct, '插件直接发起')
  assert.equal(en.idleFoldWarmTrigger_session, 'Session model (default)')
  assert.equal(en.idleFoldWarmTrigger_direct, 'Plugin, directly')
  // The launcher choice only means something for the warm mode: the hint has to say so.
  assert.match(zh.idleFoldWarmTriggerHint, /只对闲置预热折叠有效/)
  assert.match(en.idleFoldWarmTriggerHint, /For Idle pre-warm fold only/)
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

test('it lands in every place the UI can show it', () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  client.apply(ctx)
  const names = registered.map((entry) => entry.meta.name).sort()
  // Three of these are the composer's input dock: the kernel line, the health row
  // and the fold banner are separate rows with separate lifetimes.
  assert.deepEqual(names, ['conversation.composer.dock', 'conversation.input.dock', 'conversation.input.dock', 'conversation.input.dock', 'conversation.input.dock', 'plugins.bundle.config', 'plugins.row.config', 'settings.section', 'settings.section.icon'])
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  assert.equal(section.meta.id, client.NS)
  assert.equal(typeof section.component, 'function')
  // The fold banner sits above the composer, in its own cell, behind the shipped
  // todo dock (order 0) and ahead of anything appended later.
  const docks = registered.filter((entry) => entry.meta.name === 'conversation.input.dock')
  const dock = docks.find((entry) => entry.meta.id === 'adgc-fold')
  assert.equal(dock.meta.order, 10)
  assert.equal(dock.meta.locale, client.NS)
  assert.equal(typeof dock.component, 'function')
  // The kernel line outranks it: without a current kernel a fold cannot happen.
  const kernel = docks.find((entry) => entry.meta.id === 'adgc-kernel')
  assert.equal(kernel.meta.order, 5)
  assert.equal(kernel.meta.locale, client.NS)
  assert.equal(typeof kernel.component, 'function')
  // The health row sits just below it: narrower than "no kernel" (that one has its
  // own row) and louder than "a fold is running".
  const health = docks.find((entry) => entry.meta.id === 'adgc-health')
  assert.equal(health.meta.order, 6)
  assert.equal(health.meta.locale, client.NS)
  assert.equal(typeof health.component, 'function')
  // The idle warning sits just below health and above the fold banner: it is
  // about a fold that missed its cache, not about a fold in flight.
  const idleWarning = docks.find((entry) => entry.meta.id === 'adgc-idle-warning')
  assert.equal(idleWarning.meta.order, 7)
  assert.equal(idleWarning.meta.locale, client.NS)
  assert.equal(typeof idleWarning.component, 'function')
  // The ledger strip sits in the statistics row under the composer card, after
  // the shipped usage pill (order 1) and before the context ring, which the bar
  // renders after the whole list.
  const ledger = registered.find((entry) => entry.meta.name === 'conversation.composer.dock')
  assert.equal(ledger.meta.id, 'adgc-stats')
  assert.equal(ledger.meta.order, 2)
  assert.equal(ledger.meta.locale, client.NS)
  assert.equal(typeof ledger.component, 'function')
})

test('the kernel line shows for the two states a download would fix, and names which one it is', () => {
  const client = loadClient()
  assert.equal(client.kernelGap(null), null)
  assert.equal(client.kernelGap({}), null)
  // No fix means nothing this page does would change the answer (a pinned path, a
  // platform with no prebuilt kernel): a button there would be a dead end.
  assert.equal(client.kernelGap({ kernel: { state: 'missing' } }), null)
  assert.equal(client.kernelGap({ kernel: { state: 'missing', fix: 'pinned' } }), null)
  assert.equal(client.kernelGap({ kernel: { state: 'missing', fix: 'download' } }), 'missing')
  // An older kernel still folds, so it is the same slot with its own word and verb -
  // and the same test for whether a download could change it.
  assert.equal(client.kernelGap({ kernel: { state: 'stale', fix: 'download' } }), 'stale')
  assert.equal(client.kernelGap({ kernel: { state: 'stale', fix: 'pinned' } }), null)
  assert.equal(client.kernelGap({ kernel: { state: 'unsupported', fix: 'none' } }), null)
  // A file that will not say what it is is not "older": nothing here judges it (I47).
  assert.equal(client.kernelGap({ kernel: { state: 'unknown', fix: 'download' } }), null)
  assert.equal(client.kernelGap({ kernel: { state: 'ready', fix: 'none' } }), null)
  // The two clocks the row was asked for: six seconds, thirty.
  assert.equal(client.KERNEL_DONE_MS, 6000)
  assert.equal(client.KERNEL_POLL_MS, 30000)
  // Every reason a download can name has its own sentence, and it is the same table
  // the settings card reads - two wordings for one failure is one too many.
  const tpl = (key) => (key === 'coreNoRelease' ? 'v{version} is not out yet'
    : key === 'kernelFailed' ? 'install failed: {reason}'
      : key === 'kernelStale' ? 'v{version} is old, wants v{expected}'
        : key)
  assert.equal(client.kernelInstallFailure({ reason: 'unsupported-platform' }, tpl), 'coreUnsupported')
  assert.equal(client.kernelInstallFailure({ reason: 'kernel-busy' }, tpl), 'coreBusy')
  assert.equal(client.kernelInstallFailure({ reason: 'no-release', version: '9.9.9' }, tpl), 'v9.9.9 is not out yet')
  assert.equal(client.kernelInstallFailure({ reason: 'other', message: 'boom' }, tpl), 'install failed: boom')
  assert.equal(client.kernelInstallFailure({}, tpl), 'kernelFailedPlain')
  // The row's sentence, by state: what it is, and - when it is only old - the two
  // versions that make the click worth taking.
  assert.equal(client.kernelLine('missing', {}, tpl), 'kernelMissing')
  assert.equal(client.kernelLine('stale', { version: '0.11.0', expected: '0.12.0' }, tpl), 'v0.11.0 is old, wants v0.12.0')
  // Downloaded is not running: a file that did not take over may not be announced
  // as the kernel in use (R25).
  assert.equal(client.kernelInstalledText({ takeover: true }, tpl), 'kernelInstalled')
  assert.equal(client.kernelInstalledText({ takeover: true }, tpl, 'stale'), 'coreDone')
  assert.equal(client.kernelInstalledText({ takeover: false, version: '0.11.0', chosen: 'C:/x/adgc.exe' }, tpl), 'coreNoTakeover')
  assert.equal(client.kernelInstalledText({ takeover: false, version: '0.11.0', chosen: 'C:/x/adgc.exe' }, tpl, 'stale'), 'coreNoTakeover')
})

test('both sentences are whole in the shipped dictionaries, and they are not each other', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  // A stub t() cannot show a typo in the strings themselves: the placeholder is
  // {expected}, and "内核过期" must be the shipped words, not an echo of the key.
  for (const lang of ['zh', 'en']) {
    const t = (key) => ctx.dictionaries[lang][key]
    const stale = client.kernelLine('stale', { version: '0.12.0', expected: '0.13.0' }, t)
    const missing = client.kernelLine('missing', {}, t)
    for (const line of [stale, missing, t('kernelUpdate'), t('kernelInstall'), t('kernelInstalled'), t('coreDone')]) {
      assert.ok(line && line.length > 0, lang + ': every string the row can show exists')
      assert.doesNotMatch(line, /[{}]/, lang + ': no placeholder left unfilled in "' + line + '"')
    }
    // Both versions, so the reader can judge the click.
    assert.match(stale, /0\.12\.0/)
    assert.match(stale, /0\.13\.0/)
    assert.notEqual(stale, missing)
    assert.notEqual(t('kernelUpdate'), t('kernelInstall'))
  }
  const t = (key) => ctx.dictionaries.zh[key]
  assert.match(client.kernelLine('stale', { version: '0.12.0', expected: '0.13.0' }, t), /^内核过期/)
  assert.match(client.kernelLine('missing', {}, t), /^内核未安装/)
})
test('the banner view: one shape per phase, colour and verb off the same gap', () => {
  const client = loadClient()
  const t = (key) => key
  // installed: says the swap happened, keeps the colour of the click, offers no button
  const installed = client.kernelBannerView({ phase: 'installed', gap: null, intent: 'stale', kernel: null, takeover: { takeover: true }, note: '' }, t)
  assert.equal(installed.phase, 'installed')
  assert.equal(installed.tone, 'warn')
  assert.equal(installed.text, 'coreDone')
  assert.equal(installed.label, null)
  // installing: advice stops telling the reader to click, and it is busy
  const installing = client.kernelBannerView({ phase: 'installing', gap: 'stale', intent: 'stale', kernel: null, takeover: null, note: '' }, t)
  assert.equal(installing.phase, 'installing')
  assert.equal(installing.tone, 'warn')
  assert.equal(installing.text, 'kernelInstalling')
  assert.equal(installing.label, 'coreDownloading')
  assert.equal(installing.busy, true)
  // failed with the gap still there: the failure words and the next action
  const failed = client.kernelBannerView({ phase: 'failed', gap: 'missing', intent: null, kernel: {}, takeover: null, note: 'boom' }, t)
  assert.equal(failed.phase, 'failed')
  assert.equal(failed.tone, 'error')
  assert.equal(failed.text, 'boom')
  assert.equal(failed.label, 'kernelInstall')
  assert.equal(failed.wrap, true)
})

test('the banner view: the idle row is the plain sentence by state, nothing when clean', () => {
  const client = loadClient()
  const t = (key) => key
  const missing = client.kernelBannerView({ phase: 'idle', gap: 'missing', intent: null, kernel: {}, takeover: null, note: '' }, t)
  assert.equal(missing.phase, 'missing')
  assert.equal(missing.tone, 'error')
  assert.equal(missing.text, 'kernelMissing')
  assert.equal(missing.label, 'kernelInstall')
  assert.equal(client.kernelBannerView({ phase: 'idle', gap: 'stale', intent: null, kernel: { version: '1', expected: '2' }, takeover: null, note: '' }, t).tone, 'warn')
  // Nothing wrong, or the user closed it: no row at all.
  assert.equal(client.kernelBannerView({ phase: 'idle', gap: null, intent: null, kernel: {}, takeover: null, note: '' }, t), null)
  assert.equal(client.kernelBannerView({ phase: 'closed', gap: 'missing', intent: null, kernel: {}, takeover: null, note: '' }, t), null)
})

test('the banner view: a failed row with no gap left says nothing; a stuck install keeps the click colour', () => {
  const client = loadClient()
  const t = (key) => key
  // The kernel became current while the answer was in the air: nothing left to act on.
  assert.equal(client.kernelBannerView({ phase: 'failed', gap: null, intent: 'missing', kernel: {}, takeover: null, note: 'boom' }, t), null)
  // Downloaded but did not take over: an "installed" row, but its colour is the click's
  // (error for a missing kernel), not a success green, and it says the file did not win.
  const stuck = client.kernelBannerView({ phase: 'installed', gap: null, intent: 'missing', kernel: null, takeover: { takeover: false, version: '1', chosen: 'p' }, note: '' }, t)
  assert.equal(stuck.phase, 'installed')
  assert.equal(stuck.tone, 'error')
  assert.equal(stuck.text, 'coreNoTakeover')
})


test('a download that lost to another copy says so, stays, and still watches', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => (key === 'coreNoTakeover' ? 'downloaded {version}, {path} still wins' : key)
  let caughtUp = false
  const remote = {
    status: async () => ({ ok: true, value: { kernel: caughtUp
      ? { state: 'ready', fix: 'none', version: '0.13.0' }
      : { state: 'stale', fix: 'download', version: '0.12.0', expected: '0.13.0' } } }),
    // The file was written, but the resolver still finds the older copy first (R25).
    downloadCore: async () => ({ ok: true, value: { version: '0.13.0', takeover: false, chosen: 'D:/tree/target/release/adgc.exe' } }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(mount.tree), 'kernelUpdate').props.onClick()
  await flush()
  const kept = findKernel(mount.tree)
  assert.equal(kept.props['data-adgc-kernel'], 'installed')
  // Never "updated" when the kernel that runs did not change.
  assert.equal(bannerText(kept), 'downloaded 0.13.0, D:/tree/target/release/adgc.exe still wins')
  // It does not close itself after six seconds: the row that says nothing was
  // replaced is the one worth keeping on screen.
  clock.advance(20000)
  assert.equal(findKernel(mount.tree).props['data-adgc-kernel'], 'installed')
  // But it keeps watching, and retires on its own once the kernel catches up.
  caughtUp = true
  clock.advance(30000)
  await flush()
  assert.equal(findKernel(mount.tree), null)
})

test('mid-flight: the row keeps the click it started on, and a moot failure says nothing', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  const stale = { state: 'stale', fix: 'download', version: '0.12.0', expected: '0.13.0' }
  const ready = { state: 'ready', fix: 'none', version: '0.13.0' }
  // The poll can see the new kernel before downloadCore answers. A swap that worked
  // still says "updated" (that is the click), not "installed", and keeps the colour
  // of the row it came from.
  let landed = false
  let release = () => {}
  const winning = {
    status: async () => ({ ok: true, value: { kernel: landed ? ready : stale } }),
    downloadCore: () => { landed = true; return new Promise((resolve) => { release = () => resolve({ ok: true, value: { version: '0.13.0', takeover: true } }) }) },
  }
  const a = render(client.KernelDock, { t, updateRemote: { get: () => winning, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(a.tree), 'kernelUpdate').props.onClick()
  await flush()
  // Let the poll actually see the new kernel while the row still says installing.
  clock.advance(30000)
  await flush()
  assert.equal(findKernel(a.tree).props['data-adgc-kernel'], 'installing')
  release()
  await flush()
  const done = findKernel(a.tree)
  assert.equal(done.props['data-adgc-kernel'], 'installed')
  assert.equal(bannerText(done), 'coreDone')
  assert.equal(done.props.style.borderColor, 'var(--dsw-alias-state-warn-primary)')
  // The same race with a failure: by the time it lands there is nothing wrong any
  // more, so the row goes rather than offering "安装" for a healthy kernel.
  let current = false
  const failing = {
    status: async () => ({ ok: true, value: { kernel: current ? ready : stale } }),
    downloadCore: async () => { current = true; return { ok: true, value: { ok: false, reason: 'kernel-busy' } } },
  }
  const b = render(client.KernelDock, { t, updateRemote: { get: () => failing, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(b.tree), 'kernelUpdate').props.onClick()
  await flush()
  assert.equal(findKernel(b.tree), null)
})

test('nothing installed: one line above the composer, nothing fetched until it is clicked, and it closes itself six seconds after installing', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  const calls = []
  let release = () => {}
  const remote = {
    status: async () => ({ ok: true, value: { kernel: { state: 'missing', fix: 'download', path: 'C:/state/bin/adgc.exe' } } }),
    // Held open, so the "installing" state is observable rather than skipped over.
    downloadCore: () => { calls.push('download'); return new Promise((resolve) => { release = () => resolve({ ok: true, value: { version: '0.11.0', takeover: true } }) }) },
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  const banner = findKernel(mount.tree)
  assert.equal(banner.props['data-adgc-kernel'], 'missing')
  assert.equal(bannerText(banner), 'kernelMissing')
  // The one red line in this plugin - "红色的提示" is the requirement's first word.
  assert.equal(banner.props.style.borderColor, 'var(--dsw-alias-state-error-primary)')
  // A warning is not a licence to download: pointing at the line fetches nothing.
  assert.equal(calls.length, 0)
  // Two exits only - the button and the cross (R26/I61). A row with an action has
  // no third one, and must not look as if it had: no pointer, no body handler.
  assert.equal(banner.props.onClick, undefined)
  assert.equal(banner.props.style.cursor, undefined)
  buttonIn(banner, 'kernelInstall').props.onClick()
  await flush()
  assert.equal(calls.length, 1)
  // While it installs the button says so and cannot be pressed again.
  const busy = findKernel(mount.tree)
  assert.equal(busy.props['data-adgc-kernel'], 'installing')
  const again = buttonIn(busy, 'coreDownloading')
  assert.equal(again.props.disabled, true)
  again.props.onClick()
  await flush()
  assert.equal(calls.length, 1)
  release()
  await flush()
  // Six seconds after it landed the row goes away on its own.
  const done = findKernel(mount.tree)
  assert.equal(done.props['data-adgc-kernel'], 'installed')
  assert.equal(bannerText(done), 'kernelInstalled')
  clock.advance(5999)
  assert.equal(findKernel(mount.tree).props['data-adgc-kernel'], 'installed')
  clock.advance(1)
  assert.equal(findKernel(mount.tree), null)
})

test('the installed line is a plain notice - its body puts it away - and an actionable line is not', async () => {
  const { client, render } = loadWithHooks()
  const t = (key) => key
  let release = () => {}
  const remote = {
    status: async () => ({ ok: true, value: { kernel: { state: 'missing', fix: 'download', path: 'C:/state/bin/adgc.exe' } } }),
    downloadCore: () => new Promise((resolve) => { release = () => resolve({ ok: true, value: { version: '0.11.0', takeover: true } }) }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  // A line with a button keeps its two exits (R26): the body is not a third one.
  assert.equal(findKernel(mount.tree).props.onClick, undefined)
  buttonIn(findKernel(mount.tree), 'kernelInstall').props.onClick()
  await flush()
  assert.equal(findKernel(mount.tree).props.onClick, undefined, 'installing has a button, if a disabled one')
  release()
  await flush()
  // Installed has nothing left to press, so it is a plain notice like the input-dock rows.
  const done = findKernel(mount.tree)
  assert.equal(done.props['data-adgc-kernel'], 'installed')
  assert.equal(done.props.style.cursor, 'pointer', 'the whole body is the target now')
  done.props.onClick({ clientX: 1, clientY: 1, target: { closest: () => null } })
  await flush()
  assert.equal(findKernel(mount.tree), null, 'a click on the installed line puts it away')
})

test('a kernel older than the plugin: same row, amber, and the verb is update', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => (key === 'kernelStale' ? 'v{version} is old, wants v{expected}' : key)
  const calls = []
  let release = () => {}
  const staleKernel = { state: 'stale', fix: 'download', version: '0.11.0', expected: '0.12.0', path: 'C:/state/bin/adgc.exe' }
  const remote = {
    status: async () => ({ ok: true, value: { kernel: staleKernel } }),
    // Held open, so "installing" is observable rather than skipped over.
    downloadCore: () => { calls.push('download'); return new Promise((resolve) => { release = () => resolve({ ok: true, value: { version: '0.12.0', takeover: true } }) }) },
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  const row = findKernel(mount.tree)
  assert.equal(row.props['data-adgc-kernel'], 'stale')
  // Both versions: that is what makes the click worth taking.
  assert.equal(bannerText(row), 'v0.11.0 is old, wants v0.12.0')
  // An older kernel still folds, so this row is not the red that means "nothing runs".
  assert.equal(row.props.style.borderColor, 'var(--dsw-alias-state-warn-primary)')
  assert.equal(calls.length, 0)
  buttonIn(row, 'kernelUpdate').props.onClick()
  await flush()
  assert.equal(calls.length, 1)
  const busy = findKernel(mount.tree)
  assert.equal(busy.props['data-adgc-kernel'], 'installing')
  assert.equal(buttonIn(busy, 'coreDownloading').props.disabled, true)
  release()
  await flush()
  const done = findKernel(mount.tree)
  assert.equal(done.props['data-adgc-kernel'], 'installed')
  // "Updated", not "installed": there was a kernel there before.
  assert.equal(bannerText(done), 'coreDone')
  clock.advance(6000)
  assert.equal(findKernel(mount.tree), null)
  // The verb survives a failure: the button handed back is the one that was pressed.
  const failing = {
    status: async () => ({ ok: true, value: { kernel: staleKernel } }),
    downloadCore: async () => ({ ok: true, value: { ok: false, reason: 'kernel-busy' } }),
  }
  const again = render(client.KernelDock, { t, updateRemote: { get: () => failing, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(again.tree), 'kernelUpdate').props.onClick()
  await flush()
  const failed = findKernel(again.tree)
  assert.equal(failed.props['data-adgc-kernel'], 'failed')
  assert.equal(bannerText(failed), 'coreBusy')
  assert.equal(failed.props.style.borderColor, 'var(--dsw-alias-state-warn-primary)')
  assert.equal(buttonIn(failed, 'kernelUpdate').props.disabled, false)
})

test('the kernel row is amber on every edge, the left one included', async () => {
  const { client, render } = loadWithHooks()
  const t = (key) => (key === 'kernelStale' ? 'v{version} is old, wants v{expected}' : key)
  const staleKernel = { state: 'stale', fix: 'download', version: '0.11.0', expected: '0.12.0', path: 'C:/state/bin/adgc.exe' }
  const remote = {
    status: async () => ({ ok: true, value: { kernel: staleKernel } }),
    downloadCore: async () => ({ ok: true, value: { ok: false, reason: 'kernel-busy' } }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  const edge = computedStyle(findKernel(mount.tree).props.style)
  assert.equal(edge.borderTopColor, 'var(--dsw-alias-state-warn-primary)')
  assert.equal(edge.borderLeftColor, 'var(--dsw-alias-state-warn-primary)', 'the 3px edge the eye reads as state carries the state colour')
  assert.equal(edge.borderLeftWidth, '3px')
  assert.equal(edge.borderRightWidth, '1px')
  assert.equal(edge.borderRightColor, 'var(--dsw-alias-state-warn-primary)')
})

/** What the browser ends up with: React writes the keys in order, and CSSOM expands shorthands. */
function computedStyle(style) {
  const SIDES = ['Top', 'Right', 'Bottom', 'Left']
  const out = {}
  for (const key of Object.keys(style || {})) {
    const value = style[key]
    if (value === undefined || value === null) continue
    if (key === 'border') for (const s of SIDES) for (const p of ['Width', 'Style', 'Color']) out[`border${s}${p}`] = value
    else if (/^border(Color|Width|Style)$/.test(key)) for (const s of SIDES) out[`border${s}${key.slice(6)}`] = value
    else out[key] = value
  }
  return out
}

test('a failure the user can act on is named, and an unnamed one still says what happened', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  // One table for both surfaces (settings card and composer line): the same failure
  // may not be two sentences, and "not published" may never stand in for "could not
  // reach GitHub" - the first sends the user looking for a release that exists.
  for (const lang of ['zh', 'en']) {
    const t = (key) => ctx.dictionaries[lang][key]
    assert.equal(client.coreReasonText({ reason: 'unsupported-platform' }, t), t('coreUnsupported'))
    assert.equal(client.coreReasonText({ reason: 'kernel-busy' }, t), t('coreBusy'))
    assert.match(client.coreReasonText({ reason: 'no-release', version: '9.9.9' }, t), /9\.9\.9/)
    assert.notEqual(client.coreReasonText({ reason: 'no-network' }, t), client.coreReasonText({ reason: 'no-release', version: '9.9.9' }, t))
    assert.doesNotMatch(client.coreReasonText({ reason: 'no-network' }, t), /[{}]/)
    assert.doesNotMatch(client.coreReasonText({ reason: 'rate-limited' }, t), /[{}]/)
    // A lookup that found no release at all (no version to name) says so plainly,
    // not "v is not published" with a dangling version (the check path has no version).
    assert.equal(client.coreReasonText({ reason: 'no-release' }, t), t('coreNoReleasePlain'))
    assert.doesNotMatch(client.coreReasonText({ reason: 'no-release' }, t), /\bv\b/)
    // The network sentence is action-neutral: this one table feeds the check button,
    // the download button and the install/update-kernel button, so it may not claim
    // one action's verb - M-9 walks "更新内核" and must not read "检查更新失败".
    assert.doesNotMatch(client.coreReasonText({ reason: 'no-network' }, t), /检查更新|check for updates/)
    // Anything else is left to the caller: a raw reason beats a wrong sentence.
    assert.equal(client.coreReasonText({ reason: 'something-else' }, t), null)
  }
})

test('a failed install says why and gives the button back', async () => {
  const { client, render } = loadWithHooks()
  const t = (key) => key
  let attempts = 0
  const remote = {
    status: async () => ({ ok: true, value: { kernel: { state: 'missing', fix: 'download' } } }),
    downloadCore: async () => {
      attempts += 1
      return attempts === 1
        ? { ok: true, value: { ok: false, reason: 'kernel-busy', message: 'held by another process' } }
        : { ok: true, value: { version: '0.11.0' } }
    },
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(mount.tree), 'kernelInstall').props.onClick()
  await flush()
  const failed = findKernel(mount.tree)
  assert.equal(failed.props['data-adgc-kernel'], 'failed')
  // The reason travels: "held by another DSH" is something the user can act on,
  // a generic "install failed" is not.
  assert.equal(bannerText(failed), 'coreBusy')
  const retry = buttonIn(failed, 'kernelInstall')
  assert.equal(retry.props.disabled, false)
  retry.props.onClick()
  await flush()
  assert.equal(attempts, 2)
  assert.equal(findKernel(mount.tree).props['data-adgc-kernel'], 'installed')
})

test('a failed call carries its reason to the row, and says so plainly when it has none', async () => {
  // Two envelopes can fail: the call itself ({ok:false, reason, message}) and the
  // service's answer inside .value. A transport failure printed as "install failed"
  // with no reason leaves the reader with no next step, so the reason is carried.
  const t = (key) => (key === 'kernelFailed' ? '安装失败：{reason}' : key)
  const { client, render } = loadWithHooks()
  const missing = async () => ({ ok: true, value: { kernel: { state: 'missing', fix: 'download' } } })
  const first = render(client.KernelDock, {
    t,
    updateRemote: { get: () => ({ status: missing, downloadCore: async () => ({ ok: false, reason: 'error', message: 'remote not mounted' }) }), subscribe: () => () => {} },
  })
  await flush()
  buttonIn(findKernel(first.tree), 'kernelInstall').props.onClick()
  await flush()
  assert.match(bannerText(findKernel(first.tree)), /remote not mounted/)
  // Nothing to quote: say so rather than print a dangling colon.
  const second = render(client.KernelDock, {
    t,
    updateRemote: { get: () => ({ status: missing, downloadCore: async () => ({ ok: false }) }), subscribe: () => () => {} },
  })
  await flush()
  buttonIn(findKernel(second.tree), 'kernelInstall').props.onClick()
  await flush()
  assert.equal(bannerText(findKernel(second.tree)), 'kernelFailedPlain')
})

test('closing the line is final for this page, and the poll does not bring it back', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  let asks = 0
  let late = () => {}
  const remote = {
    status: async () => { asks += 1; return { ok: true, value: { kernel: { state: 'missing', fix: 'download' } } } },
    downloadCore: async () => ({ ok: true, value: {} }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  assert.ok(findKernel(mount.tree))
  buttonIn(findKernel(mount.tree), '×').props.onClick()
  assert.equal(findKernel(mount.tree), null)
  const before = asks
  clock.advance(120000)
  await flush()
  assert.equal(findKernel(mount.tree), null)
  // And it stops asking: a dismissed line must not keep a timer alive forever.
  assert.equal(asks, before)
  // An install still in the air when the line is closed: neither a success nor a
  // failure may put it back - closed is the user's last word, not a pause.
  for (const outcome of [{ ok: true, value: { version: '0.11.0' } }, { ok: true, value: { ok: false, reason: 'kernel-busy' } }]) {
    const held = render(client.KernelDock, {
      t,
      updateRemote: { get: () => ({ status: async () => ({ ok: true, value: { kernel: { state: 'missing', fix: 'download' } } }), downloadCore: () => new Promise((resolve) => { late = () => resolve(outcome) }) }), subscribe: () => () => {} },
    })
    await flush()
    buttonIn(findKernel(held.tree), 'kernelInstall').props.onClick()
    await flush()
    buttonIn(findKernel(held.tree), '×').props.onClick()
    assert.equal(findKernel(held.tree), null)
    late()
    await flush()
    assert.equal(findKernel(held.tree), null)
  }
})

test('a kernel replaced somewhere else retires the line on the next poll', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  let installed = false
  const remote = {
    status: async () => ({ ok: true, value: { kernel: installed ? { state: 'ready', fix: 'none', version: '0.11.0' } : { state: 'missing', fix: 'download' } } }),
    downloadCore: async () => ({ ok: true, value: {} }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  assert.ok(findKernel(mount.tree))
  installed = true
  clock.advance(30000)
  await flush()
  assert.equal(findKernel(mount.tree), null)
  // The same courtesy for an error already on screen: once a kernel turns up from
  // somewhere else, a stale "install failed" is not true any more and must go.
  let arrives = false
  const failing = {
    status: async () => ({ ok: true, value: { kernel: arrives ? { state: 'ready', fix: 'none' } : { state: 'missing', fix: 'download' } } }),
    downloadCore: async () => ({ ok: true, value: { ok: false, reason: 'kernel-busy' } }),
  }
  const error = render(client.KernelDock, { t, updateRemote: { get: () => failing, subscribe: () => () => {} } })
  await flush()
  buttonIn(findKernel(error.tree), 'kernelInstall').props.onClick()
  await flush()
  assert.equal(findKernel(error.tree).props['data-adgc-kernel'], 'failed')
  arrives = true
  clock.advance(30000)
  await flush()
  assert.equal(findKernel(error.tree), null)
  // The amber row is watched the same way: someone else's rebuild, or a download
  // from the settings page, retires it on the next beat rather than at reload.
  let rebuilt = false
  const stale = {
    status: async () => ({ ok: true, value: { kernel: rebuilt ? { state: 'ready', fix: 'none', version: '0.12.0' } : { state: 'stale', fix: 'download', version: '0.11.0', expected: '0.12.0' } } }),
    downloadCore: async () => ({ ok: true, value: {} }),
  }
  const aged = render(client.KernelDock, { t, updateRemote: { get: () => stale, subscribe: () => () => {} } })
  await flush()
  assert.equal(findKernel(aged.tree).props['data-adgc-kernel'], 'stale')
  rebuilt = true
  clock.advance(30000)
  await flush()
  assert.equal(findKernel(aged.tree), null)
})

test('a page whose kernel works keeps no timer alive for a line nobody can see', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  let asks = 0
  const remote = {
    status: async () => { asks += 1; return { ok: true, value: { kernel: { state: 'ready', fix: 'none', version: '0.11.0' } } } },
    downloadCore: async () => ({ ok: true, value: {} }),
  }
  const mount = render(client.KernelDock, { t, updateRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  assert.equal(findKernel(mount.tree), null)
  const before = asks
  clock.advance(300000)
  await flush()
  // One look on mount, then silence: nothing is broken, so nothing is watched.
  assert.equal(asks, before)
})

test('a Host with no update service shows no line rather than a dead button', () => {
  const client = loadClient()
  assert.equal(client.KernelDock({ t: (key) => key }), null)
  assert.equal(client.KernelDock({ t: (key) => key, updateRemote: { get: () => undefined, subscribe: () => () => {} } }), null)
})

test('one mounted contribution carries every Host-service call this plugin answers', () => {
  // The registry keys a Remote contribution by package and refuses a second
  // registration of the same name, so both namespaces must ship together.
  const client = loadClient()
  const contribution = client.REMOTE_CONTRIBUTION
  assert.equal(contribution.package, client.NS)
  assert.equal(contribution.descriptors.map((entry) => entry.method).join(','), 'status,checkUpdate,downloadCore,installUpdate,latest,latest,run,snapshot,refresh,latest,dismiss,list,plan,mute,clear,drop,undrop')
  for (const descriptor of contribution.descriptors) {
    assert.equal(descriptor.invocation.kind, 'direct')
    // A src-json result is what a plain-JavaScript source service publishes;
    // a strict result would need a create() factory the registry can call.
    assert.equal(descriptor.result.mode, 'src-json')
    assert.equal(descriptor.service, descriptor.namespace)
  }
  // Every method but cleanup, the health re-check, the idle-dismiss and the skill-mute five is a
  // zero-argument call: cleanup takes one number, the re-check one JSON string, the dismiss one
  // session id, and plan/clear take a session id while mute/drop take a name too (mute and undrop a flag).
  for (const descriptor of contribution.descriptors.filter((entry) => entry.namespace !== 'adgcCleanup' && entry.namespace !== 'adgcIdle' && entry.namespace !== 'adgcSkillMute' && entry.method !== 'refresh')) {
    assert.equal([...descriptor.parameters].length, 0)
  }
  const healthMethods = contribution.descriptors.filter((entry) => entry.namespace === 'adgcHealth')
  assert.deepEqual([...healthMethods.map((entry) => entry.method)], ['snapshot', 'refresh'])
  const refresh = healthMethods.find((entry) => entry.method === 'refresh')
  assert.equal(
    JSON.stringify(refresh.parameters.map((parameter) => ({ name: parameter.name, wire: parameter.wire, source: parameter.source, mode: parameter.codec.mode }))),
    JSON.stringify([{ name: 'findings', wire: 'findings', source: 'json', mode: 'strict' }]),
  )
  const cleanupMethods = contribution.descriptors.filter((entry) => entry.namespace === 'adgcCleanup')
  assert.equal(cleanupMethods.length, 1)
  // Cross-realm objects: compare as text, the way the other realm-bound checks do.
  assert.equal(
    JSON.stringify(cleanupMethods[0].parameters.map((parameter) => ({ name: parameter.name, wire: parameter.wire, source: parameter.source, mode: parameter.codec.mode }))),
    JSON.stringify([{ name: 'days', wire: 'days', source: 'json', mode: 'strict' }]),
  )
  const update = contribution.descriptors.filter((entry) => entry.namespace === 'adgcUpdate')
  const news = contribution.descriptors.filter((entry) => entry.namespace === 'adgcNews')
  const ledger = contribution.descriptors.filter((entry) => entry.namespace === 'adgcStats')
  const idle = contribution.descriptors.filter((entry) => entry.namespace === 'adgcIdle')
  assert.equal(update.length, 4)
  assert.equal(news.length, 1)
  assert.equal(ledger.length, 1)
  assert.deepEqual([...idle.map((entry) => entry.method)], ['latest', 'dismiss'])
  assert.equal(idle[0].parameters.length, 0)
  assert.equal(JSON.stringify(idle[1].parameters.map((parameter) => ({ name: parameter.name, wire: parameter.wire }))), JSON.stringify([{ name: 'sessionId', wire: 'sessionId' }]))
  // The Host-side implementation's first parameter and the client wire field must
  // agree: sending `session` while the Host expects `sessionId` fails
  // gateway/arguments-invalid and leaves the warning's × looking dead.
  const provided = {}
  registerIdleService({ provide: (key, service) => { provided[key] = service; return () => {} } }, { warnings: createIdleWarnings(), log: () => {} })
  const source = Function.prototype.toString.call(provided.adgcIdle.dismiss)
  const open = source.indexOf('(')
  const close = source.indexOf(')', open + 1)
  const hostFields = source.slice(open + 1, close).split(',').map((part) => part.trim()).filter(Boolean)
  assert.deepEqual(hostFields, ['sessionId'])
  assert.equal(idle[1].parameters[0].wire, hostFields[0])
})

test('one REMOTE_SEATS row is the only place a namespace is written', () => {
  const client = loadClient()
  assert.equal(Object.keys(client.REMOTE_SEATS).sort().join(','), [...CONTRACTS.clientRemotes].sort().join(','))
  const descriptors = client.REMOTE_CONTRIBUTION.descriptors
  assert.equal(descriptors.length, Object.values(client.REMOTE_SEATS).reduce((sum, seat) => sum + seat.methods.length, 0))
  for (const namespace of Object.keys(client.REMOTE_SEATS)) {
    const seat = client.REMOTE_SEATS[namespace]
    const rows = descriptors.filter((entry) => entry.namespace === namespace)
    assert.deepEqual([...rows.map((entry) => entry.method)], [...seat.methods.map((entry) => entry.name)], namespace)
    assert.ok(rows.every((entry) => entry.service === namespace && entry.invocation.kind === 'direct' && entry.result.mode === 'src-json'))
  }
  const ids = descriptors.map((entry) => entry.id)
  assert.equal(new Set(ids).size, ids.length, 'every descriptor id is unique')
  for (const descriptor of descriptors) {
    for (const parameter of descriptor.parameters) {
      assert.equal(parameter.codec, parameter.strictCodec, descriptor.method + '.' + parameter.name + ' has ONE strict codec object, not a duplicate')
      assert.equal(parameter.codec.mode, 'strict')
    }
  }
})

test('a seat handle: get, subscribe, call; a failed answer is null, never a throw', async () => {
  const client = loadClient()
  const seat = client.createRemoteSeat('adgcNews')
  let calls = 0
  const stop = seat.subscribe(() => { calls += 1 })
  assert.equal(seat.get(), undefined)
  assert.equal(await seat.latest(), null)
  const table = { sessions: { s: { id: 'n1' } } }
  const service = { latest: async () => ({ ok: true, value: table }) }
  seat.attach(service)
  assert.equal(seat.get(), service)
  assert.equal(calls, 1)
  assert.equal(await seat.latest(), table)
  seat.attach({ latest: async () => ({ ok: false, error: { message: 'no' } }) })
  assert.equal(await seat.latest(), null)
  seat.attach({ latest: async () => { throw new Error('boom') } })
  assert.equal(await seat.latest(), null)
  stop()
  seat.attach(undefined)
  assert.equal(calls, 3, 'unsubscribe stops notifications')
  assert.equal(seat.get(), undefined)
  assert.equal(await seat.latest(), null)
})

test('the skill catalog reads through the adgcSkills seat once it attaches', async () => {
  const { client, render } = loadWithHooks()
  const seat = client.createRemoteSeat('adgcSkills')
  const mount = render((props) => client.useSkillCatalog(props.seat), { seat })
  await flush()
  assert.equal(mount.tree.status, 'loading')
  seat.attach({ list: async () => ({ ok: true, value: { available: true, skills: [{ name: 'bro' }] } }) })
  await flush()
  assert.equal(mount.tree.status, 'ready')
  assert.deepEqual([...mount.tree.skills.map((skill) => skill.name)], ['bro'])
  seat.attach({ list: async () => ({ ok: true, value: { available: false, skills: [] } }) })
  await flush()
  assert.equal(mount.tree.status, 'failed')
})

test('a remote namespace has no second hand-written call path in client.js', () => {
  assert.doesNotMatch(source, /ctx\.(?:get|inject)\(["']remote\.adgcSkills["']/)
})

test('no merged style clears a part of a border shorthand', () => {
  // React writes inline styles through CSSOM and clears every key that drops out
  // of the merged object. A base entry that sets a shorthand has already fixed the
  // whole family; a conditional override that sets one longhand leaves that part
  // cleared when the override goes, and the browser falls back to the initial
  // value (border-color -> currentColor, the UA white, after Escape). So every
  // longhand an override touches must already be a key of the base entry.
  const families = {
    border: /^border(Color|Width|Style|Top|Right|Bottom|Left)/,
    background: /^background(Color|Image|Position|Size|Repeat)/,
  }
  const keys = styleEntryKeys(source)
  const clashes = []
  for (const chain of styleMerges(source)) {
    for (let a = 0; a < chain.length; a++) {
      for (const key of chain[a].keys) {
        const family = families[key]
        if (!family) continue
        for (const later of chain.slice(a + 1)) {
          const longhand = later.keys.find((k) => k !== key && family.test(k))
          if (longhand) clashes.push(`${chain[a].at} uses ${key}, ${later.at} sets ${longhand}`)
        }
      }
    }
  }
  assert.deepEqual([...new Set(clashes)], [])
})

test('a merged style keeps every part the last entry names', () => {
  // Object.assign leaves a key in the slot where it was first set, so an override
  // that writes `borderColor` lands before a base entry's own `borderLeftColor`.
  // React applies the keys in that order through CSSOM, whose shorthands fan out to
  // longhands: the shorthand paints all four sides, then the base's left colour
  // paints that one side back. The edge is 3px and invisible. Whatever part a later
  // entry names is the value that must survive.
  const SIDES = ['Top', 'Right', 'Bottom', 'Left']
  const parts = (key) => {
    if (key === 'border') return SIDES.flatMap((s) => ['Color', 'Width', 'Style'].map((p) => `border${s}${p}`))
    if (/^border(Color|Width|Style)$/.test(key)) return SIDES.map((s) => `border${s}${key.slice(6)}`)
    if (/^border(Top|Right|Bottom|Left)(Color|Width|Style)$/.test(key)) return [key]
    if (key === 'background') return ['backgroundColor']
    if (key === 'backgroundColor') return ['backgroundColor']
    return []
  }
  const clashes = []
  for (const chain of styleMerges(source)) {
    const order = []
    const owner = new Map()
    chain.forEach((entry, i) => {
      for (const key of entry.keys) {
        if (!owner.has(key)) order.push(key)
        owner.set(key, i)
      }
    })
    const winner = new Map()
    for (const key of order) for (const part of parts(key)) winner.set(part, owner.get(key))
    const expected = new Map()
    chain.forEach((entry, i) => { for (const key of entry.keys) for (const part of parts(key)) expected.set(part, i) })
    for (const [part, want] of expected) {
      const got = winner.get(part)
      if (got !== want) clashes.push(`${chain[got].at} keeps ${part} over ${chain[want].at}`)
    }
  }
  assert.deepEqual([...new Set(clashes)], [])
})

/** Keys of every entry in the `const s = { entry: { ... } }` / `n = { ... }` style tables. */
function styleEntryKeys(text) {
  const entries = {}
  const re = /const (\w+) = \{/g
  let m
  while ((m = re.exec(text))) {
    const body = braceBody(text, m.index + m[0].length - 1)
    if (body === null) continue
    for (const e of body.matchAll(/^\s{2,}(\w+): \{([^{}]*)\}/gm)) {
      entries[`${m[1]}.${e[1]}`] = [...e[2].matchAll(/([A-Za-z]+)\s*:/g)].map((k) => k[1])
    }
  }
  return entries
}

/** The body of the brace block that opens at `start`, skipping strings and comments. */
function braceBody(text, start) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return text.slice(start + 1, i)
  }
  return null
}

/** Every `Object.assign({}, base, override, ...)` in client.js as a list of { at, keys }. */
function styleMerges(text) {
  const entries = styleEntryKeys(text)
  const merges = []
  for (const m of text.matchAll(/Object\.assign\(\{\},/g)) {
    const open = text.indexOf('(', m.index)
    let depth = 0
    let end = open
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++
      else if (text[end] === ')' && --depth === 0) break
    }
    const call = text.slice(open + 1, end)
    const chain = []
    for (const ref of call.matchAll(/\b([sn])\.(\w+)/g)) {
      const at = `${ref[1]}.${ref[2]}`
      if (entries[at] && !chain.some((c) => c.at === at)) chain.push({ at, keys: entries[at], index: ref.index })
    }
    for (const obj of call.matchAll(/\{([^{}]*)\}/g)) {
      const keys = [...obj[1].matchAll(/([A-Za-z]+)\s*:/g)].map((k) => k[1])
      if (keys.length) chain.push({ at: 'inline style', keys, index: obj.index })
    }
    chain.sort((a, b) => a.index - b.index)
    if (chain.length > 1) merges.push(chain)
  }
  return merges
}


test('every ConfigCard door gets the same adgcSkills seat', () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  client.apply(ctx)
  const seats = ['plugins.row.config', 'plugins.bundle.config', 'settings.section']
    .map((name) => registered.find((entry) => entry.meta.name === name).meta.inject().skillsRemote)
  assert.equal(seats[0], seats[1])
  assert.equal(seats[1], seats[2])
  assert.equal(typeof seats[0].get, 'function')
  assert.equal(typeof seats[0].subscribe, 'function')
  assert.equal(typeof seats[0].list, 'function')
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
  // The catalog lives in the models namespace on every Host this plugin supports
  // from 0.2.3-alpha.3 on; the remote object itself still has to survive a
  // throwing un-injected getter, which is what this case is about.
  ctx.get = (name) => (name === 'remote.models' ? { catalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) } : undefined)
  ctx.remote = {
    $mount: async () => () => {},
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

test('the advanced block starts collapsed and holds the knobs nobody touches', () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  const render = () => section.component(props)
  const MOVED = ['protectMessages', 'noticeStep', 'thresholdRatio', 'retainRatio']

  const collapsed = renderToText(render()).join('')
  assert.match(collapsed, /advanced/, 'the block is on screen, to be opened')
  assert.match(collapsed, /slimSkipTools/, 'the exemption list sits in the open slimming group')
  assert.match(collapsed, /halfForcedRatio/, 'the half-forced rung sits in the open folding group')
  for (const key of MOVED) assert.ok(!collapsed.includes(key), key + ' renders only inside the collapsed block')
  // Collapsing is visual only: the values still load and save through FIELDS.
  for (const key of MOVED) assert.ok(client.FIELDS.some((field) => field.key === key), key + ' stays in the form list')

  // The header is a button that reports its own state; opening it is that click.
  const walk = (node, hit) => {
    if (!node) return null
    if (Array.isArray(node)) { for (const child of node) { const got = walk(child, hit); if (got) return got } return null }
    if (typeof node !== 'object' || !node.type) return null
    if (hit(node)) return node
    return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit)
  }
  const header = walk(render(), (node) => node.type === 'button' && node.props.id === 'dsh-adg-compact-advanced')
  assert.ok(header, 'the advanced header is a toggle button')
  assert.equal(header.props['aria-expanded'], false, 'collapsed is the default')
  header.props.onClick()
  const open = renderToText(render()).join('')
  for (const key of MOVED) assert.ok(open.includes(key), key + ' shows once the block is open')
})
test('the restore button asks twice, then fills the form with the defaults; save applies them', async () => {
  const { client, render, clock } = loadWithHooks()
  const { ctx, registered } = fakeContext()
  const mutations = []
  let refuse = false
  // A deployment materialises every key through the schema defaults; four of
  // them differ here, so the honest save after a restore writes exactly those.
  const stored = Object.fromEntries(client.FIELDS.map((f) => {
    if (f.kind === 'percent') return [f.key, Number(f.default) / 100]
    if (f.kind === 'bool') return [f.key, f.default]
    if (f.kind === 'number') return [f.key, Number(f.default)]
    return [f.key, f.default]
  }))
  let snapshotValue = Object.assign({}, stored)
  ctx.configForms = {
    get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: snapshotValue, writable: true, revision: 7 }), subscribe: () => () => {}, mutate: async (ops, revision) => { mutations.push({ ops, revision }); return !refuse } }),
    whileServed: (namespaces, fn) => fn(),
  }
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  const walk = (node, hit) => {
    if (!node) return null
    if (Array.isArray(node)) { for (const child of node) { const got = walk(child, hit); if (got) return got } return null }
    if (typeof node !== 'object' || !node.type) return null
    if (hit(node)) return node
    return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit)
  }
  let mount = null
  // Every lookup re-renders first: a pass re-anchors the fake React hook list
  // at zero, so the walk reads the state the clicks actually wrote instead of
  // whatever slots the previous walk's leftover index happens to point at.
  const buttonWith = (label) => { mount.rerender(); return walk(mount.tree, (node) => node.type === 'button' && node.children && node.children[0] === label) }
  const inputWith = (key) => { mount.rerender(); return walk(mount.tree, (node) => node.props && node.props.id === 'dsh-adg-compact-' + key) }
  const advToggle = () => { mount.rerender(); return walk(mount.tree, (node) => node.type === 'button' && node.props.id === 'dsh-adg-compact-advanced') }
  // Reading the tree walks it, and a walk must start from a fresh pass or it
  // lands on whatever hook slots the previous walk left the index at.
  const text = () => { mount.rerender(); return renderToText(mount.tree).join('') }
  const fillByClickingTwice = () => {
    const restore = buttonWith('restoreDefaults')
    assert.ok(restore, 'the footer carries the restore button')
    restore.props.onClick()
    assert.deepEqual(mutations, [], 'the first click only arms the confirm - nothing is sent')
    const armed = buttonWith('restoreConfirm')
    assert.ok(armed, 'the armed button says exactly what the second click will do')
    armed.props.onClick()
    assert.deepEqual(mutations, [], 'filling the form sends nothing - save owns the request')
    assert.ok(buttonWith('restoreDefaults'), 'the fill closes the confirm window instead of leaving it armed')
  }

  // Already at the defaults: the filled form has nothing to save, and the card
  // says so rather than pointing at a save button that stays greyed out.
  mount = render(section.component, props)
  fillByClickingTwice()
  mount.rerender()
  const parked = text()
  assert.match(parked, /restoreSame/, 'the card says there is nothing left to save')
  assert.doesNotMatch(parked, /restoreDone/, 'it does not tell the user to press a button that is off')
  assert.equal(buttonWith('save').props.disabled, true, 'a form already showing the defaults is not dirty')

  // Four keys differ: the filled form reads as dirty, and save writes just those.
  snapshotValue = Object.assign({}, stored, { minFoldTokens: 123, softGrowthRatio: 0.2, slimSpillSkipTools: 'bash', enabled: false })
  mount = render(section.component, props)
  // The advanced block ships collapsed; open it so every field is on screen and
  // the fill can be checked against all of them, not just the visible groups.
  mount.rerender()
  const advHead = advToggle()
  assert.ok(advHead, 'the advanced header is a toggle button')
  advHead.props.onClick()
  fillByClickingTwice()
  for (const f of client.FIELDS) {
    if (f.kind === 'model' || f.kind === 'effort' || f.key === 'reinjectSkillsBlocklist') continue
    const input = inputWith(f.key)
    if (f.kind === 'bool') assert.equal(input.props.checked, f.default, f.key + ' shows its default')
    else assert.equal(input.props.value, String(f.default), f.key + ' shows its display-unit default')
  }
  assert.match(text(), /restoreDone/, 'a dirty form is told to press Save')
  const save = buttonWith('save')
  assert.equal(save.props.disabled, false, 'the filled form reads as dirty')
  save.props.onClick()
  await flush()
  assert.equal(mutations.length, 1, 'saving applies the filled defaults')
  {
    const { ops, revision } = mutations[0]
    assert.equal(revision, 7, 'the save carries the snapshot revision, like any save')
    // The ops come from the client's own realm, so compare their contents as text.
    assert.equal(ops.map((op) => op.path[0]).sort().join(','), 'enabled,minFoldTokens,slimSpillSkipTools,softGrowthRatio', 'only keys that differ from the snapshot are written')
    const find = (key) => ops.find((op) => op.path[0] === key)
    assert.equal(find('enabled').value, true)
    assert.equal(find('minFoldTokens').value, 8000, 'a number arrives in storage units')
    assert.equal(find('softGrowthRatio').value, 0.3, 'a percent arrives stored: the form value divided by 100')
    assert.equal(find('slimSpillSkipTools').value, 'read, glob')
  }

  // Arming the confirm is not a change, and neither is letting it expire: the
  // "Saved" note the last save left has to survive both.
  assert.match(text(), /saved/, 'the save left its note')
  buttonWith('restoreDefaults').props.onClick()
  assert.match(text(), /saved/, 'arming the confirm does not drop the note')
  clock.advance(4500)
  assert.match(text(), /saved/, 'nor does the window expiring')

  // A default that lives in the collapsed advanced block would be written blind,
  // so filling one opens the block: the change is on screen before any save.
  mutations.length = 0
  snapshotValue = Object.assign({}, stored, { retainRatio: 0.3 })
  mount = render(section.component, props)
  // The block was opened by the previous scenario; fold it again first.
  const still = advToggle()
  if (still.props['aria-expanded']) { still.props.onClick(); mount.rerender() }
  assert.equal(advToggle().props['aria-expanded'], false, 'the block starts collapsed')
  fillByClickingTwice()
  assert.equal(advToggle().props['aria-expanded'], true, 'a hidden default opens the block it hides in')
  assert.equal(inputWith('retainRatio').props.value, '16', 'the restored ratio is visible before anything is written')
  buttonWith('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 1)
  assert.equal(mutations[0].ops.map((op) => op.op + ' ' + op.path[0]).join(','), 'set retainRatio')
  assert.equal(mutations[0].ops[0].value, 0.16, 'the share is stored at its own resolution')

  // Restoring defaults fills each picker with its own: the model picker has no
  // default, so it is unset; the effort picker defaults to "minimal", so it is written.
  mutations.length = 0
  snapshotValue = Object.assign({}, stored, { summaryModel: 'acme/pro', summaryEffort: 'high' })
  mount = render(section.component, props)
  fillByClickingTwice()
  buttonWith('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 1)
  const ops = mutations[0].ops
  assert.equal(ops.map((op) => op.op + ' ' + op.path[0]).sort().join(','), 'set summaryEffort,unset summaryModel', 'each picker returns to its own default')
  assert.equal(ops.find((op) => op.op === 'set').value, 'minimal')

  // The spill list ships a non-empty default ("read, glob"), so its empty box is
  // a value the user meant: unsetting it would put the default straight back.
  mutations.length = 0
  snapshotValue = Object.assign({}, stored)
  mount = render(section.component, props)
  inputWith('slimSpillSkipTools').props.onChange({ target: { value: '' } })
  buttonWith('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 1)
  assert.equal(mutations[0].ops.map((op) => op.op + ' ' + op.path[0]).join(','), 'set slimSpillSkipTools', 'an emptied list is written, not unset')
  assert.equal(mutations[0].ops[0].value, '', 'and it is written empty')

  // A refused save must not leave "press Save" standing next to the error.
  refuse = true
  mutations.length = 0
  snapshotValue = Object.assign({}, stored, { minFoldTokens: 123 })
  mount = render(section.component, props)
  fillByClickingTwice()
  assert.match(text(), /restoreDone/)
  buttonWith('save').props.onClick()
  await flush()
  const refused = text()
  assert.match(refused, /saveFailed/, 'the card names the failure')
  assert.doesNotMatch(refused, /restoreDone/, 'and drops the advice that no longer holds')
  buttonWith('restoreDefaults').props.onClick()
  assert.match(text(), /saveFailed/, 'arming the confirm leaves the error up until the second click')

  // Any other move cancels the armed confirm: the next click cannot land on a
  // two-click button the user thinks is a one-click one.
  refuse = false
  snapshotValue = Object.assign({}, stored)
  mount = render(section.component, props)
  buttonWith('restoreDefaults').props.onClick()
  assert.ok(buttonWith('restoreConfirm'), 'the first click arms it')
  inputWith('minFoldTokens').props.onChange({ target: { value: '9000' } })
  assert.ok(buttonWith('restoreDefaults'), 'a retype disarms it again')
})

test('a share typed with decimals is a change, not a rounding difference', async () => {
  const { client, render } = loadWithHooks()
  const { ctx, registered } = fakeContext()
  const mutations = []
  const stored = Object.fromEntries(client.FIELDS.map((f) => {
    if (f.kind === 'percent') return [f.key, Number(f.default) / 100]
    if (f.kind === 'bool') return [f.key, f.default]
    if (f.kind === 'number') return [f.key, Number(f.default)]
    return [f.key, f.default]
  }))
  let snapshotValue = Object.assign({}, stored)
  ctx.configForms = {
    get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: snapshotValue, writable: true, revision: 3 }), subscribe: () => () => {}, mutate: async (ops, revision) => { mutations.push({ ops, revision }); return true } }),
    whileServed: (namespaces, fn) => fn(),
  }
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  const walk = (node, hit) => {
    if (!node) return null
    if (Array.isArray(node)) { for (const child of node) { const got = walk(child, hit); if (got) return got } return null }
    if (typeof node !== 'object' || !node.type) return null
    if (hit(node)) return node
    return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit)
  }
  let mount = render(section.component, props)
  const input = (key) => { mount.rerender(); return walk(mount.tree, (node) => node.props && node.props.id === 'dsh-adg-compact-' + key) }
  const save = () => { mount.rerender(); return walk(mount.tree, (node) => node.type === 'button' && node.children && node.children[0] === 'save') }

  // Retyping what the box shows is not a change.
  input('forceFoldAt').props.onChange({ target: { value: '80' } })
  assert.equal(save().props.disabled, true, 'the same share typed again is not dirty')

  // 80.1% against a stored 0.8 is. Rounding both sides to whole percents used to
  // read it as unmodified, so the value never left the page. 80.1/100 is one of
  // the inputs that lands on a float artefact (0.8009999999999999), so this also
  // pins the rounding that keeps config.yaml clean.
  input('forceFoldAt').props.onChange({ target: { value: '80.1' } })
  assert.equal(save().props.disabled, false, 'a decimal is a change')
  save().props.onClick()
  await flush()
  assert.equal(mutations.length, 1)
  assert.equal(mutations[0].ops[0].value, 0.801, 'and it is stored cleanly, not as a float artefact')

  // What save wrote is what the box shows next time: 0.801 reads back as 80.1.
  // Showing it as 80 would make the next retype look like a change and quietly
  // drop the fraction the user just set.
  snapshotValue = Object.assign({}, stored, { forceFoldAt: 0.801 })
  mount = render(section.component, props)
  assert.equal(input('forceFoldAt').props.value, '80.1', 'the stored share reads back with its decimals')
  assert.equal(save().props.disabled, true, 'and reading back is not a change')
})
test('the exemption list explains the tools it need not carry', () => {
  // The defaults are already protected, so the list ships empty and the hint is the
  // only place those names appear - delete it and the feature reads as a blank box.
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  for (const text of [zh.slimSkipToolsHint, en.slimSkipToolsHint]) {
    for (const name of ['unfold', 'recall', 'fold', 'budget', 'delay']) assert.match(text, new RegExp(name))
  }
  assert.match(zh.slimSkipToolsHint, /免暂存/, 'the two lists are told apart in the hint')
  assert.match(en.slimSkipToolsHint, /spill/, 'the two lists are told apart in the hint')
  assert.equal(client.FIELDS.filter((field) => field.key === 'slimSkipTools').length, 1)
})

test('the model menu keeps a removed model visible instead of letting it pose as the first', () => {
  // A summary model kept in settings can outlive the catalog entry it named. A
  // React controlled <select> whose value matches no option does NOT render
  // blank: react-dom's updateOptions (18.3.1, the !multiple branch) selects the
  // first non-disabled option instead, so the dead id would masquerade as the
  // catalog's first model - "永不卡住", in this case. Keeping the current id as an
  // explicit, flagged option puts the real value on screen; that it always lands
  // in the menu is the invariant this guards.
  const client = loadClient()
  const models = [
    { value: 'group/never-stuck', label: '永不卡住 · routing group' },
    { value: 'workbuddy/hy4flash-free', label: 'Hy4 flash (FREE) · WorkBuddy' },
  ]
  // Compare as text: the options are built in the client's own realm, so object
  // identity and prototypes differ from this test file's.
  const sig = (list) => list.map((option) => option.value + '>' + option.label).join(' | ')
  // Whatever the menu does, the stored value is always one of its options -
  // otherwise the browser would quietly select a different model.
  for (const current of ['group/never-stuck', 'workbuddy/hy4free']) {
    const list = client.modelOptions(models, current, 'MISSING', 'follow')
    assert.ok(list.some((option) => option.value === current), 'the stored id is always in the menu: ' + current)
  }
  // A value the catalog still offers: the list as-is, nothing changed or reordered.
  assert.equal(sig(client.modelOptions(models, 'group/never-stuck', 'MISSING', 'follow')), sig(models))
  // Follow-session (empty) keeps the plain list too.
  assert.equal(sig(client.modelOptions(models, '', 'MISSING', 'follow')), sig(models))
  // A removed id stays as a flagged first option, so the truth is on screen.
  const opts = client.modelOptions(models, 'workbuddy/hy4free', 'MISSING', 'follow')
  assert.equal(opts.length, 3)
  assert.equal(opts[0].value, 'workbuddy/hy4free')
  assert.match(opts[0].label, /workbuddy\/hy4free MISSING/)
  assert.equal(sig(opts.slice(1)), sig(models))
  // No catalog at all: show the id (or the follow label) rather than an empty menu.
  assert.equal(sig(client.modelOptions([], 'workbuddy/hy4free', 'MISSING', 'follow')), 'workbuddy/hy4free>workbuddy/hy4free')
  assert.equal(sig(client.modelOptions([], '', 'MISSING', 'follow')), '>follow')
})

test('the catalog is read from the namespace this Host has, and only that one', () => {
  // 0.2.3-alpha.3 moved the catalog from `session.modelCatalog()` to
  // `models.catalog()`. Reading the old door on 0.3.0-rc.2 does not throw - the
  // namespace is still there, the method is not - so both pickers simply went
  // empty and the card said no model list existed. Pick the door by whether the
  // method is there, never by asking the Host its version: a version check is one
  // more thing that goes stale.
  const client = loadClient()
  const calls = []
  const models = { catalog: () => { calls.push('models'); return Promise.resolve({ ok: true, value: { groups: [], failures: [] } }) } }
  const session = { modelCatalog: () => { calls.push('session'); return Promise.resolve({ ok: true, value: { groups: [] } }) } }
  const at = (names) => ({ get: (name) => names[name] })
  assert.equal(typeof client.catalogSource(at({ 'remote.models': models })), 'function', 'the current Host answers on the models namespace')
  assert.equal(typeof client.catalogSource(at({ 'remote.session': session })), 'function', 'an older Host still answers on the session namespace')
  assert.equal(client.catalogSource(at({})), null, 'neither namespace: no source, and no throw')
  assert.equal(client.catalogSource({}), null, 'a context that cannot look a namespace up is not an error')
  // Both doors open: the new one is taken, and the old one is never asked -
  // a failure on the current door must not be retried through the removed one.
  client.catalogSource(at({ 'remote.models': models, 'remote.session': session }))()
  assert.deepEqual(calls, ['models'])
})

test('a filter narrows the list by id or name and never hides a pinned row', () => {
  const client = loadClient()
  const rows = [
    { value: '', label: 'follow', pinned: true },
    { value: 'workbuddy', label: 'WorkBuddy' },
    { value: 'routing', label: '永不卡住 · routing group' },
  ]
  const sig = (list) => list.map((row) => row.value || '-').join(',')
  assert.equal(sig(client.filterRows(rows, '')), '-,workbuddy,routing', 'no query keeps the catalog order')
  assert.equal(sig(client.filterRows(rows, undefined)), '-,workbuddy,routing', 'an absent query is no query')
  assert.equal(sig(client.filterRows(rows, '  WORK  ')), '-,workbuddy', 'matches the name, case-insensitively, ignoring the spaces around it')
  assert.equal(sig(client.filterRows(rows, 'GROUP')), '-,routing', 'matches the id as well as the name')
  assert.equal(sig(client.filterRows(rows, '永不')), '-,routing', 'matches a name its id cannot')
  assert.equal(sig(client.filterRows(rows, 'nothing-here')), '-', 'the pinned row outlives every query')
})

test('the pickers open in place, narrow as you type, and keep the stored row reachable', async () => {
  // The field is rendered on its own: it owns the open / filter / caret state, and
  // a card this harness renders only one level deep would never run its effects.
  // The list opens under the pair instead of floating, so what matters is that it
  // opens at all, that typing narrows it, that Enter takes the row the filter left,
  // and that a stored value the catalog no longer offers cannot be hidden by a
  // query.
  const { client, render } = loadWithHooks()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key] || key
  const catalog = {
    status: 'ready',
    groups: [
      { id: 'workbuddy', name: 'WorkBuddy', models: [{ id: 'hy4flash-free', name: 'Hy4 Flash' }, { id: 'pro', name: 'Pro' }] },
      { id: 'routing', name: 'Routing', models: [{ id: 'never-stuck', name: '永不卡住' }] },
    ],
    failures: [{ id: 'acme', name: 'Acme', message: 'no credentials' }],
  }
  const edits = []
  const field = { key: 'summaryModel', kind: 'model', default: '' }
  const mountFor = (value) => render(client.ModelField, {
    t, field, value, disabled: false, catalog, edits,
    onEdit: (key, next) => { edits.push(key + '=' + next) },
  })
  let mount = mountFor('')
  const all = (node, hit, out = []) => {
    if (node == null || node === false || node === true) return out
    if (Array.isArray(node)) { for (const child of node) all(child, hit, out); return out }
    if (typeof node !== 'object' || !node.type) return out
    if (hit(node)) out.push(node)
    all(typeof node.type === 'function' ? node.type(node.props || {}) : node.children, hit, out)
    return out
  }
  const every = (hit) => { mount.rerender(); return all(mount.tree, hit) }
  const find = (hit) => every(hit)[0]
  const triggerOf = (which) => find((node) => node.type === 'button' && node.props.id === 'dsh-adg-compact-' + which)
  const options = () => every((node) => node.props && node.props.role === 'option')
  const filterBox = () => find((node) => node.props && node.props.type === 'search')
  // The trigger's text is its first child - the second is the open/closed caret.
  const shown = (node) => renderToText(node.children[0]).join('')
  const press = (key) => filterBox().props.onKeyDown({ key, preventDefault() {} })

  // Nothing stored: both pickers say what they are doing.
  assert.equal(shown(triggerOf('provider')), '跟随会话', 'nothing stored reads as following the session')
  assert.equal(triggerOf('provider').props['aria-expanded'], false, 'the list is closed until asked')
  assert.equal(triggerOf('model').props.disabled, true, 'a model needs a provider to be one of')

  // Opening the provider list puts the filter and every provider on screen.
  triggerOf('provider').props.onClick()
  assert.equal(triggerOf('provider').props['aria-expanded'], true, 'the trigger reports the list it opened')
  assert.ok(filterBox(), 'the panel carries a filter box')
  assert.deepEqual(options().map(shown), ['跟随会话', 'WorkBuddy', 'Routing'], 'the default first, then catalog order')
  assert.equal(options()[0].props['aria-selected'], true, 'the stored choice is the selected row')
  // The rows cannot be squeezed by the list's maxHeight: a grid of auto rows
  // collapses every one of them to its padding once the list outgrows the box (an
  // `overflow: hidden` row contributes no content height), which is how a 59-model
  // list once rendered as 10px slivers with the labels clipped away. Flex rows with
  // `flex: none` and a definite line-height cannot do that.
  const listBox = find((node) => node.props && node.props.role === 'listbox')
  assert.equal(listBox.props.style.display, 'flex')
  assert.equal(listBox.props.style.flexDirection, 'column')
  assert.equal(options()[0].props.style.flex, 'none')
  assert.equal(options()[0].props.style.lineHeight, '16px')

  // Typing narrows it, and the caret lands on the first real hit rather than on
  // the pinned row that is there in every query.
  filterBox().props.onChange({ target: { value: 'rout' } })
  assert.deepEqual(options().map(shown), ['跟随会话', 'Routing'], 'only the matching provider is left')
  press('Enter')
  assert.deepEqual(edits, ['summaryModel=routing/never-stuck'], "Enter took the matching provider, with its first model")

  // With a model stored: the trigger names the model, the list is that provider's.
  mount = mountFor('routing/never-stuck')
  assert.equal(shown(triggerOf('provider')), 'Routing')
  assert.equal(shown(triggerOf('model')), '永不卡住', 'the trigger names the model, not its id')
  triggerOf('model').props.onClick()
  assert.deepEqual(options().map(shown), ['永不卡住'], "the model list is the chosen provider's")
  filterBox().props.onChange({ target: { value: 'zzz' } })
  assert.deepEqual(options(), [], 'nothing matched')
  assert.ok(find((node) => node.children && node.children[0] === '没有匹配项。'), 'and the panel says so instead of looking like the default')
  press('Escape')
  assert.equal(triggerOf('model').props['aria-expanded'], false, 'Escape closes the list')

  // A pick that changes nothing writes nothing: the provider already stored is not
  // a request to move its model back to the first entry.
  edits.length = 0
  mount = mountFor('workbuddy/pro')
  triggerOf('provider').props.onClick()
  filterBox().props.onChange({ target: { value: 'workbuddy' } })
  press('Enter')
  assert.deepEqual(edits, [], 'the provider it already had leaves the model alone')
  triggerOf('model').props.onClick()
  options()[1].props.onClick()
  assert.deepEqual(edits, [], 'the model already stored is not written again')
  triggerOf('model').props.onClick()
  options()[0].props.onClick()
  assert.deepEqual(edits, ['summaryModel=workbuddy/hy4flash-free'], 'a different model is the one write')

  // A provider whose models could not be read is on screen, with the reason in
  // the tooltip: a silently missing provider reads as a broken plugin.
  const failed = find((node) => node.children && typeof node.children[0] === 'string' && /读不到/.test(node.children[0]))
  assert.match(failed.children[0], /Acme/, 'the provider is named')
  assert.match(failed.props.title, /acme: no credentials/, 'the reason rides the tooltip')
})

test('the kernel row reads its own version and offers the one action that changes it', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]
  const view = (kernel) => client.kernelView({ version: '0.10.0', kernel }, t)

  const ready = view({ state: 'ready', version: '0.10.0', expected: '0.10.0', path: 'C:/state/bin/adgc.exe', source: 'downloaded' })
  assert.equal(ready.version, 'v0.10.0')
  assert.equal(ready.note, null)
  assert.equal(ready.action, 'none')
  // The row says which file it is talking about, and where that file came from -
  // "0.10.0" alone cannot tell a local build from a download of the same release.
  assert.equal(ready.path, 'C:/state/bin/adgc.exe')
  assert.ok(ready.pathNote.includes(t('coreSourceDownloaded')))
  assert.ok(ready.pathNote.includes('C:/state/bin/adgc.exe'))

  // The state this row exists for: a kernel from an older release used to read as
  // "ready" and left nothing to click.
  const stale = view({ state: 'stale', fix: 'download', version: '0.2.0', expected: '0.10.0' })
  assert.equal(stale.version, 'v0.2.0')
  assert.equal(stale.action, 'download')
  assert.equal(stale.label, 'coreUpdate')
  assert.equal(stale.tone, 'warn')
  assert.match(stale.note, /0\.10\.0/)

  const pinned = view({ state: 'stale', fix: 'pinned', version: '0.2.0', expected: '0.10.0' })
  assert.equal(pinned.action, 'none')
  assert.equal(pinned.note, t('corePinned'))

  // A local build of the same release is a different sentence from a download.
  const built = view({ state: 'ready', version: '0.10.0', expected: '0.10.0', path: 'D:/tree/target/release/adgc.exe', source: 'targetRelease' })
  assert.ok(built.pathNote.includes(t('coreSourceBuild')))
  assert.ok(!built.pathNote.includes(t('coreSourceDownloaded')))
  // A path that would not fit one line keeps its tail, whole segments only.
  const long = client.shortPath('C:/Users/someone/very/deep/tree/state/dsh-adg-compact/bin/adgc.exe', 40)
  assert.ok(long.startsWith('…'))
  assert.ok(long.endsWith('bin/adgc.exe'))
  assert.ok(!long.includes('someone'))
  assert.equal(client.shortPath('C:/short/adgc.exe'), 'C:/short/adgc.exe')

  const missing = view({ state: 'missing', version: '', expected: '0.10.0', source: 'none', path: 'C:/state/bin/adgc.exe' })
  assert.equal(missing.version, '—')
  assert.equal(missing.action, 'download')
  assert.equal(missing.label, 'coreDownload')
  assert.equal(missing.note, t('coreMissing'))
  // Nothing there yet: the line says where the download would land.
  assert.ok(missing.pathNote.includes('C:/state/bin/adgc.exe'))

  assert.equal(view({ state: 'unsupported', version: '' }).action, 'none')
  assert.equal(view({ state: 'unsupported', version: '' }).note, t('coreUnsupported'))
  // A kernel that will not say what it is: the note is the truth, and the one
  // action appears only when a download could actually replace that very file.
  const silent = view({ state: 'unknown', fix: 'download', version: '' })
  assert.equal(silent.note, t('coreUnknown'))
  assert.equal(silent.action, 'download')
  assert.equal(silent.label, 'coreUpdate')
  assert.equal(view({ state: 'unknown', fix: 'none', version: '' }).action, 'none')
  assert.equal(view({ state: 'unknown', fix: 'pinned', version: '' }).note, t('corePinned'))
  // A status that has not arrived yet is a row of dots and no claim; an old Host
  // (the shape before the kernel had a version) says why it is empty.
  assert.equal(client.kernelView(null, t).version, '…')
  assert.equal(client.kernelView(null, t).note, null)
  assert.equal(client.kernelView({ version: '0.1.0' }, t).version, '…')
  assert.equal(client.kernelView({ version: '0.1.0' }, t).note, t('coreReload'))
})

test('the fold banner reads the one zero-argument call the news service answers', () => {
  const client = loadClient()
  const descriptor = client.REMOTE_CONTRIBUTION.descriptors.find((entry) => entry.namespace === 'adgcNews')
  assert.ok(descriptor)
  assert.equal(descriptor.method, 'latest')
  assert.equal(descriptor.invocation.kind, 'direct')
  // Zero parameters: the Gateway derives a source method's arguments from its own
  // signature, and a call with none is the one shape that cannot drift.
  assert.equal([...descriptor.parameters].length, 0)
  assert.equal(descriptor.result.mode, 'src-json')
})

test('the cache chip always prints the real share, however low, and never reads "no hit"', () => {
  // A low share is still a share: 20% or 0% reuse must print as "cache N%", never
  // a flat "no cache hit" that reads as nothing was reused. tone still flags a low
  // share; the exact buckets stay in the hover bill.
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]
  const view = (usage) => client.describeNews({ phase: 'done', outcome: 'folded', messages: 1, usage }, t)
  assert.equal(view({ inputTokens: 4, cacheReadTokens: 96 }).chip.text, '缓存 96%')
  assert.equal(view({ inputTokens: 4, cacheReadTokens: 96 }).chip.tone, 'hit')
  assert.equal(view({ inputTokens: 40, cacheReadTokens: 10 }).chip.text, '缓存 20%')
  assert.equal(view({ inputTokens: 40, cacheReadTokens: 10 }).chip.tone, 'miss')
  assert.equal(view({ inputTokens: 50, outputTokens: 5 }).chip.text, '缓存 0%')
  assert.equal(view({ inputTokens: 50, outputTokens: 5 }).chip.tone, 'miss')
  // No usage reported at all -> no chip (never a fabricated 0%).
  assert.equal(view(undefined).chip, null)
})

test('the cache share is cacheRead over the three exclusive buckets', () => {
  const client = loadClient()
  // inputTokens is the *uncached* new input; the billed input is the sum of all three.
  assert.equal(client.cacheRate({ inputTokens: 120, cacheReadTokens: 11880, cacheWriteTokens: 0, outputTokens: 34 }), 99)
  assert.equal(client.cacheRate({ inputTokens: 100, cacheReadTokens: 100, cacheWriteTokens: 0 }), 50)
  assert.equal(client.cacheRate({ inputTokens: 100, cacheWriteTokens: 100 }), 0)
  // Nothing reported is not the same as "no hit": no chip at all.
  assert.equal(client.cacheRate(undefined), null)
  assert.equal(client.cacheRate({}), null)
  assert.equal(client.cacheRate({ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }), null)
  // A provider that folds the hit into prompt_tokens leaves no separate read bucket.
  assert.equal(client.cacheRate({ outputTokens: 40 }), null)
})

test('token counts read short', () => {
  const client = loadClient()
  assert.equal(client.fmtTokens(999), '999')
  assert.equal(client.fmtTokens(1000), '1k')
  assert.equal(client.fmtTokens(3100), '3.1k')
  assert.equal(client.fmtTokens(34000), '34k')
  assert.equal(client.fmtTokens(1200000), '1.2M')
})

test('a saved-token count climbs k → M → B → T, one decimal, promoting at 1000', () => {
  const client = loadClient()
  assert.equal(client.fmtSaved(0), '0')
  assert.equal(client.fmtSaved(999), '999')
  assert.equal(client.fmtSaved(1000), '1.0k')
  assert.equal(client.fmtSaved(1234), '1.2k')
  assert.equal(client.fmtSaved(1250), '1.3k')
  assert.equal(client.fmtSaved(999960), '1.0M')
  assert.equal(client.fmtSaved(1200000), '1.2M')
  assert.equal(client.fmtSaved(999999999), '1.0B')
  assert.equal(client.fmtSaved(2500000000000), '2.5T')
  // A negative or unusable figure is zero, never "-NaN".
  assert.equal(client.fmtSaved(-5), '0')
  assert.equal(client.fmtSaved(undefined), '0')
})

test('the strip reads 折 x 裁 y 压 z, and only counts what happened', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]

  // Nothing landed -> nothing at all: no empty box, no placeholder, no "0".
  assert.equal(client.statsLine(null, t), null)
  assert.equal(client.statsLine({}, t), null)
  assert.equal(client.statsLine({ folds: 0, slims: 0, foldSaved: 0 }, t), null)

  // A trim on its own still earns the strip: saving tokens is the reason it exists.
  assert.equal(client.statsLine({ slims: 2, slimSaved: 400 }, t).text, '裁 2 压 400')

  const foldsOnly = client.statsLine({ folds: 2, foldSaved: 34000 }, t)
  assert.equal(foldsOnly.text, '折 2 压 34.0k')

  const both = client.statsLine({ folds: 1, foldSaved: 12000, slims: 3, slimSaved: 400, segments: 4, lossy: 1 }, t)
  assert.equal(both.text, '折 1 裁 3 压 12.4k')
  // The hover bill splits the two savings and says what the trims cost.
  assert.equal(both.title, '折叠省 12.0k · 削瘦省 400 · 裁 4 段（有损 1）')
  assert.doesNotMatch(both.text + both.title, /undefined|null|NaN/)

  // English is the same line in the same order.
  const en = (key) => ctx.dictionaries.en[key]
  assert.equal(client.statsLine({ folds: 1, foldSaved: 34000, slims: 2, slimSaved: 400 }, en).text, 'fold 1 trim 2 saved 34.4k')
})

test('the banner says one of exactly three states, and never prints undefined', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]

  assert.equal(client.describeNews(null, t), null)
  assert.equal(client.describeNews({ phase: 'idle' }, t), null)

  const working = client.describeNews({ phase: 'working', messages: 42, before: 34000, startedAt: 1000 }, t, 4200)
  assert.equal(working.tone, 'working')
  assert.equal(working.text, '正在折叠对话 · 42 条消息 · 约 34k token')
  assert.equal(working.elapsed, 3)
  assert.equal(working.chip, null)

  const folded = client.describeNews({
    phase: 'done', outcome: 'folded', messages: 42, before: 34000, after: 3100,
    block: 'b0123456789', model: 'deepseek/deepseek-chat', warm: true,
    usage: { inputTokens: 120, cacheReadTokens: 11880, cacheWriteTokens: 0, outputTokens: 34 },
    startedAt: 1000, endedAt: 18400, turns: [3, 11],
  }, t)
  assert.equal(folded.tone, 'folded')
  assert.equal(folded.text, '已折叠 42 条消息 · 34k → 3.1k token')
  assert.equal(folded.chip.text, '缓存 99%')
  assert.match(folded.title, /新输入 120 · 命中 11.9k · 写出 0 · 输出 34/)
  assert.match(folded.title, /热路/)
  assert.match(folded.title, /耗时 17.4 秒/)
  assert.match(folded.title, /b0123456789/)
  assert.match(folded.title, /第 3–11 轮/)
  assert.doesNotMatch(folded.title, /undefined/)

  const unchanged = client.describeNews({ phase: 'done', outcome: 'unchanged', messages: 4, before: 9000, reason: 'the note would not be smaller' }, t)
  assert.equal(unchanged.tone, 'unchanged')
  assert.equal(unchanged.text, '这次没折成：the note would not be smaller · 对话未改动')
})

test('a fold that reported too little still renders', () => {
  // No usage, no after, no block, no model: the banner degrades to the sentence
  // it can prove instead of printing holes.
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.en[key]
  const view = client.describeNews({ phase: 'done', outcome: 'folded', messages: 3 }, t)
  assert.equal(view.text, 'Folded 3 messages')
  assert.equal(view.chip, null)
  assert.doesNotMatch(view.text, /undefined|null|NaN/)
  assert.doesNotMatch(view.title, /undefined|null|NaN/)
  const miss = client.describeNews({ phase: 'done', outcome: 'folded', messages: 3, usage: { inputTokens: 50, outputTokens: 5 } }, t)
  assert.equal(miss.chip.text, 'cache 0%')
})

test('a Remote answer is unwrapped only when it succeeded', () => {
  // The client proxy answers {ok:true, value} / {ok:false, error}. Reading the
  // table off the envelope itself (instead of .value) is how the banner first
  // shipped invisible: every poll saw "no sessions" and rendered nothing.
  const client = loadClient()
  assert.equal(client.newsTableOf({ ok: true, value: { sessions: { a: { id: 'c1' } } } }).sessions.a.id, 'c1')
  assert.equal(client.newsTableOf({ ok: false, error: { message: 'boom' } }), null)
  assert.equal(client.newsTableOf(null), null)
  assert.equal(client.newsTableOf({ ok: true, value: {} }), null)
})

test('a poll folds into the banner state without replaying history', () => {
  const client = loadClient()
  const fresh = client.createNewsState()
  const working = { id: 'c1', phase: 'working', messages: 3, before: 1000, startedAt: 1 }
  const folded = { id: 'c1', phase: 'done', outcome: 'folded', messages: 3, before: 1000, after: 10 }
  // Nothing for this session yet: seeded, and no banner.
  let state = client.newsNext(fresh, { sessions: {} }, 'a')
  assert.equal(state.seeded, true)
  assert.equal(state.record, null)
  // A fold that already finished before the first look is history, not news.
  assert.equal(client.newsNext(fresh, { sessions: { a: folded } }, 'a').record, null)
  // A fold still in flight is a live fact and is shown at once.
  state = client.newsNext(fresh, { sessions: { a: working } }, 'a')
  assert.equal(state.record.phase, 'working')
  // The same id updates in place (working -> done).
  state = client.newsNext(state, { sessions: { a: folded } }, 'a')
  assert.equal(state.record.outcome, 'folded')
  assert.equal(state.shown, 'c1')
  // A new id replaces the old one and clears its dismissal.
  state = client.newsNext(Object.assign({}, state, { closed: 'c1' }), { sessions: { a: { id: 'c2', phase: 'working' } } }, 'a')
  assert.equal(state.record.id, 'c2')
  assert.equal(state.closed, '')
})

test('a pre-existing finished fold stays hidden across the follow-up poll', () => {
  const client = loadClient()
  const folded = { id: 'c9', phase: 'done', outcome: 'folded', messages: 2, before: 800, after: 12 }
  // Entering a session that folded earlier: the first look seeds it as history.
  let state = client.newsNext(client.createNewsState(), { sessions: { a: folded } }, 'a')
  assert.equal(state.record, null)
  // The dock always makes one extra poll after a run - the exact replay the bug
  // reported. The same finished id must not surface on it.
  state = client.newsNext(state, { sessions: { a: folded } }, 'a')
  assert.equal(state.record, null, 'a finished fold seen on entry never reappears on the follow-up poll')
  // A genuinely new fold that begins while mounted still shows.
  state = client.newsNext(state, { sessions: { a: { id: 'c10', phase: 'working', messages: 2, before: 800 } } }, 'a')
  assert.equal(state.record && state.record.phase, 'working')
})

test('the cleanup panel reads a report into one sentence', () => {
  const client = loadClient()
  const t = (key) => ({ cleanupDone: 'sessions={sessions} spills={spills} blocks={blocks} freed={freed}', cleanupSkipped: ' (skipped)' }[key] || key)
  assert.equal(
    client.cleanupResultText({ orphanSessions: 2, blocks: 5, orphanSpills: 3, agedSpills: 4, freedBytes: 2400 }, t),
    'sessions=2 spills=7 blocks=5 freed=2.4k',
  )
  assert.equal(
    client.cleanupResultText({ orphanSessions: 0, blocks: 0, orphanSpills: 0, agedSpills: 1, freedBytes: 10, orphansSkipped: true }, t),
    'sessions=0 spills=1 blocks=0 freed=10 (skipped)',
  )
})

test('a switched-to session with no news shows nothing, never the last one', () => {
  // The dock resets on a session change; this pins the reset shape and that an
  // empty table for the new session yields no record.
  const client = loadClient()
  // The object comes from another realm, so compare it as text.
  assert.equal(JSON.stringify(client.createNewsState()), JSON.stringify({ seeded: false, shown: '', record: null, expired: '', closed: '', history: '' }))
  const state = client.newsNext(client.createNewsState(), { sessions: { a: { id: 'c1', phase: 'done', outcome: 'folded' } } }, 'b')
  assert.equal(state.record, null)
})

test('a switched-to session shows its own counters or a bare caret, never the last one', () => {
  const client = loadClient()
  const table = client.statsTableOf({ ok: true, value: { sessions: { a: { folds: 1, foldSaved: 5000 } } } })
  assert.equal(client.statsOf(table, 'a').folds, 1)
  // The other Session has no record: the strip shows no reading words rather
  // than inheriting the numbers the previous Session earned.
  assert.equal(client.statsOf(table, 'b'), null)
  assert.equal(client.statsOf(null, 'a'), null)
  // An envelope that failed, or a value that is not a table, is no data at all.
  assert.equal(client.statsTableOf({ ok: false, error: { message: 'boom' } }), null)
  assert.equal(client.statsTableOf({ ok: true, value: {} }), null)
  // The dock still renders the bare caret as the panel's door while it holds no
  // record for this Session; a missing Session has nothing to open it for.
  const t = (key) => key
  const strip = client.SessionStatsDock({ t, sessionId: 'b', latest: async () => table })
  assert.equal(strip.props.role, 'button')
  assert.equal(strip.props.title, 'skillMuteStrip')
  assert.equal(strip.props['aria-label'], 'skillMuteStrip')
  assert.equal(renderToText(strip).join(''), '▾')
  assert.equal(client.SessionStatsDock({ t, sessionId: '' }), null)
})

test('the row renders each state with role=status, and says nothing when empty', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]
  assert.equal(client.FoldNewsView({ view: null, t }), null)

  const working = client.describeNews({ phase: 'working', messages: 3, before: 1000, startedAt: 0 }, t, 2500)
  const row = client.FoldNewsView({ view: working, t, opacity: 1, transition: 'none', onDismiss: () => {} })
  assert.equal(row.props.role, 'status')
  assert.equal(row.props['aria-live'], 'polite')
  assert.equal(row.props['data-adgc-news'], 'working')
  assert.match(renderToText(row).join(''), /正在折叠对话 · 3 条消息 · 约 1k token/)
  // The ticking seconds are for the eye only, on an aria-hidden span.
  const seconds = row.children.find((child) => child && child.props && child.props['aria-hidden'] === true && /秒/.test(renderToText(child).join('')))
  assert.ok(seconds, 'the elapsed seconds ride an aria-hidden span')

  const folded = client.describeNews({ phase: 'done', outcome: 'folded', messages: 2, before: 3400, after: 200, usage: { inputTokens: 10, cacheReadTokens: 90 } }, t)
  const view = client.FoldNewsView({ view: folded, t, opacity: 1, transition: 'none' })
  const text = renderToText(view).join('')
  assert.match(text, /已折叠 2 条消息/)
  assert.match(text, /缓存 90%/)
  const close = view.children.find((child) => child && child.type === 'button')
  assert.equal(close.props['aria-label'], '关闭')
})

test('the dock renders nothing at all until there is news', () => {
  const client = loadClient()
  const t = (key) => key
  // No record yet: the whole row is absent, not an empty one.
  assert.equal(client.FoldNewsDock({ t, sessionId: 'sess-a', latest: async () => null, useSession: () => false }), null)
  assert.equal(client.FoldNewsDock({ t }), null)
})

test('the ledger strip follows a run and never inherits another session', async () => {
  const { client, render, clock } = loadWithHooks()
  const words = {
    statsFolds: '折 {count}',
    statsSlims: '裁 {count}',
    statsSaved: '压 {tokens}',
    statsDetail: '折叠省 {fold} · 削瘦省 {slim} · 裁 {segments} 段（有损 {lossy}）',
    skillMuteStrip: '折叠账本 · 点开看本会话的技能补回白名单',
  }
  const t = (key) => words[key]
  let table = { a: { folds: 1, foldSaved: 12000, slims: 2, slimSaved: 400, segments: 3, lossy: 1 } }
  const props = { t, sessionId: 'a', useSession: () => true, latest: async () => ({ sessions: table }) }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  assert.ok(strip, 'a Session with a ledger shows the strip')
  assert.equal(renderToText(strip).join(''), '折 1 裁 2 压 12.4k ▾')
  assert.equal(strip.props.title, '折叠账本 · 点开看本会话的技能补回白名单')

  // A trim lands mid-run: the strip catches up within the second, which is the
  // whole reason it polls instead of reading once.
  table = { a: { folds: 1, foldSaved: 12000, slims: 3, slimSaved: 3000, segments: 4, lossy: 1 } }
  clock.advance(1000)
  await flush()
  assert.equal(renderToText(findStats(mount.tree)).join(''), '折 1 裁 3 压 15.0k ▾')

  // The next Session has its own账 - or none at all. It never inherits these.
  props.sessionId = 'b'
  mount.rerender()
  await flush()
  let next = findStats(mount.tree)
  assert.ok(next, 'a Session with no ledger yet still has the strip')
  assert.equal(renderToText(next).join(''), '▾', 'no reading words, only the bare caret')
  assert.equal(next.props.title, words.skillMuteStrip)
  assert.equal(next.props['aria-label'], words.skillMuteStrip, 'the caret alone still says what it opens')
  table = { b: { folds: 0, slims: 1, slimSaved: 900 } }
  clock.advance(1000)
  await flush()
  next = findStats(mount.tree)
  assert.equal(renderToText(next).join(''), '裁 1 压 900 ▾')
  assert.equal(next.props['aria-label'], undefined, 'once the words are there they name the button')
})

test('the strip claims room the page can spare, and none it cannot', () => {
  const client = loadClient()
  // Everything in that row needs 573px of page; 640 is where the strip has ~67px
  // of headroom for its counters to grow into before the host readings pay for it.
  assert.equal(client.statsRowFits(390), false, 'a phone is no place for it')
  assert.equal(client.statsRowFits(639), false)
  assert.equal(client.statsRowFits(640), true)
  assert.equal(client.statsRowFits(1666), true)
  // A Host that cannot answer (no window, a test) is no reason to hide: guess
  // nothing, render.
  assert.equal(client.statsRowFits(0), true)
  assert.equal(client.statsRowFits(undefined), true)
  assert.equal(client.statsRowFits(Number.NaN), true)
})

test('a page too narrow for the strip hides it instead of narrowing the host readings', async () => {
  const { client, render, resizeTo } = loadWithHooks()
  const words = { statsFolds: '折 {count}', statsSlims: '裁 {count}', statsSaved: '压 {tokens}' }
  const t = (key) => words[key] || key
  const table = { a: { folds: 1, foldSaved: 12000, slims: 2, slimSaved: 400 } }
  const props = { t, sessionId: 'a', useSession: () => false, latest: async () => ({ sessions: table }) }
  resizeTo(390)
  const mount = render(client.SessionStatsDock, props)
  await flush()
  assert.equal(findStats(mount.tree), null, 'no strip on a phone, though the numbers are there')
  // Rotated to a tablet: same Session, same numbers, now there is room to say them.
  resizeTo(1024)
  await flush()
  assert.equal(renderToText(findStats(mount.tree)).join(''), '折 1 裁 2 压 12.4k ▾')
  // And back down to a phone, without a remount: out again.
  resizeTo(360)
  await flush()
  assert.equal(findStats(mount.tree), null)
})

test('it mounts exactly one Remote contribution, never a second for the same package', async () => {
  // The client registry keys a contribution by package and refuses a reuse of the
  // name, so a second $mount for a second namespace silently breaks that
  // namespace. Found in the browser: the banner's mount failed with "Remote
  // package is already registered" while every unit test was green.
  const client = loadClient()
  const { ctx } = fakeContext()
  const mounts = []
  ctx.remote = { $mount: async (contribution) => { mounts.push(contribution); return () => {} } }
  ctx.inject = () => ({ dispose: () => {} })
  client.apply(ctx)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(mounts.length, 1)
  assert.equal(mounts[0].package, client.NS)
  assert.equal(mounts[0].descriptors.some((entry) => entry.namespace === 'adgcNews'), true)
})
test('every client-remote contract is actually injected by apply (the adgcSkills-seam regression)', async () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  ctx.remote = { $mount: async () => () => {} }
  const injected = []
  const disposers = []
  ctx.inject = (deps, cb) => {
    injected.push(...deps)
    const scope = { remote: {} }
    for (const dep of deps) { const ns = String(dep).split('.')[1]; scope.remote[ns] = { list: async () => ({ ok: true, value: { skills: [] } }) } }
    const cleanup = typeof cb === 'function' ? cb(scope) : undefined
    const disposer = { dispose: () => { if (typeof cleanup === 'function') cleanup() } }
    disposers.push(disposer)
    return disposer
  }
  client.apply(ctx)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const expected = [...CONTRACTS.clientRemotes].map((name) => 'remote.' + name)
  const missing = expected.filter((dep) => !injected.includes(dep))
  assert.deepEqual(missing, [], 'apply must inject every namespace the health contract expects')
  assert.ok(injected.includes('remote.adgcSkills'), 'the adgcSkills seam exists - the exact bug this guards')
  assert.equal(injected.length, expected.length, 'one inject per namespace, all from the seat table')
  assert.equal(new Set(injected).size, expected.length)
  const findings = registered.find((entry) => entry.meta.name === 'settings.section').meta.inject().findings
  assert.deepEqual(Object.keys(findings().remotes).sort(), [...CONTRACTS.clientRemotes].sort(), 'the seat loop records every namespace it resolved')
  assert.ok(Object.values(findings().remotes).every((value) => value === true))
  for (const disposer of disposers) disposer.dispose()
  assert.ok(Object.values(findings().remotes).every((value) => value === false), 'dispose clears the same table')
})


/** A synchronous clock: timers fire only when the test advances time. */
function fakeClock() {
  let now = 0
  let seq = 1
  const timers = new Map()
  const api = {
    get now() { return now },
    setTimeout(fn, ms) { const id = seq++; timers.set(id, { fn, at: now + (Number(ms) || 0), every: 0 }); return id },
    clearTimeout(id) { timers.delete(id) },
    setInterval(fn, ms) { const id = seq++; timers.set(id, { fn, at: now + (Number(ms) || 1), every: Number(ms) || 1 }); return id },
    clearInterval(id) { timers.delete(id) },
    advance(ms) {
      const target = now + ms
      let guard = 0
      while (guard++ < 10000) {
        let pick = null
        for (const entry of timers) if (entry[1].at <= target && (!pick || entry[1].at < pick[1].at)) pick = entry
        if (!pick) break
        now = pick[1].at
        if (pick[1].every) pick[1].at += pick[1].every
        else timers.delete(pick[0])
        pick[1].fn()
      }
      now = target
    },
  }
  return api
}

/** Load client.js with a small hook runtime, so the dock's effects actually run. */
function loadWithHooks(options = {}) {
  const clock = fakeClock()
  // Some panels read their trigger/card through a ref and hand focus back on close;
  // opt-in ref tracking (assign the rendered element to props.ref.current) plus a
  // focus spy lets a test see that. Off by default: other components set their refs
  // imperatively (timers, flags) and must not have an element written over them.
  const trackRefs = options.trackRefs === true
  const focused = []
  let exports
  let state = null
  let pass = () => {}
  const react = {
    createElement: (type, props, ...children) => {
      const el = { type, props: props || {}, children }
      if (trackRefs) {
        el.focus = () => { focused.push(el) }
        if (props && props.ref && typeof props.ref === 'object') props.ref.current = el
      }
      return el
    },
    useState(init) {
      const i = state.idx++
      if (i >= state.hooks.length) state.hooks[i] = { value: typeof init === 'function' ? init() : init }
      const hook = state.hooks[i]
      return [hook.value, (next) => { hook.value = typeof next === 'function' ? next(hook.value) : next; state.dirty = true; if (!state.rendering) pass() }]
    },
    useRef(init) {
      const i = state.idx++
      if (i >= state.hooks.length) state.hooks[i] = { current: init }
      return state.hooks[i]
    },
    useEffect(fn, deps) {
      const i = state.idx++
      const prev = state.hooks[i]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => d !== prev.deps[j])
      if (!prev) state.hooks[i] = { deps: deps ? deps.slice() : null, cleanup: undefined, fn }
      else { prev.deps = deps ? deps.slice() : null; prev.fn = fn }
      // A changed effect must run its OLD cleanup before its new body.
      if (changed) state.pending.push({ index: i, cleanup: prev ? prev.cleanup : undefined })
    },
  }
  const require_ = createRequire(import.meta.url)
  // Opt-in portal: the panel leaves the composer's subtree for document.body. The
  // stub records the container, which is the whole point of the portal.
  const reactDom = options.portal === true
    ? { createPortal: (child, container) => ({ type: 'portal', props: { container }, children: [child] }) }
    : undefined
  // The page's width and its resize channel: the strip listens on `window` for
  // both, so the harness must be able to change them mid-test.
  const viewport = { innerWidth: 0 }
  const listeners = new Map()
  // The panel listens on document for Escape and an outside click, so the harness's
  // document is a real-enough event target too.
  const docListeners = new Map()
  const docTarget = {
    visibilityState: 'visible',
    addEventListener(type, fn) { docListeners.set(type, (docListeners.get(type) || []).concat(fn)) },
    removeEventListener(type, fn) {
      const rest = (docListeners.get(type) || []).filter((entry) => entry !== fn)
      if (rest.length) docListeners.set(type, rest)
      else docListeners.delete(type)
    },
  }
  const sandbox = {
    window: {
      get innerWidth() { return viewport.innerWidth },
      addEventListener(type, fn) { listeners.set(type, (listeners.get(type) || []).concat(fn)) },
      removeEventListener(type, fn) {
        const rest = (listeners.get(type) || []).filter((entry) => entry !== fn)
        if (rest.length) listeners.set(type, rest)
        else listeners.delete(type)
      },
      __ModuleLoader__: {
        load: ({ factory }) => {
          exports = factory((id) => (id === 'react' ? react : id === 'react-dom' ? reactDom : require_(id)))
        },
      },
    },
    console,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    document: options.portal === true ? Object.assign({}, docTarget, { body: { nodeName: 'BODY' } }) : docTarget,
    Date: { now: () => clock.now },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  function render(component, props) {
    state = { hooks: [], idx: 0, pending: [], rendering: false, dirty: false }
    const host = state
    let tree = null
    pass = () => {
      if (host.rendering) { host.dirty = true; return tree }
      host.rendering = true
      try {
        let guard = 0
        do {
          host.dirty = false
          host.pending = []
          host.idx = 0
          tree = component(props)
          const effects = host.pending
          host.pending = []
          for (const effect of effects) {
            const hook = host.hooks[effect.index]
            if (typeof effect.cleanup === 'function') effect.cleanup()
            hook.cleanup = undefined
            const ret = hook.fn()
            hook.cleanup = typeof ret === 'function' ? ret : undefined
          }
        } while (host.dirty && guard++ < 50)
        return tree
      } finally {
        host.rendering = false
      }
    }
    pass()
    return { get tree() { return tree }, rerender: () => pass(), clock, props }
  }
  /** A page resize: set the width, then fire the event the strip listens on. */
  function resizeTo(width) {
    viewport.innerWidth = width
    for (const fn of listeners.get('resize') || []) fn()
  }
  /** Dispatch one document event (keydown / mousedown) to every current listener. */
  function fireDocument(type, event) {
    for (const fn of (docListeners.get(type) || []).slice()) fn(event)
  }
  return { client: exports, clock, render, resizeTo, listeners, docListeners, fireDocument, focused, document: sandbox.document }
}

/** The kernel row inside the component tree, if it renders one. */
function findKernel(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findKernel(node.type(node.props))
  if (node.props && node.props['data-adgc-kernel'] !== undefined) return node
  for (const child of node.children || []) {
    const found = findKernel(child)
    if (found) return found
  }
  return null
}

/** A button in that row, by its label (the close button's is a multiplication sign). */
function buttonIn(node, label) {
  for (const child of node.children || []) {
    if (child && child.type === 'button' && child.children && child.children[0] === label) return child
  }
  return null
}

/** The row's sentence. */
function bannerText(node) {
  return (node.children[1].children || []).join('')
}

/** The ledger strip's <span> inside the component tree. */
function findStats(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findStats(node.type(node.props))
  if (node.props && node.props['data-adgc-stats'] !== undefined) return node
  for (const child of node.children || []) { const found = findStats(child); if (found) return found }
  return null
}

/** The banner's <div> inside the component tree (FoldNewsView is a stateless function). */
function findNews(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findNews(node.type(node.props))
  if (node.props && node.props['data-adgc-news']) return node
  for (const child of node.children || []) { const found = findNews(child); if (found) return found }
  return null
}

/** A <button> anywhere under this node, by its visible label. */
function findButton(node, label) {
  if (!node) return null
  if (typeof node.type === 'function') return findButton(node.type(node.props), label)
  if (node.type === 'button' && node.children && node.children[0] === label) return node
  for (const child of node.children || []) {
    const found = findButton(child, label)
    if (found) return found
  }
  return null
}

/** The health row's <div> inside the component tree. */
function findHealth(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findHealth(node.type(node.props))
  if (node.props && node.props['data-adgc-health'] !== undefined) return node
  for (const child of node.children || []) { const found = findHealth(child); if (found) return found }
  return null
}

/** The idle-preheat warning's <div> inside the component tree. */
function findIdle(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findIdle(node.type(node.props))
  if (node.props && node.props['data-adgc-idle-warning'] !== undefined) return node
  for (const child of node.children || []) { const found = findIdle(child); if (found) return found }
  return null
}

/** Let the async poll (a resolved promise) settle. */
async function flush() { for (let i = 0; i < 8; i += 1) await Promise.resolve() }

test('the dock polls a running session, clears on a session change, and expires a finished fold', async () => {
  const { client, render, clock } = loadWithHooks()
  let table = { a: { id: 'c1', phase: 'working', messages: 2, before: 1000, startedAt: 0 } }
  const props = { t: (key) => key, sessionId: 'a', useSession: () => true, latest: async () => ({ sessions: table }) }
  const mount = render(client.FoldNewsDock, props)
  await flush()
  assert.ok(findNews(mount.tree), 'the working banner is rendered')
  assert.equal(findNews(mount.tree).props['data-adgc-news'], 'working')

  // Switching to a session with nothing to say drops the banner at once.
  props.sessionId = 'b'
  mount.rerender()
  await flush()
  assert.equal(findNews(mount.tree), null, 'no banner after switching to a session with no news')

  // A fold lands in that session: working, then done, then it expires by itself.
  table = { b: { id: 'c2', phase: 'working', messages: 3, before: 2000, startedAt: 0 } }
  clock.advance(1000)
  await flush()
  assert.equal(findNews(mount.tree).props['data-adgc-news'], 'working')
  table = { b: { id: 'c2', phase: 'done', outcome: 'folded', messages: 3, before: 2000, after: 100, usage: { inputTokens: 4, cacheReadTokens: 96 } } }
  clock.advance(1000)
  await flush()
  assert.equal(findNews(mount.tree).props['data-adgc-news'], 'folded')
  clock.advance(8000)
  await flush()
  assert.equal(findNews(mount.tree), null, 'a landed fold clears itself after 8 seconds')
})

test('hovering pauses the countdown and resuming keeps the remainder', async () => {
  const { client, render, clock } = loadWithHooks()
  let table = { s: { id: 'c9', phase: 'working', messages: 1, before: 100, startedAt: 0 } }
  const props = { t: (key) => key, sessionId: 's', useSession: () => true, latest: async () => ({ sessions: table }) }
  const mount = render(client.FoldNewsDock, props)
  await flush()
  table = { s: { id: 'c9', phase: 'done', outcome: 'folded', messages: 1, before: 100, after: 10 } }
  clock.advance(1000)
  await flush()
  assert.equal(findNews(mount.tree).props['data-adgc-news'], 'folded')
  clock.advance(3000)
  await flush()
  assert.ok(findNews(mount.tree), 'still shown 3s in')
  findNews(mount.tree).props.onMouseEnter()
  clock.advance(20000)
  await flush()
  assert.ok(findNews(mount.tree), 'a hovered banner does not expire')
  findNews(mount.tree).props.onMouseLeave()
  clock.advance(5001)
  await flush()
  assert.equal(findNews(mount.tree), null, 'released, it clears after the remaining ~5s')
})

test('the fold banner closes from a click on its body, in either phase, and the next fold still shows', async () => {
  const { client, render, clock } = loadWithHooks()
  let table = { s: { id: 'c7', phase: 'working', messages: 1, before: 100, startedAt: 0 } }
  const props = { t: (key) => key, sessionId: 's', useSession: () => true, latest: async () => ({ sessions: table }) }
  const mount = render(client.FoldNewsDock, props)
  await flush()
  const row = findNews(mount.tree)
  assert.equal(row.props['data-adgc-news'], 'working')
  assert.equal(row.props.style.cursor, 'pointer', 'the whole body is the target')
  // The strip's hover is one state: it tints the row and pauses the countdown
  // (covered above), and leaving lifts both.
  row.props.onMouseEnter()
  mount.rerender()
  assert.match(String(findNews(mount.tree).props.style.background), /bg-layer-3/)
  findNews(mount.tree).props.onMouseLeave()
  mount.rerender()
  assert.doesNotMatch(String(findNews(mount.tree).props.style.background), /bg-layer-3/)
  // A click while the summary is still out closes the row; the fold lands anyway.
  findNews(mount.tree).props.onClick({ clientX: 0, clientY: 0, target: { closest: () => null } })
  await flush()
  mount.rerender()
  assert.equal(findNews(mount.tree), null, 'a working banner closes on a click')
  // A dismissal is about this record only: the next fold gets its own banner.
  table = { s: { id: 'c8', phase: 'working', messages: 2, before: 900, startedAt: 0 } }
  clock.advance(1000)
  await flush()
  assert.ok(findNews(mount.tree), 'the next fold is its own record, not a silenced one')
})

test('a banner clicked away while hovered does not pin the next one open', async () => {
  const { client, render, clock } = loadWithHooks()
  let table = { s: { id: 'c1', phase: 'working', messages: 1, before: 100, startedAt: 0 } }
  const props = { t: (key) => key, sessionId: 's', useSession: () => true, latest: async () => ({ sessions: table }) }
  const mount = render(client.FoldNewsDock, props)
  await flush()
  table = { s: { id: 'c1', phase: 'done', outcome: 'folded', messages: 1, before: 100, after: 10 } }
  clock.advance(1000)
  await flush()
  // The real gesture is hover-then-click: you point at it to read it, then click it away.
  findNews(mount.tree).props.onMouseEnter()
  mount.rerender()
  assert.match(String(findNews(mount.tree).props.style.background), /bg-layer-3/)
  findNews(mount.tree).props.onClick({ clientX: 0, clientY: 0, target: { closest: () => null } })
  await flush()
  mount.rerender()
  assert.equal(findNews(mount.tree), null, 'the hovered banner closes on a click')
  // The hold went with the row: the next fold keeps its own countdown.
  table = { s: { id: 'c2', phase: 'done', outcome: 'folded', messages: 1, before: 50, after: 5 } }
  clock.advance(1000)
  await flush()
  assert.equal(findNews(mount.tree).props['data-adgc-news'], 'folded')
  assert.doesNotMatch(String(findNews(mount.tree).props.style.background), /bg-layer-3/, 'a closed row takes its hold with it')
  clock.advance(8000)
  await flush()
  assert.equal(findNews(mount.tree), null, 'the next banner still clears itself')
})

test('no setting turns an empty box into zero silently', () => {
  // The empty-box-means-0 path stays scoped to a field that opts in with allowEmpty.
  // None does now (noteFoldRatio left with the always-merge change), so an empty
  // number box is always refused rather than quietly saved as 0.
  const client = loadClient()
  const allow = client.FIELDS.filter((field) => field.allowEmpty).map((field) => field.key)
  assert.equal(allow.join(','), '')
})

test('every check the Host reports has its own words in both languages', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  for (const check of CHECKS) {
    for (const suffix of ['', 'Loses', 'Fix']) {
      const key = 'health_' + check.id + suffix
      assert.ok(zh[key], key + ' has no Chinese text')
      assert.ok(en[key], key + ' has no English text')
    }
  }
})

test('the browser reports every seat the manifest names, from what actually registered', () => {
  // The manifest is the single source: the Host grades the report against these
  // ids, so the client must report exactly these keys.
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const findings = section.meta.inject().findings()
  assert.deepEqual(Object.keys(findings.seats).sort(), CONTRACTS.clientSeats.map(seatKey).sort())
  assert.equal(findings.configForms, true)
  assert.equal(findings.locale, true)
  // The fake Host has no Remote gateway, and the findings must say so rather than
  // claim a mount that never happened.
  assert.equal(findings.mount, false)
  assert.match(findings.mountError, /\$mount/)
})

test('the health panel turns one verdict into a summary, the broken items spelled out, and the pending list', () => {
  const client = loadClient()
  const words = {
    healthSummary: '{overall}: {bad} bad / {good} good / {pending} pending',
    healthStatusFailed: 'FAIL',
    health_tools: 'the six tools',
    health_toolsLoses: 'no folding at all',
    health_toolsFix: 'read the error, then reload the plugin',
    health_events: 'the three event hooks',
    healthOkLine: 'fine: {count} - {titles}',
    healthReportPath: 'report: {path}',
    healthPendingNote: 'pending is not a fault',
    healthNone: 'nothing abnormal',
  }
  const t = (key) => words[key] || key
  const view = client.healthRows({
    stage: 'full',
    overall: 'failed',
    reportPath: 'C:/state/health-report.md',
    items: [
      { id: 'tools', status: 'failed', detail: 'ctx.tools.register: 4/5 · delay: boom' },
      { id: 'events', status: 'unverified', detail: 'agent/pre-step ×0' },
      { id: 'hostVersion', status: 'ok', detail: 'host 0.2.2-rc.5' },
    ],
  }, t)
  assert.equal(view.summary, 'FAIL: 1 bad / 1 good / 1 pending')
  assert.equal(view.issues.length, 1)
  assert.equal(view.issues[0].label, 'FAIL')
  assert.equal(view.issues[0].tone, 'error')
  assert.equal(view.issues[0].title, 'the six tools')
  assert.match(view.issues[0].detail, /delay: boom/)
  assert.equal(view.issues[0].loses, 'no folding at all')
  assert.equal(view.issues[0].fix, 'read the error, then reload the plugin')
  assert.equal(view.pending.length, 1)
  assert.equal(view.pending[0].title, 'the three event hooks')
  assert.equal(view.reportPath, 'C:/state/health-report.md')
  // The healthy items collapse to one line instead of one card each.
  assert.equal(view.okLine, 'fine: 1 - health_hostVersion')
})

test('the health panel checks when it opens, sends the browser half, and checks again on demand', async () => {
  const { client, render } = loadWithHooks()
  const t = (key) => key
  const calls = []
  const result = {
    stage: 'full',
    overall: 'degraded',
    items: [{ id: 'clientSlots', status: 'degraded', detail: 'missing: conversation.composer.dock#adgc-stats' }],
    env: { reportPath: 'C:/state/health-report.md' },
  }
  const remote = { refresh: async (findings) => { calls.push(findings); return { ok: true, value: result } } }
  const mount = render(client.HealthCard, {
    t,
    healthRemote: { get: () => remote, subscribe: () => () => {} },
    findings: () => ({ v: 1, mount: true }),
  })
  await flush()
  assert.equal(calls.length, 1, 'opening the panel runs the full check')
  assert.equal(calls[0], '{"v":1,"mount":true}')
  const text = renderToText(mount.tree).join('')
  assert.match(text, /healthSummary/)
  assert.match(text, /health_clientSlots/)
  assert.match(text, /health_clientSlotsLoses/)
  assert.match(text, /health_clientSlotsFix/)
  assert.match(text, /healthReportPath/)
  assert.match(text, /healthReportHint/)
  assert.ok(findButton(mount.tree, 'healthRun'), 'the panel offers one button to check again')
  findButton(mount.tree, 'healthRun').props.onClick()
  await flush()
  assert.equal(calls.length, 2, 'the button runs the check again')
})

test('a health service that is not there says so instead of showing an empty verdict', async () => {
  const { client, render } = loadWithHooks()
  const t = (key) => key
  const mount = render(client.HealthCard, { t, healthRemote: { get: () => undefined, subscribe: () => () => {} }, findings: () => ({}) })
  await flush()
  const text = renderToText(mount.tree).join('')
  assert.match(text, /healthNoService/)
})

test('the health row speaks only for core failures the kernel row does not already carry', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => (key === 'healthDock' ? '{n} failed ({first})' : key === 'health_tools' ? 'the six tools' : key)
  let answer = { ok: true, value: { overall: 'failed', items: [{ id: 'kernel', status: 'failed', detail: 'kernel missing' }] } }
  const counts = { snapshot: 0 }
  const remote = { snapshot: async () => { counts.snapshot += 1; return answer } }
  const mount = render(client.HealthDock, { t, healthRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  // A missing kernel has its own row with its own button (R26): never a second line.
  assert.equal(findHealth(mount.tree), null)
  answer = { ok: true, value: { overall: 'failed', items: [{ id: 'tools', status: 'failed', detail: 'x' }, { id: 'kernel', status: 'failed', detail: 'y' }] } }
  clock.advance(client.HEALTH_POLL_MS)
  await flush()
  const row = findHealth(mount.tree)
  assert.ok(row, 'a failed tool registration brings the row up')
  assert.equal(row.props['data-adgc-health'], 'failed')
  assert.equal(bannerText(row), '1 failed (the six tools)')
  assert.equal(row.props.style.borderColor, 'var(--dsw-alias-state-error-primary)')
  // Closing it is final for this page, and the poll stops with it.
  const before = counts.snapshot
  row.children[2].props.onClick()
  await flush()
  assert.equal(findHealth(mount.tree), null)
  clock.advance(client.HEALTH_POLL_MS * 3)
  await flush()
  assert.equal(counts.snapshot, before, 'a closed row keeps no timer alive')
})

test('the health row closes from a click anywhere on it, not only from its ×', async () => {
  const { client, render, clock } = loadWithHooks()
  const t = (key) => key
  const counts = { snapshot: 0 }
  const remote = {
    snapshot: async () => {
      counts.snapshot += 1
      return { ok: true, value: { overall: 'failed', items: [{ id: 'tools', status: 'failed', detail: 'x' }] } }
    },
  }
  const mount = render(client.HealthDock, { t, healthRemote: { get: () => remote, subscribe: () => () => {} } })
  await flush()
  const row = findHealth(mount.tree)
  assert.ok(row, 'a failed core item brings the row up')
  assert.equal(row.props.style.cursor, 'pointer', 'the whole body is the target')
  assert.equal(typeof row.props.onClick, 'function')
  row.props.onClick({ clientX: 2, clientY: 2, target: { closest: () => null } })
  await flush()
  assert.equal(findHealth(mount.tree), null, 'a click on the body closes it')
  const before = counts.snapshot
  clock.advance(client.HEALTH_POLL_MS * 3)
  await flush()
  assert.equal(counts.snapshot, before, 'and the poll stops with it')
})

test('the idle fold setting is one ordered three-way choice with shared optional minutes', () => {
  const client = loadClient()
  const field = (key) => client.FIELDS.find((entry) => entry.key === key)
  const mode = field('idleFoldMode')
  assert.equal(mode.kind, 'choice')
  assert.deepEqual([...mode.options], ['off', 'warm', 'cold'], 'the order is fixed: off, warm, cold')
  assert.equal(mode.default, 'off')
  const minutes = field('idleFoldAfterMinutes')
  assert.equal(minutes.kind, 'number')
  assert.equal(minutes.min, 1)
  assert.equal(minutes.optional, true)
  assert.equal(minutes.default, '', 'no default: the box starts empty, not zero')
  assert.equal(field('idleFoldIncludeSubagents').default, false)
  const trigger = field('idleFoldWarmTrigger')
  assert.equal(trigger.kind, 'choice')
  assert.deepEqual([...trigger.options], ['session', 'direct'], 'who starts the warm fold: the session model, or the plugin itself')
  assert.equal(trigger.default, 'session', 'the session model starts the warm fold by default')
  assert.equal(client.FIELDS.some((entry) => entry.key === 'coldCompactAfterMinutes'), false, 'the old key is not a visible field')
  const order = client.FIELDS.map((entry) => entry.key)
  assert.ok(order.indexOf('idleFoldMode') < order.indexOf('idleFoldAfterMinutes') && order.indexOf('idleFoldAfterMinutes') < order.indexOf('idleFoldWarmTrigger'), 'the launcher follows the idle time it belongs to')
  assert.ok(order.indexOf('idleFoldWarmTrigger') < order.indexOf('idleFoldIncludeSubagents'))
  assert.ok(order.indexOf('idleFoldIncludeSubagents') < order.indexOf('summaryModel') && order.indexOf('summaryModel') < order.indexOf('summaryEffort'))
})

test('the idle mode chooses its warning; the other two choices show none of it', () => {
  const { client, render } = loadWithHooks()
  const { ctx, registered } = fakeContext()
  const stored = Object.fromEntries(client.FIELDS.map((f) => [f.key, f.kind === 'percent' ? Number(f.default) / 100 : f.kind === 'number' ? Number(f.default) : f.default]))
  delete stored.idleFoldMode // noSchemaDefault: a validated snapshot omits the key
  let snapshotValue = Object.assign({}, stored)
  ctx.configForms = { get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: snapshotValue, writable: true, revision: 4 }), subscribe: () => () => {}, mutate: async () => true }), whileServed: (namespaces, fn) => fn() }
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  const walk = (node, hit) => { if (!node) return null; if (Array.isArray(node)) { for (const c of node) { const g = walk(c, hit); if (g) return g } return null } if (typeof node !== 'object' || !node.type) return null; if (hit(node)) return node; return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit) }
  const mount = render(section.component, props)
  const hasHint = (needle) => { mount.rerender(); const seen = (node) => { if (!node) return false; if (Array.isArray(node)) return node.some(seen); if (typeof node !== 'object' || !node.type) return false; if (node.props && node.props.text === needle) return true; return seen(typeof node.type === 'function' ? node.type(node.props || {}) : node.children); }; return seen(mount.tree); }
  const select = (key) => { mount.rerender(); return walk(mount.tree, (node) => node.props && node.props.id === 'dsh-adg-compact-' + key) }
  assert.equal(select('idleFoldMode').props.value, 'off', 'an omitted noSchemaDefault field still shows its descriptor default')
  assert.equal(hasHint('idleWarnWarm'), false)
  assert.equal(hasHint('idleWarnCold'), false)
  select('idleFoldMode').props.onChange({ target: { value: 'warm' } })
  assert.equal(hasHint('idleWarnWarm'), true)
  assert.equal(hasHint('idleWarnCold'), false)
  select('idleFoldMode').props.onChange({ target: { value: 'cold' } })
  assert.equal(hasHint('idleWarnCold'), true)
  assert.equal(hasHint('idleWarnWarm'), false)
  select('idleFoldMode').props.onChange({ target: { value: 'off' } })
  assert.equal(hasHint('idleWarnWarm'), false)
  assert.equal(hasHint('idleWarnCold'), false)
})

test('a snapshot missing idleFoldMode also shows a legacy cold value, not off', () => {
  const { client, render } = loadWithHooks()
  const { ctx, registered } = fakeContext()
  const stored = Object.fromEntries(client.FIELDS.map((f) => [f.key, f.kind === 'percent' ? Number(f.default) / 100 : f.kind === 'number' ? Number(f.default) : f.default]))
  delete stored.idleFoldMode
  delete stored.softGrowthRatio // a missing percent snapshot must not be norm()ed twice
  stored.coldCompactAfterMinutes = 15
  ctx.configForms = { get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: stored, writable: true, revision: 6 }), subscribe: () => () => {}, mutate: async () => true }), whileServed: (namespaces, fn) => fn() }
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const mount = render(section.component, Object.assign({ t: (key) => key }, section.meta.inject()))
  const walk = (node, hit) => { if (!node) return null; if (Array.isArray(node)) { for (const c of node) { const g = walk(c, hit); if (g) return g } return null } if (typeof node !== 'object' || !node.type) return null; if (hit(node)) return node; return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit) }
  const field = (key) => { mount.rerender(); return walk(mount.tree, (node) => node.props && node.props.id === 'dsh-adg-compact-' + key) }
  assert.equal(field('idleFoldMode').props.value, 'cold')
  assert.equal(field('idleFoldAfterMinutes').props.value, '15')
  assert.equal(field('softGrowthRatio').props.value, '30', 'the descriptor default is display units, not a stored share')
  assert.match(JSON.stringify(mount.tree), /idleWarnCold/, 'the legacy cold value shows the cold warning hint')
})

test('a non-off idle mode refuses to save while its idle time is empty, then writes both', async () => {
  const { client, render } = loadWithHooks()
  const { ctx, registered } = fakeContext()
  const mutations = []
  const stored = Object.fromEntries(client.FIELDS.map((f) => [f.key, f.kind === 'percent' ? Number(f.default) / 100 : f.kind === 'number' ? Number(f.default) : f.default]))
  const snapshotValue = Object.assign({}, stored)
  ctx.configForms = { get: (ns) => ({ ns, getSnapshot: () => ({ status: 'ready', value: snapshotValue, writable: true, revision: 5 }), subscribe: () => () => {}, mutate: async (ops, revision) => { mutations.push({ ops, revision }); return true } }), whileServed: (namespaces, fn) => fn() }
  client.apply(ctx)
  const section = registered.find((entry) => entry.meta.name === 'settings.section')
  const props = Object.assign({ t: (key) => key }, section.meta.inject())
  const walk = (node, hit) => { if (!node) return null; if (Array.isArray(node)) { for (const c of node) { const g = walk(c, hit); if (g) return g } return null } if (typeof node !== 'object' || !node.type) return null; if (hit(node)) return node; return typeof node.type === 'function' ? walk(node.type(node.props || {}), hit) : walk(node.children, hit) }
  const mount = render(section.component, props)
  const input = (key) => { mount.rerender(); return walk(mount.tree, (node) => node.props && node.props.id === 'dsh-adg-compact-' + key) }
  const button = (label) => { mount.rerender(); return walk(mount.tree, (node) => node.type === 'button' && node.children && node.children[0] === label) }
  input('idleFoldMode').props.onChange({ target: { value: 'warm' } })
  assert.equal(input('idleFoldAfterMinutes').props.value, '', 'empty, not zero')
  button('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 0, 'saving is refused before a request')
  assert.match(renderToText(mount.tree).join(''), /idleFoldMinutesRequired/)
  input('idleFoldAfterMinutes').props.onChange({ target: { value: '0' } })
  button('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 0, 'a typed 0 is below the floor, not the unset sentinel')
  assert.match(renderToText(mount.tree).join(''), /invalidNumber/)
  input('idleFoldAfterMinutes').props.onChange({ target: { value: '15' } })
  button('save').props.onClick()
  await flush()
  assert.equal(mutations.length, 1)
  const ops = Object.fromEntries(mutations[0].ops.map((op) => [op.path[0], op.value]))
  assert.equal(ops.idleFoldMode, 'warm')
  assert.equal(ops.idleFoldAfterMinutes, 15)
})

test('the idle warning view reads one record, excludes a dismissed one, and ignores another session', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const t = (key) => ctx.dictionaries.zh[key]
  const record = { actual: 20, expected: 88, mean5: 90, dismissed: false }
  const view = client.idleWarningView(record, t)
  assert.equal(view.text, ctx.dictionaries.zh.idleWarning)
  assert.match(view.title, /20/)
  assert.match(view.title, /88/)
  assert.match(view.title, /90/)
  assert.equal(client.idleWarningView({ dismissed: true }, t), null)
  assert.equal(client.idleWarningView(null, t), null)
  const table = { sessions: { a: record, b: { dismissed: true } } }
  assert.ok(client.idleWarningOf(table, 'a'))
  assert.equal(client.idleWarningOf(table, 'b'), null)
  assert.equal(client.idleWarningOf(table, 'c'), null)
  assert.equal(client.idleTableOf({ ok: true, value: table }), table)
  assert.equal(client.idleTableOf({ ok: false }), null)
})

test('a row click is refused by a button under it and by a press that travelled', () => {
  const client = loadClient()
  const plain = { closest: () => null }
  const onButton = { closest: (selector) => (selector === 'button' ? { tag: 'button' } : null) }
  assert.equal(client.rowClickLands({ target: plain, clientX: 10, clientY: 10 }, { x: 10, y: 10 }), true)
  assert.equal(client.rowClickLands({ target: onButton, clientX: 10, clientY: 10 }, { x: 10, y: 10 }), false, 'the button owns its own click')
  // Four pixels is the desktop's threshold (SM_CXDRAG): a 4px wobble is still a
  // click, a 5px travel was a selection of the sentence.
  assert.equal(client.rowClickLands({ target: plain, clientX: 14, clientY: 10 }, { x: 10, y: 10 }), true)
  assert.equal(client.rowClickLands({ target: plain, clientX: 15, clientY: 10 }, { x: 10, y: 10 }), false)
  assert.equal(client.rowClickLands({ target: plain, clientX: 10, clientY: 6 }, { x: 10, y: 10 }), true)
  assert.equal(client.rowClickLands({ target: plain, clientX: 10, clientY: 5 }, { x: 10, y: 10 }), false)
  // Nothing to compare against (a click with no press recorded): treat it as a click.
  // Mobile taps do synthesize mousedown, so this is the fallback branch, not a touch path.
  assert.equal(client.rowClickLands({ target: plain, clientX: 900, clientY: 900 }, null), true)
})

test('two clicks before the archive answers dismiss the idle warning once', async () => {
  const { client, render } = loadWithHooks()
  const table = { sessions: { a: { actual: 20, expected: 88, mean5: 90, dismissed: false } } }
  const dismissed = []
  let settle = () => {}
  const props = {
    t: (key) => key, sessionId: 'a', useSession: () => false, latest: async () => table,
    dismiss: (id) => new Promise((resolve) => { dismissed.push(id); settle = () => resolve(true) }),
  }
  const mount = render(client.IdleWarningDock, props)
  await flush()
  const plain = { closest: () => null }
  findIdle(mount.tree).props.onClick({ clientX: 0, clientY: 0, target: plain })
  // The second click lands before the archive has answered: same dismissal, not a second write.
  findIdle(mount.tree).props.onClick({ clientX: 0, clientY: 0, target: plain })
  // ...and the cross is the same dismissal, so it cannot write again either.
  await findButton(mount.tree, '×').props.onClick()
  await flush()
  assert.deepEqual(dismissed, ['a'])
  settle()
  await flush()
  mount.rerender()
  assert.equal(findIdle(mount.tree), null)
})

test('the idle warning dock belongs to its session, and time never hides it', async () => {
  const { client, render, clock } = loadWithHooks()
  const table = { sessions: { a: { actual: 20, expected: 88, mean5: 90, dismissed: false } } }
  const dismissed = []
  const props = { t: (key) => key, sessionId: 'a', useSession: () => false, latest: async () => table, dismiss: async (id) => { dismissed.push(id); return true } }
  const mount = render(client.IdleWarningDock, props)
  await flush()
  const row = findIdle(mount.tree)
  assert.ok(row, 'the warning row is drawn for its own session')
  assert.match(renderToText(row).join(''), /idleWarning/)
  // The same composer-width idiom as the fold toast: a block child would stretch
  // across the whole composer stack and read as a full-width banner.
  assert.match(String(row.props.style.width), /dsh-composer-side-clearance/)
  assert.match(String(row.props.style.maxWidth), /dsh-composer-card-max-width/)
  assert.equal(row.props.style.margin, '0 auto')
  clock.advance(24 * 60 * 60 * 1000)
  await flush()
  assert.ok(findIdle(mount.tree), 'no timeout hides a warning - only a click does')
  await findButton(mount.tree, '×').props.onClick()
  await flush()
  assert.deepEqual(dismissed, ['a'])
  mount.rerender()
  assert.equal(findIdle(mount.tree), null, 'clicking × hides it')
  props.sessionId = 'b'; mount.rerender(); await flush()
  assert.equal(findIdle(mount.tree), null, 'another session never sees this session warning')
})

test('a click anywhere on the idle warning row dismisses it, and a drag across it is not a click', async () => {
  const { client, render } = loadWithHooks()
  const table = { sessions: { a: { actual: 20, expected: 88, mean5: 90, dismissed: false } } }
  const dismissed = []
  const props = { t: (key) => key, sessionId: 'a', useSession: () => false, latest: async () => table, dismiss: async (id) => { dismissed.push(id); return true } }
  const mount = render(client.IdleWarningDock, props)
  await flush()
  const row = findIdle(mount.tree)
  assert.ok(row, 'the warning row is drawn')
  // The whole row is the target, and it says so: a pointer, and one step of tint
  // under it - the third layer, or the row's own layer on a Host without one.
  assert.equal(row.props.style.cursor, 'pointer')
  row.props.onMouseEnter()
  mount.rerender()
  assert.match(String(findIdle(mount.tree).props.style.background), /bg-layer-3/)
  assert.match(String(findIdle(mount.tree).props.style.background), /bg-layer-2/, 'the tint falls back to the row’s own layer')
  findIdle(mount.tree).props.onMouseLeave()
  mount.rerender()
  assert.doesNotMatch(String(findIdle(mount.tree).props.style.background), /bg-layer-3/, 'no tint once the pointer leaves')
  // A press that travelled ten pixels was a selection of the sentence, not a click.
  const plain = { closest: () => null }
  findIdle(mount.tree).props.onMouseDown({ clientX: 100, clientY: 100 })
  findIdle(mount.tree).props.onClick({ clientX: 110, clientY: 100, target: plain })
  await flush()
  assert.deepEqual(dismissed, [], 'a drag across the row dismisses nothing')
  // Press and release in the same place is a click - anywhere on the row.
  findIdle(mount.tree).props.onMouseDown({ clientX: 100, clientY: 100 })
  findIdle(mount.tree).props.onClick({ clientX: 103, clientY: 102, target: plain })
  await flush()
  assert.deepEqual(dismissed, ['a'])
  mount.rerender()
  assert.equal(findIdle(mount.tree), null, 'the row is gone')
})

test('a click that lands on the idle warning × is the ×, not the row', async () => {
  const { client, render } = loadWithHooks()
  const table = { sessions: { a: { actual: 20, expected: 88, mean5: 90, dismissed: false } } }
  const dismissed = []
  const props = { t: (key) => key, sessionId: 'a', useSession: () => false, latest: async () => table, dismiss: async (id) => { dismissed.push(id); return true } }
  const mount = render(client.IdleWarningDock, props)
  await flush()
  const row = findIdle(mount.tree)
  const cross = row.children.find((child) => child && child.type === 'button')
  assert.ok(cross, 'the × is there')
  // The page hands the row a click that bubbled out of the row's own button: that
  // click belongs to the button, so the row must not dismiss a second time - a
  // second dismissal is a second write to the archive.
  row.props.onMouseDown({ clientX: 300, clientY: 12 })
  row.props.onClick({ clientX: 300, clientY: 12, target: { closest: (selector) => (selector === 'button' ? cross : null) } })
  await flush()
  assert.deepEqual(dismissed, [])
  await cross.props.onClick()
  await flush()
  assert.deepEqual(dismissed, ['a'], 'the × is the one that dismisses')
})

test('a hidden page skips the poll in every dock, and resumes once the page is shown', async () => {
  const propsFor = (count, running, extra) => Object.assign({ t: (key) => key, sessionId: 'a', useSession: () => running, latest: async () => { count.n += 1; return { sessions: {} } } }, extra)
  const docks = [
    ['fold news', 'FoldNewsDock', (count, running) => propsFor(count, running)],
    ['stats', 'SessionStatsDock', (count, running) => propsFor(count, running)],
    ['idle warning', 'IdleWarningDock', (count, running) => propsFor(count, running, { dismiss: async () => true })],
  ]
  for (const [name, component, props] of docks) {
    for (const running of [true, false]) {
      const { client, render, clock, document: doc } = loadWithHooks()
      doc.visibilityState = 'hidden'
      const count = { n: 0 }
      render(client[component], props(count, running))
      await flush()
      clock.advance(5000)
      await flush()
      assert.equal(count.n, 0, name + ': a hidden page does not poll')
      doc.visibilityState = 'visible'
      clock.advance(1000)
      await flush()
      assert.equal(count.n, 1, name + ': the next tick after the page is shown polls again')
      if (!running) {
        // A finished session gets its one follow-up poll, and the hidden ticks
        // neither consumed it nor piled up into a burst.
        clock.advance(1000)
        await flush()
        assert.equal(count.n, 2, name + ': a finished session gets its one follow-up poll')
        clock.advance(60000)
        await flush()
        assert.equal(count.n, 2, name + ': and then stops')
      }
    }
  }
})

test('the two thirty-second docks skip their poll while the page is hidden too', async () => {
  // The health row: 30 s a tick, and it only runs while there is something to say.
  {
    const { client, render, clock, document: doc } = loadWithHooks()
    doc.visibilityState = 'hidden'
    let snapshots = 0
    const remote = { snapshot: async () => { snapshots += 1; return { ok: true, value: { overall: 'failed', items: [{ id: 'tools', status: 'failed', detail: 'x' }] } } } }
    render(client.HealthDock, { t: (key) => key, healthRemote: { get: () => remote, subscribe: () => () => {} } })
    await flush()
    const mounted = snapshots
    assert.ok(mounted >= 1, 'health row: the mount read still runs, so the row knows whether it has anything to say')
    clock.advance(client.HEALTH_POLL_MS * 3)
    await flush()
    assert.equal(snapshots, mounted, 'health row: a hidden page does not poll')
    doc.visibilityState = 'visible'
    clock.advance(client.HEALTH_POLL_MS)
    await flush()
    assert.equal(snapshots, mounted + 1, 'health row: the next tick after the page is shown polls again')
  }
  // The kernel row: same cadence, and it keeps watching a kernel it could not replace.
  {
    const { client, render, clock, document: doc } = loadWithHooks()
    doc.visibilityState = 'hidden'
    let statuses = 0
    const remote = { status: async () => { statuses += 1; return { ok: true, value: { kernel: { state: 'stale', fix: 'download', version: '0.12.0', expected: '0.13.0' } } } } }
    render(client.KernelDock, { t: (key) => key, updateRemote: { get: () => remote, subscribe: () => () => {} } })
    await flush()
    const mounted = statuses
    assert.ok(mounted >= 1, 'kernel row: the mount read still runs, so the row learns whether there is a gap to watch')
    clock.advance(client.KERNEL_POLL_MS * 3)
    await flush()
    assert.equal(statuses, mounted, 'kernel row: a hidden page does not poll')
    doc.visibilityState = 'visible'
    clock.advance(client.KERNEL_POLL_MS)
    await flush()
    assert.equal(statuses, mounted + 1, 'kernel row: the next tick after the page is shown polls again')
  }
})

test('every dock polls through the one poller, so the hidden-page guard has one home', () => {
  // Five docks used to carry five copies of the same loop, and the guard went missing
  // from three of them (the hidden-page tests above). The loop, the guard and the
  // mount-read exception live in useRemotePoll now; a dock that writes its own loop is
  // how that drift starts again.
  assert.equal((source.match(/visibilityState === "hidden"/g) || []).length, 1, 'one hidden-page guard, in the one poller')
  assert.equal((source.match(/useRemotePoll\(\{/g) || []).length, 5, 'all five docks poll through it')
})

test('one NoticeRow is the only notice row, so the role, the live region and the I61 rule have one home', () => {
  // Four views hand-wrote the same row: role=status, aria-live, the tinted icon, the
  // cross, and each its own version of the I61 rule. They all call NoticeRow now.
  assert.equal((source.match(/"aria-live": "polite"/g) || []).length, 1, 'one live region, in the one NoticeRow')
  assert.equal((source.match(/NoticeRow\(/g) || []).length, 5, 'one definition and four callers')
})

test('the skill blocklist reads a comma list and pins a name the catalog no longer lists', () => {
  const client = loadClient()
  assert.equal(client.splitBlocklistNames(' bro , grill-me , BRO ').join(' '), 'bro grill-me')
  const skills = [
    { name: 'bro', description: 'one line answer', source: 'user-dsh' },
    { name: 'tdd', description: 'red green refactor', source: 'bundled' },
  ]
  assert.equal(client.skillBlockRows(skills, ['bro', 'gone'], '').map((r) => r.name).join(' '), 'gone bro tdd')
  assert.equal(client.skillBlockRows(skills, ['bro', 'gone'], '')[0].missing, true)
  assert.equal(client.skillBlockRows(skills, ['bro', 'gone'], 'tdd').map((r) => r.name).join(' '), 'gone tdd')
  assert.equal(client.skillBlockRows(skills, ['bro', 'gone'], 'zzz').map((r) => r.name).join(' '), 'gone')
  assert.equal(client.skillSourceLabel('user-dsh', (k) => k), 'skillSourceUser')
  assert.equal(client.skillSourceLabel('bundled', (k) => k), 'skillSourceBundled')
  assert.equal(client.skillSourceLabel('project-dsh', (k) => k), 'skillSourceProject')
})

test('the blocklist field renders selected chips and its label', () => {
  const client = loadClient()
  const el = client.SkillBlocklistField({
    t: (key) => key,
    field: { key: 'reinjectSkillsBlocklist' },
    value: 'bro, grill-me',
    disabled: false,
    onEdit: () => {},
    skillCatalog: { status: 'ready', skills: [{ name: 'bro', description: 'x', source: 'user-dsh' }, { name: 'tdd', description: 'y', source: 'bundled' }] },
  })
  const texts = []
  const collect = (node) => { if (node == null) return; if (Array.isArray(node)) { node.forEach(collect); return } if (typeof node === 'string' || typeof node === 'number') { texts.push(String(node)); return } if (node.children) node.children.forEach(collect) }
  collect(el)
  const joined = texts.join(' ')
  assert.match(joined, /bro/)
  assert.match(joined, /grill-me/)
})
test('the blocklist field announces an unavailable directory and still allows manual entry', () => {
  const client = loadClient()
  const el = client.SkillBlocklistField({ t: (k) => k, field: { key: 'reinjectSkillsBlocklist' }, value: '', disabled: false, onEdit: () => {}, skillCatalog: { status: 'failed', skills: [] } })
  const texts = []
  const collect = (n) => { if (n == null) return; if (Array.isArray(n)) { n.forEach(collect); return } if (typeof n === 'string' || typeof n === 'number') { texts.push(String(n)); return } if (n.children) n.children.forEach(collect) }
  collect(el)
  assert.ok(texts.join(' ').includes('skillBlockUnavailable'), 'a failed directory is announced, not shown as no skills')
})
test('clicking anywhere on a selected chip removes that skill', () => {
  const client = loadClient()
  const edits = []
  const el = client.SkillBlocklistField({ t: (k) => k, field: { key: 'reinjectSkillsBlocklist' }, value: 'bro, grill-me', disabled: false, onEdit: (k, v) => edits.push([k, v]), skillCatalog: { status: 'ready', skills: [] } })
  let chip = null
  const find = (n) => { if (!n || chip) return; if (Array.isArray(n)) { n.forEach(find); return } if (typeof n !== 'object' || !n.type) return; if (n.type === 'button' && n.props && typeof n.props['aria-label'] === 'string' && n.props['aria-label'].indexOf('skillBlockRemove') === 0) { chip = n; return } if (n.children) n.children.forEach(find) }
  find(el)
  assert.ok(chip, 'the whole chip is a remove button')
  chip.props.onClick({ stopPropagation() {} })
  assert.equal(edits.length, 1)
  assert.equal(edits[0][0], 'reinjectSkillsBlocklist')
  assert.equal(edits[0][1], 'grill-me', 'clicking the first chip removes it, leaving the rest')
})

test('blocklist keys: no auto-highlight, arrows / Ctrl-n / Ctrl-p wrap, Enter adds the typed text until a row is picked', () => {
  const client = loadClient()
  const key = (k, extra) => Object.assign({ key: k }, extra || {})
  const j = (x) => JSON.stringify(x)
  // Typing: nothing is highlighted, so Enter commits the typed text - never the first match.
  assert.equal(j(client.blocklistKey(key('Enter'), { listCount: 1, active: -1, hasInput: true })), j({ kind: 'add' }))
  assert.equal(j(client.blocklistKey(key('Enter'), { listCount: 3, active: -1, hasInput: false })), j({ kind: 'none' }))
  // Down from nothing -> first; first/last wrap to each other.
  assert.equal(j(client.blocklistKey(key('ArrowDown'), { listCount: 3, active: -1, hasInput: true })), j({ kind: 'move', index: 0 }))
  assert.equal(j(client.blocklistKey(key('ArrowDown'), { listCount: 3, active: 2, hasInput: true })), j({ kind: 'move', index: 0 }))
  assert.equal(j(client.blocklistKey(key('n', { ctrlKey: true }), { listCount: 3, active: 0, hasInput: true })), j({ kind: 'move', index: 1 }))
  // Up from nothing -> last; first wraps to last.
  assert.equal(j(client.blocklistKey(key('ArrowUp'), { listCount: 3, active: -1, hasInput: true })), j({ kind: 'move', index: 2 }))
  assert.equal(j(client.blocklistKey(key('ArrowUp'), { listCount: 3, active: 0, hasInput: true })), j({ kind: 'move', index: 2 }))
  assert.equal(j(client.blocklistKey(key('p', { ctrlKey: true }), { listCount: 3, active: 2, hasInput: true })), j({ kind: 'move', index: 1 }))
  // Once a row is highlighted, Enter toggles it.
  assert.equal(j(client.blocklistKey(key('Enter'), { listCount: 3, active: 1, hasInput: true })), j({ kind: 'toggle', index: 1 }))
  assert.equal(j(client.blocklistKey(key('Escape'), { listCount: 3, active: 0, hasInput: false })), j({ kind: 'close' }))
  assert.equal(client.blocklistKey(key('a'), { listCount: 3, active: -1, hasInput: true }), null)
})
test('Backspace at the start of an empty box reverts the last skill to editable input text', () => {
  const client = loadClient()
  const j = (x) => JSON.stringify(x)
  assert.equal(j(client.blocklistBackspace({ selectionStart: 0, selectionEnd: 0, query: '', selected: ['bro', 'grill-me'] })), j({ name: 'grill-me', rest: ['bro'] }))
  assert.equal(client.blocklistBackspace({ selectionStart: 0, selectionEnd: 0, query: 'tdd', selected: ['bro'] }), null, 'typed text must delete first')
  assert.equal(client.blocklistBackspace({ selectionStart: 1, selectionEnd: 1, query: '', selected: ['bro'] }), null, 'caret must be at the very start')
  assert.equal(client.blocklistBackspace({ selectionStart: 0, selectionEnd: 0, query: '', selected: [] }), null, 'nothing to revert')
})

test('an open blocklist keeps every row in place on a click; the next open re-sorts', () => {
  const client = loadClient()
  const skills = ['a', 'b', 'c', 'd'].map((name) => ({ name, description: '', source: 'user-dsh' }))
  const names = (rows) => rows.map((r) => r.name).join(' ')
  // Opening with nothing selected: catalog order is the frozen order.
  const opened = client.skillBlockRows(skills, [], '').map((r) => r.name.toLowerCase())
  assert.equal(names(client.orderBlockRows(client.skillBlockRows(skills, [], ''), opened)), 'a b c d')
  // Toggling the bottom row while open must not move it - a plain selected-first
  // re-sort would jump it to the top under the pointer.
  assert.equal(names(client.orderBlockRows(client.skillBlockRows(skills, ['d'], ''), opened)), 'a b c d', 'the clicked row keeps its place while open')
  // A name the snapshot never saw (typed in and added) lands after the known rows.
  assert.equal(names(client.orderBlockRows(client.skillBlockRows(skills, ['d', 'zz'], ''), opened)), 'a b c d zz')
  // Reopening sorts the freshly selected row to the top.
  const reopened = client.skillBlockRows(skills, ['d'], '').map((r) => r.name.toLowerCase())
  assert.equal(names(client.orderBlockRows(client.skillBlockRows(skills, ['d'], ''), reopened)), 'd a b c')
})

// ---------------------------------------------- the blocklist list editor

/** Every rendered string under a node, without invoking function components. */
function blocklistText(node, out = []) {
  if (node == null || node === true || node === false) return out
  if (Array.isArray(node)) { for (const child of node) blocklistText(child, out); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (typeof node === 'object' && node.children) blocklistText(node.children, out)
  return out
}

/** The box: the tabIndex 0 div that owns keys, blur and the clipboard. */
function findBlockBox(node) {
  if (!node) return null
  if (Array.isArray(node)) { for (const child of node) { const hit = findBlockBox(child); if (hit) return hit } return null }
  if (typeof node !== 'object' || !node.type) return null
  if (node.props && node.props.tabIndex === 0 && typeof node.props.onKeyDown === 'function') return node
  for (const child of node.children || []) { const hit = findBlockBox(child); if (hit) return hit }
  return null
}

function findBlockChip(node, name) {
  if (!node) return null
  if (Array.isArray(node)) { for (const child of node) { const hit = findBlockChip(child, name); if (hit) return hit } return null }
  if (typeof node !== 'object' || !node.type) return null
  if (node.type === 'button' && node.props && node.props['data-skill-chip'] === name) return node
  for (const child of node.children || []) { const hit = findBlockChip(child, name); if (hit) return hit }
  return null
}

function findBlockInput(node) {
  if (!node) return null
  if (Array.isArray(node)) { for (const child of node) { const hit = findBlockInput(child); if (hit) return hit } return null }
  if (typeof node !== 'object' || !node.type) return null
  if (node.type === 'input' && node.props && node.props.type === 'search') return node
  for (const child of node.children || []) { const hit = findBlockInput(child); if (hit) return hit }
  return null
}

function findBlockBand(node) {
  if (!node) return null
  if (Array.isArray(node)) { for (const child of node) { const hit = findBlockBand(child); if (hit) return hit } return null }
  if (typeof node !== 'object' || !node.type) return null
  if (node.props && node.props['data-skill-band'] !== undefined) return node
  for (const child of node.children || []) { const hit = findBlockBand(child); if (hit) return hit }
  return null
}

/** The field mounted in the hook harness, so state survives a handler. */
function mountBlocklist(value, options = {}) {
  const hooks = loadWithHooks({ trackRefs: options.trackRefs === true })
  const edits = []
  const props = {
    t: (key) => (key === 'skillBlockSelected' ? '{n} picked' : key),
    field: { key: 'reinjectSkillsBlocklist' },
    value,
    disabled: false,
    onEdit: (key, next) => { edits.push([key, next]); props.value = next },
    skillCatalog: options.catalog || { status: 'ready', skills: [
      { name: 'bro', description: 'one line', source: 'user-dsh' },
      { name: 'tdd', description: 'red green', source: 'bundled' },
      { name: 'grill-me', description: 'press', source: 'user-dsh' },
    ] },
  }
  const mount = hooks.render(hooks.client.SkillBlocklistField, props)
  return { mount, props, edits, listeners: hooks.listeners, focused: hooks.focused }
}

test('the blocklist reducer adds and removes with one undo step per real change', () => {
  const client = loadClient()
  const at = { names: ['a', 'b'], sel: [], undo: [], redo: [] }
  const added = client.blocklistApply(at, { type: 'add', names: ['b', 'C', 'c'] })
  assert.equal(added.names.join(' '), 'a b C')
  assert.equal(added.sel.length, 0)
  assert.equal(added.undo.length, 1)
  assert.equal(added.undo[0].join(' '), 'a b', 'the snapshot is the list before the change')
  assert.equal(added.redo.length, 0)
  const same = client.blocklistApply(added, { type: 'add', names: ['A', 'c'] })
  assert.equal(same.names.join(' '), 'a b C')
  assert.equal(same.undo.length, 1, 'adding only duplicates is not a step')
  const missing = client.blocklistApply(added, { type: 'remove', names: ['zz'] })
  assert.equal(missing.names.join(' '), 'a b C')
  assert.equal(missing.undo.length, 1, 'removing a name that is not there is not a step')
  const removed = client.blocklistApply(added, { type: 'remove', names: ['A'] })
  assert.equal(removed.names.join(' '), 'b C')
  assert.equal(removed.undo.length, 2)
  const withRedo = Object.assign({}, removed, { redo: [['a', 'b']] })
  const fresh = client.blocklistApply(withRedo, { type: 'remove', names: ['b'] })
  assert.equal(fresh.names.join(' '), 'C')
  assert.equal(fresh.redo.length, 0, 'a new change clears the redo side')
})

test('the blocklist reducer selects, toggles and clears without touching the list or its stacks', () => {
  const client = loadClient()
  const at = { names: ['a', 'b', 'c'], sel: [], undo: [['z']], redo: [] }
  const one = client.blocklistApply(at, { type: 'select', names: ['c', 'nope'] })
  assert.equal(one.sel.join(' '), 'c', 'the band picks the names that are on the list')
  const both = client.blocklistApply(one, { type: 'select', names: ['a'] })
  assert.equal(both.sel.join(' '), 'a c', 'a second band unions in, shown in list order')
  assert.equal(both.names.join(' '), 'a b c')
  assert.equal(both.undo, at.undo)
  assert.equal(both.redo, at.redo)
  const off = client.blocklistApply(both, { type: 'toggleSelect', name: 'a' })
  assert.equal(off.sel.join(' '), 'c')
  const ghost = client.blocklistApply(off, { type: 'toggleSelect', name: 'nope' })
  assert.equal(ghost.sel.join(' '), 'c', 'a name not on the list cannot be selected')
  const all = client.blocklistApply(ghost, { type: 'selectAll' })
  assert.equal(all.sel.join(' '), 'a b c')
  const none = client.blocklistApply(all, { type: 'clearSelect' })
  assert.equal(none.sel.length, 0)
  assert.equal(none.undo, at.undo)
  const dropped = client.blocklistApply(all, { type: 'remove', names: ['b'] })
  assert.equal(dropped.names.join(' '), 'a c')
  assert.equal(dropped.sel.join(' '), 'a c', 'a name that leaves the list leaves the selection')
})

test('the blocklist reducer undoes and redoes the list only, drops the selection and caps the stack at 50', () => {
  const client = loadClient()
  let state = { names: [], sel: [], undo: [], redo: [] }
  for (let i = 0; i < 60; i += 1) state = client.blocklistApply(state, { type: 'add', names: ['n' + i] })
  assert.equal(state.names.length, 60)
  assert.equal(state.undo.length, 50, 'the stack keeps the newest fifty steps')
  assert.equal(state.undo[0].length, 10, 'the ten oldest steps fell off the bottom')
  let back = state
  for (let i = 0; i < 50; i += 1) {
    back = client.blocklistApply(back, { type: 'undo' })
    assert.equal(back.sel.length, 0)
  }
  assert.equal(back.undo.length, 0)
  assert.equal(back.redo.length, 50)
  assert.equal(back.names.length, 10, 'undo stops at the oldest snapshot kept')
  const stalled = client.blocklistApply(back, { type: 'undo' })
  assert.equal(stalled.names.length, 10, 'an empty undo stack is a no-op')
  const forward = client.blocklistApply(back, { type: 'redo' })
  assert.equal(forward.names.length, 11)
  assert.equal(forward.redo.length, 49)
  assert.equal(forward.undo.length, 1)
  const withSel = client.blocklistApply({ names: ['a', 'b'], sel: ['a'], undo: [['a']], redo: [] }, { type: 'undo' })
  assert.equal(withSel.names.join(' '), 'a')
  assert.equal(withSel.sel.length, 0, 'undo restores the list, never the selection')
  const manyRedo = Array.from({ length: 50 }, (_, i) => ['r' + i])
  const capped = client.blocklistApply({ names: ['x'], sel: [], undo: [['y']], redo: manyRedo }, { type: 'undo' })
  assert.equal(capped.redo.length, 50, 'the redo stack is capped the same way')
  assert.equal(capped.redo[0].join(' '), 'r1', 'the oldest redo snapshot falls off')
  assert.equal(capped.redo[49].join(' '), 'x', 'the list just left is the newest redo step')
})

test('the blocklist reducer pastes over the selection or at the end, de-duplicated case-insensitively', () => {
  const client = loadClient()
  const base = { names: ['a', 'b', 'c'], sel: ['b'], undo: [], redo: [['old']] }
  const replaced = client.blocklistApply(base, { type: 'paste', names: ['x', 'y', 'X', 'A'] })
  assert.equal(replaced.names.join(' '), 'a c x y', 'the selected name goes and the pasted ones land at the end')
  assert.equal(replaced.sel.length, 0)
  assert.equal(replaced.undo.length, 1)
  assert.equal(replaced.redo.length, 0)
  const plain = { names: ['a', 'b'], sel: [], undo: [], redo: [] }
  const appended = client.blocklistApply(plain, { type: 'paste', names: ['b', 'd'] })
  assert.equal(appended.names.join(' '), 'a b d')
  assert.equal(appended.undo.length, 1)
  const nothing = client.blocklistApply(plain, { type: 'paste', names: [] })
  assert.equal(nothing.undo.length, 0, 'an empty paste is not a step')
  const dupOnly = client.blocklistApply(plain, { type: 'paste', names: ['A'] })
  assert.equal(dupOnly.names.join(' '), 'a b')
  assert.equal(dupOnly.undo.length, 0, 'a paste of only duplicates is not a step')
})

test('blocklistImport splits on commas, spaces, tabs, newlines and semicolons and strips a leading slash', () => {
  const client = loadClient()
  assert.equal(client.blocklistImport(' /bro , tdd\nGrill-Me\treview; bro ').join(' '), 'bro tdd Grill-Me review')
  assert.equal(client.blocklistImport('//bro, /tdd').join(' '), 'bro tdd')
  assert.equal(client.blocklistImport('TDD, tdd, Tdd').join(' '), 'TDD', 'the first spelling wins')
  assert.equal(client.blocklistImport('').length, 0)
  assert.equal(client.blocklistImport(null).length, 0)
  assert.equal(client.blocklistImport('; ;').length, 0)
})

test('blocklistExport writes the selected names in list order, joined by a comma and a space', () => {
  const client = loadClient()
  assert.equal(client.blocklistExport(['a', 'b', 'c'], ['c', 'a']), 'a, c')
  assert.equal(client.blocklistExport(['a', 'b'], []), '')
  assert.equal(client.blocklistExport(['a', 'b'], ['gone']), '')
  assert.equal(client.blocklistExport(['bro', 'TDD'], ['tdd']), 'TDD')
})

test('blocklistShortcut leaves every key to the browser while the search box holds text', () => {
  const client = loadClient()
  const key = (name, extra) => Object.assign({ key: name }, extra || {})
  const typed = { query: 'tdd', sel: ['bro'] }
  const all = [
    key('a', { ctrlKey: true }), key('a', { metaKey: true }),
    key('z', { ctrlKey: true }), key('z', { ctrlKey: true, shiftKey: true }), key('y', { ctrlKey: true }),
    key('Backspace'), key('Delete'), key('Escape'),
  ]
  for (const event of all) assert.equal(client.blocklistShortcut(event, typed), null, event.key + ' stays with the input box')
  const off = { query: '', sel: [] }
  const on = { query: '', sel: ['bro'] }
  assert.equal(client.blocklistShortcut(key('a', { ctrlKey: true }), off), 'selectAll')
  assert.equal(client.blocklistShortcut(key('a', { metaKey: true }), off), 'selectAll')
  assert.equal(client.blocklistShortcut(key('z', { ctrlKey: true }), off), 'undo')
  assert.equal(client.blocklistShortcut(key('z', { ctrlKey: true, shiftKey: true }), off), 'redo')
  assert.equal(client.blocklistShortcut(key('y', { ctrlKey: true }), off), 'redo')
  assert.equal(client.blocklistShortcut(key('Backspace'), off), null, 'no selection: blocklistBackspace still owns Backspace')
  assert.equal(client.blocklistShortcut(key('Backspace'), on), 'deleteSelection')
  assert.equal(client.blocklistShortcut(key('Delete'), on), 'deleteSelection')
  assert.equal(client.blocklistShortcut(key('Escape'), on), 'clearSelection')
  assert.equal(client.blocklistShortcut(key('Escape'), off), null, 'no selection: blocklistKey still closes the panel')
  assert.equal(client.blocklistShortcut(key('a'), off), null)
})

test('blocklistBandHits picks every chip the rubber band touches', () => {
  const client = loadClient()
  const chips = [
    { name: 'a', left: 100, top: 100, right: 120, bottom: 110 },
    { name: 'b', left: 130, top: 100, right: 150, bottom: 110 },
    { name: 'c', left: 160, top: 130, right: 200, bottom: 140 },
  ]
  assert.equal(client.blocklistBandHits(chips, { left: 110, top: 102, right: 140, bottom: 108 }).join(' '), 'a b', 'partial overlap on both ends')
  assert.equal(client.blocklistBandHits(chips, { left: 90, top: 90, right: 210, bottom: 150 }).join(' '), 'a b c', 'a band that contains everything')
  assert.equal(client.blocklistBandHits(chips, { left: 170, top: 100, right: 180, bottom: 150 }).join(' '), 'c', 'a chip wholly inside a thin band')
  assert.equal(client.blocklistBandHits(chips, { left: 122, top: 100, right: 128, bottom: 110 }).length, 0, 'a band in the gap touches nothing')
  assert.equal(client.blocklistBandHits(chips, { left: 300, top: 300, right: 400, bottom: 400 }).length, 0)
  assert.equal(client.blocklistBandHits(chips, { left: 0, top: 0, right: 0, bottom: 0 }).length, 0, 'an empty band touches nothing here')
})

test('backspace at the start of an empty box still reverts the last chip into search text', () => {
  const { mount, edits } = mountBlocklist('bro, grill-me')
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Backspace', preventDefault() {}, target: { tagName: 'INPUT', selectionStart: 0, selectionEnd: 0 } })
  assert.deepEqual(edits, [['reinjectSkillsBlocklist', 'bro']])
  assert.equal(findBlockInput(mount.tree).props.value, 'grill-me', 'the name is back in the search box')
  // With text in the box the next backspace is the input's own again.
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Backspace', preventDefault() {}, target: { tagName: 'INPUT', selectionStart: 0, selectionEnd: 0 } })
  assert.equal(edits.length, 1)
})

test('the blocklist shows the selection on the chip and a status line under the box', () => {
  const { mount } = mountBlocklist('bro, grill-me')
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'false')
  let prevented = 0
  findBlockBox(mount.tree).props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() { prevented += 1 }, target: {} })
  assert.equal(prevented, 1, 'the list owns Ctrl+A while the search box is empty')
  const chip = findBlockChip(mount.tree, 'bro')
  assert.equal(chip.props['data-selected'], 'true')
  assert.match(String(chip.props.style.borderColor), /var\(--dsw-alias-state-business-primary\)/)
  assert.match(String(chip.props.style.background), /var\(--dsw-alias-bg-layer-3/)
  assert.doesNotMatch(JSON.stringify(chip.props.style), /#[0-9a-f]{3,6}/i, 'host tokens only, no hard-coded colour')
  assert.match(blocklistText(mount.tree).join(' '), /2 picked/)
})

test('ctrl+click on a chip toggles the selection instead of removing it', () => {
  const { mount, edits } = mountBlocklist('bro, grill-me')
  const stop = { stopPropagation() {} }
  findBlockChip(mount.tree, 'bro').props.onClick(Object.assign({ ctrlKey: true }, stop))
  assert.equal(edits.length, 0, 'no list change, no write to the form')
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'true')
  assert.equal(findBlockChip(mount.tree, 'grill-me').props['data-selected'], 'false')
  findBlockChip(mount.tree, 'bro').props.onClick(Object.assign({ ctrlKey: true }, stop))
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'false')
  assert.equal(edits.length, 0)
  findBlockChip(mount.tree, 'bro').props.onClick(stop)
  assert.deepEqual(edits, [['reinjectSkillsBlocklist', 'grill-me']], 'a plain click is still the old rule')
})

test('the box copies the selected names in list order unless the search box has a text selection', () => {
  const { mount } = mountBlocklist('bro, tdd, grill-me')
  findBlockBox(mount.tree).props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {}, target: {} })
  findBlockChip(mount.tree, 'tdd').props.onClick({ stopPropagation() {}, ctrlKey: true })
  let written = null
  let prevented = 0
  findBlockBox(mount.tree).props.onCopy({ target: {}, preventDefault() { prevented += 1 }, clipboardData: { setData: (type, text) => { written = [type, text] } } })
  assert.equal(prevented, 1)
  assert.deepEqual(written, ['text/plain', 'bro, grill-me'])
  written = null
  prevented = 0
  findBlockBox(mount.tree).props.onCopy({ target: { tagName: 'INPUT', selectionStart: 0, selectionEnd: 2 }, preventDefault() { prevented += 1 }, clipboardData: { setData: (type, text) => { written = [type, text] } } })
  assert.equal(prevented, 0, 'a text selection in the search box is the browser own copy')
  assert.equal(written, null)
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Escape', preventDefault() {}, target: {} })
  findBlockBox(mount.tree).props.onCopy({ target: {}, preventDefault() { prevented += 1 }, clipboardData: { setData: (type, text) => { written = [type, text] } } })
  assert.equal(written, null, 'nothing selected: nothing to copy')
  assert.equal(prevented, 0)
})

test('pasting replaces the selected names or appends to the end, and stays native while the search box has text', () => {
  const { mount, edits } = mountBlocklist('a, b, c')
  findBlockChip(mount.tree, 'b').props.onClick({ stopPropagation() {}, ctrlKey: true })
  let prevented = 0
  const paste = (text) => findBlockBox(mount.tree).props.onPaste({ target: {}, preventDefault() { prevented += 1 }, clipboardData: { getData: () => text } })
  paste('x\n/bro; a')
  assert.equal(prevented, 1)
  assert.deepEqual(edits[0], ['reinjectSkillsBlocklist', 'a, c, x, bro'], 'the selection is replaced and the pasted names append')
  assert.equal(findBlockChip(mount.tree, 'b'), null)
  paste('d, a')
  assert.deepEqual(edits[1], ['reinjectSkillsBlocklist', 'a, c, x, bro, d'], 'no selection: the pasted names go to the end')
  assert.equal(prevented, 2)
  findBlockInput(mount.tree).props.onChange({ target: { value: 'tdd' } })
  paste('zz')
  assert.equal(edits.length, 2, 'with text in the search box the paste is the input box own')
  assert.equal(prevented, 2)
})

test('select all from the box deletes the selection in one step, and undo / redo walk it back', () => {
  const { mount, edits } = mountBlocklist('bro, tdd')
  const key = (event) => findBlockBox(mount.tree).props.onKeyDown(Object.assign({ preventDefault() {}, target: {} }, event))
  key({ key: 'a', ctrlKey: true })
  assert.match(blocklistText(mount.tree).join(' '), /2 picked/)
  key({ key: 'Backspace' })
  assert.deepEqual(edits[0], ['reinjectSkillsBlocklist', ''])
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /picked/)
  key({ key: 'z', ctrlKey: true })
  assert.deepEqual(edits[1], ['reinjectSkillsBlocklist', 'bro, tdd'])
  key({ key: 'z', ctrlKey: true, shiftKey: true })
  assert.deepEqual(edits[2], ['reinjectSkillsBlocklist', ''])
  key({ key: 'z', ctrlKey: true })
  assert.deepEqual(edits[3], ['reinjectSkillsBlocklist', 'bro, tdd'])
  key({ key: 'y', ctrlKey: true })
  assert.deepEqual(edits[4], ['reinjectSkillsBlocklist', ''])
})

test('escape drops the selection without closing the panel, and a typed character on the box goes to search', () => {
  const { mount } = mountBlocklist('bro, tdd')
  findBlockInput(mount.tree).props.onFocus()
  assert.match(blocklistText(mount.tree).join(' '), /skillBlockCount/, 'focusing the search box opens the panel')
  findBlockBox(mount.tree).props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {}, target: {} })
  assert.match(blocklistText(mount.tree).join(' '), /2 picked/)
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Escape', preventDefault() {}, target: {} })
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /picked/, 'escape drops the selection')
  assert.match(blocklistText(mount.tree).join(' '), /skillBlockCount/, 'and the panel stays open')
  let prevented = 0
  findBlockBox(mount.tree).props.onKeyDown({ key: 't', preventDefault() { prevented += 1 }, target: {} })
  assert.equal(prevented, 1)
  assert.equal(findBlockInput(mount.tree).props.value, 't', 'typing with the box focused carries the character into search')
  // A selection made while the search box has text: escape drops only the selection.
  findBlockChip(mount.tree, 'bro').props.onClick({ stopPropagation() {}, ctrlKey: true })
  assert.match(blocklistText(mount.tree).join(' '), /1 picked/)
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Escape', preventDefault() {}, target: {} })
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /picked/)
  assert.equal(findBlockInput(mount.tree).props.value, 't', 'the search text stays')
  assert.match(blocklistText(mount.tree).join(' '), /skillBlockCount/, 'and the panel stays open')
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Escape', preventDefault() {}, target: {} })
  assert.equal(findBlockInput(mount.tree).props.value, '', 'the next escape closes the panel and clears the search')
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /skillBlockCount/)
})

test('a blank click clears the selection and opens the panel, and a drag swallows its click', () => {
  const first = mountBlocklist('bro, tdd')
  findBlockBox(first.mount.tree).props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {}, target: {} })
  assert.match(blocklistText(first.mount.tree).join(' '), /2 picked/)
  let box = findBlockBox(first.mount.tree)
  box.props.onClick({ target: box, currentTarget: box })
  assert.doesNotMatch(blocklistText(first.mount.tree).join(' '), /picked/)
  assert.match(blocklistText(first.mount.tree).join(' '), /skillBlockCount/, 'the blank click opens the panel')
  assert.equal(first.edits.length, 0)
  const drag = mountBlocklist('bro, tdd')
  box = findBlockBox(drag.mount.tree)
  box.props.onMouseDown({ button: 0, clientX: 10, clientY: 10, target: box, currentTarget: box, preventDefault() {} })
  for (const fn of drag.listeners.get('mousemove') || []) fn({ clientX: 40, clientY: 40 })
  assert.ok(findBlockBand(drag.mount.tree), 'the band is drawn while dragging')
  assert.doesNotMatch(blocklistText(drag.mount.tree).join(' '), /skillBlockCount/, 'dragging never opens the panel')
  for (const fn of drag.listeners.get('mouseup') || []) fn({})
  assert.equal(findBlockBand(drag.mount.tree), null, 'the band goes on release')
  box = findBlockBox(drag.mount.tree)
  box.props.onClick({ target: box, currentTarget: box })
  assert.doesNotMatch(blocklistText(drag.mount.tree).join(' '), /skillBlockCount/, 'the click after a drag does not open the panel')
})

test('the band picks the chips it sweeps over, through the chips the DOM is showing', () => {
  const { mount, listeners } = mountBlocklist('bro, tdd, grill-me', { trackRefs: true })
  // The DOM the band reads: the box rect and one rect per chip. The ref points at
  // the element the last render made, so the stubs are painted onto it again.
  const chipRects = [
    { name: 'bro', left: 6, right: 30, top: 8, bottom: 22 },
    { name: 'tdd', left: 36, right: 60, top: 8, bottom: 22 },
    { name: 'grill-me', left: 66, right: 120, top: 8, bottom: 22 },
  ]
  const paint = () => {
    const box = findBlockBox(mount.tree)
    box.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 40 })
    box.querySelectorAll = () => chipRects.map((rect) => ({ getAttribute: () => rect.name, getBoundingClientRect: () => rect }))
    return box
  }
  const box = paint()
  box.props.onMouseDown({ button: 0, clientX: 2, clientY: 20, target: box, currentTarget: box, preventDefault() {} })
  for (const fn of listeners.get('mousemove') || []) fn({ clientX: 45, clientY: 20 })
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'true', 'the first chip under the band is picked')
  assert.equal(findBlockChip(mount.tree, 'tdd').props['data-selected'], 'true', 'and the second, which the band only clips')
  assert.equal(findBlockChip(mount.tree, 'grill-me').props['data-selected'], 'false', 'a chip past the band is left alone')
  assert.match(blocklistText(mount.tree).join(' '), /2 picked/)
  for (const fn of listeners.get('mouseup') || []) fn({})
})
test('a drag that starts in the empty search box band-selects the chips it crosses', () => {
  const { mount, listeners } = mountBlocklist('bro, tdd, grill-me', { trackRefs: true })
  const chipRects = [
    { name: 'bro', left: 6, right: 30, top: 8, bottom: 22 },
    { name: 'tdd', left: 36, right: 60, top: 8, bottom: 22 },
    { name: 'grill-me', left: 66, right: 120, top: 8, bottom: 22 },
  ]
  const paint = () => {
    const box = findBlockBox(mount.tree)
    box.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 40 })
    box.querySelectorAll = () => chipRects.map((rect) => ({ getAttribute: () => rect.name, getBoundingClientRect: () => rect }))
    return box
  }
  const box = paint()
  const input = findBlockInput(mount.tree)
  let prevented = 0
  box.props.onMouseDown({ button: 0, clientX: 130, clientY: 20, target: input, currentTarget: box, preventDefault() { prevented += 1 } })
  assert.equal(prevented, 1, 'the press on the search box is kept from taking focus mid-drag')
  for (const fn of listeners.get('mousemove') || []) fn({ clientX: 90, clientY: 20 })
  assert.equal(findBlockChip(mount.tree, 'grill-me').props['data-selected'], 'true', 'the chip the band clips is picked')
  assert.equal(findBlockChip(mount.tree, 'tdd').props['data-selected'], 'false', 'a chip the band has not reached stays out')
  for (const fn of listeners.get('mousemove') || []) fn({ clientX: 4, clientY: 20 })
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'true', 'the far chip is picked once the band reaches it')
  assert.equal(findBlockChip(mount.tree, 'tdd').props['data-selected'], 'true')
  assert.ok(findBlockBand(mount.tree), 'the band is drawn from the search box too')
  for (const fn of listeners.get('mouseup') || []) fn({})
  assert.equal(findBlockBand(mount.tree), null, 'the band goes on release')
  const now = findBlockBox(mount.tree)
  now.props.onClick({ target: now, currentTarget: now })
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /skillBlockCount/, 'the click after the drag does not open the panel')
})
test('a press and release on the empty search box focuses the search input and opens the panel, selecting nothing', () => {
  const { mount, focused, edits, listeners } = mountBlocklist('bro, tdd', { trackRefs: true })
  const box = findBlockBox(mount.tree)
  const input = findBlockInput(mount.tree)
  let prevented = 0
  box.props.onMouseDown({ button: 0, clientX: 120, clientY: 12, target: input, currentTarget: box, preventDefault() { prevented += 1 } })
  assert.equal(prevented, 1, 'the mousedown is kept from focusing the input natively')
  const moves = listeners.get('mousemove') || []
  assert.equal(moves.length, 1, 'the press still listens for a drag')
  for (const fn of moves) fn({ clientX: 121, clientY: 12 })
  assert.equal(findBlockBand(mount.tree), null, 'a press inside the click slop draws no band')
  for (const fn of listeners.get('mouseup') || []) fn({ clientX: 121, clientY: 12 })
  assert.equal(focused.length, 1, 'the release hands focus back to the search input')
  assert.equal(focused[focused.length - 1].props.type, 'search')
  // In the browser the focus rings onFocus, which opens the panel; the click that
  // follows a plain press reaches the box and opens it here.
  box.props.onClick({ target: input, currentTarget: box })
  assert.match(blocklistText(mount.tree).join(' '), /skillBlockCount/, 'the panel opens')
  assert.doesNotMatch(blocklistText(mount.tree).join(' '), /picked/, 'nothing is selected')
  assert.equal(edits.length, 0, 'the press changes no name')
})
test('with text in the search box, a press on it starts no band', () => {
  const { mount, listeners } = mountBlocklist('bro, tdd', { trackRefs: true })
  findBlockInput(mount.tree).props.onChange({ target: { value: 'b' } })
  assert.equal(findBlockInput(mount.tree).props.value, 'b')
  const box = findBlockBox(mount.tree)
  const input = findBlockInput(mount.tree)
  let prevented = 0
  box.props.onMouseDown({ button: 0, clientX: 10, clientY: 10, target: input, currentTarget: box, preventDefault() { prevented += 1 } })
  assert.equal(prevented, 0, 'the press is left to the browser: native text selection')
  assert.equal((listeners.get('mousemove') || []).length, 0, 'no drag listener is attached')
  for (const fn of listeners.get('mousemove') || []) fn({ clientX: 60, clientY: 20 })
  assert.equal(findBlockBand(mount.tree), null, 'no band appears')
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'false', 'no chip is picked')
  assert.equal((listeners.get('mouseup') || []).length, 0, 'not even the release is listened for')
})
test('a chip border is longhands, so the selected colour returns to the grey token after Escape', () => {
  const { mount } = mountBlocklist('bro, tdd')
  const grey = 'var(--dsw-alias-border-l4)'
  const primary = 'var(--dsw-alias-state-business-primary)'
  const rest = findBlockChip(mount.tree, 'bro')
  assert.equal(rest.props.style.border, undefined, 'no border shorthand: the colour override would be emptied when removed')
  assert.equal(rest.props.style.borderWidth, '1px')
  assert.equal(rest.props.style.borderStyle, 'solid')
  assert.equal(rest.props.style.borderColor, grey)
  findBlockChip(mount.tree, 'bro').props.onClick({ stopPropagation() {}, ctrlKey: true })
  const on = findBlockChip(mount.tree, 'bro')
  assert.equal(on.props.style.borderColor, primary, 'selection swaps the colour alone')
  assert.equal(on.props.style.borderWidth, '1px', 'and leaves the width in place')
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Escape', preventDefault() {}, target: {} })
  const off = findBlockChip(mount.tree, 'bro')
  assert.equal(off.props['data-selected'], 'false')
  assert.equal(off.props.style.borderColor, grey, 'the grey token comes back, not currentColor')
  assert.equal(off.props.style.border, undefined)
  assert.equal(off.props.style.background, 'var(--dsw-alias-bg-layer-1)', 'and the fill flips back too')
})
test('the selection lets go when focus leaves the box, and stays while focus moves inside it', () => {
  const { mount, edits } = mountBlocklist('bro, tdd', { trackRefs: true })
  findBlockChip(mount.tree, 'bro').props.onClick({ stopPropagation() {}, ctrlKey: true })
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'true')
  const inside = { nodeName: 'INPUT' }
  const first = findBlockBox(mount.tree)
  first.contains = (target) => target === inside
  first.props.onBlur({ relatedTarget: inside })
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'true', 'focus moving inside the box keeps the selection')
  findBlockBox(mount.tree).props.onBlur({ relatedTarget: { nodeName: 'DIV' } })
  assert.equal(findBlockChip(mount.tree, 'bro').props['data-selected'], 'false', 'focus leaving the box drops the selection')
  assert.equal(edits.length, 0, 'the selection never writes the form')
})

test('the keyboard stays in the box after an edit: the search box when it holds text, the box otherwise', async () => {
  const { mount, focused } = mountBlocklist('bro, tdd', { trackRefs: true })
  findBlockBox(mount.tree).props.onKeyDown({ key: 'a', ctrlKey: true, preventDefault() {}, target: {} })
  findBlockBox(mount.tree).props.onKeyDown({ key: 'Backspace', preventDefault() {}, target: {} })
  await flush()
  assert.equal(findBlockChip(mount.tree, 'bro'), null, 'the two selected chips are gone')
  assert.equal(focused[focused.length - 1].props.tabIndex, 0, 'an empty search box leaves the keyboard on the box itself')
  findBlockBox(mount.tree).props.onKeyDown({ key: 't', preventDefault() {}, target: {} })
  await flush()
  assert.equal(focused[focused.length - 1].props.type, 'search', 'typing on the box hands the keyboard to the search input')
})
test('the blocklist hint names the drag, the keys and the clipboard in both languages', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  for (const hint of [zh.reinjectSkillsBlocklistHint, en.reinjectSkillsBlocklistHint]) {
    assert.match(hint, /Ctrl\+A/)
    assert.match(hint, /Ctrl\+C/)
    assert.match(hint, /Ctrl\+V/)
    assert.match(hint, /Ctrl\+Z/)
    assert.match(hint, /Backspace/)
  }
  assert.match(zh.reinjectSkillsBlocklistHint, /拖动/)
  assert.match(zh.reinjectSkillsBlocklistHint, /Ctrl\+点/)
  assert.match(en.reinjectSkillsBlocklistHint, /drag/i)
  assert.match(en.reinjectSkillsBlocklistHint, /Ctrl\+click/i)
  assert.match(zh.skillBlockSelected, /\{n\}/)
  assert.match(zh.skillBlockSelected, /Backspace/)
  assert.match(en.skillBlockSelected, /\{n\}/)
  assert.match(en.skillBlockSelected, /Backspace/)
})

// ---------------------------------------------- the skill ledger's panel

/** The same shape skill-reinject's plan answers with, so a fake Remote matches it. */
function planOf(rows, over = {}) {
  const list = Array.isArray(rows) ? rows : []
  return Object.assign({ session: 'a', enabled: true, cap: 0, muted: list.filter((row) => row.state === 'blocked').length, rows: list }, over)
}

/** The dictionary the panel reads, with real words so state / empty text can be matched. */
function skillMuteWords(over = {}) {
  const words = {
    statsFolds: '折 {count}', statsSlims: '裁 {count}', statsSaved: '压 {tokens}', statsDetail: '折叠省 {fold}',
    skillMuteTitle: '本会话技能补回白名单', skillMuteCount: '{n} 条', skillMuteEmpty: '本会话还没有用过 skill',
    skillMuteFilter: '筛名字', skillMuteNoMatch: '没有匹配的名字', skillMuteAlready: '已在上下文', skillMutePending: '待补回',
    skillMuteSkipped: '本轮没轮到', skillMuteBlocked: '已屏蔽', skillMuteMuted: '已屏蔽 {n} 项', skillMuteNone: '没有屏蔽任何 skill',
    skillMuteReset: '全部恢复', skillMuteNote: '取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现', skillMuteOff: '重注入已在设置里关闭', skillMuteUnknown: '这个会话的名单暂时取不到，稍后再打开',
    skillMuteStrip: '折叠账本 · 点开看本会话的技能补回白名单', skillMuteUser: '用户 /调用', skillMuteModel: '模型加载',
    skillMuteDrop: '从列表移除 {name}（重新加载后会再出现；不删已在上下文的正文）', skillMuteDropped: '已移除 {name}', skillMuteUndo: '撤销',
  }
  const merged = Object.assign(words, over)
  return (key) => merged[key] !== undefined ? merged[key] : key
}

/** The skill-mute panel's dialog inside the component tree. */
function findSkillMute(node) {
  if (!node) return null
  if (typeof node.type === 'function') return findSkillMute(node.type(node.props))
  if (node.props && node.props['data-adgc-skill-mute'] !== undefined) return node
  for (const child of node.children || []) { const found = findSkillMute(child); if (found) return found }
  return null
}

/** Every element under node, following through function components. */
function collectElements(node, out = []) {
  if (node == null) return out
  if (Array.isArray(node)) { for (const child of node) collectElements(child, out); return out }
  if (typeof node !== 'object' || !node.type) return out
  out.push(node)
  if (typeof node.type === 'function') collectElements(node.type(node.props || {}), out)
  else collectElements(node.children, out)
  return out
}

/** An <input> under node by its aria-label. */
function findInput(node, label) {
  return collectElements(node).find((el) => el.type === 'input' && el.props && el.props['aria-label'] === label) || null
}

/** The names the panel currently lists, read off each row's checkbox aria-label, in order. */
function rowNames(node) {
  return collectElements(node)
    .filter((el) => el.type === 'input' && el.props && el.props.type === 'checkbox')
    .map((el) => el.props['aria-label'])
}

test('the ledger strip is one control that opens the skill panel', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  let reads = 0
  const record = { folds: 1, foldSaved: 12000, slims: 2, slimSaved: 400 }
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: record } }),
    plan: async () => { reads += 1; return planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]) },
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  assert.ok(strip)
  assert.equal(strip.props.role, 'button')
  assert.equal(strip.props.tabIndex, 0)
  assert.equal(strip.props['aria-haspopup'], 'dialog')
  assert.equal(strip.props['aria-expanded'], 'false')
  // The words are unchanged and the strip is now a door: a caret follows them.
  assert.equal(renderToText(strip).join(''), client.statsLine(record, t).text + ' ▾')
  assert.equal(strip.props.title, t('skillMuteStrip'), 'the title says what the click does')
  // A click opens the dialog.
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  assert.equal(findStats(mount.tree).props['aria-expanded'], 'true')
  const dialog = findSkillMute(mount.tree)
  assert.ok(dialog, 'the panel opened')
  assert.equal(dialog.props.role, 'dialog')
  assert.equal(reads, 1)
})

test('before anything is folded or trimmed, the bare caret is still the door to the skill panel', async () => {
  const { client, render, resizeTo, fireDocument } = loadWithHooks()
  const t = skillMuteWords()
  let reads = 0
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 0, slims: 0, foldSaved: 0, slimSaved: 0 } } }),
    plan: async () => { reads += 1; return planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]) },
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  let strip = findStats(mount.tree)
  assert.ok(strip, 'the strip is there before any fold or trim')
  assert.equal(strip.props.role, 'button')
  assert.equal(strip.props.tabIndex, 0)
  assert.equal(strip.props['aria-haspopup'], 'dialog')
  assert.equal(strip.props['aria-expanded'], 'false')
  assert.equal(renderToText(strip).join(''), '▾', 'no reading to show, only the caret')
  assert.equal(strip.props.title, t('skillMuteStrip'))
  assert.equal(strip.props['aria-label'], t('skillMuteStrip'), 'the caret alone still says what it opens')
  assert.equal(reads, 0, 'nothing is read until it is opened')
  // The same click opens the same panel: no counts or subtitle invented.
  strip.props.onClick({ target: strip })
  await flush()
  assert.equal(findStats(mount.tree).props['aria-expanded'], 'true')
  const dialog = findSkillMute(mount.tree)
  assert.ok(dialog, 'the panel opened from the bare caret')
  assert.equal(reads, 1)
  const text = renderToText(dialog).join('')
  assert.ok(text.includes(t('skillMuteCount').replace('{n}', '1')), 'the head counts the rows the plan answered')
  assert.equal(rowNames(dialog).join(','), 'grill-me')
  assert.ok(!text.includes('折叠省'), 'no saved-tokens subtitle is made up')
  assert.ok(text.includes(t('skillMuteNote')), 'the footer carries the note')
  // Escape closes; Enter on the caret opens it again, reading once more.
  fireDocument('keydown', { key: 'Escape' })
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'Escape closes it')
  strip = findStats(mount.tree)
  strip.props.onKeyDown({ key: 'Enter', preventDefault() {}, target: strip })
  await flush()
  assert.ok(findSkillMute(mount.tree), 'Enter opens it from the bare caret')
  assert.equal(reads, 2)
  // Too narrow: the caret and the panel go together; wide again: the caret is back.
  resizeTo(390)
  await flush()
  assert.equal(findStats(mount.tree), null, 'no room: no caret')
  assert.equal(findSkillMute(mount.tree), null, 'and no panel without its door')
  resizeTo(1024)
  await flush()
  strip = findStats(mount.tree)
  assert.ok(strip, 'room again: the caret is back')
  assert.equal(renderToText(strip).join(''), '▾')
  assert.equal(strip.props['aria-expanded'], 'false')
})

test('the panel footer note spells out ticking and × in one sentence, in both languages', () => {
  const client = loadClient()
  const { ctx } = fakeContext()
  client.apply(ctx)
  const { zh, en } = ctx.dictionaries
  assert.equal(zh.skillMuteNote, '取消勾选则停止该技能的自动补回，重勾恢复；× 把该技能移出名单，若重新被用户或模型加载会再次出现')
  assert.equal(en.skillMuteNote, 'Unticking stops auto re-injection for that skill and re-ticking restores it; × removes the skill from the list, and it reappears if you or the model load it again.')
  for (const note of [zh.skillMuteNote, en.skillMuteNote]) {
    assert.ok(!note.includes('\n'), 'one paragraph, no line break')
  }
  assert.doesNotMatch(zh.skillMuteNote, /全部恢复|不删|全局名单/)
  assert.doesNotMatch(en.skillMuteNote, /Restore all|global list|deletes/i)
})

test('a click opens the panel and reads the plan once; a second click closes it; Enter opens and Escape closes with focus back', async () => {
  const { client, render, fireDocument, focused } = loadWithHooks({ trackRefs: true })
  const t = skillMuteWords()
  let reads = 0
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => { reads += 1; return planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]) },
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  let strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()
  assert.ok(findSkillMute(mount.tree), 'one click opens the panel')
  assert.equal(reads, 1, 'the plan is read exactly once when the panel opens')

  strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'a second click closes it')
  assert.equal(reads, 1, 'closing does not read again')

  // Enter on the strip opens it, the strip itself being the target.
  strip = findStats(mount.tree)
  strip.props.onKeyDown({ key: 'Enter', preventDefault() {}, target: strip })
  await flush()
  assert.ok(findSkillMute(mount.tree), 'Enter opens it')

  // Escape closes it and hands focus back to the strip.
  const before = focused.length
  fireDocument('keydown', { key: 'Escape' })
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'Escape closes it')
  assert.ok(focused.length > before, 'focus goes back to the strip')
  assert.notEqual(focused[focused.length - 1].props['data-adgc-stats'], undefined, 'the focused node is the strip')
})

test('ticking a row calls mute with the session and name and repaints from the answer; a null write keeps the old list', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const calls = []
  let answer = planOf([{ name: 'grill-me', category: 'user', state: 'pending' }])
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]),
    mute: async (sessionId, name, muted) => { calls.push([sessionId, name, muted]); return answer },
    clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  // The row is carried next step, so its checkbox starts ticked.
  let box = findInput(findSkillMute(mount.tree), 'grill-me')
  assert.ok(box)
  assert.equal(box.props.checked, true)

  // Unticking is one mute - and the flag is the store's word, not the box's: an
  // unticked box means "mute it", so the wire carries true. Sending the checkbox
  // value straight through made this call a no-op (false = "stop muting" a skill
  // that was never muted), which is the bug the reader saw as a dead checkbox.
  answer = planOf([{ name: 'grill-me', category: 'user', state: 'blocked' }])
  box.props.onChange({ target: { checked: false } })
  await flush()
  assert.deepEqual(calls[0], ['sess-1', 'grill-me', true], 'an untick mutes: the session id, the name, and true')
  assert.equal(findInput(findSkillMute(mount.tree), 'grill-me').props.checked, false, 'the muted row is unchecked')
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteBlocked')), 'the state word is the muted one')

  // A write that answers null leaves the list exactly as it was.
  answer = null
  findInput(findSkillMute(mount.tree), 'grill-me').props.onChange({ target: { checked: true } })
  await flush()
  assert.deepEqual(calls[1], ['sess-1', 'grill-me', false], 'a re-tick unmutes: false')
  assert.equal(findInput(findSkillMute(mount.tree), 'grill-me').props.checked, false, 'a null write leaves the old muted row on screen')
  // A bounce with no words is the bug the reader reported, at the write layer: the box
  // flips back and nothing explains why. The footer has to say the write did not land.
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteWriteFailed')), 'a write that answers nothing says so')

  // And the next write that does land takes the sentence away again.
  answer = planOf([{ name: 'grill-me', category: 'user', state: 'blocked' }])
  findInput(findSkillMute(mount.tree), 'grill-me').props.onChange({ target: { checked: false } })
  await flush()
  assert.doesNotMatch(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteWriteFailed')), 'a good write clears the warning')
})

test('a read that never answers says the ledger is unreachable instead of drawing an empty panel', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => null,
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()
  const panel = findSkillMute(mount.tree)
  assert.ok(panel, 'the panel still opens')
  const text = renderToText(panel).join('')
  assert.match(text, new RegExp(t('skillMuteUnknown')), 'it says it could not read the ledger')
  assert.doesNotMatch(text, new RegExp(t('skillMuteEmpty')), 'never claims nothing was folded away')
})

test('the filter appears only past twelve rows and narrows by a case-insensitive substring, order kept', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const base = ['Alpha', 'bravo', 'Charlie', 'delta', 'Echo', 'foxtrot', 'Golf', 'hotel', 'India', 'juliet', 'Kilo', 'lima'] // 12
  const toRows = (names) => names.map((name) => ({ name, category: 'user', state: 'pending' }))
  let current = planOf(toRows(base))
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => current, mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  const open = () => { const strip = findStats(mount.tree); strip.props.onClick({ target: strip }) }
  const close = () => { const strip = findStats(mount.tree); strip.props.onClick({ target: strip }) }
  await flush()
  open()
  await flush()
  assert.equal(findInput(findSkillMute(mount.tree), t('skillMuteFilter')), null, 'twelve rows: no filter yet')
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), base, 'all twelve listed, in order')

  // A thirteenth row earns the filter.
  close()
  await flush()
  current = planOf(toRows(base.concat(['mike'])))
  open()
  await flush()
  const filter = findInput(findSkillMute(mount.tree), t('skillMuteFilter'))
  assert.ok(filter, 'thirteen rows: the filter appears')
  filter.props.onChange({ target: { value: 'a' } })
  await flush()
  const expected = base.concat(['mike']).filter((name) => name.toLowerCase().indexOf('a') >= 0)
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), expected, 'case-insensitive substring, original order kept')
})

test('a filter that matches nothing, and a session with no folded skills, each say so', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const names = ['Alpha', 'bravo', 'Charlie', 'delta', 'Echo', 'foxtrot', 'Golf', 'hotel', 'India', 'juliet', 'Kilo', 'lima', 'mike']
  const toRows = (ns) => ns.map((name) => ({ name, category: 'user', state: 'pending' }))
  let current = planOf(toRows(names))
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => current, mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  findInput(findSkillMute(mount.tree), t('skillMuteFilter')).props.onChange({ target: { value: 'zzz' } })
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), [], 'nothing matches')
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteNoMatch')), 'an empty result says no name matches')

  // A session whose folds took nothing says so, which is not the same as "no match".
  const strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()
  current = planOf([])
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteEmpty')), 'no rows says the session has none')
})

test('a plan with re-injection switched off adds the settings line to the panel', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([{ name: 'grill-me', category: 'user', state: 'skipped' }], { enabled: false }),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteOff')), 'the panel says re-injection is off in settings')
})

test('switching sessions closes the panel and forgets the previous ledger', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const readIds = []
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 }, b: { folds: 1, foldSaved: 2000 } } }),
    plan: async (sessionId) => { readIds.push(sessionId); return planOf([{ name: sessionId + '-skill', category: 'user', state: 'pending' }]) },
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['a-skill'])

  // Switch Session: the panel closes and the previous ledger is gone.
  props.sessionId = 'b'
  mount.rerender()
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'a switched-to Session does not keep the panel open')

  // Reopening reads the new Session's plan, not the old one.
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['b-skill'])
  assert.equal(readIds[readIds.length - 1], 'b')
})

test('a late plan answer for another session never paints the current one', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const pending = []
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 }, b: { folds: 1, foldSaved: 2000 } } }),
    plan: (sessionId) => new Promise((resolve) => pending.push({ sessionId, resolve })),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  assert.equal(pending.length, 1); assert.equal(pending[0].sessionId, 'a')
  // Switch away while A's read is still in flight.
  props.sessionId = 'b'; mount.rerender(); await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  assert.equal(pending.length, 2); assert.equal(pending[1].sessionId, 'b')
  // A's stale answer arrives now; B's panel must not show it.
  pending[0].resolve(planOf([{ name: 'a-skill', category: 'user', state: 'pending' }])); await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), [], 'the previous session never bleeds in')
  pending[1].resolve(planOf([{ name: 'b-skill', category: 'user', state: 'pending' }])); await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['b-skill'])
})

test('reopening the panel paints no stale list before the fresh plan arrives', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  let current = planOf([{ name: 'one', category: 'user', state: 'pending' }])
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => current, mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['one'])
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  current = planOf([{ name: 'two', category: 'user', state: 'pending' }])
  // Reopen: the old list must be dropped before the fresh read lands.
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), [], 'no stale rows during the read')
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['two'])
})

test('a click outside closes the panel and hands focus back to the strip', async () => {
  const { client, render, fireDocument, focused } = loadWithHooks({ trackRefs: true })
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  assert.ok(findSkillMute(mount.tree), 'the panel is open')
  const before = focused.length
  fireDocument('mousedown', { target: {} })
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'an outside click closes it')
  assert.ok(focused.length > before, 'focus goes back to the strip')
  assert.notEqual(focused[focused.length - 1].props['data-adgc-stats'], undefined, 'the focused node is the strip')
})

test('the strip detail numbers come back as the panel subtitle', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords({ statsDetail: '折叠省 {fold} · 削瘦省 {slim} · 裁 {segments} 段（有损 {lossy}）' })
  const record = { folds: 1, foldSaved: 12000, slims: 2, slimSaved: 400, segments: 3, lossy: 1 }
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: record } }),
    plan: async () => planOf([]), mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  const expected = client.statsLine(record, t).title
  assert.ok(expected && expected.length > 0)
  assert.ok(renderToText(findSkillMute(mount.tree)).join('').includes(expected), 'the hover detail is rendered as the subtitle')
})

test('an unavailable ledger says so, and never claims the switch is off or the session is empty', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([], { unknown: true, enabled: false }),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) }); await flush()
  const text = renderToText(findSkillMute(mount.tree)).join('')
  assert.match(text, new RegExp(t('skillMuteUnknown')), 'the neutral line is shown')
  assert.doesNotMatch(text, new RegExp(t('skillMuteOff')), 'it does not claim the switch is off')
  assert.doesNotMatch(text, new RegExp(t('skillMuteEmpty')), 'it does not claim nothing was folded')
})

test('apply wires the skill-mute remote so read, write, clear, drop and undrop unwrap {ok,value} and send the wire args', async () => {
  const client = loadClient()
  const { ctx, registered } = fakeContext()
  ctx.remote = { $mount: async () => () => {} }
  const plan = planOf([{ name: 'grill-me', category: 'user', state: 'pending' }])
  const calls = []
  const remote = {
    plan: async (sessionId) => { calls.push(['plan', sessionId]); return { ok: true, value: plan } },
    mute: async (sessionId, name, muted) => { calls.push(['mute', sessionId, name, muted]); return { ok: true, value: plan } },
    clear: async (sessionId) => { calls.push(['clear', sessionId]); return { ok: true, value: plan } },
    drop: async (sessionId, name) => { calls.push(['drop', sessionId, name]); return { ok: true, value: plan } },
    undrop: async (sessionId, name, wasMuted) => { calls.push(['undrop', sessionId, name, wasMuted]); return { ok: true, value: plan } },
  }
  ctx.inject = (deps, cb) => {
    const scope = { remote: {} }
    for (const dep of deps) {
      const ns = String(dep).split('.')[1]
      scope.remote[ns] = ns === 'adgcSkillMute' ? remote : {}
    }
    const cleanup = typeof cb === 'function' ? cb(scope) : undefined
    return { dispose: () => { if (typeof cleanup === 'function') cleanup() } }
  }
  client.apply(ctx)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const seat = registered.find((entry) => entry.meta.name === 'conversation.composer.dock' && entry.meta.id === 'adgc-stats')
  assert.ok(seat, 'the stats seat registered')
  const wired = seat.meta.inject()
  assert.deepEqual(await wired.plan('sess-9'), plan, 'plan unwraps {ok, value}')
  assert.deepEqual(await wired.mute('sess-9', 'grill-me', true), plan, 'mute unwraps {ok, value}')
  assert.deepEqual(await wired.clear('sess-9'), plan, 'clear unwraps {ok, value}')
  assert.deepEqual(await wired.drop('sess-9', 'grill-me'), plan, 'drop unwraps {ok, value}')
  assert.deepEqual(await wired.undrop('sess-9', 'grill-me', true), plan, 'undrop unwraps {ok, value}')
  assert.deepEqual(calls, [
    ['plan', 'sess-9'],
    ['mute', 'sess-9', 'grill-me', true],
    ['clear', 'sess-9'],
    ['drop', 'sess-9', 'grill-me'],
    ['undrop', 'sess-9', 'grill-me', true],
  ], 'the wire args are sessionId / name / muted and sessionId / name / wasMuted')
  // A failed envelope is no plan, never a guess.
  remote.plan = async () => ({ ok: false, error: { message: 'nope' } })
  assert.equal(await wired.plan('sess-9'), null)
  remote.drop = async () => ({ ok: false, error: { message: 'nope' } })
  assert.equal(await wired.drop('sess-9', 'grill-me'), null, 'a failed drop envelope answers null')
  // The descriptor names the very wire parameters the browser fills.
  const setDescriptor = client.REMOTE_CONTRIBUTION.descriptors.find((d) => d.method === 'mute' && d.service === 'adgcSkillMute')
  assert.equal(setDescriptor.parameters.map((p) => p.wire).join(','), 'sessionId,name,muted')
  const dropDescriptor = client.REMOTE_CONTRIBUTION.descriptors.find((d) => d.method === 'drop' && d.service === 'adgcSkillMute')
  assert.equal(dropDescriptor.parameters.map((p) => p.wire).join(','), 'sessionId,name')
  const undropDescriptor = client.REMOTE_CONTRIBUTION.descriptors.find((d) => d.method === 'undrop' && d.service === 'adgcSkillMute')
  assert.equal(undropDescriptor.parameters.map((p) => p.wire).join(','), 'sessionId,name,wasMuted')
})

/** The × button at the end of one skill row, by the skill's display name. */
function findDropButton(node, name) {
  return collectElements(node).find((el) => el.type === 'button' && el.props && el.props['data-adgc-skill-drop'] === name) || null
}

/** The row container div that directly wraps this skill's checkbox (and ×). */
function findSkillRowDiv(node, name) {
  return collectElements(node).find((el) => el.type === 'div' && el.props && typeof el.props.onClick === 'function'
    && (el.children || []).some((child) => child && child.type === 'input' && child.props && child.props['aria-label'] === name)) || null
}

function findUndoButton(node, t) {
  return collectElements(node).find((el) => el.type === 'button' && renderToText(el).join('') === t('skillMuteUndo')) || null
}

/** Fire a click on target and bubble it to its row div only when not stopped. */
function bubbleClick(target, rowDiv) {
  let prevented = false
  const event = {
    target,
    stopped: false,
    stopPropagation() { this.stopped = true },
    preventDefault() { prevented = true },
  }
  target.props.onClick(event)
  if (!event.stopped && rowDiv) rowDiv.props.onClick(event)
  return { stopped: event.stopped, prevented }
}

test('clicking a row × calls drop without toggling mute and repaints from the answer; a null drop keeps rows and warns', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const dropCalls = []
  const muteCalls = []
  let dropAnswer = planOf([{ name: 'beta', category: 'model', state: 'blocked' }], { muted: 1 })
  const initial = planOf([
    { name: 'alpha', category: 'user', state: 'pending' },
    { name: 'beta', category: 'model', state: 'blocked' },
  ])
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => initial,
    mute: async (sessionId, name, muted) => { muteCalls.push([sessionId, name, muted]); return null },
    clear: async () => null,
    drop: async (sessionId, name) => { dropCalls.push([sessionId, name]); return dropAnswer },
    undrop: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()

  let panel = findSkillMute(mount.tree)
  const btn = findDropButton(panel, 'alpha')
  assert.ok(btn, 'each row ends with a × button')
  assert.equal(btn.type, 'button')
  assert.equal(btn.props.title, t('skillMuteDrop').replace('{name}', 'alpha'))
  assert.equal(btn.props['aria-label'], btn.props.title)

  // Clicking × bubbles nowhere near the row toggle and does not flip mute.
  const rowDiv = findSkillRowDiv(panel, 'alpha')
  assert.ok(rowDiv, 'the row container is clickable')
  const bubble = bubbleClick(btn, rowDiv)
  await flush()
  assert.equal(bubble.stopped, true, '× stops propagation so the row checkbox cannot toggle')
  assert.equal(bubble.prevented, true)
  assert.deepEqual(dropCalls, [['sess-1', 'alpha']], 'drop gets the session id and skill name')
  assert.deepEqual(muteCalls, [], 'clicking × never toggles mute')

  // Repaint comes strictly from the returned plan, plus a lightweight undo line.
  panel = findSkillMute(mount.tree)
  assert.deepEqual(rowNames(panel), ['beta'], 'dropped row leaves the painted list')
  const text = renderToText(panel).join('')
  assert.ok(text.includes('已移除 alpha'), 'footer names the removed skill: ' + text)
  assert.ok(findUndoButton(panel, t), 'undo action is offered')

  // Checkbox click stops propagation too, and clicking row text still toggles mute.
  const box = findInput(panel, 'beta')
  const boxBubble = bubbleClick(box, findSkillRowDiv(panel, 'beta'))
  await flush()
  assert.equal(boxBubble.stopped, true, 'checkbox stops click propagation so it does not double-toggle')
  assert.equal(muteCalls.length, 0, 'checkbox onClick itself only stops bubbling; onChange does the mute')
  findSkillRowDiv(findSkillMute(mount.tree), 'beta').props.onClick({ target: { tagName: 'SPAN' } })
  await flush()
  assert.deepEqual(muteCalls, [['sess-1', 'beta', false]], 'clicking elsewhere on a blocked row still unmutes it')

  // A failed drop leaves the painted list untouched and says the write did not land.
  dropAnswer = null
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'beta'), findSkillRowDiv(findSkillMute(mount.tree), 'beta'))
  await flush()
  panel = findSkillMute(mount.tree)
  assert.deepEqual(rowNames(panel), ['beta'], 'a null drop keeps the old row')
  assert.match(renderToText(panel).join(''), new RegExp(t('skillMuteWriteFailed')), 'a failed drop reports write failure')
  assert.deepEqual(muteCalls.length, 1, 'the failed drop still never toggled mute')
})

test('undo calls undrop with the pre-drop mute state and repaints; a failed undo keeps the offer and warns', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const undoCalls = []
  let dropAnswer = null
  let undoAnswer = null
  const base = planOf([
    { name: 'alpha', category: 'user', state: 'pending' },
    { name: 'beta', category: 'user', state: 'blocked' },
  ])
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => base,
    mute: async () => null,
    clear: async () => null,
    drop: async () => dropAnswer,
    undrop: async (sessionId, name, wasMuted) => { undoCalls.push([sessionId, name, wasMuted]); return undoAnswer },
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  strip.props.onClick({ target: strip })
  await flush()

  // Drop a previously BLOCKED row: undo must remember wasMuted=true.
  dropAnswer = planOf([{ name: 'alpha', category: 'user', state: 'pending' }], { muted: 0 })
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'beta'), findSkillRowDiv(findSkillMute(mount.tree), 'beta'))
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['alpha'])

  // Failed undo: keep the offer (server still holds the drop) and say write failed.
  undoAnswer = null
  findUndoButton(findSkillMute(mount.tree), t).props.onClick()
  await flush()
  assert.deepEqual(undoCalls[0], ['sess-1', 'beta', true], 'undo passes wasMuted=true for the formerly blocked row')
  assert.ok(findUndoButton(findSkillMute(mount.tree), t), 'failed undo keeps the undo button available')
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteWriteFailed')), 'failed undo warns')
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['alpha'], 'failed undo does not fake a restored row')

  // Landed undo repaints from the answer and spends the offer.
  undoAnswer = base
  findUndoButton(findSkillMute(mount.tree), t).props.onClick()
  await flush()
  assert.deepEqual(undoCalls[1], ['sess-1', 'beta', true])
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['alpha', 'beta'])
  assert.equal(findInput(findSkillMute(mount.tree), 'beta').props.checked, false, 'restored blocked row stays unchecked')
  assert.equal(findUndoButton(findSkillMute(mount.tree), t), null, 'a landed undo spends the one undo offer')
  assert.doesNotMatch(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteWriteFailed')), 'landed undo clears warning')

  // A newer drop replaces the older offer, and dropping an UNMUTED row undoes with wasMuted=false.
  dropAnswer = planOf([{ name: 'beta', category: 'user', state: 'blocked' }], { muted: 1 })
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'alpha'), findSkillRowDiv(findSkillMute(mount.tree), 'alpha'))
  await flush()
  assert.ok(renderToText(findSkillMute(mount.tree)).join('').includes('已移除 alpha'))
  dropAnswer = planOf([])
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'beta'), findSkillRowDiv(findSkillMute(mount.tree), 'beta'))
  await flush()
  assert.ok(renderToText(findSkillMute(mount.tree)).join('').includes('已移除 beta'), 'only the most recent drop is named')
  undoAnswer = base
  findUndoButton(findSkillMute(mount.tree), t).props.onClick()
  await flush()
  assert.deepEqual(undoCalls[2], ['sess-1', 'beta', true])

  dropAnswer = planOf([{ name: 'beta', category: 'user', state: 'blocked' }], { muted: 1 })
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'alpha'), findSkillRowDiv(findSkillMute(mount.tree), 'alpha'))
  await flush()
  undoAnswer = planOf([{ name: 'alpha', category: 'user', state: 'pending' }, { name: 'beta', category: 'user', state: 'blocked' }], { muted: 1 })
  findUndoButton(findSkillMute(mount.tree), t).props.onClick()
  await flush()
  assert.deepEqual(undoCalls[3], ['sess-1', 'alpha', false], 'undo passes wasMuted=false for a row that was not muted')
})

test('an older out-of-order drop answer never overwrites a newer drop plan or its undo offer', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const pending = new Map()
  const initial = planOf([
    { name: 'alpha', category: 'user', state: 'pending' },
    { name: 'beta', category: 'model', state: 'pending' },
  ])
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => initial,
    mute: async () => null,
    clear: async () => null,
    drop: (sessionId, name) => new Promise((resolve) => { pending.set(name, resolve) }),
    undrop: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()

  // Click alpha's x then beta's x before either answer arrives.
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'alpha'), findSkillRowDiv(findSkillMute(mount.tree), 'alpha'))
  await flush()
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'beta'), findSkillRowDiv(findSkillMute(mount.tree), 'beta'))
  await flush()

  // Server settled beta's drop second; its answer (alpha left, undo beta) lands first.
  pending.get('beta')(planOf([{ name: 'alpha', category: 'user', state: 'pending' }]))
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['alpha'])
  assert.ok(renderToText(findSkillMute(mount.tree)).join('').includes('已移除 beta'))
  assert.ok(findUndoButton(findSkillMute(mount.tree), t))

  // Then alpha's older in-flight answer arrives (stale snapshot saying only beta was dropped).
  // It must be discarded, never painted over beta's newer result.
  pending.get('alpha')(planOf([{ name: 'beta', category: 'model', state: 'pending' }]))
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['alpha'], 'stale drop answer must not overwrite the newer ledger')
  const text = renderToText(findSkillMute(mount.tree)).join('')
  assert.ok(text.includes('已移除 beta'), 'undo offer still names beta: ' + text)
  assert.ok(!text.includes('已移除 alpha'), 'stale undo offer never replaces newer one')
  assert.ok(findUndoButton(findSkillMute(mount.tree), t))
});

test('an undo whose session is unreachable (unknown) keeps the old list and the undo offer', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const initial = planOf([{ name: 'alpha', category: 'user', state: 'pending' }])
  let dropAnswer = planOf([])
  let undoAnswer = Object.assign(planOf([]), { unknown: true })
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => initial,
    mute: async () => null,
    clear: async () => null,
    drop: async () => dropAnswer,
    undrop: async () => undoAnswer,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'alpha'), findSkillRowDiv(findSkillMute(mount.tree), 'alpha'))
  await flush()
  assert.ok(findUndoButton(findSkillMute(mount.tree), t))

  findUndoButton(findSkillMute(mount.tree), t).props.onClick()
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), [], 'unknown undo does not fake a restored row')
  assert.ok(findUndoButton(findSkillMute(mount.tree), t), 'unknown undo keeps the offer for a retry')
  assert.match(renderToText(findSkillMute(mount.tree)).join(''), new RegExp(t('skillMuteWriteFailed')))
});

test('a long skill name ellipsizes in its own shrinking slot while source, state and × stay unshrunk inside the panel', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const longName = 'principle-redesign-from-first-principles'
  const rows = [
    { name: longName, category: 'user', state: 'blocked' },
    { name: 'correct', category: 'user', state: 'pending' },
  ]
  const props = {
    t, sessionId: 'sess-1', useSession: () => false,
    latest: async () => ({ sessions: { 'sess-1': { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf(rows),
    mute: async () => null,
    clear: async () => null,
    drop: async () => null,
    undrop: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  findStats(mount.tree).props.onClick({ target: findStats(mount.tree) })
  await flush()
  const panel = findSkillMute(mount.tree)

  for (const row of rows) {
    const rowDiv = findSkillRowDiv(panel, row.name)
    assert.ok(rowDiv, 'row exists for ' + row.name)
    const spans = rowDiv.children.filter((el) => el && el.type === 'span')
    const nameSpan = spans.find((el) => renderToText(el).join('') === row.name)
    const srcSpan = spans.find((el) => el !== nameSpan && el.props.style.fontSize === '10px' && el.props.style.marginLeft !== 'auto')
    const stateSpan = spans.find((el) => el.props.style.marginLeft === 'auto')
    const dropBtn = rowDiv.children.find((el) => el && el.type === 'button' && el.props['data-adgc-skill-drop'] === row.name)
    assert.ok(nameSpan && srcSpan && stateSpan && dropBtn, 'name, source, state and × all render inside the row')

    // Name is the only column allowed to shrink: minWidth 0 lets flex shrink below
    // content width, and ellipsis + nowrap truncate instead of overflowing.
    assert.equal(nameSpan.props.style.flex, '0 1 auto')
    assert.equal(nameSpan.props.style.minWidth, 0)
    assert.equal(nameSpan.props.style.overflow, 'hidden')
    assert.equal(nameSpan.props.style.textOverflow, 'ellipsis')
    assert.equal(nameSpan.props.style.whiteSpace, 'nowrap')
    assert.equal(nameSpan.props.title, row.name, 'hover tooltip still gives the full name when ellipsized')

    // Source, state and × never shrink or wrap, so they stay inside the right edge.
    for (const fixed of [srcSpan, stateSpan, dropBtn]) assert.equal(fixed.props.style.flex, 'none')
    assert.equal(srcSpan.props.style.whiteSpace, 'nowrap')
    assert.equal(stateSpan.props.style.whiteSpace, 'nowrap')
  }
});

test('restore all calls only clear, and the undo offer clears on close or session change', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const calls = { mute: [], clear: [], drop: [], undrop: [] }
  const rows = [
    { name: 'alpha', category: 'user', state: 'pending' },
    { name: 'beta', category: 'user', state: 'blocked' },
  ]
  let current = planOf(rows, { session: 'a' })
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 }, b: { folds: 1, foldSaved: 500 } } }),
    plan: async (id) => planOf(current.rows, { session: id, muted: current.rows.filter((r) => r.state === 'blocked').length }),
    mute: async (id, name, on) => { calls.mute.push([id, name, on]); return current },
    clear: async (id) => { calls.clear.push(id); current = planOf(current.rows.map((r) => (r.state === 'blocked' ? Object.assign({}, r, { state: 'pending' }) : r)), { session: id, muted: 0 }); return current },
    drop: async (id, name) => { calls.drop.push([id, name]); current = planOf(current.rows.filter((r) => r.name !== name), { session: id }); return current },
    undrop: async (id, name) => { calls.undrop.push([id, name]); current = planOf(rows, { session: id }); return current },
  }
  const mount = render(client.SessionStatsDock, props)
  const open = () => { const strip = findStats(mount.tree); strip.props.onClick({ target: strip }) }
  await flush()
  open()
  await flush()

  // Drop alpha, then hit Restore all: clear only unmutes; alpha must NOT come back and undrop is never called.
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'alpha'), findSkillRowDiv(findSkillMute(mount.tree), 'alpha'))
  await flush()
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['beta'])
  const resetBtn = collectElements(findSkillMute(mount.tree)).find((el) => el.type === 'button' && renderToText(el).join('') === t('skillMuteReset'))
  assert.ok(resetBtn, 'restore-all button present')
  resetBtn.props.onClick()
  await flush()
  assert.deepEqual(calls.clear, ['a'])
  assert.equal(calls.undrop.length, 0, 'restore all never calls undrop')
  assert.deepEqual(rowNames(findSkillMute(mount.tree)), ['beta'], 'restore all does not resurrect a dropped row')

  // Closing the panel spends the lightweight undo offer.
  open()
  await flush()
  assert.equal(findSkillMute(mount.tree), null, 'panel closed')
  open()
  await flush()
  assert.equal(findUndoButton(findSkillMute(mount.tree), t), null, 'undo offer is gone after closing and reopening')

  // Dropping in session a, then switching to session b, clears the offer too.
  bubbleClick(findDropButton(findSkillMute(mount.tree), 'beta'), findSkillRowDiv(findSkillMute(mount.tree), 'beta'))
  await flush()
  assert.ok(findUndoButton(findSkillMute(mount.tree), t), 'drop in session a offers undo')
  mount.props.sessionId = 'b'
  mount.rerender()
  await flush()
  assert.equal(findUndoButton(findSkillMute(mount.tree), t), null, 'switching session clears the previous session undo offer')
})

test('the panel leaves the composer for document.body: no containment box can trap it or stretch the page', async () => {
  const { client, render, document: doc } = loadWithHooks({ portal: true })
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  assert.equal(collectElements(strip).some((el) => el.props && el.props['data-adgc-skill-mute'] !== undefined), false, 'closed: no dialog under the strip')
  strip.props.onClick({ target: strip }); await flush()
  const openStrip = findStats(mount.tree)
  const dialog = findSkillMute(mount.tree)
  assert.ok(dialog, 'the panel opened')
  assert.equal(collectElements(openStrip).includes(dialog), false, 'the dialog is not inside the role=button strip')
  const portal = mount.tree.children[1]
  assert.equal(portal.type, 'portal', 'the panel is a portal')
  assert.equal(portal.props.container, doc.body, 'and its container is document.body, not the composer box')
  assert.equal(portal.children[0], dialog)
})

test('with no DOM the panel is still a sibling of the strip, never its child', async () => {
  const { client, render } = loadWithHooks()
  const t = skillMuteWords()
  const props = {
    t, sessionId: 'a', useSession: () => false,
    latest: async () => ({ sessions: { a: { folds: 1, foldSaved: 1000 } } }),
    plan: async () => planOf([{ name: 'grill-me', category: 'user', state: 'pending' }]),
    mute: async () => null, clear: async () => null,
  }
  const mount = render(client.SessionStatsDock, props)
  await flush()
  const strip = findStats(mount.tree)
  assert.equal(collectElements(strip).some((el) => el.props && el.props['data-adgc-skill-mute'] !== undefined), false, 'closed: no dialog under the strip')
  strip.props.onClick({ target: strip }); await flush()
  const openStrip = findStats(mount.tree)
  const dialog = findSkillMute(mount.tree)
  assert.ok(dialog, 'the panel opened')
  assert.equal(collectElements(openStrip).includes(dialog), false, 'the dialog is not inside the role=button strip')
  assert.equal(mount.tree.children.length, 2, 'strip and panel are siblings under one wrapper')
  assert.equal(mount.tree.children[0], openStrip)
  assert.equal(mount.tree.children[1], dialog)
})
