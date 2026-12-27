const stops = ['#321f1c', '#92613a', '#ffe3a7', '#ae7948', '#553220', '#261c1a', '#a47a53', '#39231b']

export function Candles({ subdued }: { subdued: boolean }) {
  return <svg aria-hidden="true" className="candles" viewBox="0 90 700 660" fill="none">
    <defs>
      <linearGradient id="brass">
        {stops.map((color, i) => <stop key={color} offset={i / (stops.length - 1)} stopColor={color} />)}
      </linearGradient>
      <linearGradient id="wax">
        <stop stopColor="#995734" /><stop offset=".18" stopColor="#ffd39a" />
        <stop offset=".4" stopColor="#fff2ce" /><stop offset=".83" stopColor="#d39a61" />
        <stop offset="1" stopColor="#81482e" />
      </linearGradient>
      <linearGradient id="shade" x2="0" y2="1">
        <stop stopColor="#fff0aa" /><stop offset=".26" stopColor="#ffab41" stopOpacity=".14" />
        <stop offset=".96" stopColor="#321c21" stopOpacity=".7" />
      </linearGradient>
      <radialGradient id="light">
        <stop stopColor="#ffdb77" stopOpacity=".92" /><stop offset=".19" stopColor="#ff9e36" stopOpacity=".46" />
        <stop offset=".54" stopColor="#ec6e22" stopOpacity=".12" /><stop offset="1" stopColor="#eb6a28" stopOpacity="0" />
      </radialGradient>
      <linearGradient id="fire" x2=".2" y2="1">
        <stop stopColor="#ff9a22" /><stop offset=".37" stopColor="#ffeb80" />
        <stop offset=".75" stopColor="#fffbd2" /><stop offset="1" stopColor="#ffa34e" />
      </linearGradient>
      <g id="stand">
        <path fill="url(#brass)" d="M-14 0 Q-12 44 -25 56 C-52 84 -14 95 -12 120 L-9 162 Q-10 184 -35 199 Q-46 211 -62 215 L-81 221 Q-92 232 -82 240 Q0 256 82 240 Q92 232 81 221 L62 215 Q46 211 35 199 Q10 184 9 162 L12 120 C14 95 52 84 25 56 Q12 44 14 0Z"/>
        <ellipse cy="224" rx="81" ry="11" fill="url(#brass)" stroke="#c39156"/>
        <path fill="url(#brass)" d="M-72 -22 Q-71 7 -18 10 L18 10 Q71 7 72 -22Z"/>
        <ellipse cy="-22" rx="73" ry="9" fill="#62402a" stroke="#ffdaa2" strokeWidth="2"/>
        <path fill="url(#brass)" d="M-49 -70 L49 -70 L41 -34 Q42 -28 54 -20 Q0 -9 -54 -20 Q-42 -28 -41 -34Z"/>
        {[-69, -62, -31, 12, 47, 102, 169, 195, 207, 235].map((y, i) =>
          <rect key={y} y={y} x={-[53,50,45,24,25,23,18,35,49,87][i]}
            width={2 * [53,50,45,24,25,23,18,35,49,87][i]} height="6" rx="3"
            fill="url(#brass)" stroke="#c88a50" strokeWidth=".7"/>)}
      </g>
      <g id="flame">
        <circle cy="-54" r="240" fill="url(#light)"/>
        <circle cy="-42" r="86" fill="url(#light)"/>
        <path fill="url(#fire)" d="M6 -136 C-2 -100 -46 -62 -21 -27 Q1 -3 20 -27 C43 -57 7 -94 6 -136"/>
        <path fill="#fffdec" d="M1 -94 C-4 -72 -30 -35 -1 -21 Q26 -24 1 -94"/>
        <path fill="#bd7954" d="M-12 -24 Q0 -52 12 -24 Q0 -14 -12 -24" />
        <path d="M0 0 Q4 -15 -3 -31" stroke="#341f19" strokeWidth="4" strokeLinecap="round"/>
      </g>
    </defs>
    <ellipse cx="350" cy="760" rx="340" ry="63" fill="url(#light)" opacity=".36"/>
    {[[174, 231, 492], [526, 231, 492]].map(([x, top, base], i) =>
      <g key={x} opacity={subdued ? .68 : 1}>
        <use href="#stand" transform={'translate(' + x + ' ' + base + ')'} />
        <g transform={'translate(' + x + ' ' + top + ')'}>
          <use href="#flame" transform={i ? 'scale(-1 1)' : undefined} />
          <rect x="-36" width="72" height={base - top - 64} fill="url(#wax)" rx="5"/>
          <rect x="-36" width="72" height={base - top - 64} fill="url(#shade)" rx="5"/>
          <path fill="#ffe5aa" d="M-36 1 Q-38 -8 -22 -5 Q0 4 25 -6 Q40 -7 36 2 L34 38 Q27 53 26 31 Q25 7 12 16 Q-8 23 -15 10 Q-24 5 -27 27 Q-30 39 -34 26Z"/>
          <ellipse cy="1" rx="23" ry="4" fill="#fff7cc"/>
          <path d="M0 1 L1 -10" stroke="#63351f" strokeWidth="4"/>
        </g>
      </g>)}
  </svg>
}
