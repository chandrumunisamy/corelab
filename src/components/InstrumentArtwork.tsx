export function InstrumentArtwork({ kind }: { kind: string }) {
  const stroke = '#5c3982';
  const accent = '#1d5165';
  const muted = '#65786c';

  switch (kind) {
    case 'electron':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <rect x="48" y="8" width="24" height="30" rx="3" fill="none" stroke={stroke} strokeWidth="2" />
          <line x1="60" y1="38" x2="60" y2="54" stroke={accent} strokeWidth="2" strokeDasharray="3 2" />
          <polygon points="52,38 68,38 64,45 56,45" fill="none" stroke={stroke} strokeWidth="1.8" />
          <rect x="34" y="54" width="52" height="8" rx="2" fill="none" stroke={muted} strokeWidth="1.8" />
          <line x1="42" y1="18" x2="78" y2="18" stroke={muted} strokeWidth="1.4" />
          <line x1="42" y1="27" x2="78" y2="27" stroke={muted} strokeWidth="1.4" />
        </svg>
      );
    case 'mass':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <path d="M16 56 H104" stroke={muted} strokeWidth="1.6" />
          <path d="M24 56 V44 M38 56 V26 M52 56 V36 M66 56 V14 M80 56 V31 M94 56 V48" stroke={stroke} strokeWidth="3.2" strokeLinecap="round" />
          <circle cx="66" cy="14" r="3" fill={accent} />
          <circle cx="38" cy="26" r="2.5" fill={accent} />
        </svg>
      );
    case 'confocal':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <circle cx="60" cy="36" r="22" fill="none" stroke={stroke} strokeWidth="2" />
          <circle cx="60" cy="36" r="12" fill="none" stroke={accent} strokeWidth="1.8" strokeDasharray="4 3" />
          <circle cx="60" cy="36" r="4" fill={stroke} />
          <line x1="26" y1="36" x2="94" y2="36" stroke={muted} strokeWidth="1.4" />
          <line x1="60" y1="8" x2="60" y2="64" stroke={muted} strokeWidth="1.4" />
        </svg>
      );
    case 'nmr':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <rect x="38" y="12" width="44" height="46" rx="8" fill="none" stroke={stroke} strokeWidth="2" />
          <line x1="60" y1="6" x2="60" y2="64" stroke={accent} strokeWidth="2" />
          <path d="M22 36 Q38 20 60 36 T98 36" fill="none" stroke={muted} strokeWidth="1.6" />
        </svg>
      );
    case 'xray':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <path d="M26 54 A34 34 0 0 1 94 54" fill="none" stroke={muted} strokeWidth="2" />
          <line x1="28" y1="26" x2="60" y2="54" stroke={accent} strokeWidth="2" />
          <line x1="60" y1="54" x2="92" y2="26" stroke={stroke} strokeWidth="2" />
          <rect x="52" y="52" width="16" height="6" rx="1.5" fill={stroke} />
        </svg>
      );
    case 'motion':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <circle cx="60" cy="18" r="5" fill={stroke} />
          <path d="M60 23 L58 40 L46 58 M58 40 L72 56 M44 31 L76 28" fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="46" cy="58" r="2.5" fill={accent} />
          <circle cx="72" cy="56" r="2.5" fill={accent} />
          <circle cx="44" cy="31" r="2.5" fill={accent} />
          <circle cx="76" cy="28" r="2.5" fill={accent} />
        </svg>
      );
    case 'flow':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <path d="M22 36 H98" stroke={muted} strokeWidth="2" strokeDasharray="3 3" />
          <circle cx="38" cy="36" r="6" fill="none" stroke={stroke} strokeWidth="2" />
          <circle cx="58" cy="36" r="5" fill={accent} fillOpacity="0.25" stroke={accent} strokeWidth="2" />
          <circle cx="76" cy="36" r="6" fill="none" stroke={stroke} strokeWidth="2" />
          <path d="M58 12 V26 M58 46 V60" stroke={accent} strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case 'sequencing':
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <path d="M22 24 C40 24, 42 48, 60 48 C78 48, 80 24, 98 24" fill="none" stroke={stroke} strokeWidth="2.2" />
          <path d="M22 48 C40 48, 42 24, 60 24 C78 24, 80 48, 98 48" fill="none" stroke={accent} strokeWidth="2.2" />
          <line x1="33" y1="29" x2="33" y2="43" stroke={muted} strokeWidth="1.6" />
          <line x1="60" y1="24" x2="60" y2="48" stroke={muted} strokeWidth="1.6" />
          <line x1="87" y1="29" x2="87" y2="43" stroke={muted} strokeWidth="1.6" />
        </svg>
      );
    default:
      return (
        <svg viewBox="12 2 96 66" width="120" height="72" aria-hidden="true" focusable="false">
          <path d="M20 50 L42 50 L54 22 L68 42 L80 30 L100 50" fill="none" stroke={stroke} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="20" y1="56" x2="100" y2="56" stroke={muted} strokeWidth="1.5" />
          <circle cx="54" cy="22" r="3" fill={accent} />
        </svg>
      );
  }
}
