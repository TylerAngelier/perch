import { useState } from 'react'
import { ChevronDown, ChevronUp, Clock3, MessageCircle, Unlink } from 'lucide-react'
import type { LinkedReview, Ref } from '../../shared/domain'
import type { ChatAction } from '../../shared/contracts/chatgpt'
import { key } from '../../shared/domain'
import { cache, fullDate, refOf, short, useApp, when } from '../core'
import { useReview } from '../reviewContext'
import { err } from '../api'
import { extension } from '../surface'
import { IconBtn } from '../components'

function useReviewChats(pr: Ref) {
  const { recent, toast } = useApp()
  const [busy, setBusy] = useState(false)
  const current = extension?.activeChat()
  const chats = recent.find((item) => key(pr) === key(item))?.chats ?? []
  const linked = current
    ? recent.find((item) => item.chats?.some((chat) => chat.id === current))
    : undefined
  async function update(action: ChatAction) {
    if (!extension || busy) {
      return
    }
    try {
      setBusy(true)
      await extension.chat(refOf(pr), action)
      if (action.type !== 'resume') {
        await cache.invalidateQueries({ queryKey: ['index'] })
        toast(
          action.type === 'forget'
            ? 'Review link removed. Your chat is unchanged.'
            : 'Review linked to this chat',
        )
      }
    } catch (error) {
      toast(err(error), true)
    } finally {
      setBusy(false)
    }
  }
  return { busy, chats, current, update, linked }
}

export function ResumeChat({ pull, history }: { pull: Ref; history?: boolean }) {
  const [expanded, expand] = useState(false)
  const state = useReviewChats(pull)
  const { chats, update, current, busy } = state
  const latest = chats[0]
  if (!latest) {
    return null
  }
  return (
    <>
      {latest.id !== current && (
        <button
          type="button"
          className="btn sm ghost resume-review"
          disabled={busy}
          title={'Resume ' + key(pull) + ' in ChatGPT · ' + fullDate(latest.updated)}
          aria-label="Resume chat"
          onClick={() => void update({ type: 'resume', id: latest.id })}
        >
          <Clock3 size={15} />
          <span>Resume chat</span>
        </button>
      )}
      {history && (
        <IconBtn
          icon={expanded ? ChevronUp : ChevronDown}
          label={(expanded ? 'Hide' : 'Show') + ' chats for ' + key(pull)}
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        />
      )}
      {history && expanded && (
        <div className="linked-chats">
          <Links state={state} />
        </div>
      )}
    </>
  )
}

function chatLabel(chat: LinkedReview, number: number, current?: string) {
  if (chat.id === current) {
    return 'Current chat'
  }
  return 'Review ' + number + ' · ' + short(chat.head) + ' · ' + when(chat.updated)
}

function Links({ state }: { state: ReturnType<typeof useReviewChats> }) {
  const { chats, current, busy, update } = state
  return (
    <>
      {chats.map((chat, index) => (
        <div key={chat.id} className="row">
          <span className="grow ellipsis" title={fullDate(chat.updated)}>
            {chatLabel(chat, chats.length - index, current)}
          </span>
          {chat.id !== current && (
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void update({ type: 'resume', id: chat.id })}
            >
              Resume
            </button>
          )}
          <IconBtn
            icon={Unlink}
            label="Unlink this chat without deleting it"
            disabled={busy}
            onClick={() => void update({ type: 'forget', id: chat.id })}
          />
        </div>
      ))}
    </>
  )
}

export function ReviewChats() {
  const { pr } = useReview()
  const state = useReviewChats(pr)
  const { chats, update, current, busy, linked } = state
  const canLink = current && !chats.some((chat) => chat.id === current)
  if (!canLink && !chats.length) {
    return null
  }
  return (
    <div className="linked-chats">
      <strong>Review chats</strong>
      <Links state={state} />
      {canLink && (
        <button
          type="button"
          className="btn sm ghost"
          disabled={busy}
          onClick={() => void update({ type: 'link', head: pr.head, replace: !!linked })}
        >
          <MessageCircle size={14} />
          {linked
            ? 'Move current chat link from ' + key(linked) + ' to this PR'
            : 'Link current chat to this PR'}
        </button>
      )}
    </div>
  )
}
