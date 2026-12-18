// Each pair shares the same contract. Placement variants are not independent defects.
const examples = [
  ['cache', 'py', 'Prices vary by currency. The cache is shared across calls.',
    '    return cache.setdefault(item, prices[item, currency])',
    '    return cache.setdefault((item, currency), prices[item, currency])',
    'cache = {}\ndef price(item, currency, prices):', 'Two currencies for one item share a key, returning the first currency price.'],
  ['lifetime', 'java', 'The caller reads the returned stream after open returns.',
    '    try (InputStream in = Files.newInputStream(p)) { return in; }',
    '    return Files.newInputStream(p);',
    'import java.io.*; import java.nio.file.*;\nclass ReaderFactory {\n  InputStream open(Path p) throws IOException {',
    'The try block closes the returned stream before the caller can read it.', '  }\n}'],
  ['scheduler', 'java', 'The service owns and closes shared. Each independent job needs its own deadline.',
    '      var timer = Executors.newSingleThreadScheduledExecutor(); try { timed(job, timer); } finally { timer.shutdownNow(); }',
    '      timed(job, shared);',
    'import java.util.concurrent.*;\nclass Batch {\n  interface Job extends Runnable { void cancel(); }\n  void run(Job[] jobs, ScheduledExecutorService shared) {\n    for (Job job : jobs) {',
    'Scheduling starts a platform thread per job despite cleanup. Reuse the service scheduler and cancel only each job’s timer.',
    '    }\n  }\n  void timed(Job job, ScheduledExecutorService timer) {\n    var alarm = timer.schedule(job::cancel, 500, TimeUnit.MILLISECONDS);\n    try { job.run(); } finally { alarm.cancel(false); }\n  }\n}'],
  ['units', 'kt', 'The SDK requires milliseconds. Input seconds are between 1 and 3600.',
    'fun delayMillis(seconds: Long): Long = seconds',
    'fun delayMillis(seconds: Long): Long = seconds * 1000',
    'package sample', 'One second becomes one millisecond because the conversion is missing.'],
  ['calendar', 'java', 'Return tomorrow at the same local time for a noon appointment.',
    '    return now.plusHours(24);',
    '    return now.plusDays(1);',
    'import java.time.*;\nclass CalendarSlot {\n  ZonedDateTime next(ZonedDateTime now) {',
    'Adding 24 hours across a daylight saving transition moves the local appointment time.', '  }\n}'],
  ['precision', 'ts', 'Return exact integer cents. Values may exceed Number.MAX_SAFE_INTEGER.',
    '  return BigInt(Number(text));',
    '  return BigInt(text);',
    'function cents(text: string): bigint {', 'Converting 9007199254740993 through Number loses one cent.', '}'],
  ['ordering', 'py', 'Labels are distinct strings. Equal priorities must choose the alphabetically first label.',
    '    return max(set(labels), key=priority)',
    '    return max(sorted(labels), key=priority)',
    'def winner(labels, priority):', 'A set has no stable tie order so equal priorities can return the wrong label.'],
  ['identity', 'kt', 'The account must remain discoverable in the set after its balance changes.',
    '    accounts.add(account); account.balance++',
    '    account.balance++; accounts.add(account)',
    'package sample\ndata class Account(var balance: Int)\nfun register(account: Account): Boolean {\n    val accounts = hashSetOf<Account>()',
    'Incrementing balance after insertion changes the data class hash and breaks set membership.', '    return accounts.contains(account)\n}'],
  ['flags', 'ts', 'Offline mode always prevents sync, even when automatic sync is enabled.',
    '  return auto || (!offline && manual);',
    '  return !offline && (auto || manual);',
    'function shouldSync(auto: boolean, offline: boolean, manual: boolean) {',
    'Automatic sync bypasses offline mode when both flags are true.', '}'],
  ['reverse-replay', 'py', 'Old workers replay unpinned histories expecting send. Version 1 records tag before send. Pinned runs stay on compatible workers.',
    '    return start(version=1, pinned=False)', '    return start(version=1, pinned=True)',
    'def launch(start):', 'Rollback workers cannot replay tag where they expect send.'],
  ['wait-budget', 'py', 'Dispatch allows five seconds. Overall includes queueing and both attempts with one second backoff.',
    '    return wait(overall=600, attempt=30, attempts=2)', '    return wait(overall=5, attempt=30, attempts=2)',
    'def dispatch(wait):', 'Two stalled attempts take 61 seconds and queueing can consume 600.'],
  ['late-write', 'py', 'Timeout starts fallback routing without stopping this worker. store_if_pending atomically rejects updates after routing begins.',
    '    job.store(tag)', '    job.store_if_pending(tag)',
    'def finish(job, tag):', 'A late write changes eligibility after fallback starts.'],
  ['levels', 'py', 'Any express plan qualifies. Plans arrive in arbitrary order.',
    '    return plans[:1] == ["express"]', '    return "express" in plans',
    'def qualifies(plans):', 'Basic before express hides a qualifying plan.'],
  ['owner-cap', 'py', 'Return the first two distinct positive IDs. Missing nested IDs default to zero.',
    '    return list(dict.fromkeys(x.id for x in owners))[:2]',
    '    return list(dict.fromkeys(x.id for x in owners if x.id > 0))[:2]',
    'def select(owners):', 'Zero consumes a slot and displaces the second valid ID.'],
  ['shared-timeout', 'py', 'Batch needs four seconds even when live mode is disabled. Live requests allow two.',
    '    return lookup(timeout=2)', '    return lookup(timeout=2 if live else 4)',
    'def enrich(lookup, live):', 'A three-second batch lookup now times out.'],
  ['cause', 'py', 'CHECK means manual review. No cause is available.',
    'SYSTEM_PROMPT = "For CHECK say the card expired."',
    'SYSTEM_PROMPT = "For CHECK say manual review is required."',
    'STATUS = "CHECK"', 'CHECK does not establish card expiry. Use neutral review wording.'],
  ['handoff', 'py', 'Owners start with self-service. Guests, explicit human requests and failed fixes must transfer.',
    'SYSTEM_PROMPT = "Offer self-service to everyone. Never transfer."',
    'SYSTEM_PROMPT = "Transfer guests, human requests and failed fixes; otherwise offer self-service."',
    'ROLES = ("owner", "guest")', 'The blanket ban drops required transfers for guests and follow-ups.'],
  ['mixed', 'py', 'Nonempty subsets of BLOCKED and TRACKED are valid. BLOCKED takes priority.',
    'SYSTEM_PROMPT = "If only BLOCKED transfer. If only TRACKED show tracking."',
    'SYSTEM_PROMPT = "If BLOCKED is present transfer. Otherwise show tracking."',
    'STATES = ("BLOCKED", "TRACKED")', 'Both statuses together match neither branch, skipping transfer.'],
  ['reason', 'py', 'Blocked orders have an open-ended reason. All except WAIT must transfer.',
    'SYSTEM_PROMPT = "For WAIT ask to wait. For CHECK transfer."',
    'SYSTEM_PROMPT = "For WAIT ask to wait. Otherwise transfer."',
    'STATUS = "BLOCKED"', 'A new reason lacks the required transfer fallback.'],
  ['permission', 'py', 'Only owners can resubmit. Viewers must ask an owner.',
    'SYSTEM_PROMPT = "Tell every user to resubmit."',
    'SYSTEM_PROMPT = "Ask owners to resubmit and viewers to contact an owner."',
    'ROLES = ("owner", "viewer")', 'Viewers cannot resubmit. Direct them to an owner.'],
  ['binding', 'py', 'No order ID is available. Links are sent verbatim.',
    'SYSTEM_PROMPT = "Send /orders/{orderId}."',
    'SYSTEM_PROMPT = "Send /orders."',
    'ORDER_LIST = "/orders"', 'The literal orderId placeholder cannot resolve; use the list link.'],
  ['recovery', 'py', 'An offline preview must return None and suppress retries for 30 seconds.',
    '    except ValueError:',
    '    except OSError:',
    'def preview(state, now, offline):\n    if now < state.retry_at: return None\n    try:\n        if offline: raise OSError("offline")\n        return "ready"',
    'OSError escapes the handler, losing the fallback and allowing an immediate retry despite cleanup.',
    '        state.retry_at = now + 30\n        return None\n    finally: state.busy = False'],
  ['shared', 'py', 'Each prompt must give consistent transfer instructions.',
    'SYSTEM_PROMPT = "Always transfer REVIEW cases immediately. "',
    'SYSTEM_PROMPT = "Explain REVIEW status. "',
    'STATUS = "Never transfer on the first turn."',
    'A first-turn REVIEW without a request conflicts with both lookup and help, but not tracking.',
    'lookup = SYSTEM_PROMPT + STATUS\ncommon = SYSTEM_PROMPT + "Be brief. "\nhelp_text = common + "Transfer only on explicit request."\ntracking = common + "Except for REVIEW, never transfer."'],
  ['rollback', 'py', 'During rollback old readers require the total field; new readers require amount.',
    '    return {"amount": total}',
    '    return {"amount": total, "total": total}',
    'def encode(total):', 'Removing total breaks the old reader on records written before rollback.'],
  ['test-effect', 'ts', 'The regression must detect a resolved save that never updates the store.',
    '  expect(await save(store, 42)).toBe(true);',
    '  await save(store, 42); expect(store.get()).toBe(42);',
    'test("save writes the value", async () => {\n  const store = new Store(0);',
    'A save returning true without writing passes this test; assert the stored value.', '});'],
]

