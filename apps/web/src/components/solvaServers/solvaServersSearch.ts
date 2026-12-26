const VIEWS = ["servers", "databases", "providers", "costs", "activity"] as const;
export type SolvaServersView = (typeof VIEWS)[number];

export interface SolvaServersSearch {
  /** Absent for the list of servers. */
  readonly view?: Exclude<SolvaServersView, "servers">;
  /** The server whose detail is open, over the view it was opened from. */
  readonly server?: string;
}

export function solvaServersSearch(raw: Record<string, unknown>): SolvaServersSearch {
  const view = VIEWS.find((entry) => entry === raw.view);
  return {
    ...(view === undefined || view === "servers" ? {} : { view }),
    ...(typeof raw.server === "string" && raw.server !== "" ? { server: raw.server } : {}),
  };
}
