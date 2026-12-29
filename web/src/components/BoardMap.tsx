import { useEffect, useRef } from "react";
import L from "leaflet";
import "@geoman-io/leaflet-geoman-free";
import "@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css";
import type { Board, Point, Territory } from "../api";
import { godImage } from "../gods";

// The game map is a flat image: CRS.Simple, and every stored coordinate is a
// pixel of the original image. At maxZoom one image pixel is one screen pixel.
export interface BoardMapProps {
  board: Board;
  builder?: boolean;
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  // Public view: when set, territories outside it are dimmed.
  highlightIds?: string[] | null;
  // Territories that threaten the selection (or the highlighted team): red
  // outline, and a line to the selected territory when there is one.
  threatIds?: string[];
  // How strongly regions are shaded (owned regions in the team's colour); unowned ones lighter.
  fillOpacity?: number;
  // Zoom to the selected region when it changes (the public map).
  zoomToSelected?: boolean;
  // Link mode: clicks pick territories to link instead of selecting them.
  linkFrom?: string | null;
  linkMode?: boolean;
  onLinkClick?: (id: string) => void;
  // Draw mode: the next polygon drawn is reported, then removed.
  drawing?: boolean;
  onDrawn?: (points: Point[]) => void;
  // Shape editing for one territory; every change is reported.
  editingId?: string | null;
  onEdited?: (points: Point[]) => void;
}

const NEUTRAL = "#8a8f9c";
export const DEFAULT_FILL_OPACITY = 0.42;

