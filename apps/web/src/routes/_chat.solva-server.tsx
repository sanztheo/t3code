import { createFileRoute } from "@tanstack/react-router";

import { SolvaServersPage } from "../components/solvaServers/SolvaServersPage";
import { solvaServersSearch } from "../components/solvaServers/solvaServersSearch";

export const Route = createFileRoute("/_chat/solva-server")({
  validateSearch: solvaServersSearch,
  component: SolvaServersPage,
});
