import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Canvas } from "@react-three/fiber";
import { Grid, OrbitControls } from "@react-three/drei";
import {
  AlertCircle,
  Box,
  Camera,
  ChevronLeft,
  Compass,
  ImagePlus,
  Loader2,
  MapPin,
  MousePointer2,
  Move3D,
  Ruler,
  Shapes,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  computePolygonAreaSqMeters,
  computePolylineDistanceMeters,
  type AnnotationCategory,
  type CreateAnnotation,
  type CreateMeasurement,
  type Vec3,
  type ZoneDetail,
  type ZoneDetectedInstance,
} from "@lidar-mapper/shared";
import { FirstPersonRig } from "../components/viewer/FirstPersonRig";
import { ZoneModelMesh, type ShadingMode } from "../components/viewer/ZoneModelMesh";
import { SceneOverlays3D } from "../components/viewer/SceneOverlays3D";
import {
  apiCreateAnnotation,
  apiCreateMeasurement,
  apiDeleteAnnotation,
  apiDeleteMeasurement,
  apiGetZone,
  apiGetZoneReconstruction,
  apiUploadAnnotationAttachment,
  apiUploadZoneAsset,
  resolveAuthenticatedMediaUrl,
} from "../lib/api";
import { useAuthStore } from "../store/auth-store";

type ToolMode = "navigate" | "measure_distance" | "measure_area" | "annotate";
type CameraMode = "orbit" | "fps";
type PanelTab = "summary" | "measurements" | "annotations" | "instances";

const CATEGORY_OPTIONS: { value: AnnotationCategory; label: string }[] = [
  { value: "INFO", label: "Info" },
  { value: "ISSUE", label: "Incidencia" },
  { value: "MEASUREMENT_NOTE", label: "Nota de medida" },
  { value: "LANDMARK", label: "Hito" },
];

function formatMetric(value: number): string {
  return new Intl.NumberFormat("es-ES", { maximumFractionDigits: 2 }).format(value);
}

