import { MapContainer } from "react-leaflet";
import L from "leaflet";

// The game map is a flat image, not the globe: CRS.Simple maps pixels to
// coordinates directly. Uploaded maps and their territories arrive in
// milestone 2; until then this shows an empty board.
export function MapView({ isAdmin }: { isAdmin: boolean }) {
  return (
    <div className="map-wrap">
      <MapContainer
        crs={L.CRS.Simple}
        center={[0, 0]}
        zoom={0}
        minZoom={-3}
        maxZoom={3}
        zoomControl
        attributionControl={false}
        className="map"
      />
      <div className="map-empty">
        <h2>No map yet</h2>
        <p>
          {isAdmin
            ? "The map builder (upload a map, draw territories, link neighbours) arrives in the next milestone."
            : "The board appears here once an admin uploads the map."}
        </p>
      </div>
    </div>
  );
}
