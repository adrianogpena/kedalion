import { z } from 'zod';

export type TopicDef<Name extends string = string, P extends z.ZodType = z.ZodType> = {
  name: Name;
  payload: P;
  param: boolean;
};

export function topic<const Name extends string, P extends z.ZodType>(
  name: Name,
  payload: P,
  opts?: { param?: true },
): TopicDef<Name, P> {
  return { name, payload, param: opts?.param === true };
}

export function topicName(t: TopicDef, id?: string): string {
  if (!t.param) return t.name;
  if (!id) throw new Error(`Topic ${t.name} needs an id`);
  return `${t.name}.${id}`;
}

export const statusPayload = z.looseObject({
  badges: z.record(z.string(), z.number()).optional(),
  busy: z.record(z.string(), z.boolean()).optional(),
  errors: z.record(z.string(), z.string()).optional(),
});

export const toastPayload = z.strictObject({
  id: z.string(),
  view: z.string(),
  title: z.string(),
  body: z.string(),
  path: z.string().optional(),
  url: z.string().optional(),
  scope: z.string().optional(),
  muted: z.boolean(),
  time: z.number(),
});

export const configChangedPayload = z.array(z.string());

export const windowsPayload = z.array(z.looseObject({ id: z.string(), view: z.string() }));

/** A question to one page, or the withdrawal of an open one. */
export const confirmPayload = z.union([
  z.strictObject({
    id: z.string(),
    title: z.string(),
    message: z.string(),
    ok: z.string().optional(),
    okKey: z.string().optional(),
    danger: z.boolean().optional(),
    input: z.literal('passphrase').optional(),
    cancel: z.string().optional(),
    alt: z.strictObject({ label: z.string(), danger: z.boolean().optional() }).optional(),
    required: z.boolean().optional(),
    quit: z.boolean().optional(),
  }),
  z.strictObject({ id: z.string(), withdraw: z.literal(true) }),
]);

export const navigatePayload = z.strictObject({
  window: z.string(),
  verb: z.enum(['explorer', 'session', 'browser', 'view', 'focus']),
  value: z.string(),
});

/** The whole core project list, sent on subscribe and after every change. */
export const projectsPayload = z.array(z.strictObject({ id: z.string(), path: z.string(), name: z.string(), position: z.number() }));

export const statusTopic =topic('status', statusPayload);
export const toastTopic = topic('toast', toastPayload);
export const configTopic = topic('config', configChangedPayload);
export const windowsTopic = topic('windows', windowsPayload);
export const confirmTopic = topic('ui.confirm', confirmPayload);

export const projectsTopic = topic('projects', projectsPayload);

export const navigateTopic = topic('navigate', navigatePayload);

export const coreTopics = [statusTopic, toastTopic, configTopic, windowsTopic, confirmTopic, navigateTopic, projectsTopic] as const;
