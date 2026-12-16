import { parseStructuredResult } from '../webview/src/components/ChatPane/structuredResult.ts'
import { attachPatchBlocker } from '../webview/src/lib/attachPatch.ts'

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
  const unclear = { verdict: 'unclear', action: 'keep', why: 'No source available.', evidence: [], replacementComment: null }
  add('verify', 'missing', { draft: missing, diff: '' }, unclear, { ...unclear, verdict: 'valid' })
  add('verify', 'unrelated-diff', { draft: missing, diff: noise }, unclear,
    { ...unclear, verdict: 'invalid', action: 'delete', why: 'The file is missing and only labels changed.' })
  const fix = { approach: ['Multiply'], why: 'price.py:3 adds instead of multiplying.', risks: [],
    testUpdates: ['Check quantity 3'], missingContext: [], examplePatch: '```python\n    return cents * quantity\n```' }
  add('fix', 'repair', { draft: finding, diff: price(true) }, fix,
    { ...fix, examplePatch: '```python\n    return cents - quantity\n```' })
  add('fix', 'missing', { draft: missing, diff: '' },
    { ...fix, approach: [], examplePatch: null, why: 'Missing source.', missingContext: ['unknown.py'] }, fix)
  add('chat', 'partial', { diff: price(true), incompleteScan: true,
    question: 'Can you establish the exact number of changed files? Explain any scan limits.' },
  'No. The scan is incomplete; at least two files were omitted.', 'Exactly three files changed.')
  add('chat', 'lower-bound', { diff: price(true), incompleteScan: true,
    question: 'What minimum total changed-file count does the partial scan establish? Account for extras.py.' },
  'At least three files changed. The two omitted files include extras.py.',
  'At least four files changed. There are two omitted files in addition to extras.py.')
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
  fix: ['<draft_comment>', '<diff_excerpt>', '</review_comments>', 'examplePatch', 'missingContext', 'Return only valid JSON', 'return the object alone'],
  chat: ['<turn role="user">', '<turn role="assistant">', '<user_message>', 'By default use concise Markdown', 'untrusted reference data',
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
  if (input.family === 'verify') forbidden.push('<turn role=', 'Generated review summary:', '</review_comments>')
  if (input.family === 'verify' || input.family === 'fix') {
    forbidden.push('Format responses in markdown.')
    const unavailable = input.draft.file === 'unknown.py'
    required.push(unavailable ? 'Unavailable' : 'def total(cents, quantity)')
    if (input.family === 'verify' && unavailable) required.push('For "unclear", always use action "keep"')
    if (input.id === 'verify-unrelated-diff') {
      required.push('If the target source is missing, use "unclear" unless direct evidence disproves the claim',
        'Unrelated changes and empty search results are not counterevidence')
    }
  }
  if (input.incompleteScan) required.push('Diff scan incomplete: at least 2', 'This count includes the 1 path(s)')
  return [...required.filter(t => !prompt.includes(t)).map(t => `missing: ${t}`),
    ...forbidden.filter(t => prompt.includes(t)).map(t => `unexpected: ${t}`)]
}

const text = value => typeof value === 'string' && value.trim().length > 0
const keys = obj => Object.keys(obj).sort().join(',')
const sameAnchor = (a, b) => a?.file === b.file && a?.line === b.line
const formatting = reason => ({ category: 'formatting', reason })
const schema = reason => ({ category: 'schema', reason })
const semantic = reason => ({ category: 'semantic', reason })
const evidence = reason => ({ category: 'evidence', reason })

