import { FormEvent, useEffect, useRef, useState } from "react";
import {
  Compass,
  FileBox,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Upload,
  X,
} from "lucide-react";
import type { ZoneDetail } from "@lidar-mapper/shared";
import { apiCreateZoneMultipart } from "../../lib/api";
import { useAuthStore } from "../../store/auth-store";

export interface UploadZoneModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (zone: ZoneDetail) => void;
}

const DEMO_OBJ_NAME = "room-demo.obj";

/**
 * Genera una malla OBJ de una habitación métrica 4m (X) × 2.5m (Y) × 3m (Z)
 * en sistema Y-up, con min=(0,0,0) y max=(4,2.5,3).
 * 8 vértices y 12 caras triangulares (6 quads).
 */
function createDemoRoomObj(): File {
  const obj = [
    "# LidarMapper demo room",
    "# Metric Y-up room: 4m (W) x 2.5m (H) x 3m (D)",
    "o room_demo_4x2.5x3",
    "v 0 0 0",
    "v 4 0 0",
    "v 4 2.5 0",
    "v 0 2.5 0",
    "v 0 0 3",
    "v 4 0 3",
    "v 4 2.5 3",
    "v 0 2.5 3",
    "# 12 triangular faces (outward winding)",
    "f 1 5 6",
    "f 1 6 2",
    "f 4 3 7",
    "f 4 7 8",
    "f 1 2 3",
    "f 1 3 4",
    "f 5 8 7",
    "f 5 7 6",
    "f 1 4 8",
    "f 1 8 5",
    "f 2 6 7",
    "f 2 7 3",
    "",
  ].join("\n");

  return new File([obj], DEMO_OBJ_NAME, { type: "model/obj" });
}

function parseOptionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function UploadZoneModal({ isOpen, onClose, onCreated }: UploadZoneModalProps) {
  const token = useAuthStore((s) => s.token);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [modelFile, setModelFile] = useState<File | null>(null);
  const [thumbnailFile, setThumbnailFile] = useState<File | null>(null);
  const [latitude, setLatitude] = useState("");
  const [longitude, setLongitude] = useState("");
  const [altitude, setAltitude] = useState("");
  const [headingDeg, setHeadingDeg] = useState("");

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [geoMessage, setGeoMessage] = useState<string | null>(null);

  const modelInputRef = useRef<HTMLInputElement>(null);
  const thumbnailInputRef = useRef<HTMLInputElement>(null);

  // Resetea el mensaje de error al abrir/cerrar.
  useEffect(() => {
    if (!isOpen) {
      setError(null);
      setGeoMessage(null);
      setIsSubmitting(false);
      setIsLocating(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function resetForm() {
    setName("");
    setDescription("");
    setModelFile(null);
    setThumbnailFile(null);
    setLatitude("");
    setLongitude("");
    setAltitude("");
    setHeadingDeg("");
    setError(null);
    setGeoMessage(null);
    if (modelInputRef.current) modelInputRef.current.value = "";
    if (thumbnailInputRef.current) thumbnailInputRef.current.value = "";
  }

  function handleClose() {
    if (isSubmitting) return;
    resetForm();
    onClose();
  }

  function handleUseDemoModel() {
    const demo = createDemoRoomObj();
    setModelFile(demo);
    if (modelInputRef.current) modelInputRef.current.value = "";
    setGeoMessage(null);
    setError(null);
  }

  function handleUseBrowserGps() {
    if (!("geolocation" in navigator)) {
      setGeoMessage("La geolocalización no está disponible en este navegador.");
      return;
    }
    setIsLocating(true);
    setGeoMessage(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setLatitude(position.coords.latitude.toFixed(7));
        setLongitude(position.coords.longitude.toFixed(7));
        if (typeof position.coords.altitude === "number" && Number.isFinite(position.coords.altitude)) {
          setAltitude(position.coords.altitude.toFixed(2));
        }
        // El navegador no aporta rumbo de brújula fiable; se conserva headingDeg manual.
        setGeoMessage("Coordenadas GPS obtenidas del navegador.");
        setIsLocating(false);
      },
      (geoError) => {
        setGeoMessage(`No se pudo obtener la ubicación: ${geoError.message}`);
        setIsLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 },
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("El nombre de la zona es obligatorio.");
      return;
    }
    if (!modelFile) {
      setError("Selecciona un fichero 3D (.glb o .obj) o usa la malla de demostración.");
      return;
    }
    if (!token) {
      setError("Sesión no válida. Inicia sesión de nuevo.");
      return;
    }

    const lat = parseOptionalNumber(latitude);
    const lon = parseOptionalNumber(longitude);
    const alt = parseOptionalNumber(altitude);
    const heading = parseOptionalNumber(headingDeg);

    // Validación ligera de pares GPS: si se informa uno, exigir el otro.
    if ((lat === undefined) !== (lon === undefined)) {
      setError("Latitud y longitud deben indicarse juntas.");
      return;
    }
    if (heading !== undefined && (heading < 0 || heading > 360)) {
      setError("El rumbo (headingDeg) debe estar entre 0 y 360.");
      return;
    }

    setIsSubmitting(true);
    try {
      const created = await apiCreateZoneMultipart(token, {
        metadata: {
          name: trimmedName,
          description: description.trim(),
          latitude: lat,
          longitude: lon,
          altitude: alt,
          headingDeg: heading,
        },
        modelFile,
        thumbnailFile: thumbnailFile ?? undefined,
      });

      resetForm();
      onCreated(created);
      onClose();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Error desconocido al crear la zona.";
      setError(message);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 px-4 py-6 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-zone-title"
      onMouseDown={(e) => {
        // Cierra al pulsar el fondo (no el contenido).
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl shadow-black/40">
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 px-5 py-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-400/80">
              Catálogo 3D
            </p>
            <h2 id="upload-zone-title" className="mt-1 text-lg font-semibold text-slate-100">
              Nueva zona / malla 3D
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Sube una malla <span className="text-slate-300">.glb</span> o{" "}
              <span className="text-slate-300">.obj</span> en metros (Y-up) o usa la sala de demostración.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="rounded-md p-2 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-50"
            aria-label="Cerrar modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="max-h-[calc(100vh-10rem)] overflow-y-auto px-5 py-5">
          <div className="grid gap-5">
            {/* Nombre y descripción */}
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="zone-name" className="mb-1.5 block text-sm font-medium text-slate-200">
                  Nombre <span className="text-rose-400">*</span>
                </label>
                <input
                  id="zone-name"
                  name="name"
                  type="text"
                  required
                  maxLength={160}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ej. Sala principal — Planta baja"
                  disabled={isSubmitting}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="zone-description" className="mb-1.5 block text-sm font-medium text-slate-200">
                  Descripción
                </label>
                <textarea
                  id="zone-description"
                  name="description"
                  rows={3}
                  maxLength={4000}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Notas sobre la zona, condiciones de captura, etc."
                  disabled={isSubmitting}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                />
              </div>
            </div>

            {/* Modelo 3D */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 text-sm font-medium text-slate-200">
                    <FileBox className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                    Malla 3D <span className="text-rose-400">*</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Formatos aceptados: <span className="font-mono text-slate-300">.glb</span>,{" "}
                    <span className="font-mono text-slate-300">.obj</span>. Escala métrica (1u = 1m).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleUseDemoModel}
                  disabled={isSubmitting}
                  className="inline-flex items-center gap-2 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-500/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
                >
                  <FileBox className="h-3.5 w-3.5" aria-hidden="true" />
                  Usar malla OBJ de demostración (Sala 4×2.5×3m)
                </button>
              </div>

              <div className="mt-3">
                <input
                  ref={modelInputRef}
                  id="zone-model"
                  name="model"
                  type="file"
                  accept=".glb,.obj,model/gltf-binary,model/obj"
                  disabled={isSubmitting}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setModelFile(file);
                  }}
                  className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border file:border-slate-700 file:bg-slate-800 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-200 hover:file:bg-slate-700"
                />
                {modelFile && (
                  <p className="mt-2 text-xs text-slate-400">
                    Seleccionado: <span className="font-medium text-slate-200">{modelFile.name}</span>{" "}
                    <span className="text-slate-500">({(modelFile.size / 1024).toFixed(1)} KB)</span>
                  </p>
                )}
              </div>
            </div>

            {/* Miniatura */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <p className="flex items-center gap-2 text-sm font-medium text-slate-200">
                <ImageIcon className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                Miniatura <span className="font-normal text-slate-500">(opcional)</span>
              </p>
              <p className="mt-1 text-xs text-slate-400">
                PNG, JPEG o WebP. Se mostrará en el catálogo de zonas.
              </p>
              <div className="mt-3">
                <input
                  ref={thumbnailInputRef}
                  id="zone-thumbnail"
                  name="thumbnail"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={isSubmitting}
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    setThumbnailFile(file);
                  }}
                  className="block w-full text-sm text-slate-300 file:mr-3 file:rounded-md file:border file:border-slate-700 file:bg-slate-800 file:px-3 file:py-2 file:text-sm file:font-medium file:text-slate-200 hover:file:bg-slate-700"
                />
                {thumbnailFile && (
                  <p className="mt-2 text-xs text-slate-400">
                    Seleccionado: <span className="font-medium text-slate-200">{thumbnailFile.name}</span>
                  </p>
                )}
              </div>
            </div>

            {/* GPS opcional */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/40 p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="flex items-center gap-2 text-sm font-medium text-slate-200">
                    <MapPin className="h-4 w-4 text-cyan-400" aria-hidden="true" />
                    Georreferenciación GPS <span className="font-normal text-slate-500">(opcional)</span>
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Coordenadas WGS84 y rumbo norte (0° = Norte, sentido horario). Compatible con el mapa 2D.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleUseBrowserGps}
                  disabled={isSubmitting || isLocating}
                  className="inline-flex items-center gap-2 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
                >
                  {isLocating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  Usar GPS del navegador
                </button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="zone-lat" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Latitud
                  </label>
                  <input
                    id="zone-lat"
                    name="latitude"
                    type="number"
                    step="any"
                    min={-90}
                    max={90}
                    value={latitude}
                    onChange={(e) => setLatitude(e.target.value)}
                    placeholder="39.5696000"
                    disabled={isSubmitting}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label htmlFor="zone-lon" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Longitud
                  </label>
                  <input
                    id="zone-lon"
                    name="longitude"
                    type="number"
                    step="any"
                    min={-180}
                    max={180}
                    value={longitude}
                    onChange={(e) => setLongitude(e.target.value)}
                    placeholder="2.6502000"
                    disabled={isSubmitting}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label htmlFor="zone-alt" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Altitud (m)
                  </label>
                  <input
                    id="zone-alt"
                    name="altitude"
                    type="number"
                    step="any"
                    value={altitude}
                    onChange={(e) => setAltitude(e.target.value)}
                    placeholder="12.0"
                    disabled={isSubmitting}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label htmlFor="zone-heading" className="mb-1.5 block text-xs font-medium text-slate-300">
                    Rumbo norte (°)
                  </label>
                  <input
                    id="zone-heading"
                    name="headingDeg"
                    type="number"
                    step="any"
                    min={0}
                    max={360}
                    value={headingDeg}
                    onChange={(e) => setHeadingDeg(e.target.value)}
                    placeholder="0 = Norte"
                    disabled={isSubmitting}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950/70 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none transition focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20 disabled:opacity-60"
                  />
                </div>
              </div>

              {geoMessage && (
                <p className="mt-3 text-xs text-slate-400" role="status">
                  {geoMessage}
                </p>
              )}
            </div>

            {error && (
              <div
                className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200"
                role="alert"
              >
                {error}
              </div>
            )}
          </div>

          <div className="mt-6 flex flex-col-reverse gap-3 border-t border-slate-800 pt-4 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-transparent px-4 py-2.5 text-sm font-medium text-slate-200 transition hover:bg-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-500 disabled:opacity-60"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  Subiendo zona...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  Crear zona
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
