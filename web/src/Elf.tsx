export type Mood = "on_duty" | "working" | "sleeping" | "attention";
export const MOOD: Record<Mood, string> = { on_duty: "On duty", working: "Working", sleeping: "Sleeping", attention: "Needs your attention" };

/** The Elf: round spectacles, and a cap folded from a sheet of paper with its corner turned down. */
export function Elf({ mood = "on_duty", size = 120 }: { mood?: Mood; size?: number }) {
  return (
    <svg className={`elf elf-${mood}`} width={size} height={size} viewBox="0 0 140 140" role="img" aria-label={`The Elf: ${MOOD[mood]}`}>
      <ellipse cx="70" cy="132" rx="40" ry="5" fill="#20302a" opacity=".1" />
      <path d="M36 134c0-20 14-30 34-30s34 10 34 30z" fill="#1f4d3a" />
      <path d="M56 106l14 14 14-14-3-5H59z" fill="#f7f1e3" />
      <circle cx="70" cy="126" r="2.2" fill="#e0a23b" />
      <g className="elf-head">
        <path d="M34 78C22 74 12 64 8 52c12-1 24 5 31 14z" fill="#e9b98d" /><path d="M31 72c-7-3-12-8-15-14 7 1 13 4 18 9z" fill="#d99f72" />
        <path d="M106 78c12-4 22-14 26-26-12-1-24 5-31 14z" fill="#e9b98d" /><path d="M109 72c7-3 12-8 15-14-7 1-13 4-18 9z" fill="#d99f72" />
        <path d="M34 72c0 24 15 39 36 39s36-15 36-39c0-20-15-32-36-32S34 52 34 72z" fill="#f3cda5" />
        <path d="M31 66C30 34 50 12 92 10L82 28c17 7 27 20 27 38-12-9-26-12-39-12s-27 3-39 12z" fill="#1f4d3a" />
        <path d="M92 10L82 28l19-2z" fill="#e0a23b" />
        <path d="M44 48c4-12 13-20 26-24M52 50c3-8 9-14 18-17" stroke="#3c6f58" strokeWidth="2.4" strokeLinecap="round" fill="none" />
        <path d="M29 68c10-11 25-16 41-16s31 5 41 16l-3 6c-10-9-23-13-38-13s-28 4-38 13z" fill="#fffdf8" />
        <g fill="none" stroke="#20302a" strokeWidth="2.8"><circle cx="55" cy="82" r="11" fill="#fffdf8" fillOpacity=".55" /><circle cx="85" cy="82" r="11" fill="#fffdf8" fillOpacity=".55" /><path d="M66 81c2.500-2 5.500-2 8 0" /></g>
        {mood === "sleeping" ? <path d="M50 83c3 3 7 3 10 0M80 83c3 3 7 3 10 0" stroke="#20302a" strokeWidth="2.6" strokeLinecap="round" fill="none" />
          : <g className="elf-eyes" fill="#20302a"><circle cx="55" cy="82" r="3.600" /><circle cx="85" cy="82" r="3.600" /></g>}
        <circle cx="46" cy="95" r="4" fill="#e58f6b" opacity=".35" /><circle cx="94" cy="95" r="4" fill="#e58f6b" opacity=".35" />
        {mood === "attention" ? <ellipse cx="70" cy="101" rx="3.500" ry="3" fill="#8a4a33" /> : <path d={mood === "sleeping" ? "M66 101c3 1.500 5 1.500 8 0" : "M62 99c5 5 11 5 16 0"} stroke="#8a4a33" strokeWidth="2.600" strokeLinecap="round" fill="none" />}
      </g>
      {mood === "working" && <g className="elf-sheet"><rect x="46" y="112" width="48" height="24" rx="3" fill="#fffdf8" stroke="#d9cfb6" /><path d="M53 119h34M53 125h26" stroke="#b9ae93" strokeWidth="2.400" strokeLinecap="round" /></g>}
      {mood === "sleeping" && <g className="elf-z" fill="#1f4d3a" fontFamily="inherit" fontWeight="700"><text x="108" y="36" fontSize="16">z</text><text x="120" y="22" fontSize="12">z</text></g>}
    </svg>
  );
}
