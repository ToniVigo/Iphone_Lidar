import { useMemo, useRef } from "react";
import { Line, Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import type { ThreeEvent } from "@react-three/fiber";
import * as THREE from "three";
import {
  computePolylineDistanceMeters,
  computePolygonAreaSqMeters,
  type Vec3,
  type ZoneMeasurement,
  type ZoneAnnotation,
  type ZoneDetectedInstance,
} from "@lidar-mapper/shared";

export interface SceneOverlays3DProps {
  measurements: ZoneMeasurement[];
  draftPoints: Vec3[];
  draftMode: "DISTANCE" | "AREA" | null;
  hoverPoint: Vec3 | null;
  annotations: ZoneAnnotation[];
  selectedAnnotationId: string | null;
  pendingPin: Vec3 | null;
  onSelectAnnotation: (id: string) => void;
  detectedInstances?: ZoneDetectedInstance[];
  showInstances?: boolean;
  selectedInstanceId?: string | null;
  onSelectInstance?: (id: string) => void;
}

const DISTANCE_COLOR = "#22d3ee"; // cian
const AREA_COLOR = "#f59e0b"; // ámbar
const DRAFT_COLOR = "#a78bfa"; // violeta suave para borrador
const PENDING_PIN_COLOR = "#a855f7"; // púrpura

const CATEGORY_COLORS: Record<ZoneAnnotation["category"], string> = {
  INFO: "#3b82f6", // azul
  ISSUE: "#ef4444", // rojo
  MEASUREMENT_NOTE: "#f59e0b", // ámbar
  LANDMARK: "#10b981", // esmeralda
};

const CATEGORY_LABELS: Record<ZoneAnnotation["category"], string> = {
  INFO: "Info",
  ISSUE: "Incidencia",
  MEASUREMENT_NOTE: "Nota de medida",
  LANDMARK: "Hito",
};

function vec3ToTuple(point: Vec3): [number, number, number] {
  return [point.x, point.y, point.z];
}

function getCentroid(points: Vec3[]): Vec3 {
  if (points.length === 0) {
    return { x: 0, y: 0, z: 0 };
  }
  let x = 0;
  let y = 0;
  let z = 0;
  for (const p of points) {
    x += p.x;
    y += p.y;
    z += p.z;
  }
  const n = points.length;
  return { x: x / n, y: y / n, z: z / n };
}

function formatMeasurementLabel(measurement: ZoneMeasurement): string {
  const unit = measurement.unit === "m2" ? "m²" : "m";
  return `${measurement.label}: ${measurement.value.toFixed(2)} ${unit}`;
}

function MeasurementLabel({
  position,
  text,
  tone,
}: {
  position: Vec3;
  text: string;
  tone: "cyan" | "amber" | "violet";
}) {
  const toneClasses: Record<typeof tone, string> = {
    cyan: "border-cyan-400/50 bg-slate-950/85 text-cyan-200",
    amber: "border-amber-400/50 bg-slate-950/85 text-amber-200",
    violet: "border-violet-400/50 bg-slate-950/85 text-violet-200",
  };

  return (
    <Html position={[position.x, position.y, position.z]} center style={{ pointerEvents: "none" }}>
      <div
        className={`whitespace-nowrap rounded-md border px-2 py-1 text-[11px] font-medium shadow-lg backdrop-blur-sm ${toneClasses[tone]}`}
      >
        {text}
      </div>
    </Html>
  );
}

function DraftVertex({ position, color }: { position: Vec3; color: string }) {
  return (
    <mesh position={[position.x, position.y, position.z]}>
      <sphereGeometry args={[0.045, 16, 16]} />
      <meshBasicMaterial color={color} />
    </mesh>
  );
}

function PendingPinMarker({ position }: { position: Vec3 }) {
  const groupRef = useRef<THREE.Group>(null);
  const ringRef = useRef<THREE.Mesh>(null);

  useFrame((state) => {
    const t = state.clock.getElapsedTime();
    if (groupRef.current) {
      // Pulso suave en escala.
      const s = 1 + Math.sin(t * 4) * 0.12;
      groupRef.current.scale.setScalar(s);
    }
    if (ringRef.current) {
      const mat = ringRef.current.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.35 + (Math.sin(t * 4) * 0.5 + 0.5) * 0.35;
    }
  });

  return (
    <group position={[position.x, position.y, position.z]}>
      <group ref={groupRef}>
        <mesh position={[0, 0.12, 0]}>
          <sphereGeometry args={[0.07, 20, 20]} />
          <meshStandardMaterial
            color={PENDING_PIN_COLOR}
            emissive={PENDING_PIN_COLOR}
            emissiveIntensity={0.9}
            roughness={0.3}
            metalness={0.1}
          />
        </mesh>
        <mesh position={[0, 0.03, 0]}>
          <cylinderGeometry args={[0.01, 0.01, 0.12, 10]} />
          <meshStandardMaterial color={PENDING_PIN_COLOR} emissive={PENDING_PIN_COLOR} emissiveIntensity={0.5} />
        </mesh>
      </group>
      <mesh ref={ringRef} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]}>
        <ringGeometry args={[0.08, 0.13, 32]} />
        <meshBasicMaterial color={PENDING_PIN_COLOR} transparent opacity={0.5} side={THREE.DoubleSide} />
      </mesh>
      <Html position={[0, 0.28, 0]} center style={{ pointerEvents: "none" }}>
        <div className="whitespace-nowrap rounded-md border border-purple-400/60 bg-purple-950/80 px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-purple-100 shadow-lg backdrop-blur-sm">
          Nuevo pin
        </div>
      </Html>
    </group>
  );
}