function formatCount(value: number): string {
  return new Intl.NumberFormat("es-ES").format(value);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("es-ES", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function categoryLabel(category: AnnotationCategory): string {
  return CATEGORY_OPTIONS.find((c) => c.value === category)?.label ?? category;
}

export function ZoneViewerPage() {
  const { id } = useParams<{ id: string }>();
  const token = useAuthStore((s) => s.token);

  const [zone, setZone] = useState<ZoneDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tool, setTool] = useState<ToolMode>("navigate");
  const [cameraMode, setCameraMode] = useState<CameraMode>("orbit");
  const [shadingMode, setShadingMode] = useState<ShadingMode>("original");
  const [showGrid, setShowGrid] = useState(true);
  const [showInstances, setShowInstances] = useState(true);
  const [selectedInstanceId, setSelectedInstanceId] = useState<string | null>(null);
  const [lightIntensity, setLightIntensity] = useState(1.1);
  const [activeTab, setActiveTab] = useState<PanelTab>("summary");

  const [draftPoints, setDraftPoints] = useState<Vec3[]>([]);
  const [hoverPoint, setHoverPoint] = useState<Vec3 | null>(null);
  const [pendingPin, setPendingPin] = useState<Vec3 | null>(null);
  const [selectedAnnotationId, setSelectedAnnotationId] = useState<string | null>(null);

  const [measurementLabel, setMeasurementLabel] = useState("");
  const [isSavingMeasurement, setIsSavingMeasurement] = useState(false);

  const [annotationTitle, setAnnotationTitle] = useState("");
  const [annotationCategory, setAnnotationCategory] = useState<AnnotationCategory>("INFO");
  const [annotationDescription, setAnnotationDescription] = useState("");
  const [annotationFile, setAnnotationFile] = useState<File | null>(null);
  const [isSavingAnnotation, setIsSavingAnnotation] = useState(false);

  const [attachFileByAnnotation, setAttachFileByAnnotation] = useState<Record<string, File | null>>({});
  const [attachingAnnotationId, setAttachingAnnotationId] = useState<string | null>(null);

  const [modelFile, setModelFile] = useState<File | null>(null);
  const [isUploadingModel, setIsUploadingModel] = useState(false);

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const annotationFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadZone = useCallback(async () => {
    if (!token || !id) {
      setError("Sesión no válida o zona no especificada.");
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const data = await apiGetZone(token, id);
      setZone(data);
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo cargar la zona.";
      setError(message);
    } finally {
      setIsLoading(false);
    }
  }, [token, id]);

  useEffect(() => {
    void loadZone();
  }, [loadZone]);

  // Polling del trabajo de reconstrucción IA mientras esté en curso.
  useEffect(() => {
    if (!token || !id) return;
    const job = zone?.latestReconstructionJob;
    if (job?.status !== "QUEUED" && job?.status !== "PROCESSING") return;

    const timer = setTimeout(async () => {
      try {
        const data = await apiGetZoneReconstruction(token, id);
        setZone((prev) =>
          prev
            ? {
                ...prev,
                latestReconstructionJob: data.latestJob,
                detectedInstances: data.detectedInstances,
              }
            : prev,
        );
        if (data.latestJob?.status === "COMPLETED" || data.latestJob?.status === "FAILED") {
          void loadZone();
        }
      } catch {
        // Ignora errores de polling; se reintenta en el siguiente ciclo.
      }
    }, 3000);

    return () => clearTimeout(timer);
  }, [token, id, zone?.latestReconstructionJob]);

  // Limpia hover al cambiar de herramienta (requisito).
  useEffect(() => {
    setHoverPoint(null);
  }, [tool]);

  const primaryAsset = zone?.primaryAsset ?? null;
  const bbox = primaryAsset?.boundingBox ?? null;

  const center = useMemo(() => {
    if (!bbox) return { x: 0, y: 0, z: 0 };
    return {
      x: (bbox.min.x + bbox.max.x) / 2,
      y: (bbox.min.y + bbox.max.y) / 2,
      z: (bbox.min.z + bbox.max.z) / 2,
    };
  }, [bbox]);

  const minY = bbox?.min.y ?? 0;
  const centerTuple = useMemo<[number, number, number]>(
    () => [center.x, center.y, center.z],
    [center],
  );

  const initialCamPos = useMemo<[number, number, number]>(() => {
    const size = bbox?.size ?? { x: 2, y: 2, z: 2 };
    const maxDim = Math.max(size.x, size.y, size.z, 1);
    const offset = maxDim * 0.9;
    return [center.x + offset, center.y + Math.max(offset * 0.6, 1.5), center.z + offset];
  }, [bbox, center]);

  const draftValueLabel = useMemo(() => {
    if (tool === "measure_distance" && draftPoints.length >= 2) {
      const meters = computePolylineDistanceMeters(draftPoints);
      return `${formatMetric(meters)} m`;
    }
    if (tool === "measure_area" && draftPoints.length >= 3) {
      const area = computePolygonAreaSqMeters(draftPoints);
      return `${formatMetric(area)} m²`;
    }
    return null;
  }, [tool, draftPoints]);

  const canSaveMeasurement =
    (tool === "measure_distance" && draftPoints.length >= 2) ||
    (tool === "measure_area" && draftPoints.length >= 3);

  const resetActionFeedback = () => {
    setActionError(null);
    setActionNotice(null);
  };

  const handleToolChange = (next: ToolMode) => {
    setTool(next);
    setHoverPoint(null);
    resetActionFeedback();
    if (next === "measure_distance" || next === "measure_area") {
      setActiveTab("measurements");
      setPendingPin(null);
    } else if (next === "annotate") {
      setActiveTab("annotations");
    } else {
      setPendingPin(null);
    }
  };

  const handleSurfaceClick = (point: Vec3) => {
    resetActionFeedback();
    if (tool === "measure_distance" || tool === "measure_area") {
      setDraftPoints((prev) => [...prev, point]);
      return;
    }
    if (tool === "annotate") {
      setPendingPin(point);
      setSelectedAnnotationId(null);
      setActiveTab("annotations");
    }
  };

  const handleSurfaceHover = (point: Vec3 | null) => {
    setHoverPoint(point);
  };

  const handleUndoDraftPoint = () => {
    setDraftPoints((prev) => prev.slice(0, -1));
  };

  const handleClearDraft = () => {
    setDraftPoints([]);
    setHoverPoint(null);
  };

  const handleSaveMeasurement = async () => {
    if (!token || !zone) return;
    if (!canSaveMeasurement) return;

    const type = tool === "measure_area" ? "AREA" : "DISTANCE";
    const defaultLabel =
      type === "DISTANCE"
        ? `Distancia ${zone.measurements.filter((m) => m.type === "DISTANCE").length + 1}`
        : `Área ${zone.measurements.filter((m) => m.type === "AREA").length + 1}`;

    const body: CreateMeasurement = {
      type,
      label: measurementLabel.trim() || defaultLabel,
      points: draftPoints,
    };

    setIsSavingMeasurement(true);
    resetActionFeedback();
    try {
      const created = await apiCreateMeasurement(token, zone.id, body);
      setZone((prev) =>
        prev
          ? {
              ...prev,
              measurements: [...prev.measurements, created],
              measurementCount: prev.measurementCount + 1,
            }
          : prev,
      );
      setDraftPoints([]);
      setHoverPoint(null);
      setMeasurementLabel("");
      setActionNotice("Medición guardada correctamente.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo guardar la medición.";
      setActionError(message);
    } finally {
      setIsSavingMeasurement(false);
    }
  };

  const handleDeleteMeasurement = async (measurementId: string) => {
    if (!token || !zone) return;
    const confirmed = window.confirm("¿Eliminar esta medición?");
    if (!confirmed) return;
    resetActionFeedback();
    try {
      await apiDeleteMeasurement(token, zone.id, measurementId);
      setZone((prev) =>
        prev
          ? {
              ...prev,
              measurements: prev.measurements.filter((m) => m.id !== measurementId),
              measurementCount: Math.max(0, prev.measurementCount - 1),
            }
          : prev,
      );
      setActionNotice("Medición eliminada.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo eliminar la medición.";
      setActionError(message);
    }
  };

  const handleCreateAnnotation = async () => {
    if (!token || !zone || !pendingPin) return;
    if (!annotationTitle.trim()) {
      setActionError("El título de la anotación es obligatorio.");
      return;
    }

    const body: CreateAnnotation = {
      title: annotationTitle.trim(),
      category: annotationCategory,
      description: annotationDescription.trim(),
      posX: pendingPin.x,
      posY: pendingPin.y,
      posZ: pendingPin.z,
    };

    setIsSavingAnnotation(true);
    resetActionFeedback();
    try {
      let created = await apiCreateAnnotation(token, zone.id, body);
      if (annotationFile) {
        const attachment = await apiUploadAnnotationAttachment(token, zone.id, created.id, annotationFile);
        created = { ...created, attachments: [...created.attachments, attachment] };
      }
      setZone((prev) =>
        prev
          ? {
              ...prev,
              annotations: [...prev.annotations, created],
              annotationCount: prev.annotationCount + 1,
            }
          : prev,
      );
      setSelectedAnnotationId(created.id);
      setPendingPin(null);
      setAnnotationTitle("");
      setAnnotationCategory("INFO");
      setAnnotationDescription("");
      setAnnotationFile(null);
      if (annotationFileInputRef.current) {
        annotationFileInputRef.current.value = "";
      }
      setActionNotice("Anotación creada correctamente.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo crear la anotación.";
      setActionError(message);
    } finally {
      setIsSavingAnnotation(false);
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    if (!token || !zone) return;
    const confirmed = window.confirm("¿Eliminar esta anotación y sus adjuntos?");
    if (!confirmed) return;
    resetActionFeedback();
    try {
      await apiDeleteAnnotation(token, zone.id, annotationId);
      setZone((prev) =>
        prev
          ? {
              ...prev,
              annotations: prev.annotations.filter((a) => a.id !== annotationId),
              annotationCount: Math.max(0, prev.annotationCount - 1),
            }
          : prev,
      );
      if (selectedAnnotationId === annotationId) {
        setSelectedAnnotationId(null);
      }
      setActionNotice("Anotación eliminada.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo eliminar la anotación.";
      setActionError(message);
    }
  };

  const handleAttachPhotoToAnnotation = async (annotationId: string) => {
    if (!token || !zone) return;
    const file = attachFileByAnnotation[annotationId];
    if (!file) {
      setActionError("Selecciona una imagen para adjuntar.");
      return;
    }
    setAttachingAnnotationId(annotationId);
    resetActionFeedback();
    try {
      const attachment = await apiUploadAnnotationAttachment(token, zone.id, annotationId, file);
      setZone((prev) =>
        prev
          ? {
              ...prev,
              annotations: prev.annotations.map((a) =>
                a.id === annotationId ? { ...a, attachments: [...a.attachments, attachment] } : a,
              ),
            }
          : prev,
      );
      setAttachFileByAnnotation((prev) => ({ ...prev, [annotationId]: null }));
      setActionNotice("Foto adjuntada correctamente.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo adjuntar la foto.";
      setActionError(message);
    } finally {
      setAttachingAnnotationId(null);
    }
  };

  const handleUploadModel = async () => {
    if (!token || !zone || !modelFile) {
      setActionError("Selecciona un archivo GLB u OBJ para subir.");
      return;
    }
    setIsUploadingModel(true);
    resetActionFeedback();
    try {
      const asset = await apiUploadZoneAsset(token, zone.id, modelFile, modelFile.name);
      setZone((prev) =>
        prev
          ? {
              ...prev,
              primaryAsset: asset,
              assets: [asset, ...prev.assets.filter((a) => a.id !== asset.id)],
            }
          : prev,
      );
      setModelFile(null);
      setActionNotice("Modelo 3D subido correctamente.");
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo subir el modelo.";
      setActionError(message);
    } finally {
      setIsUploadingModel(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/60 px-5 py-4 text-slate-300">
          <Loader2 className="h-5 w-5 animate-spin text-cyan-400" aria-hidden="true" />
          <span>Cargando zona 3D...</span>
        </div>
      </div>
    );
  }

  if (error || !zone) {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-10">
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-5 py-4 text-rose-200" role="alert">
          <div className="flex items-start gap-3">
            <AlertCircle className="mt-0.5 h-5 w-5 flex-none" aria-hidden="true" />
            <div>
              <p className="font-medium">No se pudo abrir el visor</p>
              <p className="mt-1 text-sm text-rose-200/90">{error ?? "Zona no encontrada."}</p>
            </div>
          </div>
        </div>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => void loadZone()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800"
          >
            Reintentar
          </button>
          <Link
            to="/"
            className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Volver al catálogo
          </Link>
        </div>
      </div>
    );
  }

  const modelUrl = primaryAsset ? resolveAuthenticatedMediaUrl(primaryAsset.modelUrl, token) : null;
  const reconstructionJob = zone?.latestReconstructionJob ?? null;

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Link to="/" className="inline-flex items-center gap-1 hover:text-cyan-300">
              <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Catálogo
            </Link>
            <span className="text-slate-600">/</span>
            <span className="truncate text-slate-300">{zone.name}</span>
          </div>
          <h1 className="mt-2 truncate text-2xl font-semibold tracking-tight text-slate-50">{zone.name}</h1>
          <p className="mt-1 text-sm text-slate-400">
            Visor 3D métrico · <span className="text-slate-300">Y-up</span> · <span className="text-slate-300">1u = 1m</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/map?focus=${encodeURIComponent(zone.id)}`}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm font-medium text-slate-200 transition hover:border-cyan-500/40 hover:bg-slate-800"
          >
            <MapPin className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            Ver en Mapa 2D
          </Link>
        </div>
      </div>

      {actionError && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200" role="alert">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200">
          {actionNotice}
        </div>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
        <section className="min-w-0 space-y-3">
          <div className="rounded-2xl border border-slate-800 bg-slate-900/50 p-3">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Herramienta</span>
                <button
                  type="button"
                  onClick={() => handleToolChange("navigate")}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${tool === "navigate" ? "bg-cyan-500 text-slate-950" : "border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"}`}
                >
                  <MousePointer2 className="h-4 w-4" aria-hidden="true" />
                  Navegar
                </button>
                <button
                  type="button"
                  onClick={() => handleToolChange("measure_distance")}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${tool === "measure_distance" ? "bg-cyan-500 text-slate-950" : "border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"}`}
                >
                  <Ruler className="h-4 w-4" aria-hidden="true" />
                  Medir Distancia
                </button>
                <button
                  type="button"
                  onClick={() => handleToolChange("measure_area")}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${tool === "measure_area" ? "bg-cyan-500 text-slate-950" : "border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"}`}
                >
                  <Shapes className="h-4 w-4" aria-hidden="true" />
                  Medir Área
                </button>
                <button
                  type="button"
                  onClick={() => handleToolChange("annotate")}
                  className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${tool === "annotate" ? "bg-cyan-500 text-slate-950" : "border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800"}`}
                >
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  Añadir POI 3D
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 border-t border-slate-800/80 pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Cámara</span>
                  <button
                    type="button"
                    onClick={() => setCameraMode("orbit")}
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${cameraMode === "orbit" ? "bg-slate-700 text-cyan-300 ring-1 ring-cyan-500/30" : "border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"}`}
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    Órbita
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraMode("fps")}
                    className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition ${cameraMode === "fps" ? "bg-slate-700 text-cyan-300 ring-1 ring-cyan-500/30" : "border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"}`}
                  >
                    <Move3D className="h-3.5 w-3.5" aria-hidden="true" />
                    1ª Persona (WASD)
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Sombreado</span>
                  {(["original", "clay", "wireframe"] as const).map((mode) => {
                    const label = mode === "original" ? "Original" : mode === "clay" ? "Arcilla" : "Wireframe";
                    return (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setShadingMode(mode)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${shadingMode === mode ? "bg-slate-700 text-cyan-300 ring-1 ring-cyan-500/30" : "border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800"}`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={showGrid}
                    onChange={(e) => setShowGrid(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-500 focus:ring-cyan-500"
                  />
                  Grilla métrica
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={showInstances}
                    onChange={(e) => setShowInstances(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-cyan-500 focus:ring-cyan-500"
                  />
                  Cajas IA 3D
                </label>

                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <span className="text-slate-500">Luz</span>
                  <input
                    type="range"
                    min={0.2}
                    max={2.5}
                    step={0.1}
                    value={lightIntensity}
                    onChange={(e) => setLightIntensity(Number(e.target.value))}
                    className="w-28 accent-cyan-500"
                  />
                  <span className="w-8 tabular-nums text-slate-400">{lightIntensity.toFixed(1)}</span>
                </label>
              </div>
            </div>
          </div>

          <div className="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-950">
            <div className="h-[58vh] min-h-[420px] w-full xl:h-[72vh]">
              <Canvas camera={{ position: initialCamPos, fov: 55, near: 0.05, far: 500 }}>
                <color attach="background" args={["#0b1220"]} />
                <ambientLight intensity={0.45 * lightIntensity} />
                <directionalLight position={[8, 12, 6]} intensity={0.9 * lightIntensity} />
                <directionalLight position={[-6, 8, -4]} intensity={0.35 * lightIntensity} />

                {showGrid && (
                  <Grid
                    position={[center.x, minY, center.z]}
                    args={[40, 40]}
                    cellSize={1}
                    sectionSize={5}
                    cellColor="#334155"
                    sectionColor="#64748b"
                    fadeDistance={60}
                    fadeStrength={1}
                    infiniteGrid={false}
                  />
                )}

                <Suspense fallback={null}>
                  {primaryAsset && modelUrl && (
                    <ZoneModelMesh
                      modelUrl={modelUrl}
                      format={primaryAsset.format}
                      shadingMode={shadingMode}
                      interactive={tool !== "navigate"}
                      onSurfaceClick={handleSurfaceClick}
                      onSurfaceHover={handleSurfaceHover}
                    />
                  )}
                </Suspense>

                <SceneOverlays3D
                  measurements={zone.measurements}
                  draftPoints={draftPoints}
                  draftMode={tool === "measure_distance" ? "DISTANCE" : tool === "measure_area" ? "AREA" : null}
                  hoverPoint={hoverPoint}
                  annotations={zone.annotations}
                  selectedAnnotationId={selectedAnnotationId}
                  pendingPin={pendingPin}
                  detectedInstances={zone.detectedInstances}
                  showInstances={showInstances}
                  selectedInstanceId={selectedInstanceId}
                  onSelectInstance={(iid) => {
                    setSelectedInstanceId(iid);
                    setActiveTab("instances");
                  }}
                  onSelectAnnotation={(aid) => {
                    setSelectedAnnotationId(aid);
                    setActiveTab("annotations");
                  }}
                />

                {cameraMode === "orbit" ? (
                  <OrbitControls makeDefault target={centerTuple} />
                ) : (
                  <FirstPersonRig />
                )}
              </Canvas>
            </div>

            {cameraMode === "fps" && (
              <div className="pointer-events-none absolute left-4 top-4 max-w-[calc(100%-2rem)] rounded-lg border border-slate-700/80 bg-slate-950/80 px-3 py-2 text-[11px] text-slate-300 shadow-lg backdrop-blur">
                Haz clic en el visor para capturar puntero · WASD mover · Space/E subir · Q/C bajar · Shift correr · Esc liberar
              </div>
            )}

            {!primaryAsset && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
                <div className="pointer-events-auto max-w-md rounded-2xl border border-slate-700 bg-slate-900/90 p-6 text-center shadow-2xl">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
                    <Box className="h-6 w-6" aria-hidden="true" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold text-slate-100">Esta zona no tiene modelo 3D</h3>
                  {reconstructionJob?.status === "QUEUED" || reconstructionJob?.status === "PROCESSING" ? (
                    <div className="mt-4 space-y-2">
                      <p className="text-sm text-slate-300">
                        Reconstrucción IA en servidor: {reconstructionJob.progressPct}% ·
                        {reconstructionJob.stage}
                      </p>
                      <div className="w-full h-1.5 rounded-full border border-slate-700 bg-slate-950">
                        <div className="h-full bg-cyan-500" style={{ width: `${reconstructionJob.progressPct}%` }} />
                      </div>
                    </div>
                  ) : reconstructionJob?.status === "FAILED" ? (
                    <p className="mt-4 text-sm text-rose-400">
                      {reconstructionJob?.errorMessage ?? "Error en la reconstrucción."}
                    </p>
                  ) : null}
                  <p className="mt-2 text-sm text-slate-400">
                    Sube un archivo GLB u OBJ desde la pestaña <span className="text-slate-200">Resumen</span> para visualizar la malla y usar mediciones/anotaciones.
                  </p>
                </div>
              </div>
            )}

            {primaryAsset && tool !== "navigate" && (
              <div className="pointer-events-none absolute bottom-4 left-4 rounded-lg border border-cyan-500/30 bg-slate-950/80 px-3 py-2 text-[11px] text-cyan-100 backdrop-blur">
                {tool === "measure_distance" && "Modo medición: haz clic en la malla para añadir puntos de distancia."}
                {tool === "measure_area" && "Modo área: haz clic para definir vértices del polígono (mín. 3)."}
                {tool === "annotate" && "Modo anotación: haz clic en la superficie para colocar un POI 3D."}
              </div>
            )}
          </div>
        </section>

        <aside className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/50">
          <div className="flex border-b border-slate-800">
            {([
              { key: "summary", label: "Resumen" },
              { key: "measurements", label: `Mediciones (${zone.measurements.length})` },
              { key: "annotations", label: `Anotaciones (${zone.annotations.length})` },
              { key: "instances", label: `Instancias (${zone.detectedInstances.length})` },
            ] as const).map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex-1 px-3 py-3 text-xs font-semibold uppercase tracking-wide transition ${
                  activeTab === tab.key
                    ? "border-b-2 border-cyan-400 bg-slate-800/50 text-cyan-300"
                    : "text-slate-400 hover:bg-slate-800/40 hover:text-slate-200"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="max-h-[72vh] overflow-y-auto p-4">
            {activeTab === "summary" && (
              <div className="space-y-4">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Zona</p>
                  <h2 className="mt-1 text-lg font-semibold text-slate-100">{zone.name}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-slate-400">
                    {zone.description?.trim() || "Sin descripción."}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                    <p className="text-[11px] uppercase tracking-wider text-slate-500">Formato</p>
                    <p className="mt-1 font-medium text-slate-200">{primaryAsset?.format ?? "—"}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                    <p className="text-[11px] uppercase tracking-wider text-slate-500">Captura</p>
                    <p className="mt-1 font-medium text-slate-200">{formatDate(zone.capturedAt)}</p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                    <p className="text-[11px] uppercase tracking-wider text-slate-500">Vértices</p>
                    <p className="mt-1 font-medium text-slate-200">
                      {primaryAsset ? formatCount(primaryAsset.vertexCount) : "—"}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                    <p className="text-[11px] uppercase tracking-wider text-slate-500">Triángulos</p>
                    <p className="mt-1 font-medium text-slate-200">
                      {primaryAsset ? formatCount(primaryAsset.triangleCount) : "—"}
                    </p>
                  </div>
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <Ruler className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                    Dimensiones métricas (size)
                  </p>
                  {primaryAsset?.boundingBox?.size ? (
                    <p className="mt-2 text-sm text-slate-200">
                      <span className="text-slate-400">Ancho (X):</span> {formatMetric(primaryAsset.boundingBox.size.x)} m
                      <br />
                      <span className="text-slate-400">Alto (Y):</span> {formatMetric(primaryAsset.boundingBox.size.y)} m
                      <br />
                      <span className="text-slate-400">Profundidad (Z):</span> {formatMetric(primaryAsset.boundingBox.size.z)} m
                    </p>
                  ) : (
                    <p className="mt-2 text-sm text-slate-400">Sin bounding box disponible.</p>
                  )}
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <Compass className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                    Georreferenciación
                  </p>
                  {zone.latitude != null && zone.longitude != null ? (
                    <div className="mt-2 space-y-1 text-sm text-slate-200">
                      <p>
                        <span className="text-slate-400">Lat/Lon:</span> {zone.latitude.toFixed(6)}, {zone.longitude.toFixed(6)}
                      </p>
                      <p>
                        <span className="text-slate-400">Altitud:</span>{" "}
                        {zone.altitude != null ? `${formatMetric(zone.altitude)} m` : "—"}
                      </p>
                      <p>
                        <span className="text-slate-400">Rumbo:</span>{" "}
                        {zone.headingDeg != null ? `${formatMetric(zone.headingDeg)}°` : "—"}
                      </p>
                      <Link
                        to={`/map?focus=${encodeURIComponent(zone.id)}`}
                        className="mt-2 inline-flex items-center gap-2 text-sm font-medium text-cyan-400 hover:text-cyan-300"
                      >
                        <MapPin className="h-4 w-4" aria-hidden="true" />
                        Ver en Mapa 2D
                      </Link>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-slate-400">Esta zona no tiene coordenadas GPS.</p>
                  )}
                </div>

                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    <Upload className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                    Subir / reemplazar modelo 3D
                  </p>
                  <p className="mt-2 text-xs text-slate-400">
                    Sube un archivo <span className="text-slate-300">.glb</span> o <span className="text-slate-300">.obj</span> para añadir o reemplazar la malla principal.
                  </p>
                  <div className="mt-3 space-y-2">
                    <input
                      type="file"
                      accept=".glb,.obj,model/gltf-binary,model/obj"
                      onChange={(e) => setModelFile(e.target.files?.[0] ?? null)}
                      className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:text-xs file:font-medium file:text-slate-100 hover:file:bg-slate-700"
                    />
                    <button
                      type="button"
                      onClick={() => void handleUploadModel()}
                      disabled={!modelFile || isUploadingModel}
                      className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isUploadingModel ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          Subiendo...
                        </>
                      ) : (
                        <>
                          <Upload className="h-4 w-4" aria-hidden="true" />
                          {primaryAsset ? "Reemplazar modelo" : "Subir modelo"}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {activeTab === "measurements" && (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Borrador activo</p>
                  <p className="mt-2 text-sm text-slate-300">
                    Herramienta:{" "}
                    <span className="font-medium text-cyan-300">
                      {tool === "measure_distance" ? "Distancia" : tool === "measure_area" ? "Área" : "Navegación (sin captura)"}
                    </span>
                  </p>
                  <p className="mt-1 text-sm text-slate-400">
                    Puntos: <span className="text-slate-200">{draftPoints.length}</span>
                    {draftValueLabel && (
                      <>
                        {" · "}Valor: <span className="font-medium text-slate-100">{draftValueLabel}</span>
                      </>
                    )}
                  </p>

                  {(tool === "measure_distance" || tool === "measure_area") ? (
                    <div className="mt-3 space-y-2">
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Etiqueta</span>
                        <input
                          type="text"
                          value={measurementLabel}
                          onChange={(e) => setMeasurementLabel(e.target.value)}
                          placeholder={tool === "measure_distance" ? "Ej. Ancho de puerta" : "Ej. Superficie sala"}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
                        />
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSaveMeasurement()}
                          disabled={!canSaveMeasurement || isSavingMeasurement}
                          className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSavingMeasurement ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ruler className="h-4 w-4" />}
                          Guardar medición
                        </button>
                        <button
                          type="button"
                          onClick={handleUndoDraftPoint}
                          disabled={draftPoints.length === 0}
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                        >
                          <Undo2 className="h-4 w-4" />
                          Deshacer último
                        </button>
                        <button
                          type="button"
                          onClick={handleClearDraft}
                          disabled={draftPoints.length === 0}
                          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                        >
                          Limpiar
                        </button>
                      </div>
                      {!canSaveMeasurement && draftPoints.length > 0 && (
                        <p className="text-xs text-amber-300/90">
                          {tool === "measure_distance"
                            ? "Necesitas al menos 2 puntos para guardar una distancia."
                            : "Necesitas al menos 3 puntos para guardar un área."}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="mt-3 text-xs text-slate-500">
                      Selecciona <span className="text-slate-300">Medir Distancia</span> o <span className="text-slate-300">Medir Área</span> y haz clic sobre la malla.
                    </p>
                  )}
                </div>

                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Mediciones guardadas</p>
                  {zone.measurements.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-sm text-slate-400">
                      No hay mediciones guardadas en esta zona.
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {zone.measurements.map((m) => (
                        <li key={m.id} className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-slate-100">{m.label}</p>
                              <p className="mt-1 text-xs text-slate-400">
                                <span className={m.type === "DISTANCE" ? "text-cyan-300" : "text-amber-300"}>
                                  {m.type === "DISTANCE" ? "Distancia" : "Área"}
                                </span>
                                {" · "}
                                <span className="font-medium text-slate-200">
                                  {formatMetric(m.value)} {m.unit === "m2" ? "m²" : "m"}
                                </span>
                                {" · "}
                                {m.points.length} pts
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleDeleteMeasurement(m.id)}
                              className="rounded-md border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                              title="Eliminar medición"
                              aria-label={`Eliminar medición ${m.label}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {activeTab === "annotations" && (
              <div className="space-y-4">
                <div className="rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Nuevo POI 3D</p>
                  {pendingPin ? (
                    <div className="mt-3 space-y-3">
                      <p className="text-xs text-slate-400">
                        Pin: <span className="font-mono text-slate-200">
                          ({formatMetric(pendingPin.x)}, {formatMetric(pendingPin.y)}, {formatMetric(pendingPin.z)})
                        </span>
                      </p>
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Título *</span>
                        <input
                          type="text"
                          value={annotationTitle}
                          onChange={(e) => setAnnotationTitle(e.target.value)}
                          placeholder="Ej. Grieta en pared norte"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Categoría</span>
                        <select
                          value={annotationCategory}
                          onChange={(e) => setAnnotationCategory(e.target.value as AnnotationCategory)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
                        >
                          {CATEGORY_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>{opt.label}</option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Descripción</span>
                        <textarea
                          value={annotationDescription}
                          onChange={(e) => setAnnotationDescription(e.target.value)}
                          rows={3}
                          placeholder="Detalle opcional..."
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 outline-none focus:border-cyan-500 focus:ring-2 focus:ring-cyan-500/20"
                        />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-slate-400">Foto opcional</span>
                        <input
                          ref={annotationFileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={(e) => setAnnotationFile(e.target.files?.[0] ?? null)}
                          className="block w-full text-xs text-slate-300 file:mr-3 file:rounded-md file:border-0 file:bg-slate-800 file:px-3 file:py-2 file:text-xs file:font-medium file:text-slate-100 hover:file:bg-slate-700"
                        />
                      </label>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCreateAnnotation()}
                          disabled={isSavingAnnotation || !annotationTitle.trim()}
                          className="inline-flex items-center gap-2 rounded-lg bg-cyan-500 px-3 py-2 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isSavingAnnotation ? <Loader2 className="h-4 w-4 animate-spin" /> : <MapPin className="h-4 w-4" />}
                          Guardar POI
                        </button>
                        <button
                          type="button"
                          onClick={() => { setPendingPin(null); setAnnotationTitle(""); setAnnotationDescription(""); setAnnotationFile(null); }}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800"
                        >
                          Cancelar
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 text-sm text-slate-400">
                      Activa <span className="text-slate-200">Añadir POI 3D</span> y haz clic sobre la malla para colocar un pin.
                    </p>
                  )}
                </div>

                <div>
                  <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Anotaciones guardadas</p>
                  {zone.annotations.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-sm text-slate-400">
                      No hay anotaciones en esta zona.
                    </p>
                  ) : (
                    <ul className="space-y-3">
                      {zone.annotations.map((annotation) => {
                        const isSelected = annotation.id === selectedAnnotationId;
                        return (
                          <li
                            key={annotation.id}
                            className={`rounded-lg border p-3 ${isSelected ? "border-cyan-500/40 bg-cyan-500/5" : "border-slate-800 bg-slate-950/40"}`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setSelectedAnnotationId(annotation.id)}
                                className="min-w-0 flex-1 text-left"
                              >
                                <p className="truncate text-sm font-medium text-slate-100">{annotation.title}</p>
                                <p className="mt-1 text-[11px] text-slate-400">
                                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">
                                    {categoryLabel(annotation.category)}
                                  </span>
                                  <span className="ml-2 font-mono text-slate-500">
                                    ({formatMetric(annotation.posX)}, {formatMetric(annotation.posY)}, {formatMetric(annotation.posZ)})
                                  </span>
                                </p>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteAnnotation(annotation.id)}
                                className="rounded-md border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300"
                                title="Eliminar anotación"
                                aria-label={`Eliminar anotación ${annotation.title}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            </div>

                            {annotation.description?.trim() && (
                              <p className="mt-2 text-xs leading-relaxed text-slate-400">{annotation.description}</p>
                            )}

                            {annotation.attachments.length > 0 && (
                              <div className="mt-3 flex flex-wrap gap-2">
                                {annotation.attachments.map((att) => (
                                  <a
                                    key={att.id}
                                    href={resolveAuthenticatedMediaUrl(att.url, token)}
                                    target="_blank"
                                    rel="noreferrer noopener"
                                    className="block overflow-hidden rounded-md border border-slate-700 bg-slate-900"
                                    title="Abrir foto adjunta"
                                  >
                                    <img
                                      src={resolveAuthenticatedMediaUrl(att.url, token)}
                                      alt={`Adjunto de ${annotation.title}`}
                                      className="h-16 w-16 object-cover"
                                      loading="lazy"
                                    />
                                  </a>
                                ))}
                              </div>
                            )}

                            <div className="mt-3 flex items-center gap-2">
                              <label className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border border-slate-700 bg-slate-900 px-2 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800">
                                <ImagePlus className="h-3.5 w-3.5 flex-none text-cyan-400" aria-hidden="true" />
                                <span className="truncate">
                                  {attachFileByAnnotation[annotation.id]?.name ?? "Adjuntar foto..."}
                                </span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) =>
                                    setAttachFileByAnnotation((prev) => ({
                                      ...prev,
                                      [annotation.id]: e.target.files?.[0] ?? null,
                                    }))
                                  }
                                />
                              </label>
                              <button
                                type="button"
                                onClick={() => void handleAttachPhotoToAnnotation(annotation.id)}
                                disabled={!attachFileByAnnotation[annotation.id] || attachingAnnotationId === annotation.id}
                                className="rounded-md bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-100 hover:bg-slate-700 disabled:opacity-50"
                              >
                                {attachingAnnotationId === annotation.id ? "Subiendo..." : "Subir"}
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {activeTab === "instances" && (
              <div className="space-y-4">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Instancias detectadas por IA
                </p>
                {zone.detectedInstances.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-800 px-3 py-4 text-sm text-slate-400">
                    No hay instancias detectadas en esta zona.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {zone.detectedInstances.map((inst: ZoneDetectedInstance) => (
                      <li
                        key={inst.id}
                        className={`rounded-lg border p-3 ${
                          selectedInstanceId === inst.id
                            ? "border-cyan-500/50 bg-cyan-500/5"
                            : "border-slate-800 bg-slate-950/40"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1" onClick={() => setSelectedInstanceId(inst.id)}>
                            <div className="flex items-center gap-1.5">
                              <span
                                className="inline-block h-2 w-2 rounded"
                                style={{ backgroundColor: inst.colorHex }}
                                aria-hidden="true"
                              />
                              <p className="text-sm font-medium text-slate-100 truncate">
                                {inst.className} #{inst.instanceTrackId}
                              </p>
                            </div>
                            <p className="mt-1 text-xs text-slate-400">
                              {Math.round(inst.confidence * 100)}% ·
                              {inst.boundingBox.size.x.toFixed(2)}×{inst.boundingBox.size.y.toFixed(2)}×{inst.boundingBox.size.z.toFixed(2)} m ·
                              {inst.voxelCount} vóxeles
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setPendingPin(inst.centroid);
                              setAnnotationTitle(`${inst.className} #${inst.instanceTrackId}`);
                              setActiveTab("annotations");
                            }}
                            className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                          >
                            Crear POI aquí
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
