// Consistency checks for the repository's Markdown. Every doc must link to files and headings that
// exist and name source files that exist. AGENTS.md, PRODUCT.md, ARCHITECTURE.md, CODEMAP.md, and
// the docs/architecture, docs/codemap and docs/features topic files are also indexed and size-capped.
// scripts/verify.mjs runs these in-process for every change, because moving any file can break a doc.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Agents read larger files in several pieces, so each doc must stay a single read within a 264k
// context-window budget.
export const AGENT_DOC_MAX_BYTES = 20_000
export const AGENT_DOC_WARN_BYTES = 18_500
// Root AGENTS.md is injected into every prompt turn, so keep its token footprint tight.
export const ROOT_AGENTS_MAX_BYTES = 10_000
export const ROOT_AGENTS_WARN_BYTES = 9_200
// Directory AGENTS.md files load alongside edits in that directory; keep them compact overlays.
export const NESTED_AGENTS_MAX_BYTES = 8_000
export const NESTED_AGENTS_WARN_BYTES = 7_000
// Bound the whole agent-doc corpus so topic docs are pruned rather than split indefinitely.
export const AGENT_DOC_CORPUS_MAX_BYTES = 450_000
export const AGENT_DOC_CORPUS_WARN_BYTES = 425_000

// Each topic directory must be reachable from its root doc.
const TOPIC_ROOTS = {
  'docs/architecture': 'ARCHITECTURE.md',
  'docs/codemap': 'CODEMAP.md',
  'docs/features': 'docs/features/README.md',
}
const DECISION_INDEX_HEADING = 'Key design decisions'
const PRODUCT_SECTIONS = [
  'Product vision', 'Target users', 'Product principles', 'Core user journeys',
  'Feature inventory', 'Roadmap', 'Non-goals', 'Success metrics', 'Product decisions',
]
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'coverage'])
// Source files are checked by name alone. Other types need a folder, because docs also name files
// that exist only at runtime, such as `pending-prs.json`.
const CODE_PATH =
  /^(?:(?:[\w.-]+\/)*[\w.-]+\.(?:java|[cm]?js|jsx|tsx?|sh|gradle)|(?:[\w.-]+\/)+[\w.-]+\.(?:md|json|ya?ml|css|html|xml|properties|toml|txt))$/
// Files docs name that are never in this repository: generated output, provider config and examples.
const OUTSIDE_PATHS = new Set([
  '.agents/agents/pr-pilot-reviewer.md', '.agents/hooks.json', '.idea/workspace.xml',
  'Foo.java', 'OuterClass.java', 'b/Foo.java', 'reports/stryker-incremental.json',
])
const LINK = /\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g

function normalize(file) {
  return file.replaceAll('\\', '/').replace(/^\.\//, '')
}

function topicDirOf(file) {
  return Object.keys(TOPIC_ROOTS).find((dir) => {
    const rest = file.startsWith(`${dir}/`) ? file.slice(dir.length + 1) : ''
    return rest.endsWith('.md') && !rest.includes('/')
  })
}

export function isAgentDoc(file) {
  const normalized = normalize(file)
  return (
    normalized === 'AGENTS.md' ||
    normalized === 'PRODUCT.md' ||
    normalized.endsWith('/AGENTS.md') ||
    Object.values(TOPIC_ROOTS).includes(normalized) ||
    topicDirOf(normalized) !== undefined
  )
}

/** GitHub's heading anchor: lowercase, punctuation dropped, each space turned into a hyphen. */
export function githubSlug(heading) {
  return heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '')
    .replaceAll(' ', '-')
}

function blankFencedCode(lines) {
  let fence = null
  return lines.map((line) => {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
      return ''
    }
    if (marker) fence = marker
    return marker ? '' : line
  })
}

function headingsOf(lines) {
  const seen = new Map()
  const headings = []
  for (const [index, line] of lines.entries()) {
    const match = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
    if (!match) continue
    const base = githubSlug(match[2])
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    const slug = count === 0 ? base : `${base}-${count}`
    headings.push({ level: match[1].length, text: match[2], slug, line: index + 1 })
  }
  return headings
}

function linksOf(lines) {
  const text = lines.map((line) => line.replace(/`[^`]*`/g, (span) => ' '.repeat(span.length)))
  const joined = text.join('\n')
  return [...joined.matchAll(LINK)].map((match) => ({
    url: match[1],
    line: joined.slice(0, match.index).split('\n').length,
  }))
}

function codePathsOf(lines) {
  return lines.flatMap((line, index) =>
    [...line.matchAll(/`([^`]+)`/g)]
      .filter((match) => CODE_PATH.test(match[1]) && !match[1].startsWith('./'))
      .map((match) => ({ path: match[1], line: index + 1 })),
  )
}

export function parseMarkdown(text) {
  const lines = blankFencedCode(text.split(/\r?\n/))
  const ids = [...text.matchAll(/\s(?:id|name)="([^"]+)"/g)].map((match) => match[1].toLowerCase())
  return { headings: headingsOf(lines), links: linksOf(lines), codePaths: codePathsOf(lines), ids }
}

