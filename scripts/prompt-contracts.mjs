import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseStructuredResult } from '../webview/src/components/ChatPane/structuredResult.ts'
import { checkAssembly, contractCases, grade, gradeResponse, hasSourceEvidence, markers } from './prompt-contract-cases.mjs'

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const encode = value => typeof value === 'string' ? value : JSON.stringify(value)

// Collapse overloads but require an explicit family for each distinct production entry point.
const builders = {
  'ReviewPrompts.buildPrompt': ['primary', 'recall', 'batch', 'reconciliation'],
  'ReviewCritiquePrompts.buildCritiquePrompt': ['critique', 'diagnostic'],
  'ReviewHygienePrompts.buildHygienePrompt': ['hygiene'],
  'ReviewRulePrompts.buildRuleSelectionPrompt': ['selection'],
  'ReviewRulePrompts.buildRuleReviewPrompt': ['rule'],
  'ReviewRulePrompts.buildRuleBatchReviewPrompt': ['rules'],
  'ReviewSupervisorPrompts.selectionPrompt': ['supervisor'],
  'ReviewSupervisorPrompts.followUpPrompt': ['follow-up'],
  'ReviewChatPrompts.buildChatPrompt': ['chat', 'verify', 'fix'],
  'verifyPrompt.buildVerifyCommentPrompt': ['verify'],
  'verifyPrompt.buildExampleFixPrompt': ['fix'],
}

