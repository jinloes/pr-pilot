import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { PROMPTS_DIR, RULES_DIR } from './prompt-budgets.mjs'
import { suiteCases } from './prompt-cases.mjs'
import { compare, markdown } from './prompt-score.mjs'

const root = path.resolve(import.meta.dirname, '..')
const registry = 'review-engine/src/main/java/com/jinloes/prpilot/review/LocalReviewRules.java'
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const run = (exe, args, options = {}) => execFileSync(exe, args, {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options,
})
const git = (...args) => run('git', ['--no-pager', ...args]).trim()

export function snapshot(revision) {
  const commit = revision === 'working-tree' ? null : git('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`)
  const names = (commit ? git('ls-tree', '-r', '--name-only', commit, '--', PROMPTS_DIR, RULES_DIR)
    : git('ls-files', '--cached', '--others', '--exclude-standard', '--', PROMPTS_DIR, RULES_DIR))
    .split('\n').filter(f => /\.(md|yaml)$/.test(f)).sort()
  const read = f => (commit ? run('git', ['show', `${commit}:${f}`]) : fs.readFileSync(path.join(root, f), 'utf8')).replaceAll('\r\n', '\n')
  const registration = read(registry).match(/BUILT_IN_RULE_FILES\s*=\s*List\.of\(([^)]*)\)/)?.[1]
  if (!registration) throw new Error(`Cannot identify bundled rules for ${revision}`)
  const order = [...registration.matchAll(/"([\w-]+\.yaml)"/g)].map(m => m[1])
  const files = Object.fromEntries(names.map(f => [f, read(f)]))
  if (!order.length || order.some(name => !files[`${RULES_DIR}/${name}`])) throw new Error('Missing registered rule')
  return { revision: commit ?? revision, order, files }
}

export function mutate(source, mutation, rule) {
  const copy = structuredClone(source)
  if (mutation === 'disable-rule') {
    const index = copy.order.indexOf(`${rule}.yaml`)
    if (index < 0) throw new Error('Choose a registered --rule to disable')
    copy.order.splice(index, 1)
  } else {
    const targets = {
      'remove-cache': ['bug-hunt-checklist.md', /^- Cache: .+\n/m],
      'remove-counterexample': ['bug-hunt-checklist.md', /Test the strongest counterexample[^.]+\./],
      'remove-consumer': ['bug-hunt-checklist.md', /, and evidence from the affected consumer/],
      'remove-intent': ['bug-hunt-checklist.md', /, including intentional behavior and recovery/],
      'remove-dedup': ['bug-hunt-checklist.md', /Report one comment per independently fixable cause[^.]+\./],
    }
    if (!Object.hasOwn(targets, mutation)) throw new Error('Unknown mutation')
    const [file, pattern] = targets[mutation]
    const key = `${PROMPTS_DIR}/${file}`
    if (copy.files[key].split(pattern).length !== 2) throw new Error('Mutation must match exactly once')
    copy.files[key] = copy.files[key].replace(pattern, '')
  }
  return copy
}

