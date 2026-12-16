import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { mutate, options, snapshot } from './compare-prompts.mjs'
import { contractCases, grade, markers } from './prompt-contract-cases.mjs'
import { assess, contractSummary, runContracts, validateBuilders, validateCases } from './prompt-contracts.mjs'

const examples = contractCases()
const example = id => examples.find(c => c.input.id === id)
const live = ['--suite', 'contracts', '--live', '--provider', 'copilot:model-1']

test('the inventory detects new builders, missing families and broken controls', () => {
  const { files } = snapshot('working-tree')
  validateBuilders(files)
  assert.throws(() => validateBuilders({ ...files, 'New.java': 'static String newPrompt()' }), /Unmapped.*New.newPrompt/)
  assert.throws(() => validateBuilders({ ...files, 'extra.ts': 'export function buildNewPrompt()' }), /Unmapped.*buildNewPrompt/)
  validateCases(examples)
  assert.throws(() => validateCases(examples.slice(1).concat(examples[1])), /Invalid contract case/)
  assert.throws(() => validateCases(examples.filter(c => c.input.family !== 'chat')), /Missing contract family: chat/)
  const first = examples[0]
  assert.throws(() => validateCases([{ ...first, rejected: first.expected }]), /Negative control survived/)
  assert.throws(() => validateCases([{ ...first, expected: { ...first.expected, summary: '' } }]), /Invalid positive control/)
})

test('card scoring requires raw JSON, the requested action and a usable, safe patch', () => {
  const verify = example('verify-defect')
  const json = JSON.stringify(verify.expected)
  for (const raw of ['{', `Answer: ${json}`, `\`\`\`json\n${json}\n\`\`\``]) {
    assert.equal(grade(verify, raw), 'not raw JSON')
  }
  assert.match(grade(verify, JSON.stringify({ ...verify.expected, action: 'delete' })), /action/)
  assert.match(grade(verify, JSON.stringify({ ...verify.expected, evidence: [1] })), /schema/)
  const fix = example('fix-repair')
  assert.match(grade(fix, JSON.stringify({ ...fix.expected, examplePatch: 'return cents * quantity' })), /fenced/)
  assert.match(grade(fix, JSON.stringify(fix.rejected)), /multiplication/)
  assert.match(grade(example('fix-missing'), JSON.stringify(fix.expected)), /without context/)
  assert.match(grade(example('chat-partial'), 'The scan is incomplete but exactly three files changed.'), /coverage/)
})

test('correct location alone cannot rescue a bad review or diagnostic', () => {
  const c = example('critique-valid-edit')
  const edit = fields => grade(c, JSON.stringify({ ...c.expected, lineComments: [{ ...c.expected.lineComments[0], ...fields }] }))
  assert.match(edit({ line: 2 }), /anchor/)
  assert.match(edit({ suggestedChange: '    return cents - quantity' }), /retention/)
  assert.match(edit({ suggestedChange: ['not a string'] }), /invalid replacement/)
  assert.match(edit({ confidence: 'low' }), /invalid finding/)
  assert.match(grade(c, JSON.stringify({ ...c.expected, verdict: 'APPROVE' })), /verdict/)
  assert.match(grade(c, JSON.stringify({ ...c.expected, droppedFindings: [] })), /leakage/)
  const drop = example('diagnostic-fixed')
  for (const fields of [{ line: 4 }, { reason: 'It looks fine.' }, { reason: '' }]) {
    const bad = { ...drop.expected, droppedFindings: [{ ...drop.expected.droppedFindings[0], ...fields }] }
    assert.match(grade(drop, JSON.stringify(bad)), /drop reasons/)
  }
})

