import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { sendToHost, type LineComment, type ReviewResult, type DeepReviewPreparedMessage, type RetainedDeepReview } from '../../bridge/types'
import { MAX_REPOSITORY_INSTRUCTIONS } from '../../bridge/validation'
import { coverageGain, parseDiffCoverage } from '@/lib/diffCoverage'
import { parseDiffSafely } from '@/lib/diffParse'
import { applyReviewQualityRepairs, runReviewQualityCheck, type ReviewQualityAction, type ReviewQualityReport } from '@/lib/reviewQuality'
import { isGeneralNote, validateComments, withoutSuggestion } from '@/lib/validateComments'
import type { ExampleFixResult, VerifyResult } from '../ChatPane/structuredResult'
import { withAttachedPatch } from '@/lib/attachPatch'
import { clampChatHeight, EMPTY_CHAT_HEIGHT, loadChatHeight, saveChatHeight } from './chatHeight'
import { adjacentCommentIndex, focusedIndexAfterCommentDeletion, nextCommentIndex } from './commentNavigation'
import { diffOf, EDITABLE_KINDS, initialPaneState, resultOf, reviewReducer, validationDiffOf, type DraftPresentState, type PaneState, type Verdict } from './reviewState'
import { emptyReviewActivity, finishReviewActivity, formatReviewActivityLabel, type ReviewActivity } from './reviewActivity'
import { buildExampleFixPrompt, buildVerifyCommentPrompt, resolveVerifyTarget } from './verifyPrompt'
import { publishedBodySections } from './publishBody'
import {
  armWatchdog,
  clearWatchdog,
  chatContextSummary,
  chunkRecommendation,
  commentLocation,
  newOperationId,
  prKey,
  summarizeDiffPreflight,
  type ChatSelection,
  type DraftActionOutcome,
  type PendingChatMessage,
  type InFlightSave,
  type PendingAutosave,
  type ReviewController,
  type UseReviewControllerProps,
} from './reviewControllerState'
import { useReviewAutosave } from './useReviewAutosave'
import { useReviewChatEffects } from './useReviewChatEffects'
import { useReviewGeneration } from './useReviewGeneration'
import { useReviewHostMessages } from './useReviewHostMessages'

export type {
  ChunkRecommendation,
  DiffPreflight,
  PendingChatMessage,
  ReviewActions,
  ReviewController,
  ReviewRefs,
  ReviewViewModel,
} from './reviewControllerState'
export { MUTATION_WATCHDOG_MS, SELECTION_CAPTURE_DEBOUNCE_MS } from './reviewControllerState'

