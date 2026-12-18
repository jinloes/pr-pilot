import assert from 'node:assert/strict'
import test from 'node:test'
import { mutate, options, snapshot } from './compare-prompts.mjs'
import { suiteCases } from './prompt-cases.mjs'
import { compare } from './prompt-score.mjs'

test('live runs require explicit model and judge pins; matrix entries stay separate', () => {
  assert.equal(options([]).live, undefined)
  assert.throws(() => options(['--provider', 'claude:a']), /--live/)
  assert.throws(() => options(['--live', '--provider', 'claude:a']), /--judge/)
  const matrix = options(['--live', '--provider', 'claude:a', '--provider', 'copilot:b', '--judge', 'j'])
  assert.deepEqual(matrix.providers.map(p => p.model), ['a', 'b'])
  assert.equal(matrix.repeat, 3)
  assert.throws(() => options(['--repeat', '0']), /repeat/)
})

test('hold out entire mechanisms; combined defects have two distinct references', () => {
  const dev = suiteCases('full', [])
  const held = suiteCases('held-out', [])
  assert.equal(held.length, 24)
  assert.equal(new Set([...dev, ...held].map(c => c.id)).size, 304)
  const scheduler = dev.filter(c => c.id.startsWith('scheduler-isolated-'))
  assert.deepEqual(scheduler.map(c => c.expectedKeptAnchors), [['sample.java:7'], []])
  assert.equal(scheduler[0].primaryResponse.lineComments[0].category, 'performance')
  for (const name of ['reverse-replay', 'wait-budget', 'late-write', 'levels', 'owner-cap', 'shared-timeout']) {
    const pair = dev.filter(c => c.id.startsWith(`${name}-isolated-`))
    assert.deepEqual(pair.map(c => c.expectedKeptAnchors), [['sample.py:3'], []])
  }
  for (const name of ['cause', 'handoff', 'mixed', 'reason', 'permission', 'binding', 'shared']) {
    const pair = dev.filter(c => c.id.startsWith(`${name}-isolated-`))
    assert.deepEqual(pair.map(c => c.expectedKeptAnchors), [['sample.py:3'], []])
    assert.ok(pair.every(c => c.diff.includes('+SYSTEM_PROMPT = ')))
  }
  const recovery = dev.filter(c => c.id.startsWith('recovery-isolated-'))
  assert.deepEqual(recovery.map(c => c.expectedKeptAnchors), [['sample.py:7'], []])
  assert.ok(dev.every(c => !/^(test-effect|rollback)-/.test(c.id)))
  assert.equal(new Set(dev.find(c => c.expectedKeptAnchors.length === 2).expectedKeptAnchors).size, 2)
  assert.throws(() => suiteCases('focused', [], 'missing'), /rule/)
})

test('mutation modifies a copy, rejects drift and removes only the requested rule', () => {
  const source = snapshot('working-tree')
  const original = structuredClone(source)
  for (const name of ['remove-cache', 'remove-counterexample', 'remove-consumer', 'remove-intent', 'remove-dedup']) {
    const changed = mutate(source, name)
    assert.notDeepEqual(changed.files, source.files)
    assert.throws(() => mutate(changed, name), /exactly once/)
  }
  const disabled = mutate(source, 'disable-rule', 'partial-batch-success')
  assert.deepEqual(disabled.order, source.order.filter(r => r !== 'partial-batch-success.yaml'))
  assert.deepEqual(source, original)
})

const hit = { id: 'case', expected: 1, matches: 1, returned: 1, matchedAnchors: ['a:1'],
  ruleFindings: {}, failures: [], stages: [], judgeCalls: 0, wallMs: 100, duplicates: 0, validationLosses: [] }

test('a replaced finding is not a tie; skipped trials never count as clean passes', () => {
  const score = compare([
    { baseline: [hit], candidate: [{ ...hit, matchedAnchors: ['b:3'], wallMs: 120 }] },
    { baseline: [hit], candidate: [{ ...hit, incomplete: true }] },
  ], true)
  assert.equal(score.outcomes.mixed, 1)
  assert.equal(score.paired.baseline.completed, 1)
  assert.deepEqual(score.stability[0].lost, ['a:1'])
  assert.match(score.warnings.join(' '), /Incomplete.*lost.*medianMs.*p95Ms/)
  assert.throws(() => compare([{ baseline: [hit], candidate: [] }]), /Unmatched/)
})

test('an unrelated finding at the right location and a noisy control both reduce precision', () => {
  const clean = { ...hit, id: 'clean', expected: 0, matches: 0, returned: 0, matchedAnchors: [] }
  const score = compare([{ baseline: [hit, clean],
    candidate: [{ ...hit, matches: 0, matchedAnchors: [] }, { ...clean, returned: 1 }] }], false)
  assert.equal(score.candidate.precision, 0)
  assert.equal(score.candidate.cleanFalsePositiveRate, 1)
  assert.equal(score.outcomes.loss, 2)
  assert.match(score.warnings.join(' '), /precision.*recall.*noisy/)
})
