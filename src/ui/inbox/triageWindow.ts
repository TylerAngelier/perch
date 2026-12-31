import { useLayoutEffect, useState } from 'react'
import type { RefObject } from 'react'

// Keep headings in the DOM for sticky positioning and accessibility. Each
// section reserves the space of its offscreen rows with a pair of spacers.
export const rowHeight = 76
export const headingHeight = 50
const overscan = 10

export function revealRow(element: HTMLDivElement, index: number) {
  const section = [...element.querySelectorAll<HTMLElement>('[data-first]')].findLast(
    (s) => Number(s.dataset.first) <= index,
  )
  if (!section) {
    return
  }
  const column = element.getBoundingClientRect()
  const offset = section.getBoundingClientRect().top - column.top + element.scrollTop
  const y = offset + headingHeight + (index - Number(section.dataset.first)) * rowHeight
  if (y < element.scrollTop + headingHeight) {
    element.scrollTop = y - headingHeight
  } else if (y + rowHeight > element.scrollTop + element.clientHeight) {
    element.scrollTop = y + rowHeight - element.clientHeight
  }
}

export function useTriageWindow(list: RefObject<HTMLDivElement | null>, visible: boolean) {
  const [range, set] = useState({ top: 0, bottom: 1800 })
  useLayoutEffect(() => {
    const view = list.current
    if (!view || !visible) {
      return
    }
    const update = () => {
      const first = Math.floor(view.scrollTop / rowHeight)
      const top = (first - overscan) * rowHeight
      const bottom = (first + overscan + 1) * rowHeight + view.clientHeight
      set((r) => (r.top === top && r.bottom === bottom ? r : { top, bottom }))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(view)
    view.addEventListener('scroll', update)
    return () => {
      observer.disconnect()
      view.removeEventListener('scroll', update)
    }
  }, [list, visible])
  return (group: number, start: number, count: number) => {
    const offset = headingHeight * (group + 1) + rowHeight * start
    const first = Math.max(0, Math.min(count, Math.floor((range.top - offset) / rowHeight)))
    const last = Math.min(count, Math.max(first, Math.ceil((range.bottom - offset) / rowHeight)))
    return { first, last, before: first * rowHeight, after: (count - last) * rowHeight }
  }
}
