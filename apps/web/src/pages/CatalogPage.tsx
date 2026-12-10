import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  Box,
  Calendar,
  Compass,
  MapPin,
  Plus,
  RefreshCw,
  Ruler,
  Search,
  Trash2,
  Triangle,
  Upload,
} from "lucide-react";
import type { ZoneDetail, ZoneSummary } from "@lidar-mapper/shared";
import { UploadZoneModal } from "../components/zones/UploadZoneModal";
import { apiDeleteZone, apiListZones, resolveAuthenticatedMediaUrl } from "../lib/api";
import { useAuthStore } from "../store/auth-store";

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(date);
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("es-ES").format(value);
}

function formatDimensions(zone: ZoneSummary): string | null {
  const size = zone.primaryAsset?.boundingBox?.size;
  if (!size) return null;
  return `${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} m`;
}

function getCaptureSourceLabel(source: ZoneSummary["captureSource"] | undefined): string {
  switch (source) {
    case "LIDAR_IOS":
      return "LiDAR iOS";
    case "RGB_VIO_IOS":
      return "Baja Luz IA";
    case "WEB_UPLOAD":
      return "Web";
    default:
      return "Web";
  }
}

function getCaptureSourceBadgeClass(source: ZoneSummary["captureSource"] | undefined): string {
  switch (source) {
    case "LIDAR_IOS":
      return "border-cyan-500/25 bg-slate-950/70 text-cyan-200/90";
    case "RGB_VIO_IOS":
      return "border-violet-500/25 bg-slate-950/70 text-violet-200/90";
    case "WEB_UPLOAD":
    default:
      return "border-slate-600/40 bg-slate-950/70 text-slate-300/90";
  }
}

function getZoneLocationLabel(zone: ZoneSummary): string | null {
  if (zone.latitude == null || zone.longitude == null) return null;
  return `${zone.latitude.toFixed(5)}, ${zone.longitude.toFixed(5)}`;
}

function ZoneCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60">
      <div className="aspect-[4/3] animate-pulse bg-slate-800/80" />
      <div className="space-y-3 p-4">
        <div className="h-4 w-2/3 animate-pulse rounded bg-slate-800" />
        <div className="h-3 w-full animate-pulse rounded bg-slate-800/80" />
        <div className="h-3 w-4/5 animate-pulse rounded bg-slate-800/80" />
        <div className="flex gap-2 pt-1">
          <div className="h-6 w-16 animate-pulse rounded-full bg-slate-800" />
          <div className="h-6 w-20 animate-pulse rounded-full bg-slate-800" />
        </div>
        <div className="h-9 w-full animate-pulse rounded-lg bg-slate-800" />
      </div>
    </div>
  );
}

