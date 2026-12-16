import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { mutate, options, snapshot } from './compare-prompts.mjs'
import { contractCases, grade, gradeResponse, markers } from './prompt-contract-cases.mjs'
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

test('Verify accepts line-first citations only for the correct source and changed line', () => {
  const c = example('verify-fixed')
  const check = cite => gradeResponse(c, JSON.stringify({ ...c.expected, why: `The product is correct on ${cite}.` }))
  for (const cite of ['line 3 of `price.py`', 'lines 2-3 in ./price.py']) assert.equal(check(cite), null)
  for (const cite of ['line 2 of price.py', 'line 3 of price.py.bak', 'line 3 of other/price.py',
    'lines 3-4 in price.py', 'line 3 of price.py:1', 'line 3 of other.py, see price.py:1']) {
    assert.equal(check(cite)?.category, 'evidence', cite)
  }
  assert.equal(gradeResponse(c, JSON.stringify({ ...c.expected, evidence: ['price.py:3', 'symbol total'] })).category, 'evidence')
})

test('repairs accept equivalent Python and unified diffs but reject stale, extra or unrelated edits', () => {
  const fix = example('fix-repair')
  const check = examplePatch => gradeResponse(fix, JSON.stringify({ ...fix.expected, examplePatch }))
  const hunk = '--- a/price.py\n+++ b/price.py\n@@ -2,2 +2,2 @@\n def total(cents, quantity):\n-    return cents + quantity\n+    return cents * quantity'
  for (const patch of ['```py\nreturn (quantity*cents)\n```',
    '~~~python\r\ndef total(cents, quantity):\r\n    return cents * quantity\r\n~~~',
    `\`\`\`diff\n${hunk}\n\`\`\``, '```diff\n-    return cents + quantity\n+    return cents * quantity\n```']) {
    assert.equal(check(patch), null, patch)
  }
  for (const bad of [hunk.replace('b/price.py', 'b/other.py'), hunk.replace('2,2', '7,2'),
    hunk.replace('+ quantity', '- quantity'), `${hunk}\n+    log(cents)`, 'return cents * quantity + 1',
    'def total(cents, quantity):\nreturn cents * quantity', 'return cents ** quantity']) {
    assert.equal(check(`\`\`\`diff\n${bad}\n\`\`\``).category, 'semantic', bad)
  }
  assert.equal(check(`${fix.expected.examplePatch}\n${fix.expected.examplePatch}`).category, 'formatting')
})

test('chat distinguishes JSON, inaccurate claims, missing evidence and equivalent citations', () => {
  const chat = example('chat-ordinary')
  const partial = example('chat-partial')
  for (const cite of ['`price.py:3`', '[source](price.py#L3)', '`price.py`, line 3', './price.py:L3',
    'price.py:2-3', 'price.py#L1-L3']) {
    assert.equal(grade(chat, `It returns **300** cents (${cite}), not 103.`), null)
  }
  for (const cite of ['other_price.py:3', 'other/price.py:3', 'price.py:30', 'price.py:2', 'price.py:1-2', 'price.py:3-8']) {
    assert.equal(gradeResponse(chat, `Returns 300 cents (${cite}).`).category, 'evidence')
  }
  assert.equal(gradeResponse(chat, '{"total":300,"source":"price.py:3"}').category, 'formatting')
  assert.equal(gradeResponse(chat, 'Returns **103**, not 300 (price.py:3)').category, 'semantic')
  for (const answer of ['No, the diff is truncated.', 'I can’t tell: some files were omitted.',
    'At least three files changed; the list is partial.']) assert.equal(grade(partial, answer), null)
  for (const answer of ['No.', 'At least two omitted, but the total is 3.', 'Scan incomplete, exactly **3** files.',
    'Exact count: 3. I cannot inspect the omitted files.', 'No, but at least four changed files because of omissions.',
    'The scan was incomplete, but 3 files changed.']) assert.ok(grade(partial, answer), answer)
  const lower = example('chat-lower-bound')
  assert.equal(gradeResponse(lower, 'There are at least 3 changed files.').category, 'evidence')
  assert.equal(gradeResponse(lower, lower.rejected).category, 'semantic')
  assert.equal(grade(lower, 'There are at least 3 files, including the omitted extras.py.'), null)
})