export function validateBuilders(files) {
  const found = new Set()
  for (const [file, source] of Object.entries(files)) {
    const pattern = file.endsWith('.java') ? /\bstatic\s+String\s+(\w+Prompt)\s*\(/g
      : file.endsWith('.ts') ? /\bexport\s+function\s+(\w+Prompt)\s*\(/g : null
    if (!pattern) continue
    for (const [, method] of source.matchAll(pattern)) {
      const key = `${path.parse(file).name}.${method}`
      if (!Object.hasOwn(builders, key)) throw new Error(`Unmapped prompt builder: ${key}`)
      found.add(key)
    }
  }
  for (const key of Object.keys(builders)) {
    if (!found.has(key)) throw new Error(`Missing prompt builder: ${key}`)
  }
}

export function validateCases(cases) {
  const ids = new Set()
  for (const example of cases) {
    const { id, family } = example.input
    if (!id || ids.has(id) || !Object.hasOwn(markers, family)) throw new Error(`Invalid contract case: ${id}`)
    ids.add(id)
    const failure = grade(example, encode(example.expected))
    if (failure) throw new Error(`Invalid positive control ${id}: ${failure}`)
    if (!grade(example, encode(example.rejected))) throw new Error(`Negative control survived: ${id}`)
  }
  for (const family of new Set([...Object.keys(markers), ...Object.values(builders).flat()])) {
    if (!cases.some(c => c.input.family === family)) throw new Error(`Missing contract family: ${family}`)
  }
}

async function inputsFor(source, cases) {
  if (!cases.some(c => ['verify', 'fix'].includes(c.input.family))) return cases.map(c => c.input)
  if (!source) throw new Error('Missing webview action builder')
  // Resolve react-diff-view from the installed webview, without rewriting the checkout's builder.
  const dir = fs.mkdtempSync(path.resolve(import.meta.dirname, '../webview/.prompt-trial-'))
  try {
    const file = path.join(dir, 'actions.ts')
    fs.writeFileSync(file, source)
    const actions = await import(pathToFileURL(file).href)
    return cases.map(({ input }) => {
      const build = { verify: actions.buildVerifyCommentPrompt, fix: actions.buildExampleFixPrompt }[input.family]
      if (!['verify', 'fix'].includes(input.family)) return input
      const { question, context } = build(structuredClone(input.draft), input.diff)
      return { ...input, question, attachment: context }
    })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export function assess(cases, rows, live) {
  if (rows.length !== cases.length || rows.some((row, i) => row.id !== cases[i].input.id)) {
    throw new Error('Contract worker corpus mismatch')
  }
  return rows.map(({ id, prompt, error, response, elapsedMs, transport }, i) => {
    const { input } = cases[i]
    const assembly = checkAssembly(input, prompt)
    const empty = live && (typeof response !== 'string' || !response.trim())
    const providerError = error ? 'provider error' : empty ? 'empty reply' : null
    const failure = live && !providerError ? gradeResponse(cases[i], response) : null
    const checkCard = live && !providerError && ['verify', 'fix'].includes(input.family)
    const card = checkCard ? parseStructuredResult(response) : null
    const verification = input.family === 'verify' && card?.kind === 'verify'
      ? { verdict: card.verdict, action: card.action, evidenceValid: hasSourceEvidence(input, card.evidence) } : undefined
    return { id, family: input.family, promptHash: digest(prompt), bytes: Buffer.byteLength(prompt),
      responseHash: live && typeof response === 'string' ? digest(response) : undefined,
      transport, cardParsed: checkCard ? card?.kind === input.family : undefined, verification,
      assembly, behavior: failure?.reason ?? null, error: providerError,
      failureCategory: providerError ? 'provider' : failure?.category ?? (!live && assembly.length ? 'assembly' : null),
      elapsedMs, passed: !providerError && (live ? !failure : !assembly.length) }
  })
}

export function pairedResults(rounds) {
  const pairs = rounds.flatMap(r => r.baseline.map((a, i) => ({ a, b: r.candidate[i] })))
  const complete = pairs.filter(({ a, b }) => !a.error && !b.error)
  const stats = side => {
    const times = complete.map(p => p[side].elapsedMs).sort((a, b) => a - b)
    return { passes: complete.filter(p => p[side].passed).length,
      assemblyPasses: complete.filter(p => !p[side].assembly.length).length,
      medianMs: times[Math.ceil(times.length / 2) - 1] ?? null,
      p95Ms: times[Math.ceil(times.length * 0.95) - 1] ?? null }
  }
  return { completed: complete.length, incomplete: pairs.length - complete.length,
    baseline: stats('a'), candidate: stats('b'),
    lost: complete.filter(({ a, b }) => a.passed && !b.passed).map(({ a }) => a.id),
    gained: complete.filter(({ a, b }) => !a.passed && b.passed).map(({ a }) => a.id) }
}

function selectCases(v) {
  const all = contractCases()
  validateCases(all)
  const cases = all.filter(c => !v.family || v.family === c.input.family)
  if (!cases.length) throw new Error(`Unknown contract family: ${v.family}`)
  if (!v.case) return cases
  const ids = new Set(v.case)
  if (ids.size !== v.case.length) throw new Error('Duplicate --case')
  for (const id of ids) {
    if (!cases.some(c => c.input.id === id)) throw new Error(`Unknown or excluded contract case: ${id}`)
  }
  return cases.filter(c => ids.has(c.input.id))
}

function openCapture(file, output) {
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file) || !/^[\w.-]+\.jsonl$/.test(path.basename(file))) {
    throw new Error('Use an absolute local --capture-raw path ending in .jsonl')
  }
  const parent = fs.realpathSync.native(path.dirname(file))
  if (parent.startsWith('\\\\')) throw new Error('Capture requires a local directory')
  const root = fs.realpathSync.native(path.resolve(import.meta.dirname, '..'))
  for (let dir = parent; ; dir = path.dirname(dir)) {
    if (!path.relative(root, dir) || fs.existsSync(path.join(dir, '.git'))) {
      throw new Error('Capture must be outside a Git repository')
    }
    if (dir === path.dirname(dir)) break
  }
  const target = path.join(parent, path.basename(file))
  if (output && !path.relative(target, path.join(fs.realpathSync.native(path.dirname(output)), path.basename(output)))) {
    throw new Error('Use separate --output and --capture-raw files')
  }
  return fs.openSync(target, 'wx', 0o600)
}

export async function runContracts(v, snapshots, worker, temp) {
  const cases = selectCases(v)
  const inputs = {}
  const report = { suite: 'contracts', mode: v.live ? 'live' : 'offline', mutation: v.mutation,
    corpusHash: digest(cases), snapshots: {}, results: [], exitCode: 0 }
  for (const [key, snapshot] of Object.entries(snapshots)) {
    inputs[key] = await inputsFor(snapshot.action, cases)
    report.snapshots[key] = { revision: snapshot.revision, hash: snapshot.hash }
  }
  const capture = v['capture-raw'] ? openCapture(v['capture-raw'], v.output) : null
  try {
    for (const provider of v.providers) {
      const rounds = runRounds(provider)
      const paired = pairedResults(rounds)
      report.results.push({ ...provider, effort: v.effort, rounds, paired })
      if (paired.incomplete) report.exitCode = 2
      else if (!v.live && (rounds.some(r => (v.mutation ? r.baseline : r.candidate).some(c => !c.passed))
        || (v.mutation && !paired.lost.length))) {
        report.exitCode = 1
      }
    }
  } finally {
    if (capture !== null) fs.closeSync(capture)
  }
  return report

  function runRounds(provider) {
    const rounds = []
    for (let n = 0; n < v.repeat; n++) {
      const order = n % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']
      const round = { order }
      for (const key of order) {
        const { dir, rules } = snapshots[key]
        const file = path.join(temp, 'contracts.json')
        fs.writeFileSync(file, JSON.stringify({ ...provider, live: Boolean(v.live), effort: v.effort,
          rules, cases: inputs[key] }), { mode: 0o600 })
        const rows = worker(dir, file, 'com.jinloes.prpilot.review.ContractTrial')
        round[key] = assess(cases, rows, v.live)
        if (capture !== null) {
          for (const [i, { id, response }] of rows.entries()) {
            const { promptHash, responseHash } = round[key][i]
            fs.writeFileSync(capture, JSON.stringify({ ...provider, effort: v.effort, round: n + 1,
              side: key, revision: snapshots[key].revision, id, promptHash, responseHash, response }) + '\n')
          }
        }
      }
      rounds.push(round)
    }
    return rounds
  }
}

export function contractSummary(report) {
  const lines = ['### Prompt contracts', report.mode === 'live'
    ? 'Live synthetic probes; quality deltas are advisory.'
    : 'Offline assembly and scorer controls only; model behavior not evaluated.']
  for (const { provider, model, paired, rounds } of report.results) {
    lines.push(`- ${provider ? `${provider} ${model}` : 'Offline'}: ${paired.baseline.passes} baseline, ` +
      `${paired.candidate.passes} candidate passes / ${paired.completed} pairs; ${paired.incomplete} incomplete.`)
    if (report.mode === 'live') {
      lines.push(`- Assembly only: ${paired.baseline.assemblyPasses} baseline, ${paired.candidate.assemblyPasses} candidate.`)
      if (rounds.length < 3) lines.push('- Fewer than three rounds; treat as a smoke check.')
    }
    for (const id of new Set(paired.lost)) lines.push(`- ${report.mutation ? 'Mutation detected' : 'Lost'}: ${id}`)
    if (report.mutation && !paired.lost.length) lines.push('- No mutation effect detected.')
    for (const round of rounds) {
      for (const key of ['baseline', 'candidate']) {
        for (const row of round[key].filter(r => !r.passed)) {
          lines.push(`- ${key} ${row.id} [${row.failureCategory}]: ${[row.error, row.behavior, ...(report.mode === 'offline' ? row.assembly : [])].filter(Boolean).join('; ')}`)
        }
      }
    }
  }
  return lines.join('\n')
}
