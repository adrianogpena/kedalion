import { lazy, Suspense, useState } from 'react';
import { type DiffMode, langOfFile } from '@kedalion/editor';
import { ErrorBanner, PanelBanner, PanelLoading, PanelNotice, relPath, useAsync } from '@kedalion/ui';
import { explorerApi as api } from '../client';
import { t } from '../i18n';

const DiffView = lazy(() => import('@kedalion/editor').then((m) => ({ default: m.DiffView })));
const POLL_MS = 8000;

/** The last commit's text and the file on disk; a renamed file is compared with its old path, a new one with nothing. */
async function sidesOf(project: string, path: string) {
  const status = await api.gitStatus(project);
  const origPath = status.files.find((f) => f.path === path && f.origPath !== undefined)?.origPath;
  return Promise.all([api.gitFile(project, origPath ?? path, 'head'), api.fsRead(project, path)]);
}

export interface ChangesTabProps {
  project: string;
  path: string;
  /** Initial layout, from the git.diffMode setting. */
  mode: DiffMode;
}

/** One file's uncommitted changes, staged or not. */
export function ChangesTab({ project, path, mode: initialMode }: ChangesTabProps) {
  const [mode, setMode] = useState<DiffMode>(initialMode);
  const sides = useAsync(() => sidesOf(project, path), [project, path], POLL_MS);
  if (sides.error) return <ErrorBanner error={sides.error} onRetry={sides.reload} />;
  if (!sides.data) return <PanelLoading />;
  const [head, work] = sides.data;
  if (head.binary || !('text' in work)) return <PanelNotice icon="file" title={path} message={t('explorer.diffBinary')} />;
  if (head.tooLarge) return <PanelNotice icon="file" title={path} message={t('explorer.diffTooLarge')} />;
  const original = head.text ?? '';
  if (!head.missing && !work.truncated && original.replace(/\r\n/g, '\n') === work.text.replace(/\r\n/g, '\n')) {
    return <PanelNotice icon="file" title={path} message={t('explorer.diffNone')} />;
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
