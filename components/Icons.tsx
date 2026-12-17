/** Inline SVG icons (no icon package). `aria-hidden`: every button that uses one has its own label. */
type P = { size?: number };

const svg = (path: React.ReactNode, size = 20) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {path}
  </svg>
);

export const IconBack = ({ size }: P) => svg(<path d="M15 18l-6-6 6-6" />, size);
export const IconPlus = ({ size }: P) => svg(<path d="M12 5v14M5 12h14" />, size);
export const IconSend = ({ size }: P) => svg(<path d="M5 12l14-7-5 14-2.5-5.5z" />, size);
export const IconAttach = ({ size }: P) => svg(<path d="M21 11l-8.5 8.5a5 5 0 01-7-7L14 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L15 7" />, size);
export const IconMic = ({ size }: P) => svg(<><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></>, size);
export const IconMore = ({ size }: P) => svg(<><circle cx="12" cy="5" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="12" cy="19" r="1" /></>, size);
export const IconInfo = ({ size }: P) => svg(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>, size);
export const IconClose = ({ size }: P) => svg(<path d="M6 6l12 12M18 6L6 18" />, size);
export const IconSettings = ({ size }: P) => svg(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z" /></>, size);
export const IconLines = ({ size }: P) => svg(<><rect x="7" y="2" width="10" height="20" rx="2" /><path d="M11 18h2" /></>, size);
export const IconReply = ({ size }: P) => svg(<path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z" />, size);
export const IconClock = ({ size = 12 }: P) => svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>, size);
export const IconCheck = ({ size = 12 }: P) => svg(<path d="M5 12l5 5L20 7" />, size);
export const IconChecks = ({ size = 12 }: P) => svg(<path d="M2 12l5 5L17 7M9 16l1 1L22 5" />, size);
export const IconAlert = ({ size = 14 }: P) => svg(<><circle cx="12" cy="12" r="9" /><path d="M12 7v6M12 16h.01" /></>, size);
export const IconSearch = ({ size = 16 }: P) => svg(<><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>, size);
export const IconFile = ({ size = 20 }: P) => svg(<><path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z" /><path d="M14 3v6h6" /></>, size);
export const IconSparkle = ({ size }: P) => svg(<path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" />, size);
export const IconPanel = ({ size }: P) => svg(<><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>, size);