function decode(value) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

/** Resolves a link to a repository-relative target, or returns null for an external URL. */
export function resolveLink(fromFile, url) {
  if (/^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith('//')) return null
  const hash = url.indexOf('#')
  const rawPath = decode(hash === -1 ? url : url.slice(0, hash))
  const anchor = hash === -1 ? '' : decode(url.slice(hash + 1)).toLowerCase()
  let target = fromFile
  if (rawPath.startsWith('/')) target = path.posix.normalize(rawPath.slice(1))
  else if (rawPath !== '') {
    target = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), rawPath))
  }
  return { target, anchor }
}

/** Files Git tracks or would track, or every file outside build output when `repoRoot` has no Git. */
export function repositoryFiles(repoRoot) {
  const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: false,
  })
  if (listed.status === 0) {
    return listed.stdout
      .split('\0')
      .filter((file) => file && fs.existsSync(path.join(repoRoot, file)))
      .sort()
  }
  return fs
    .readdirSync(repoRoot, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => normalize(path.relative(repoRoot, path.join(entry.parentPath, entry.name))))
    .filter((file) => !file.split('/').some((part) => SKIP_DIRS.has(part)))
    .sort()
}

/** Markdown under a `src` folder is packaged prompt or skill text, not documentation. */
function isDoc(file) {
  return file.endsWith('.md') && !file.split('/').includes('src')
}

/**
 * Returns a predicate for paths written in docs. Docs may shorten a path, so any file whose path
 * ends with the text matches, and `...` stands for the folders left out.
 */
function pathMatcher(files) {
  const suffixes = new Set()
  for (const file of files) {
    const parts = file.split('/')
    parts.forEach((_, index) => suffixes.add(parts.slice(index).join('/')))
  }
  return (written) => {
    if (OUTSIDE_PATHS.has(written) || written.split('/').some((part) => SKIP_DIRS.has(part))) return true
    if (!written.includes('/.../')) return suffixes.has(written)
    const pattern = written.replaceAll('.', '\\.').replaceAll('/\\.\\.\\./', '/(?:.+/)?')
    const shortened = new RegExp(`(?:^|/)${pattern}$`)
    return files.some((file) => shortened.test(file))
  }
}

function linkProblem(repoRoot, link, resolved, parse) {
  const { target, anchor } = resolved
  if (target === '..' || target.startsWith('../')) return `link ${link.url} leaves the repository`
  if (!fs.existsSync(path.join(repoRoot, target))) return `broken link ${link.url} (no ${target})`
  if (!anchor || !target.endsWith('.md')) return null
  const doc = parse(target)
  const anchors = new Set([...doc.headings.map((heading) => heading.slug), ...doc.ids])
  return anchors.has(anchor) ? null : `broken anchor ${link.url} (no heading #${anchor} in ${target})`
}

function sectionLinks(doc, headingText) {
  const start = doc.headings.find((heading) => heading.level === 2 && heading.text === headingText)
  if (!start) return []
  const end = doc.headings.find((heading) => heading.level <= 2 && heading.line > start.line)
  return doc.links.filter((link) => link.line > start.line && (!end || link.line < end.line))
}

function checkProduct(doc, errors) {
  if (!doc) {
    errors.push('PRODUCT.md: required product guide is missing')
    return
  }
  for (const title of PRODUCT_SECTIONS) {
    const matches = doc.headings.filter(h => h.level === 2 && h.text === title)
    if (matches.length !== 1) errors.push(`PRODUCT.md: expected exactly one "## ${title}" section`)
  }
}

function checkDecisionIndex(docs, errors) {
  const architecture = docs.get('ARCHITECTURE.md')
  if (!architecture) return
  for (const heading of architecture.headings.filter((h) => h.level === 3)) {
    errors.push(
      `ARCHITECTURE.md:${heading.line}: move "### ${heading.text}" into a docs/architecture/*.md ` +
        `topic file and index it under "${DECISION_INDEX_HEADING}"`,
    )
  }
  const counts = new Map()
  for (const link of sectionLinks(architecture, DECISION_INDEX_HEADING)) {
    const resolved = resolveLink('ARCHITECTURE.md', link.url)
    if (!resolved?.anchor) continue
    const key = `${resolved.target}#${resolved.anchor}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const [file, doc] of docs) {
    if (topicDirOf(file) !== 'docs/architecture') continue
    for (const heading of doc.headings.filter((h) => h.level === 3)) {
      const count = counts.get(`${file}#${heading.slug}`) ?? 0
      if (count === 1) continue
      const problem = count === 0 ? 'has no index line' : `has ${count} index lines`
      errors.push(
        `${file}:${heading.line}: "### ${heading.text}" ${problem} under ARCHITECTURE.md ` +
          `"${DECISION_INDEX_HEADING}"`,
      )
    }
  }
}

