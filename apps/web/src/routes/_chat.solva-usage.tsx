import { createFileRoute } from "@tanstack/react-router";

import { SolvaUsagePage } from "../components/solvaUsage/SolvaUsagePage";

export const Route = createFileRoute("/_chat/solva-usage")({
  component: SolvaUsagePage,
});
