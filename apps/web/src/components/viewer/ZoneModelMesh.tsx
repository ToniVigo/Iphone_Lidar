import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from "three-mesh-bvh";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import type { ThreeEvent } from "@react-three/fiber";
import type { Vec3 } from "@lidar-mapper/shared";

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

export type ShadingMode = "original" | "clay" | "wireframe";

export interface ZoneModelMeshProps {
  modelUrl: string;
  format: "GLB" | "OBJ";
  shadingMode: ShadingMode;
  interactive: boolean;
  onSurfaceClick?: (point: Vec3) => void;
  onSurfaceHover?: (point: Vec3 | null) => void;
  onLoaded?: () => void;
  onError?: (message: string) => void;
}

const CLAY_MATERIAL = () =>
  new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.85,
    metalness: 0.05,
  });

const WIREFRAME_MATERIAL = () =>
  new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    wireframe: true,
  });

function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return (object as THREE.Mesh).isMesh === true;
}

function asSingleMaterial(
  material: THREE.Material | THREE.Material[],
): THREE.Material {
  return Array.isArray(material) ? material[0] : material;
}

function prepareMesh(mesh: THREE.Mesh): void {
  const geometry = mesh.geometry as THREE.BufferGeometry & {
    computeBoundsTree?: () => void;
  };

  if (!geometry.attributes.normal) {
    geometry.computeVertexNormals();
  }

  if (typeof geometry.computeBoundsTree === "function") {
    geometry.computeBoundsTree();
  }

  // Guarda el material original para poder restaurarlo al cambiar de modo.
  if (!mesh.userData.originalMaterial) {
    mesh.userData.originalMaterial = mesh.material;
  }

  const original = asSingleMaterial(mesh.material);
  const hasVertexColors = Boolean(geometry.attributes.color);
  if (hasVertexColors && original instanceof THREE.MeshStandardMaterial) {
    // Habilita colores por vértice en el material original (modo "original").
    original.vertexColors = true;
    original.needsUpdate = true;
  }
}

function disposeMeshResources(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!isMesh(object)) return;

    const geometry = object.geometry as THREE.BufferGeometry & {
      disposeBoundsTree?: () => void;
    };
    if (typeof geometry.disposeBoundsTree === "function") {
      geometry.disposeBoundsTree();
    }
    geometry.dispose();

    // Libera materiales de visualización (clay/wireframe) pero NO los originales del modelo,
    // que pueden estar gestionados/cached por el loader.
    const originalMaterial = object.userData.originalMaterial as
      | THREE.Material
      | THREE.Material[]
      | undefined;
    const originals = Array.isArray(originalMaterial)
      ? originalMaterial
      : originalMaterial
        ? [originalMaterial]
        : [];
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const mat of materials) {
      if (mat && !originals.includes(mat)) {
        mat.dispose();
      }
    }
  });
}

function applyShadingMode(root: THREE.Object3D, mode: ShadingMode): void {
  root.traverse((object) => {
    if (!isMesh(object)) return;

    const originalMaterial = object.userData.originalMaterial as
      | THREE.Material
      | THREE.Material[]
      | undefined;

    // Libera el material de visualización anterior si no es el original.
    const current = object.material;
    const disposeIfNotOriginal = (mat: THREE.Material) => {
      const originals = Array.isArray(originalMaterial)
        ? originalMaterial
        : originalMaterial
          ? [originalMaterial]
          : [];
      if (!originals.includes(mat)) {
        mat.dispose();
      }
    };
    if (Array.isArray(current)) {
      current.forEach(disposeIfNotOriginal);
    } else if (current) {
      disposeIfNotOriginal(current);
    }

    if (mode === "original") {
      if (originalMaterial) {
        object.material = originalMaterial;
      }
      return;
    }

    if (mode === "clay") {
      object.material = CLAY_MATERIAL();
      return;
    }

    // wireframe
    object.material = WIREFRAME_MATERIAL();
  });
}

export function ZoneModelMesh({
  modelUrl,
  format,
  shadingMode,
  interactive,
  onSurfaceClick,
  onSurfaceHover,
  onLoaded,
  onError,
}: ZoneModelMeshProps) {
  const [rootObject, setRootObject] = useState<THREE.Object3D | null>(null);
  const rootRef = useRef<THREE.Object3D | null>(null);

  // Refs para callbacks: evita recargar el modelo si el padre re-renderiza con funciones inline.
  const onLoadedRef = useRef(onLoaded);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  }, [onLoaded]);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    let cancelled = false;

    // Limpia el objeto anterior antes de cargar uno nuevo.
    if (rootRef.current) {
      disposeMeshResources(rootRef.current);
      rootRef.current = null;
    }
    setRootObject(null);

    const handleLoadedObject = (object: THREE.Object3D) => {
      if (cancelled) {
        disposeMeshResources(object);
        return;
      }
      object.traverse((child) => {
        if (isMesh(child)) {
          prepareMesh(child);
        }
      });
      rootRef.current = object;
      setRootObject(object);
      onLoadedRef.current?.();
    };

    const handleError = (error: unknown) => {
      if (cancelled) return;
      const message =
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : "No se pudo cargar el modelo 3D.";
      onErrorRef.current?.(message);
    };

    if (format === "GLB") {
      const loader = new GLTFLoader();
      loader.load(
        modelUrl,
        (gltf) => {
          handleLoadedObject(gltf.scene);
        },
        undefined,
        (error) => {
          handleError(error);
        },
      );
    } else {
      const loader = new OBJLoader();
      loader.load(
        modelUrl,
        (obj) => {
          handleLoadedObject(obj);
        },
        undefined,
        (error) => {
          handleError(error);
        },
      );
    }

    return () => {
      cancelled = true;
      if (rootRef.current) {
        disposeMeshResources(rootRef.current);
        rootRef.current = null;
      }
    };
  }, [modelUrl, format]);

  // Aplica el modo de sombreado cuando cambia el modo o cuando se carga el modelo.
  useEffect(() => {
    if (!rootObject) return;
    applyShadingMode(rootObject, shadingMode);
  }, [rootObject, shadingMode]);

  if (!rootObject) {
    return null;
  }

  const handleClick = (event: ThreeEvent<MouseEvent>) => {
    if (!interactive) return;
    event.stopPropagation();
    onSurfaceClick?.({ x: event.point.x, y: event.point.y, z: event.point.z });
  };

  const handlePointerMove = (event: ThreeEvent<PointerEvent>) => {
    if (!interactive) return;
    event.stopPropagation();
    onSurfaceHover?.({ x: event.point.x, y: event.point.y, z: event.point.z });
  };

  const handlePointerOut = () => {
    onSurfaceHover?.(null);
  };

  return (
    <primitive
      object={rootObject}
      onClick={handleClick}
      onPointerMove={handlePointerMove}
      onPointerOut={handlePointerOut}
    />
  );
}
