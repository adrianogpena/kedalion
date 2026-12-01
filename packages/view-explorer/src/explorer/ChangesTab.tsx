import { lazy, type ReactNode, Suspense, useState } from 'react';
import { type DiffMode, langOfFile } from '@kedalion/editor';
import { ErrorBanner, PanelBanner, PanelLoading, PanelNotice, relPath, useAsync } from '@kedalion/ui';
import { explorerApi as api } from '../client';
import { t } from '../i18n';

const DiffView = lazy(() => import('@kedalion/editor').then((m) => ({ default: m.DiffView })));
const POLL_MS = 8000;

/** What the file on disk is compared with: the last commit, the index, or a commit hash. */
type Base = 'head' | 'index' | (string & {});

/** The base's text and the file on disk; against HEAD a renamed file is compared with its old path. A file the base lacks is compared with nothing. */
async function sidesOf(project: string, path: string, base: Base) {
  const from = base === 'head' ? 'head' : base === 'index' ? 'index' : 'commit';
  const status = from === 'head' ? await api.gitStatus(project) : undefined;
  const origPath = status?.files.find((f) => f.path === path && f.origPath !== undefined)?.origPath;
  return Promise.all([api.gitFile(project, origPath ?? path, from, from === 'commit' ? base : undefined), api.fsRead(project, path)]);
}

function BaseSelect({ project, path, value, onChange }: { project: string; path: string; value: Base; onChange: (base: Base) => void }) {
  const branches = useAsync(() => api.gitBranches(project), [project]);
  const commits = useAsync(() => api.gitFileLog(project, path), [project, path]);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} title={t('explorer.diffBase')} aria-label={t('explorer.diffBase')}>
      <option value="head">{t('explorer.diffBaseHead')}</option>
      <option value="index">{t('explorer.diffBaseStaged')}</option>
      {!!branches.data?.length && (
        <optgroup label={t('explorer.diffBaseBranches')}>
          {branches.data.map((b) => <option key={b.name} value={b.hash}>{b.name}</option>)}
        </optgroup>
      )}
      {!!commits.data?.length && (
        <optgroup label={t('explorer.diffBaseCommits')}>
          {commits.data.map((c) => <option key={c.hash} value={c.hash}>{`${c.short} ${c.subject.slice(0, 60)}`}</option>)}
        </optgroup>
      )}
    </select>
  );
}

export interface ChangesTabProps {
  project: string;
  path: string;
  /** Initial layout, from the git.diffMode setting. */
  mode: DiffMode;
  onOpenFile: (project: string, path: string, line: number) => void;
}

/** One file's changes on disk against a chosen base; the last commit at first. */
export function ChangesTab({ project, path, mode: initialMode, onOpenFile }: ChangesTabProps) {
  const [mode, setMode] = useState<DiffMode>(initialMode);
  const [base, setBase] = useState<Base>('head');
  const sides = useAsync(async () => ({ base, files: await sidesOf(project, path, base) }), [project, path, base], POLL_MS);
  const select = <BaseSelect project={project} path={path} value={base} onChange={setBase} />;
  /** A message in place of the diff, keeping the base picker so another base can be chosen. */
  const withSelect = (content: ReactNode) => (
    <div className="diff-view">
      <div className="diff-view-bar">{select}</div>
      {content}
    </div>
  );
  if (sides.error) return withSelect(<ErrorBanner error={sides.error} onRetry={sides.reload} />);
  if (!sides.data || sides.data.base !== base) return withSelect(<PanelLoading />);
  const [before, work] = sides.data.files;
  if (before.binary || !('text' in work)) return withSelect(<PanelNotice icon="file" title={path} message={t('explorer.diffBinary')} />);
  if (before.tooLarge) return withSelect(<PanelNotice icon="file" title={path} message={t('explorer.diffTooLarge')} />);
  const original = before.text ?? '';
  if (!before.missing && !work.truncated && original.replace(/\r\n/g, '\n') === work.text.replace(/\r\n/g, '\n')) {
    return withSelect(<PanelNotice icon="file" title={path} message={t(base === 'head' ? 'explorer.diffNone' : 'explorer.diffSame')} />);
  }
  const diff = (
    <Suspense fallback={<PanelLoading />}>
      <DiffView
        original={original}
        modified={work.text}
        lang={langOfFile(relPath.basename(path))}
        mode={mode}
        onModeChange={setMode}
        modeLabels={{ split: t('git.split'), inline: t('git.inline') }}
        onOpenFile={(line) => onOpenFile(project, path, line)}
        toolbar={select}
      />
    </Suspense>
  );
  if (!work.truncated) return diff;
  return (
    <div className="git-conflict">
      <PanelBanner tone="warn">{t('explorer.compareTruncated')}</PanelBanner>
      <div className="git-conflict-body">{diff}</div>
    </div>
  );
}
