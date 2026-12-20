import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectSkillCatalog, scanFilesystemSkills, mergeSkillCatalog } from '../lib/skills-service.mjs'

test('the catalog keeps the global (user/bundled) layer even when the project scan fails', async () => {
  const calls = []
  const registry = { async snapshot(options) { calls.push(options); if (options && options.cwd) throw new Error('project scan blew up'); return { complete: true, skills: [{ name: 'bro', description: 'x', source: 'user-dsh', invocation: { modelInvocable: false, userInvocable: true } }, { name: 'tdd', description: 'y', source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } }] } } }
  const out = await collectSkillCatalog(registry, 'D:/work')
  assert.equal(out.available, true)
  assert.deepEqual(out.skills.map((s) => s.name).sort(), ['bro', 'tdd'])
  assert.equal(out.skills.find((s) => s.name === 'bro').userInvocable, true, 'a user-only skill is kept')
  assert.equal(calls.length, 2, 'a base (no cwd) call and a project call were both made')
  assert.equal(calls[0], undefined, 'the base snapshot carries no cwd')
})

test('project skills are merged with the global layer, de-duplicated by name', async () => {
  const registry = { async snapshot(options) { if (options && options.cwd) return { complete: true, skills: [{ name: 'codebase-design', description: 'p', source: 'project-dsh', invocation: {} }, { name: 'tdd', description: 'proj tdd', source: 'project-dsh', invocation: {} }] }; return { complete: true, skills: [{ name: 'tdd', description: 'user tdd', source: 'user-dsh', invocation: {} }, { name: 'bro', source: 'user-dsh', invocation: {} }] } } }
  const out = await collectSkillCatalog(registry, 'D:/work')
  assert.deepEqual(out.skills.map((s) => s.name).sort(), ['bro', 'codebase-design', 'tdd'])
  assert.equal(out.skills.find((s) => s.name === 'tdd').source, 'user-dsh', 'the global entry wins a duplicate')
})

test('no registry or no snapshot() reads as unavailable, not empty', async () => {
  assert.equal((await collectSkillCatalog(undefined, 'D:/w')).available, false)
  assert.equal((await collectSkillCatalog({}, 'D:/w')).available, false)
})

test('an incomplete snapshot is reported incomplete', async () => {
  const registry = { async snapshot() { return { complete: false, skills: [{ name: 'a', invocation: {} }] } } }
  const out = await collectSkillCatalog(registry)
  assert.equal(out.available, true)
  assert.equal(out.complete, false)
})
test('scanFilesystemSkills reads name/description from SKILL.md and skips dot-dirs and non-skill dirs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adgc-skills-'))
  try {
    await mkdir(join(root, 'bro')); await writeFile(join(root, 'bro', 'SKILL.md'), '---\nname: bro\ndescription: Restate plainly\n---\nbody')
    await mkdir(join(root, 'unslop')); await writeFile(join(root, 'unslop', 'SKILL.md'), '---\nname: unslop\ndescription: "Cut AI tells"\n---\nbody')
    await mkdir(join(root, '.system')); await mkdir(join(root, '.system', 'hidden')); await writeFile(join(root, '.system', 'hidden', 'SKILL.md'), '---\nname: hidden\n---\n')
    await mkdir(join(root, 'nofile'))
    await mkdir(join(root, 'namedir')); await writeFile(join(root, 'namedir', 'SKILL.md'), 'no frontmatter here')
    const got = await scanFilesystemSkills([{ dir: root, source: 'user-dsh' }])
    assert.deepEqual(got.map((s) => s.name).sort(), ['bro', 'namedir', 'unslop'])
    assert.equal(got.find((s) => s.name === 'bro').description, 'Restate plainly')
    assert.equal(got.find((s) => s.name === 'unslop').description, 'Cut AI tells')
    assert.equal(got.find((s) => s.name === 'bro').source, 'user-dsh')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('mergeSkillCatalog keeps registry entries and fills gaps from the filesystem scan', () => {
  const base = { skills: [{ name: 'tdd', description: 'registry tdd', source: 'bundled' }], complete: true, available: true }
  const merged = mergeSkillCatalog(base, [{ name: 'bro', description: 'fs bro', source: 'user-dsh' }, { name: 'tdd', description: 'fs tdd', source: 'user-dsh' }])
  assert.deepEqual(merged.skills.map((s) => s.name).sort(), ['bro', 'tdd'])
  assert.equal(merged.skills.find((s) => s.name === 'tdd').description, 'registry tdd')
  assert.equal(merged.available, true)
  assert.equal(merged.fromFs, 1)
  const scanOnly = mergeSkillCatalog({ skills: [], complete: false, available: false }, [{ name: 'bro', source: 'user-dsh' }])
  assert.equal(scanOnly.available, true)
  assert.deepEqual(scanOnly.skills.map((s) => s.name), ['bro'])
})
test('scanFilesystemSkills handles CRLF frontmatter (the last field is not lost)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'adgc-crlf-'))
  try {
    await mkdir(join(root, 'crlf'))
    await writeFile(join(root, 'crlf', 'SKILL.md'), '---\r\nname: crlf\r\ndescription: has crlf\r\n---\r\nbody')
    const got = await scanFilesystemSkills([{ dir: root, source: 'user-dsh' }])
    assert.equal(got[0].name, 'crlf')
    assert.equal(got[0].description, 'has crlf')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