function checkTopicFilesLinked(docs, errors) {
  for (const [dir, rootFile] of Object.entries(TOPIC_ROOTS)) {
    const root = docs.get(rootFile)
    const linked = new Set(
      (root?.links ?? []).map((link) => resolveLink(rootFile, link.url)?.target).filter(Boolean),
    )
    for (const file of docs.keys()) {
      if (topicDirOf(file) === dir && file !== rootFile && !linked.has(file)) {
        errors.push(`${file}: not linked from ${rootFile}, so agents will not find it`)
      }
    }
  }
}

/**
 * Checks every doc under `repoRoot`. Errors are broken links or anchors, source paths that do not
 * exist, gaps in the ARCHITECTURE.md decision index or topic-file links, and agent docs exceeding
 * their LF-normalized UTF-8 byte budget (`ROOT_AGENTS_MAX_BYTES` for root `AGENTS.md`, `AGENT_DOC_MAX_BYTES` for all others);
 * warnings flag docs approaching the limit (`> AGENT_DOC_WARN_BYTES`).
 */
export function checkAgentDocs(repoRoot) {
  const errors = []
  const warnings = []
  const cache = new Map()
  const parse = (file) => {
    if (!cache.has(file)) {
      const raw = fs.readFileSync(path.join(repoRoot, file), 'utf8')
      const lfBytes = Buffer.byteLength(raw.replaceAll('\r\n', '\n'), 'utf8')
      cache.set(file, { ...parseMarkdown(raw), lfBytes })
    }
    return cache.get(file)
  }
  const files = repositoryFiles(repoRoot)
  const docs = new Map(files.filter(isAgentDoc).map((file) => [file, parse(file)]))
  let totalBytes = 0
  for (const [file, doc] of docs) {
    const size = doc.lfBytes
    totalBytes += size
    const isNestedAgents = file !== 'AGENTS.md' && file.endsWith('/AGENTS.md')
    if (file === 'AGENTS.md') {
      if (size > ROOT_AGENTS_MAX_BYTES) {
        errors.push(
          `${file} is ${size} LF bytes; keep the always-loaded root guide under ` +
            `${ROOT_AGENTS_MAX_BYTES} bytes.`,
        )
      } else if (size > ROOT_AGENTS_WARN_BYTES) {
        warnings.push(
          `${file} is ${size} LF bytes; approaching the ${ROOT_AGENTS_MAX_BYTES}-byte root-guide limit.`,
        )
      }
    } else if (isNestedAgents) {
      if (size > NESTED_AGENTS_MAX_BYTES) {
        errors.push(
          `${file} is ${size} LF bytes; keep nested directory guides under ` +
            `${NESTED_AGENTS_MAX_BYTES} bytes.`,
        )
      } else if (size > NESTED_AGENTS_WARN_BYTES) {
        warnings.push(
          `${file} is ${size} LF bytes; approaching the ${NESTED_AGENTS_MAX_BYTES}-byte nested-guide limit.`,
        )
      }
    } else if (size > AGENT_DOC_MAX_BYTES) {
      errors.push(
        `${file} is ${size} LF bytes; split it so agents can read it in one pass ` +
          `(limit ${AGENT_DOC_MAX_BYTES}).`,
      )
    } else if (size > AGENT_DOC_WARN_BYTES) {
      warnings.push(
        `${file} is ${size} LF bytes; approaching the ${AGENT_DOC_MAX_BYTES}-byte single-read limit.`,
      )
    }
  }
  const pathExists = pathMatcher(files)
  for (const file of files.filter(isDoc)) {
    const doc = parse(file)
    for (const link of doc.links) {
      const resolved = resolveLink(file, link.url)
      const problem = resolved && linkProblem(repoRoot, link, resolved, parse)
      if (problem) errors.push(`${file}:${link.line}: ${problem}`)
    }
    for (const written of doc.codePaths) {
      if (!pathExists(written.path)) errors.push(`${file}:${written.line}: no file matches ${written.path}`)
    }
  }
  if (totalBytes > AGENT_DOC_CORPUS_MAX_BYTES) {
    errors.push(
      `Agent docs total ${totalBytes} LF bytes across ${docs.size} files; prune stale detail to ` +
        `stay within ${AGENT_DOC_CORPUS_MAX_BYTES} bytes.`,
    )
  } else if (totalBytes > AGENT_DOC_CORPUS_WARN_BYTES) {
    warnings.push(
      `Agent docs total ${totalBytes} LF bytes; approaching the ${AGENT_DOC_CORPUS_MAX_BYTES}-byte corpus cap.`,
    )
  }
  checkProduct(docs.get('PRODUCT.md'), errors)
  checkDecisionIndex(docs, errors)
  checkTopicFilesLinked(docs, errors)
  return { errors, warnings }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const { errors, warnings } = checkAgentDocs(repoRoot)
  warnings.forEach((warning) => console.error(`warn: ${warning}`))
  errors.forEach((error) => console.error(`error: ${error}`))
  if (errors.length === 0) {
    console.log(`ok   docs (${warnings.length} warning${warnings.length === 1 ? '' : 's'})`)
  }
  process.exit(errors.length === 0 ? 0 : 1)
}
