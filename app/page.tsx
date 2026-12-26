import OverviewClient from "@/components/OverviewClient";
import { fetchLiveProbeState } from "@/lib/server-data";

export const revalidate = 60;

export default async function OverviewPage() {
  const { state, live, fetchedAt } = await fetchLiveProbeState();
  return <OverviewClient initialState={state} initialLive={live} serverNowIso={fetchedAt} />;
}
