from __future__ import annotations

from pathlib import Path
from typing import Any
from urllib.request import urlretrieve

import numpy as np

try:
    import onnxruntime as ort
except Exception:  # pragma: no cover - optional dependency at runtime
    ort = None  # type: ignore[assignment]


class MonocularDepthEstimator:
    """Monocular relative depth estimator with ONNX backend and heuristic fallback.

    The ONNX backend expects a Depth Anything V2 ViT-S style model producing a
    single depth map output. If the model is unavailable or fails to load, a
    deterministic heuristic backend is used so the worker can run on CPU-only
    environments without downloaded models.
    """

    def __init__(self, model_cache_dir: str | None = None, depth_onnx_url: str | None = None):
        self.model_cache_dir = Path(model_cache_dir) if model_cache_dir else None
        self.depth_onnx_url = depth_onnx_url
        self.backend = "heuristic"
        self.session = None
        self.input_name: str | None = None
        self.output_name: str | None = None
        self._load_onnx_if_available()

    def _load_onnx_if_available(self) -> None:
        if ort is None or self.model_cache_dir is None:
            self.backend = "heuristic"
            return

        model_path = self.model_cache_dir / "depth_anything_v2_vits.onnx"
        try:
            self.model_cache_dir.mkdir(parents=True, exist_ok=True)
            if not model_path.exists() and self.depth_onnx_url:
                # Best-effort download; if it fails we fall back to heuristic.
                urlretrieve(self.depth_onnx_url, model_path)

            if not model_path.exists():
                self.backend = "heuristic"
                return

            sess_options = ort.SessionOptions()
            sess_options.intra_op_num_threads = 4
            providers = [
                p
                for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider")
                if p in ort.get_available_providers()
            ]
            if not providers:
                providers = ["CPUExecutionProvider"]
            self.session = ort.InferenceSession(
                str(model_path),
                sess_options=sess_options,
                providers=providers,
            )
            self.input_name = self.session.get_inputs()[0].name
            self.output_name = self.session.get_outputs()[0].name
            self.backend = "onnx"
        except Exception:
            # Deterministic fallback, no network/model required.
            self.session = None
            self.input_name = None
            self.output_name = None
            self.backend = "heuristic"

    def _predict_heuristic(self, rgb_uint8: np.ndarray, valid_mask: np.ndarray | None) -> np.ndarray:
        """Deterministic relative depth from luminance/texture/gradient (no ML)."""
        rgb = rgb_uint8.astype(np.float32) / 255.0
        y = (0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]).astype(np.float32)
        # Local texture: absolute deviation from a cheap box-blurred luminance.
        k = 5
        pad = k // 2
        padded = np.pad(y, pad, mode="edge")
        # Integral-image-like box blur via sliding window sums (small fixed kernel).
        blur = np.zeros_like(y)
        for dy in range(k):
            for dx in range(k):
                blur += padded[dy : dy + y.shape[0], dx : dx + y.shape[1]]
        blur /= float(k * k)
        texture = np.abs(y - blur)

        # Gradient magnitude (simple central differences).
        gy, gx = np.gradient(y.astype(np.float32))
        grad = np.sqrt(gx * gx + gy * gy).astype(np.float32)

        # Heuristic: darker + smoother regions tend to be farther in low-light frames;
        # brighter textured regions closer. This is only a relative cue.
        tex_n = texture / (float(texture.max()) + 1e-6)
        grad_n = grad / (float(grad.max()) + 1e-6)
        rel = (0.55 * (1.0 - y) + 0.25 * (1.0 - tex_n) + 0.20 * (1.0 - grad_n)).astype(np.float32)

        if valid_mask is not None:
            vm = valid_mask.astype(bool)
            if vm.shape == rel.shape:
                # Keep invalid pixels from collapsing scale; push them toward far.
                fill = float(np.median(rel[vm])) if np.any(vm) else float(np.median(rel))
                rel = np.where(vm, rel, fill).astype(np.float32)

        # Normalize to positive range [0.1, 1.0] for stable calibration.
        rel_min = float(rel.min())
        rel_max = float(rel.max())
        if rel_max - rel_min < 1e-6:
            rel = np.full_like(rel, 0.5, dtype=np.float32)
        else:
            rel = (rel - rel_min) / (rel_max - rel_min)
            rel = (0.1 + 0.9 * rel).astype(np.float32)
        return rel

    def _predict_onnx(self, rgb_uint8: np.ndarray) -> np.ndarray:
        assert self.session is not None and self.input_name is not None
        h, w = rgb_uint8.shape[:2]
        # Resize to 518x518 (common for DAv2 small) while keeping aspect via simple resize.
        # Use numpy-only bilinear-ish resize through repetition as a cheap fallback is not ideal;
        # instead do nearest-neighbor to avoid extra deps.
        target = 518
        ys = (np.linspace(0, h - 1, target)).astype(np.int32)
        xs = (np.linspace(0, w - 1, target)).astype(np.int32)
        resized = rgb_uint8[ys][:, xs].astype(np.float32) / 255.0
        # Normalize with ImageNet stats (typical for DAv2).
        mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
        std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
        inp = (resized - mean) / std
        inp = np.transpose(inp, (2, 0, 1))[None, ...].astype(np.float32)
        out = self.session.run(None, {self.input_name: inp})[0]
        pred = np.asarray(out).squeeze().astype(np.float32)
        # Resize prediction back to original size (nearest-neighbor).
        py, px = pred.shape[-2], pred.shape[-1]
        ys_b = (np.linspace(0, py - 1, h)).astype(np.int32)
        xs_b = (np.linspace(0, px - 1, w)).astype(np.int32)
        pred = pred[ys_b][:, xs_b]
        # Ensure positive relative depth.
        pred = pred - float(pred.min()) + 1e-3
        return pred.astype(np.float32)

    def predict_relative(self, rgb_uint8: np.ndarray, valid_mask: np.ndarray | None = None) -> np.ndarray:
        """Return a positive relative depth map (H, W) as float32."""
        if rgb_uint8.ndim != 3 or rgb_uint8.shape[2] != 3:
            raise ValueError("rgb_uint8 must be an (H, W, 3) uint8 array")

        if self.backend == "onnx" and self.session is not None:
            try:
                rel = self._predict_onnx(rgb_uint8)
            except Exception:
                # Runtime ONNX failure -> deterministic fallback.
                rel = self._predict_heuristic(rgb_uint8, valid_mask)
        else:
            rel = self._predict_heuristic(rgb_uint8, valid_mask)

        if valid_mask is not None and valid_mask.shape == rel.shape:
            vm = valid_mask.astype(bool)
            if np.any(vm):
                fill = float(np.median(rel[vm]))
                rel = np.where(vm, rel, fill).astype(np.float32)
        rel = np.where(np.isfinite(rel) & (rel > 0), rel, 1e-3).astype(np.float32)
        return rel

    def calibrate_metric_depth(
        self,
        rel_pred: np.ndarray,
        valid_mask: np.ndarray,
        intrinsics: dict,
        camera_to_world: list[float] | np.ndarray,
        feature_points: list[dict],
        prev_scale_shift: tuple[float, float] | None = None,
    ) -> tuple[np.ndarray, tuple[float, float]]:
        """Calibrate relative depth to metric depth using ARKit feature points.

        Projection follows ARKit .landscapeRight convention:
          p_ar = w2c @ [x,y,z,1]; visible if z_cv = -p_ar[2] in [0.2, 8.0]
          u = fx * (p_ar[0] / z_cv) + cx
          v = fy * (-p_ar[1] / z_cv) + cy
        """
        if rel_pred.ndim != 2:
            raise ValueError("rel_pred must be (H, W)")
        h, w = rel_pred.shape
        vm = valid_mask.astype(bool)
        if vm.shape != rel_pred.shape:
            vm = np.ones_like(rel_pred, dtype=bool)

        c2w = np.asarray(camera_to_world, dtype=np.float64).reshape(4, 4)
        try:
            w2c = np.linalg.inv(c2w)
        except np.linalg.LinAlgError:
            w2c = np.eye(4, dtype=np.float64)

        fx = float(intrinsics.get("fx", 0.0))
        fy = float(intrinsics.get("fy", 0.0))
        cx = float(intrinsics.get("cx", w / 2.0))
        cy = float(intrinsics.get("cy", h / 2.0))
        if fx <= 0 or fy <= 0:
            # Cannot project reliably; use previous or fallback.
            a, b = prev_scale_shift if prev_scale_shift is not None else (1.0, 0.2)
            metric = np.clip(a * rel_pred + b, 0.15, 6.0).astype(np.float32)
            return metric, (float(a), float(b))

        rel_vals: list[float] = []
        z_vals: list[float] = []
        for pt in feature_points or []:
            try:
                x = float(pt["x"])
                y = float(pt["y"])
                z = float(pt["z"])
            except Exception:
                continue
            p_ar = w2c @ np.array([x, y, z, 1.0], dtype=np.float64)
            z_cv = -p_ar[2]
            if not (0.2 <= z_cv <= 8.0):
                continue
            u = fx * (p_ar[0] / z_cv) + cx
            v = fy * (-p_ar[1] / z_cv) + cy
            ui = int(round(u))
            vi = int(round(v))
            if ui < 0 or ui >= w or vi < 0 or vi >= h:
                continue
            if not vm[vi, ui]:
                continue
            rel_val = float(rel_pred[vi, ui])
            if not np.isfinite(rel_val) or rel_val <= 0:
                continue
            rel_vals.append(rel_val)
            z_vals.append(float(z_cv))

        a, b = self._fit_scale_shift(rel_vals, z_vals, prev_scale_shift)
        metric = np.clip(a * rel_pred.astype(np.float32) + b, 0.15, 6.0).astype(np.float32)
        return metric, (float(a), float(b))

    @staticmethod
    def _fit_scale_shift(
        rel_vals: list[float],
        z_vals: list[float],
        prev_scale_shift: tuple[float, float] | None,
    ) -> tuple[float, float]:
        # Fallbacks
        if prev_scale_shift is not None:
            prev_a, prev_b = float(prev_scale_shift[0]), float(prev_scale_shift[1])
            if prev_a <= 0:
                prev_a = 1.0
        else:
            prev_a, prev_b = 1.0, 0.2

        if len(rel_vals) < 6 or len(z_vals) < 6:
            return prev_a, prev_b

        r = np.asarray(rel_vals, dtype=np.float64)
        z = np.asarray(z_vals, dtype=np.float64)
        mask = np.isfinite(r) & np.isfinite(z) & (r > 0) & (z > 0)
        r = r[mask]
        z = z[mask]
        if r.size < 6:
            return prev_a, prev_b

        # Robust linear fit: z = a * r + b via iterative least squares with MAD trimming.
        keep = np.ones(r.size, dtype=bool)
        a, b = prev_a, prev_b
        for _ in range(5):
            rr = r[keep]
            zz = z[keep]
            if rr.size < 6:
                break
            A = np.stack([rr, np.ones_like(rr)], axis=1)
            try:
                sol, _, _, _ = np.linalg.lstsq(A, zz, rcond=None)
                a_cand, b_cand = float(sol[0]), float(sol[1])
            except Exception:
                break
            if not np.isfinite(a_cand) or not np.isfinite(b_cand) or a_cand <= 0:
                break
            a, b = a_cand, b_cand
            resid = zz - (a * rr + b)
            med = float(np.median(resid))
            mad = float(np.median(np.abs(resid - med)))
            if mad < 1e-6:
                break
            # Keep inliers within 2.5 * MAD (scaled to sigma-like).
            thresh = 2.5 * 1.4826 * mad
            new_keep_local = np.abs(resid - med) <= max(thresh, 0.05)
            # Map back to full mask
            idx = np.where(keep)[0]
            keep[:] = False
            keep[idx[new_keep_local]] = True
            if keep.sum() < 6:
                # Too aggressive; revert to previous keep.
                keep[idx] = True
                break

        if not np.isfinite(a) or a <= 0:
            a, b = prev_a, prev_b
        # Clamp shift to a reasonable range to avoid degenerate solutions.
        if not np.isfinite(b):
            b = prev_b
        b = float(np.clip(b, -2.0, 4.0))
        return float(a), float(b)