function AnnotationPin({
  annotation,
  isSelected,
  onSelect,
}: {
  annotation: ZoneAnnotation;
  isSelected: boolean;
  onSelect: (id: string) => void;
}) {
  const color = CATEGORY_COLORS[annotation.category];
  const label = CATEGORY_LABELS[annotation.category];

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    onSelect(annotation.id);
  };

  return (
    <group position={[annotation.posX, annotation.posY, annotation.posZ]}>
      {/* Marcador 3D */}
      <mesh position={[0, 0.08, 0]} onClick={handleClick}>
        <sphereGeometry args={[isSelected ? 0.085 : 0.065, 20, 20]} />
        <meshStandardMaterial
          color={color}
          emissive={color}
          emissiveIntensity={isSelected ? 1.1 : 0.55}
          roughness={0.35}
          metalness={0.1}
        />
      </mesh>
      <mesh position={[0, 0.02, 0]} onClick={handleClick}>
        <cylinderGeometry args={[0.012, 0.012, 0.1, 10]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.4} />
      </mesh>

      {/* Etiqueta HTML clicable */}
      <Html position={[0, 0.22, 0]} center distanceFactor={10}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelect(annotation.id);
          }}
          className={[
            "max-w-[180px] rounded-md border px-2 py-1 text-left text-[11px] shadow-lg backdrop-blur-sm transition-colors",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400",
            isSelected
              ? "border-white/60 bg-slate-900/95 text-white ring-1 ring-white/30"
              : "border-slate-600/60 bg-slate-950/85 text-slate-100 hover:bg-slate-900/95",
          ].join(" ")}
          style={{ pointerEvents: "auto" }}
          title={annotation.title}
        >
          <span
            className="mb-0.5 inline-block rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-white"
            style={{ backgroundColor: color }}
          >
            {label}
          </span>
          <span className="block truncate font-medium">{annotation.title}</span>
        </button>
      </Html>
    </group>
  );
}

