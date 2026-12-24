import { ListIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../ui/button";

interface FilterChip<Filter extends string> {
  readonly id: Filter;
  readonly label: string;
  readonly count: number;
  readonly icon: ReactNode;
}

/** The states a details list can be narrowed to. The pressed chip leads back to every row. */
export function ThreadDetailsFilterChips<Filter extends string>({
  headingId,
  allLabel,
  total,
  chips,
  filter,
  onFilterChange,
}: {
  readonly headingId: string;
  readonly allLabel: string;
  readonly total: number;
  readonly chips: ReadonlyArray<FilterChip<Filter>>;
  readonly filter: Filter | "all";
  readonly onFilterChange: (filter: Filter | "all") => void;
}) {
  const all: FilterChip<"all"> = { id: "all", label: allLabel, count: total, icon: <ListIcon /> };
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      // The card leaves this out of the height that picks its density.
      data-thread-details-task-filters
      className="flex gap-1 px-2.5 pb-1.5"
    >
      {[all, ...chips].map(({ id, label, count, icon }) => {
        const pressed = filter === id;
        return (
          <Button
            key={id}
            variant="ghost-muted"
            size="micro"
            title={label}
            aria-pressed={pressed}
            data-pressed={pressed ? "" : undefined}
            disabled={id !== "all" && !pressed && count === 0}
            onClick={() => onFilterChange(pressed ? "all" : id)}
          >
            {icon}
            <span className="sr-only">{label} </span>
            <span className="tabular-nums">{count}</span>
          </Button>
        );
      })}
    </div>
  );
}