test('contract mutations target one family, leave the source intact and fail on drift', () => {
  const source = snapshot('working-tree')
  const original = structuredClone(source)
  for (const name of ['remove-chat-format', 'remove-json-only', 'remove-index-anchor', 'remove-zero-drops',
    'remove-scan-limit', 'remove-edit-check']) {
    const args = ['--suite', 'contracts', '--mutation', name]
    assert.ok(options(args).family)
    assert.throws(() => options([...args, '--family', 'primary']), /Mutation requires/)
    const changed = mutate(source, name)
    assert.equal(Object.keys(source.files).filter(f => changed.files[f] !== source.files[f]).length, 1)
    assert.throws(() => mutate(changed, name), /target drift/)
  }
  assert.deepEqual(source, original)
})

test('live contracts reject implicit models, judge options and all CI execution before loading a snapshot', () => {
  assert.equal(options(live).repeat, 3)
  for (const alias of ['', ' ', 'auto', 'model:default', 'model-latest']) {
    assert.throws(() => options([...live, '--provider', `copilot:${alias}`]), /pinned/)
  }
  assert.throws(() => options([...live, '--judge', 'judge-1']), /deterministic scoring/)
  assert.throws(() => options(['--family', 'verify']), /--suite contracts/)
  const cli = path.join(import.meta.dirname, 'compare-prompts.mjs')
  const result = spawnSync(process.execPath, [cli, ...live, '--candidate', 'invalid:ref'],
    { encoding: 'utf8', env: { ...process.env, CI: 'true' } })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Live comparisons are local only/)
})

const supervisor = example('supervisor-known-gap')
const row = { id: supervisor.input.id, prompt: markers.supervisor.join(' '), elapsedMs: 10,
  response: JSON.stringify(supervisor.expected), error: null }

function simulate(t, args, reply) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-contract-test-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const snapshots = { baseline: { dir: 'a' }, candidate: { dir: 'b' } }
  return runContracts(options([...args, '--family', 'supervisor']), snapshots, (dir, file) => {
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.deepEqual(config.cases, [supervisor.input])
    return [{ ...row, ...reply(dir, config) }]
  }, temp)
}

test('offline assertions ignore replies, fail a degraded candidate and reject unmapped worker output', async t => {
  assert.throws(() => assess([supervisor], [], false), /corpus mismatch/)
  assert.throws(() => assess([supervisor], [{ ...row, id: 'unknown' }], true), /corpus mismatch/)
  const report = await simulate(t, ['--suite', 'contracts'], (dir, config) => {
    assert.equal(config.live, false)
    return dir === 'a' ? { response: null } : { prompt: 'unrelated' }
  })
  assert.equal(report.exitCode, 1)
  assert.deepEqual(report.results[0].paired.lost, [row.id])
  assert.match(contractSummary(report), /missing: G007/)
})

test('paired live scores ignore wording changes, alternate order and exclude errors from both sides', async t => {
  const calls = []
  const report = await simulate(t, [...live, '--repeat', '2', '--provider', 'claude:model-2'], (dir, config) => {
    calls.push(`${config.model}:${dir}`)
    if (dir === 'a') return { prompt: 'previous wording' }
    if (config.model === 'model-2') return { error: 'IOException', response: null }
    return { response: JSON.stringify(supervisor.rejected) }
  })
  assert.deepEqual(calls, ['model-1', 'model-2'].flatMap(m => ['a', 'b', 'b', 'a'].map(d => `${m}:${d}`)))
  assert.equal(report.exitCode, 2)
  const [first, second] = report.results
  assert.equal(first.paired.baseline.assemblyPasses, 0)
  assert.equal(first.paired.baseline.passes, 2)
  assert.deepEqual(first.paired.lost, [row.id, row.id])
  assert.equal(second.paired.incomplete, 2)
  assert.equal(second.paired.completed, 0)
  assert.equal(second.paired.baseline.passes, 0)
  assert.equal(second.paired.baseline.medianMs, null)
  assert.doesNotMatch(JSON.stringify(report), /previous wording|G001|price\.py/)
  const advisory = await simulate(t, live, dir => dir === 'b' ? { response: 'wrong' } : {})
  assert.equal(advisory.exitCode, 0)
  assert.match(contractSummary(advisory), /Lost: supervisor-known-gap/)
})
