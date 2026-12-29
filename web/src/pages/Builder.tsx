import { useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError, fetchBoard, type Board, type DiscordStatus, type MapRecord, type Point, type Territory } from "../api";
import { BoardMap } from "../components/BoardMap";
import { PushPanel } from "../components/PushPanel";

type Tool = "select" | "draw" | "link";

export function Builder() {
  const [board, setBoard] = useState<Board | null>(null);
  const [maps, setMaps] = useState<MapRecord[]>([]);
  const [tool, setTool] = useState<Tool>("select");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<Point[] | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editedShape, setEditedShape] = useState<Point[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [b, m] = await Promise.all([fetchBoard(), api.get<MapRecord[]>("/api/admin/maps")]);
    setBoard(b);
    setMaps(m);
    return { b, m };
  }, []);

  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);

  // While a map is being tiled, check back every few seconds.
  useEffect(() => {
    if (!maps.some((m) => m.status === "processing")) return;
    const t = setInterval(() => reload().catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [maps, reload]);

  // Runs an API change, reloads, and shows any error.
  const act = useCallback(
    async (fn: () => Promise<unknown>, done?: string) => {
      setError(null);
      try {
        const r = (await fn()) as { discordError?: string | null } | undefined;
        await reload();
        if (r?.discordError) setError(`Saved, but in Discord: ${r.discordError}`);
        else if (done) setInfo(done);
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      }
    },
    [reload],
  );

  const selected = board?.territories.find((t) => t.id === selectedId) ?? null;
  const neighbours = useMemo(() => {
    if (!board || !selectedId) return [];
    return board.links
      .filter(([a, b]) => a === selectedId || b === selectedId)
      .map(([a, b]) => board.territories.find((t) => t.id === (a === selectedId ? b : a)))
      .filter((t): t is Territory => !!t);
  }, [board, selectedId]);

  const pickTool = (t: Tool) => {
    setTool(t);
    setLinkFrom(null);
    setDrawn(null);
    setEditingId(null);
    setEditedShape(null);
    setInfo(
      t === "draw"
        ? "Click points on the map to outline a territory; click the first point again to finish."
        : t === "link"
          ? "Click a territory, then click its neighbours to link or unlink them. Click it again to start over."
          : null,
    );
  };

  const onLinkClick = (id: string) => {
    if (!board) return;
    if (!linkFrom || linkFrom === id) {
      setLinkFrom(linkFrom === id ? null : id);
      return;
    }
    const exists = board.links.some(([a, b]) => (a === linkFrom && b === id) || (a === id && b === linkFrom));
    const names = `${board.territories.find((t) => t.id === linkFrom)?.name} ↔ ${board.territories.find((t) => t.id === id)?.name}`;
    act(
      () => (exists ? api.del("/api/admin/links", { aId: linkFrom, bId: id }) : api.post("/api/admin/links", { aId: linkFrom, bId: id })),
      `${exists ? "Unlinked" : "Linked"} ${names}`,
    );
  };

  if (!board) return <div className="page-msg">{error ?? "Loading…"}</div>;

  return (
    <div className="builder">
      <section className="builder-map">
        {board.map && board.map.status === "ready" ? (
          <>
            <div className="toolbar">
              {(["select", "draw", "link"] as Tool[]).map((t) => (
                <button key={t} className={`btn ${tool === t ? "btn-primary" : "btn-ghost"}`} onClick={() => pickTool(t)}>
                  {t === "select" ? "Select" : t === "draw" ? "Draw territory" : "Link neighbours"}
                </button>
              ))}
              <span className="toolbar-hint">{info}</span>
            </div>
            <div className="map-wrap">
              <BoardMap
                board={board}
                builder
                selectedId={tool === "select" ? selectedId : null}
                onSelect={(id) => {
                  setSelectedId(id);
                  setEditingId(null);
                  setEditedShape(null);
                }}
                linkMode={tool === "link"}
                linkFrom={linkFrom}
                onLinkClick={onLinkClick}
                drawing={tool === "draw" && !drawn}
                onDrawn={setDrawn}
                editingId={editingId}
                onEdited={setEditedShape}
              />
            </div>
          </>
        ) : (
          <div className="map-wrap map-placeholder">
            <div>
              <h2>{maps.some((m) => m.status === "processing") ? "Preparing the map…" : "No map yet"}</h2>
              <p>Upload the map image on the right. Large images take a minute to cut into tiles.</p>
            </div>
          </div>
        )}
      </section>

      <aside className="builder-side">
        {error && (
          <div className="notice" role="alert">
            {error}
            <button className="notice-close" onClick={() => setError(null)} aria-label="Dismiss">
              ×
            </button>
          </div>
        )}

        {drawn && (
          <NewTerritory
            board={board}
            onCancel={() => setDrawn(null)}
            onSave={(body) =>
              act(async () => {
                const t = await api.post<Territory>("/api/admin/territories", { ...body, polygon: drawn });
                setDrawn(null);
                setTool("select");
                setSelectedId(t.id);
              }, `Added ${body.name}`)
            }
          />
        )}

        {tool === "select" && selected && (
          <TerritoryPanel
            key={selected.id}
            territory={selected}
            board={board}
            neighbours={neighbours}
            editing={editingId === selected.id}
            onEditShape={() => {
              setEditingId(selected.id);
              setEditedShape(null);
              setInfo("Drag the corners (or the small midpoints, to add a corner) to reshape it; they snap to the corners and edges of neighbouring regions. Clicks don't select other regions until you save or cancel the shape.");
            }}
            onCancelShape={() => {
              setEditingId(null);
              setEditedShape(null);
              setInfo(null);
              reload();
            }}
            onSaveShape={() =>
              act(async () => {
                if (editedShape) await api.patch(`/api/admin/territories/${selected.id}`, { polygon: editedShape });
                setEditingId(null);
                setEditedShape(null);
              }, "Shape saved")
            }
            onSave={(body) => act(() => api.patch(`/api/admin/territories/${selected.id}`, body), "Saved")}
            onDelete={() => {
              if (!confirm(`Delete ${selected.name}? Its links go too.`)) return;
              act(async () => {
                await api.del(`/api/admin/territories/${selected.id}`);
                setSelectedId(null);
              }, "Deleted");
            }}
            onUnlink={(otherId) => act(() => api.del("/api/admin/links", { aId: selected.id, bId: otherId }), "Unlinked")}
            onSaveState={(body) => act(() => api.patch(`/api/admin/territories/${selected.id}/state`, body), "Owner/HP saved")}
            act={act}
          />
        )}

        <RegionsPanel board={board} act={act} />
        <PushPanel refreshKey={board} />
        <MapsPanel maps={maps} act={act} />
        <Summary board={board} />
      </aside>
    </div>
  );
}

interface TerritoryFields {
  name: string;
  regionId: string | null;
  baseHp: number;
  maxHp: number;
}

function TerritoryFieldsForm({
  board,
  initial,
  submitLabel,
  onSubmit,
  children,
}: {
  board: Board;
  initial: TerritoryFields;
  submitLabel: string;
  onSubmit: (f: TerritoryFields) => void;
  children?: React.ReactNode;
}) {
  const [f, setF] = useState(initial);
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(f);
      }}
    >
      <label>
        Name
        <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={80} autoFocus />
      </label>
      <label>
        Continent
        <select value={f.regionId ?? ""} onChange={(e) => setF({ ...f, regionId: e.target.value || null })}>
          <option value="">None</option>
          {board.regions.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      <div className="row">
        <label>
          Base HP
          <input type="number" min={0} max={10000} value={f.baseHp} onChange={(e) => setF({ ...f, baseHp: Number(e.target.value) })} required />
        </label>
        <label>
          Max HP
          <input
            type="number"
            min={0}
            max={10000}
            value={f.maxHp}
            // Max 0 means no health at all: base goes to 0 with it.
            onChange={(e) => setF({ ...f, maxHp: Number(e.target.value), ...(Number(e.target.value) === 0 ? { baseHp: 0 } : {}) })}
            required
          />
        </label>
      </div>
      <p className="hint">Base HP: what it starts with, and what an attacker must deal to take it. Max HP: the most it can regenerate to once held. Set both to <strong>0</strong> for a region with no health: it shows no HP and stays out of play (not needed by the gods).</p>
      <div className="actions">
        <button className="btn btn-primary" type="submit">
          {submitLabel}
        </button>
        {children}
      </div>
    </form>
  );
}

