declare const self: Worker;

self.onmessage = (e: MessageEvent<{ id: number; n: number }>) => {
  let sum = 0;
  for (let i = 1; i <= e.data.n; i++) sum += i;
  self.postMessage({ id: e.data.id, sum, mainThread: Bun.isMainThread });
};