function DetectedInstanceBox({
  inst,
  isSelected,
  onSelect,
}: {
  inst: ZoneDetectedInstance;
  isSelected: boolean;
  onSelect?: (id: string) => void;
}) {
  const { min, max, size } = inst.boundingBox;

  const handleLineClick = (event: ThreeEvent<MouseEvent>) => {
    event.stopPropagation();
    onSelect?.(inst.id);
  };

  const edges: [number, number, number][][] = [
    // base (min.y)
    [
      [min.x, min.y, min.z],
      [max.x, min.y, min.z],
    ],
    [
      [max.x, min.y, min.z],
      [max.x, min.y, max.z],
    ],
    [
      [max.x, min.y, max.z],
      [min.x, min.y, max.z],
    ],
    [
      [min.x, min.y, max.z],
      [min.x, min.y, min.z],
    ],
    // top (max.y)
    [
      [min.x, max.y, min.z],
      [max.x, max.y, min.z],
    ],
    [
      [max.x, max.y, min.z],
      [max.x, max.y, max.z],
    ],
    [
      [max.x, max.y, max.z],
      [min.x, max.y, max.z],
    ],
    [
      [min.x, max.y, max.z],
      [min.x, max.y, min.z],
    ],
    // verticals
    [
      [min.x, min.y, min.z],
      [min.x, max.y, min.z],
    ],
    [
      [max.x, min.y, min.z],
      [max.x, max.y, min.z],
    ],
    [
      [max.x, min.y, max.z],
      [max.x, max.y, max.z],
    ],
    [
      [min.x, min.y, max.z],
      [min.x, max.y, max.z],
    ],
  ];

  const labelPos: [number, number, number] = [
    (min.x + max.x) / 2,
    max.y + 0.08,
    (min.z + max.z) / 2,
  ];

  return (
    <group>
      {edges.map((points, idx) => (
        <Line
          key={`${inst.id}-edge-${idx}`}
          points={points}
          color={inst.colorHex}
          lineWidth={isSelected ? 3 : 1.75}
          onClick={handleLineClick}
        />
      ))}
      <Html position={labelPos} center distanceFactor={10}>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onSelect?.(inst.id);
          }}
          className={[
            "max-w-[220px] rounded-md border px-2 py-1 text-left text-[11px] shadow-lg backdrop-blur-sm transition-colors",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400",
            isSelected
              ? "border-white/70 bg-slate-900/95 text-white ring-1 ring-white/30"
              : "border-slate-600/60 bg-slate-950/85 text-slate-100 hover:bg-slate-900/95",
          ].join(" ")}
          style={{ pointerEvents: "auto", borderColor: isSelected ? inst.colorHex : undefined }}
          title={`${inst.className} #${inst.instanceTrackId}`}
        >
          <span
            className="mb-0.5 inline-block rounded px-1 py-px text-[9px] font-semibold uppercase tracking-wide text-white"
            style={{ backgroundColor: inst.colorHex }}
          >
            {inst.className} #{inst.instanceTrackId}
          </span>
          <span className="block truncate font-medium">
            {size.x.toFixed(2)}×{size.y.toFixed(2)}×{size.z.toFixed(2)} m
          </span>
          <span className="block text-[10px] text-slate-300">
            {Math.round(inst.confidence * 100)}%
          </span>
        </button>
      </Html>
    </group>
  );
}

