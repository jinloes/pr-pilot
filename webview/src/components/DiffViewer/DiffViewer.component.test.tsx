import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LineComment } from '@/bridge/types'
import { AUTOSAVE_DEBOUNCE_MS } from '@/lib/autosave'
import { withAttachedPatch } from '@/lib/attachPatch'
import { normalizeOpenableFilePath } from '../ReviewPane/OrphanComments'
import { DELETE_COMMENT_DESCRIPTION, DiffViewer } from './DiffViewer'

const diff = `diff --git a/src/auth.ts b/src/auth.ts
--- a/src/auth.ts
+++ b/src/auth.ts
@@ -1,1 +1,2 @@
 export const ready = true
+export const accessible = true
diff --git a/src/ui/button.tsx b/src/ui/button.tsx
--- a/src/ui/button.tsx
+++ b/src/ui/button.tsx
@@ -3,1 +3,2 @@
 export function Button() {}
+export function IconButton() {}
`

const comments: LineComment[] = [
  { file: 'src/auth.ts', line: 2, type: 'issue', body: 'Explain the new flag.' },
]

beforeAll(() => {
  Object.defineProperty(window, 'CSS', {
    configurable: true,
    value: { escape: (value: string) => value },
  })
})

describe('DiffViewer', () => {
  let scrollIntoViewSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    scrollIntoViewSpy = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback: FrameRequestCallback) => {
      callback(0)
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows a changed-files tree and keeps the current file visible in the toolbar', () => {
    render(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer diff={diff} comments={comments} />
      </div>,
    )

    expect(screen.getByRole('navigation', { name: 'Review navigation' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'src/auth.ts' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'src/ui/button.tsx' })).toBeVisible()
    expect(screen.getByTestId('diff-current-file-path')).toHaveTextContent('src/auth.ts')
  })

  it('renders nothing for a truly empty diff', () => {
    const { container } = render(<DiffViewer diff="" comments={[]} />)

    expect(container).toBeEmptyDOMElement()
  })

  it('shows an actionable warning and exposes raw content for an unrenderable diff', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    render(<DiffViewer diff="not a unified diff" comments={[]} />)

    expect(screen.getByRole('alert')).toHaveTextContent('PR Pilot could not render this diff')
    fireEvent.click(screen.getByRole('button', { name: 'Copy raw diff' }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('not a unified diff'))
    expect(screen.getByRole('button', { name: 'Copied raw diff' })).toBeVisible()
  })

  it('jumps to the selected file from the tree and updates the current-file indicator', async () => {
    render(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer diff={diff} comments={comments} />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'src/ui/button.tsx' }))

    await waitFor(() => expect(screen.getByTestId('diff-current-file-path')).toHaveTextContent('src/ui/button.tsx'))
    expect(scrollIntoViewSpy).toHaveBeenCalled()
  })

  it('does not jump when comments are replaced without changing the focused index', async () => {
    const firstComment = { file: 'src/auth.ts', line: 2, type: 'issue' as const, body: 'First comment.' }
    const nextComment = { file: 'src/ui/button.tsx', line: 4, type: 'issue' as const, body: 'Next comment.' }
    const { rerender } = render(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer diff={diff} comments={[firstComment, nextComment]} focusedCommentIdx={0} />
      </div>,
    )

    scrollIntoViewSpy.mockClear()
    rerender(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer diff={diff} comments={[nextComment]} focusedCommentIdx={0} />
      </div>,
    )

    await waitFor(() => expect(screen.getByText('Next comment.')).toBeVisible())
    expect(scrollIntoViewSpy).not.toHaveBeenCalled()
  })

  it('scrolls to the focused comment again when a new focus request keeps the same index', () => {
    const { rerender } = render(
      <DiffViewer
        diff={diff}
        comments={comments}
        focusedCommentIdx={0}
        commentFocusRequestId={0}
      />,
    )
    scrollIntoViewSpy.mockClear()

    rerender(
      <DiffViewer
        diff={diff}
        comments={comments}
        focusedCommentIdx={0}
        commentFocusRequestId={1}
      />,
    )

    expect(scrollIntoViewSpy).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }))
  })

  it('sorts findings by severity and focuses the selected inline comment', () => {
    const onFocusComment = vi.fn()
    render(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer
          diff={diff}
          comments={[
            { file: 'src/auth.ts', line: 2, type: 'note', severity: 'nit', body: 'Small cleanup.' },
            { file: 'src/ui/button.tsx', line: 4, type: 'issue', severity: 'blocker', body: 'Broken path.' },
          ]}
          orphanComments={[
            { file: 'src/old.ts', line: 99, type: 'issue', body: 'No longer anchored.' },
          ]}
          focusedCommentIdx={0}
          onFocusComment={onFocusComment}
        />
      </div>,
    )

    fireEvent.click(screen.getByRole('button', { name: /Findings/ }))
    const anchored = screen.getByRole('list', { name: 'Anchored findings' })
    expect(within(anchored).getAllByRole('button')[0]).toHaveAccessibleName(/Blocker issue/)
    expect(screen.getByText('Unanchored')).toBeVisible()

    fireEvent.click(within(anchored).getAllByRole('button')[0])
    expect(onFocusComment).toHaveBeenCalledWith(1)
    expect(scrollIntoViewSpy).toHaveBeenCalled()
  })

  it('expands a truncated diff before scrolling to a selected finding', async () => {
    const changes = Array.from({ length: 501 }, (_, index) => `+export const value${index + 1} = true`).join('\n')
    const largeDiff = [
      'diff --git a/src/large.ts b/src/large.ts',
      '--- a/src/large.ts',
      '+++ b/src/large.ts',
      '@@ -0,0 +1,501 @@',
      changes,
    ].join('\n')
    render(
      <DiffViewer
        diff={largeDiff}
        comments={[{ file: 'src/large.ts', line: 501, type: 'issue', body: 'Last finding.' }]}
        onFocusComment={vi.fn()}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /Findings/ }))
    scrollIntoViewSpy.mockClear()

    fireEvent.click(screen.getByRole('button', { name: /Last finding/ }))

    await waitFor(() => expect(document.getElementById('diff-comment-0')).not.toBeNull())
    expect(scrollIntoViewSpy).toHaveBeenCalled()
  })

  describe('row limit', () => {
    const lines = (name: string) => Array.from({ length: 400 }, (_, index) => `+${name}${index + 1}`).join('\n')
    const twoFileDiff = ['first', 'second'].map((name) => [
      `diff --git a/src/${name}.ts b/src/${name}.ts`,
      `--- a/src/${name}.ts`,
      `+++ b/src/${name}.ts`,
      '@@ -0,0 +1,400 @@',
      lines(name),
    ].join('\n')).join('\n')
    const lateComment: LineComment = { file: 'src/second.ts', line: 390, type: 'issue', body: 'Late finding.' }

    it.each([
      ['there are no comments', []],
      ['the first comment is beyond the limit', [lateComment]],
    ])('draws only the first rows when %s', (_, initialComments) => {
      render(<DiffViewer diff={twoFileDiff} comments={initialComments} focusedCommentIdx={0} commentFocusRequestId={0} />)

      expect(screen.getByText('Showing 500 of 800 changed lines')).toBeVisible()
    })

    it('draws the whole diff once the reviewer moves to a comment beyond the limit', async () => {
      const { rerender } = render(
        <DiffViewer diff={twoFileDiff} comments={[lateComment]} focusedCommentIdx={0} commentFocusRequestId={0} />,
      )
      rerender(<DiffViewer diff={twoFileDiff} comments={[lateComment]} focusedCommentIdx={0} commentFocusRequestId={1} />)

      await waitFor(() => expect(document.getElementById('diff-comment-0')).not.toBeNull())
      expect(screen.queryByText(/^Showing 500 of/)).not.toBeInTheDocument()
    })

    it('draws the whole diff when Find matches a row beyond the limit', async () => {
      render(<DiffViewer diff={twoFileDiff} comments={[]} />)
      fireEvent.click(screen.getByRole('button', { name: 'Find in diff' }))

      fireEvent.change(screen.getByRole('textbox', { name: 'Find in diff' }), { target: { value: 'second390' } })

      await waitFor(() => expect(screen.getByText('1 / 1')).toBeVisible())
      expect(screen.queryByText(/^Showing 500 of/)).not.toBeInTheDocument()
    })

    it('keeps the limit when Find matches only drawn rows', () => {
      render(<DiffViewer diff={twoFileDiff} comments={[]} />)
      fireEvent.click(screen.getByRole('button', { name: 'Find in diff' }))

      fireEvent.change(screen.getByRole('textbox', { name: 'Find in diff' }), { target: { value: 'first390' } })

      expect(screen.getByText('1 / 1')).toBeVisible()
      expect(screen.getByText('Showing 500 of 800 changed lines')).toBeVisible()
    })

    it('stays on a selected file instead of jumping back to the focused comment', async () => {
      const farDiff = `${twoFileDiff}\n${twoFileDiff.replace(/first/g, 'third').replace(/second/g, 'fourth')}`
      render(<DiffViewer diff={farDiff} comments={[lateComment]} focusedCommentIdx={0} commentFocusRequestId={0} />)
      scrollIntoViewSpy.mockClear()

      fireEvent.click(screen.getByRole('button', { name: 'src/fourth.ts' }))

      await waitFor(() => expect(document.getElementById('diff-comment-0')).not.toBeNull())
      expect(scrollIntoViewSpy.mock.contexts.map((element: unknown) => (element as HTMLElement).dataset.filePath))
        .toEqual(['src/fourth.ts'])
    })
  })

  describe('files whose paths overlap', () => {
    const file = (oldPath: string, newPath: string) => [
      `diff --git a/${oldPath} b/${newPath}`,
      ...(oldPath === newPath ? [] : ['similarity index 90%', `rename from ${oldPath}`, `rename to ${newPath}`]),
      `--- a/${oldPath}`,
      `+++ b/${newPath}`,
      '@@ -1,1 +1,2 @@',
      ' const kept = 1',
      '+const added = 2',
    ].join('\n')
    const filesShowing = (text: string) => screen.queryAllByText(text)
      .map((element) => element.closest<HTMLElement>('section')?.dataset.filePath)

    it.each([
      ['another path ends with it', file('app.ts', 'app.ts'), file('src/app.ts', 'src/app.ts'), 'app.ts'],
      ['it is the old name of a renamed file', file('src/a.ts', 'src/b.ts'), file('src/a.ts', 'src/a.ts'), 'src/a.ts'],
    ])('shows a comment only on its own file when %s', (_, first, second, target) => {
      render(<DiffViewer diff={`${first}\n${second}`} comments={[{ file: target, line: 2, type: 'issue', body: 'Only here.' }]} />)

      expect(filesShowing('Only here.')).toEqual([target])
      expect(document.querySelectorAll('.diff-file-tree__meta')).toHaveLength(1)
    })

    it('shows comments that name one file in two ways', () => {
      render(<DiffViewer diff={file('src/app.ts', 'src/app.ts')} comments={[
        { file: 'src/app.ts', line: 1, type: 'issue', body: 'Full path.' },
        { file: 'app.ts', line: 2, type: 'issue', body: 'Short path.' },
      ]} />)

      expect(filesShowing('Full path.')).toEqual(['src/app.ts'])
      expect(filesShowing('Short path.')).toEqual(['src/app.ts'])
    })
  })

  it('does not offer a comment on a deleted line, whose number belongs to other code', () => {
    const replaced = [
      'diff --git a/src/value.ts b/src/value.ts',
      '--- a/src/value.ts',
      '+++ b/src/value.ts',
      '@@ -1,2 +1,2 @@',
      '-const removed = 1',
      ' const kept = 2',
      '+const added = 3',
    ].join('\n')
    render(<DiffViewer diff={replaced} comments={[]} onAddComment={vi.fn()} />)

    expect(screen.getAllByRole('button', { name: /^Add comment on/ }).map((button) => button.getAttribute('aria-label')))
      .toEqual([
        'Add comment on src/value.ts, old line 2',
        'Add comment on src/value.ts, new line 1',
        'Add comment on src/value.ts, new line 2',
      ])
  })

  it('shows an explicit empty state in the findings view', () => {
    render(<DiffViewer diff={diff} comments={[]} />)

    fireEvent.click(screen.getByRole('button', { name: /Findings/ }))

    expect(screen.getByText('No findings in this review.')).toBeVisible()
  })

  it('uses one primary finding label, visible AI actions, and an overflow menu for mutations', async () => {
    const user = userEvent.setup()
    render(
      <DiffViewer
        diff={diff}
        comments={[{
          ...comments[0],
          severity: 'major',
          category: 'security',
          confidence: 'high',
        }]}
        onEditComment={vi.fn()}
        onDeleteComment={vi.fn()}
        onVerifyComment={vi.fn()}
        onSuggestFixComment={vi.fn()}
      />,
    )

    expect(screen.getByText('Major issue')).toBeVisible()
    expect(screen.getByText(/security/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Verify with AI' })).toHaveTextContent('Verify')
    expect(screen.getByRole('button', { name: 'Suggest fix with AI' })).toHaveTextContent('Suggest fix')
    expect(screen.queryByRole('button', { name: 'Edit comment' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'More finding actions' }))
    expect(screen.getByRole('menuitem', { name: 'Edit comment' })).toBeVisible()
    expect(screen.getByRole('menuitem', { name: 'Delete comment' })).toBeVisible()
  })

  it('shows which reviewers found a corroborated finding', async () => {
    const user = userEvent.setup()
    render(<DiffViewer diff={diff} comments={[{ ...comments[0], sources: ['claude-opus', 'gpt-5.5'] }]} />)

    const chip = screen.getByTestId('finding-sources')
    expect(chip).toHaveTextContent('claude-opus + gpt-5.5')
    await user.hover(chip)
    expect((await screen.findAllByText('Found by both reviewers')).length).toBeGreaterThan(0)
  })

  it('shows a single reviewer without the corroboration tooltip', async () => {
    const user = userEvent.setup()
    render(<DiffViewer diff={diff} comments={[{ ...comments[0], sources: ['gpt-5.5'] }]} />)

    const chip = screen.getByTestId('finding-sources')
    expect(chip).toHaveTextContent('gpt-5.5')
    await user.hover(chip)
    expect(screen.queryByText('Found by both reviewers')).not.toBeInTheDocument()
  })

  it('omits the sources chip when a finding has no attribution', () => {
    render(
      <DiffViewer
        diff={diff}
        comments={[{ ...comments[0], sources: [] }, { ...comments[0], line: comments[0].line, sources: null }]}
      />,
    )

    expect(screen.queryByTestId('finding-sources')).not.toBeInTheDocument()
  })

  it('previews a suggested change against the anchored line and removes it on request', async () => {
    const user = userEvent.setup()
    const onRemoveSuggestion = vi.fn()
    render(
      <DiffViewer
        diff={diff}
        comments={[{ ...comments[0], suggestedChange: 'export const accessible = false' }]}
        onRemoveSuggestion={onRemoveSuggestion}
      />,
    )

    const preview = screen.getByRole('region', { name: 'Suggested change' })
    expect(within(preview).getByTestId('suggested-change-before')).toHaveTextContent('export const accessible = true')
    expect(within(preview).getByTestId('suggested-change-after')).toHaveTextContent('export const accessible = false')
    await user.click(within(preview).getByRole('button', { name: 'Remove suggestion' }))
    expect(onRemoveSuggestion).toHaveBeenCalledWith(0)
  })

  it('shows no suggestion block for a finding without one', () => {
    render(<DiffViewer diff={diff} comments={comments} onRemoveSuggestion={vi.fn()} />)

    expect(screen.queryByTestId('suggested-change')).not.toBeInTheDocument()
  })

  describe('placing a chat reply', () => {
    it('opens the clicked line\'s editor prefilled with the reply and finishes placement on Add', async () => {
      const user = userEvent.setup()
      const onAddComment = vi.fn()
      const onDone = vi.fn()
      render(<DiffViewer diff={diff} comments={[]} onAddComment={onAddComment} commentPlacement={{ body: 'Use the filter framework.', onDone }} />)

      expect(screen.getByTestId('comment-placement-banner')).toHaveTextContent('Click a line number')
      await user.click(screen.getByRole('button', { name: 'Add comment on src/auth.ts, new line 2' }))

      const editor = screen.getByRole('textbox', { name: 'Comment on src/auth.ts, line 2' })
      expect(editor).toHaveValue('Use the filter framework.')
      expect(screen.getByTestId('comment-placement-banner')).toHaveTextContent('Edit the chat reply below')
      await user.type(editor, ' Then adapt it.')
      await user.click(screen.getByRole('button', { name: 'Add' }))

      expect(onAddComment).toHaveBeenCalledWith({
        file: 'src/auth.ts',
        line: 2,
        type: 'note',
        body: 'Use the filter framework. Then adapt it.',
      })
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('keeps placement active when the prefilled editor is cancelled, and ends it from the banner', async () => {
      const user = userEvent.setup()
      const onDone = vi.fn()
      render(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} commentPlacement={{ body: 'Reply.', onDone }} />)

      await user.click(screen.getByRole('button', { name: 'Add comment on src/auth.ts, new line 2' }))
      await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('textbox', { name: 'Comment on src/auth.ts, line 2' })).not.toBeInTheDocument()
      expect(onDone).not.toHaveBeenCalled()

      await user.click(screen.getByRole('button', { name: 'Cancel placement' }))
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('ends placement on Escape when no editor is open', async () => {
      const user = userEvent.setup()
      const onDone = vi.fn()
      render(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} commentPlacement={{ body: 'Reply.', onDone }} />)

      await user.keyboard('{Escape}')

      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it('ignores placement while the diff is read-only or cannot add comments', () => {
      const placement = { body: 'Reply.', onDone: vi.fn() }
      const { rerender } = render(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} commentPlacement={placement} readOnly />)
      expect(screen.queryByTestId('comment-placement-banner')).not.toBeInTheDocument()

      rerender(<DiffViewer diff={diff} comments={[]} commentPlacement={placement} />)
      expect(screen.queryByTestId('comment-placement-banner')).not.toBeInTheDocument()
    })

    it('opens an empty editor for an ordinary gutter click', async () => {
      const user = userEvent.setup()
      render(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} />)

      await user.click(screen.getByRole('button', { name: 'Add comment on src/auth.ts, new line 2' }))

      expect(screen.getByRole('textbox', { name: 'Comment on src/auth.ts, line 2' })).toHaveValue('')
    })
  })

  it('renders an attached patch as a collapsed block instead of raw HTML', () => {
    const body = withAttachedPatch('Explain the new flag.', '```diff\n-old line\n+new line\n```')!
    render(<DiffViewer diff={diff} comments={[{ ...comments[0], body }]} />)

    const patch = screen.getByTestId('attached-patch')
    expect(patch.tagName).toBe('DETAILS')
    expect(patch).not.toHaveAttribute('open')
    expect(within(patch).getByText('Suggested patch')).toBeInTheDocument()
    expect(patch).toHaveTextContent('+new line')
    expect(screen.getByText('Explain the new flag.')).toBeVisible()
    expect(screen.queryByText(/<summary>/)).not.toBeInTheDocument()
  })

  it('hides the remove button while the diff is read-only', () => {
    render(
      <DiffViewer
        diff={diff}
        comments={[{ ...comments[0], suggestedChange: 'export const accessible = false' }]}
        onRemoveSuggestion={vi.fn()}
        readOnly
      />,
    )

    expect(screen.getByTestId('suggested-change')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Remove suggestion' })).not.toBeInTheDocument()
  })

  it('explains that a deleted comment is saved by autosave and offers Save now', async () => {
    const user = userEvent.setup()
    const onDeleteComment = vi.fn()
    render(<DiffViewer diff={diff} comments={comments} onEditComment={vi.fn()} onDeleteComment={onDeleteComment} />)

    await user.click(screen.getByRole('button', { name: 'More finding actions' }))
    const deleteItem = screen.getByRole('menuitem', { name: 'Delete comment' })
    expect(deleteItem).toHaveClass('text-status-issue')
    expect(deleteItem).not.toHaveClass('text-destructive')
    await user.click(deleteItem)

    const dialog = await screen.findByRole('alertdialog')
    const seconds = AUTOSAVE_DEBOUNCE_MS / 1000
    expect(within(dialog).getByText(
      `This comment will be removed from your pending GitHub review at the next autosave (within ${seconds} seconds). `
      + 'Use Save now to update GitHub immediately.',
    )).toBeVisible()
    expect(DELETE_COMMENT_DESCRIPTION).toContain(`within ${seconds} seconds`)
    expect(dialog).not.toHaveTextContent('Save the draft to persist the change.')
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))
    expect(onDeleteComment).toHaveBeenCalledOnce()
  })

  it('closes a pending comment editor when the diff becomes read-only', () => {
    const { rerender } = render(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add comment on src/auth.ts, new line 1' }))
    expect(screen.getByRole('textbox', { name: 'Comment on src/auth.ts, line 1' })).toBeVisible()

    rerender(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} readOnly />)

    expect(screen.queryByRole('textbox', { name: 'Comment on src/auth.ts, line 1' })).not.toBeInTheDocument()
  })

  it('makes read-only file sections named keyboard scroll targets and leaves editable sections unfocusable', () => {
    const { rerender } = render(<DiffViewer diff={diff} comments={[]} readOnly />)

    const readOnlySection = screen.getByRole('region', { name: 'src/auth.ts' })
    expect(readOnlySection).toHaveAttribute('tabindex', '0')
    expect(screen.queryByRole('button', { name: /^Add comment on/ })).not.toBeInTheDocument()

    rerender(<DiffViewer diff={diff} comments={[]} onAddComment={vi.fn()} />)

    const editableSection = screen.getByRole('region', { name: 'src/auth.ts' })
    expect(editableSection).not.toHaveAttribute('tabindex')
    expect(within(editableSection).getAllByRole('button', { name: /^Add comment on src\/auth\.ts/ }).length).toBeGreaterThan(0)
  })

  it('updates the current-file indicator while the diff scroll position changes', async () => {
    render(
      <div data-testid="review-scroll-body" style={{ overflowY: 'auto', maxHeight: '400px' }}>
        <DiffViewer diff={diff} comments={comments} />
      </div>,
    )

    const scrollBody = screen.getByTestId('review-scroll-body')
    const firstSection = screen.getByTestId('diff-file-section-0')
    const secondSection = screen.getByTestId('diff-file-section-1')
    const toolbar = screen.getByTestId('diff-current-file').parentElement

    vi.spyOn(scrollBody, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 800,
      height: 400,
      top: 0,
      right: 800,
      bottom: 400,
      left: 0,
      toJSON: () => ({}),
    })
    if (toolbar) {
      vi.spyOn(toolbar, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        width: 800,
        height: 40,
        top: 0,
        right: 800,
        bottom: 40,
        left: 0,
        toJSON: () => ({}),
      })
    }

    let secondTop = 260
    vi.spyOn(firstSection, 'getBoundingClientRect').mockImplementation(() => ({
      x: 0,
      y: -120,
      width: 800,
      height: 220,
      top: -120,
      right: 800,
      bottom: 100,
      left: 0,
      toJSON: () => ({}),
    }))
    vi.spyOn(secondSection, 'getBoundingClientRect').mockImplementation(() => ({
      x: 0,
      y: secondTop,
      width: 800,
      height: 220,
      top: secondTop,
      right: 800,
      bottom: secondTop + 220,
      left: 0,
      toJSON: () => ({}),
    }))

    secondTop = 24
    fireEvent.scroll(scrollBody)

    await waitFor(() => expect(screen.getByTestId('diff-current-file-path')).toHaveTextContent('src/ui/button.tsx'))
  })

  it('exposes comment rationale behind a keyboard-accessible Why disclosure even without confidence', async () => {
    const user = userEvent.setup()
    render(
      <DiffViewer
        diff={diff}
        comments={[
          {
            file: 'src/auth.ts',
            line: 2,
            type: 'issue',
            body: 'Guard the empty state.',
            rationale: 'Line 2 bypasses the check when actions is empty.',
          },
        ]}
      />,
    )

    const whyButton = screen.getByRole('button', { name: 'Why' })
    expect(whyButton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Line 2 bypasses the check when actions is empty.')).not.toBeInTheDocument()

    whyButton.focus()
    await user.keyboard('{Enter}')
    expect(whyButton).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Line 2 bypasses the check when actions is empty.')).toBeVisible()
  })

  it('toggles compact navigation open and collapses it after selecting a file', () => {
    const { container } = render(<DiffViewer diff={diff} comments={comments} />)
    const viewer = container.querySelector('.diff-viewer') as HTMLElement
    vi.spyOn(viewer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 420,
      height: 500,
      top: 0,
      right: 420,
      bottom: 500,
      left: 0,
      toJSON: () => ({}),
    })

    const navBody = container.querySelector('.diff-file-nav__body') as HTMLElement
    expect(navBody).toHaveAttribute('data-compact-collapsed', 'true')

    fireEvent.click(screen.getByRole('button', { name: /^Files/ }))
    expect(navBody).not.toHaveAttribute('data-compact-collapsed')

    fireEvent.click(screen.getByRole('button', { name: 'src/ui/button.tsx' }))
    expect(navBody).toHaveAttribute('data-compact-collapsed', 'true')
  })

  it('invokes onOpenFile from non-deleted file headers and inline findings using resolved display paths', () => {
    const onOpenFile = vi.fn()
    const mixedDiff = `${diff}diff --git a/src/deleted.ts b/src/deleted.ts
deleted file mode 100644
--- a/src/deleted.ts
+++ /dev/null
@@ -1,1 +0,0 @@
-export const obsolete = true
diff --git a/src/empty-deleted.ts b/src/empty-deleted.ts
deleted file mode 100644
index e69de29..0000000
`
    render(
      <DiffViewer
        diff={mixedDiff}
        comments={[
          { file: 'auth.ts', line: 2, type: 'issue', body: 'Anchored via suffix match.' },
        ]}
        onOpenFile={onOpenFile}
        readOnly
      />,
    )

    expect(screen.queryByRole('button', { name: 'Open in editor: src/deleted.ts' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Open in editor: src/empty-deleted.ts' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Open in editor: src/auth.ts' }))
    expect(onOpenFile).toHaveBeenLastCalledWith('src/auth.ts')

    fireEvent.click(screen.getByRole('button', { name: 'Open reviewed version (read-only): src/auth.ts line 2' }))
    expect(onOpenFile).toHaveBeenLastCalledWith('src/auth.ts', 2)
  })

  it('normalizes orphan file paths fail-closed against verified diff entries', () => {
    expect(normalizeOpenableFilePath('./b/src/auth.ts', ['src/auth.ts'])).toBe('src/auth.ts')
    expect(normalizeOpenableFilePath('button.tsx', ['src/auth.ts', 'src/ui/button.tsx'])).toBe('src/ui/button.tsx')
    expect(normalizeOpenableFilePath('b/foo.ts', ['packages/b/foo.ts', 'foo.ts'])).toBe('packages/b/foo.ts')
    expect(normalizeOpenableFilePath('b/foo.ts', ['b/foo.ts', 'foo.ts'])).toBe('b/foo.ts')
    expect(normalizeOpenableFilePath('src/auth.ts', [])).toBeNull()
    expect(normalizeOpenableFilePath('src/not-in-diff.ts', ['src/auth.ts'])).toBeNull()
    expect(normalizeOpenableFilePath('src\\auth.ts', ['src/auth.ts'])).toBeNull()
    expect(
      normalizeOpenableFilePath('src/deleted.ts', [
        { path: 'src/auth.ts', deleted: false },
        { path: 'src/deleted.ts', deleted: true },
      ]),
    ).toBeNull()
    expect(
      normalizeOpenableFilePath('deleted.ts', [
        { path: 'src/deleted.ts', deleted: true },
      ]),
    ).toBeNull()
    expect(
      normalizeOpenableFilePath('foo.ts', [
        { path: 'old/foo.ts', deleted: true },
        { path: 'new/foo.ts', deleted: false },
      ]),
    ).toBeNull()
    expect(normalizeOpenableFilePath('../secret.txt', ['src/auth.ts'])).toBeNull()
    expect(normalizeOpenableFilePath('/etc/passwd', ['src/auth.ts'])).toBeNull()
    expect(normalizeOpenableFilePath('C:\\Windows\\win.ini', ['src/auth.ts'])).toBeNull()
  })
})
