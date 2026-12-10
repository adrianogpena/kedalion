// g6: transcript discovery and parse, token tally, cache state, agents pending, project match, tail, last response.
// Spec: agents.md L23-40 (§ Transcript discovery and parse), L41-48 (§ Token tally), L226-243 (§ Actions: preview, lastResponse).
// Code lives in ../transcript/; this file is the exported surface.
export { decodeFolderName, encodeFolderName, isSessionId, listTranscripts, matchProject, parseTranscript, pickListed, realPrompt, tryParseTranscript } from "../transcript/discovery";
export type { ParsedTranscript, TranscriptFile } from "../transcript/discovery";
export { agentsPendingOf, cacheStateOf, contextPercentOf, updateTally } from "../transcript/tally";
export type { Tally } from "../transcript/tally";
export { createTailer, TAIL_BACKFILL_BYTES, TAIL_RING } from "../transcript/tail";
export type { TailParser, Tailer } from "../transcript/tail";
export { lastResponse, lastResponseText } from "../transcript/last-response";
