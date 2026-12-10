from __future__ import annotations

import io
import json
import os
import sys
import time
import traceback
from pathlib import Path
from typing import Any

import numpy as np
import requests
from PIL import Image

# Ensure sibling modules in src/ are importable for both:
# - `python -u src/worker.py` (cwd may be services/recon-worker)
# - `unittest` / imports from arbitrary working directories
_SRC_DIR = Path(__file__).resolve().parent
if str(_SRC_DIR) not in sys.path:
    sys.path.insert(0, str(_SRC_DIR))

from depth_estimator import MonocularDepthEstimator  # noqa: E402
from instance_segmenter import LowLightInstanceSegmenter  # noqa: E402
from photometric import compute_photometric_mask  # noqa: E402
from semantic_tsdf import SemanticTSDFVolume  # noqa: E402


API_BASE_URL = os.environ.get("API_BASE_URL", "http://localhost:3000").rstrip("/")
RECON_WORKER_SECRET = os.environ.get("RECON_WORKER_SECRET", "lidar_recon_worker_dev_secret")
MODEL_CACHE_DIR = os.environ.get("MODEL_CACHE_DIR", ".local/models")
POLL_INTERVAL_SEC = float(os.environ.get("POLL_INTERVAL_SEC", "3"))
DEPTH_ONNX_URL = os.environ.get("DEPTH_ONNX_URL") or None
SEG_ONNX_URL = os.environ.get("SEG_ONNX_URL") or None


def _headers(secret: str) -> dict[str, str]:
    return {"x-worker-secret": secret}


def _api_url(api_base: str, path: str) -> str:
    return f"{api_base.rstrip('/')}{path}"


def _patch_progress(
    session: requests.Session,
    api_base: str,
    secret: str,
    job_id: str,
    progress_pct: int,
    stage: str,
) -> None:
    resp = session.patch(
        _api_url(api_base, f"/api/internal/recon/{job_id}/progress"),
        json={"progressPct": int(progress_pct), "stage": str(stage)},
        headers=_headers(secret),
        timeout=30,
    )
    resp.raise_for_status()


def _post_fail(
    session: requests.Session,
    api_base: str,
    secret: str,
    job_id: str,
    error_message: str,
) -> None:
    try:
        session.post(
            _api_url(api_base, f"/api/internal/recon/{job_id}/fail"),
            json={"errorMessage": str(error_message)[:1800]},
            headers=_headers(secret),
            timeout=30,
        )
    except Exception:
        # Best-effort failure reporting; avoid masking original exception.
        traceback.print_exc()


def _rgb_to_hex(rgb: tuple[int, int, int] | list[int] | np.ndarray) -> str:
    r = int(np.clip(round(float(rgb[0])), 0, 255))
    g = int(np.clip(round(float(rgb[1])), 0, 255))
    b = int(np.clip(round(float(rgb[2])), 0, 255))
    return f"#{r:02X}{g:02X}{b:02X}"


def _instances_to_api_payload(volume: SemanticTSDFVolume) -> list[dict[str, Any]]:
    """Convert tracked TSDF instances to the API's WorkerDetectedInstanceInput schema."""
    api_instances: list[dict[str, Any]] = []
    for inst in volume._instances.values():
        voxel_keys = getattr(inst, "voxel_keys", set()) or set()
        if len(voxel_keys) < 6:
            continue

        # Recompute centroid/bbox from voxel keys for accuracy and schema shape.
        from semantic_tsdf import _unpack_key  # local import to avoid circular surprises

        pts = np.array([volume._voxel_origin(*_unpack_key(k)) for k in voxel_keys], dtype=np.float32)
        bmin = pts.min(axis=0)
        bmax = pts.max(axis=0)
        centroid = pts.mean(axis=0)

        track_id = int(getattr(inst, "track_id", 0))
        class_name = str(getattr(inst, "class_name", "objeto_iluminado")) or "objeto_iluminado"
        confidence = float(np.clip(float(getattr(inst, "confidence", 0.5)), 0.0, 1.0))
        frame_count = int(getattr(inst, "vote_count", 1))
        voxel_count = int(len(voxel_keys))
        color_rgb = getattr(inst, "color_rgb", (180, 180, 180))

        api_instances.append(
            {
                "instanceTrackId": max(0, track_id),
                "className": class_name[:120],
                "confidence": confidence,
                "frameCount": max(1, frame_count),
                "voxelCount": max(1, voxel_count),
                "centroid": {
                    "x": float(centroid[0]),
                    "y": float(centroid[1]),
                    "z": float(centroid[2]),
                },
                "boundingBox": {
                    "min": {
                        "x": float(bmin[0]),
                        "y": float(bmin[1]),
                        "z": float(bmin[2]),
                    },
                    "max": {
                        "x": float(bmax[0]),
                        "y": float(bmax[1]),
                        "z": float(bmax[2]),
                    },
                    "size": {
                        "x": float(np.maximum(bmax[0] - bmin[0], float(volume.voxel_size))),
                        "y": float(np.maximum(bmax[1] - bmin[1], float(volume.voxel_size))),
                        "z": float(np.maximum(bmax[2] - bmin[2], float(volume.voxel_size))),
                    },
                },
                "colorHex": _rgb_to_hex(color_rgb),
            }
        )

    # Stable ordering for deterministic output.
    api_instances.sort(key=lambda x: (x["instanceTrackId"], x["className"]))
    return api_instances