export function useReviewController({
  pr,
  onDirtyStateChange,
}: UseReviewControllerProps): ReviewController {
  const [state, dispatchReview] = useReducer(reviewReducer, initialPaneState)
  const [draftIdentity, setDraftIdentity] = useState({ id: 0, generated: false })
  const [activity, setReviewActivity] = useState<ReviewActivity>(emptyReviewActivity)
  const [focusAreasOverride, setFocusAreasOverride] = useState('')
  const [customInstructionsOverride, setCustomInstructionsOverride] = useState('')
  const [repositoryInstructions, setRepositoryInstructions] = useState('')
  const [repositoryInstructionsDraft, setRepositoryInstructionsDraftState] = useState('')
  const [repositoryInstructionsSaving, setRepositoryInstructionsSaving] = useState(false)
  const [repositoryInstructionsError, setRepositoryInstructionsError] = useState('')
  const [repositoryInstructionsSaved, setRepositoryInstructionsSaved] = useState(false)
  const repositoryInstructionsRef = useRef('')
  const repositoryInstructionsDraftRef = useRef('')
  const repositoryInstructionsWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [saving, setSaving] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [focusedCommentIdx, setFocusedCommentIdx] = useState(0)
  const [commentFocusRequestId, setCommentFocusRequestId] = useState(0)
  const [chatVisible, setChatVisible] = useState(false)
  const [chatHasContent, setChatHasContent] = useState(false)
  const [selection, setSelection] = useState<ChatSelection | null>(null)
  const selectedContext = selection?.text ?? ''
  const selectedContextLocation = selection?.location
  const [chatCommentDraft, setChatCommentDraft] = useState<string | null>(null)
  const [pendingChatMessage, setPendingChatMessage] = useState<PendingChatMessage | null>(null)
  const [chunkedMode, setChunkedMode] = useState(false)
  const [intellijAssisted, setIntellijAssisted] = useState(false)
  const [intellijAssistedEnabled, setIntellijAssistedEnabled] = useState(false)
  const [deepSetup, setDeepSetup] = useState<DeepReviewPreparedMessage | null>(null)
  const [retainedDeepReviews, setRetainedDeepReviews] = useState<RetainedDeepReview[]>([])
  const [deepMaintenanceError, setDeepMaintenanceError] = useState('')
  const [deepBusy, setDeepBusy] = useState(false)
  const maintenanceOperationRef = useRef<string | null>(null)
  const beforeDeepPauseRef = useRef<PaneState>(initialPaneState)
  const [qualityExpanded, setQualityExpanded] = useState(false)
  const [commentsMovedToBody, setCommentsMovedToBody] = useState(false)
  const [chatHeight, setChatHeightState] = useState(() => loadChatHeight(undefined, window.innerHeight))
  const [chatAvailableHeight, setChatAvailableHeight] = useState(window.innerHeight)
  const chatHeightRef = useRef(chatHeight)
  const paneRef = useRef<HTMLDivElement>(null)
  const reviewBodyRef = useRef<HTMLDivElement>(null)
  const chatDragRef = useRef<{ startY: number; startHeight: number } | null>(null)
  const chatTargetsRef = useRef<Map<string, LineComment>>(new Map())
  // A save can change the GitHub ID without replacing the local draft. A load can do the reverse.
  const dispatch = useCallback((event: Parameters<typeof reviewReducer>[1]) => {
    if (event.type === 'reset' || event.type === 'draftLoaded' || event.type === 'reviewResult'
      || event.type === 'draftDeleted' || event.type === 'reviewSubmitted') {
      chatTargetsRef.current.clear()
      setDraftIdentity(previous => ({ id: previous.id + 1, generated: event.type === 'reviewResult' }))
    }
    dispatchReview(event)
  }, [])
  const pendingSubmitRef = useRef<{ verdict: Verdict; comment: string } | null>(null)
  const submitInFlightRef = useRef(false)
  const currentPrRef = useRef(pr)
  const activeReviewOperationIdRef = useRef<string | null>(null)
  const generationStartedAtRef = useRef<number | null>(null)
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [lastSavedSnapshot, setLastSavedSnapshot] = useState<string | null>(null)
  const lastSavedSnapshotRef = useRef<string | null>(null)
  const setSavedSnapshot = useCallback((snapshot: string | null) => {
    lastSavedSnapshotRef.current = snapshot
    setLastSavedSnapshot(snapshot)
  }, [])
  const generatedBaselineRef = useRef<ReviewResult | null>(null)
  // Whether the reviewer has moved comment focus since the current review or draft loaded.
  const commentNavigatedRef = useRef(false)
  const nextSaveIdRef = useRef(0)
  const inFlightSaveRef = useRef<InFlightSave | null>(null)
  const pendingAutosaveRef = useRef<PendingAutosave | null>(null)
  const saveWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const submitWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deleteWatchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deleteDraftStateRef = useRef<DraftPresentState | null>(null)
  const suppressOutgoingAutosaveRef = useRef(false)
  const allocateSaveId = useCallback(() => ++nextSaveIdRef.current, [])

  const clearAllWatchdogs = useCallback(() => {
    clearWatchdog(saveWatchdogRef)
    clearWatchdog(submitWatchdogRef)
    clearWatchdog(deleteWatchdogRef)
    clearWatchdog(repositoryInstructionsWatchdogRef)
  }, [])

  useEffect(() => {
    currentPrRef.current = pr
  }, [pr])

  useEffect(() => clearAllWatchdogs, [clearAllWatchdogs])

  useEffect(() => {
    dispatch({ type: 'reset', hasPr: Boolean(pr) })
    setReviewActivity(emptyReviewActivity())
    setFocusAreasOverride('')
    setCustomInstructionsOverride('')
    clearWatchdog(repositoryInstructionsWatchdogRef)
    repositoryInstructionsRef.current = ''
    repositoryInstructionsDraftRef.current = ''
    setRepositoryInstructions('')
    setRepositoryInstructionsDraftState('')
    setRepositoryInstructionsSaving(false)
    setRepositoryInstructionsError('')
    setRepositoryInstructionsSaved(false)
    setChunkedMode(false)
    pendingSubmitRef.current = null
    submitInFlightRef.current = false
    setSaving(false)
    setSubmitting(false)
    setDeleting(false)
    setFocusedCommentIdx(0)
    setCommentFocusRequestId(0)
    commentNavigatedRef.current = false
    setChatVisible(false)
    setChatHasContent(false)
    setSelection(null)
    setChatCommentDraft(null)
    setPendingChatMessage(null)
    setQualityExpanded(false)
    setCommentsMovedToBody(false)
    setDeepSetup(null)
    setDeepBusy(false)
    setIntellijAssisted(false)
    activeReviewOperationIdRef.current = null
    generationStartedAtRef.current = null
    setSavedSnapshot(null)
    generatedBaselineRef.current = null
    inFlightSaveRef.current = null
    pendingAutosaveRef.current = null
    deleteDraftStateRef.current = null
    if (autosaveTimerRef.current !== null) {
      clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    clearAllWatchdogs()
  }, [pr, clearAllWatchdogs, setSavedSnapshot, dispatch])

  useReviewHostMessages({
    currentPrRef,
    commentNavigatedRef,
    activeReviewOperationIdRef,
    generationStartedAtRef,
    maintenanceOperationRef,
    beforeDeepPauseRef,
    repositoryInstructionsRef,
    repositoryInstructionsDraftRef,
    generatedBaselineRef,
    setSavedSnapshot,
    inFlightSaveRef,
    pendingSubmitRef,
    submitInFlightRef,
    deleteDraftStateRef,
    saveWatchdogRef,
    submitWatchdogRef,
    deleteWatchdogRef,
    repositoryInstructionsWatchdogRef,
    dispatch,
    setDeepSetup,
    setDeepBusy,
    setReviewActivity,
    setRetainedDeepReviews,
    setDeepMaintenanceError,
    setRepositoryInstructions,
    setRepositoryInstructionsDraftState,
    setRepositoryInstructionsSaving,
    setRepositoryInstructionsError,
    setRepositoryInstructionsSaved,
    setCommentsMovedToBody,
    setIntellijAssistedEnabled,
    setIntellijAssisted,
    setFocusedCommentIdx,
    setSaving,
    setSubmitting,
    setDeleting,
  })

  const showChat = Boolean(pr)
  const renderedChatHeight = chatHasContent ? chatHeight : Math.min(chatHeight, EMPTY_CHAT_HEIGHT)

  useReviewChatEffects({
    pr,
    showChat,
    chatVisible,
    chatHeight,
    renderedChatHeight,
    stateKind: state.kind,
    qualityExpanded,
    hasDeepSetup: Boolean(deepSetup && pr && deepSetup.prKey === prKey(pr)),
    paneRef,
    reviewBodyRef,
    chatHeightRef,
    setChatAvailableHeight,
    setChatHeightState,
    setSelection,
  })

  const handleChatResizeMove = useCallback((event: PointerEvent) => {
    if (!chatDragRef.current) return
    const delta = chatDragRef.current.startY - event.clientY
    const nextHeight = clampChatHeight(
      chatDragRef.current.startHeight + delta,
      chatAvailableHeight,
    )
    chatHeightRef.current = nextHeight
    setChatHeightState(nextHeight)
  }, [chatAvailableHeight])

  function handleChatResizeUp() {
    chatDragRef.current = null
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    saveChatHeight(chatHeightRef.current)
    document.removeEventListener('pointermove', handleChatResizeMove)
    document.removeEventListener('pointerup', handleChatResizeUp)
  }

  const result = resultOf(state)
  const diff = diffOf(state)
  const validationDiff = validationDiffOf(state)
  const diffUnavailable = useMemo(
    () => parseDiffSafely(validationDiff || diff).status === 'unrenderable',
    [validationDiff, diff],
  )
  const partition = useMemo(
    () => validateComments(validationDiff, result?.lineComments ?? []),
    [validationDiff, result?.lineComments],
  )
  const qualityReport = useMemo<ReviewQualityReport | null>(
    () => (result ? runReviewQualityCheck(result, validationDiff) : null),
    [result, validationDiff],
  )
  const qualityRiskCount = qualityReport
    ? qualityReport.issues.reduce((count, issue) => count + issue.count, 0)
    : 0
  const preflight = useMemo(() => summarizeDiffPreflight(validationDiff), [validationDiff])
  const reviewCoverage = useMemo(() => parseDiffCoverage(diff), [diff])
  const chunkCoverage = useMemo(() => parseDiffCoverage(validationDiff), [validationDiff])
  const recommendation = useMemo(
    () => chunkRecommendation(preflight, reviewCoverage, chunkCoverage),
    [preflight, reviewCoverage, chunkCoverage],
  )
  const reviewCoverageGain = coverageGain(reviewCoverage, chunkCoverage)
  const detachedComments = useMemo(
    () => partition.orphans.filter((comment) => !isGeneralNote(comment)),
    [partition.orphans],
  )
  const publishSections = useMemo(
    () => publishedBodySections(result?.lineComments ?? [], detachedComments),
    [result?.lineComments, detachedComments],
  )
  const { autosaveDirty, dispatchSave, discardPendingChanges } = useReviewAutosave({
    pr,
    state,
    partitionOrphans: detachedComments,
    saving,
    submitting,
    deleting,
    onDirtyStateChange,
    pendingSubmitRef,
    submitInFlightRef,
    lastSavedSnapshot,
    lastSavedSnapshotRef,
    generatedBaselineRef,
    inFlightSaveRef,
    pendingAutosaveRef,
    autosaveTimerRef,
    saveWatchdogRef,
    suppressOutgoingAutosaveRef,
    allocateSaveId,
    dispatch,
    setSaving,
  })

  const handleGenerate = useReviewGeneration({
    pr,
    state,
    chunkedMode,
    intellijAssisted,
    intellijAssistedEnabled,
    focusAreasOverride,
    customInstructionsOverride,
    beforeDeepPauseRef,
    activeReviewOperationIdRef,
    generationStartedAtRef,
    setDeepSetup,
    setDeepBusy,
    setReviewActivity,
    dispatch,
  })

  function setRepositoryInstructionsDraft(value: string) {
    repositoryInstructionsDraftRef.current = value
    setRepositoryInstructionsDraftState(value)
    setRepositoryInstructionsSaved(false)
    setRepositoryInstructionsError('')
  }

  function handleSaveRepositoryInstructions() {
    if (!pr || repositoryInstructionsSaving) return
    const instructions = repositoryInstructionsDraft.trim()
    if (instructions.length > MAX_REPOSITORY_INSTRUCTIONS) {
      setRepositoryInstructionsError(
        `Repository instructions are limited to ${MAX_REPOSITORY_INSTRUCTIONS.toLocaleString()} characters.`,
      )
      return
    }
    setRepositoryInstructionsSaving(true)
    setRepositoryInstructionsSaved(false)
    setRepositoryInstructionsError('')
    armWatchdog(repositoryInstructionsWatchdogRef, () => {
      setRepositoryInstructionsSaving(false)
      setRepositoryInstructionsError('The host did not respond in time. Check your connection and try again.')
    })
    sendToHost({
      type: 'saveRepositoryInstructions',
      number: pr.number,
      owner: pr.owner,
      repo: pr.repo,
      instructions,
    })
  }

  function handleCancel() {
    if (!pr) return
    const operationId = activeReviewOperationIdRef.current ?? deepSetup?.operationId
    if (!operationId) return
    if (deepSetup || deepBusy) {
      sendToHost({ type: 'cancelReview', operationId })
      activeReviewOperationIdRef.current = null
      generationStartedAtRef.current = null
      setDeepSetup(null)
      setDeepBusy(false)
      setReviewActivity(emptyReviewActivity())
      dispatch({ type: 'restoreBeforeDeepPause', previous: beforeDeepPauseRef.current })
      return
    }
    setReviewActivity((current) =>
      finishReviewActivity(current, 'cancelled', 'Review cancelled', Date.now()),
    )
    sendToHost({ type: 'cancelReview', operationId })
    activeReviewOperationIdRef.current = null
    generationStartedAtRef.current = null
    dispatch({ type: 'draftLoading' })
    sendToHost({
      type: 'selectPR',
      number: pr.number,
      owner: pr.owner,
      repo: pr.repo,
      ...(pr.author ? { author: pr.author } : {}),
    })
  }

  function handleSave() {
    if (!pr || !result) return
    dispatchSave(pr, result, detachedComments, false)
  }

  function handleDelete() {
    if (!pr) return
    const draft = state.kind === 'draftPresent'
      ? state
      : state.kind === 'deleteError'
        ? state.draft
        : null
    if (!draft) return
    deleteDraftStateRef.current = draft
    pendingAutosaveRef.current = null
    if (autosaveTimerRef.current !== null) {
      clearTimeout(autosaveTimerRef.current)
      autosaveTimerRef.current = null
    }
    setDeleting(true)
    armWatchdog(deleteWatchdogRef, () => {
      setDeleting(false)
      dispatch({
        type: 'draftDeleteError',
        message: 'The host did not respond in time. The draft may still exist on GitHub.',
        draft,
      })
    })
    sendToHost({ type: 'deleteDraft', number: pr.number, owner: pr.owner, repo: pr.repo })
  }

  function handleReloadDraft() {
    if (!pr) return
    dispatch({ type: 'draftLoading' })
    sendToHost({
      type: 'selectPR',
      number: pr.number,
      owner: pr.owner,
      repo: pr.repo,
      ...(pr.author ? { author: pr.author } : {}),
    })
  }

  function handleSubmit(verdict: Verdict, comment = '') {
    if (!pr || !result || submitInFlightRef.current) return
    submitInFlightRef.current = true
    const needsSaveFirst = state.kind === 'reviewUnsaved' || state.kind === 'saveError' || autosaveDirty
    if (needsSaveFirst) {
      pendingSubmitRef.current = { verdict, comment }
      dispatchSave(pr, result, detachedComments, false)
      return
    }
    setSubmitting(true)
    armWatchdog(submitWatchdogRef, () => {
      submitInFlightRef.current = false
      setSubmitting(false)
      dispatch({
        type: 'reviewSubmitError',
        message: 'The host did not respond in time. Check your connection and try again.',
      })
    })
    sendToHost({
      type: 'submitReview',
      number: pr.number,
      owner: pr.owner,
      repo: pr.repo,
      verdict,
      comment,
    })
  }

  function inlineToOriginal(index: number): number {
    if (!result) return -1
    const target = partition.adjusted[index]
    return target ? result.lineComments.indexOf(target) : -1
  }

  function updateAtOriginal(index: number, update: (comment: LineComment) => LineComment | null) {
    if (!result || index < 0 || index >= result.lineComments.length) return
    dispatch({ type: 'updateComment', index, comment: update(result.lineComments[index]) })
  }

  const editCommentHandlers = {
    onEditComment: (index: number, body: string) => {
      updateAtOriginal(inlineToOriginal(index), (comment) => withoutSuggestion({ ...comment, body }))
    },
    onDeleteComment: (index: number) => {
      commentNavigatedRef.current = true
      setFocusedCommentIdx((focusedIndex) =>
        focusedIndexAfterCommentDeletion(focusedIndex, index, partition.adjusted.length),
      )
      // The focused index often stays the same after a delete; force a re-scroll.
      setCommentFocusRequestId((requestId) => requestId + 1)
      updateAtOriginal(inlineToOriginal(index), () => null)
    },
    onRemoveSuggestion: (index: number) => {
      updateAtOriginal(inlineToOriginal(index), withoutSuggestion)
    },
    onAddComment: (comment: LineComment) => {
      if (!EDITABLE_KINDS.includes(state.kind)) return
      commentNavigatedRef.current = true
      setFocusedCommentIdx(partition.adjusted.length)
      dispatch({ type: 'addComment', comment })
    },
  }

  function orphanToOriginal(orphan: LineComment): number {
    return result ? result.lineComments.indexOf(orphan) : -1
  }

  const orphanHandlers = {
    onEditOrphan: (orphan: LineComment, body: string) => {
      updateAtOriginal(orphanToOriginal(orphan), (comment) => withoutSuggestion({ ...comment, body }))
    },
    onDeleteOrphan: (orphan: LineComment) => {
      updateAtOriginal(orphanToOriginal(orphan), () => null)
    },
  }

  function handleVerifyComment(comment: LineComment) {
    const { question, context } = buildVerifyCommentPrompt(comment, validationDiff || diff)
    if (!chatVisible) setChatVisible(true)
    const id = Date.now()
    const token = `verify-${id}`
    chatTargetsRef.current.set(token, comment)
    const targetLabel = comment.file
      ? comment.line > 0 ? `${comment.file}:${comment.line}` : comment.file
      : ''
    setPendingChatMessage({
      q: question,
      displayText: targetLabel ? `Verify comment on ${targetLabel}` : 'Verify draft comment',
      ctx: context,
      location: commentLocation(comment),
      id,
      token,
      independentVerification: true,
      contextSummary: ['fresh session', 'draft comment', 'PR context', 'diff excerpt', 'PR worktree (read-only)'],
    })
  }

  function chatActionTarget(token: string) {
    const target = chatTargetsRef.current.get(token)
    if (!target) return 'stale'
    if (!result || (state.kind !== 'draftPresent' && state.kind !== 'reviewUnsaved' && state.kind !== 'deleteError')) {
      return 'unavailable'
    }
    const index = resolveVerifyTarget(result.lineComments, target)
    return index < 0 ? 'stale' : { index, comment: result.lineComments[index] }
  }

  function handleApplyVerifyAction(verify: VerifyResult, token: string): DraftActionOutcome {
    const target = chatActionTarget(token)
    if (typeof target === 'string') return target
    const { index, comment } = target
    if (verify.action === 'delete') {
      const inlineIndex = partition.adjusted.indexOf(comment)
      updateAtOriginal(index, () => null)
      if (inlineIndex >= 0) {
        setFocusedCommentIdx((focusedIndex) =>
          focusedIndexAfterCommentDeletion(focusedIndex, inlineIndex, partition.adjusted.length),
        )
      }
      return 'applied'
    }
    const replacement = verify.replacementComment?.trim()
    if (verify.action !== 'revise' || !replacement || replacement === comment.body) return 'unavailable'
    updateAtOriginal(index, (current) => withoutSuggestion({ ...current, body: replacement }))
    return 'applied'
  }

  function handleSuggestFixComment(comment: LineComment) {
    const { question, context } = buildExampleFixPrompt(comment, validationDiff || diff)
    if (!chatVisible) setChatVisible(true)
    const id = Date.now()
    const token = `fix-${id}`
    chatTargetsRef.current.set(token, comment)
    const targetLabel = comment.file
      ? comment.line > 0 ? `${comment.file}:${comment.line}` : comment.file
      : ''
    setPendingChatMessage({
      q: question,
      displayText: targetLabel ? `Suggest a fix for ${targetLabel}` : 'Suggest a fix for draft comment',
      ctx: context,
      location: commentLocation(comment),
      id,
      token,
      contextSummary: [
        'draft comment',
        ...chatContextSummary(pr, diff, reviewCoverage, result, ''),
        'earlier chat, if any',
        'PR worktree (read-only)',
      ],
    })
  }

  function handleAttachExamplePatch(fix: ExampleFixResult, token: string): DraftActionOutcome {
    const target = chatActionTarget(token)
    if (typeof target === 'string') return target
    if (!fix.examplePatch) return 'unavailable'
    const body = withAttachedPatch(target.comment.body, fix.examplePatch)
    if (body === null || body === target.comment.body) return 'unavailable'
    updateAtOriginal(target.index, (comment) => ({ ...comment, body }))
    return 'applied'
  }

  function applyQualityRepair(action: ReviewQualityAction) {
    if (!qualityReport || !result) return
    const comments = applyReviewQualityRepairs(result, qualityReport, [action]).lineComments
    dispatch({
      type: 'replaceComments',
      kinds: EDITABLE_KINDS,
      comments,
    })
    setQualityExpanded(true)
  }

  function startChatResize(event: ReactPointerEvent) {
    event.preventDefault()
    chatDragRef.current = { startY: event.clientY, startHeight: chatHeight }
    document.body.style.cursor = 'ns-resize'
    document.body.style.userSelect = 'none'
    document.addEventListener('pointermove', handleChatResizeMove)
    document.addEventListener('pointerup', handleChatResizeUp)
  }

  function setChatHeight(height: number) {
    chatHeightRef.current = height
    setChatHeightState(height)
  }

  const hasReview = result !== null
  // Only these states render an editable diff, so a chat reply can be placed nowhere else.
  const canPlaceChatReply = state.kind === 'draftPresent' || state.kind === 'reviewUnsaved'
  const showReviewOverrides = state.kind !== 'draftLoading'
    && state.kind !== 'generating'
    && state.kind !== 'merged'
    && state.kind !== 'authError'
    && state.kind !== 'submitted'
  const contextSummary = chatContextSummary(pr, diff, reviewCoverage, result, selectedContext, selectedContextLocation)
  const statusMessage = state.kind === 'draftLoading'
    ? 'Checking for a saved review draft'
    : state.kind === 'generating'
      ? formatReviewActivityLabel(activity.entries[activity.entries.length - 1]?.message ?? 'Generating review')
      : state.kind === 'submitted'
        ? 'Review submitted'
        : saving
          ? 'Saving review draft'
          : submitting
            ? 'Submitting review'
            : ''

  return {
    model: {
      intellijAssisted,
      intellijAssistedEnabled,
      deepSetup: deepSetup?.prKey === (pr ? prKey(pr) : '') ? deepSetup : null,
      retainedDeepReviews,
      deepMaintenanceError,
      deepBusy,
      pr,
      state,
      activity,
      draftIdentity,
      result,
      diff,
      validationDiff,
      diffUnavailable,
      inlineComments: partition.adjusted,
      orphanComments: partition.orphans,
      qualityReport,
      qualityRiskCount,
      preflight,
      recommendation,
      coverageGain: reviewCoverageGain,
      publishSections,
      commentsMovedToBody,
      focusAreasOverride,
      customInstructionsOverride,
      repositoryInstructions,
      repositoryInstructionsDraft,
      repositoryInstructionsSaving,
      repositoryInstructionsError,
      repositoryInstructionsSaved,
      chunkedMode,
      showReviewOverrides,
      saving,
      submitting,
      deleting,
      autosaveDirty,
      focusedCommentIdx,
      commentFocusRequestId,
      showChat,
      chatVisible,
      selectedContext,
      selectedContextLocation,
      pendingChatMessage,
      chatHasContent,
      chatHeight,
      renderedChatHeight,
      chatAvailableHeight,
      contextSummary,
      qualityExpanded,
      hasReview,
      canPlaceChatReply,
      chatCommentDraft: canPlaceChatReply ? chatCommentDraft : null,
      statusMessage,
    },
    actions: {
      setIntellijAssisted,
      continueDeepReview: (server: string) => {
        if (!pr || !deepSetup || deepSetup.prKey !== prKey(pr) || deepBusy) return
        const operationId = newOperationId()
        activeReviewOperationIdRef.current = operationId
        setDeepBusy(true)
        generationStartedAtRef.current = Date.now()
        dispatch({ type: 'startGenerating' })
        sendToHost({ type: 'continueDeepReview', operationId, number: pr.number, owner: pr.owner,
          repo: pr.repo, retainedId: deepSetup.retainedId, server })
      },
      ordinaryReview: () => { setIntellijAssisted(false); handleGenerate(true) },
      listDeepReviews: () => {
        const operationId = newOperationId()
        maintenanceOperationRef.current = operationId
        sendToHost({ type: 'listDeepReviews', operationId })
      },
      cleanupDeepReview: (retainedId: string) => {
        const operationId = newOperationId()
        maintenanceOperationRef.current = operationId
        sendToHost({ type: 'cleanupDeepReview', operationId, retainedId, projectClosed: true })
      },
      setFocusAreasOverride,
      setCustomInstructionsOverride,
      setRepositoryInstructionsDraft,
      saveRepositoryInstructions: handleSaveRepositoryInstructions,
      setChunkedMode,
      generate: () => handleGenerate(),
      generateIncremental: () => handleGenerate(true, true),
      cancel: handleCancel,
      save: handleSave,
      deleteDraft: handleDelete,
      reloadDraft: handleReloadDraft,
      keepDraft: () => dispatch({ type: 'keepDraft' }),
      reanchorDraft: () => dispatch({ type: 'reanchorDraft' }),
      submit: handleSubmit,
      verifyComment: handleVerifyComment,
      suggestFixComment: handleSuggestFixComment,
      applyVerifyAction: handleApplyVerifyAction,
      attachExamplePatch: handleAttachExamplePatch,
      editCommentHandlers,
      orphanHandlers,
      runQualityCheck: () => {
        setQualityExpanded(true)
        if (reviewBodyRef.current) reviewBodyRef.current.scrollTop = 0
      },
      applyQualityRepair,
      collapseQualityCheck: () => setQualityExpanded(false),
      focusComment: (index) => {
        commentNavigatedRef.current = true
        setFocusedCommentIdx(index)
      },
      focusPreviousComment: () => {
        commentNavigatedRef.current = true
        setFocusedCommentIdx((index) => adjacentCommentIndex(index, -1, partition.adjusted.length))
        setCommentFocusRequestId((requestId) => requestId + 1)
      },
      focusNextComment: () => {
        const navigated = commentNavigatedRef.current
        commentNavigatedRef.current = true
        setFocusedCommentIdx((index) => nextCommentIndex(index, partition.adjusted.length, navigated))
        setCommentFocusRequestId((requestId) => requestId + 1)
      },
      toggleChat: () => setChatVisible((visible) => !visible),
      openChat: () => setChatVisible(true),
      clearSelectedContext: () => setSelection(null),
      askAboutSelection: (question) => {
        if (!chatVisible) setChatVisible(true)
        setPendingChatMessage({ q: question, ctx: selectedContext, location: selectedContextLocation, id: Date.now() })
      },
      pendingMessageSent: () => setPendingChatMessage(null),
      placeChatReply: (body: string) => {
        const trimmed = body.trim()
        if (trimmed) setChatCommentDraft(trimmed)
      },
      cancelChatReplyPlacement: () => setChatCommentDraft(null),
      setChatHasContent,
      setChatHeight,
      commitChatHeight: (height) => saveChatHeight(height),
      startChatResize,
      openPr: () => {
        if (pr) sendToHost({ type: 'openUrl', url: pr.htmlUrl })
      },
      openSettings: () => sendToHost({ type: 'openSettings' }),
      openAuthGuide: () => {
        sendToHost({ type: 'openUrl', url: 'https://cli.github.com/manual/gh_auth_login' })
      },
      discardPendingChanges,
    },
    refs: {
      paneRef,
      reviewBodyRef,
    },
  }
}
