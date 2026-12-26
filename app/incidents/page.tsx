import type { Metadata } from "next";
import IncidentsClient from "@/components/IncidentsClient";
import { fetchLiveProbeState } from "@/lib/server-data";

export const revalidate = 60;
export const metadata: Metadata = {
  title: "Incidents",
  description: "Every incident PulseDeck has recorded, with the check times that support it.",
};

export default async function IncidentsPage() {
  const { state, live, fetchedAt } = await fetchLiveProbeState();
  return <IncidentsClient initialState={state} initialLive={live} serverNowIso={fetchedAt} />;
}
