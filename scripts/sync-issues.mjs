#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";

const stateDir = process.env.PULSE_STATE_PATH ?? join(process.cwd(), "data");
const eventsPath = join(stateDir, "events.json");
const statePath = join(stateDir, "state.json");
function gh(args, input) { return execFileSync("gh", args, { encoding: "utf8", input }).trim(); }
function main() {
  if (!existsSync(eventsPath)) return;
  const events = JSON.parse(readFileSync(eventsPath, "utf8"));
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  const pending = [];
  for (const ev of events) {
    try {
      const svc = state.services[ev.slug];
      const incident = svc?.incidents.find((i) => i.id === ev.incident.id);
      if (!incident) continue;
      const marker = `Service: ${ev.slug}`;
      if (ev.type === "opened" && !incident.issue) {
        const body = [
          `Incident ${incident.id}: ${ev.name} is unreachable.`, "", marker,
          `URL: ${ev.url}`, `First failed check: ${incident.startedAt}`,
          `Consecutive failed checks: ${incident.failedChecks}`, `HTTP status: ${ev.code ?? svc.samples.at(-1)?.code ?? "unknown"}`,
          `Failure reason: ${incident.reason ?? "unknown"}`, "",
          "Opened automatically by the PulseDeck prober. This issue closes when the service recovers.",
        ].join("\n");
        const out = gh(["issue", "create", "--title", `[incident] ${ev.name} is down`, "--body-file", "-", "--label", "incident"], body);
        const match = out.match(/\/issues\/(\d+)/);
        if (!match) throw new Error(`Could not read issue number: ${out}`);
        incident.issue = Number(match[1]);
      } else if (ev.type === "closed") {
        let numbers = incident.issue ? [incident.issue] : [];
        if (!incident.issue) {
          const found = JSON.parse(gh(["issue", "list", "--state", "open", "--search", `${incident.id} in:body`, "--json", "number,body", "--limit", "100"]));
          numbers = found.filter((issue) => issue.body.includes(incident.id) && (issue.body.split("\n").includes(marker) || issue.body.split("\n").includes(`- URL: ${ev.url}`))).map((issue) => issue.number);
        }
        for (const number of numbers) gh(["issue", "close", String(number), "--comment", `Recovered at ${incident.endedAt} after ${incident.failedChecks} failed checks. Auto-closed by PulseDeck.`]);
      }
      // Persist after every successful event, even if a later event fails.
      writeFileSync(statePath, JSON.stringify(state, null, 1) + "\n");
    } catch (error) { console.error(`Issue sync failed for ${ev.slug}/${ev.incident.id}:`, error.message); pending.push(ev); }
  }
  if (pending.length) { writeFileSync(eventsPath, JSON.stringify(pending, null, 1) + "\n"); process.exitCode = 1; }
  else rmSync(eventsPath);
}
main();
