import {
  solvaDatabases,
  type SolvaServerRow,
  solvaStorageUse,
} from "@t3tools/client-runtime/solva-servers";
import type { SolvaHost } from "@t3tools/contracts/solvaServers";
import { part, plural, T, useGT } from "gt-react";

import { cn } from "~/lib/utils";

import { InlineButton } from "../ui/button";
import {
  SolvaCell,
  type SolvaColumn,
  SolvaServerCard,
  SolvaServerLead,
  SolvaServerStatusLabel,
  SolvaServerSummary,
  SolvaServerTableRow,
  SOLVA_STORAGE_TEXT,
  SolvaStorageBar,
  SolvaStorageUse,
  SolvaTable,
  useSolvaFormat,
} from "./solvaServerParts";

const WIDE = "@max-4xl:hidden";
const MEDIUM = "@max-2xl:hidden";

export function SolvaServerDatabases({
  rows: all,
  host,
  readAt,
  onOpen,
}: {
  readonly rows: readonly SolvaServerRow[];
  readonly host: SolvaHost | null;
  readonly readAt: string | null;
  readonly onOpen: (id: string) => void;
}) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { rows, databases, disks, storage, fullest } = solvaDatabases(
    all.filter((row) => host === null || row.server.host === host),
  );
  if (rows.length === 0 && disks.length === 0) {
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        <T>No database to show.</T>
      </p>
    );
  }
  const columns: readonly SolvaColumn[] = [
    { title: gt`Database`, width: "w-[20%] @max-4xl:w-[21%] @max-2xl:w-[34%]" },
    {
      title: gt({ context: "column: whether a server runs" })`State`,
      width: "w-[13%] @max-4xl:w-[16%] @max-2xl:w-[28%]",
    },
    {
      title: gt({ context: "column: PostgreSQL, Redis" })`Engine`,
      width: "w-[15%] @max-4xl:w-[19%]",
      className: MEDIUM,
    },
    { title: gt`Storage`, width: "w-[20%] @max-4xl:w-[22%] @max-2xl:w-[38%]" },
    { title: gt`Last backup`, width: "w-[16%] @max-4xl:w-[22%]", className: MEDIUM },
    { title: gt`Memory`, width: "w-[8%]", className: WIDE },
    { title: gt`Cost, 24 h`, width: "w-[8%]", className: cn("text-end", WIDE) },
  ];
  const diskColumns: readonly SolvaColumn[] = [
    { title: gt`Server`, width: "w-[36%] @max-2xl:w-[38%]" },
    { title: gt`Disk`, width: "w-[24%]" },
    { title: gt`Storage`, width: "w-[40%] @max-2xl:w-[38%]" },
  ];
  return (
    <>
      <SolvaServerSummary>
        <SolvaServerLead
          title={gt`${plural({ count: databases }, { one: part`${{ count: databases }} database`, other: part`${{ count: databases }} databases` })}`}
        >
          <T>Only their size is read, never what is inside.</T>
        </SolvaServerLead>
        {storage === null ? null : (
          <SolvaServerCard
            title={gt`Storage used`}
            note={format.percent(solvaStorageUse(storage).share)}
            amount={format.gigabytes(storage.usedGb)}
            unit={gt`of ${{ size: format.amount(storage.totalGb) }} GB`}
          >
            <SolvaStorageBar storage={storage} />
          </SolvaServerCard>
        )}
        {fullest === null ? null : (
          <SolvaServerCard
            title={gt`Fullest disk`}
            note={format.storage(fullest.disk)}
            amount={format.percent(solvaStorageUse(fullest.disk).share)}
            amountClassName={SOLVA_STORAGE_TEXT[solvaStorageUse(fullest.disk).level]}
          >
            <InlineButton
              className="mb-2 max-w-full self-start"
              onClick={() => onOpen(fullest.row.server.id)}
            >
              <span dir="auto" className="truncate">
                {fullest.row.server.name}
              </span>
            </InlineButton>
            <SolvaStorageBar storage={fullest.disk} />
          </SolvaServerCard>
        )}
      </SolvaServerSummary>
      {disks.length === 0 ? null : (
        <section className="flex flex-col gap-1.5">
          <h2 className="text-sm font-medium">
            <T>Server disks</T>
          </h2>
          <SolvaTable label={gt`Server disks`} columns={diskColumns}>
            {disks.map(({ row, disk }) => (
              <SolvaServerTableRow key={`${row.server.id} ${disk.name}`} row={row} onOpen={onOpen}>
                <SolvaCell>
                  <bdi>{disk.name}</bdi>
                </SolvaCell>
                <SolvaCell>
                  <SolvaStorageUse disk={disk} />
                </SolvaCell>
              </SolvaServerTableRow>
            ))}
          </SolvaTable>
        </section>
      )}
      {rows.length === 0 ? null : (
        <section className="flex flex-col gap-1.5">
          <h2 className="text-sm font-medium">
            <T>Databases</T>
          </h2>
          <SolvaTable label={gt`Databases`} columns={columns}>
            {rows.map((row) => (
              <SolvaServerTableRow key={row.server.id} row={row} onOpen={onOpen}>
                <SolvaCell>
                  <SolvaServerStatusLabel row={row} />
                </SolvaCell>
                <SolvaCell className={MEDIUM}>{row.server.engine}</SolvaCell>
                <SolvaCell className="@max-2xl:pe-0!">
                  <Storage row={row} />
                </SolvaCell>
                <SolvaCell className={MEDIUM}>
                  <Backup row={row} readAt={readAt} />
                </SolvaCell>
                <SolvaCell className={WIDE}>{format.memory(row)}</SolvaCell>
                <SolvaCell className={cn("text-end", WIDE)}>
                  {format.cost(row.server.cost)}
                </SolvaCell>
              </SolvaServerTableRow>
            ))}
          </SolvaTable>
        </section>
      )}
    </>
  );
}

function Storage({ row }: { readonly row: SolvaServerRow }) {
  const { storage } = row.server;
  if (storage === null) {
    return (
      <span className="text-muted-foreground">
        <T>Size not known</T>
      </span>
    );
  }
  return <SolvaStorageUse disk={storage} />;
}

function Backup({ row, readAt }: { readonly row: SolvaServerRow; readonly readAt: string | null }) {
  const gt = useGT();
  const format = useSolvaFormat();
  const { storage, engine } = row.server;
  if (storage === null) return null;
  const { backups } = storage;
  if (backups === null) {
    return <span className="text-muted-foreground">{gt({ context: "backups" })`Not read`}</span>;
  }
  if (backups.lastAt === null) {
    return (
      <span className={engine === null ? "text-muted-foreground" : "text-warning-foreground"}>
        {gt({ context: "backups" })`None`}
      </span>
    );
  }
  const last = format.moment(backups.lastAt, readAt);
  return gt({
    context: "last backup, then how many are kept",
  })`${{ last }}, ${{ count: backups.count }} kept`;
}
