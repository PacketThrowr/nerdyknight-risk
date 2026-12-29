import { useEffect, useState } from "react";
import { fetchMe, logout, LOGIN_ERRORS, type Me } from "./api";
import { Header } from "./components/Header";
import { MapView } from "./components/MapView";

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(() => {
    const code = new URLSearchParams(window.location.search).get("login_error");
    return code ? (LOGIN_ERRORS[code] ?? "Login failed.") : null;
  });

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("login_error")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
    fetchMe().then(setMe, () => setMe(null));
  }, []);

  return (
    <div className="app">
      <Header
        me={me}
        onLogout={async () => {
          await logout();
          setMe(null);
        }}
      />
      {notice && (
        <div className="notice" role="alert">
          {notice}
          <button className="notice-close" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <main className="map-area">
        <MapView isAdmin={!!me?.isAdmin} />
      </main>
    </div>
  );
}
