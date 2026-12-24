export function Brand({ size = 24 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} fill="none" aria-hidden="true" className="brand">
      <path
        fill="currentColor"
        d="M4 6.7 17.3 12l2.3-4.1a5.1 5.1 0 0 1 8.6-.1L31 8.9l-3.2 1.7c-1.3 8-5.7 12-13 12l-8 5.9.9-6.2-5.8-3.9h6.8l7 1.1C9.8 17.8 5.7 13.9 4 6.7Z"
      />
      <circle cx="24" cy="8.9" r="1.1" fill="white" />
      <path d="M14 26.8h12" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" />
    </svg>
  )
}
