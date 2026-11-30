import type { CSSProperties } from 'react';
import { ACCOUNT_STATUS_ICONS, ANIMATED_DOTS, type AccountStatusKey, type AgentStatus } from '../protocol.ts';
import { accountStatusKey, defaultStatusIcon, statusIconFor } from './account-prefs';
import { useAccountPrefs } from './useAccountPrefs';
import { StatusDot } from './StatusDot';
import { STATUS_GLYPHS, StatusGlyph } from './StatusGlyph';
import './ui.css';
import './status-icon.css';

const DOT_OF: Record<Exclude<AccountStatusKey, 'agents' | 'shell'>, 'working' | 'attention' | 'idle' | 'stopped'> = { running: 'working', waiting: 'attention', idle: 'idle', stopped: 'stopped' };
const STATUS_OF: Record<Exclude<AccountStatusKey, 'agents' | 'shell'>, 'running' | 'needs-you' | 'idle' | 'stopped'> = { running: 'running', waiting: 'needs-you', idle: 'idle', stopped: 'stopped' };
/** The id of each status that renders as the plain `StatusDot` of that status. */
const PLAIN_ID: Partial<Record<keyof typeof STATUS_OF, string>> = { running: 'dot', idle: 'ring', stopped: 'square' };

/**
 * One curated status icon in the 8px dot slot (`--agents-dot-size`). The `PLAIN_ID` of a status renders as the regular `StatusDot`,
 * `STATUS_GLYPHS` ids as SVG (`StatusGlyph`), the rest as static shapes in the status colour.
 * `ANIMATED_DOTS` ids, and every `agents` / `shell` id, are animated `StatusDot` variants.
 * Wrapped in `.view-agents` so it also works outside the Agents screen (Settings).
 */
export function StatusIcon({ status, icon, title, size }: { status: AccountStatusKey; icon?: string; title?: string; size?: number }) {
  const id = icon && ACCOUNT_STATUS_ICONS[status].includes(icon) ? icon : defaultStatusIcon(status);
  return (
    <span className="view-agents agents-icon-host">
      {status === 'agents' || status === 'shell' || ANIMATED_DOTS.includes(id) ? (
        <StatusDot status="running" variant={id} title={title} size={size} />
      ) : id === PLAIN_ID[status] ? (
        <StatusDot status={STATUS_OF[status]} title={title} size={size} />
      ) : id in STATUS_GLYPHS ? (
        <StatusGlyph id={id} color={DOT_OF[status]} title={title} size={size} />
      ) : (
        <span
          className={`agents-dot agents-icon agents-icon--${id} agents-icon-c--${DOT_OF[status]}`}
          title={title}
          role={title ? 'img' : undefined}
          aria-label={title}
          aria-hidden={title ? undefined : true}
          style={size ? ({ '--agents-dot-size': `${size}px` } as CSSProperties) : undefined}
        />
      )}
    </span>
  );
}

/** A session's status dot with its account's chosen icon; statuses without an account icon (starting, done, error) keep the built-in dot. */
export function SessionDot({ status, shellOnly, agentsOnly, account, title, size }: { status: AgentStatus; shellOnly?: boolean; agentsOnly?: boolean; account?: string; title?: string; size?: number }) {
  const { prefs } = useAccountPrefs();
  const key = shellOnly ? 'shell' : agentsOnly ? 'agents' : accountStatusKey(status);
  return key ? <StatusIcon status={key} icon={statusIconFor(prefs, account, key)} title={title} size={size} /> : <StatusDot status={status} title={title} size={size} />;
}
