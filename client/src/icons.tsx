// Line icons: the stroke color follows the text (.icon-btn svg path sets stroke uniformly)

/** Storage box: retire = put away, not delete */
export function RetireIcon() {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
      <path d="M2.5 4h15v3.5h-15z M4 7.5v8a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-8 M8 11h4" />
    </svg>
  )
}

export function CaretIcon() {
  return (
    <svg className="caret" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
