import { useEffect, useRef, type Dispatch, type RefObject } from 'react'
import { sendToHost, type PR } from '../../bridge/types'
import {
  clampChatHeight,
  effectiveChatAvailableHeight,
  saveChatHeight,
} from './chatHeight'
import {
  isSelectionInFormField,
  SELECTION_CAPTURE_DEBOUNCE_MS,
  type ChatSelection,
} from './reviewControllerState'
import { selectionLocation } from '@/lib/selectionLocation'

type Ref<T> = { current: T }

interface UseReviewChatEffectsOptions {
  pr: PR | null
  showChat: boolean
  chatVisible: boolean
  chatHeight: number
  renderedChatHeight?: number
  stateKind: string
  qualityExpanded?: boolean
  hasDeepSetup?: boolean
  paneRef: RefObject<HTMLDivElement | null>
  reviewBodyRef: RefObject<HTMLDivElement | null>
  chatHeightRef: Ref<number>
  setChatAvailableHeight: Dispatch<React.SetStateAction<number>>
  setChatHeightState: Dispatch<React.SetStateAction<number>>
  setSelection: Dispatch<React.SetStateAction<ChatSelection | null>>
}

export function useReviewChatEffects({
  pr,
  showChat,
  chatVisible,
  chatHeight,
  renderedChatHeight,
  stateKind,
  qualityExpanded = false,
  hasDeepSetup = false,
  paneRef,
  reviewBodyRef,
  chatHeightRef,
  setChatAvailableHeight,
  setChatHeightState,
  setSelection,
}: UseReviewChatEffectsOptions) {
  const activeHeight = renderedChatHeight ?? chatHeight
  const wasChatVisibleRef = useRef(false)
  const previousReviewLayoutRef = useRef<{
    prKey: string
    stateKind: string
    qualityExpanded: boolean
    hasDeepSetup: boolean
  } | null>(null)
  const measuredBoundsRef = useRef<{ container: number; body: number } | null>(null)

  useEffect(() => {
    if (!showChat) {
      wasChatVisibleRef.current = false
      return
    }
    if (chatVisible || wasChatVisibleRef.current) {
      sendToHost({ type: 'webviewLayoutChanged', reason: 'chat-panel' })
    }
    wasChatVisibleRef.current = chatVisible
  }, [showChat, chatVisible, activeHeight])

  useEffect(() => {
    if (!pr) {
      previousReviewLayoutRef.current = null
      measuredBoundsRef.current = null
      return
    }
    const nextLayout = {
      prKey: `${pr.owner}/${pr.repo}#${pr.number}`,
      stateKind,
      qualityExpanded,
      hasDeepSetup,
    }
    const previousLayout = previousReviewLayoutRef.current
    previousReviewLayoutRef.current = nextLayout
    if (
      previousLayout !== null
      && (
        previousLayout.prKey !== nextLayout.prKey
        || previousLayout.stateKind !== nextLayout.stateKind
        || previousLayout.qualityExpanded !== nextLayout.qualityExpanded
        || previousLayout.hasDeepSetup !== nextLayout.hasDeepSetup
      )
    ) {
      sendToHost({ type: 'webviewLayoutChanged', reason: `review-state:${stateKind}` })
    }
  }, [pr, stateKind, qualityExpanded, hasDeepSetup])

  useEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    const updateBounds = () => {
      const containerHeight = pane.getBoundingClientRect().height || window.innerHeight
      const reviewBodyHeight = reviewBodyRef.current?.getBoundingClientRect().height || containerHeight
      const roundedContainer = Math.round(pane.getBoundingClientRect().height)
      const roundedBody = Math.round(reviewBodyRef.current?.getBoundingClientRect().height ?? 0)
      const previousBounds = measuredBoundsRef.current
      if (roundedContainer > 0) {
        measuredBoundsRef.current = { container: roundedContainer, body: roundedBody }
        if (
          pr
          && previousBounds !== null
          && previousBounds.container === roundedContainer
          && previousBounds.body !== roundedBody
        ) {
          sendToHost({ type: 'webviewLayoutChanged', reason: 'review-body-bounds' })
        }
      }
      const availableHeight = effectiveChatAvailableHeight(
        containerHeight,
        renderedChatHeight ?? chatHeightRef.current,
        reviewBodyHeight,
      )
      setChatAvailableHeight(availableHeight)
      const clamped = clampChatHeight(chatHeightRef.current, availableHeight)
      chatHeightRef.current = clamped
      setChatHeightState(clamped)
      saveChatHeight(clamped)
    }
    updateBounds()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateBounds)
    observer.observe(pane)
    if (reviewBodyRef.current) observer.observe(reviewBodyRef.current)
    return () => observer.disconnect()
  }, [chatVisible, pr, renderedChatHeight, showChat, stateKind])

  useEffect(() => {
    if (!pr) {
      setSelection(null)
      return
    }

    function handleMouseUp(event: MouseEvent) {
      if ((event.target as HTMLElement).closest?.('.chat-pane__input')) return
      const selection = window.getSelection()
      const text = selection?.toString().trim() ?? ''
      if (text) setSelection({ text, location: selectionLocation(selection) })
    }

    // Keyboard selections fire no mouseup; capture them once the selection settles.
    let selectionTimer: ReturnType<typeof setTimeout> | null = null
    function captureKeyboardSelection() {
      selectionTimer = null
      const selection = window.getSelection()
      if (isSelectionInFormField(selection)) return
      const text = selection?.toString().trim() ?? ''
      if (text) setSelection({ text, location: selectionLocation(selection) })
    }
    function handleSelectionChange() {
      if (selectionTimer !== null) clearTimeout(selectionTimer)
      selectionTimer = setTimeout(captureKeyboardSelection, SELECTION_CAPTURE_DEBOUNCE_MS)
    }

    document.addEventListener('mouseup', handleMouseUp)
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => {
      document.removeEventListener('mouseup', handleMouseUp)
      document.removeEventListener('selectionchange', handleSelectionChange)
      if (selectionTimer !== null) clearTimeout(selectionTimer)
    }
  }, [pr])
}
