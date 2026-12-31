import { useId, useLayoutEffect, useRef, useState } from 'react'
import type {
  ButtonHTMLAttributes,
  ReactNode,
  CSSProperties,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { clsx as cx } from 'clsx'
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  CircleMinus,
  CircleX,
  Clock3,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { err } from './api'
import { safeColor, useApp, isElement } from './core'
import { inChatGPT } from './surface'
import { publicHost } from '../shared/host'
import type { ListItem } from '../shared/domain'
export function IconBtn({
  label,
  icon: Icon,
  size = 16,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon?: LucideIcon; label: string; size?: number }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cx('icon-btn', className)}
      {...props}
    >
      {Icon && <Icon size={size} />}
      {children}
    </button>
  )
}
export function Spinner({ size = 15 }: { size?: number }) {
  return <LoaderCircle size={size} className="spinning" aria-label="Loading" />
}
export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" className="loading">
      <Spinner />
      {label}
    </div>
  )
}
export function Failure<T>({
  error,
  retry,
  compact = false,
}: {
  error: unknown
  retry?: () => T
  compact?: boolean
}) {
  return (
    <div className={cx('failure', compact && 'compact')} role="alert">
      <AlertCircle size={16} />
      <span>{err(error)}</span>
      {retry && (
        <button type="button" className="btn sm" onClick={() => void retry()}>
          Try again
        </button>
      )}
    </div>
  )
}
export function Empty({
  icon: Icon,
  title,
  detail,
  children,
}: {
  icon: LucideIcon
  title: string
  detail?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="empty">
      <Icon size={31} strokeWidth={1.45} />
      <h3>{title}</h3>
      {detail && <div className="sub">{detail}</div>}
      {children}
    </div>
  )
}
export function Avatar({ name, size = 20 }: { name: string; size?: number }) {
  const [failed, set] = useState(false)
  const { profile } = useApp()
  return (
    <span
      className={'avatar ' + safeColor(name)}
      style={{ width: size, height: size, fontSize: Math.min(15, Math.round(size * 0.52)) }}
      title={'@' + name}
    >
      {profile.host !== publicHost || failed || !/^[a-z0-9-]{1,60}$/i.test(name) ? (
        name[0]?.toUpperCase()
      ) : (
        <img
          alt=""
          draggable={false}
          loading="lazy"
          referrerPolicy="no-referrer"
          src={'https://avatars.githubusercontent.com/' + encodeURIComponent(name) + '?size=' + size * 2}
          onError={() => set(true)}
        />
      )}
    </span>
  )
}
export function PRIcon({ item, size = 17 }: { item: Pick<ListItem, 'state' | 'draft'>; size?: number }) {
  const Icon =
    item.state === 'merged'
      ? GitMerge
      : item.state === 'closed'
        ? GitPullRequestClosed
        : item.draft
          ? GitPullRequestDraft
          : GitPullRequest
  return (
    <Icon
      size={size}
      className={'state-icon ' + (item.draft && item.state === 'open' ? 'draft' : item.state)}
      aria-label={item.state === 'open' && item.draft ? 'Draft' : item.state}
    />
  )
}
export function Status({ item }: { item: Pick<ListItem, 'state' | 'draft'> }) {
  const label = item.state === 'open' && item.draft ? 'draft' : item.state
  return (
    <span className={'status ' + label}>
      <PRIcon item={item} size={13} />
      {label.charAt(0).toUpperCase() + label.slice(1)}
    </span>
  )
}
export function checkState(s: string | null) {
  const v = s?.toLowerCase()
  return v === 'success'
    ? 'pass'
    : v === 'skipped' || v === 'neutral'
      ? 'skip'
      : [
            'failure',
            'error',
            'timed_out',
            'cancelled',
            'stale',
            'action_required',
            'startup_failure',
          ].includes(v || '')
        ? 'fail'
        : v
          ? 'wait'
          : 'none'
}
export function CI({ value, size = 15 }: { value: string | null; size?: number }) {
  const state = checkState(value)
  const Icon =
    state === 'pass'
      ? CircleCheck
      : state === 'fail'
        ? CircleX
        : state === 'skip'
          ? CircleMinus
          : state === 'wait'
            ? Clock3
            : CircleDashed
  return (
    <Icon
      className={'ci ' + state}
      size={size}
      strokeWidth={2.1}
      aria-label={value?.toLowerCase() || 'No checks'}
    />
  )
}
export function Delta({ item }: { item: { additions: number; deletions: number } }) {
  return (
    <span className="delta">
      <span>+{item.additions.toLocaleString()}</span> <span>−{item.deletions.toLocaleString()}</span>
    </span>
  )
}
export function Link({
  url,
  children,
  icon = false,
  className,
  title,
}: {
  url: string
  children: ReactNode
  icon?: boolean
  className?: string
  title?: string
}) {
  const { browse } = useApp()
  return (
    <a
      href={url}
      className={className}
      title={title || url}
      onClick={(e) => {
        e.preventDefault()
        browse(url)
      }}
    >
      {children}
      {icon && <ExternalLink size={12} />}
    </a>
  )
}
export function Dialog({
  title,
  subtitle,
  children,
  close,
  footer,
  width = 520,
  className = '',
  busy = false,
}: {
  title: ReactNode
  subtitle?: ReactNode
  children: ReactNode
  close: () => void
  footer?: ReactNode
  width?: number
  className?: string
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const name = useId()
  useLayoutEffect(() => {
    const d = ref.current
    if (!d) {
      return
    }
    d.showModal()
    const first = d.querySelector<HTMLElement>('[data-focus]')
    first?.focus()
    return () => d.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      style={{ width }}
      className={'dialog ' + className}
      aria-labelledby={name}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) {
          close()
        }
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          const b = e.currentTarget.getBoundingClientRect()
          if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) {
            close()
          }
        }
      }}
    >
      <header>
        <div className="grow min0">
          <h2 id={name}>{title}</h2>
          {subtitle && <div className="sub">{subtitle}</div>}
        </div>
        <IconBtn icon={X} label="Close" onClick={close} disabled={busy} />
      </header>
      <div className="dialog-content">{children}</div>
      {footer && <footer>{footer}</footer>}
    </dialog>,
    document.body,
  )
}

