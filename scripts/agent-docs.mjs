// Consistency checks for every AGENTS.md, PRODUCT.md, ARCHITECTURE.md, CODEMAP.md, and
// the docs/architecture and docs/codemap topic files they index. scripts/verify.mjs runs these
// in-process whenever one of those files changes.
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
export const AGENT_DOC_CORPUS_MAX_BYTES = 350_000
export const AGENT_DOC_CORPUS_WARN_BYTES = 325_000

// Each topic directory must be reachable from its root doc.
const TOPIC_ROOTS = { 'docs/architecture': 'ARCHITECTURE.md', 'docs/codemap': 'CODEMAP.md' }
const DECISION_INDEX_HEADING = 'Key design decisions'
const PRODUCT_SECTIONS = [
  'Product vision', 'Target users', 'Product principles', 'Core user journeys',
  'Feature inventory', 'Roadmap', 'Non-goals', 'Success metrics', 'Product decisions',
]
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'out', 'coverage'])
const MAX_DOC_DEPTH = 3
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

export function parseMarkdown(text) {
  const lines = blankFencedCode(text.split(/\r?\n/))
  const ids = [...text.matchAll(/\s(?:id|name)="([^"]+)"/g)].map((match) => match[1].toLowerCase())
  return { headings: headingsOf(lines), links: linksOf(lines), ids }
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

export function listAgentDocs(repoRoot) {
  const found = []
  const walk = (relativeDir, depth) => {
    const entries = fs.readdirSync(path.join(repoRoot, relativeDir), { withFileTypes: true })
    for (const entry of entries) {
      const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        const skip = entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)
        if (!skip && depth < MAX_DOC_DEPTH) walk(relative, depth + 1)
      } else if (entry.isFile() && isAgentDoc(relative)) {
        found.push(relative)
      }
    }
  }
  walk('', 0)
  return found.sort()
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
      if (topicDirOf(file) === dir && !linked.has(file)) {
        errors.push(`${file}: not linked from ${rootFile}, so agents will not find it`)
      }
    }
  }
}

/**
 * Checks every agent doc under `repoRoot`. Errors are broken links or anchors, gaps in the
 * ARCHITECTURE.md decision index or topic-file links, and docs exceeding their LF-normalized UTF-8
 * byte budget (`ROOT_AGENTS_MAX_BYTES` for root `AGENTS.md`, `AGENT_DOC_MAX_BYTES` for all others);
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
  const docs = new Map(listAgentDocs(repoRoot).map((file) => [file, parse(file)]))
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
    for (const link of doc.links) {
      const resolved = resolveLink(file, link.url)
      const problem = resolved && linkProblem(repoRoot, link, resolved, parse)
      if (problem) errors.push(`${file}:${link.line}: ${problem}`)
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
    console.log(`ok   agent docs (${warnings.length} warning${warnings.length === 1 ? '' : 's'})`)
  }
  process.exit(errors.length === 0 ? 0 : 1)
}