export function SceneOverlays3D({
  measurements,
  draftPoints,
  draftMode,
  hoverPoint,
  annotations,
  selectedAnnotationId,
  pendingPin,
  onSelectAnnotation,
  detectedInstances = [],
  showInstances = true,
  selectedInstanceId = null,
  onSelectInstance,
}: SceneOverlays3DProps) {
  const draftRenderPoints = useMemo(() => {
    if (!draftMode || draftPoints.length === 0) return [] as Vec3[];
    if (hoverPoint) {
      return [...draftPoints, hoverPoint];
    }
    return draftPoints;
  }, [draftMode, draftPoints, hoverPoint]);

  const draftLabel = useMemo(() => {
    if (!draftMode || draftPoints.length === 0) return null;

    const pointsForCalc = draftRenderPoints;
    if (draftMode === "DISTANCE") {
      if (pointsForCalc.length < 2) return null;
      const meters = computePolylineDistanceMeters(pointsForCalc);
      return {
        text: `${meters.toFixed(2)} m`,
        position: pointsForCalc[pointsForCalc.length - 1],
        tone: "cyan" as const,
      };
    }

    // AREA
    if (pointsForCalc.length < 3) {
      // Mostrar conteo de puntos mientras no hay polígono válido.
      return {
        text: `${pointsForCalc.length} pts`,
        position: pointsForCalc[pointsForCalc.length - 1],
        tone: "amber" as const,
      };
    }
    const area = computePolygonAreaSqMeters(pointsForCalc);
    return {
      text: `${area.toFixed(2)} m²`,
      position: getCentroid(pointsForCalc),
      tone: "amber" as const,
    };
  }, [draftMode, draftPoints, draftRenderPoints]);

  const draftLinePoints = useMemo(() => {
    if (draftRenderPoints.length < 2) return null;
    return draftRenderPoints.map(vec3ToTuple);
  }, [draftRenderPoints]);

  const draftAreaFillPoints = useMemo(() => {
    if (draftMode !== "AREA" || draftRenderPoints.length < 3) return null;
    // Cierra el polígono visualmente.
    return [...draftRenderPoints, draftRenderPoints[0]].map(vec3ToTuple);
  }, [draftMode, draftRenderPoints]);

  return (
    <group>
      {/* Mediciones guardadas */}
      {measurements.map((measurement) => {
        if (measurement.type === "DISTANCE") {
          if (measurement.points.length < 2) return null;
          const linePoints = measurement.points.map(vec3ToTuple);
          const labelPos = getCentroid(measurement.points);
          return (
            <group key={measurement.id}>
              <Line
                points={linePoints}
                color={DISTANCE_COLOR}
                lineWidth={2}
                dashed={false}
              />
              {measurement.points.map((p, idx) => (
                <mesh key={`${measurement.id}-pt-${idx}`} position={[p.x, p.y, p.z]}>
                  <sphereGeometry args={[0.04, 12, 12]} />
                  <meshBasicMaterial color={DISTANCE_COLOR} />
                </mesh>
              ))}
              <MeasurementLabel
                position={labelPos}
                text={formatMeasurementLabel(measurement)}
                tone="cyan"
              />
            </group>
          );
        }

        // AREA
        if (measurement.points.length < 3) return null;
        const closedPoints = [...measurement.points, measurement.points[0]].map(vec3ToTuple);
        const labelPos = getCentroid(measurement.points);
        return (
          <group key={measurement.id}>
            <Line points={closedPoints} color={AREA_COLOR} lineWidth={2} dashed={false} />
            {measurement.points.map((p, idx) => (
              <mesh key={`${measurement.id}-pt-${idx}`} position={[p.x, p.y, p.z]}>
                <sphereGeometry args={[0.04, 12, 12]} />
                <meshBasicMaterial color={AREA_COLOR} />
              </mesh>
            ))}
            <MeasurementLabel
              position={labelPos}
              text={formatMeasurementLabel(measurement)}
              tone="amber"
            />
          </group>
        );
      })}

      {/* Borrador activo */}
      {draftMode && draftRenderPoints.length > 0 && (
        <group>
          {/* Línea/borde del borrador */}
          {draftMode === "DISTANCE" && draftLinePoints && (
            <Line points={draftLinePoints} color={DRAFT_COLOR} lineWidth={2} dashed dashSize={0.12} gapSize={0.06} />
          )}
          {draftMode === "AREA" && draftAreaFillPoints && (
            <Line points={draftAreaFillPoints} color={DRAFT_COLOR} lineWidth={2} dashed dashSize={0.12} gapSize={0.06} />
          )}
          {draftMode === "AREA" && draftRenderPoints.length === 2 && draftLinePoints && (
            <Line points={draftLinePoints} color={DRAFT_COLOR} lineWidth={2} dashed dashSize={0.12} gapSize={0.06} />
          )}

          {/* Vértices del borrador */}
          {draftRenderPoints.map((p, idx) => (
            <DraftVertex key={`draft-pt-${idx}-${p.x}-${p.y}-${p.z}`} position={p} color={DRAFT_COLOR} />
          ))}

          {/* Etiqueta en vivo */}
          {draftLabel && (
            <MeasurementLabel
              position={draftLabel.position}
              text={draftLabel.text}
              tone={draftLabel.tone}
            />
          )}
        </group>
      )}

      {/* Pin pendiente (colocación de anotación) */}
      {pendingPin && <PendingPinMarker position={pendingPin} />}

      {/* Anotaciones / POIs */}
      {annotations.map((annotation) => (
        <AnnotationPin
          key={annotation.id}
          annotation={annotation}
          isSelected={annotation.id === selectedAnnotationId}
          onSelect={onSelectAnnotation}
        />
      ))}

      {/* Instancias detectadas (bbox 3D) */}
      {showInstances &&
        detectedInstances.length > 0 &&
        detectedInstances.map((inst) => (
          <DetectedInstanceBox
            key={inst.id}
            inst={inst}
            isSelected={selectedInstanceId === inst.id}
            onSelect={onSelectInstance}
          />
        ))}
    </group>
  );
}
