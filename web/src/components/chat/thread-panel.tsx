import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, Maximize2, Minimize2, X } from "lucide-react"

const widthKey = "ds:thread-width"
const defaultRatio = 0.62

export function ThreadPanel({
  children,
  close
}: {
  children: ReactNode
  close: () => void
}) {
  const panel = useRef<HTMLElement>(null)
  const [available, setAvailable] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [ratio, setRatio] = useState(
    () => Number(localStorage.getItem(widthKey)) || defaultRatio
  )
  const compact = available < 740
  const split = !compact && !expanded
  const min = 360
  const max = available - 300
  const clamp = (value: number) =>
    Math.max(min, Math.min(max, Math.round(value)))
  const width = clamp(available * ratio)
  const drag = useRef(0)

  useLayoutEffect(() => {
    const body = panel.current!.parentElement!
    const measure = () => setAvailable(body.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    return () => observer.disconnect()
  }, [])

  function resize(value: number, persist = true) {
    const next = clamp(value) / available
    setRatio(next)
    if (persist) localStorage.setItem(widthKey, String(next))
  }

  return (
    <aside
      ref={panel}
      className="ds-panel ds-thread"
      data-split={split}
      style={{ width: split ? width : "100%" }}
    >
      {split && (
        <div
          className="ds-divider"
          role="separator"
          tabIndex={0}
          aria-label="Thread width"
          aria-orientation="vertical"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={width}
          aria-valuetext={width + " pixels"}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return
            drag.current = width + e.clientX
            e.currentTarget.setPointerCapture(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resize(drag.current - e.clientX, false)
          }}
          onPointerUp={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              resize(drag.current - e.clientX)
          }}
          onKeyDown={(e) => {
            const target: Record<string, number> = {
              ArrowLeft: width + 24,
              ArrowRight: width - 24,
              Home: min,
              End: max
            }
            if (typeof target[e.key] !== "number") return
            e.preventDefault()
            resize(target[e.key])
          }}
        />
      )}
      <div className="ds-row ds-panel-title">
        {compact && (
          <button title="Close thread" onClick={close}>
            <ArrowLeft size={20} />
          </button>
        )}
        <h2 className="flex-1">Thread</h2>
        {!compact && (
          <>
            <button
              title={expanded ? "Restore split view" : "Expand thread"}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
            <button title="Close thread" onClick={close}>
              <X size={20} />
            </button>
          </>
        )}
      </div>
      {children}
    </aside>
  )
}