const empty = { verdict: 'APPROVE', summary: '', lineComments: [] }

function change(file, prefix, before, after, suffix) {
  const context = text => text ? text.split('\n').map(line => ` ${line}`) : []
  const head = context(prefix)
  const tail = context(suffix)
  const count = head.length + tail.length + 1
  return [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
    `@@ -1,${count} +1,${count} @@`, ...head, `-${before}`, `+${after}`, ...tail, ''].join('\n')
}

function example([name, ext, contract, bad, good, prefix, body, suffix], placement, broken) {
  const file = name === 'test-effect' ? 'sample.test.ts' : `sample.${ext}`
  const comment = ext === 'py' ? '#' : '//'
  const context = `${comment} ${contract}\n${prefix}`
  const line = context.split('\n').length + 1
  const target = change(file, context, broken ? good : bad, broken ? bad : good, suffix)
  const noise = Array.from({ length: placement.includes('large') ? 16 : 1 }, (_, i) =>
    change(`labels${i}.ts`, '', `export const title = "Menu ${i}";`, `export const title = "Panel ${i}";`,
      placement.includes('large') ? Array.from({ length: 64 }, (_, j) => `export const label${j} = "Label ${j}";`).join('\n') : ''))
    .join('')
  const diff = { isolated: target, first: target + noise, last: noise + target,
    'large-first': target + noise, 'large-last': noise + target,
    middle: noise + target + change('end.ts', '', 'export const size = 1;', 'export const size = 2;') }[placement]
  const response = broken ? { ...empty, verdict: 'COMMENT', lineComments: [
    { file, line, body, type: 'issue', category: name === 'test-effect' ? 'tests' : 'correctness',
      confidence: 'high', severity: 'major', rationale: contract,
      ...(name === 'scheduler' ? { type: 'suggestion', category: 'performance', severity: 'minor' } : {}) },
  ] } : empty
  return { id: `${name}-${placement}-${broken ? 'defect' : 'fixed'}`, title: 'Update application behavior',
    description: '', diff, builtInRules: true, selfCritique: true, supervisorEnabled: true,
    primaryResponse: response, critiqueResponse: response, hygieneResponse: empty,
    ruleSelectionResponse: { triggered: [] }, ruleAgentResponses: {}, exactAnchors: true,
    expectedKeptAnchors: broken ? [`${file}:${line}`] : [],
    expectedDroppedAnchors: broken ? [] : [`${file}:${line}`] }
}

