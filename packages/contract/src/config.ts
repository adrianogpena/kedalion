import { z } from 'zod';
import { setting, settingsGroup } from './settings';

export const BROWSER_MESSAGE = 'Choose edge, chrome, firefox or an absolute program path.';

function validBrowser(v: string): boolean {
  if (v === '' || v === 'edge' || v === 'chrome' || v === 'firefox') return true;
  if (/^[a-zA-Z]:[\\/]/.test(v) || v.startsWith('\\\\')) return /\.exe$/i.test(v);
  return v.startsWith('/');
}

export const linkMode = z.enum(['internal', 'external']);
export const linkScopeKey = z.string().regex(/^(view|panel):[a-z0-9-]{1,60}$/);

export const DEFAULT_LINK_SCOPES: Record<string, 'internal' | 'external'> = {
  'panel:tickets': 'external',
  'panel:github-prs': 'external',
  'panel:github-pr-query': 'external',
  'panel:github-tracked': 'external',
  'view:dashboard': 'external',
};

export const generalGroup = settingsGroup('general', {
  port: setting(z.number().int().min(1024).max(65535), {
    label: 'Port',
    default: 27610,
    needsRestart: true,
  }),
  startScreen: setting(z.enum(['dashboard', 'explorer', 'agents', 'browser']), {
    label: 'Start view',
    default: 'dashboard',
  }),
  browser: setting(z.string().refine(validBrowser, { message: BROWSER_MESSAGE }), {
    label: 'External browser',
    default: '',
  }),
  logLevel: setting(z.enum(['error', 'warn', 'info', 'debug']), {
    label: 'Log level',
    default: 'info',
  }),
});

export const keyboardGroup = settingsGroup('keyboard', {
  chordTimeout: setting(z.number().int().min(500).max(10000), {
    label: 'Chord timeout (ms)',
    default: 1500,
  }),
});

export const appearanceGroup = settingsGroup('appearance', {
  depth: setting(z.enum(['ink', 'dusk', 'slate', 'paper', 'auto']), {
    label: 'Depth',
    default: 'auto',
  }),
  nightShift: setting(z.boolean(), { label: 'Night shift', default: false }),
  density: setting(z.enum(['compact', 'cozy', 'roomy']), { label: 'Density', default: 'cozy' }),
  menuLabels: setting(z.boolean(), { label: 'Menu labels', default: false }),
  reduceMotion: setting(z.enum(['auto', 'on']), { label: 'Reduce motion', default: 'auto' }),
  zoom: setting(z.number().min(0.5).max(3), { label: 'Zoom', default: 1 }),
});

export const linksGroup = settingsGroup('links', {
  openIn: setting(linkMode, { label: 'Open links in', default: 'internal' }),
  scopes: setting(
    z
      .record(linkScopeKey, linkMode)
      .refine((r) => Object.keys(r).length <= 200, { message: 'At most 200 link scopes.' }),
    { label: 'Link scopes', default: DEFAULT_LINK_SCOPES },
  ),
});

export const keybindingsSchema = z.record(z.string(), z.array(z.string())).default({});

export const appGroups = {
  general: generalGroup,
  keyboard: keyboardGroup,
  appearance: appearanceGroup,
  links: linksGroup,
} as const;

export type GroupShape = Record<string, z.ZodObject>;

export function buildConfigSchema<G extends GroupShape>(groups: G) {
  const all: GroupShape = { ...appGroups, ...groups };
  const shape: Record<string, z.ZodType> = {};
  for (const [name, g] of Object.entries(all)) shape[name] = g.prefault({});
  shape.keybindings = keybindingsSchema;
  return z.strictObject(shape) as z.ZodObject<
    { [K in keyof typeof appGroups]: z.ZodPrefault<(typeof appGroups)[K]> } & {
      [K in keyof G]: z.ZodPrefault<G[K]>;
    } & { keybindings: typeof keybindingsSchema }
  >;
}

export type ConfigParse<T> =
  | { ok: true; value: T }
  | { ok: false; path: string; message: string };

export function parseConfig<S extends z.ZodType>(
  json: unknown,
  schema?: S,
): ConfigParse<z.output<S>>;
export function parseConfig(json: unknown): ConfigParse<z.output<ReturnType<typeof buildConfigSchema>>>;
export function parseConfig(json: unknown, schema: z.ZodType = buildConfigSchema({})): ConfigParse<unknown> {
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0]!;
  const path = [...issue.path];
  if (issue.code === 'unrecognized_keys') path.push(issue.keys[0]!);
  return { ok: false, path: path.join('.'), message: issue.message };
}

export function defaultsOf<S extends z.ZodType>(schema: S): z.output<S> {
  return schema.parse({});
}
