import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider } from '../../i18n/I18nProvider'
import { ReviewPane } from './ReviewPane'
import { MUTATION_WATCHDOG_MS } from './reviewControllerState'
// Vitest collects only *.component.test.* files; this pulls the pure publish-body tests into the run.
import './publishBody.test'
import { diffWithFiles, hostMessage, installHost, loadDraftPresent, outgoingOf, pr } from './reviewPaneTestUtils'

afterEach(() => {
  vi.restoreAllMocks()
  delete (window as unknown as { cefQuery?: unknown }).cefQuery
})

describe('publish review body', () => {
  async function openPublish(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: 'Submit review…' }))
    return screen.getByRole('alertdialog')
  }

  it('requires a matching new save after two failed saves before publishing edits', async () => {
    const user = userEvent.setup()
    const host = installHost()
    render(<ReviewPane pr={pr} />)
    const prKey = 'acme/widget#42'
    const draft = { summary: 'Edited draft.', verdict: 'COMMENT', lineComments: [] }
    const diff = diffWithFiles(1)
    loadDraftPresent(draft, { diff, validationDiff: diff, recoveryPending: true })
    await user.click(screen.getByRole('button', { name: 'Save now' }))
    const fail = (saveId: unknown) => act(() => hostMessage({ type: 'draftSaveError', prKey, saveId, message: 'Offline' }))
    fail(outgoingOf(host, 'saveDraft')[0].saveId)
    await user.click(screen.getByRole('button', { name: 'Retry Save' }))
    const previous = outgoingOf(host, 'saveDraft')[1].saveId
    fail(previous)
    const dialog = await openPublish(user)
    await user.click(within(dialog).getByRole('button', { name: 'Publish as Comment' }))
    const saves = outgoingOf(host, 'saveDraft')
    expect(saves).toHaveLength(3)
    expect(saves[2].result).toMatchObject(draft)
    const ack = (saveId: unknown) => act(() => hostMessage({
      type: 'draftSaved', prKey, saveId, reviewId: 'new', commentsDropped: false,
    }))
    ack(previous)
    expect(outgoingOf(host, 'submitReview')).toHaveLength(0)
    ack(saves[2].saveId)
    expect(outgoingOf(host, 'submitReview')).toHaveLength(1)
  })

  it('does not offer a default approval when a submit error has no review', () => {
    installHost()
    render(<ReviewPane pr={pr} />)
    act(() => hostMessage({ type: 'reviewSubmitError', prKey: 'acme/widget#42', message: 'No draft' }))
    expect(screen.getByText('No draft')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Submit review…' })).not.toBeInTheDocument()
  })

  it.each(['submit', 'save'])('restores the raw attempt after %s failure but requires fresh consent', async (failure) => {
    const user = userEvent.setup()
    const host = installHost()
    render(<ReviewPane pr={pr} />)
    const draft = { summary: 'Review.', verdict: 'APPROVE', lineComments: [] }
    const key = { prKey: 'acme/widget#42' }
    loadDraftPresent(draft, { diff: 'not a diff', validationDiff: 'not a diff', recoveryPending: failure === 'save' })
    const dialog = await openPublish(user)
    await user.click(within(dialog).getByRole('radio', { name: 'Request changes' }))
    await user.type(within(dialog).getByRole('textbox'), ' Please revise. ')
    await user.click(within(dialog).getByRole('checkbox'))
    await user.click(within(dialog).getByRole('button', { name: 'Publish as Request changes' }))
    if (failure === 'save') {
      const saves = outgoingOf(host, 'saveDraft')
      expect(saves).toHaveLength(1)
      act(() => hostMessage({ type: 'draftSaveError', ...key, saveId: saves[0].saveId, message: 'Save failed' }))
    } else {
      act(() => hostMessage({ type: 'reviewSubmitError', ...key, message: 'Timed out' }))
    }
    const retry = await openPublish(user)
    expect(within(retry).getByRole('radio', { name: 'Request changes' })).toBeChecked()
    expect(within(retry).getByRole('textbox')).toHaveValue(' Please revise. ')
    expect(within(retry).getByText(/Previous attempt restored/)).toBeVisible()
    expect(within(retry).getByRole('checkbox')).not.toBeChecked()
    expect(within(retry).getByRole('button', { name: 'Publish as Request changes' })).toBeDisabled()
    expect(outgoingOf(host, 'submitReview')).toHaveLength(failure === 'save' ? 0 : 1)
    await user.keyboard('{Escape}')
    expect(within(await openPublish(user)).queryByText(/Previous attempt restored/)).not.toBeInTheDocument()
  })

  it('restores a deliberately empty body after timeout, but never across replacement or PR change', () => {
    vi.useFakeTimers()
    try {
      const host = installHost()
      const { rerender } = render(<ReviewPane pr={pr} />)
      const diff = diffWithFiles(1)
      const draft = { verdict: 'COMMENT', summary: 'Review.', lineComments: [
        { file: 'src/file-0.ts', line: 1, type: 'note', body: 'Note.' },
      ] }
      loadDraftPresent(draft, { diff, validationDiff: diff })
      const open = () => fireEvent.click(screen.getByRole('button', { name: 'Submit review…' }))
      const body = () => screen.getByRole('textbox', { name: 'Review body' })
      open()
      expect(body()).not.toHaveValue('')
      fireEvent.change(body(), { target: { value: '' } })
      fireEvent.click(screen.getByRole('button', { name: 'Publish as Comment' }))
      act(() => { vi.advanceTimersByTime(MUTATION_WATCHDOG_MS) })
      open()
      expect(body()).toHaveValue('')
      expect(outgoingOf(host, 'submitReview')).toHaveLength(1)
      loadDraftPresent(draft, { diff, validationDiff: diff })
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
      open()
      expect(body()).not.toHaveValue('')
      fireEvent.change(body(), { target: { value: 'Private to this PR' } })
      fireEvent.click(screen.getByRole('button', { name: 'Publish as Comment' }))
      act(() => hostMessage({ type: 'reviewSubmitError', message: 'Retry' }))
      rerender(<ReviewPane pr={{ ...pr, number: 43 }} />)
      loadDraftPresent(draft, { prKey: 'acme/widget#43', diff, validationDiff: diff })
      open()
      expect(body()).not.toHaveValue('Private to this PR')
      expect(screen.queryByText(/Previous attempt restored/)).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([320, 1100])('repeats only current incomplete checks in the accessible publish description at %i', async (width) => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(width)
    const user = userEvent.setup()
    const host = installHost()
    render(<ReviewPane pr={pr} />)
    const diff = width === 320 ? 'not a diff' : diffWithFiles(1)
    const draft = { summary: 'Review.', verdict: 'APPROVE', lineComments: [] }
    const key = { prKey: 'acme/widget#42' }
    act(() => {
      for (const message of ['Hygiene pass failed; continuing', 'Hygiene pass failed; retry', 'Final validation failed; skipped']) {
        hostMessage({ type: 'reviewGenerating', ...key, message })
      }
      hostMessage({ type: 'reviewResult', ...key, result: draft, diff, validationDiff: diff })
    })
    await waitFor(() => expect(outgoingOf(host, 'saveDraft')).toHaveLength(1))
    act(() => hostMessage({ type: 'draftSaved', ...key, saveId: outgoingOf(host, 'saveDraft')[0].saveId, reviewId: 'draft-2', commentsDropped: false }))
    const dialog = await openPublish(user)
    expect(dialog).toHaveAccessibleDescription(/pending GitHub review.*Incomplete checks: Hygiene, Final validation\./)
    expect(within(dialog).getByText(/^Incomplete checks:/)).toBeVisible()
    if (width === 320) {
      expect(within(dialog).getByRole('checkbox')).not.toBeChecked()
      await user.click(within(dialog).getByRole('checkbox'))
    } else {
      expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
    }
    await user.click(within(dialog).getByRole('button', { name: 'Publish as Approve' }))
    expect(outgoingOf(host, 'submitReview')).toEqual([expect.objectContaining({ comment: '' })])
    act(() => hostMessage({ type: 'reviewSubmitted', ...key }))
    loadDraftPresent(draft, { diff, validationDiff: diff })
    const next = await openPublish(user)
    expect(within(next).queryByText(/^Incomplete checks:/)).not.toBeInTheDocument()
    expect(within(next).queryByText(/Previous attempt restored/)).not.toBeInTheDocument()
  })

  it('prefills a comment count instead of the summary and publishes the edited text', async () => {
    const user = userEvent.setup()
    const cefQuery = installHost()
    render(<ReviewPane pr={pr} />)
    const diff = diffWithFiles(1)
    loadDraftPresent({
      summary: '## Overview\nA long generated summary.',
      verdict: 'COMMENT',
      lineComments: [
        { file: 'src/file-0.ts', line: 1, type: 'note', body: 'First finding.' },
        { file: 'src/file-0.ts', line: 2, type: 'note', body: 'Second finding.' },
      ],
    }, { diff, validationDiff: diff })

    const dialog = await openPublish(user)
    expect(within(dialog).getByTestId('publish-dialog-body')).toHaveClass('overflow-y-auto')
    const body = within(dialog).getByRole('textbox', { name: 'Review body' })
    expect(body).toHaveValue('Left 2 comments.')
    expect(body).toHaveAccessibleDescription(
      "Published as the review's main comment. It starts with a short comment count; edit or clear it.",
    )
    expect(within(dialog).queryByText('Final review body (optional)')).not.toBeInTheDocument()
    await user.clear(body)
    await user.type(body, 'A couple of comments.')
    await user.click(within(dialog).getByRole('button', { name: 'Publish as Comment' }))

    expect(outgoingOf(cefQuery, 'submitReview')).toEqual([
      expect.objectContaining({ verdict: 'COMMENT', comment: 'A couple of comments.' }),
    ])
  })

  it('starts empty and warns about the canned fallback when there is nothing else to publish', async () => {
    const user = userEvent.setup()
    const cefQuery = installHost()
    render(<I18nProvider><ReviewPane pr={pr} /></I18nProvider>)
    loadDraftPresent({ summary: 'Looks good.', verdict: 'APPROVE', lineComments: [] })

    const dialog = await openPublish(user)
    expect(within(dialog).getByRole('status'))
      .toHaveTextContent('The review body is empty, so PR Pilot will publish “Looks good to me!”.')
    await user.click(within(dialog).getByRole('radio', { name: 'Request changes' }))
    expect(within(dialog).getByRole('status'))
      .toHaveTextContent('The review body is empty, so PR Pilot will publish “Requesting changes.”.')
    await user.click(within(dialog).getByRole('radio', { name: 'Approve (suggested)' }))
    await user.click(within(dialog).getByRole('button', { name: 'Publish as Approve' }))

    expect(outgoingOf(cefQuery, 'submitReview')).toEqual([expect.objectContaining({ comment: '' })])
  })

  it('previews general notes and unanchored comments and counts only inline comments', async () => {
    const user = userEvent.setup()
    installHost()
    render(<ReviewPane pr={pr} />)
    const diff = diffWithFiles(1)
    loadDraftPresent({
      summary: 'Summary.',
      verdict: 'COMMENT',
      lineComments: [
        { file: '', line: 1, type: 'note', body: 'Overall, tidy change.' },
        { file: 'src/file-0.ts', line: 0, type: 'note', body: 'About the whole file.' },
        { file: 'src/file-0.ts', line: 1, type: 'issue', body: 'Inline finding.' },
        { file: 'src/missing.ts', line: 99, type: 'issue', body: 'Detached finding.' },
      ],
    }, { diff, validationDiff: diff })

    const dialog = await openPublish(user)
    expect(dialog).toHaveTextContent('This will publish the pending GitHub review with 1 inline comment.')
    const region = within(dialog).getByRole('region', { name: 'Also published in the review body' })
    expect(region).toHaveAttribute('tabindex', '0')
    expect(within(region).getByText('General Notes:')).toBeVisible()
    expect(within(region).getByText('Overall, tidy change.')).toBeVisible()
    expect(within(region).getByText('src/file-0.ts')).toHaveClass('font-mono')
    expect(region).toHaveTextContent('About the whole file.')
    expect(within(region).getByText('Comments not attached inline (invalid diff positions):')).toBeVisible()
    expect(within(region).getByText('src/missing.ts:99')).toHaveClass('font-mono')
    expect(region).toHaveTextContent('Detached finding.')
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument()
    await user.clear(within(dialog).getByRole('textbox', { name: 'Review body' }))
    expect(within(dialog).queryByRole('status')).not.toBeInTheDocument()
  })

  it('discards edits on cancel and prefills the comment count again on the next open', async () => {
    const user = userEvent.setup()
    installHost()
    render(<ReviewPane pr={pr} />)
    const diff = diffWithFiles(1)
    loadDraftPresent({
      summary: 'Generated summary.',
      verdict: 'COMMENT',
      lineComments: [{ file: 'src/file-0.ts', line: 1, type: 'issue', body: 'Inline finding.' }],
    }, { diff, validationDiff: diff })

    let dialog = await openPublish(user)
    const body = within(dialog).getByRole('textbox', { name: 'Review body' })
    await user.clear(body)
    await user.type(body, 'My own words')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    dialog = await openPublish(user)
    expect(within(dialog).getByRole('textbox', { name: 'Review body' })).toHaveValue('Left 1 comment.')
  })

  it('mentions comments moved into the body by a save until a new draft loads', async () => {
    const user = userEvent.setup()
    const cefQuery = installHost()
    render(<ReviewPane pr={pr} />)
    const diff = diffWithFiles(1)
    act(() => {
      hostMessage({
        type: 'reviewResult',
        prKey: 'acme/widget#42',
        result: {
          summary: 'Summary.',
          verdict: 'COMMENT',
          lineComments: [{ file: 'src/file-0.ts', line: 1, type: 'issue', body: 'Inline finding.' }],
        },
        diff,
        validationDiff: diff,
      })
    })
    const save = await waitFor(() => {
      const [message] = outgoingOf(cefQuery, 'saveDraft')
      expect(message).toBeDefined()
      return message
    })
    act(() => {
      hostMessage({
        type: 'draftSaved',
        prKey: 'acme/widget#42',
        saveId: save.saveId,
        reviewId: 'draft-2',
        commentsDropped: true,
      })
    })

    const dialog = await openPublish(user)
    expect(within(dialog).getByRole('region', { name: 'Also published in the review body' }))
      .toHaveTextContent('Comments GitHub could not place inline when this draft was saved are also included.')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    loadDraftPresent({ summary: 'Summary.', verdict: 'COMMENT', lineComments: [] })
    const reopened = await openPublish(user)
    expect(within(reopened).queryByRole('region', { name: 'Also published in the review body' })).not.toBeInTheDocument()
  })

  it('tells the reviewer that an imported draft keeps its GitHub body text', async () => {
    const user = userEvent.setup()
    installHost()
    render(<ReviewPane pr={pr} />)
    loadDraftPresent({ summary: '', verdict: 'COMMENT', lineComments: [] }, { importedFromGitHub: true })

    const dialog = await openPublish(user)
    expect(within(dialog).getByRole('region', { name: 'Also published in the review body' }))
      .toHaveTextContent("Text already in the GitHub draft's review body is kept.")
  })
})
