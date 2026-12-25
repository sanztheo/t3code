// oxlint-disable effecttsgo/global-date -- plain arithmetic on given instants, and the device's own calendar day
import type {
  SolvaHost,
  SolvaServer,
  SolvaServerCosts,
  SolvaServerEvent,
  SolvaServersReport,
  SolvaServerState,
  SolvaSpending,
  SolvaStorage,
} from "@t3tools/contracts/solvaServers";

const HALF_HOUR_MS = 30 * 60_000;
const DAY_MS = 86_400_000;
const BUSY_CPU = 0.75;
const BUSY_MEMORY = 0.9;
/** A busy server counts as busy since its processor last rose above this. */
const BUSY_SINCE_CPU = 0.4;
const SAME_DELIVERY_MS = 5 * 60_000;
const SMALL_COST_USD = 0.05;

const SOLVA_HOSTS = ["azure", "railway"] as const satisfies readonly SolvaHost[];

export type SolvaServerStatus =
  | SolvaServerState
  | "busy"
  /** A disk that no server uses. */
  | "disk"
  /** Its host did not answer: everything known of it is old. */
  | "unread";

export interface SolvaServerRow {
  readonly server: SolvaServer;
  readonly status: SolvaServerStatus;
  /** 0 to 1 of its size; null when the size or the use is not known. */
  readonly cpuShare: number | null;
  readonly memoryShare: number | null;
  /** What keeps a busy server busy. */
  readonly load: {
    readonly by: "cpu" | "memory";
    readonly share: number;
    readonly since: string | null;
  } | null;
}

const share = (used: number | null, size: number | null) =>
  used === null || size === null || size <= 0 ? null : used / size;

function busySince(server: SolvaServer, readAt: string | null): string | null {
  if (server.cores === null || readAt === null) return null;
  const points = server.cpuDay;
  let first = points.length;
  while (first > 0 && (share(points[first - 1] ?? null, server.cores) ?? 0) >= BUSY_SINCE_CPU) {
    first -= 1;
  }
  if (first === points.length) return null;
  const underWay = Math.floor(Date.parse(readAt) / HALF_HOUR_MS) * HALF_HOUR_MS;
  return new Date(underWay - (points.length - 1 - first) * HALF_HOUR_MS).toISOString();
}

export function solvaServerRows(report: SolvaServersReport): readonly SolvaServerRow[] {
  return report.servers.map((server) => {
    const reading = report.hosts.find((entry) => entry.host === server.host);
    const cpuShare = share(server.cpu, server.cores);
    const memoryShare = share(server.memory, server.memoryGb);
    const row = { server, cpuShare, memoryShare, load: null };
    if (reading !== undefined && reading.failure !== null) return { ...row, status: "unread" };
    if (!server.runs) return { ...row, status: "disk" };
    if (server.state !== "running") return { ...row, status: server.state };
    if (cpuShare !== null && cpuShare >= BUSY_CPU) {
      const since = busySince(server, reading?.readAt ?? null);
      return { ...row, status: "busy", load: { by: "cpu", share: cpuShare, since } };
    }
    if (memoryShare !== null && memoryShare >= BUSY_MEMORY) {
      return { ...row, status: "busy", load: { by: "memory", share: memoryShare, since: null } };
    }
    return { ...row, status: "running" };
  });
}

const isOn = (row: SolvaServerRow) =>
  row.status === "running" || row.status === "busy" || row.status === "updating";

export interface SolvaServersOverview {
  readonly down: readonly SolvaServerRow[];
  readonly busy: readonly SolvaServerRow[];
  readonly asleep: readonly SolvaServerRow[];
  readonly on: number;
  /** Servers that are on and can take phone calls. */
  readonly takingCalls: number;
  /** The one to look at first; null when nothing is wrong. */
  readonly attention: SolvaServerRow | null;
}

export function solvaServersOverview(rows: readonly SolvaServerRow[]): SolvaServersOverview {
  const down = rows.filter((row) => row.status === "down");
  const busy = rows.filter((row) => row.status === "busy");
  busy.sort((left, right) => (right.load?.share ?? 0) - (left.load?.share ?? 0));
  const on = rows.filter(isOn);
  return {
    down,
    busy,
    asleep: rows.filter((row) => row.status === "asleep"),
    on: on.length,
    takingCalls: on.filter((row) => row.server.takesCalls).length,
    attention: down.find((row) => row.server.takesCalls) ?? down[0] ?? busy[0] ?? null,
  };
}

export interface SolvaServerGroup {
  /** Null for the servers that this computer's list does not name. */
  readonly name: string | null;
  readonly collapsed: boolean;
  /** Those that are down first. */
  readonly rows: readonly SolvaServerRow[];
  readonly hosts: readonly { readonly host: SolvaHost; readonly count: number }[];
  /** Over 24 hours; null when no cost is known. */
  readonly cost: SolvaServer["cost"];
}

