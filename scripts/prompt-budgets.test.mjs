import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  BUG_HUNT_CHECKLIST_MAX_BYTES,
  BUG_HUNT_CHECKLIST_PATH,
  BUG_HUNT_CHECKLIST_WARN_BYTES,
  PROMPTS_DIR,
  PROMPT_CORPUS_MAX_BYTES,
  PROMPT_FILE_MAX_BYTES,
  REVIEW_RULE_MAX_BYTES,
  RULES_DIR,
  TRIGGERED_CHECKLIST_MAX_BYTES,
  checkPromptBudgets,
  isPromptResource,
} from './prompt-budgets.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function withPromptTree(files, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-budgets-test-'))
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(root, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, content, 'utf8')
    }
    return run(root)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

test('repository review prompts and rules satisfy hybrid budgets and anti-choreography checks', () => {
  const result = checkPromptBudgets(repoRoot)
  assert.deepEqual(result.errors, [])
})

test('isPromptResource matches packaged prompt and rule resources with POSIX or Windows slashes', () => {
  assert.equal(isPromptResource(`${PROMPTS_DIR}/review-preamble.md`), true)
  assert.equal(isPromptResource(`${RULES_DIR}\\helper-reuse.yaml`), true)
  assert.equal(isPromptResource('docs/architecture/review-pipeline.md'), false)
  assert.equal(isPromptResource('AGENTS.md'), false)
})

test('enforces per-file and corpus LF byte budgets with CRLF normalization', () => {
  withPromptTree(
    {
      [BUG_HUNT_CHECKLIST_PATH]: 'a\r\n'.repeat(Math.ceil((BUG_HUNT_CHECKLIST_WARN_BYTES + 20) / 2)),
      [`${PROMPTS_DIR}/review-preamble.md`]: 'x'.repeat(PROMPT_FILE_MAX_BYTES + 1),
      [`${PROMPTS_DIR}/checklists/ci.md`]: 'y'.repeat(TRIGGERED_CHECKLIST_MAX_BYTES + 1),
      [`${RULES_DIR}/sample.yaml`]: 'z'.repeat(REVIEW_RULE_MAX_BYTES + 1),
    },
    (root) => {
      const { errors, warnings } = checkPromptBudgets(root)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0], /bug-hunt-checklist\.md/)
      assert.equal(errors.length, 3)
      assert.ok(errors.some((e) => e.includes('review-preamble.md')))
      assert.ok(errors.some((e) => e.includes('checklists/ci.md')))
      assert.ok(errors.some((e) => e.includes('sample.yaml')))
    },
  )

  const perFile = PROMPT_FILE_MAX_BYTES - 100
  const count = Math.ceil((PROMPT_CORPUS_MAX_BYTES + 500) / perFile)
  const corpusFiles = {}
  for (let i = 0; i < count; i++) {
    corpusFiles[`${PROMPTS_DIR}/part-${i}.md`] = 'p'.repeat(perFile)
  }
  withPromptTree(corpusFiles, (root) => {
    const { errors } = checkPromptBudgets(root)
    assert.equal(errors.length, 1)
    assert.match(errors[0], /Review prompts total .* LF bytes/)
  })

  withPromptTree(
    { [BUG_HUNT_CHECKLIST_PATH]: 'b'.repeat(BUG_HUNT_CHECKLIST_MAX_BYTES + 1) },
    (root) => {
      const { errors } = checkPromptBudgets(root)
      assert.equal(errors.length, 1)
      assert.match(errors[0], /bug-hunt checklist/)
    },
  )
})

test('flags banned exploration choreography while allowing targeted .proto full-file rule', () => {
  withPromptTree(
    {
      [`${PROMPTS_DIR}/ok.md`]:
        'When reviewing .proto changes, first read each changed .proto file in full in the working directory.\n',
      [`${PROMPTS_DIR}/bad-recall.md`]: 'Line 1\nAlways read every changed file in full before judging.\n',
      [`${PROMPTS_DIR}/bad-pass.md`]:
        'First list two or three sibling files and read only their class declarations.\n',
      [`${RULES_DIR}/bad-rule.yaml`]: 'prompt: 1-3 focused tool waves are sufficient.\n',
    },
    (root) => {
      const { errors } = checkPromptBudgets(root)
      assert.equal(errors.length, 4)
      assert.ok(errors.some((e) => e.includes('bad-recall.md:2') && e.includes('blanket-full-file-read')))
      assert.ok(errors.some((e) => e.includes('bad-pass.md:1') && e.includes('sibling-count-recipe')))
      assert.ok(errors.some((e) => e.includes('bad-pass.md:1') && e.includes('declaration-only-recipe')))
      assert.ok(errors.some((e) => e.includes('bad-rule.yaml:1') && e.includes('fixed-tool-waves')))
      assert.ok(!errors.some((e) => e.includes('ok.md')))
    },
  )
})
