// g12: agents-index Worker, main side and scan: controller (start/restart policy), session scan, ledger.
// Spec: agents.md L23-40, L86-108, L168-173, L213-225; lifecycle.md L104-118, L132-135 (3 failures in 60 s = down).
// Implemented in ../indexer/ (controller.ts, scan.ts, ledger.ts).
export { createIndexer, FAILURE_WINDOW_MS, MAX_FAILURES } from "../indexer/controller";
export type { Indexer, WorkerLike } from "../indexer/controller";
export { CHUNK_FILES, runScan } from "../indexer/scan";
export type { ScanResult } from "../indexer/scan";
export { ledgerRecordsOf, localDay, normalisePath, writeLedger } from "../indexer/ledger";
export type { LedgerRecord } from "../indexer/ledger";
