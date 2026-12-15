import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi, type Mock } from 'vitest'
import type { ExampleFixResult, VerifyResult } from './structuredResult'
import type { PR } from '../../bridge/types'
import { MAX_ATTACHED_PATCH_CHARS } from '@/lib/attachPatch'
import { ChatPane } from './ChatPane'

const pr: PR = {
  number: 42,
  title: 'Improve chat layout',
  owner: 'acme',
  repo: 'widget',
  author: 'octocat',
  createdAt: '2026-07-15T00:00:00Z',
  htmlUrl: 'https://github.com/acme/widget/pull/42',
  isDraft: false,
  hasReviewDraft: false,
  reviewStatus: 'UNREVIEWED',
}

describe('ChatPane', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('leaves Enter to the input method during conversion %j', (native) => {
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    render(<ChatPane pr={pr} selectedContext="selected code" />)
    const input = screen.getByRole('textbox')
    fireEvent.compositionStart(input)
    fireEvent.change(input, { target: { value: 'draft' } })
    expect(fireEvent.keyDown(input, { key: 'Enter', ...native })).toBe(true)
    expect(input).toHaveValue('draft')
    fireEvent.compositionEnd(input)
    expect(fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })).toBe(true)
    expect(cefQuery).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(cefQuery).toHaveBeenCalledTimes(1)
    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).toMatchObject({ question: 'draft', context: 'selected code' })
  })

  it('keeps an empty flexible message region so the composer can remain bottom-aligned', () => {
    render(<ChatPane pr={pr} />)

    expect(screen.getByTestId('chat-messages')).toHaveClass('flex-1', 'min-h-0', 'overflow-y-auto')
    expect(screen.getByRole('textbox', { name: 'Ask about this pull request' })).toBeVisible()
  })

  it('scrolls verification messages within the chat region', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    const onPendingMessageSent = vi.fn()
    const { rerender } = render(<ChatPane pr={pr} />)
    const messages = screen.getByTestId('chat-messages')
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 120 })

    rerender(
      <ChatPane
        pr={pr}
        pendingMessage={{ q: 'Verify this review comment', ctx: '', id: 456 }}
        onPendingMessageSent={onPendingMessageSent}
      />,
    )

    await waitFor(() => expect(messages.scrollTop).toBe(120))
    expect(onPendingMessageSent).toHaveBeenCalledTimes(1)
  })

  it('sends a pending message with its attachment location', async () => {
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    const location = { file: 'src/A.ts', startLine: 7, endLine: 7 }

    render(
      <ChatPane
        pr={pr}
        pendingMessage={{ q: 'Verify', ctx: '<draft_comment>x</draft_comment>', location, id: 321 }}
      />,
    )

    await waitFor(() => expect(cefQuery).toHaveBeenCalledTimes(1))
    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).toMatchObject({
      type: 'askClaude',
      context: '<draft_comment>x</draft_comment>',
      contextLocation: location,
      question: 'Verify',
    })
  })

  it('sends the selected text with its location and shows where it came from', async () => {
    const user = userEvent.setup()
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    const location = { file: 'src/A.ts', startLine: 3, endLine: 5 }

    render(<ChatPane pr={pr} selectedContext="const x = 1" selectedContextLocation={location} />)

    expect(screen.getByText('src/A.ts:3-5')).toBeVisible()
    await user.type(screen.getByRole('textbox', { name: 'Ask about this pull request' }), 'Why?{Enter}')

    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).toMatchObject({
      type: 'askClaude',
      context: 'const x = 1',
      contextLocation: location,
      question: 'Why?',
    })
  })

  it('omits the location when nothing is selected', async () => {
    const user = userEvent.setup()
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })

    render(<ChatPane pr={pr} selectedContextLocation={{ file: 'src/A.ts' }} />)
    await user.type(screen.getByRole('textbox', { name: 'Ask about this pull request' }), 'Why?{Enter}')

    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).not.toHaveProperty('contextLocation')
  })

  it('displays concise displayText in the user bubble while sending the full prompt question to the host', async () => {
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    const rawPrompt = 'Verify whether the draft review comment is supported. {"verdict":"valid|invalid|unclear"}'

    render(
      <ChatPane
        pr={pr}
        pendingMessage={{
          q: rawPrompt,
          displayText: 'Verify comment on src/A.ts:7',
          independentVerification: true,
          ctx: '<draft_comment>x</draft_comment>',
          id: 789,
        }}
      />,
    )

    await waitFor(() => expect(cefQuery).toHaveBeenCalledTimes(1))
    expect(screen.getByText('Verify comment on src/A.ts:7')).toBeVisible()
    expect(screen.queryByText(/verdict.*valid\|invalid\|unclear/)).not.toBeInTheDocument()
    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).toMatchObject({
      type: 'askClaude',
      question: rawPrompt,
      independentVerification: true,
    })
  })

  it('sends each pending verification message only once', async () => {
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    const onPendingMessageSent = vi.fn()
    const pendingMessage = {
      q: 'Verify this review comment',
      ctx: '',
      id: 123,
    }

    render(
      <ChatPane
        pr={pr}
        pendingMessage={pendingMessage}
        onPendingMessageSent={onPendingMessageSent}
      />,
    )

    await waitFor(() => expect(cefQuery).toHaveBeenCalledTimes(1))
    expect(onPendingMessageSent).toHaveBeenCalledTimes(1)
    expect(screen.getByText(pendingMessage.q)).toBeVisible()
    expect(JSON.parse(cefQuery.mock.calls[0][0].request)).toMatchObject({
      type: 'askClaude',
      context: '',
      question: pendingMessage.q,
    })

    act(() => {
      const hostWindow = window as unknown as {
        __handleMessage: (message: unknown) => void
      }
      hostWindow.__handleMessage({
        protocolVersion: 1,
        type: 'chatResponse',
        prKey: 'acme/widget#42',
        response: 'Confirmed',
      })
    })

    await screen.findByText('Confirmed')
    expect(cefQuery).toHaveBeenCalledTimes(1)
    expect(onPendingMessageSent).toHaveBeenCalledTimes(1)
  })

  it('retains verification context while pending and after the response', async () => {
    const cefQuery = vi.fn()
    Object.assign(window, { cefQuery })
    const view = render(
      <ChatPane
        pr={pr}
        contextSummary={['PR title/body', 'diff']}
        pendingMessage={{
          q: 'Verify this review comment',
          ctx: 'focused context',
          id: 124,
          contextSummary: ['draft comment', 'diff excerpt', 'PR worktree (read-only)'],
        }}
        onPendingMessageSent={vi.fn()}
      />,
    )

    const focusedContext = 'Context: draft comment, diff excerpt, PR worktree (read-only)'
    expect(await screen.findByText(focusedContext)).toBeVisible()
    view.rerender(<ChatPane pr={pr} contextSummary={['PR title/body', 'diff']} />)
    expect(screen.getByText(focusedContext)).toBeVisible()

    act(() => {
      const hostWindow = window as unknown as {
        __handleMessage: (message: unknown) => void
      }
      hostWindow.__handleMessage({
        protocolVersion: 1,
        type: 'chatResponse',
        prKey: 'acme/widget#42',
        response: 'Confirmed',
      })
    })

    expect(await screen.findByText('Confirmed')).toBeVisible()
    expect(screen.getByText(focusedContext)).toBeVisible()
  })

  it('renders a structured verify-comment response as a card instead of raw JSON', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    render(<ChatPane pr={pr} />)

    act(() => {
      const hostWindow = window as unknown as {
        __handleMessage: (message: unknown) => void
      }
      hostWindow.__handleMessage({
        protocolVersion: 1,
        type: 'chatResponse',
        prKey: 'acme/widget#42',
        response: JSON.stringify({
          verdict: 'invalid',
          why: 'The diff shows the null check already exists at line 12.',
          evidence: ['src/value.ts:12', 'src/value.ts:readValue'],
          action: 'revise',
          replacementComment: 'This check is redundant with the guard added above.',
        }),
      })
    })

    expect(await screen.findByText('Invalid')).toBeVisible()
    expect(screen.getByText(/Suggested action: Revise/)).toBeVisible()
    expect(screen.getByText('The diff shows the null check already exists at line 12.')).toBeVisible()
    expect(screen.getByText('Evidence checked')).toBeVisible()
    expect(screen.getByText('src/value.ts:12')).toBeVisible()
    expect(screen.getByText('src/value.ts:readValue')).toBeVisible()
    expect(screen.getByText('This check is redundant with the guard added above.')).toBeVisible()
    expect(screen.queryByText(/"verdict":"invalid"/)).not.toBeInTheDocument()
  })

  it('renders structured JSON as a card while still streaming, instead of raw JSON with a blinking cursor', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    render(<ChatPane pr={pr} />)

    const fullJson = JSON.stringify({
      verdict: 'valid',
      why: 'Supported by the diff.',
      action: 'keep',
      replacementComment: null,
    })

    act(() => {
      const hostWindow = window as unknown as {
        __handleMessage: (message: unknown) => void
      }
      hostWindow.__handleMessage({
        protocolVersion: 1,
        type: 'chatChunk',
        prKey: 'acme/widget#42',
        chunk: fullJson,
      })
    })

    expect(await screen.findByText('Valid')).toBeVisible()
    expect(screen.getByText('Supported by the diff.')).toBeVisible()
    expect(screen.queryByText(/"verdict":"valid"/)).not.toBeInTheDocument()
  })

  function pushHostMessage(message: Record<string, unknown>) {
    act(() => {
      const hostWindow = window as unknown as { __handleMessage: (message: unknown) => void }
      hostWindow.__handleMessage({ protocolVersion: 1, prKey: 'acme/widget#42', ...message })
    })
  }

  function verifyJson(over: Record<string, unknown> = {}) {
    return JSON.stringify({
      verdict: 'invalid',
      why: 'Already handled upstream.',
      action: 'delete',
      replacementComment: null,
      ...over,
    })
  }

  type Outcome = 'applied' | 'stale' | 'unavailable'
  type ApplyVerifyMock = Mock<(result: VerifyResult, token: string) => Outcome>

  function newApplyMock(): ApplyVerifyMock {
    return vi.fn<(result: VerifyResult, token: string) => Outcome>().mockReturnValue('applied')
  }

  async function renderWithPendingVerify(token: string, onApplyVerifyAction: ApplyVerifyMock) {
    Object.assign(window, { cefQuery: vi.fn() })
    const view = render(
      <ChatPane
        pr={pr}
        pendingMessage={{ q: 'Verify this comment', ctx: '', id: 1, token }}
        onApplyVerifyAction={onApplyVerifyAction}
      />,
    )
    await screen.findByText('Verify this comment')
    return view
  }

  it('explains a stale verification without claiming success or allowing reapplication', async () => {
    await renderWithPendingVerify('verify-old', newApplyMock().mockReturnValue('stale'))
    pushHostMessage({ type: 'chatResponse', response: verifyJson() })
    const button = await screen.findByRole('button', { name: 'Delete this comment' })
    fireEvent.click(button)
    expect(screen.getByText(/Comment changed or was removed/)).toHaveAttribute('role', 'status')
    expect(button).toBeDisabled()
    expect(screen.queryByText('Applied')).not.toBeInTheDocument()
  })

  it('applies a delete verdict to the comment the verification was requested for', async () => {
    const onApplyVerifyAction = newApplyMock()
    await renderWithPendingVerify('verify-1', onApplyVerifyAction)

    pushHostMessage({ type: 'chatResponse', response: verifyJson() })

    const applyButton = await screen.findByRole('button', { name: 'Delete this comment' })
    applyButton.click()

    expect(onApplyVerifyAction).toHaveBeenCalledTimes(1)
    expect(onApplyVerifyAction.mock.calls[0][0]).toMatchObject({ action: 'delete' })
    expect(onApplyVerifyAction.mock.calls[0][1]).toBe('verify-1')
  })

  it('offers a replace action for a revise verdict that carries replacement text', async () => {
    const onApplyVerifyAction = newApplyMock()
    await renderWithPendingVerify('verify-2', onApplyVerifyAction)

    pushHostMessage({
      type: 'chatResponse',
      response: verifyJson({ action: 'revise', replacementComment: 'Narrow this to the null case.' }),
    })

    const applyButton = await screen.findByRole('button', { name: 'Replace comment text' })
    applyButton.click()

    expect(onApplyVerifyAction.mock.calls[0][0]).toMatchObject({
      action: 'revise',
      replacementComment: 'Narrow this to the null case.',
    })
  })

  it('offers no action for a keep verdict, or a revise verdict with no replacement text', async () => {
    const onApplyVerifyAction = newApplyMock()
    const { unmount } = await renderWithPendingVerify('verify-3', onApplyVerifyAction)
    pushHostMessage({ type: 'chatResponse', response: verifyJson({ verdict: 'valid', action: 'keep' }) })

    expect(await screen.findByText(/Suggested action: Keep as-is/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /Delete this comment|Replace comment text/ })).not.toBeInTheDocument()
    unmount()

    await renderWithPendingVerify('verify-4', onApplyVerifyAction)
    pushHostMessage({ type: 'chatResponse', response: verifyJson({ action: 'revise', replacementComment: '   ' }) })

    expect(await screen.findByText(/Suggested action: Revise/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Replace comment text' })).not.toBeInTheDocument()
  })

  it('offers no action for a verdict that did not originate from a tracked verify request', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    render(<ChatPane pr={pr} onApplyVerifyAction={newApplyMock()} />)

    pushHostMessage({ type: 'chatResponse', response: verifyJson() })

    expect(await screen.findByText('Invalid')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Delete this comment' })).not.toBeInTheDocument()
  })

  it('disables the apply button after it has been used so an action cannot be applied twice', async () => {
    const onApplyVerifyAction = newApplyMock()
    await renderWithPendingVerify('verify-5', onApplyVerifyAction)
    pushHostMessage({ type: 'chatResponse', response: verifyJson() })

    const applyButton = await screen.findByRole('button', { name: 'Delete this comment' })
    act(() => applyButton.click())

    const appliedButton = await screen.findByRole('button', { name: 'Applied' })
    expect(appliedButton).toBeDisabled()
    act(() => appliedButton.click())
    expect(onApplyVerifyAction).toHaveBeenCalledTimes(1)
  })

  function fixJson(examplePatch: string | null) {
    return JSON.stringify({
      approach: ['Fall back to any actor.'],
      examplePatch,
      why: 'Covers the gap.',
      risks: [],
      testUpdates: [],
      missingContext: [],
    })
  }

  async function renderWithPendingFix(token: string | undefined, onAttach = vi.fn<(result: ExampleFixResult, token: string) => Outcome>().mockReturnValue('applied')) {
    Object.assign(window, { cefQuery: vi.fn() })
    render(
      <ChatPane
        pr={pr}
        pendingMessage={{ q: 'Suggest a fix', ctx: '', id: 1, token }}
        onAttachExamplePatch={onAttach}
      />,
    )
    await screen.findByText('Suggest a fix')
    return onAttach
  }

  it('allows retry after a temporary patch rejection', async () => {
    const attach = await renderWithPendingFix('fix-retry')
    attach.mockReturnValueOnce('unavailable')
    pushHostMessage({ type: 'chatResponse', response: fixJson('```diff\n-a\n+b\n```') })
    const button = await screen.findByRole('button', { name: 'Add patch to comment' })
    fireEvent.click(button)
    expect(screen.getByText(/Could not update the draft/)).toBeVisible()
    expect(screen.queryByText('Added to comment')).not.toBeInTheDocument()
    fireEvent.click(button)
    expect(screen.getByText('Added to comment')).toBeDisabled()
    expect(screen.queryByText(/Could not update the draft/)).not.toBeInTheDocument()
  })

  it('attaches an example patch to the comment Suggest fix was requested for, once', async () => {
    const onAttach = await renderWithPendingFix('fix-1')
    pushHostMessage({ type: 'chatResponse', response: fixJson('```diff\n-a\n+b\n```') })

    const button = await screen.findByRole('button', { name: 'Add patch to comment' })
    act(() => button.click())

    expect(onAttach).toHaveBeenCalledTimes(1)
    expect(onAttach.mock.calls[0][0]).toMatchObject({ kind: 'fix', examplePatch: '```diff\n-a\n+b\n```' })
    expect(onAttach.mock.calls[0][1]).toBe('fix-1')
    const added = await screen.findByRole('button', { name: 'Added to comment' })
    expect(added).toBeDisabled()
  })

  it('offers no attach action when the reply has no patch', async () => {
    await renderWithPendingFix('fix-2')
    pushHostMessage({ type: 'chatResponse', response: fixJson(null) })
    expect(await screen.findByText('Covers the gap.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Add patch to comment' })).not.toBeInTheDocument()
  })

  it('explains instead of attaching when the patch is too large', async () => {
    const onAttach = await renderWithPendingFix('fix-3')
    pushHostMessage({ type: 'chatResponse', response: fixJson('x'.repeat(MAX_ATTACHED_PATCH_CHARS + 1)) })

    expect(await screen.findByText(/too large to add to\s+the comment/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Add patch to comment' })).not.toBeInTheDocument()
    expect(onAttach).not.toHaveBeenCalled()
  })

  it('offers Add to review on plain assistant replies and passes the reply text', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    const onAddReplyToReview = vi.fn<(body: string) => void>()
    render(<ChatPane pr={pr} pendingMessage={{ q: 'Should this use the filter framework?', ctx: '', id: 1 }} onAddReplyToReview={onAddReplyToReview} />)
    await screen.findByText('Should this use the filter framework?')

    pushHostMessage({ type: 'chatResponse', response: 'Yes — use **FilterRequest** here.' })

    const buttons = await screen.findAllByRole('button', { name: 'Add to review' })
    expect(buttons).toHaveLength(1)
    act(() => buttons[0].click())
    expect(onAddReplyToReview).toHaveBeenCalledWith('Yes — use **FilterRequest** here.')
  })

  it('offers Add to review only when the host can place it, and never on errors or structured results', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    const { unmount } = render(<ChatPane pr={pr} pendingMessage={{ q: 'Q1', ctx: '', id: 1 }} />)
    await screen.findByText('Q1')
    pushHostMessage({ type: 'chatResponse', response: 'Plain answer.' })
    expect(await screen.findByText('Plain answer.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Add to review' })).not.toBeInTheDocument()
    unmount()

    render(<ChatPane pr={pr} pendingMessage={{ q: 'Q2', ctx: '', id: 2 }} onAddReplyToReview={vi.fn()} />)
    await screen.findByText('Q2')
    pushHostMessage({ type: 'chatResponse', response: verifyJson({ verdict: 'valid', action: 'keep' }) })
    expect(await screen.findByText('Valid')).toBeVisible()
    pushHostMessage({ type: 'chatError', message: 'Provider failed.' })
    expect(await screen.findByText('Provider failed.')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Add to review' })).not.toBeInTheDocument()
  })

  it('exposes the scrollable history as a named keyboard-focusable region', () => {
    render(<ChatPane pr={pr} />)

    const region = screen.getByRole('region', { name: 'Chat messages' })
    expect(region).toBe(screen.getByTestId('chat-messages'))
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).toHaveClass('focus-visible:ring-2', 'focus-visible:ring-inset', 'focus-visible:ring-ring')
  })

  it('auto-scrolls new messages without moving focus into the history', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    render(<ChatPane pr={pr} />)
    const input = screen.getByRole('textbox', { name: 'Ask about this pull request' })
    const messages = screen.getByTestId('chat-messages')
    Object.defineProperty(messages, 'scrollHeight', { configurable: true, value: 300 })

    input.focus()
    await userEvent.type(input, 'What changed?{Enter}')
    pushHostMessage({ type: 'chatResponse', response: 'A lot.' })

    await screen.findByText('A lot.')
    expect(messages.scrollTop).toBe(300)
    expect(document.activeElement).toBe(input)
  })

  it('marks chat errors with an icon and readable text instead of destructive-red copy', async () => {
    Object.assign(window, { cefQuery: vi.fn() })
    render(<ChatPane pr={pr} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Ask about this pull request' }), 'Why?{Enter}')
    pushHostMessage({ type: 'chatError', message: 'The provider failed.' })

    const bubble = (await screen.findByText('The provider failed.')).parentElement!
    expect(bubble).toHaveClass('border-status-issue/50', 'bg-status-issue/10', 'text-foreground')
    expect(bubble).not.toHaveClass('text-destructive')
    expect(bubble.querySelector('svg[aria-hidden="true"]')).toHaveClass('text-status-issue')
  })

  describe('stopping a response', () => {
    function sent(cefQuery: ReturnType<typeof vi.fn>) {
      return cefQuery.mock.calls.map(([arg]) => JSON.parse((arg as { request: string }).request) as {
        type: string
        operationId?: string
      })
    }

    it('stops the active response with one cancelChat and keeps the conversation', async () => {
      const user = userEvent.setup()
      const cefQuery = vi.fn()
      Object.assign(window, { cefQuery })
      render(<ChatPane pr={pr} />)
      const input = screen.getByRole('textbox', { name: 'Ask about this pull request' })

      await user.type(input, 'First question{Enter}')
      pushHostMessage({ type: 'chatResponse', response: 'First answer' })
      await user.type(input, 'Second question{Enter}')
      const asks = sent(cefQuery).filter((message) => message.type === 'askClaude')
      const ask = asks[asks.length - 1]

      await user.click(screen.getByRole('button', { name: 'Stop response' }))

      const cancels = sent(cefQuery).filter((message) => message.type === 'cancelChat')
      expect(cancels).toEqual([expect.objectContaining({ type: 'cancelChat', operationId: ask.operationId })])
      expect(sent(cefQuery).filter((message) => message.type === 'clearChat')).toEqual([])
      expect(screen.getByText('First question')).toBeVisible()
      expect(screen.getByText('First answer')).toBeVisible()
      expect(screen.getByText('Second question')).toBeVisible()
      expect(screen.getByText('Response stopped.')).toHaveClass('text-muted-foreground')
      expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: 'Stop response' })).not.toBeInTheDocument()
    })

    it('keeps the composer editable while busy but blocks sending until idle', async () => {
      const user = userEvent.setup()
      const cefQuery = vi.fn()
      Object.assign(window, { cefQuery })
      render(<ChatPane pr={pr} />)
      const input = screen.getByRole('textbox', { name: 'Ask about this pull request' })

      await user.type(input, 'Question{Enter}')
      expect(input).toBeEnabled()
      await user.type(input, 'Draft follow-up{Enter}')

      expect(input).toHaveValue('Draft follow-up')
      expect(sent(cefQuery).filter((message) => message.type === 'askClaude')).toHaveLength(1)
      expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument()

      pushHostMessage({ type: 'chatResponse', response: 'Answer' })
      await user.click(await screen.findByRole('button', { name: 'Send' }))
      expect(sent(cefQuery).filter((message) => message.type === 'askClaude')).toHaveLength(2)
    })

    it('ignores late output from a stopped response', async () => {
      const user = userEvent.setup()
      Object.assign(window, { cefQuery: vi.fn() })
      render(<ChatPane pr={pr} />)

      await user.type(screen.getByRole('textbox', { name: 'Ask about this pull request' }), 'Question{Enter}')
      await user.click(screen.getByRole('button', { name: 'Stop response' }))
      pushHostMessage({ type: 'chatChunk', chunk: 'LATE_CHUNK_SENTINEL' })
      pushHostMessage({ type: 'chatResponse', response: 'LATE_RESPONSE_SENTINEL' })
      pushHostMessage({ type: 'chatError', message: 'LATE_ERROR_SENTINEL' })

      expect(screen.queryByText(/LATE_CHUNK_SENTINEL/)).not.toBeInTheDocument()
      expect(screen.queryByText('LATE_RESPONSE_SENTINEL')).not.toBeInTheDocument()
      expect(screen.queryByText('LATE_ERROR_SENTINEL')).not.toBeInTheDocument()
      expect(screen.getByText('Response stopped.')).toBeVisible()
    })

    it('reaches Stop from the keyboard', async () => {
      const user = userEvent.setup()
      const cefQuery = vi.fn()
      Object.assign(window, { cefQuery })
      render(<ChatPane pr={pr} />)

      await user.type(screen.getByRole('textbox', { name: 'Ask about this pull request' }), 'Question{Enter}')
      await user.tab()
      expect(screen.getByRole('button', { name: 'Stop response' })).toHaveFocus()
      await user.keyboard('{Enter}')

      expect(sent(cefQuery).filter((message) => message.type === 'cancelChat')).toHaveLength(1)
    })
  })
})
