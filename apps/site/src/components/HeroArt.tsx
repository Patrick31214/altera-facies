/**
 * Original illustrative artwork (no third-party asset): a face profile with stylised anatomical
 * layers — skin, muscle bands, arteries, veins and nerves — in the anatomy legend colours of the
 * design system. Decorative: it depicts no real patient and no real anatomy data.
 */
export function HeroArt({ label }: { label: string }) {
  const muscles = Array.from({ length: 11 }, (_, i) => i);
  return (
    <svg viewBox="0 0 520 520" role="img" aria-label={label} focusable="false">
      <defs>
        <linearGradient id="skin" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f3e6df" />
          <stop offset="1" stopColor="#d9c3bb" />
        </linearGradient>
        <linearGradient id="muscle" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#c65a5c" />
          <stop offset="1" stopColor="#e08a86" />
        </linearGradient>
        <radialGradient id="glow" cx="0.55" cy="0.45" r="0.6">
          <stop offset="0" stopColor="#c9b8f5" stopOpacity="0.35" />
          <stop offset="1" stopColor="#0a0b0f" stopOpacity="0" />
        </radialGradient>
        <clipPath id="face">
          <path d="M300 48c-62 0-112 42-122 104-4 24-2 40-14 58l-38 56c-6 9 0 18 10 18h22c-4 20 6 30 18 34-8 10-6 22 6 28-4 16 2 34 20 38 30 6 54 4 70 22 14 16 18 48 18 70h170V60c-48-8-108-12-160-12z" />
        </clipPath>
      </defs>
      <rect width="520" height="520" fill="url(#glow)" />
      <g clipPath="url(#face)">
        <rect x="100" y="40" width="420" height="480" fill="url(#skin)" />
        <g opacity="0.92">
          {muscles.map((i) => (
            <path key={i} d={`M${330 + i * 14} 70 C ${300 + i * 10} 170, ${250 + i * 12} 260, ${230 + i * 16} 470`} stroke="url(#muscle)" strokeWidth="11" fill="none" strokeLinecap="round" />
          ))}
        </g>
        <path d="M250 300 C 270 270, 330 250, 400 262" stroke="#e0414c" strokeWidth="4" fill="none" />
        <path d="M262 340 C 300 310, 340 300, 420 320" stroke="#e0414c" strokeWidth="3" fill="none" />
        <path d="M300 120 C 300 200, 320 260, 350 330" stroke="#3f6ff0" strokeWidth="3" fill="none" />
        <path d="M330 150 C 360 210, 380 250, 440 270" stroke="#e8b730" strokeWidth="2.5" fill="none" />
        <path d="M360 330 C 380 300, 420 290, 470 300" stroke="#e8b730" strokeWidth="2.5" fill="none" />
        <ellipse cx="276" cy="196" rx="26" ry="12" fill="#f4f0eb" stroke="#c9c0ea" strokeWidth="3" />
        {[
          [262, 262],
          [300, 330],
          [348, 210],
          [404, 300],
        ].map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="5" fill="#ffffff" stroke="#7f6be6" strokeWidth="2" />
        ))}
      </g>
      <path
        d="M300 48c-62 0-112 42-122 104-4 24-2 40-14 58l-38 56c-6 9 0 18 10 18h22c-4 20 6 30 18 34-8 10-6 22 6 28-4 16 2 34 20 38 30 6 54 4 70 22 14 16 18 48 18 70"
        stroke="#ece9f3"
        strokeOpacity="0.55"
        strokeWidth="2"
        fill="none"
      />
    </svg>
  );
}
