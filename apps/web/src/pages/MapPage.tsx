import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  Box,
  Calendar,
  Compass,
  Crosshair,
  ExternalLink,
  LocateFixed,
  MapPin,
  Navigation,
  Radar,
  RefreshCw,
} from "lucide-react";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { ZoneSummary } from "@lidar-mapper/shared";
import { apiListZones, resolveAuthenticatedMediaUrl } from "../lib/api";
import { useAuthStore } from "../store/auth-store";

const OSM_RASTER_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [
    {
      id: "osm",
      type: "raster",
      source: "osm",
    },
  ],
};

const DEFAULT_CENTER: [number, number] = [2.1734, 41.3851]; // Barcelona (lon, lat) como fallback razonable
const DEFAULT_ZOOM = 5;
const FOCUS_ZOOM = 17;

function hasGpsCoordinates(
  zone: ZoneSummary,
): zone is ZoneSummary & { latitude: number; longitude: number } {
  return zone.latitude != null && zone.longitude != null;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatCoords(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

function createMarkerElement(zone: ZoneSummary, selected: boolean): HTMLDivElement {
  const heading = zone.headingDeg ?? 0;
  const wrapper = document.createElement("div");
  wrapper.className = "lidar-map-marker";
  wrapper.style.width = "44px";
  wrapper.style.height = "44px";
  wrapper.style.cursor = "pointer";
  wrapper.style.transformOrigin = "center center";

  const ringColor = selected ? "#22d3ee" : "#0ea5e9";
  const fillColor = selected ? "rgba(34,211,238,0.22)" : "rgba(15,23,42,0.88)";
  const arrowColor = selected ? "#67e8f9" : "#7dd3fc";
  const strokeColor = selected ? "#67e8f9" : "#38bdf8";
  const scale = selected ? 1.15 : 1;
  const shadow = selected
    ? "drop-shadow(0 0 10px rgba(34,211,238,0.55))"
    : "drop-shadow(0 2px 6px rgba(0,0,0,0.55))";

  wrapper.innerHTML = `
    <div style="width:44px;height:44px;transform:scale(${scale});filter:${shadow};transition:transform 120ms ease;">
      <svg width="44" height="44" viewBox="0 0 44 44" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
        <circle cx="22" cy="22" r="13" fill="${fillColor}" stroke="${ringColor}" stroke-width="2"/>
        <circle cx="22" cy="22" r="3" fill="${arrowColor}"/>
        <g transform="rotate(${heading} 22 22)">
          <path d="M22 6 L27 18 L22 15 L17 18 Z" fill="${arrowColor}" stroke="${strokeColor}" stroke-width="1" stroke-linejoin="round"/>
          <line x1="22" y1="15" x2="22" y2="28" stroke="${arrowColor}" stroke-width="1.5" stroke-linecap="round" opacity="0.9"/>
        </g>
      </svg>
    </div>
  `;

  wrapper.title = zone.name;
  wrapper.setAttribute("aria-label", `Zona ${zone.name}`);
  return wrapper;
}

export function MapPage() {
  const token = useAuthStore((s) => s.token);
  const [searchParams, setSearchParams] = useSearchParams();

  const [zones, setZones] = useState<ZoneSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(
    () => searchParams.get("focus"),
  );
  const [mapReady, setMapReady] = useState(false);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const hasAppliedFocusRef = useRef(false);

  const gpsZones = useMemo(() => zones.filter(hasGpsCoordinates), [zones]);

  const selectedZone = useMemo(
    () => gpsZones.find((z) => z.id === selectedZoneId) ?? null,
    [gpsZones, selectedZoneId],
  );

  const loadZones = useCallback(async () => {
    if (!token) {
      setZones([]);
      setIsLoading(false);
      setError("Sesión no válida. Inicia sesión de nuevo.");
      return;
    }

    setIsLoading(true);
    setError(null);
    try {
      const data = await apiListZones(token);
      setZones(data);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "No se pudieron cargar las zonas.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadZones();
  }, [loadZones]);

  // Inicializa el mapa una sola vez.
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: OSM_RASTER_STYLE,
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
    });

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
    map.addControl(
      new maplibregl.ScaleControl({ maxWidth: 120, unit: "metric" }),
      "bottom-left",
    );

    map.on("load", () => {
      setMapReady(true);
    });

    mapRef.current = map;

    return () => {
      markersRef.current.forEach((marker) => marker.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
      setMapReady(false);
    };
  }, []);

  const selectZone = useCallback(
    (zoneId: string, options?: { fly?: boolean; updateUrl?: boolean }) => {
      setSelectedZoneId(zoneId);

      if (options?.updateUrl !== false) {
        const next = new URLSearchParams(searchParams);
        next.set("focus", zoneId);
        setSearchParams(next, { replace: true });
      }

      if (options?.fly !== false) {
        const map = mapRef.current;
        const zone = gpsZones.find((z) => z.id === zoneId);
        if (map && zone) {
          map.flyTo({
            center: [zone.longitude, zone.latitude],
            zoom: FOCUS_ZOOM,
            essential: true,
            duration: 900,
          });
        }
      }
    },
    [gpsZones, searchParams, setSearchParams],
  );

  // Sincroniza marcadores HTML con las zonas GPS y la selección.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;

    markersRef.current.forEach((marker) => marker.remove());
    markersRef.current = [];

    gpsZones.forEach((zone) => {
      const element = createMarkerElement(zone, zone.id === selectedZoneId);
      element.addEventListener("click", () => {
        selectZone(zone.id, { fly: true, updateUrl: true });
      });
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectZone(zone.id, { fly: true, updateUrl: true });
        }
      });
      element.tabIndex = 0;
      element.style.outline = "none";

      const marker = new maplibregl.Marker({ element, anchor: "center" })
        .setLngLat([zone.longitude, zone.latitude])
        .addTo(map);

      markersRef.current.push(marker);
    });
  }, [gpsZones, mapReady, selectedZoneId, selectZone]);

  // Aplica el foco inicial (?focus=) o encuadra las zonas disponibles.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || isLoading || hasAppliedFocusRef.current) return;

    const focusId = searchParams.get("focus");
    if (focusId) {
      const focusZone = gpsZones.find((z) => z.id === focusId);
      if (focusZone) {
        setSelectedZoneId(focusId);
        map.jumpTo({
          center: [focusZone.longitude, focusZone.latitude],
          zoom: FOCUS_ZOOM,
        });
        hasAppliedFocusRef.current = true;
        return;
      }
    }

    if (gpsZones.length > 0) {
      if (gpsZones.length === 1) {
        const only = gpsZones[0];
        map.jumpTo({ center: [only.longitude, only.latitude], zoom: 15 });
      } else {
        const bounds = new maplibregl.LngLatBounds();
        gpsZones.forEach((zone) => {
          bounds.extend([zone.longitude, zone.latitude]);
        });
        map.fitBounds(bounds, { padding: 70, maxZoom: 16, duration: 0 });
      }
    }

    hasAppliedFocusRef.current = true;
  }, [gpsZones, isLoading, mapReady, searchParams]);

  const handleFocusSelected = useCallback(() => {
    if (!selectedZone || !mapRef.current) return;
    mapRef.current.flyTo({
      center: [selectedZone.longitude, selectedZone.latitude],
      zoom: FOCUS_ZOOM,
      essential: true,
      duration: 900,
    });
  }, [selectedZone]);

  const handleFitAll = useCallback(() => {
    const map = mapRef.current;
    if (!map || gpsZones.length === 0) return;

    if (gpsZones.length === 1) {
      const only = gpsZones[0];
      map.flyTo({ center: [only.longitude, only.latitude], zoom: 15, duration: 800 });
      return;
    }

    const bounds = new maplibregl.LngLatBounds();
    gpsZones.forEach((zone) => bounds.extend([zone.longitude, zone.latitude]));
    map.fitBounds(bounds, { padding: 70, maxZoom: 16, duration: 800 });
  }, [gpsZones]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-400/80">
            Georreferenciación
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
            Mapa GPS 2D
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400">
            Ubicación real de las zonas escaneadas. El rumbo se muestra como una flecha
            orientada según <span className="text-slate-300">headingDeg</span> (0° = Norte, sentido horario).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleFitAll}
            disabled={gpsZones.length === 0}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
          >
            <LocateFixed className="h-4 w-4" aria-hidden="true" />
            Ver todas
          </button>
          <button
            type="button"
            onClick={() => void loadZones()}
            disabled={isLoading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
            Actualizar
          </button>
        </div>
      </div>

      {error && (
        <div
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          role="alert"
        >
          <p className="font-medium">No se pudo cargar el mapa de zonas</p>
          <p className="mt-1 text-rose-200/90">{error}</p>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <aside className="flex min-h-[320px] flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
          <div className="border-b border-slate-800 px-4 py-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-100">Zonas georreferenciadas</h2>
                <p className="mt-1 text-xs text-slate-400">
                  {gpsZones.length} {gpsZones.length === 1 ? "zona con GPS" : "zonas con GPS"}
                </p>
              </div>
              <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/20 bg-cyan-500/10 text-cyan-400">
                <Navigation className="h-4 w-4" aria-hidden="true" />
              </div>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-3">
            {isLoading ? (
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, index) => (
                  <div
                    key={index}
                    className="rounded-xl border border-slate-800 bg-slate-950/40 p-3"
                  >
                    <div className="h-4 w-2/3 animate-pulse rounded bg-slate-800" />
                    <div className="mt-2 h-3 w-full animate-pulse rounded bg-slate-800/80" />
                    <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-800/80" />
                  </div>
                ))}
              </div>
            ) : gpsZones.length === 0 ? (
              <div className="flex h-full min-h-[220px] flex-col items-center justify-center px-4 py-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700 bg-slate-800/70 text-slate-400">
                  <MapPin className="h-6 w-6" aria-hidden="true" />
                </div>
                <p className="mt-4 text-sm font-medium text-slate-200">Sin zonas con GPS</p>
                <p className="mt-2 text-xs leading-relaxed text-slate-400">
                  Añade latitud y longitud al crear una zona para verla en el mapa y orientarla con su rumbo norte.
                </p>
              </div>
            ) : (
              <ul className="space-y-2">
                {gpsZones.map((zone) => {
                  const isSelected = zone.id === selectedZoneId;
                  return (
                    <li key={zone.id}>
                      <button
                        type="button"
                        onClick={() => selectZone(zone.id, { fly: true, updateUrl: true })}
                        className={`w-full rounded-xl border px-3 py-3 text-left transition focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 ${
                          isSelected
                            ? "border-cyan-500/40 bg-cyan-500/10 shadow-[inset_0_0_0_1px_rgba(34,211,238,0.15)]"
                            : "border-slate-800 bg-slate-950/40 hover:border-slate-700 hover:bg-slate-900"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className={`truncate text-sm font-semibold ${isSelected ? "text-cyan-100" : "text-slate-100"}`}>
                              {zone.name}
                            </p>
                            <p className="mt-1 truncate text-[11px] text-slate-400">
                              {formatCoords(zone.latitude, zone.longitude)}
                            </p>
                          </div>
                          <span
                            className={`mt-0.5 inline-flex flex-none items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              isSelected
                                ? "bg-cyan-500/15 text-cyan-300"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            <Compass className="h-3 w-3" aria-hidden="true" />
                            {(zone.headingDeg ?? 0).toFixed(0)}°
                          </span>
                        </div>
                        {zone.description?.trim() && (
                          <p className="mt-2 line-clamp-2 text-xs text-slate-500">
                            {zone.description}
                          </p>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>

        <div className="space-y-4">
          <div className="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/50">
            <div
              ref={mapContainerRef}
              className="h-[420px] w-full bg-slate-950 sm:h-[560px] xl:h-[640px]"
              aria-label="Mapa de zonas georreferenciadas"
              role="region"
            />

            {!mapReady && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/40">
                <div className="rounded-xl border border-slate-800 bg-slate-900/90 px-4 py-3 text-sm text-slate-300 shadow-lg">
                  Cargando mapa...
                </div>
              </div>
            )}

            <div className="pointer-events-none absolute left-4 top-4 rounded-lg border border-slate-800/90 bg-slate-950/85 px-3 py-2 text-[11px] text-slate-300 shadow-lg backdrop-blur">
              <p className="font-medium text-slate-200">Convención de rumbo</p>
              <p className="mt-0.5 text-slate-400">0° = Norte · 90° = Este · sentido horario</p>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-4">
            {selectedZone ? (
              <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-xs font-semibold uppercase tracking-[0.18em] text-cyan-400/80">
                      Zona seleccionada
                    </p>
                    {selectedZone.primaryAsset?.format && (
                      <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                        {selectedZone.primaryAsset.format}
                      </span>
                    )}
                  </div>
                  <h2 className="mt-2 text-xl font-semibold text-slate-50">{selectedZone.name}</h2>
                  <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400">
                    {selectedZone.description?.trim() || "Sin descripción."}
                  </p>

                  <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-3">
                      <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        <MapPin className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                        Coordenadas
                      </p>
                      <p className="mt-2 text-sm text-slate-200">
                        {formatCoords(selectedZone.latitude, selectedZone.longitude)}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-3">
                      <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        <Compass className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                        Rumbo norte
                      </p>
                      <p className="mt-2 text-sm text-slate-200">
                        {selectedZone.headingDeg != null
                          ? `${selectedZone.headingDeg.toFixed(1)}°`
                          : "No definido (0° por defecto)"}
                      </p>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-3">
                      <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        <Calendar className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                        Captura
                      </p>
                      <p className="mt-2 text-sm text-slate-200">{formatDate(selectedZone.capturedAt)}</p>
                    </div>
                    <div className="rounded-xl border border-slate-800 bg-slate-950/40 px-3 py-3">
                      <p className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
                        <Radar className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                        Actividad
                      </p>
                      <p className="mt-2 text-sm text-slate-200">
                        {selectedZone.measurementCount} mediciones · {selectedZone.annotationCount} anotaciones
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex w-full flex-col gap-3 lg:w-56">
                  {selectedZone.primaryAsset?.thumbnailUrl && token && (
                    <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
                      <img
                        src={resolveAuthenticatedMediaUrl(selectedZone.primaryAsset.thumbnailUrl, token)}
                        alt={`Miniatura de ${selectedZone.name}`}
                        className="h-28 w-full object-cover"
                        loading="lazy"
                      />
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={handleFocusSelected}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                  >
                    <Crosshair className="h-4 w-4" aria-hidden="true" />
                    Centrar en mapa
                  </button>
                  <Link
                    to={`/zones/${selectedZone.id}`}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                  >
                    <Box className="h-4 w-4" aria-hidden="true" />
                    Abrir en Visor 3D
                  </Link>
                  <a
                    href={`https://www.openstreetmap.org/?mlat=${selectedZone.latitude}&mlon=${selectedZone.longitude}#map=19/${selectedZone.latitude}/${selectedZone.longitude}`}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-800 bg-transparent px-4 py-2 text-xs font-medium text-slate-400 transition hover:border-slate-700 hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500"
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    Ver en OpenStreetMap
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-slate-700 bg-slate-800/70 text-slate-400">
                  <MapPin className="h-6 w-6" aria-hidden="true" />
                </div>
                <p className="text-sm font-medium text-slate-200">Selecciona una zona</p>
                <p className="max-w-md text-xs leading-relaxed text-slate-400">
                  Elige una zona en la lista o pulsa un marcador del mapa para ver sus coordenadas, rumbo y abrirla en el visor 3D.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