def process_claimed_job(
    session: requests.Session,
    api_base: str,
    secret: str,
    claimed_payload: dict,
    depth_estimator: MonocularDepthEstimator,
    segmenter: LowLightInstanceSegmenter,
) -> None:
    job = claimed_payload["job"]
    manifest = claimed_payload["manifest"]
    job_id = str(job["id"])

    try:
        keyframes = list(manifest.get("keyframes") or [])
        if not keyframes:
            raise ValueError("El manifiesto no contiene keyframes.")

        voxel_size = float(manifest.get("voxelSizeM", 0.025))
        volume = SemanticTSDFVolume(voxel_size=voxel_size)
        scale_shift: tuple[float, float] | None = None

        _patch_progress(session, api_base, secret, job_id, 15, "Descargando y cargando frames")

        for i, kf in enumerate(keyframes):
            filename = str(kf["filename"])
            frame_url = _api_url(api_base, f"/api/internal/recon/{job_id}/frames/{filename}")
            frame_resp = session.get(frame_url, headers=_headers(secret), timeout=120)
            frame_resp.raise_for_status()

            rgb = np.asarray(Image.open(io.BytesIO(frame_resp.content)).convert("RGB"), dtype=np.uint8)
            camera_to_world = np.asarray(kf["cameraToWorld"], dtype=np.float32).reshape(4, 4)
            intrinsics = kf.get("intrinsics") or {}
            feature_points = kf.get("featurePoints") or []

            _patch_progress(session, api_base, secret, job_id, 45, "Estimando profundidad y segmentando instancias")

            valid_mask, photometric_weights, _valid_ratio = compute_photometric_mask(rgb)
            rel_depth = depth_estimator.predict_relative(rgb, valid_mask)
            depth_metric, scale_shift = depth_estimator.calibrate_metric_depth(
                rel_depth,
                valid_mask,
                intrinsics,
                camera_to_world,
                feature_points,
                prev_scale_shift=scale_shift,
            )
            detections = segmenter.segment(rgb, valid_mask, depth_metric)

            _patch_progress(session, api_base, secret, job_id, 75, "Fusionando TSDF semántico")

            volume.integrate_frame(
                rgb_uint8=rgb,
                depth_metric=depth_metric.astype(np.float32),
                photometric_mask=valid_mask.astype(bool),
                photometric_weights=photometric_weights.astype(np.float32),
                intrinsics=intrinsics,
                camera_to_world=camera_to_world.astype(np.float32),
                detections=detections,
            )

            # Keep some liveness for long jobs (monotonic within range).
            if len(keyframes) > 1:
                pct = 75 + int(10 * (i + 1) / len(keyframes))
                _patch_progress(session, api_base, secret, job_id, min(85, pct), "Fusionando TSDF semántico")

        _patch_progress(session, api_base, secret, job_id, 90, "Exportando malla GLB e instancias")

        glb_bytes, _raw_instances, _stats = volume.extract_glb_and_instances()
        api_instances = _instances_to_api_payload(volume)

        complete_resp = session.post(
            _api_url(api_base, f"/api/internal/recon/{job_id}/complete"),
            headers=_headers(secret),
            data={"instances": json.dumps(api_instances, ensure_ascii=False)},
            files={"model": ("reconstruction.glb", glb_bytes, "model/gltf-binary")},
            timeout=300,
        )
        complete_resp.raise_for_status()

    except Exception as exc:
        traceback.print_exc()
        _post_fail(session, api_base, secret, job_id, str(exc)[:1800])


def run_worker_loop() -> None:
    session = requests.Session()
    depth_estimator = MonocularDepthEstimator(
        model_cache_dir=MODEL_CACHE_DIR,
        depth_onnx_url=DEPTH_ONNX_URL,
    )
    segmenter = LowLightInstanceSegmenter(
        model_cache_dir=MODEL_CACHE_DIR,
        seg_onnx_url=SEG_ONNX_URL,
    )

    print(
        f"[recon-worker] started | api={API_BASE_URL} poll={POLL_INTERVAL_SEC}s "
        f"depth_backend={depth_estimator.backend} seg_backend={segmenter.backend}",
        flush=True,
    )

    while True:
        try:
            resp = session.post(
                _api_url(API_BASE_URL, "/api/internal/recon/claim"),
                headers=_headers(RECON_WORKER_SECRET),
                timeout=30,
            )
            if resp.status_code == 204:
                time.sleep(POLL_INTERVAL_SEC)
                continue
            resp.raise_for_status()
            claimed = resp.json()
            print(f"[recon-worker] claimed job {claimed.get('job', {}).get('id')}", flush=True)
            process_claimed_job(
                session=session,
                api_base=API_BASE_URL,
                secret=RECON_WORKER_SECRET,
                claimed_payload=claimed,
                depth_estimator=depth_estimator,
                segmenter=segmenter,
            )
        except Exception:
            traceback.print_exc()
            time.sleep(POLL_INTERVAL_SEC)


if __name__ == "__main__":
    run_worker_loop()
