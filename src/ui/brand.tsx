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
export function Finch() {
  return (
    <svg
      aria-hidden="true"
      className="finch"
      viewBox="0 0 300 144"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path className="sun" d="M159 40a32 32 0 1 1 64 0 32 32 0 0 1-64 0" stroke="none" />
      <path d="M12 119q75-14 140-7c49 4 87-2 140-19M36 114q-10-5-16-16m37 14c-15-10-12-19-23-29M229 109c13-6 24-16 30-27m-11 16q14-1 23-11M58 114c27-2 47-4 79 0m32 2q25 2 54-3" />
      <path
        fill="currentColor"
        d="M46 99Q27 97 28 77q16 5 18 22m3 7q1-18 15-21-2 15-15 21M254 90q-5-16 8-25 6 13-8 25m8 6q16-15 25-12-8 12-25 12M31 111Q14 108 9 95q15 4 22 16"
      />
      <path d="m147 95-6 16-9 1m9-1 6 3m16-18 3 16-7 3m7-3 7 2" />
      <path
        className="feather"
        d="M111 59c30 4 31-34 57-36 16-2 26 7 29 19l18 8-19 4c-4 36-29 53-58 43-15-5-23-13-31-28L72 53l42 10"
      />
      <path
        fill="currentColor"
        d="M197 42.5 215 50l-19 4q1-7 1-11.5M86 56l-16-4.5 29 18-17 2.5 38 5-8-14Z"
      />
      <path d="M136 50q-8 20-50 11c17 18 48 28 66 15 19-15 6-29-16-26Z" className="feather" />
      <path d="M102 65q25 8 39-6m-26 12q18 5 30-7m-16 10q13 1 20-7m-33 12q7 8 16 10m-5-7q5 6 13 9m-4-8q3 5 10 8m14-63 1-7m4 4 5-10m1 8 8-4m1 43c-3 11-9 18-17 21m21-15q-4 10-12 15" />
      <circle cx="181.5" cy="39.5" r="3.7" fill="currentColor" />
      <circle cx="182.5" cy="38.2" r="1.1" fill="var(--bg)" stroke="none" />
      <path d="M70 22v23M59 33l23 1M64 25l13 17M62 41l17-15m161 1-2 18m-7-10 16 2m-11 22 1 7m-4-4 7 1M107 12v11m-6-5 12-1" />
    </svg>
  )
}
