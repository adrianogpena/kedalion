// Joins a KILL_ON_JOB_CLOSE job, starts Edge on the pipe, proves the pipe works, prints JSON and waits to be killed.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchNode } from './cdp';
import { joinKillOnCloseJob } from './job';

const hold = joinKillOnCloseJob();
const cdp = launchNode(mkdtempSync(join(tmpdir(), 's1-job-')));
const v = await cdp.send('Browser.getVersion');
console.log(JSON.stringify({ harnessPid: process.pid, edgePid: cdp.pid, product: v.product, job: !!hold }));
setInterval(() => {}, 1000);
