import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type DiscordPending } from "../api";

// Admins: what the next push to Discord will do, and the button. Edits to
// teams, map regions and continents wait here until pushed, all at once.
export function PushPanel({ refreshKey, onPushed }: { refreshKey?: unknown; onPushed?: () => void }) {
  const [pending, setPending] = useState<DiscordPending | null>(null);
  const [pushing, setPushing] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(() => api.get<DiscordPending>("/api/admin/discord/pending").then(setPending, () => setPending(null)), []);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const push = async () => {
    setPushing(true);
    setResult(null);
    try {
      const r = await api.post<{ problems: string[] }>("/api/admin/discord/push");
      setResult(
        r.problems.length
          ? { ok: false, text: `Pushed, with problems: ${r.problems.join("; ")}` }
          : { ok: true, text: "Pushed: every team's role, chat and voice channel, every region's channel in its continent, and who sees what." },
      );
      onPushed?.();
    } catch (e) {
      setResult({ ok: false, text: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setPushing(false);
      void load();
    }
  };

  const list = (xs: { name: string }[]) => xs.map((x) => x.name).join(", ");
  const newTeams = pending?.teams.filter((t) => t.isNew) ?? [];
  const changedTeams = pending?.teams.filter((t) => !t.isNew) ?? [];
  const newRegions = pending?.regions.filter((t) => t.isNew) ?? [];
  const changedRegions = pending?.regions.filter((t) => !t.isNew) ?? [];
  const nothing = !!pending && !pending.teams.length && !pending.regions.length && !pending.regionsDirty;
  return (
    <div className={`panel push-panel${nothing ? "" : " push-waiting"}`}>
      <div className="panel-head">
        <h3>Discord</h3>
        <button className="btn btn-primary" onClick={push} disabled={pushing}>
          {pushing ? "Pushing…" : "Push to Discord"}
        </button>
      </div>
      {result && <p className={result.ok ? "small ok-text" : "warn"}>{result.text}</p>}
      {!pending ? null : nothing ? (
        <p className="muted small">
          Everything is in Discord{pending.lastPushAt ? ` (last push ${new Date(pending.lastPushAt).toLocaleString()})` : ""}. Pushing again repairs anything changed by
          hand in Discord.
        </p>
      ) : (
        <ul className="small push-list">
          {newTeams.length > 0 && <li>New teams: {list(newTeams)} (a role, chat and voice channel each)</li>}
          {changedTeams.length > 0 && <li>Changed teams: {list(changedTeams)}</li>}
          {newRegions.length > 0 && <li>New region channels: {list(newRegions)}</li>}
          {changedRegions.length > 0 && <li>Changed regions: {list(changedRegions)} (name or continent)</li>}
          {pending.regionsDirty && <li>A deleted team's role loses the region channels</li>}
        </ul>
      )}
    </div>
  );
}