export function solvaServerGroups(
  rows: readonly SolvaServerRow[],
  groups: SolvaServersReport["groups"],
): readonly SolvaServerGroup[] {
  const named = new Set(groups.map((group) => group.name));
  return [...groups, { name: null, collapsed: false }].flatMap(({ name, collapsed }) => {
    const members = rows.filter(({ server }) =>
      name === null ? server.group === null || !named.has(server.group) : server.group === name,
    );
    if (members.length === 0) return [];
    const costs = members.flatMap(({ server }) => (server.cost === null ? [] : [server.cost]));
    return [
      {
        name,
        collapsed,
        rows: [
          ...members.filter((row) => row.status === "down"),
          ...members.filter((row) => row.status !== "down"),
        ],
        hosts: SOLVA_HOSTS.flatMap((host) => {
          const count = members.filter((row) => row.server.host === host).length;
          return count === 0 ? [] : [{ host, count }];
        }),
        cost:
          costs.length === 0
            ? null
            : {
                usd: costs.reduce((sum, cost) => sum + cost.usd, 0),
                estimated: costs.some((cost) => cost.estimated),
              },
      },
    ];
  });
}

export interface SolvaSpendingLimit {
  readonly limitUsd: number;
  readonly leftUsd: number;
  /** Whole days left at the current pace; null when nothing is being spent. */
  readonly daysLeft: number | null;
  /** When the limit stops every server; null when the period ends first. */
  readonly stopsAt: string | null;
  /** 0 to 1: how much of the rest of the period the money covers. */
  readonly fill: number;
}

export function solvaSpendingLimit(
  spending: SolvaSpending,
  readAt: string,
): SolvaSpendingLimit | null {
  const { limitUsd, spentUsd, perDayUsd, periodEnd } = spending;
  if (limitUsd === null) return null;
  const leftUsd = Math.max(0, limitUsd - spentUsd);
  const now = Date.parse(readAt);
  const lasts = perDayUsd > 0 ? leftUsd / perDayUsd : leftUsd > 0 ? Infinity : 0;
  const rest = (Date.parse(periodEnd) - now) / DAY_MS;
  return {
    limitUsd,
    leftUsd,
    daysLeft: Number.isFinite(lasts) ? Math.floor(lasts) : null,
    stopsAt: lasts < rest ? new Date(now + lasts * DAY_MS).toISOString() : null,
    fill: lasts < rest ? lasts / rest : 1,
  };
}

export function solvaStorageUse({ usedGb, totalGb }: Pick<SolvaStorage, "usedGb" | "totalGb">): {
  readonly share: number;
  readonly level: "ok" | "high" | "full";
} {
  const used = share(usedGb, totalGb) ?? 0;
  return { share: used, level: used >= 0.9 ? "full" : used >= 0.8 ? "high" : "ok" };
}

export interface SolvaDatabases {
  /** Everything that runs a database or has a disk. */
  readonly rows: readonly SolvaServerRow[];
  readonly databases: number;
  readonly storage: { readonly usedGb: number; readonly totalGb: number } | null;
  readonly fullest: { readonly row: SolvaServerRow; readonly storage: SolvaStorage } | null;
}

export function solvaDatabases(all: readonly SolvaServerRow[]): SolvaDatabases {
  const rows = all.filter(({ server }) => server.engine !== null || server.storage !== null);
  const disks = rows.flatMap((row) =>
    row.server.storage === null ? [] : [{ row, storage: row.server.storage }],
  );
  return {
    rows,
    databases: rows.filter(({ server }) => server.engine !== null).length,
    storage:
      disks.length === 0
        ? null
        : {
            usedGb: disks.reduce((sum, { storage }) => sum + storage.usedGb, 0),
            totalGb: disks.reduce((sum, { storage }) => sum + storage.totalGb, 0),
          },
    fullest: disks.reduce<SolvaDatabases["fullest"]>(
      (fullest, disk) =>
        fullest !== null &&
        solvaStorageUse(fullest.storage).share >= solvaStorageUse(disk.storage).share
          ? fullest
          : disk,
      null,
    ),
  };
}

export type SolvaEventType = "delivery" | "alert" | "machine";

export interface SolvaActivityLine {
  readonly type: SolvaEventType;
  /** The latest of the events that share this line. */
  readonly event: SolvaServerEvent;
  readonly servers: readonly { readonly id: string | null; readonly name: string }[];
}

const EVENT_TYPES: Readonly<Record<SolvaServerEvent["kind"], SolvaEventType>> = {
  delivering: "delivery",
  delivered: "delivery",
  deliveryFailed: "alert",
  crashed: "alert",
  alert: "alert",
  created: "machine",
  deleted: "machine",
  started: "machine",
  stopped: "machine",
  restarted: "machine",
};