// Fixed overlays use viewport coordinates even when ChatGPT reserves room
// for its composer. The host can change these insets without resizing the frame.
export function popupBounds() {
  const panel = inChatGPT ? document.getElementById('root')?.getBoundingClientRect() : undefined
  return panel ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight)
}

type MenuChildren = ReactNode | ((close: () => void) => ReactNode)
export function Menu({
  label,
  trigger,
  children,
  align = 'end',
  btn = 'icon-btn',
  width = 208,
  disabled = false,
  caret = false,
  className = '',
}: {
  label: string
  trigger: ReactNode
  children: MenuChildren
  align?: 'start' | 'end'
  btn?: string
  width?: number
  disabled?: boolean
  caret?: boolean
  className?: string
}) {
  const [portal, renderIn] = useState<Element | null>(null)
  const open = portal !== null
  const closeMenu = () => renderIn(null)
  const triggerRef = useRef<HTMLButtonElement>(null),
    box = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<CSSProperties>({})
  useLayoutEffect(() => {
    if (!open) {
      return
    }
    function position() {
      if (!box.current || !triggerRef.current) {
        return
      }
      const b = triggerRef.current.getBoundingClientRect()
      const bounds = popupBounds()
      const height = inChatGPT ? box.current.scrollHeight : box.current.offsetHeight
      const menuWidth = inChatGPT ? box.current.offsetWidth : width
      const left = Math.max(
        bounds.left + 8,
        Math.min(bounds.right - menuWidth - 8, align === 'end' ? b.right - menuWidth : b.left),
      )
      const above = b.bottom + height + 8 > bounds.bottom && b.top > bounds.top + bounds.height / 2
      const space = above ? b.top - bounds.top : bounds.bottom - b.bottom
      setPlace({
        left,
        top: above ? undefined : b.bottom + 5,
        bottom: above ? innerHeight - b.top + 5 : undefined,
        maxHeight: Math.max(inChatGPT ? 0 : 120, space - 18),
      })
    }
    position()
    const out = (e: Event) => {
      if (
        !isElement(e.target) ||
        box.current?.contains(e.target) ||
        triggerRef.current?.contains(e.target)
      ) {
        return
      }
      renderIn(null)
    }
    // The file tree and diff scroll independently and perform layout-driven
    // scrolls during hydration. Only reposition for a scroll that moves our anchor.
    const scroll = (e: Event) => {
      const anchor = triggerRef.current
      if (anchor && (e.target === document || (isElement(e.target) && e.target.contains(anchor)))) {
        position()
      }
    }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        renderIn(null)
        triggerRef.current?.focus()
      }
      if (
        ['ArrowDown', 'ArrowUp'].includes(e.key) &&
        !(isElement(e.target) && e.target.matches('input'))
      ) {
        e.stopPropagation()
        e.preventDefault()
        const opts = Array.from(box.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') || [])
        const elements: ReadonlyArray<Element> = opts
        const index = elements.indexOf(document.activeElement ?? document.body)
        opts[(index + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus()
      }
    }
    document.addEventListener('pointerdown', out, true)
    window.addEventListener('resize', position)
    window.addEventListener('perch-theme', position)
    window.addEventListener('keydown', key, true)
    document.addEventListener('scroll', scroll, true)
    return () => {
      document.removeEventListener('pointerdown', out, true)
      window.removeEventListener('resize', position)
      window.removeEventListener('perch-theme', position)
      window.removeEventListener('keydown', key, true)
      document.removeEventListener('scroll', scroll, true)
    }
  }, [open, align, width])
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        className={btn}
        aria-haspopup="menu"
        aria-expanded={open}
        ref={triggerRef}
        disabled={disabled}
        onClick={(e) => renderIn(open ? null : e.currentTarget.closest('dialog') || document.body)}
      >
        {trigger}
        {caret && <ChevronDown size={13} />}
      </button>
      {open &&
        createPortal(
          <div
            className={'menu ' + className}
            role="menu"
            ref={box}
            style={{ width, ...place }}
            onClick={(e) => {
              e.stopPropagation()
              if (isElement(e.target) && e.target.closest('button:not([data-keep])')) {
                renderIn(null)
              }
            }}
          >
            {typeof children === 'function' ? children(closeMenu) : children}
          </div>,
          portal,
        )}
    </>
  )
}
export function MenuItem({
  icon: Icon,
  children,
  active,
  hint,
  danger = false,
  keep = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon
  active?: boolean
  hint?: ReactNode
  danger?: boolean
  keep?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={cx('menu-item', active && 'active', danger && 'danger')}
      data-keep={keep ? '' : undefined}
      {...props}
    >
      {Icon && <Icon size={15} />}
      <span className="grow ellipsis">{children}</span>
      {active && <Check size={14} />}
      {hint && <small>{hint}</small>}
    </button>
  )
}
export function Resize({
  value,
  min,
  max,
  onChange,
  reverse = false,
  label,
}: {
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  reverse?: boolean
  label: string
}) {
  const adjust = (v: number) => onChange(Math.max(min, Math.min(max, v)))
  function start(e: ReactPointerEvent) {
    const x = e.clientX
    e.preventDefault()
    document.body.classList.add('resizing')
    const move = (m: PointerEvent) => adjust(value + (m.clientX - x) * (reverse ? -1 : 1))
    function stop() {
      document.body.classList.remove('resizing')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
  }
  return (
    <div
      role="separator"
      aria-label={label}
      aria-valuenow={value}
      aria-orientation="vertical"
      tabIndex={0}
      className="resize-grip"
      onPointerDown={start}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          adjust(value + ((e.key === 'ArrowRight') !== reverse ? 12 : -12))
        }
      }}
    />
  )
}