export function centroid(poly: Point[]): Point {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  if (Math.abs(a) < 1e-6) {
    const n = poly.length;
    return [poly.reduce((s, p) => s + p[0], 0) / n, poly.reduce((s, p) => s + p[1], 0) / n];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

function fillFor(t: Territory, board: Board): string {
  if (t.ownerTeamId) return board.teams.find((x) => x.id === t.ownerTeamId)?.color ?? NEUTRAL;
  if (t.regionId) return board.regions.find((r) => r.id === t.regionId)?.color ?? NEUTRAL;
  return NEUTRAL;
}

export function BoardMap(props: BoardMapProps) {
  const { board } = props;
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tilesRef = useRef<{ id: string; layer: L.TileLayer } | null>(null);
  const shapes = useRef(L.layerGroup());
  const lines = useRef(L.layerGroup());
  const labels = useRef(L.layerGroup());
  const layerById = useRef(new Map<string, L.Polygon>());
  const fitRef = useRef<L.LatLngBounds | null>(null);
  const touchedRef = useRef(false);
  // Latest props for event handlers registered once.
  const live = useRef(props);
  live.current = props;

  const maxZoom = board.map?.maxZoom ?? 0;
  const toLatLng = (map: L.Map, [x, y]: Point) => map.unproject([x, y], maxZoom);
  const toPoint = (map: L.Map, ll: L.LatLng): Point => {
    const p = map.project(ll, maxZoom);
    return [Math.round(p.x), Math.round(p.y)];
  };

  // Zooming out stops where the whole map just fits the panel (recomputed
  // whenever the panel changes size).
  const limitZoomOut = (map: L.Map) => {
    if (!fitRef.current) return;
    const size = map.getSize();
    if (!size.x || !size.y) return;
    const fit = map.getBoundsZoom(fitRef.current, false);
    map.setMinZoom(fit);
    if (map.getZoom() < fit) map.setZoom(fit, { animate: false });
  };

  // Create the Leaflet map once.
  useEffect(() => {
    const map = L.map(el.current!, { crs: L.CRS.Simple, zoomSnap: 0.25, attributionControl: false, minZoom: -8, maxBoundsViscosity: 1 });
    map.setView([0, 0], 0);
    shapes.current.addTo(map);
    lines.current.addTo(map);
    labels.current.addTo(map);
    map.on("click", () => {
      const p = live.current;
      // While a shape is being edited, a click (or the end of a drag) never changes the selection.
      if (!p.drawing && !p.linkMode && !p.editingId) p.onSelect?.(null);
    });
    mapRef.current = map;
    // Keep Leaflet's idea of its size in step with the page layout (toolbars
    // and side panels change height as you work), keeping the view centred.
    // Until someone moves the map themselves, keep the whole image fitted to
    // the panel; afterwards keep their view.
    const touched = () => (touchedRef.current = true);
    el.current!.addEventListener("pointerdown", touched);
    el.current!.addEventListener("wheel", touched, { passive: true });
    const resize = new ResizeObserver(() => {
      map.invalidateSize({ pan: true, animate: false });
      limitZoomOut(map);
      if (!touchedRef.current && fitRef.current) map.fitBounds(fitRef.current, { animate: false });
    });
    resize.observe(el.current!);
    return () => {
      resize.disconnect();
      map.remove();
      mapRef.current = null;
      tilesRef.current = null;
    };
  }, []);

  // Tiles and view: only when the map image changes.
  useEffect(() => {
    const map = mapRef.current!;
    const m = board.map;
    if (tilesRef.current && tilesRef.current.id !== m?.id) {
      tilesRef.current.layer.remove();
      tilesRef.current = null;
    }
    if (!m || m.status !== "ready" || tilesRef.current) return;
    const bounds = L.latLngBounds(map.unproject([0, m.height], m.maxZoom), map.unproject([m.width, 0], m.maxZoom));
    const layer = L.tileLayer(m.tileUrl, {
      minZoom: -8,
      maxZoom: m.maxZoom + 2,
      maxNativeZoom: m.maxZoom,
      minNativeZoom: 0,
      noWrap: true,
      bounds,
      errorTileUrl: m.blankTileUrl,
      tileSize: 256,
    }).addTo(map);
    tilesRef.current = { id: m.id, layer };
    map.setMaxZoom(m.maxZoom + 2);
    map.setMaxBounds(bounds.pad(0.05));
    fitRef.current = bounds;
    touchedRef.current = false;
    limitZoomOut(map);
    map.fitBounds(bounds, { animate: false });
  }, [board.map?.id, board.map?.status]);

  // Territories and links: redraw whenever the board or selection changes.
  useEffect(() => {
    const map = mapRef.current!;
    shapes.current.clearLayers();
    lines.current.clearLayers();
    labels.current.clearLayers();
    layerById.current.clear();
    if (!board.map) return;

    const centres = new Map<string, L.LatLng>();
    const lit = props.highlightIds ? new Set(props.highlightIds) : null;
    const opacity = props.fillOpacity ?? DEFAULT_FILL_OPACITY;
    const threats = new Set(props.threatIds ?? []);
    for (const t of board.territories) {
      const selected = t.id === props.selectedId;
      const linkSource = t.id === props.linkFrom;
      const threat = threats.has(t.id);
      const dim = lit ? !lit.has(t.id) && !threat && !selected : false;
      const color = fillFor(t, board);
      // While drawing a region (or reshaping another), existing regions let
      // clicks through to the map, so corners can go on their borders.
      // (Snapping to their corners and edges still works.)
      const passive = !!props.drawing || (!!props.editingId && t.id !== props.editingId);
      const poly = L.polygon(
        t.polygon.map((p) => toLatLng(map, p)),
        {
          color: selected || linkSource ? "#f5d76e" : threat ? "#ff5a5a" : lit?.has(t.id) ? "#fff" : "#111",
          weight: selected || linkSource ? 3.5 : threat ? 3 : lit?.has(t.id) ? 2.5 : 1.5,
          dashArray: threat && !selected ? "8 5" : undefined,
          fillColor: color,
          fillOpacity: dim ? Math.min(0.08, opacity * 0.2) : t.ownerTeamId ? opacity : opacity * 0.65,
          opacity: dim ? 0.4 : 1,
          bubblingMouseEvents: false,
          interactive: !passive,
        },
      );
      if (!passive) poly.bindTooltip(
        `<strong>${escapeHtml(t.name)}</strong>` + (t.maxHp > 0 ? `<br>${t.currentHp}/${t.maxHp} HP` : "") +
          (t.ownerTeamId ? `<br>${escapeHtml(board.teams.find((x) => x.id === t.ownerTeamId)?.name ?? "")}` : ""),
        { sticky: true, direction: "top" },
      );
      poly.on("click", () => {
        const p = live.current;
        // Drawing, or reshaping a region: dropping a dragged corner onto a
        // neighbour fires a click on it; that mustn't select the neighbour.
        if (p.drawing || p.editingId) return;
        if (p.linkMode) p.onLinkClick?.(t.id);
        else p.onSelect?.(t.id);
      });
      poly.addTo(shapes.current);
      layerById.current.set(t.id, poly);
      const centre = toLatLng(map, centroid(t.polygon));
      centres.set(t.id, centre);
      // Label: the owner's god symbol and the HP as plain numbers (clicks pass through to the territory).
      const owner = t.ownerTeamId ? board.teams.find((x) => x.id === t.ownerTeamId) : undefined;
      const img = owner ? godImage(owner.god) : null;
      L.marker(centre, {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "terr-label",
          iconSize: [0, 0],
          html:
            `<div class="terr-label-box" style="--team:${owner?.color ?? "#8a8f9c"}">` +
            (img ? `<img src="${img}" alt="">` : "") +
            // A region with no health (max HP 0) shows none.
            (t.maxHp > 0 ? `<span class="terr-hp">${t.currentHp}/${t.maxHp}</span>` : "") +
            `</div>`,
        }),
      }).addTo(labels.current);
    }
    // In the builder every link shows; on the public map only the ones that
    // matter for the selection: who can attack the selected territory.
    const focus = !props.builder && (props.selectedId || lit);
    for (const [a, b] of board.links) {
      const ca = centres.get(a), cb = centres.get(b);
      if (!ca || !cb) continue;
      const attackLine = props.selectedId && ((a === props.selectedId && threats.has(b)) || (b === props.selectedId && threats.has(a)));
      if (attackLine) {
        const [from, to] = a === props.selectedId ? [cb, ca] : [ca, cb];
        L.polyline([from, to], { color: "#ff5a5a", weight: 4, opacity: 0.95, interactive: false, className: "attack-line" }).addTo(lines.current);
        continue;
      }
      if (focus) continue;
      L.polyline([ca, cb], { color: "#f5d76e", weight: 2, opacity: 0.8, dashArray: "6 6", interactive: false }).addTo(lines.current);
    }
  }, [board, props.selectedId, props.linkFrom, props.highlightIds, props.threatIds, props.fillOpacity, props.drawing, props.editingId]);

  // Zoom to a newly selected region, once the side panel has made room.
  useEffect(() => {
    if (!props.zoomToSelected || !props.selectedId) return;
    const map = mapRef.current!;
    const t = board.territories.find((x) => x.id === props.selectedId);
    if (!t) return;
    touchedRef.current = true; // keep this view, not the whole-map fit
    const timer = setTimeout(() => {
      map.invalidateSize({ animate: false });
      const bounds = L.latLngBounds(t.polygon.map((p) => toLatLng(map, p)));
      map.flyToBounds(bounds, { padding: [80, 80], maxZoom: maxZoom + 0.5, duration: 0.6 });
    }, 60);
    return () => clearTimeout(timer);
    // Only when the selection changes, not on every board update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.selectedId, props.zoomToSelected]);

  // Draw a new territory.
  useEffect(() => {
    const map = mapRef.current!;
    if (!props.drawing) return;
    map.pm.enableDraw("Polygon", { snappable: true, snapDistance: 12, allowSelfIntersection: false, templineStyle: { color: "#f5d76e" }, hintlineStyle: { color: "#f5d76e", dashArray: [5, 5] } });
    const onCreate = (e: { layer: L.Layer }) => {
      const latlngs = (e.layer as L.Polygon).getLatLngs()[0] as L.LatLng[];
      e.layer.remove();
      live.current.onDrawn?.(latlngs.map((ll) => toPoint(map, ll)));
    };
    map.on("pm:create", onCreate);
    return () => {
      map.off("pm:create", onCreate);
      map.pm.disableDraw();
    };
  }, [props.drawing, maxZoom]);

  // Reshape one territory.
  useEffect(() => {
    const layer = props.editingId ? layerById.current.get(props.editingId) : undefined;
    if (!layer) return;
    const report = () => {
      const latlngs = layer.getLatLngs()[0] as L.LatLng[];
      live.current.onEdited?.(latlngs.map((ll) => toPoint(mapRef.current!, ll)));
    };
    // Corners snap to nearby corners and edges of other regions, to line borders up.
    layer.pm.enable({ allowSelfIntersection: false, snappable: true, snapDistance: 14 });
    layer.on("pm:edit", report);
    return () => {
      layer.off("pm:edit", report);
      layer.pm.disable();
    };
  }, [props.editingId, board]);

  // Leaflet adds its own classes to the element it's given; React must never
  // rewrite that element's className, or Leaflet's styles (and clicks on
  // territories) break. Mode classes go on the wrapper instead.
  return (
    <div className={`map${props.linkMode ? " map-linking" : ""}`}>
      <div ref={el} className="map-canvas" />
    </div>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}
