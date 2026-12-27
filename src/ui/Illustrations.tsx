export type IllustrationVariant = 'resources' | 'search' | 'target' | 'closed' | 'netdisk';

interface EmptyIllustrationProps {
  variant?: IllustrationVariant;
  className?: string;
}

/** Hand-drawn empty-state vignettes, kept local and dependency-free. */
export function EmptyIllustration({ variant = 'resources', className = '' }: EmptyIllustrationProps) {
  return (
    <svg
      className={`empty-art empty-art--${variant} ${className}`.trim()}
      viewBox="0 0 200 140"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <ellipse cx="100" cy="121" rx="66" ry="7" fill="#0F3D33" fillOpacity="0.07" />
      <circle cx="30" cy="35" r="3" fill="#F2B35B" />
      <circle cx="170" cy="46" r="2.2" fill="#0F3D33" fillOpacity="0.25" />
      <path d="M168 84l1.2 4.2 4.2 1.2-4.2 1.2-1.2 4.2-1.2-4.2-4.2-1.2 4.2-1.2z" fill="#F2B35B" />
      <path d="M28 84l.9 3 3 .9-3 .9-.9 3-.9-3-3-.9 3-.9z" fill="#0F3D33" fillOpacity="0.22" />

      {variant === 'resources' && (
        <g>
          <rect x="53" y="24" width="96" height="80" rx="15" fill="#E8E0CE" transform="rotate(-5 101 64)" />
          <rect x="50" y="27" width="104" height="81" rx="15" fill="#FFFDF8" stroke="#0F3D33" strokeOpacity="0.22" strokeWidth="1.6" />
          <path d="M51 49h102" stroke="#0F3D33" strokeOpacity="0.12" strokeWidth="1.4" />
          <circle cx="64" cy="39" r="2.6" fill="#D99139" />
          <circle cx="73" cy="39" r="2.6" fill="#F2B35B" />
          <circle cx="82" cy="39" r="2.6" fill="#C8D9D1" />
          <rect x="62" y="58" width="39" height="34" rx="8" fill="#E3EDE7" />
          <circle cx="89" cy="68" r="4.5" fill="#F2B35B" />
          <path d="M67 85l11-11 9 8 6-5 9 9" stroke="#0F3D33" strokeOpacity="0.48" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="109" y="60" width="31" height="5" rx="2.5" fill="#0F3D33" fillOpacity="0.6" />
          <rect x="109" y="71" width="24" height="4" rx="2" fill="#0F3D33" fillOpacity="0.16" />
          <rect x="109" y="80" width="18" height="4" rx="2" fill="#F2B35B" />
          <circle cx="148" cy="96" r="18" fill="#F2B35B" stroke="#FFFDF8" strokeWidth="4" />
          <rect x="136.5" y="91.5" width="12" height="9" rx="4.5" stroke="#0F3D33" strokeWidth="2.2" />
          <rect x="147.5" y="91.5" width="12" height="9" rx="4.5" stroke="#0F3D33" strokeWidth="2.2" />
          <path d="M40 103l6 3-6 3" stroke="#0F3D33" strokeOpacity="0.3" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}

      {variant === 'search' && (
        <g>
          <circle cx="87" cy="62" r="35" fill="#FFFDF8" stroke="#0F3D33" strokeWidth="4" />
          <circle cx="87" cy="62" r="27" fill="#E7F0EB" />
          <path d="M113 88l30 27" stroke="#0F3D33" strokeWidth="8" strokeLinecap="round" />
          <path d="M113 88l9 8" stroke="#F2B35B" strokeWidth="8" strokeLinecap="round" />
          <g transform="rotate(-18 87 62)">
            <rect x="72" y="54" width="20" height="15" rx="7.5" stroke="#0F3D33" strokeWidth="3" />
            <rect x="85" y="54" width="20" height="15" rx="7.5" stroke="#D99139" strokeWidth="3" />
          </g>
          <path d="M52 35a46 46 0 0 1 15-11" stroke="#F2B35B" strokeWidth="4" strokeLinecap="round" />
          <circle cx="141" cy="40" r="5" fill="#F2B35B" />
          <path d="M138 68h10M143 63v10" stroke="#0F3D33" strokeOpacity="0.3" strokeWidth="2" strokeLinecap="round" />
          <path d="M45 82l-6 6M51 89l-5 3" stroke="#0F3D33" strokeOpacity="0.28" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}

      {variant === 'target' && (
        <g>
          <rect x="43" y="25" width="104" height="80" rx="15" fill="#FFFDF8" stroke="#0F3D33" strokeOpacity="0.22" strokeWidth="1.8" strokeDasharray="5 6" />
          <path d="M44 49h102" stroke="#0F3D33" strokeOpacity="0.14" strokeWidth="1.4" />
          <circle cx="58" cy="38" r="2.6" fill="#F2B35B" />
          <circle cx="67" cy="38" r="2.6" fill="#D6E3DC" />
          <circle cx="95" cy="72" r="24" fill="#F7F2E6" />
          <g transform="rotate(-12 95 72)">
            <rect x="78" y="65" width="17" height="13" rx="6.5" stroke="#0F3D33" strokeWidth="2.8" />
            <rect x="95" y="65" width="17" height="13" rx="6.5" stroke="#D99139" strokeWidth="2.8" />
          </g>
          <circle cx="148" cy="96" r="15" fill="#0F3D33" />
          <path d="M148 90v7M148 102v.5" stroke="#F8F1E3" strokeWidth="2.4" strokeLinecap="round" />
          <rect x="28" y="88" width="31" height="22" rx="9" fill="#E3EDE7" stroke="#0F3D33" strokeOpacity="0.18" />
          <path d="M37 99h13M45 94l5 5-5 5" stroke="#0F3D33" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}

      {variant === 'closed' && (
        <g>
          <g transform="rotate(-4 100 68)">
            <rect x="48" y="24" width="98" height="82" rx="15" fill="#FFFDF8" stroke="#0F3D33" strokeOpacity="0.2" strokeWidth="1.8" />
            <path d="M49 48h96" stroke="#0F3D33" strokeOpacity="0.12" strokeWidth="1.4" />
            <circle cx="62" cy="37" r="2.5" fill="#D6E3DC" />
            <circle cx="71" cy="37" r="2.5" fill="#D6E3DC" />
            <path d="M78 71c0-10 8-18 18-18s18 8 18 18" stroke="#0F3D33" strokeOpacity="0.22" strokeWidth="3" strokeLinecap="round" strokeDasharray="2 6" />
            <g transform="rotate(-12 97 78)">
              <rect x="78" y="71" width="20" height="15" rx="7.5" stroke="#0F3D33" strokeOpacity="0.52" strokeWidth="2.8" />
              <rect x="93" y="71" width="20" height="15" rx="7.5" stroke="#D99139" strokeOpacity="0.8" strokeWidth="2.8" />
              <path d="M102 76l-8 5" stroke="#F2B35B" strokeWidth="2.4" strokeLinecap="round" />
            </g>
            <path d="M56 90c13 8 20 8 28 2M112 88h18" stroke="#0F3D33" strokeOpacity="0.12" strokeWidth="2" strokeLinecap="round" />
          </g>
          <circle cx="153" cy="96" r="17" fill="#F2B35B" stroke="#FFFDF8" strokeWidth="4" />
          <path d="M147 96h12" stroke="#0F3D33" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M40 42l5 2.5L40 47" stroke="#0F3D33" strokeOpacity="0.3" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}

      {variant === 'netdisk' && (
        <g>
          <path d="M61 94c-14 0-25-10-25-23 0-12 9-21 21-23 5-13 17-22 32-22 18 0 32 13 35 30 13 2 23 11 23 22 0 9-4 16-12 21H61z" fill="#E2ECE7" stroke="#0F3D33" strokeOpacity="0.28" strokeWidth="1.8" />
          <path d="M54 94h73" stroke="#FFFDF8" strokeWidth="4" strokeLinecap="round" />
          <circle cx="96" cy="63" r="22" fill="#FFFDF8" />
          <g transform="rotate(-15 96 63)">
            <rect x="80" y="56" width="19" height="14" rx="7" stroke="#0F3D33" strokeWidth="2.8" />
            <rect x="94" y="56" width="19" height="14" rx="7" stroke="#D99139" strokeWidth="2.8" />
          </g>
          <path d="M140 34v18m0 0l-6-6m6 6l6-6" stroke="#0F3D33" strokeOpacity="0.55" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="71" y="100" width="62" height="18" rx="9" fill="#0F3D33" />
          <circle cx="84" cy="109" r="3" fill="#F2B35B" />
          <path d="M92 106h27M92 112h17" stroke="#F8F1E3" strokeOpacity="0.75" strokeWidth="2" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
}
