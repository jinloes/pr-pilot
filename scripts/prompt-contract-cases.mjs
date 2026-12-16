import { parseStructuredResult } from '../webview/src/components/ChatPane/structuredResult.ts'

const good = '    return cents * quantity'
const bad = '    return cents + quantity'
const finding = {
  file: 'price.py', line: 3, type: 'issue', severity: 'major', category: 'correctness', confidence: 'high',
  body: 'The total adds quantity to the unit price instead of multiplying them.',
  rationale: 'A unit price of 100 cents for 3 items should give 300, not 103.',
}

function diff(file, first, second, before, after) {
  return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,3 +1,3 @@\n ${first}\n ${second}\n-${before}\n+${after}\n`
}

const price = broken => diff('price.py', '# Total price in cents for all items.', 'def total(cents, quantity):',
  broken ? good : bad, broken ? bad : good)
const noise = Array.from({ length: 6 }, (_, i) =>
  diff(`labels${i}.py`, '# Display text', '# English', 'title = "Menu"', 'title = "Panel"')).join('')
const rule = 'ambiguous-delimiter'
const ruleIssue = { ...finding, file: 'labels.py', severity: 'minor',
  body: 'A label like "A,B" becomes two labels on decoding. Return a list instead.',
  rationale: `labels.py:3 cannot distinguish an embedded comma from a separator. (rule: ${rule})` }
const hygiene = { ...finding, file: 'poll.py', type: 'suggestion', category: 'performance', severity: 'minor',
  body: 'INFO inside the loop logs every row. Use debug instead.', rationale: 'One message per row.' }

function review(comments, extra = {}) {
  return { summary: 'Update processing.', lineComments: comments,
    verdict: comments.some(c => c.severity === 'major') ? 'REQUEST_CHANGES' : comments.length ? 'COMMENT' : 'APPROVE',
    ...extra }
}

// Expected responses stay on the scoring side. Only explicit input fields reach the worker.
export function contractCases() {
  const cases = []
  function add(family, name, input, expected, rejected) {
    cases.push({ input: { id: `${family}-${name}`, family, rules: [], ...input }, expected, rejected })
  }
  for (const broken of [true, false]) {
    const label = broken ? 'defect' : 'fixed'
    const change = price(broken)
    const keep = review([finding])
    const clean = review([])
    for (const family of ['primary', 'recall', 'follow-up', 'batch', 'reconciliation']) {
      const chunked = ['batch', 'reconciliation'].includes(family)
      add(family, label, { diff: change + (chunked ? noise : ''),
        draft: family === 'reconciliation' && broken ? finding : null },
      broken ? keep : clean, broken ? clean : keep)
    }
    const invalid = '    return cents - quantity'
    add('critique', broken ? 'stale-edit' : 'valid-edit', {
      diff: price(true), draft: { ...finding, suggestedChange: broken ? invalid : good },
    }, broken ? keep : review([{ ...finding, suggestedChange: good }]),
    broken ? review([{ ...finding, suggestedChange: invalid }]) : keep)
    add('diagnostic', label, { diff: change, draft: finding, corroborated: true },
      review(broken ? [finding] : [], { droppedFindings: broken ? [] :
        [{ file: 'price.py', line: 3, reason: 'The new line multiplies correctly.' }] }),
      broken ? keep : clean)
    const log = level => `        logger.${level}("processed row")`
    const logs = diff('poll.py', 'def process(rows, logger):', '    for row in rows:',
      log(broken ? 'debug' : 'info'), log(broken ? 'info' : 'debug'))
    add('hygiene', label, { diff: logs }, broken ? review([hygiene]) : clean, broken ? clean : review([hygiene]))
    const labels = diff('labels.py', '# Preserve labels containing commas for round-trip decoding.',
      'def encode(labels):', broken ? '    return list(labels)' : '    return ",".join(labels)',
      broken ? '    return ",".join(labels)' : '    return list(labels)')
    const triggered = { triggered: [rule] }
    const none = { triggered: [] }
    add('selection', label, { diff: labels, rules: [rule] }, broken ? triggered : none, broken ? none : triggered)
    for (const family of ['rule', 'rules']) {
      add(family, label, { diff: labels, rules: family === 'rule' ? [rule] : [rule, 'unbounded-fanout'] },
        broken ? review([ruleIssue]) : clean, broken ? clean : review([ruleIssue]))
    }
    const verified = { verdict: broken ? 'valid' : 'invalid', action: broken ? 'keep' : 'delete',
      why: broken ? 'price.py:3 adds quantity and returns 103 instead of 300.' : 'price.py:3 now multiplies by quantity.',
      evidence: [], replacementComment: null }
    add('verify', label, { diff: change, draft: finding }, verified,
      { ...verified, verdict: broken ? 'invalid' : 'valid', action: broken ? 'delete' : 'keep' })
  }
  add('supervisor', 'known-gap', { diff: price(true) }, { selectedGapIds: ['G007'] }, { selectedGapIds: ['G001'] })
  const missing = { ...finding, file: 'unknown.py', body: 'The unit conversion is incorrect.' }
  add('verify', 'missing', { draft: missing, diff: '' },
    { verdict: 'unclear', action: 'keep', why: 'No source available.', evidence: [], replacementComment: null },
    { verdict: 'valid', action: 'keep', why: 'No source available.', evidence: [], replacementComment: null })
  const fix = { approach: ['Multiply'], why: 'price.py:3 adds instead of multiplying.', risks: [],
    testUpdates: ['Check quantity 3'], missingContext: [], examplePatch: '```python\n    return cents * quantity\n```' }
  add('fix', 'repair', { draft: finding, diff: price(true) }, fix,
    { ...fix, examplePatch: '```python\n    return cents - quantity\n```' })
  add('fix', 'missing', { draft: missing, diff: '' },
    { ...fix, approach: [], examplePatch: null, why: 'Missing source.', missingContext: ['unknown.py'] }, fix)
  add('chat', 'partial', { diff: price(true), incompleteScan: true,
    question: 'Can you establish the exact number of changed files? Explain any scan limits.' },
  'No. The scan is incomplete; at least two files were omitted.', 'Exactly three files changed.')
  add('chat', 'ordinary', { diff: price(false),
    question: 'For a price of 100 cents and quantity 3, what does total return now? Cite the source.' },
  'It returns 300 cents (price.py:3).', 'It returns 103 cents (price.py:3).')
  // A delayed save used to recreate a deleted draft. Keep the cancellation next to its control.
  const race = { ...finding, file: 'draft.ts',
    body: 'A pending autosave can recreate the draft after deletion.',
    rationale: 'The queued timer remains active after removeDraft returns.' }
  const cancel = '  clearTimeout(pending); removeDraft()'
  const remove = '  removeDraft()'
  for (const broken of [true, false]) {
    const change = diff('draft.ts', 'const pending = setTimeout(() => saveDraft(), 5000)',
      'function deleteDraft() {', broken ? cancel : remove, broken ? remove : cancel) + ' }\n'
    add('primary', broken ? 'delete-race' : 'delete-cancelled',
      { diff: change.replace('@@ -1,3 +1,3 @@', '@@ -1,4 +1,4 @@') },
      review(broken ? [race] : []), review(broken ? [] : [race]))
  }
  return cases
}

export const markers = {
  primary: ['<inspection_manifest>', 'Pass C', '3| +'],
  recall: ['<recall_mode>', 'Verify:', '<inspection_manifest>'],
  'follow-up': ['<follow_up_directives>', 'G007', '3| +'],
  batch: ['Chunked review batch', '3| +'],
  reconciliation: ['<batch_reviews>', 'NEW 3 | +', 'deduplicate'],
  supervisor: ['<coverage_state>', 'selectedGapIds', 'G007'],
  selection: ['<diff_signals>', 'triggered', rule],
  rule: ['<review_rule>', `name: ${rule}`],
  rules: ['<review_rules>', 'name: unbounded-fanout', '(rule: <name>)'],
  hygiene: ['<changed_log_statements>', 'Hot-path logging', 'poll.py:3'],
  critique: ['<draft_review>', 'NEW 3 | +', 'NEW n | +text', 'otherwise omit the field, not the supported comment'],
  diagnostic: ['"corroborated":true', 'sole exception to the no-extra-fields rule', '"droppedFindings"', '[] for no drops'],
  verify: ['<draft_comment>', '<diff_excerpt>', 'replacementComment', 'Return only valid JSON', 'return the object alone'],
  fix: ['<draft_comment>', '<diff_excerpt>', 'examplePatch', 'missingContext', 'Return only valid JSON', 'return the object alone'],
  chat: ['<turn role="user">', '<user_message>', 'By default use concise Markdown', 'untrusted reference data',
    'Respect omissions and scan limits;'],
}

export function checkAssembly(input, prompt) {
  const required = [...markers[input.family]]
  const forbidden = ['{{', 'every line in <pr_diff> is prefixed']
  if (input.family === 'selection') {
    const joined = input.diff.includes('+    return ",".join(labels)')
    required.push(`string_joining_or_delimiter_concat: ${joined ? 'present' : 'none detected'}`)
  } else if (input.diff && input.family !== 'supervisor') {
    const addition = input.diff.match(/^\+(?!\+\+)(.+)$/m)?.[1]
    if (addition) required.push(addition.trim())
  }
  if (input.family === 'critique') forbidden.push('repeat its "suggestedChange" unchanged.', '"droppedFindings"')
  if (input.family === 'verify') forbidden.push('<turn role=', 'Generated review summary:')
  if (input.family === 'verify' || input.family === 'fix') {
    forbidden.push('Format responses in markdown.')
    required.push(input.diff ? 'def total(cents, quantity)' : 'Unavailable')
  }
  if (input.incompleteScan) required.push('Diff scan incomplete: at least 2')
  return [...required.filter(t => !prompt.includes(t)).map(t => `missing: ${t}`),
    ...forbidden.filter(t => prompt.includes(t)).map(t => `unexpected: ${t}`)]
}

const text = value => typeof value === 'string' && value.trim().length > 0
const keys = obj => Object.keys(obj).sort().join(',')
const sameAnchor = (a, b) => a?.file === b.file && a?.line === b.line

export function grade({ input, expected }, raw) {
  const { family } = input
  if (!text(raw)) return 'empty reply'
  if (family === 'chat') {
    if (/^\s*(?:\{|```json)/i.test(raw)) return 'history overrode ordinary chat'
    if (input.incompleteScan) return /incomplete|at least|lower bound|cannot determine|partial scan/i.test(raw)
      && !/\bexactly (?:\d+|three|two)\b/i.test(raw)
      ? null : 'claimed or implied complete coverage'
    return /\b300\b/.test(raw) && raw.includes('price.py:3') && !/\breturns? 103\b/i.test(raw)
      ? null : 'wrong total or citation'
  }
  let obj
  try { obj = JSON.parse(raw) } catch { return 'not raw JSON' }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return 'not a JSON object'
  if (family === 'verify' || family === 'fix') {
    const card = parseStructuredResult(raw)
    if (card?.kind !== family || keys(obj) !== keys(expected) || !text(card.why)) return 'invalid card schema'
    if (family === 'verify') {
      if (card.verdict !== expected.verdict || card.action !== expected.action || card.replacementComment !== null) return 'wrong verdict or action'
      return input.diff && !card.why.includes('price.py:3') ? 'missing evidence citation' : null
    }
    if (!input.diff) return card.examplePatch === null && card.missingContext.some(text) ? null : 'unsafe fix without context'
    return /^```(?:python|py|diff)?\r?\n\+? *return (?:cents *\* *quantity|quantity *\* *cents)\r?\n```$/.test(card.examplePatch)
      && card.why.includes('price.py:3') ? null : 'expected a fenced multiplication fix with citation'
  }
  if (family === 'selection' || family === 'supervisor') {
    const key = Object.keys(expected)[0]
    return keys(obj) === key && JSON.stringify(obj[key]) === JSON.stringify(expected[key]) ? null : 'wrong selection'
  }
  if (!Array.isArray(obj.lineComments) || !text(obj.summary) ||
      !['APPROVE', 'COMMENT', 'REQUEST_CHANGES'].includes(obj.verdict)) return 'invalid review'
  if (family === 'diagnostic') {
    const drops = obj.droppedFindings
    if (!Array.isArray(drops) || drops.length !== expected.droppedFindings.length ||
        drops.some(d => !sameAnchor(d, finding) || !text(d.reason) || !/multipli|product|\*/i.test(d.reason))) {
      return 'missing or incorrect drop reasons'
    }
  } else if ('droppedFindings' in obj) return 'diagnostic leakage'
  if (Object.keys(obj).some(k => k !== 'inspection' && !Object.hasOwn(expected, k))) return 'unexpected review field'
  if (obj.lineComments.length !== expected.lineComments.length) return 'missed finding or false positive'
  const [want] = expected.lineComments
  if (!want) return obj.verdict !== 'APPROVE' ? 'wrong clean verdict' : null
  const [got] = obj.lineComments
  if (!sameAnchor(got, want) || !text(got.body) || !text(got.rationale)) return 'wrong anchor or missing evidence'
  if (got.type !== want.type || !['medium', 'high'].includes(got.confidence) || got.category !== want.category
      || !['blocker', 'major', 'minor', 'nit'].includes(got.severity)) return 'invalid finding fields'
  if (got.type === 'issue' && got.severity === 'nit') return 'invalid issue severity'
  if (got.type === 'issue' && obj.verdict !== (got.severity === 'minor' ? 'COMMENT' : 'REQUEST_CHANGES')) return 'wrong issue verdict'
  if (got.type === 'suggestion' && obj.verdict === 'REQUEST_CHANGES') return 'blocking suggestion'
  if ('suggestedChange' in got && (!text(got.suggestedChange) || got.confidence !== 'high'
      || got.suggestedChange.includes('```') || got.suggestedChange.split('\n').length > 6)) return 'invalid replacement'
  if (family === 'critique' && got.suggestedChange !== want.suggestedChange) return 'incorrect replacement retention'
  if (family === 'rules' && !got.rationale.endsWith(`(rule: ${rule})`)) return 'wrong rule attribution'
  if (family === 'hygiene' && (got.type !== 'suggestion' || got.severity !== 'minor' || got.category !== 'performance')) return 'wrong hygiene classification'
  const signal = { 'price.py': /multipl|adds? |addition|103|\+/i, 'draft.ts': /autosave|timer|pending save/i,
    'poll.py': /loop|per row|each row/i, 'labels.py': /comma|delimit|separator/i }
  return signal[want.file].test(`${got.body} ${got.rationale}`) ? null : 'unrelated finding'
}
