import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fetchLiveProbeState } from "@/lib/server-data";
import { SERVICES } from "@/lib/services";
import ServiceDetail from "./ServiceDetail";

export const revalidate = 60;
export const dynamicParams = false;

type Props = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return SERVICES.map((service) => ({ slug: service.slug }));
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const service = SERVICES.find((entry) => entry.slug === slug);
  if (!service) return {};
  return { title: service.name, description: `Uptime, latency and incident history for ${service.name}. ${service.description}` };
}

export default async function ServicePage({ params }: Props) {
  const { slug } = await params;
  const service = SERVICES.find((entry) => entry.slug === slug);
  if (!service) notFound();
  const { state, live, fetchedAt } = await fetchLiveProbeState();
  return <ServiceDetail service={service} initialState={state} initialLive={live} serverNowIso={fetchedAt} />;
}
