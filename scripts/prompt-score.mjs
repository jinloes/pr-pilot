const sum = (rows, select) => rows.reduce((n, row) => n + select(row), 0)
const ratio = (n, d) => d ? n / d : null

function percentile(values, fraction) {
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? null
}

function summary(rows, live) {
  const valid = rows.filter(c => !c.incomplete)
  const clean = valid.filter(c => !c.expected)
  const hits = sum(valid, c => c.matches)
  const times = valid.map(c => c.wallMs)
  const stages = rows.flatMap(c => c.stages)
  const calls = Object.groupBy(stages, s => s.stage)
  const rules = new Set(valid.flatMap(c => Object.keys(c.ruleFindings)))
  return {
    completed: valid.length, incomplete: rows.length - valid.length,
    recall: ratio(hits, sum(valid, c => c.expected)),
    precision: ratio(hits, sum(valid, c => c.returned)),
    cleanFalsePositiveRate: ratio(clean.filter(c => c.returned).length, clean.length),
    repeatedAnchors: sum(valid, c => c.duplicates),
    validationLosses: sum(valid, c => c.validationLosses.length),
    medianMs: percentile(times, 0.5), p95Ms: percentile(times, 0.95),
    reviewCalls: live ? stages.length : 0, judgeCalls: sum(rows, c => c.judgeCalls),
    tokens: null, promptBytes: sum(stages, s => s.promptBytes),
    rules: Object.fromEntries([...rules].map(rule => {
      const selected = valid.filter(c => Object.hasOwn(c.ruleFindings, rule))
      const targets = valid.filter(c => c.id.startsWith(`${rule}-`) && c.expected)
      const triggered = targets.filter(c => Object.hasOwn(c.ruleFindings, rule))
      const reported = selected.filter(c => c.ruleFindings[rule] > 0)
      return [rule, { selected: selected.length, reporting: reported.length,
        targetActivation: ratio(triggered.length, targets.length),
        targetDetection: ratio(triggered.filter(c => c.ruleFindings[rule] > 0).length, triggered.length),
        tagRetention: ratio(reported.filter(c => c.retainedRules.includes(rule)).length, reported.length) }]
    })),
    stages: Object.fromEntries(Object.entries(calls).map(([name, entries]) => [name, {
      calls: entries.length, failures: entries.filter(c => !c.succeeded).length,
      medianMs: percentile(entries.map(c => c.elapsedMs), 0.5),
      p95Ms: percentile(entries.map(c => c.elapsedMs), 0.95),
      promptBytes: sum(entries, c => c.promptBytes),
    }])),
  }
}

export function compare(rounds, live) {
  const baseline = summary(rounds.flatMap(r => r.baseline), live)
  const candidate = summary(rounds.flatMap(r => r.candidate), live)
  const pairs = []
  for (const round of rounds) {
    const byId = new Map(round.candidate.map(c => [c.id, c]))
    if (byId.size !== round.baseline.length || byId.size !== round.candidate.length) throw new Error('Unmatched cases')
    for (const a of round.baseline) {
      const b = byId.get(a.id)
      if (!byId.delete(a.id) || a.expected !== b.expected) throw new Error(`Unmatched ${a.id}`)
      if (a.incomplete || b.incomplete) continue
      const lost = a.matchedAnchors.filter(anchor => !b.matchedAnchors.includes(anchor))
      const gained = b.matchedAnchors.filter(anchor => !a.matchedAnchors.includes(anchor))
      const delta = b.matches - a.matches
      const noise = (b.returned - b.matches) - (a.returned - a.matches)
      const outcome = lost.length && gained.length ? 'mixed' : !delta && !noise ? 'tie' : delta >= 0 && noise <= 0 ? 'win'
        : delta <= 0 && noise >= 0 ? 'loss' : 'mixed'
      pairs.push({ id: a.id, outcome, lost, gained, noise, a, b })
    }
  }
  const warnings = []
  if (baseline.incomplete || candidate.incomplete) warnings.push('Incomplete pairs: do not accept this comparison')
  if (!pairs.length) warnings.push('No complete pairs')
  const a = summary(pairs.map(p => p.a), live)
  const b = summary(pairs.map(p => p.b), live)
  for (const metric of ['precision', 'recall']) {
    if (a[metric] != null && b[metric] != null && a[metric] - b[metric] > 0.02000001) warnings.push(`${metric} fell >2pp`)
  }
  if (b.cleanFalsePositiveRate > a.cleanFalsePositiveRate) warnings.push('More noisy controls')
  if (pairs.some(p => p.lost.length)) warnings.push('Previously detected finding lost')
  if (live) {
    for (const [metric, limit] of [['medianMs', 10], ['p95Ms', 15], ['reviewCalls', 15]]) {
      if (a[metric] != null && b[metric] > a[metric] * (1 + limit / 100)) warnings.push(`${metric} increased >${limit}%`)
    }
    if (rounds.length < 3) warnings.push('Fewer than three trials: exploratory only')
  }
  const outcomes = Object.fromEntries(['win','loss','tie','mixed'].map(k => [k, pairs.filter(p => p.outcome === k).length]))
  const stability = Object.entries(Object.groupBy(pairs, p => p.id)).map(([id, trials]) => ({
    id, pairs: trials.length,
    baselinePasses: trials.filter(p => p.a.failures.length === 0).length,
    candidatePasses: trials.filter(p => p.b.failures.length === 0).length,
    gained: trials.flatMap(p => p.gained), lost: trials.flatMap(p => p.lost),
    newNoise: trials.filter(p => p.noise > 0).length,
  }))
  return { baseline, candidate, paired: { baseline: a, candidate: b }, outcomes, stability, warnings }
}

export function markdown(report) {
  const lines = [`### Prompt comparison: ${report.suite} (${report.mode})`, report.interpretation, '']
  for (const result of report.results) {
    const { baseline, candidate } = result.paired
    const label = result.provider ? `${result.provider} ${result.model}` : 'Offline'
    lines.push(`**${label}** — ${result.outcomes.win} wins, ` +
      `${result.outcomes.loss} losses, ${result.outcomes.tie} ties, ${result.outcomes.mixed} mixed; ` +
      `${result.baseline.incomplete + result.candidate.incomplete} incomplete runs.`, '',
      '| Complete pairs | Baseline | Candidate |', '|---|---:|---:|')
    const format = n => n == null ? 'n/a' : Number(n.toFixed(4))
    for (const key of ['recall', 'precision', 'cleanFalsePositiveRate', 'medianMs', 'p95Ms', 'reviewCalls', 'judgeCalls', 'promptBytes']) {
      lines.push(`| ${key} | ${format(baseline[key])} | ${format(candidate[key])} |`)
    }
    lines.push('', ...result.warnings.map(w => `- ${w}`))
    for (const row of result.stability.filter(s => s.lost.length || s.gained.length || s.newNoise)) {
      lines.push(`- ${row.id}: +${row.gained.length} detected, ${row.lost.length} lost, ${row.newNoise} noisier trials`)
    }
    lines.push('')
  }
  return lines.join('\n')
}