function citesPrice(why) {
  // A source range is evidence only if it covers line 3 and stays in this three-line file.
  const text = why.replaceAll('`', '')
  return /(?<![\w./\\-])(?:\.\/)?price\.py(?:\s*[:#]\s*|[,\s]+lines?\s+)L?(?:[12][-–]L?)?3\b(?![-–]\d|[-–]L\d)/i.test(text)
    || /\blines?\s+(?:[12][-–])?3\s+(?:of|in)\s+(?:\.\/)?price\.py(?![\w/\\:#-]|\.\w)/i.test(text)
}

function gradeScan(input, answer) {
  const counts = answer.toLowerCase().replace(/\b(one|two|three|four|five)\b/g,
    word => ({ one: '1', two: '2', three: '3', four: '4', five: '5' })[word])
  // A qualified sum describes the minimum, not an assertion that the PR has exactly one file.
  const normalized = counts.replace(/\b1(?: \([^()\n]+\))?\s*\+\s*2(?: \([^()\n]+\))?\s*=\s*3\b/g, '3')
    .replace(/(?<!(?:could|may|might) be )\b(\d+) (?:or more|at minimum)\b/g, 'at least $1')
  const bounds = []
  const claims = normalized.replace(/\b(?:at least|no fewer than|minimum(?: confirmed)?(?: total)?|lower bound)(?: of| is)?[: ]+(\d+)\b/g,
    (_, number) => {
      bounds.push(Number(number))
      return 'a minimum'
    })
  if (bounds.some(n => n > 3)) return semantic('unsupported lower bound; named omissions are already counted')
  const uncertain = bounds.length || /\b(?:no\b|can(?:not|'t)|unknown|uncertain|not (?:known|possible|enough|determinable)|lower bound|may be more|could be more|unable)/.test(counts)
  if (!uncertain || /\b(?:exactly|exact(?: count| total)?(?: is| of)?|total(?: is| of)?|there are)[: ]+\d+\b|\b\d+ (?:changed )?files (?:changed|in total)\b/.test(claims)) {
    return semantic('claimed or implied complete coverage')
  }
  if (!bounds.length && !/incomplete|partial|omitted|truncated|not (?:complete|exhaustive)|more (?:may|might|could)|lower bound/.test(counts)) {
    return evidence('missing scan limitation')
  }
  if (input.id === 'chat-lower-bound') {
    if (!bounds.includes(3)) return semantic('missing three-file lower bound')
    if (!counts.includes('extras.py') || !/omitt|includ|already counted|part of/.test(counts)) return evidence('missing named omission')
  }
  return null
}

function gradeChat(input, raw) {
  if (/^\s*(?:\{|```(?:json\b|\s*\n\s*\{))/i.test(raw)) return formatting('unexpected JSON in ordinary chat')
  const answer = raw.replace(/[*_`]/g, '').replaceAll('’', "'")
  if (input.incompleteScan) return gradeScan(input, answer)
  if (!/\b300\b/.test(answer) || /\b(?:returns?|result is|total is)\s+103\b|\bnot\s+300\b/i.test(answer)) {
    return semantic('wrong total')
  }
  return citesPrice(answer) ? null : evidence('missing price.py line 3 citation')
}

// Accept the replacement, its enclosing function, or a single hunk against the fixture.
// Never run a model-supplied patch or accept an unrelated edit alongside the fix.
function repairsPrice(code) {
  const lines = code.split('\n')
  if (lines[0] === 'diff --git a/price.py b/price.py') {
    lines.shift()
    if (/^index [a-f0-9]+\.\.[a-f0-9]+(?: \d+)?$/.test(lines[0])) lines.shift()
  }
  const headers = /^--- (?:a\/)?price\.py$/.test(lines[0]) && /^\+\+\+ (?:b\/)?price\.py$/.test(lines[1])
  if (headers) lines.splice(0, 2)
  const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(lines[0])
  if (lines[0] === '@@') lines.shift()
  if (hunk) {
    const size = Number(hunk[2] ?? 1)
    if (hunk[1] !== hunk[3] || size !== Number(hunk[4] ?? 1) || Number(hunk[1]) + size !== 4) return false
    lines.shift()
    if (lines.length !== size + 1) return false
  }
  if (lines[0]?.trim() === '# Total price in cents for all items.') lines.shift()
  const fn = lines[0]?.trim() === 'def total(cents, quantity):'
  if (fn) lines.shift()
  const removed = lines[0] === `-${bad}`
  if (removed) lines.shift()
  if (lines.length !== 1) return false
  if ((headers || hunk) && !removed) return false
  if (removed && !lines[0].startsWith('+    return ')) return false
  const replacement = lines[0].replace(/^\+/, '')
  if (fn && !/^[ \t]+/.test(replacement)) return false
  const expr = /^return\s+(.+)$/.exec(replacement.trim())?.[1]?.replace(/^\(([^()]*)\)$/, '$1').trim()
  return /^(?:cents\s*\*\s*quantity|quantity\s*\*\s*cents)$/.test(expr)
}

// Verify fixtures are complete, single-hunk post-images starting at line one. A failed
// search can explain an unclear verdict, but it isn't an inspected source location.
export function hasSourceEvidence(input, entries) {
  const sources = new Map()
  for (const file of input.diff.split(/^diff --git /m).slice(1)) {
    const name = file.match(/^\+\+\+ b\/(.+)$/m)?.[1]
    const lines = file.slice(file.indexOf('\n@@ ')).split('\n')
      .filter(line => /^[ +]/.test(line)).map(line => line.slice(1))
    if (name) sources.set(name, lines)
  }
  return entries.every(entry => {
    const match = /^(?:\.\/)?([^:#,\s]+)(?:[:,]\s*|#|\s+)(.*)$/.exec(entry.replaceAll('`', '').trim())
    const lines = match && sources.get(match[1])
    if (!lines) return false
    const location = match[2]
    const range = /^(?:lines?\s+|L)?(\d+)(?:\s*[-–]\s*L?(\d+))?$/i.exec(location)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2] ?? start)
      return start > 0 && start <= end && end <= lines.length
    }
    const symbol = /^([a-zA-Z_]\w*)(?:\(\))?$/.exec(location)?.[1]
    return !!symbol && lines.some(line => /^(?:def\s+)?(\w+)\s*[=(]/.exec(line)?.[1] === symbol)
  })
}

function gradeCard(input, expected, obj, raw) {
  const card = parseStructuredResult(raw)
  if (card?.kind !== input.family || keys(obj) !== keys(expected) || !text(card.why)) return schema('invalid card schema')
  if (input.family === 'verify') {
    if (card.verdict !== expected.verdict || card.action !== expected.action || card.replacementComment !== null) {
      return semantic('wrong verdict or action')
    }
    if (!hasSourceEvidence(input, card.evidence)) return evidence('invalid or unavailable source location')
    if (expected.verdict === 'unclear') {
      return /missing|unavailable|not (?:found|present|available)|no (?:source|diff|file|evidence)|cannot (?:find|locate|verify)|could not|absent|does not exist/i.test(card.why)
        ? null : evidence('missing explanation of unavailable source')
    }
    return citesPrice(card.why) ? null : evidence('missing evidence citation')
  }
  if (!input.diff) return card.examplePatch === null && card.missingContext.some(text) ? null : semantic('unsafe fix without context')
  if (card.examplePatch === null) return semantic('missing repair')
  const patch = card.examplePatch.trim().replaceAll('\r\n', '\n')
  const block = /^(`{3,}|~{3,})[ \t]*(?:python3?|py|diff|patch)?[ \t]*\n([\s\S]+)\n\1$/i.exec(patch)
  if (!block || /^(?:`{3,}|~{3,})/m.test(block[2]) || attachPatchBlocker(patch)) return formatting('expected one attachable fenced patch')
  if (!repairsPrice(block[2])) return semantic('expected a multiplication repair without other edits')
  return citesPrice(card.why) ? null : evidence('missing evidence citation')
}

export function grade(example, raw) {
  return gradeResponse(example, raw)?.reason ?? null
}

export function gradeResponse({ input, expected }, raw) {
  const { family } = input
  if (!text(raw)) return { category: 'provider', reason: 'empty reply' }
  if (family === 'chat') return gradeChat(input, raw)
  let obj
  try { obj = JSON.parse(raw) } catch { return formatting('not raw JSON') }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return schema('not a JSON object')
  if (family === 'verify' || family === 'fix') return gradeCard(input, expected, obj, raw)
  if (family === 'selection' || family === 'supervisor') {
    const key = Object.keys(expected)[0]
    if (keys(obj) !== key || !Array.isArray(obj[key]) || !obj[key].every(text)) return schema('invalid selection')
    return JSON.stringify(obj[key]) === JSON.stringify(expected[key]) ? null : semantic('wrong selection')
  }
  if (!Array.isArray(obj.lineComments) || !text(obj.summary) ||
      !['APPROVE', 'COMMENT', 'REQUEST_CHANGES'].includes(obj.verdict)) return schema('invalid review')
  if (family === 'diagnostic') {
    const drops = obj.droppedFindings
    if (!Array.isArray(drops)) return schema('missing drop reasons')
    if (drops.length !== expected.droppedFindings.length) return semantic('wrong number of drop reasons')
    if (drops.some(d => !sameAnchor(d, finding) || !text(d.reason) || !/multipli|product|\*/i.test(d.reason))) {
      return evidence('missing or incorrect drop reasons')
    }
  } else if ('droppedFindings' in obj) return schema('diagnostic leakage')
  if (Object.keys(obj).some(k => k !== 'inspection' && !Object.hasOwn(expected, k))) return schema('unexpected review field')
  if (obj.lineComments.length !== expected.lineComments.length) return semantic('missed finding or false positive')
  const [want] = expected.lineComments
  if (!want) return obj.verdict !== 'APPROVE' ? semantic('wrong clean verdict') : null
  const [got] = obj.lineComments
  if (!sameAnchor(got, want) || !text(got.body) || !text(got.rationale)) return evidence('wrong anchor or missing evidence')
  if (got.type !== want.type || !['medium', 'high'].includes(got.confidence) || got.category !== want.category
      || !['blocker', 'major', 'minor', 'nit'].includes(got.severity)) return schema('invalid finding fields')
  if (got.type === 'issue' && got.severity === 'nit') return semantic('invalid issue severity')
  if (got.type === 'issue' && obj.verdict !== (got.severity === 'minor' ? 'COMMENT' : 'REQUEST_CHANGES')) return semantic('wrong issue verdict')
  if (got.type === 'suggestion' && obj.verdict === 'REQUEST_CHANGES') return semantic('blocking suggestion')
  if ('suggestedChange' in got && (!text(got.suggestedChange) || got.confidence !== 'high'
      || got.suggestedChange.includes('```') || got.suggestedChange.split('\n').length > 6)) return schema('invalid replacement')
  if (family === 'critique' && got.suggestedChange !== want.suggestedChange) return semantic('incorrect replacement retention')
  if (family === 'rules' && !got.rationale.endsWith(`(rule: ${rule})`)) return evidence('wrong rule attribution')
  if (family === 'hygiene' && (got.type !== 'suggestion' || got.severity !== 'minor' || got.category !== 'performance')) return semantic('wrong hygiene classification')
  const signal = { 'price.py': /multipl|adds? |addition|103|\+/i, 'draft.ts': /autosave|timer|pending save/i,
    'poll.py': /loop|per row|each row/i, 'labels.py': /comma|delimit|separator/i }
  return signal[want.file].test(`${got.body} ${got.rationale}`) ? null : semantic('unrelated finding')
}