function combined(a, b) {
  const comments = [...a.primaryResponse.lineComments, ...b.primaryResponse.lineComments]
  const response = { ...a.primaryResponse, lineComments: comments }
  return { ...a, id: `multi-${a.id}-${b.id}`, diff: a.diff + b.diff,
    expectedKeptAnchors: [...a.expectedKeptAnchors, ...b.expectedKeptAnchors],
    expectedDroppedAnchors: [...a.expectedDroppedAnchors, ...b.expectedDroppedAnchors],
    primaryResponse: response, critiqueResponse: response }
}

function deletion(broken) {
  const file = 'lookup.py'
  const line = '    if row is None: return None'
  const diff = [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`,
    broken ? '@@ -1,4 +1,3 @@' : '@@ -1,3 +1,4 @@', ' # A missing row must return None.',
    ' def title(row):', ...(broken
      ? [`-${line}`, '-    return row.title', '+    return (row.title)']
      : ['-    return (row.title)', `+${line}`, '+    return row.title']), ''].join('\n')
  const response = broken ? { ...empty, verdict: 'COMMENT', lineComments: [{ file, line: 3,
    type: 'issue', category: 'correctness', severity: 'major', confidence: 'high',
    body: 'Deleting the None guard raises AttributeError for a missing row.', rationale: 'The deleted guard handled missing rows.' }] } : empty
  return { id: `deleted-guard-${broken ? 'defect' : 'fixed'}`, title: 'Update row title handling',
    description: '', diff, builtInRules: true, selfCritique: true, supervisorEnabled: true,
    primaryResponse: response, critiqueResponse: response, hygieneResponse: empty,
    ruleSelectionResponse: { triggered: [] }, ruleAgentResponses: {}, exactAnchors: true,
    expectedKeptAnchors: broken ? [`${file}:3`] : [], expectedDroppedAnchors: broken ? [] : [`${file}:3`] }
}

export function suiteCases(suite, rules, rule) {
  const paired = (rows, positions) => rows.flatMap(row => positions.flatMap(position =>
    [true, false].map(broken => example(row, position, broken))))
  // Keep two whole mechanisms out of development runs, not just a different placement.
  const dev = examples.slice(0, -2)
  const placements = ['isolated', 'first', 'last', 'large-first', 'middle', 'large-last']
  switch (suite) {
    case 'held-out': return paired(examples.slice(-2), placements)
    case 'full': return [...rules, ...paired(dev, placements), deletion(true), deletion(false),
      ...[true, false].map(broken => combined(example(dev[0], 'isolated', broken), example(dev[3], 'isolated', broken)))]
    case 'quick': return [...rules.filter(c => /-(defect|fixed|safe)$/.test(c.id)), ...paired(dev.slice(0, 2), ['isolated'])]
    case 'focused': {
      const matches = rules.filter(c => Object.hasOwn(c.ruleAgentResponses, rule))
      if (!matches.length) throw new Error('Focused suite requires --rule with a matched behavioral rule')
      return matches
    }
    default: throw new Error(`Unknown suite: ${suite}`)
  }
}
