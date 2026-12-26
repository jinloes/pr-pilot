import { isDelete, isInsert } from 'react-diff-view'
import type { ChangeData } from 'react-diff-view'
import type { LineComment } from '@/bridge/types'
import { AUTOSAVE_DEBOUNCE_MS } from '@/lib/autosave'
import { resolveDiffPath } from '@/lib/validateComments'

export type IndexedComment = { comment: LineComment; globalIdx: number }
export type LineCommentMap = Map<number, IndexedComment[]>
export type FileCommentMap = Map<string, LineCommentMap>

export interface PendingNew {
  file: string
  line: number
  rowId: string
  /** Prefilled text when the editor was opened to place a chat reply. */
  initialBody?: string
}

/** A chat reply waiting for the reviewer to click the diff line it belongs on. */
export interface CommentPlacement {
  body: string
  onDone: () => void
}

/** Deletions persist through draft autosave, so the copy follows its debounce. */
export const DELETE_COMMENT_DESCRIPTION = `This comment will be removed from your pending GitHub review at the next `
  + `autosave (within ${AUTOSAVE_DEBOUNCE_MS / 1000} seconds). Use Save now to update GitHub immediately.`

export function findingToneClass(comment: LineComment): string {
  if (comment.severity === 'blocker' || comment.severity === 'major' || comment.type === 'issue') {
    return 'text-status-issue'
  }
  if (comment.severity === 'minor' || comment.type === 'suggestion') return 'text-status-suggestion'
  return 'text-status-note'
}

/** Comments by diff path. A comment that names no single file of the diff is left out. */
export function groupComments(comments: LineComment[], diffPaths: readonly string[]): FileCommentMap {
  const map: FileCommentMap = new Map()
  for (let i = 0; i < comments.length; i++) {
    const c = comments[i]
    const path = resolveDiffPath(c.file, diffPaths)
    if (path === undefined) continue
    if (!map.has(path)) map.set(path, new Map())
    const lineMap = map.get(path)!
    if (!lineMap.has(c.line)) lineMap.set(c.line, [])
    lineMap.get(c.line)!.push({ comment: c, globalIdx: i })
  }
  return map
}

export function newLineOf(change: ChangeData): number | undefined {
  if (isInsert(change)) return change.lineNumber
  if (isDelete(change)) return undefined
  return change.newLineNumber
}

export function oldLineOf(change: ChangeData): number | undefined {
  if (isDelete(change)) return change.lineNumber
  if (isInsert(change)) return undefined
  return change.oldLineNumber
}

export function matchesSearch(change: ChangeData, query: string): boolean {
  return query.length > 0 && change.content.toLowerCase().includes(query.toLowerCase())
}

export function isDeletedDiffFile(file: {
  type: string
  newPath?: string
  oldMode?: string
  newMode?: string
  newRevision?: string
}): boolean {
  return file.type === 'delete'
    || file.newPath === '/dev/null'
    || Boolean(file.oldMode && !file.newMode)
    || Boolean(file.newRevision && /^0+$/.test(file.newRevision))
}

export function isSafeRelativePath(candidate: string): boolean {
  if (!candidate || candidate.length > 4096 || candidate.includes('\0') || candidate.includes('\\')) return false
  if (candidate.startsWith('/') || candidate.endsWith('/') || /^[A-Za-z]:/.test(candidate)) return false
  const segments = candidate.split('/')
  return segments.every((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
}

export function isValidEditorLine(line: number | undefined): line is number {
  return line !== undefined && Number.isInteger(line) && line >= 1 && line <= 10_000_000
}
