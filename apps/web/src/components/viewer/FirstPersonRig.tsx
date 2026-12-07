import { useEffect, useRef } from "react";
import { PointerLockControls } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";

interface MovementState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  sprint: boolean;
}

const EMPTY_MOVEMENT: MovementState = {
  forward: false,
  backward: false,
  left: false,
  right: false,
  up: false,
  down: false,
  sprint: false,
};

export function FirstPersonRig({ speedMetersPerSec = 3.0 }: { speedMetersPerSec?: number }) {
  const movementRef = useRef<MovementState>({ ...EMPTY_MOVEMENT });
  const controlsRef = useRef<any>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Evita capturar WASD mientras el usuario escribe en un input/textarea.
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      const movement = movementRef.current;
      switch (event.code) {
        case "KeyW":
          movement.forward = true;
          break;
        case "KeyS":
          movement.backward = true;
          break;
        case "KeyA":
          movement.left = true;
          break;
        case "KeyD":
          movement.right = true;
          break;
        case "Space":
        case "KeyE":
          movement.up = true;
          break;
        case "KeyQ":
        case "KeyC":
          movement.down = true;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          movement.sprint = true;
          break;
        default:
          break;
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      const movement = movementRef.current;
      switch (event.code) {
        case "KeyW":
          movement.forward = false;
          break;
        case "KeyS":
          movement.backward = false;
          break;
        case "KeyA":
          movement.left = false;
          break;
        case "KeyD":
          movement.right = false;
          break;
        case "Space":
        case "KeyE":
          movement.up = false;
          break;
        case "KeyQ":
        case "KeyC":
          movement.down = false;
          break;
        case "ShiftLeft":
        case "ShiftRight":
          movement.sprint = false;
          break;
        default:
          break;
      }
    };

    const handleBlur = () => {
      // Resetea estado al perder foco para evitar movimiento "pegado".
      movementRef.current = { ...EMPTY_MOVEMENT };
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", handleBlur);

    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", handleBlur);
      movementRef.current = { ...EMPTY_MOVEMENT };
    };
  }, []);

  useFrame((state, delta) => {
    const movement = movementRef.current;
    const isMoving =
      movement.forward ||
      movement.backward ||
      movement.left ||
      movement.right ||
      movement.up ||
      movement.down;

    if (!isMoving) return;

    // Mueve solo cuando el puntero está capturado (modo primera persona activo).
    const controls = controlsRef.current as { isLocked?: boolean } | null;
    if (controls && controls.isLocked === false) {
      return;
    }

    const camera = state.camera;
    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    // Proyección horizontal (plano XZ) para desplazamiento "terrestre".
    forward.y = 0;
    if (forward.lengthSq() > 0) {
      forward.normalize();
    }

    // Vector lateral derecho respecto a la vista (en XZ).
    const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();

    const move = new THREE.Vector3();
    if (movement.forward) move.add(forward);
    if (movement.backward) move.sub(forward);
    if (movement.right) move.add(right);
    if (movement.left) move.sub(right);

    // Vertical (Y-up): Space/KeyE sube, KeyQ/KeyC baja.
    if (movement.up) move.y += 1;
    if (movement.down) move.y -= 1;

    if (move.lengthSq() === 0) return;

    const speed = speedMetersPerSec * (movement.sprint ? 2 : 1);
    const step = Math.min(delta, 0.1) * speed;
    move.normalize().multiplyScalar(step);

    camera.position.add(move);
  });

  return <PointerLockControls ref={controlsRef} />;
}