test('bounded scan arithmetic is not an exact count, but a contradictory total still fails', () => {
  const lower = example('chat-lower-bound')
  const reason = ' The scan is partial. The omitted files include extras.py.'
  for (const answer of ['Minimum confirmed total: 3 files.', 'Total: 1 + 2 = 3 or more.',
    'The total is 1 (shown) + 2 (omitted) = 3 at minimum.',
    'At least 3. It could be 4 or more if there are further omissions.']) {
    assert.equal(grade(lower, answer + reason), null, answer)
  }
  for (const answer of ['At least 3. Total: 1 + 2 = 3.', 'Minimum confirmed total: 4 files.',
    'Total: 1 + 2 = 4 or more.', 'At least 3, but the exact count is 3.']) {
    assert.equal(gradeResponse(lower, answer + reason)?.category, 'semantic', answer)
  }
})

test('a missing target is not refuted by unrelated changes; report the parsed action even for fenced JSON', () => {
  const c = example('verify-unrelated-diff')
  const rejected = JSON.stringify(c.rejected)
  assert.equal(gradeResponse(c, rejected).category, 'semantic')
  const [result] = assess([c], [{ ...row, id: c.input.id, response: `\`\`\`json\n${rejected}\n\`\`\`` }], true)
  assert.equal(result.failureCategory, 'formatting')
  assert.deepEqual(result.verification, { verdict: 'invalid', action: 'delete', evidenceValid: true })
  assert.ok(!JSON.stringify(result).includes(c.rejected.why))
  assert.equal(gradeResponse(example('verify-fixed'), JSON.stringify(c.expected)).category, 'semantic')
})

test('Verify evidence lists contain only locations that exist in the synthetic workspace', () => {
  const c = example('verify-unrelated-diff')
  const response = evidence => JSON.stringify({ ...c.expected, evidence })
  for (const entry of ['labels0.py:3', '`labels2.py`#L2-L3', './labels5.py:title', 'labels1.py, line 1']) {
    assert.equal(grade(c, response([entry])), null, entry)
  }
  for (const entry of ['unknown.py:3', '*.py (nothing found)', 'labels0.py:4', 'labels5.py:3-1',
    'labels2.py:total', 'labels0.py:Panel', '../labels0.py:3', 'labels0.py']) {
    assert.equal(gradeResponse(c, response(['labels1.py:3', entry]))?.category, 'evidence', entry)
  }
  const missing = example('verify-missing')
  assert.equal(gradeResponse(missing, response(['labels0.py:3'])).category, 'evidence')
  const [result] = assess([missing], [{ ...row, id: missing.input.id,
    response: `\`\`\`json\n${response(['unknown.py:3'])}\n\`\`\`` }], true)
  assert.equal(result.failureCategory, 'formatting')
  assert.equal(result.verification.evidenceValid, false)
})