function NewTerritory({ board, onSave, onCancel }: { board: Board; onSave: (f: TerritoryFields) => void; onCancel: () => void }) {
  return (
    <div className="panel">
      <h3>New territory</h3>
      <TerritoryFieldsForm board={board} initial={{ name: "", regionId: null, baseHp: 10, maxHp: 15 }} submitLabel="Add territory" onSubmit={onSave}>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Discard
        </button>
      </TerritoryFieldsForm>
    </div>
  );
}

function TerritoryPanel(props: {
  territory: Territory;
  board: Board;
  neighbours: Territory[];
  editing: boolean;
  onEditShape: () => void;
  onSaveShape: () => void;
  onCancelShape: () => void;
  onSave: (f: TerritoryFields) => void;
  onDelete: () => void;
  onUnlink: (otherId: string) => void;
  onSaveState: (body: { ownerTeamId?: string | null; currentHp?: number }) => void;
  act: (fn: () => Promise<unknown>, done?: string) => Promise<void>;
}) {
  const t = props.territory;
  const owner = t.ownerTeamId ? props.board.teams.find((x) => x.id === t.ownerTeamId) : null;
  return (
    <div className="panel">
      <h3>{t.name}</h3>
      <p className="muted">
        {t.maxHp === 0 ? "No health (not in play)" : `${t.currentHp}/${t.maxHp} HP`} · {owner ? `held by ${owner.name}` : "unclaimed"}
      </p>
      <TerritoryFieldsForm board={props.board} initial={{ name: t.name, regionId: t.regionId, baseHp: t.baseHp, maxHp: t.maxHp }} submitLabel="Save" onSubmit={props.onSave}>
        {props.editing ? (
          <>
            <button type="button" className="btn btn-primary" onClick={props.onSaveShape}>
              Save shape
            </button>
            <button type="button" className="btn btn-ghost" onClick={props.onCancelShape}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-ghost" onClick={props.onEditShape}>
            Edit shape
          </button>
        )}
        <button type="button" className="btn btn-danger" onClick={props.onDelete}>
          Delete
        </button>
      </TerritoryFieldsForm>
      <OwnerControls territory={t} board={props.board} onSave={props.onSaveState} />
      <RegionChannel territory={t} act={props.act} />
      <h4>Neighbours ({props.neighbours.length})</h4>
      {props.neighbours.length === 0 ? (
        <p className="muted">None yet: use "Link neighbours". Without links nobody can attack it.</p>
      ) : (
        <ul className="chips">
          {props.neighbours.map((n) => (
            <li key={n.id}>
              {n.name}
              <button className="chip-x" onClick={() => props.onUnlink(n.id)} aria-label={`Unlink ${n.name}`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// The region's Discord channel, shared by all teams: /submit there claims its items.
function RegionChannel({ territory: t, act }: { territory: Territory; act: (fn: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const [channels, setChannels] = useState<DiscordStatus["channels"] | null>(null);
  useEffect(() => {
    api.get<DiscordStatus>("/api/admin/discord").then((d) => setChannels(d.channels), () => setChannels([]));
  }, []);
  return (
    <>
      <h4>Discord channel</h4>
      <div className="inline-form">
        <select
          value={t.discordChannelId ?? ""}
          onChange={(e) => act(() => api.patch(`/api/admin/territories/${t.id}`, { discordChannelId: e.target.value || null }), "Channel saved; push to Discord to set it up")}
          aria-label="Region channel"
          className="grow"
        >
          <option value="">None</option>
          {t.discordChannelId && !channels?.some((c) => c.id === t.discordChannelId) && <option value={t.discordChannelId}>#{t.discordChannelId}</option>}
          {(channels ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              #{c.name}
              {c.category ? ` (${c.category})` : ""}
            </option>
          ))}
        </select>
      </div>
      <p className="hint">
        Every team claims {t.name}'s items here with /submit. {t.discordChannelId ? "" : "With none picked, the next push to Discord makes one, "}in its continent's category.
      </p>
    </>
  );
}

function RegionsPanel({ board, act }: { board: Board; act: (fn: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [color, setColor] = useState("#3a7bd5");
  if (!board.map) return null;
  return (
    <div className="panel">
      <h3>Continents</h3>
      <p className="hint">Groups of map regions (e.g. Misthalin). Each continent is a Discord category holding its regions' channels.</p>
      <ul className="list">
        {board.regions.map((r) => (
          <li key={r.id}>
            <input
              type="color"
              value={r.color}
              onChange={(e) => act(() => api.patch(`/api/admin/regions/${r.id}`, { color: e.target.value }))}
              aria-label={`${r.name} colour`}
            />
            <input
              className="grow"
              defaultValue={r.name}
              key={r.name}
              maxLength={80}
              onBlur={(e) => e.target.value.trim() && e.target.value !== r.name && act(() => api.patch(`/api/admin/regions/${r.id}`, { name: e.target.value }), "Continent renamed; push to Discord to rename its category.")}
              aria-label={`${r.name} name`}
            />
            <span className="muted">{board.territories.filter((t) => t.regionId === r.id).length}</span>
            <button
              className="btn-icon"
              onClick={() => confirm(`Delete continent ${r.name}? Its regions stay, without a continent; their channels move to the default category.`) && act(() => api.del(`/api/admin/regions/${r.id}`))}
              aria-label={`Delete ${r.name}`}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            await api.post("/api/admin/regions", { name, color });
            setName("");
          });
        }}
      >
        <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="New continent colour" />
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New continent" required maxLength={80} />
        <button className="btn btn-ghost" type="submit">
          Add
        </button>
      </form>
    </div>
  );
}

function MapsPanel({ maps, act }: { maps: MapRecord[]; act: (fn: () => Promise<unknown>, done?: string) => Promise<void> }) {
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="panel">
      <h3>Map image</h3>
      <ul className="list">
        {maps.map((m) => (
          <li key={m.id}>
            <span className="grow">
              {m.name}
              <span className="muted">
                {" "}
                · {m.width}×{m.height}
              </span>
            </span>
            {m.isActive ? (
              <span className="badge">Active</span>
            ) : m.status === "ready" ? (
              <button className="btn btn-ghost btn-sm" onClick={() => act(() => api.post(`/api/admin/maps/${m.id}/activate`), `${m.name} is now the board`)}>
                Use
              </button>
            ) : (
              <span className={m.status === "failed" ? "badge badge-bad" : "badge"} title={m.error ?? ""}>
                {m.status}
              </span>
            )}
            {!m.isActive && (
              <button
                className="btn-icon"
                onClick={() => confirm(`Delete map ${m.name} and its territories?`) && act(() => api.del(`/api/admin/maps/${m.id}`))}
                aria-label={`Delete ${m.name}`}
              >
                ×
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          setBusy(true);
          const fd = new FormData();
          fd.append("name", name || file.name.replace(/\.[^.]+$/, ""));
          fd.append("file", file);
          await act(() => api.post("/api/admin/maps", fd), "Uploaded. It's being cut into tiles; this takes a minute for a big image.");
          setBusy(false);
          setFile(null);
          setName("");
          (e.target as HTMLFormElement).reset();
        }}
      >
        <label>
          Upload a map (PNG, JPEG or WebP, up to 16384 px a side)
          <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
        </label>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name (optional)" maxLength={80} />
        <button className="btn btn-primary" type="submit" disabled={!file || busy}>
          {busy ? "Uploading…" : "Upload"}
        </button>
        <p className="hint">Territories belong to the map they're drawn on. The first map uploaded becomes the board; later ones wait until you choose "Use".</p>
      </form>
    </div>
  );
}

function Summary({ board }: { board: Board }) {
  if (!board.map) return null;
  const linked = new Set(board.links.flat());
  const isolated = board.territories.filter((t) => !linked.has(t.id));
  return (
    <div className="panel">
      <h3>Board</h3>
      <p className="muted">
        {board.territories.length} territories · {board.links.length} links · {board.regions.length} continents
      </p>
      {isolated.length > 0 && (
        <p className="warn">
          No neighbours yet: {isolated.slice(0, 6).map((t) => t.name).join(", ")}
          {isolated.length > 6 ? ` and ${isolated.length - 6} more` : ""}.
        </p>
      )}
    </div>
  );
}

// Who holds it and its current HP: for setting each team's starting land, or
// correcting mistakes. Changes appear in the public feed.
function OwnerControls({ territory, board, onSave }: { territory: Territory; board: Board; onSave: (b: { ownerTeamId?: string | null; currentHp?: number }) => void }) {
  const [owner, setOwner] = useState(territory.ownerTeamId ?? "");
  const [hp, setHp] = useState(territory.currentHp);
  return (
    <>
      <h4>Owner and HP</h4>
      <div className="row">
        <label className="field">
          Held by
          <select value={owner} onChange={(e) => setOwner(e.target.value)}>
            <option value="">Unclaimed</option>
            {board.teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Current HP
          <input type="number" min={1} max={territory.maxHp} value={hp} onChange={(e) => setHp(Number(e.target.value))} />
        </label>
      </div>
      <div className="actions">
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() =>
            onSave({
              ...(owner !== (territory.ownerTeamId ?? "") ? { ownerTeamId: owner || null } : {}),
              ...(hp !== territory.currentHp ? { currentHp: hp } : {}),
            })
          }
        >
          Set owner / HP
        </button>
      </div>
      <p className="hint">Use this to give each team its starting territory: a team can only attack land linked to what it holds.</p>
    </>
  );
}
