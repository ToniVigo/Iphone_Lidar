import { BrowserRouter, Navigate, Routes, Route } from "react-router-dom";
import { LoginPage } from "./pages/LoginPage";
import { AppShell } from "./components/layout/AppShell";
import { CatalogPage } from "./pages/CatalogPage";
import { MapPage } from "./pages/MapPage";
import { ZoneViewerPage } from "./pages/ZoneViewerPage";
import { useAuthStore } from "./store/auth-store";
import { useEffect } from "react";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  return token ? <>{children}</> : <Navigate to="/login" replace />;
}

export function App() {
  const checkSession = useAuthStore((s) => s.checkSession);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<ProtectedRoute><AppShell /></ProtectedRoute>}>
          <Route path="/" element={<CatalogPage />} />
          <Route path="map" element={<MapPage />} />
          <Route path="zones/:id" element={<ZoneViewerPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