export function CatalogPage() {
  const token = useAuthStore((s) => s.token);

  const [zones, setZones] = useState<ZoneSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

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

  const filteredZones = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return zones;
    return zones.filter((zone) => {
      const haystack = `${zone.name} ${zone.description}`.toLowerCase();
      return haystack.includes(query);
    });
  }, [zones, search]);

  const handleCreated = useCallback((created: ZoneDetail) => {
    // ZoneDetail extiende ZoneSummary; lo insertamos al inicio para feedback inmediato.
    setZones((prev) => {
      const without = prev.filter((z) => z.id !== created.id);
      return [created, ...without];
    });
  }, []);

  const handleDelete = useCallback(
    async (zone: ZoneSummary) => {
      if (!token) return;
      const confirmed = window.confirm(
        `¿Eliminar la zona "${zone.name}"? Esta acción eliminará también sus activos, mediciones y anotaciones.`,
      );
      if (!confirmed) return;

      setDeletingId(zone.id);
      setError(null);
      try {
        await apiDeleteZone(token, zone.id);
        setZones((prev) => prev.filter((z) => z.id !== zone.id));
      } catch (err) {
        const message =
          err instanceof Error ? err.message : "No se pudo eliminar la zona.";
        setError(message);
      } finally {
        setDeletingId(null);
      }
    },
    [token],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-400/80">
            Inventario de mallas
          </p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-50 sm:text-3xl">
            Catálogo 3D
          </h1>
          <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-400">
            Explora las zonas escaneadas en LiDAR. Cada malla mantiene escala métrica real
            (<span className="text-slate-300">1u = 1m</span>, eje vertical{" "}
            <span className="text-slate-300">Y-up</span>) para mediciones fiables en el visor.
          </p>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            onClick={() => void loadZones()}
            disabled={isLoading}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
            title="Recargar catálogo"
          >
            <RefreshCw className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} aria-hidden="true" />
            Actualizar
          </button>
          <button
            type="button"
            onClick={() => setIsUploadOpen(true)}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Nueva zona / Subir modelo
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-4 rounded-2xl border border-slate-800 bg-slate-900/40 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:max-w-md">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Buscar por nombre o descripción..."
            className="w-full rounded-lg border border-slate-700 bg-slate-950/70 py-2.5 pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
            aria-label="Buscar zonas"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Box className="h-4 w-4 text-cyan-400" aria-hidden="true" />
          <span>
            {filteredZones.length} {filteredZones.length === 1 ? "zona" : "zonas"}
            {search.trim() ? ` de ${zones.length}` : ""}
          </span>
        </div>
      </div>

      {error && (
        <div
          className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200"
          role="alert"
        >
          <p className="font-medium">No se pudo completar la operación</p>
          <p className="mt-1 text-rose-200/90">{error}</p>
        </div>
      )}

      {isLoading ? (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {Array.from({ length: 8 }).map((_, index) => (
            <ZoneCardSkeleton key={index} />
          ))}
        </div>
      ) : zones.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/30 px-6 py-14 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-cyan-500/20 bg-cyan-500/10 text-cyan-400">
            <Upload className="h-7 w-7" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-slate-100">No hay zonas todavía</h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">
            Sube tu primera malla 3D (GLB u OBJ) para empezar a medir, anotar y localizar zonas en el mapa.
          </p>
          <button
            type="button"
            onClick={() => setIsUploadOpen(true)}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Subir primera zona
          </button>
        </div>
      ) : filteredZones.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/30 px-6 py-12 text-center">
          <Search className="mx-auto h-8 w-8 text-slate-600" aria-hidden="true" />
          <h2 className="mt-4 text-base font-semibold text-slate-100">Sin resultados</h2>
          <p className="mt-2 text-sm text-slate-400">
            No hay zonas que coincidan con “{search.trim()}”.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {filteredZones.map((zone) => {
            const thumbnailUrl = zone.primaryAsset?.thumbnailUrl
              ? resolveAuthenticatedMediaUrl(zone.primaryAsset.thumbnailUrl, token)
              : null;
            const dims = formatDimensions(zone);
            const hasGps = zone.latitude != null && zone.longitude != null;
            const locationLabel = getZoneLocationLabel(zone);
            const isDeleting = deletingId === zone.id;
            const captureSourceLabel = getCaptureSourceLabel(zone.captureSource);
            const captureSourceBadgeClass = getCaptureSourceBadgeClass(zone.captureSource);
            const latestJob = zone.latestReconstructionJob;
            const isJobActive = latestJob?.status === "QUEUED" || latestJob?.status === "PROCESSING";
            const isJobFailed = latestJob?.status === "FAILED";

            return (
              <article
                key={zone.id}
                className="group flex flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60 shadow-lg shadow-black/10 transition hover:border-slate-700 hover:bg-slate-900/80"
              >
                <div className="relative aspect-[4/3] overflow-hidden border-b border-slate-800 bg-slate-950">
                  {thumbnailUrl ? (
                    <img
                      src={thumbnailUrl}
                      alt={`Miniatura de ${zone.name}`}
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
                      loading="lazy"
                    />
                  ) : (
                    <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-[radial-gradient(circle_at_top,_rgba(34,211,238,0.14),_transparent_55%),linear-gradient(180deg,_rgba(15,23,42,0.2),_rgba(2,6,23,0.9))]">
                      <div className="rounded-2xl border border-slate-700/80 bg-slate-900/70 p-4 text-cyan-400/90 shadow-inner">
                        <Box className="h-10 w-10" aria-hidden="true" />
                      </div>
                      <div className="text-center">
                        <p className="text-xs font-medium uppercase tracking-[0.18em] text-slate-400">
                          Malla 3D
                        </p>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {zone.primaryAsset?.format ?? "Sin activo"}
                        </p>
                      </div>
                    </div>
                  )}

                  <div className="absolute left-3 top-3 flex flex-wrap gap-2">
                    {zone.primaryAsset?.format && (
                      <span className="inline-flex items-center rounded-full border border-cyan-500/30 bg-slate-950/75 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-cyan-300 backdrop-blur">
                        {zone.primaryAsset.format}
                      </span>
                    )}
                    {hasGps && (
                      <Link
                        to={`/map?focus=${encodeURIComponent(zone.id)}`}
                        className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-slate-950/75 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-emerald-300 backdrop-blur transition hover:bg-emerald-500/10"
                        title={locationLabel ?? "Ver en mapa"}
                      >
                        <MapPin className="h-3 w-3" aria-hidden="true" />
                        GPS
                      </Link>
                    )}
                  </div>

                  <div className="absolute right-3 top-3">
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium tracking-wide backdrop-blur ${captureSourceBadgeClass}`}
                      title={`Origen de captura: ${captureSourceLabel}`}
                    >
                      {captureSourceLabel}
                    </span>
                  </div>
                </div>

                <div className="flex flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="truncate text-base font-semibold text-slate-100" title={zone.name}>
                        {zone.name}
                      </h2>
                      <p className="mt-1 line-clamp-2 min-h-[2.5rem] text-sm leading-relaxed text-slate-400">
                        {zone.description?.trim() || "Sin descripción."}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-2 text-[11px] text-slate-400">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Calendar className="h-3.5 w-3.5 flex-none text-slate-500" aria-hidden="true" />
                      <span className="truncate" title={`Capturada: ${zone.capturedAt}`}>
                        {formatDate(zone.capturedAt)}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Compass className="h-3.5 w-3.5 flex-none text-slate-500" aria-hidden="true" />
                      <span className="truncate">
                        {zone.headingDeg != null ? `Rumbo ${zone.headingDeg.toFixed(0)}°` : "Sin rumbo"}
                      </span>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-2">
                    {dims && (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300">
                        <Ruler className="h-3 w-3 text-cyan-400" aria-hidden="true" />
                        {dims}
                      </span>
                    )}
                    {zone.primaryAsset && (
                      <>
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300">
                          <Box className="h-3 w-3 text-slate-400" aria-hidden="true" />
                          {formatCount(zone.primaryAsset.vertexCount)} vértices
                        </span>
                        <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-950/60 px-2 py-1 text-[11px] text-slate-300">
                          <Triangle className="h-3 w-3 text-slate-400" aria-hidden="true" />
                          {formatCount(zone.primaryAsset.triangleCount)} triángulos
                        </span>
                      </>
                    )}
                    {zone.detectedInstanceCount > 0 && (
                      <span className="inline-flex items-center gap-1.5 rounded-md border border-violet-500/25 bg-violet-500/10 px-2 py-1 text-[11px] font-medium text-violet-200">
                        <span className="h-1.5 w-1.5 rounded-full bg-violet-400" aria-hidden="true" />
                        {zone.detectedInstanceCount} instancias IA
                      </span>
                    )}
                  </div>

                  {(isJobActive || isJobFailed) && latestJob && (
                    <div
                      className={`mt-3 rounded-lg border px-3 py-2 text-[11px] ${
                        isJobFailed
                          ? "border-rose-500/25 bg-rose-500/10 text-rose-200"
                          : "border-amber-500/25 bg-amber-500/10 text-amber-100"
                      }`}
                      role="status"
                      aria-live="polite"
                    >
                      {isJobFailed ? (
                        <div className="flex items-center gap-2">
                          <span className="h-1.5 w-1.5 flex-none rounded-full bg-rose-400" aria-hidden="true" />
                          <span className="font-medium">Error en reconstrucción IA</span>
                          <span className="truncate text-rose-200/80">
                            {latestJob.errorMessage ? `· ${latestJob.errorMessage}` : "· Revisa el estado en el visor"}
                          </span>
                        </div>
                      ) : (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-3">
                            <span className="inline-flex items-center gap-2 font-medium">
                              <RefreshCw className="h-3 w-3 animate-spin text-amber-300" aria-hidden="true" />
                              IA {latestJob.progressPct}% · {latestJob.stage}
                            </span>
                            <span className="text-amber-200/80">{latestJob.status === "QUEUED" ? "En cola" : "Procesando"}</span>
                          </div>
                          <div className="h-1.5 overflow-hidden rounded-full bg-slate-950/60">
                            <div
                              className="h-full rounded-full bg-amber-400 transition-all"
                              style={{ width: `${Math.max(0, Math.min(100, latestJob.progressPct))}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="mt-4 flex items-center gap-3 border-t border-slate-800/80 pt-3 text-[11px] text-slate-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Ruler className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-300">{zone.measurementCount}</span> mediciones
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                      <span className="font-medium text-slate-300">{zone.annotationCount}</span> anotaciones
                    </span>
                  </div>

                  <div className="mt-4 flex items-center gap-2">
                    <Link
                      to={`/zones/${zone.id}`}
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-cyan-500 px-3 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                    >
                      <Box className="h-4 w-4" aria-hidden="true" />
                      Abrir Visor 3D
                    </Link>
                    <button
                      type="button"
                      onClick={() => void handleDelete(zone)}
                      disabled={isDeleting}
                      className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-slate-300 transition hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-60"
                      title={`Eliminar ${zone.name}`}
                      aria-label={`Eliminar ${zone.name}`}
                    >
                      <Trash2 className={`h-4 w-4 ${isDeleting ? "animate-pulse" : ""}`} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <UploadZoneModal
        isOpen={isUploadOpen}
        onClose={() => setIsUploadOpen(false)}
        onCreated={handleCreated}
      />
    </div>
  );
}
