import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

/**
 * The rows of a table that can grow without limit: only those on or near the
 * screen are drawn, so 12,000 bills open as fast as 40. Use it inside <tbody>
 * in place of `list.map(...)`:
 *
 *   <Rows of={bills}>{(bill) => <tr key={bill.id}>…</tr>}</Rows>
 *
 * The callback returns exactly one <tr>. Short lists are drawn whole.
 */
export function Rows<T>({ of, children }: { of: T[]; children: (row: T, index: number) => React.ReactElement }) {
  return of.length <= WHOLE ? <>{of.map(children)}</> : <Windowed of={of}>{children}</Windowed>
}

const WHOLE = 80
const NEAR = 250 // px beyond the screen that must always be drawn
const AHEAD = 900 // px drawn beyond the screen each time more is needed

function Windowed<T>({ of, children }: { of: T[]; children: (row: T, index: number) => React.ReactElement }) {
  const n = of.length
  const above = useRef<HTMLTableRowElement>(null)
  const known = useRef<number[]>([]) // measured heights; a row never drawn counts as `usual`
  const usual = useRef(38)
  const [drawn, setDrawn] = useState({ from: 0, to: 40 })
  const from = Math.min(drawn.from, Math.max(0, n - 40)), to = Math.min(n, Math.max(drawn.to, from + 1))

  const height = (a: number, b: number) => {
    let h = 0
    for (let i = a; i < b; i++) h += known.current[i] ?? usual.current
    return h
  }
  const at = (y: number) => {
    let i = 0
    for (let h = 0; i < n - 1 && (h += known.current[i] ?? usual.current) <= y; i++);
    return i
  }
  const fit = () => {
    const mark = above.current
    if (!mark) return
    const y = -mark.getBoundingClientRect().top, screen = window.innerHeight
    if (at(y - NEAR) >= from && at(y + screen + NEAR) < to) return
    setDrawn({ from: at(y - AHEAD), to: at(y + screen + AHEAD) + 1 })
  }
  const latest = useRef(fit)
  latest.current = fit

  useLayoutEffect(() => {
    let tr = above.current?.nextElementSibling as HTMLElement | null, sum = 0
    for (let i = from; i < to && tr; i++, tr = tr.nextElementSibling as HTMLElement | null) sum += known.current[i] = tr.getBoundingClientRect().height
    const guessed = usual.current
    if (sum && known.current.length <= to - from) usual.current = sum / (to - from) // the first rows seen
    if (Math.abs(guessed - usual.current) > 0.5) setDrawn((d) => ({ ...d })) // size the gaps by it
    holdColumns(above.current?.closest('table'))
    fit()
  })
  useEffect(() => {
    // Capture, because the box that scrolls may be the page, a card or a dialog.
    const scrolled = () => flushSync(() => latest.current())
    const resized = () => { known.current = []; releaseColumns(above.current?.closest('table')); latest.current() }
    document.addEventListener('scroll', scrolled, { capture: true, passive: true })
    window.addEventListener('resize', resized)
    return () => { document.removeEventListener('scroll', scrolled, true); window.removeEventListener('resize', resized) }
  }, [])

  return <>
    <Gap mark={above} height={height(0, from)} />
    {of.slice(from, to).map((row, i) => children(row, from + i))}
    <Gap height={height(to, n)} />
  </>
}

function Gap({ height, mark }: { height: number; mark?: React.Ref<HTMLTableRowElement> }) {
  return <tr ref={mark} aria-hidden="true" className="rows-gap"><td colSpan={99} style={{ height }} /></tr>
}

/** Keep a column from narrowing as wider rows leave the screen, while it all still fits. */
function holdColumns(table?: HTMLTableElement | null) {
  const heads = table?.tHead?.rows[0]?.cells
  if (!table || !heads) return
  const widths = [...heads].map((th) => th.getBoundingClientRect().width)
  widths.forEach((w, i) => { heads[i].style.minWidth = `${w}px` })
  if (table.offsetWidth > table.parentElement!.clientWidth + 1) releaseColumns(table)
}
function releaseColumns(table?: HTMLTableElement | null) {
  for (const th of table?.tHead?.rows[0]?.cells ?? []) (th as HTMLElement).style.minWidth = ''
}