function prepare(dir, source) {
  const rules = path.join(dir, 'rules')
  fs.mkdirSync(rules, { recursive: true })
  for (const [file, text] of Object.entries(source.files)) {
    if (!file.startsWith(`${PROMPTS_DIR}/`)) continue
    const target = path.join(dir, 'review-prompts', file.slice(PROMPTS_DIR.length + 1))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  source.order.forEach((name, i) => fs.writeFileSync(path.join(rules, `${String(i).padStart(3, '0')}-${name}`),
    source.files[`${RULES_DIR}/${name}`]))
  const ruleNames = source.order.map(name => name.slice(0, -5))
  return { dir, rules, ruleNames, hash: digest([source.order, source.files]), revision: source.revision }
}

export function options(args) {
  const string = { type: 'string' }
  const { values: v } = parseArgs({ args, options: {
    baseline: { ...string, default: 'HEAD' }, candidate: { ...string, default: 'working-tree' },
    suite: { ...string, default: 'quick' }, rule: string, mutation: string, repeat: string,
    live: { type: 'boolean' }, provider: { ...string, multiple: true },
    judge: string, effort: { ...string, default: 'medium' }, output: string,
  } })
  const repeat = Number(v.repeat ?? (v.live ? 3 : 1))
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('Use --repeat 1..10')
  if (!['low','medium','high'].includes(v.effort)) throw new Error('Invalid effort')
  if (!v.live && (v.provider || v.judge)) throw new Error('Provider options require --live')
  if (v.live && (!v.provider?.length || !v.judge?.trim())) throw new Error('Live comparisons require --provider name:model and --judge model')
  if (v.mutation && (v.baseline !== 'HEAD' || args.some(s => s === '--baseline' || s.startsWith('--baseline=')))) {
    throw new Error('Mutation baseline is the unmodified candidate; omit --baseline')
  }
  const providers = (v.provider ?? []).map(spec => {
    const match = /^(claude|copilot|antigravity):(\S+)$/.exec(spec)
    if (!match) throw new Error('Expected provider:model')
    return { provider: match[1].toUpperCase(), model: match[2] }
  })
  return { ...v, repeat, providers: v.live ? providers : [{ provider: null, model: null }] }
}

function main(args) {
  const v = options(args)
  const candidate = snapshot(v.candidate)
  const before = v.mutation || v.baseline === v.candidate ? candidate : snapshot(v.baseline)
  const after = v.mutation ? mutate(candidate, v.mutation, v.rule) : candidate
  const current = v.candidate === 'working-tree' ? candidate : snapshot('working-tree')
  for (const name of Object.keys(current.files).filter(f => f.startsWith(`${PROMPTS_DIR}/`))) {
    if (!before.files[name] || !after.files[name]) throw new Error(`Incompatible resource sets: ${name}`)
  }
  const win = process.platform === 'win32'
  run(win ? process.env.ComSpec : './gradlew', [...(win ? ['/d', '/c', '.\\gradlew.bat'] : []),
    '--quiet', ':review-benchmark:comparisonClasspath'], { stdio: ['ignore', 'inherit', 'inherit'] })
  const classpath = fs.readFileSync(path.join(root, 'review-benchmark/build/comparison/classpath.txt'), 'utf8').trim()
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java'
  const worker = (dir, input) => JSON.parse(run(java, ['-Dprpilot.review.reportDropped=true',
    '-Dorg.slf4j.simpleLogger.defaultLogLevel=error', '-cp', dir + path.delimiter + classpath,
    'com.jinloes.prpilot.benchmark.PromptTrial', input], { stdio: ['ignore','pipe','inherit'] }))
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pilot-compare-'))
  try {
    const snapshots = { baseline: prepare(path.join(temp, 'a'), before), candidate: prepare(path.join(temp, 'b'), after) }
    const cases = suiteCases(v.suite, worker(temp, 'fixtures'), v.rule)
    if (!cases.length || new Set(cases.map(c => c.id)).size !== cases.length) throw new Error('Expected unique cases')
    for (const c of cases) {
      if (!c.id || !c.exactAnchors || !Array.isArray(c.expectedKeptAnchors) || !c.diff || !c.primaryResponse) {
        throw new Error(`Incomplete exact fixture: ${c.id}`)
      }
    }
    const report = {
      mode: v.live ? 'live' : 'replay', suite: v.suite, mutation: v.mutation,
      rule: v.rule, corpusHash: digest(cases), engineHead: git('rev-parse', 'HEAD'),
      snapshots: Object.fromEntries(Object.entries(snapshots).map(([key, s]) => [key, { hash: s.hash, revision: s.revision, rules: s.ruleNames }])),
      results: [], harnessHash: digest(git('ls-files', '--cached', '--others', '--exclude-standard', '--',
        'review-engine/src/main/java', 'review-benchmark/src/main/java', 'scripts/compare-prompts.mjs',
        'scripts/prompt-score.mjs', 'scripts/prompt-cases.mjs').split('\n')
        .map(name => [name, fs.readFileSync(path.join(root, name), 'utf8').replaceAll('\r\n', '\n')])),
      interpretation: v.live ? 'Model trials with semantic judge' : 'Recorded pipeline only; wording sensitivity unknown',
    }
    for (const provider of v.providers) {
      const rounds = []
      for (let n = 0; n < v.repeat; n++) {
        const order = n % 2 ? ['candidate','baseline'] : ['baseline','candidate']
        const round = { order }
        for (const key of order) {
          const { rules, dir, ruleNames } = snapshots[key]
          const file = path.join(temp, 'trial.json')
          fs.writeFileSync(file, JSON.stringify({ ...provider, live: !!v.live, judgeModel: v.judge,
            effort: v.effort, cases, rules, ruleNames }), { mode: 0o600 })
          const measured = worker(dir, file)
          if (measured.cases.length !== cases.length || measured.cases.some((c, i) => c.id !== cases[i].id)) throw new Error('Worker corpus mismatch')
          round[key] = measured.cases
        }
        rounds.push(round)
      }
      const score = compare(rounds, v.live)
      if (!v.live && v.mutation && v.mutation !== 'disable-rule') score.warnings.push('Inconclusive: replay cannot test wording')
      report.results.push({ ...provider, effort: v.effort, judge: v.judge, ...score, rounds })
      if (score.baseline.incomplete || score.candidate.incomplete) process.exitCode = 2
      else if (!v.live && rounds.some(round => (v.mutation ? round.baseline : round.candidate).some(c => c.failures.length))) {
        process.exitCode = 1
      }
    }
    console.error(markdown(report))
    const text = JSON.stringify(report, null, 2) + '\n'
    if (v.output) fs.writeFileSync(v.output, text, { flag: 'wx' })
    else process.stdout.write(text)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

if (import.meta.main) main(process.argv.slice(2))
