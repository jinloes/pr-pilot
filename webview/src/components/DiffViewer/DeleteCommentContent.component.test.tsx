import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AlertDialog, AlertDialogTrigger } from '@/components/ui/alert-dialog'
import { DeleteCommentContent } from './DeleteCommentContent'

const key = 'pr-pilot.dismissals.Duplicate'

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem(key)
})

function open() {
  const remove = vi.fn()
  render(<AlertDialog defaultOpen>
    <AlertDialogTrigger>Reopen</AlertDialogTrigger>
    <DeleteCommentContent onDelete={remove} />
  </AlertDialog>)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Duplicate' } })
  return remove
}

it('counts only confirmed feedback', () => {
  localStorage.setItem(key, '2')
  const remove = open()
  expect(localStorage.getItem(key)).toBe('2')
  fireEvent.click(screen.getByText('Delete'))
  expect(remove).toHaveBeenCalledOnce()
  expect(localStorage.getItem(key)).toBe('3')
})

it('discards cancelled feedback and permits deletion without a reason', () => {
  const remove = open()
  fireEvent.click(screen.getByText('Cancel'))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Reopen'))
  expect(screen.getByRole('combobox')).toHaveValue('')
  fireEvent.click(screen.getByText('Delete'))
  expect(remove).toHaveBeenCalledOnce()
  expect(localStorage.getItem(key)).toBeNull()
})

it('does not block deletion when local storage is unavailable', () => {
  const remove = open()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
  fireEvent.click(screen.getByText('Delete'))
  expect(remove).toHaveBeenCalledOnce()
  expect(warn).toHaveBeenCalled()
})
