import { useState } from 'react'
import {
  AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { DELETE_COMMENT_DESCRIPTION } from './diffHelpers'

const reasons = ['Incorrect', 'Intentional behavior', 'Duplicate', 'Not important'] as const

export function DeleteCommentContent({ onDelete }: { onDelete: () => void }) {
  return (
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>Delete this comment?</AlertDialogTitle>
        <AlertDialogDescription>{DELETE_COMMENT_DESCRIPTION}</AlertDialogDescription>
      </AlertDialogHeader>
      <DeletionOptions onDelete={onDelete} />
    </AlertDialogContent>
  )
}

// Mount inside the dialog portal so cancelling discards the selection.
function DeletionOptions({ onDelete }: { onDelete: () => void }) {
  const [reason, setReason] = useState('')
  function confirm() {
    const selected = reasons.find(label => label === reason)
    onDelete()
    if (!selected) return
    try {
      const key = `pr-pilot.dismissals.${selected}`
      const count = Number(window.localStorage.getItem(key))
      if (!Number.isSafeInteger(count) || count < 0) {
        console.warn('[pr-pilot] Invalid local dismissal count; feedback not recorded')
        return
      }
      window.localStorage.setItem(key, String(count + 1))
    } catch (error) {
      console.warn('[pr-pilot] Could not record local dismissal feedback', error)
    }
  }
  return (
    <>
      <label className="grid gap-1 text-sm">
        Reason (optional)
        <select value={reason} onChange={event => setReason(event.target.value)}
          className="rounded border border-border bg-background p-2 text-foreground">
          <option value="">No feedback</option>
          {reasons.map(label => <option key={label}>{label}</option>)}
        </select>
      </label>
      <p className="text-xs text-muted-foreground">Only a count per reason is saved locally. Nothing is sent to GitHub or the AI provider.</p>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={confirm} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
          Delete
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  )
}