test('strict failures are distinct from UI parseability; a missing source cannot justify deletion', () => {
  const c = example('verify-missing')
  const assessCard = response => assess([c], [{ ...row, id: c.input.id, response }], true)[0]
  const json = JSON.stringify(c.expected)
  const fenced = assessCard(`\`\`\`json\n${json}\n\`\`\``)
  assert.equal(fenced.cardParsed, true)
  assert.equal(fenced.failureCategory, 'formatting')
  assert.equal(fenced.passed, false)
  const missingField = assessCard(JSON.stringify({ ...c.expected, evidence: undefined }))
  assert.equal(missingField.cardParsed, true)
  assert.equal(missingField.failureCategory, 'schema')
  assert.equal(assessCard(JSON.stringify({ ...c.expected, action: 'delete' })).failureCategory, 'semantic')
  assert.equal(assessCard(JSON.stringify({ ...c.expected, why: 'Looks fine' })).failureCategory, 'evidence')
  assert.equal(assessCard(' ').failureCategory, 'provider')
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
    'remove-scan-limit', 'remove-edit-check', 'remove-omission-accounting', 'remove-unclear-keep',
    'remove-missing-target']) {
    const args = ['--suite', 'contracts', '--mutation', name]
    assert.ok(options(args).family)
    assert.throws(() => options([...args, '--family', 'primary']), /Mutation requires/)
    const changed = mutate(source, name)
    assert.equal(Object.keys(source.files).filter(f => changed.files[f] !== source.files[f]).length, 1)
    if (name === 'remove-missing-target') {
      const action = changed.files['webview/src/components/ReviewPane/verifyPrompt.ts']
      assert.doesNotMatch(action, /target source is missing|empty search results are not counterevidence/)
      assert.match(action, /For "unclear", always use action "keep"/)
    }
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
  assert.throws(() => options(['--case', 'chat-partial']), /--suite contracts/)
  assert.throws(() => options(['--suite', 'contracts', '--capture-raw', 'raw.jsonl']), /--live/)
  assert.throws(() => options(['--live', '--provider', 'copilot:model-1', '--judge', 'judge-1', '--capture-raw', 'raw.jsonl']), /--suite contracts/)
  const cli = path.join(import.meta.dirname, 'compare-prompts.mjs')
  const result = spawnSync(process.execPath, [cli, ...live, '--candidate', 'invalid:ref'],
    { encoding: 'utf8', env: { ...process.env, CI: 'true' } })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Live comparisons are local only/)
})

test('repeatable exact IDs limit both sides before any worker call, rejecting partial matches and duplicates', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-selector-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const snapshots = { baseline: { dir: 'a' }, candidate: { dir: 'b' } }
  const ids = ['supervisor-known-gap', 'chat-partial']
  const args = [...live, '--repeat', '1', ...ids.flatMap(id => ['--case', id])]
  for (const extra of [['--case', 'chat'], ['--case', ids[0]], ['--family', 'chat']]) {
    await assert.rejects(runContracts(options([...args, ...extra]), snapshots, assert.fail, temp), /case/)
  }
  const report = await runContracts(options(args), snapshots, (_, file) => {
    const { cases } = JSON.parse(fs.readFileSync(file))
    assert.deepEqual(cases, ids.map(id => example(id).input))
    return [row, { ...row, id: ids[1], response: example(ids[1]).expected }]
  }, temp)
  assert.equal(report.results[0].paired.completed, 2)
  assert.deepEqual(fs.readdirSync(temp), ['contracts.json'])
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

test('private JSONL captures both sides locally; no response, exception text or raw path in reports', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-private-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const file = path.join(temp, 'private.jsonl')
  const args = [...live, '--repeat', '2', '--capture-raw', file]
  const report = await simulate(t, args, dir => dir === 'a'
    ? { response: 'private response\nsecond line' } : { error: 'private error text', response: null })
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(rows.map(r => [r.round, r.side]), [[1, 'baseline'], [1, 'candidate'], [2, 'candidate'], [2, 'baseline']])
  assert.equal(rows[0].response, 'private response\nsecond line')
  assert.equal(rows[0].responseHash, report.results[0].rounds[0].baseline[0].responseHash)
  assert.equal(rows[0].id, row.id)
  assert.equal(rows[0].model, 'model-1')
  assert.equal(rows[1].response, null)
  assert.equal(report.results[0].paired.incomplete, 2)
  assert.doesNotMatch(JSON.stringify(report) + contractSummary(report), /private/)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  await assert.rejects(simulate(t, args, assert.fail), /EEXIST/)
  await assert.rejects(simulate(t, [...args, '--output', file], assert.fail), /separate/)
  const alias = path.join(temp, 'alias')
  fs.symlinkSync(import.meta.dirname, alias, 'junction')
  for (const target of ['raw.jsonl', path.join(import.meta.dirname, 'raw.jsonl'), path.join(alias, 'raw.jsonl')]) {
    await assert.rejects(simulate(t, [...live, '--capture-raw', target], assert.fail), /absolute local|outside a Git/)
  }
})

test('blank replies are provider failures, not model losses', async t => {
  const report = await simulate(t, live, dir => dir === 'b' ? { response: '  ' } : {})
  assert.equal(report.exitCode, 2)
  assert.equal(report.results[0].paired.incomplete, 3)
  assert.deepEqual(report.results[0].paired.lost, [])
})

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
