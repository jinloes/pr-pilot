import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { PROMPTS_DIR, RULES_DIR } from './prompt-budgets.mjs'
import { suiteCases } from './prompt-cases.mjs'
import { compare, markdown } from './prompt-score.mjs'
import { runContracts, contractSummary, validateBuilders } from './prompt-contracts.mjs'

const root = path.resolve(import.meta.dirname, '..')
const registry = 'review-engine/src/main/java/com/jinloes/prpilot/review/LocalReviewRules.java'
const javaRoot = 'review-engine/src/main/java'
const action = 'webview/src/components/ReviewPane/verifyPrompt.ts'
const probes = {
  'remove-index-anchor': ['critique', `${PROMPTS_DIR}/output-contract.md`, ' or NEW n | +text in a contract index'],
  'remove-json-only': ['verify', action, /Return only valid JSON with exactly these fields:(?=\\n' \+\s*'\{"verdict")/],
  'remove-chat-format': ['fix', registry.replace('LocalReviewRules', 'ReviewChatPrompts'), 'For JSON-only requests return the object alone;'],
  'remove-scan-limit': ['chat', registry.replace('LocalReviewRules', 'ReviewChatPrompts'), 'Respect omissions and scan limits;'],
  'remove-omission-accounting': ['chat', registry.replace('LocalReviewRules', 'ReviewChatPrompts'), 'This count includes the '],
  'remove-unclear-keep': ['verify', action, 'For "unclear", always use action "keep"'],
  'remove-missing-target': ['verify', action,
    `      'If the target source is missing, use "unclear" unless direct evidence disproves the claim. ' +\n` +
    `      'Unrelated changes and empty search results are not counterevidence. ' +\n`],
  'remove-edit-check': ['critique', `${PROMPTS_DIR}/output-contract.md`, 'otherwise omit the field, not the supported comment'],
  'remove-zero-drops': ['diagnostic', registry.replace('LocalReviewRules', 'ReviewCritiquePrompts'), 'Use [] for no drops.'],
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const run = (exe, args, options = {}) => execFileSync(exe, args, {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options,
})
const git = (...args) => run('git', ['--no-pager', ...args]).trim()

function harnessHash() {
  const files = git('ls-files', '--cached', '--others', '--exclude-standard', '--',
    'review-benchmark/src/main/java', 'scripts/compare-prompts.mjs', 'scripts/prompt-*.mjs',
    'webview/src/components/ChatPane/structuredResult.ts', 'webview/src/lib/attachPatch.ts').split('\n').sort()
  return digest(files.filter(name => !name.endsWith('.test.mjs')).map(name =>
    [name, fs.readFileSync(path.join(root, name), 'utf8').replaceAll('\r\n', '\n')]))
}

function readSources(commit, names) {
  if (!commit) return names.map(f => fs.readFileSync(path.join(root, f), 'utf8'))
  const blobs = run('git', ['cat-file', '--batch'], {
    input: Buffer.from(names.map(f => `${commit}:${f}\n`).join('')), encoding: null,
  })
  let offset = 0
  return names.map(f => {
    const end = blobs.indexOf(10, offset)
    const size = /^(\w+) blob (\d+)$/.exec(blobs.toString('ascii', offset, end))?.[2]
    if (!size) throw new Error(`Missing blob: ${f}`)
    offset = end + 1 + Number(size) + 1
    if (blobs[offset - 1] !== 10) throw new Error(`Truncated blob: ${f}`)
    return blobs.toString('utf8', end + 1, offset - 1)
  })
}

export function snapshot(revision) {
  const commit = revision === 'working-tree' ? null : git('rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`)
  const paths = [PROMPTS_DIR, RULES_DIR, 'review-engine/src/main/resources/semantic-skills', javaRoot, action]
  const names = (commit ? git('ls-tree', '-r', '--name-only', commit, '--', ...paths)
    : git('ls-files', '--cached', '--others', '--exclude-standard', '--', ...paths))
    .split('\n').filter(f => /\.(md|yaml|java|ts|json)$|\/LICENSE$/.test(f)).sort()
  const contents = readSources(commit, names)
  const files = Object.fromEntries(names.map((f, i) => [f, f.includes('/semantic-skills/')
    ? contents[i] : contents[i].replaceAll('\r\n', '\n')]))
  const registration = files[registry]?.match(/BUILT_IN_RULE_FILES\s*=\s*List\.of\(([^)]*)\)/)?.[1]
  if (!registration) throw new Error(`Cannot identify bundled rules for ${revision}`)
  const order = [...registration.matchAll(/"([\w-]+\.yaml)"/g)].map(m => m[1])
  if (!order.length || order.some(name => !files[`${RULES_DIR}/${name}`])) throw new Error('Missing registered rule')
  return { revision: commit ?? revision, order, files }
}

export function mutate(source, mutation, rule) {
  const copy = structuredClone(source)
  if (Object.hasOwn(probes, mutation)) {
    const [, file, phrase] = probes[mutation]
    if (copy.files[file]?.split(phrase).length !== 2) throw new Error(`Mutation target drift: ${mutation}`)
    copy.files[file] = copy.files[file].replace(phrase, '')
  } else if (mutation === 'disable-rule') {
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

function prepare(dir, source, classpath, javac) {
  const rules = path.join(dir, 'rules')
  fs.mkdirSync(rules, { recursive: true })
  const javaFiles = []
  for (const [file, text] of Object.entries(source.files)) {
    if (file === action) continue
    const relative = file.slice('review-engine/src/main/'.length)
    if (!/^(java|resources)\/[\w./-]+$/.test(relative) || relative.includes('..')) throw new Error(`Invalid source path: ${file}`)
    const target = path.join(dir, relative.replace(/^resources\//, ''))
    if (file.endsWith('.java')) javaFiles.push(target)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, text)
  }
  if (!javaFiles.length) throw new Error(`No engine sources: ${source.revision}`)
  const args = path.join(dir, 'javac.args')
  fs.writeFileSync(args, ['-proc:none', '--release', '21', '-encoding', 'UTF-8', '-cp', classpath, '-d', dir, ...javaFiles]
    .map(arg => JSON.stringify(arg)).join('\n'))
  run(javac, [`@${args}`])
  source.order.forEach((name, i) => fs.writeFileSync(path.join(rules, `${String(i).padStart(3, '0')}-${name}`),
    source.files[`${RULES_DIR}/${name}`]))
  const ruleNames = source.order.map(name => name.slice(0, -5))
  return { dir, rules, ruleNames, action: source.files[action], hash: digest([source.order, source.files]), revision: source.revision }
}

export function options(args) {
  const string = { type: 'string' }
  const { values: v } = parseArgs({ args, options: {
    baseline: { ...string, default: 'HEAD' }, candidate: { ...string, default: 'working-tree' },
    suite: { ...string, default: 'quick' }, rule: string, mutation: string, repeat: string,
    live: { type: 'boolean' }, provider: { ...string, multiple: true },
    case: { ...string, multiple: true }, 'capture-raw': string,
    judge: string, effort: { ...string, default: 'medium' }, output: string, family: string,
  } })
  const repeat = Number(v.repeat ?? (v.live ? 3 : 1))
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error('Use --repeat 1..10')
  if (!['low','medium','high'].includes(v.effort)) throw new Error('Invalid effort')
  if (!v.live && (v.provider || v.judge)) throw new Error('Provider options require --live')
  if ((v.family !== undefined || v.case) && v.suite !== 'contracts') throw new Error('--family and --case require --suite contracts')
  if (v.family === '') throw new Error('Expected a contract family')
  if (v['capture-raw'] !== undefined) {
    if (!v.live || v.suite !== 'contracts') throw new Error('--capture-raw requires --live --suite contracts')
    if (!v['capture-raw']) throw new Error('Missing --capture-raw path')
  }
  if (v.mutation && v.suite === 'contracts') {
    if (!Object.hasOwn(probes, v.mutation)) throw new Error('Expected a contract mutation')
    const family = probes[v.mutation][0]
    if (v.family && v.family !== family) throw new Error(`Mutation requires --family ${family}`)
    v.family = family
  } else if (Object.hasOwn(probes, v.mutation)) throw new Error('Mutation requires --suite contracts')
  if (v.suite === 'contracts' && v.judge) throw new Error('Contracts use deterministic scoring, not --judge')
  if (v.live && (!v.provider?.length || (v.suite !== 'contracts' && !v.judge?.trim()))) throw new Error('Live comparisons require --provider name:model and pipeline trials require --judge model')
  if (v.mutation && (v.baseline !== 'HEAD' || args.some(s => s === '--baseline' || s.startsWith('--baseline=')))) {
    throw new Error('Mutation baseline is the unmodified candidate; omit --baseline')
  }
  const pinned = id => /^[a-z0-9][a-z0-9._:/-]*$/i.test(id) && !/(^|[:/._-])(auto|default|latest)$/i.test(id)
  if (v.judge && !pinned(v.judge)) throw new Error('Pin the judge model')
  const providers = (v.provider ?? []).map(spec => {
    const match = /^(claude|copilot|antigravity):(\S+)$/.exec(spec)
    if (!match || !pinned(match[2])) throw new Error('Expected pinned provider:model')
    return { provider: match[1].toUpperCase(), model: match[2] }
  })
  return { ...v, repeat, providers: v.live ? providers : [{ provider: null, model: null }] }
}

async function main(args) {
  const v = options(args)
  if (v.live && process.env.CI !== undefined) throw new Error('Live comparisons are local only')
  const candidate = snapshot(v.candidate)
  const before = v.mutation || v.baseline === v.candidate ? candidate : snapshot(v.baseline)
  const after = v.mutation ? mutate(candidate, v.mutation, v.rule) : candidate
  if (v.suite === 'contracts') validateBuilders(after.files)
  if (v.output && fs.existsSync(v.output)) throw new Error(`Output already exists: ${v.output}`)
  const harness = harnessHash()
  const win = process.platform === 'win32'
  run(win ? process.env.ComSpec : './gradlew', [...(win ? ['/d', '/c', '.\\gradlew.bat'] : []),
    '--quiet', ':review-benchmark:comparisonClasspath'], { stdio: ['ignore', 'inherit', 'inherit'] })
  const classpath = fs.readFileSync(path.join(root, 'review-benchmark/build/comparison/classpath.txt'), 'utf8').trim()
  const java = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'java.exe' : 'java') : 'java'
  const javac = process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, 'bin', win ? 'javac.exe' : 'javac') : 'javac'
  const worker = (dir, input, mainClass = 'com.jinloes.prpilot.benchmark.PromptTrial') => {
    const privateOutput = v.live && v.suite === 'contracts'
    try {
      return JSON.parse(run(java, ['-Dprpilot.review.reportDropped=true',
        '-Dorg.slf4j.simpleLogger.defaultLogLevel=error', '-cp', dir + path.delimiter + classpath,
        mainClass, input], { stdio: ['ignore', 'pipe', privateOutput ? 'pipe' : 'inherit'] }))
    } catch (error) {
      if (!privateOutput) throw error
      // Node's child-process and JSON errors can include the worker's raw output.
      throw new Error(`Live contract worker failed (${error.status ?? error.name}); output withheld`)
    }
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-pilot-compare-'))
  try {
    const snapshots = { baseline: prepare(path.join(temp, 'a'), before, classpath, javac),
      candidate: prepare(path.join(temp, 'b'), after, classpath, javac) }
    if (v.suite === 'contracts') {
      const result = await runContracts(v, snapshots, worker, temp)
      result.harnessHash = harness
      console.error(contractSummary(result))
      if (result.exitCode) process.exitCode = result.exitCode
      writeReport(v, result)
      return
    }
    const cases = suiteCases(v.suite, worker(snapshots.candidate.dir, 'fixtures'), v.rule)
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
      results: [], harnessHash: harness,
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
    writeReport(v, report)
  } finally {
    fs.rmSync(temp, { recursive: true, force: true })
  }
}

function writeReport(v, report) {
  const text = JSON.stringify(report, null, 2) + '\n'
  if (v.output) fs.writeFileSync(v.output, text, { flag: 'wx' })
  else process.stdout.write(text)
}

if (import.meta.main) await main(process.argv.slice(2))