/** One line per event, newest first, but one for a version that reached several servers at once. */
export function solvaActivityLines(
  events: readonly SolvaServerEvent[],
): readonly SolvaActivityLine[] {
  const lines: {
    type: SolvaEventType;
    event: SolvaServerEvent;
    servers: SolvaActivityLine["servers"];
  }[] = [];
  const deliveries = new Map<string, { line: (typeof lines)[number]; at: number }>();
  for (const event of events) {
    const at = Date.parse(event.at);
    const server = { id: event.serverId, name: event.server };
    const version = event.commit === null ? null : `${event.kind} ${event.commit}`;
    const open = version === null ? undefined : deliveries.get(version);
    if (version !== null && open !== undefined && open.at - at < SAME_DELIVERY_MS) {
      open.at = at;
      if (!open.line.servers.some(({ id, name }) => id === server.id && name === server.name)) {
        open.line.servers = [...open.line.servers, server];
      }
      continue;
    }
    const line = { type: EVENT_TYPES[event.kind], event, servers: [server] };
    lines.push(line);
    if (version !== null) deliveries.set(version, { line, at });
  }
  return lines;
}

/** The device's calendar day of an instant, as YYYY-MM-DD. */
export function solvaLocalDay(at: string): string {
  const date = new Date(at);
  const twoDigits = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

export function solvaActivityDays(
  lines: readonly SolvaActivityLine[],
): readonly { readonly day: string; readonly lines: readonly SolvaActivityLine[] }[] {
  const days: { day: string; lines: SolvaActivityLine[] }[] = [];
  for (const line of lines) {
    const day = solvaLocalDay(line.event.at);
    const last = days.at(-1);
    if (last?.day === day) last.lines.push(line);
    else days.push({ day, lines: [line] });
  }
  return days;
}

export type SolvaServerCostRow = SolvaServerCosts["rows"][number] & { readonly weekUsd: number };

export interface SolvaServerCostSummary {
  readonly totalUsd: number;
  /** Some of it is hours on at the public price. */
  readonly estimated: boolean;
  readonly hosts: readonly {
    readonly host: SolvaHost;
    readonly usd: number;
    readonly estimated: boolean;
  }[];
  readonly days: readonly {
    readonly day: string;
    readonly totalUsd: number;
    readonly byHost: Readonly<Record<SolvaHost, number>>;
  }[];
  /** Dearest first. */
  readonly rows: readonly SolvaServerCostRow[];
  /** Those too cheap for a line of their own; null when there is none. */
  readonly others: {
    readonly count: number;
    readonly lastDayUsd: number;
    readonly weekUsd: number;
  } | null;
}

/** Where the last whole day sits in a `dailyUsd` list: today is still being billed. */
export const SOLVA_LAST_WHOLE_DAY = -2;

const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);

export function solvaServerCostSummary(
  costs: SolvaServerCosts,
  host: SolvaHost | null,
): SolvaServerCostSummary {
  const all = costs.rows
    .filter((row) => host === null || row.host === host)
    .map((row) => ({ ...row, weekUsd: total(row.dailyUsd) }));
  all.sort((left, right) => right.weekUsd - left.weekUsd);
  const small = all.filter((row) => row.weekUsd < SMALL_COST_USD);
  return {
    totalUsd: total(all.map((row) => row.weekUsd)),
    estimated: all.some((row) => row.estimated),
    hosts: SOLVA_HOSTS.filter((entry) => host === null || entry === host).map((entry) => {
      const rows = all.filter((row) => row.host === entry);
      return {
        host: entry,
        usd: total(rows.map((row) => row.weekUsd)),
        estimated: rows.some((row) => row.estimated),
      };
    }),
    days: costs.days.map((day, index) => {
      const on = (entry: SolvaHost) =>
        total(all.filter((row) => row.host === entry).map((row) => row.dailyUsd[index] ?? 0));
      const byHost = { azure: on("azure"), railway: on("railway") };
      return { day, byHost, totalUsd: byHost.azure + byHost.railway };
    }),
    rows: all.filter((row) => row.weekUsd >= SMALL_COST_USD),
    others:
      small.length === 0
        ? null
        : {
            count: small.length,
            lastDayUsd: total(small.map((row) => row.dailyUsd.at(SOLVA_LAST_WHOLE_DAY) ?? 0)),
            weekUsd: total(small.map((row) => row.weekUsd)),
          },
  };
}

/** A size or a count of cores: 0.39, 3.5, 128. */
export function formatSolvaAmount(value: number, locale: string): string {
  const format = (amount: number, digits: number) =>
    new Intl.NumberFormat(locale === "en" ? "en-US" : locale, {
      maximumFractionDigits: digits,
    }).format(amount);
  if (value > 0 && value < 0.01) return `<${format(0.01, 2)}`;
  return format(value, value < 1 ? 2 : value < 10 ? 1 : 0);
}

/** Dollars without cents, for an amount that is only an order of magnitude. */
export function formatSolvaWholeUsd(value: number, locale: string): string {
  return new Intl.NumberFormat(locale === "en" ? "en-US" : locale, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  }).format(value);
}
