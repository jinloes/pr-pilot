// Static guardrails for PR Pilot's hybrid review harness: enforces hard LF-byte ceilings on
// packaged review prompts/checklists/rules and rejects rigid exploration choreography that overrides
// frontier model judgment. Executed in-process by scripts/verify.mjs and tested in CI via
// scripts/prompt-budgets.test.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROMPTS_DIR = 'review-engine/src/main/resources/review-prompts'
export const RULES_DIR = 'review-engine/src/main/resources/review-rules'

export const BUG_HUNT_CHECKLIST_PATH = `${PROMPTS_DIR}/bug-hunt-checklist.md`
export const BUG_HUNT_CHECKLIST_MAX_BYTES = 14_000
export const BUG_HUNT_CHECKLIST_WARN_BYTES = 13_000

export const PROMPT_FILE_MAX_BYTES = 10_500
export const PROMPT_FILE_WARN_BYTES = 9_800

export const TRIGGERED_CHECKLIST_MAX_BYTES = 3_500
export const TRIGGERED_CHECKLIST_WARN_BYTES = 3_100

export const REVIEW_RULE_MAX_BYTES = 6_000
export const REVIEW_RULE_WARN_BYTES = 5_500

export const PROMPT_CORPUS_MAX_BYTES = 72_000
export const PROMPT_CORPUS_WARN_BYTES = 69_000

// Exploration choreography patterns banned across packaged prompts and rules. Keep prompts focused
// on contracts, untrusted-data boundaries, and evidence requirements rather than prescribing fixed
// file-reading rituals or tool-wave counts.
export const BANNED_CHOREOGRAPHY = Object.freeze([
  {
    id: 'blanket-full-file-read',
    pattern: /\bread (?:every|each|all) changed files? in full\b/i,
    reason:
      'blanket full-file read mandates exhaust tool budgets on large PRs; let the model choose targeted reads',
  },
  {
    id: 'sibling-count-recipe',
    pattern: /\b(?:list|read) (?:one|two|three|four|five|\d+) or (?:two|three|four|five|\d+) sibling\b/i,
    reason:
      'prescribing exact sibling file counts is exploration choreography; state the comparison contract instead',
  },
  {
    id: 'declaration-only-recipe',
    pattern: /\bread only their class declarations\b/i,
    reason:
      'prescribing declaration-only reads blocks deeper sibling comparison when needed; state the evidence goal instead',
  },
  {
    id: 'fixed-tool-waves',
    pattern: /\bfocused tool waves\b/i,
    reason:
      'fixed tool-wave prescriptions constrain exploration; expose the session tool/turn budget instead',
  },
])

function normalize(file) {
  return file.replaceAll('\\', '/').replace(/^\.\//, '')
}

export function isPromptResource(file) {
  const normalized = normalize(file)
  return (
    normalized.startsWith(`${PROMPTS_DIR}/`) ||
    normalized.startsWith(`${RULES_DIR}/`)
  )
}

function walkFiles(rootDir, relativeDir) {
  const fullDir = path.join(rootDir, relativeDir)
  if (!fs.existsSync(fullDir)) return []
  const found = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(rootDir, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const rel = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(rel)
      else if (entry.isFile()) found.push(rel)
    }
  }
  walk(relativeDir)
  return found.sort()
}

function limitsForPromptFile(file) {
  if (file === BUG_HUNT_CHECKLIST_PATH) {
    return { max: BUG_HUNT_CHECKLIST_MAX_BYTES, warn: BUG_HUNT_CHECKLIST_WARN_BYTES, label: 'bug-hunt checklist' }
  }
  if (file.startsWith(`${PROMPTS_DIR}/checklists/`)) {
    return { max: TRIGGERED_CHECKLIST_MAX_BYTES, warn: TRIGGERED_CHECKLIST_WARN_BYTES, label: 'triggered checklist' }
  }
  return { max: PROMPT_FILE_MAX_BYTES, warn: PROMPT_FILE_WARN_BYTES, label: 'review prompt' }
}

function checkChoreography(file, text, errors) {
  for (const rule of BANNED_CHOREOGRAPHY) {
    const match = rule.pattern.exec(text)
    if (!match) continue
    const line = text.slice(0, match.index).split('\n').length
    errors.push(`${file}:${line}: banned choreography "${match[0]}" (${rule.id}) — ${rule.reason}.`)
  }
}

export function checkPromptBudgets(repoRoot) {
  const errors = []
  const warnings = []
  const promptFiles = walkFiles(repoRoot, PROMPTS_DIR)
  const ruleFiles = walkFiles(repoRoot, RULES_DIR)

  if (promptFiles.length === 0) {
    errors.push(`No prompt files found under ${PROMPTS_DIR}.`)
    return { errors, warnings }
  }

  let promptCorpusBytes = 0
  for (const file of promptFiles) {
    const normalized = fs.readFileSync(path.join(repoRoot, file), 'utf8').replaceAll('\r\n', '\n')
    const lfBytes = Buffer.byteLength(normalized, 'utf8')
    promptCorpusBytes += lfBytes
    const { max, warn, label } = limitsForPromptFile(file)
    if (lfBytes > max) {
      errors.push(
        `${file} is ${lfBytes} LF bytes (limit ${max} for ${label}); condense prose or move narrow ` +
          `patterns to trigger-gated ${RULES_DIR}/*.yaml.`,
      )
    } else if (lfBytes > warn) {
      warnings.push(`${file} is ${lfBytes} LF bytes; approaching the ${max}-byte ${label} limit.`)
    }
    checkChoreography(file, normalized, errors)
  }

  if (promptCorpusBytes > PROMPT_CORPUS_MAX_BYTES) {
    errors.push(
      `Review prompts total ${promptCorpusBytes} LF bytes across ${promptFiles.length} files ` +
        `(limit ${PROMPT_CORPUS_MAX_BYTES}); prune redundant prose to preserve hybrid prompt focus.`,
    )
  } else if (promptCorpusBytes > PROMPT_CORPUS_WARN_BYTES) {
    warnings.push(
      `Review prompts total ${promptCorpusBytes} LF bytes; approaching the ${PROMPT_CORPUS_MAX_BYTES}-byte corpus cap.`,
    )
  }

  for (const file of ruleFiles) {
    const normalized = fs.readFileSync(path.join(repoRoot, file), 'utf8').replaceAll('\r\n', '\n')
    const lfBytes = Buffer.byteLength(normalized, 'utf8')
    if (lfBytes > REVIEW_RULE_MAX_BYTES) {
      errors.push(
        `${file} is ${lfBytes} LF bytes (limit ${REVIEW_RULE_MAX_BYTES} for review rule); keep rules concise and contract-focused.`,
      )
    } else if (lfBytes > REVIEW_RULE_WARN_BYTES) {
      warnings.push(
        `${file} is ${lfBytes} LF bytes; approaching the ${REVIEW_RULE_MAX_BYTES}-byte review-rule limit.`,
      )
    }
    checkChoreography(file, normalized, errors)
  }

  return { errors, warnings }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { errors, warnings } = checkPromptBudgets(repoRoot)
  warnings.forEach((warning) => console.error(`warn: ${warning}`))
  errors.forEach((error) => console.error(`error: ${error}`))
  if (errors.length === 0) {
    console.log(`ok   prompt budgets (${warnings.length} warning${warnings.length === 1 ? '' : 's'})`)
  }
  process.exit(errors.length === 0 ? 0 : 1)
}
