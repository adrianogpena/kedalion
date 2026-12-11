export interface Container {
  id: string;
  name: string;
  /** Published ports as `host:container`, comma-space joined; empty when none. */
  ports: string;
  image: string;
  state: string;
  status: string;
  /** Epoch milliseconds, 0 when unknown. */
  created: number;
  pinned?: boolean;
}

export type ContainerTone = "ok" | "warn" | "danger" | "neutral";

const str = (v: unknown): string => (typeof v === "string" ? v : "");

const fromAny = (r: Record<string, unknown>, id: string, names: string, created: number, ports: string): Container => ({
  id,
  name: names || id.slice(0, 12),
  ports,
  image: str(r.Image),
  state: str(r.State),
  status: str(r.Status),
  created,
});

const uniq = (list: string[]): string => [...new Set(list)].join(", ");

function podmanPorts(v: unknown): string {
  if (!Array.isArray(v)) return "";
  return uniq(
    v.flatMap((p) => {
      const o = p as Record<string, unknown> | null;
      return o && typeof o.host_port === "number" && typeof o.container_port === "number" ? [`${o.host_port}:${o.container_port}`] : [];
    }),
  );
}

const dockerPorts = (v: unknown): string => uniq([...str(v).matchAll(/(\d+)->(\d+)/g)].map((m) => `${m[1]}:${m[2]}`));

/** `podman ps -a --format json`: one JSON array. Invalid output gives an empty list. */
export function parsePodman(stdout: string): Container[] {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  return data
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => {
      const names = Array.isArray(r.Names) ? str(r.Names[0]) : str(r.Names);
      const created = typeof r.Created === "number" ? r.Created * 1000 : 0;
      return fromAny(r, str(r.Id), names, created, podmanPorts(r.Ports));
    });
}

/** `docker ps -a --format "{{json .}}"`: one JSON object per line. */
export function parseDocker(stdout: string): Container[] {
  const out: Container[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let r: Record<string, unknown>;
    try {
      r = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!r || typeof r !== "object") continue;
    const ms = Date.parse(str(r.CreatedAt).replace(/ [A-Z]{3,4}$/, "").replace(" ", "T").replace(/ ([+-]\d{4})/, "$1"));
    const names = str(r.Names).split(",")[0] ?? "";
    out.push(fromAny(r, str(r.ID), names, Number.isFinite(ms) ? ms : 0, dockerPorts(r.Ports)));
  }
  return out;
}

export const isMachineDown = (stderr: string): boolean => /cannot connect to podman|unable to connect to podman socket/i.test(stderr);

export const isDockerDown = (stderr: string): boolean =>
  /cannot connect to the docker daemon|error during connect|docker daemon is not running|failed to connect to the docker api/i.test(stderr);

/** A leading `-` would read as an option, so names start with a letter or digit. */
export const isContainerName = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);

export function containerTone(c: Pick<Container, "state" | "status">): ContainerTone {
  if (/unhealthy/i.test(c.status)) return "danger";
  switch (c.state.toLowerCase()) {
    case "running":
      return /starting/i.test(c.status) ? "warn" : "ok";
    case "restarting":
    case "paused":
      return "warn";
    case "exited":
    case "dead":
      return /exited \((?!0\))/i.test(c.status) ? "danger" : "neutral";
    default:
      return "neutral";
  }
}

export const parsePinned = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

/** Pinned names first (in pinned order), then the rest by name. */
export function sortPinned(list: Container[], pinned: string[]): Container[] {
  const rank = (c: Container) => {
    const i = pinned.indexOf(c.name);
    return i < 0 ? Infinity : i;
  };
  return list
    .map((c) => ({ ...c, pinned: rank(c) !== Infinity }))
    .sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) < rank(b) ? -1 : 1) || a.name.localeCompare(b.name));
}

/** `<name>=<absolute host path>` per line. */
export function parseLogFiles(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf("=");
    if (i <= 0) continue;
    const name = line.slice(0, i).trim();
    const path = line.slice(i + 1).trim();
    if (isContainerName(name) && path) out[name] = path;
  }
  return out;
}
