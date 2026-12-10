import { z } from "zod";
import { topic, type TopicDef } from "@kedalion/contract";

const rows = z.array(z.looseObject({ id: z.string() }));

export const AGENTS_TOPIC_NAMES = [
  "agents.sessions",
  "agents.status",
  "agents.usage",
  "agents.git",
  "agents.tail",
  "agents.accountPrefs",
  "agents.trace",
  "launch.ended",
] as const;

export function agentsTopics(): TopicDef[] {
  return [
    topic("agents.sessions", rows),
    topic("agents.status", z.record(z.string(), z.string())),
    topic("agents.usage", z.looseObject({})),
    topic("agents.git", z.record(z.string(), z.looseObject({}).nullable())),
    topic("agents.tail", z.strictObject({ sessionId: z.string(), events: z.array(z.looseObject({})) })),
    topic("agents.accountPrefs", z.record(z.string(), z.looseObject({}))),
    topic("agents.trace", z.looseObject({}), { param: true }),
    topic("launch.ended", z.strictObject({ launchId: z.string(), reason: z.string() })),
  ];
}
