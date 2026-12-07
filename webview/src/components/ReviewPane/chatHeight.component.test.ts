import { act, fireEvent, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_HEIGHT_KEY,
  DEFAULT_CHAT_HEIGHT,
  MAX_CHAT_HEIGHT,
  MIN_CHAT_HEIGHT,
  chatHeightBounds,
  clampChatHeight,
  effectiveChatAvailableHeight,
  loadChatHeight,
  saveChatHeight,
} from './chatHeight'
import { ReviewPane } from './ReviewPane'
import { diffWithFiles, hostMessage, installHost, loadNoDraft, outgoingOf, pr } from './reviewPaneTestUtils'

describe('loadChatHeight', () => {
  it('falls back when a legacy persisted height cannot fit the chat controls', () => {
    localStorage.setItem(CHAT_HEIGHT_KEY, '100')

    expect(loadChatHeight()).toBe(DEFAULT_CHAT_HEIGHT)
  })

  it('preserves persisted heights within the usable range', () => {
    localStorage.setItem(CHAT_HEIGHT_KEY, String(MIN_CHAT_HEIGHT))

    expect(loadChatHeight()).toBe(MIN_CHAT_HEIGHT)
  })

  it('treats the boundary around the minimum as expected', () => {
    localStorage.setItem(CHAT_HEIGHT_KEY, String(MIN_CHAT_HEIGHT - 1))
    expect(loadChatHeight()).toBe(DEFAULT_CHAT_HEIGHT)

    localStorage.setItem(CHAT_HEIGHT_KEY, String(MIN_CHAT_HEIGHT + 1))
    expect(loadChatHeight()).toBe(MIN_CHAT_HEIGHT + 1)
  })

  it('falls back for missing, invalid, and oversized persisted values', () => {
    for (const value of [null, 'invalid', String(MAX_CHAT_HEIGHT + 1)]) {
      localStorage.clear()
      if (value !== null) localStorage.setItem(CHAT_HEIGHT_KEY, value)

      expect(loadChatHeight()).toBe(DEFAULT_CHAT_HEIGHT)
    }
  })

  it('clamps a valid persisted height to leave room for the review', () => {
    localStorage.setItem(CHAT_HEIGHT_KEY, String(MAX_CHAT_HEIGHT))

    expect(loadChatHeight(localStorage, 500)).toBe(260)
    expect(chatHeightBounds(500)).toEqual({ min: MIN_CHAT_HEIGHT, max: 260 })
  })

  it('uses a compact range when the panel cannot fit the normal minimum', () => {
    expect(chatHeightBounds(400)).toEqual({ min: 160, max: 160 })
    expect(clampChatHeight(MAX_CHAT_HEIGHT, 400)).toBe(160)
    expect(chatHeightBounds(200)).toEqual({ min: 0, max: 0 })
  })

  it('reduces chat capacity when fixed review chrome collapses the scroll body', () => {
    expect(effectiveChatAvailableHeight(500, 260, 34)).toBe(374)
    expect(clampChatHeight(260, effectiveChatAvailableHeight(500, 260, 34))).toBe(134)
    expect(effectiveChatAvailableHeight(500, 260, 200)).toBe(500)
  })

  it('survives restricted contexts where accessing window.localStorage throws SecurityError', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Blocked by sandbox', 'SecurityError')
      },
    })
    try {
      expect(loadChatHeight(undefined, 900)).toBe(DEFAULT_CHAT_HEIGHT)
      expect(() => saveChatHeight(320)).not.toThrow()
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor)
      }
    }
  })
})

describe('ReviewPane layout notifications', () => {
  afterEach(() => {
    delete (window as unknown as { cefQuery?: unknown }).cefQuery
  })

  it('does not send a webviewLayoutChanged message when no PR is selected', () => {
    const cefQuery = installHost()

    render(createElement(ReviewPane, { pr: null }))

    expect(cefQuery).not.toHaveBeenCalled()
  })

  it('notifies the host across review state transitions and chat open/close', () => {
    const cefQuery = installHost()
    const diff = diffWithFiles(1)

    render(createElement(ReviewPane, { pr }))
    loadNoDraft(diff)
    expect(outgoingOf(cefQuery, 'webviewLayoutChanged').map((entry) => entry.reason)).toEqual([
      'review-state:draftLoading',
      'review-state:noDraft',
    ])

    cefQuery.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Generate Review' }))
    act(() => {
      hostMessage({
        type: 'reviewResult',
        prKey: 'acme/widget#42',
        result: { summary: 'Done.', verdict: 'COMMENT', lineComments: [] },
        diff,
        validationDiff: diff,
      })
    })
    const [save] = outgoingOf(cefQuery, 'saveDraft')
    act(() => {
      hostMessage({
        type: 'draftSaved',
        prKey: 'acme/widget#42',
        reviewId: 'draft-1',
        saveId: save.saveId as number,
        commentsDropped: false,
      })
    })

    expect(outgoingOf(cefQuery, 'webviewLayoutChanged').map((entry) => entry.reason)).toEqual([
      'review-state:generating',
      'review-state:reviewUnsaved',
      'review-state:draftPresent',
    ])

    cefQuery.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }))
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }))

    expect(outgoingOf(cefQuery, 'webviewLayoutChanged').map((entry) => entry.reason)).toEqual([
      'chat-panel',
      'chat-panel',
    ])
  })

  it('notifies the host when the scroll body resizes inside a fixed pane height', () => {
    const originalResizeObserver = window.ResizeObserver
    const callbacks: ResizeObserverCallback[] = []
    class ControlledResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.push(callback)
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, 'ResizeObserver', { writable: true, value: ControlledResizeObserver })

    try {
      const cefQuery = installHost()
      render(createElement(ReviewPane, { pr }))

      const pane = screen.getByTestId('review-pane-content')
      const body = screen.getByTestId('review-scroll-body')
      let bodyHeight = 880
      vi.spyOn(pane, 'getBoundingClientRect').mockImplementation(() => ({
        height: 940,
        width: 1000,
        top: 0,
        left: 0,
        bottom: 940,
        right: 1000,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }))
      vi.spyOn(body, 'getBoundingClientRect').mockImplementation(() => ({
        height: bodyHeight,
        width: 1000,
        top: 60,
        left: 0,
        bottom: 60 + bodyHeight,
        right: 1000,
        x: 0,
        y: 60,
        toJSON: () => ({}),
      }))

      act(() => {
        for (const callback of callbacks) callback([], {} as ResizeObserver)
      })
      cefQuery.mockClear()

      bodyHeight = 835
      act(() => {
        for (const callback of callbacks) callback([], {} as ResizeObserver)
      })

      expect(outgoingOf(cefQuery, 'webviewLayoutChanged')).toEqual([
        expect.objectContaining({ reason: 'review-body-bounds' }),
      ])
    } finally {
      Object.defineProperty(window, 'ResizeObserver', { writable: true, value: originalResizeObserver })
    }
  })
})

