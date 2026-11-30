import type { CSSProperties, ReactNode } from 'react';

const circle = (r: number, className?: string) => <circle cx="4" cy="4" r={r} className={className} />;
const ring = (r: number, width: number, className?: string, dashes?: string) => (
  <circle cx="4" cy="4" r={r} fill="none" stroke="currentColor" strokeWidth={width} strokeDasharray={dashes} className={className} />
);
const line = (d: string, width: number) => <path d={d} fill="none" stroke="currentColor" strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;

/** Waiting, idle and stopped icons drawn as SVG in an 8x8 box (some overflow it); `tone` picks the colour, default by status. */
export const STATUS_GLYPHS: Record<string, { tone?: 'ok' | 'working' | 'faint'; body: ReactNode }> = {
  'double-ping': { body: <>{circle(3)}{ring(4, 1, 'agents-glyph-ping')}{ring(4, 1, 'agents-glyph-ping agents-glyph-ping--late')}</> },
  blink: { body: circle(4, 'agents-glyph-blink') },
  bounce: { body: circle(3.5, 'agents-glyph-bounce') },
  heartbeat: { body: circle(3.5, 'agents-glyph-beat') },
  question: { body: <g className="agents-glyph-beat">{line('M1.8 1.6C2.4-.9 6.6-.7 6.4 1.9 6.3 3.6 4 3.4 4 5.4', 1.8)}<circle cx="4" cy="8.2" r="1.2" /></g> },
  wiggle: { body: <g className="agents-glyph-shake"><rect x="2.8" y="-1" width="2.4" height="6.5" rx="1.2" /><circle cx="4" cy="8" r="1.4" /></g> },
  typing: { body: <>{[-0.5, 4, 8.5].map((x, i) => <circle key={x} className="agents-glyph-seq" style={{ animationDelay: `${i * 0.2}s` }} cx={x} cy="4" r="1.6" />)}</> },
  target: { body: <>{ring(4.2, 1.2)}{circle(1.8, 'agents-glyph-beat')}</> },
  prompt: { body: line('M2 .8 5.8 4 2 7.2', 1.8) },
  bullseye: { body: <>{ring(4, 1.2)}{circle(1.5)}</> },
  half: { body: <>{ring(3.4, 1.2)}<path d="M4 .6a3.4 3.4 0 0 1 0 6.8z" /></> },
  moon: { body: <path d="M4.6 0A4.1 4.1 0 1 0 8.4 5.6 3.5 3.5 0 0 1 4.6 0z" /> },
  'green-ring': { tone: 'ok', body: ring(3.25, 1.5) },
  'purple-ring': { tone: 'working', body: ring(3.25, 1.5) },
  tiny: { tone: 'faint', body: circle(1.4) },
  'short-dash': { tone: 'faint', body: line('M2 4h4', 1.2) },
  dotted: { tone: 'faint', body: ring(3.4, 1.2, undefined, '1.2 1.47') },
  'thin-ring': { tone: 'faint', body: ring(3.2, 0.8) },
  'small-cross': { tone: 'faint', body: line('M2.2 2.2l3.6 3.6M5.8 2.2 2.2 5.8', 1.1) },
};

export function StatusGlyph({ id, color, title, size }: { id: string; /** Status colour class suffix (`agents-icon-c--`). */ color: string; title?: string; size?: number }) {
  const glyph = STATUS_GLYPHS[id]!;
  return (
    <span
      className={`agents-dot agents-dot--glyph agents-glyph agents-icon-c--${color}${glyph.tone ? ` agents-glyph--${glyph.tone}` : ''}`}
      title={title}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      style={size ? ({ '--agents-dot-size': `${size}px` } as CSSProperties) : undefined}
    >
      <svg viewBox="0 0 8 8" fill="currentColor" aria-hidden="true">{glyph.body}</svg>
    </span>
  );
}
