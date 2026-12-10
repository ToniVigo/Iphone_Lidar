from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.request import urlretrieve

import numpy as np

try:
    import onnxruntime as ort
except Exception:  # pragma: no cover - optional dependency
    ort = None  # type: ignore[assignment]

try:
    from skimage.measure import label as sk_label
except Exception:  # pragma: no cover - optional dependency
    sk_label = None  # type: ignore[assignment]


@dataclass
class Detection2D:
    class_id: int
    class_name: str
    confidence: float
    mask: np.ndarray


class LowLightInstanceSegmenter:
    """Instance segmenter for low-light frames with ONNX and heuristic backends.

    - ONNX backend: expects a YOLOv8n-seg style model (640x640) producing boxes,
      class scores and mask prototypes; applies basic NMS.
    - Heuristic backend: segments salient connected components inside valid_mask
      (optionally biased toward nearby illuminated regions using depth_metric).
    """

    def __init__(
        self,
        model_cache_dir: str | None = None,
        seg_onnx_url: str | None = None,
        conf_thresh: float = 0.30,
    ):
        self.model_cache_dir = Path(model_cache_dir) if model_cache_dir else None
        self.seg_onnx_url = seg_onnx_url
        self.conf_thresh = float(conf_thresh)
        self.backend = "heuristic"
        self.session = None
        self.input_name: str | None = None
        self._load_onnx_if_available()

    def _load_onnx_if_available(self) -> None:
        if ort is None or self.model_cache_dir is None:
            self.backend = "heuristic"
            return
        model_path = self.model_cache_dir / "yolov8n-seg.onnx"
        try:
            self.model_cache_dir.mkdir(parents=True, exist_ok=True)
            if not model_path.exists() and self.seg_onnx_url:
                urlretrieve(self.seg_onnx_url, model_path)
            if not model_path.exists():
                self.backend = "heuristic"
                return
            sess_options = ort.SessionOptions()
            sess_options.intra_op_num_threads = 4
            providers = [
                p
                for p in ("CUDAExecutionProvider", "DmlExecutionProvider", "CPUExecutionProvider")
                if p in ort.get_available_providers()
            ] or ["CPUExecutionProvider"]
            self.session = ort.InferenceSession(
                str(model_path), sess_options=sess_options, providers=providers
            )
            self.input_name = self.session.get_inputs()[0].name
            self.backend = "onnx"
        except Exception:
            self.session = None
            self.input_name = None
            self.backend = "heuristic"

    def segment(
        self,
        rgb_uint8: np.ndarray,
        valid_mask: np.ndarray,
        depth_metric: np.ndarray | None = None,
    ) -> list[Detection2D]:
        if rgb_uint8.ndim != 3 or rgb_uint8.shape[2] != 3:
            raise ValueError("rgb_uint8 must be an (H, W, 3) uint8 array")
        vm = valid_mask.astype(bool)
        if vm.shape != rgb_uint8.shape[:2]:
            raise ValueError("valid_mask shape must match image spatial shape")

        if self.backend == "onnx" and self.session is not None and self.input_name is not None:
            try:
                dets = self._segment_onnx(rgb_uint8, vm)
                if dets:
                    return dets
                # If ONNX produced nothing, fall back to heuristic for low-light robustness.
            except Exception:
                pass
        return self._segment_heuristic(rgb_uint8, vm, depth_metric)

    # -------------------------- ONNX backend --------------------------
    def _segment_onnx(self, rgb_uint8: np.ndarray, valid_mask: np.ndarray) -> list[Detection2D]:
        h, w = rgb_uint8.shape[:2]
        inp, scale, pad = self._letterbox(rgb_uint8, new_size=640)
        inp = inp.astype(np.float32) / 255.0
        inp = np.transpose(inp, (2, 0, 1))[None, ...]
        outputs = self.session.run(None, {self.input_name: inp})  # type: ignore[union-attr]
        if not outputs:
            return []
        # YOLOv8-seg typical: output0 (1, 4+nc+nm, 8400), output1 (1, nm, 160, 160)
        preds = np.asarray(outputs[0])
        protos = np.asarray(outputs[1]) if len(outputs) > 1 else None
        if preds.ndim == 3:
            preds = preds[0]
        # (C, N) -> (N, C)
        if preds.shape[0] < preds.shape[1]:
            preds = preds.transpose(1, 0)
        if preds.shape[1] < 6:
            return []
        boxes = preds[:, :4]
        # Remaining: class scores + mask coeffs (if protos present)
        if protos is not None:
            protos = np.asarray(protos)
            if protos.ndim == 4:
                protos = protos[0]  # (nm, mh, mw)
            nm = protos.shape[0]
            scores_all = preds[:, 4 : preds.shape[1] - nm]
            mask_coeffs = preds[:, preds.shape[1] - nm :]
        else:
            scores_all = preds[:, 4:]
            mask_coeffs = None
            nm = 0

        if scores_all.size == 0:
            return []
        class_ids = np.argmax(scores_all, axis=1)
        confs = scores_all[np.arange(scores_all.shape[0]), class_ids]
        keep = confs >= self.conf_thresh
        boxes, confs, class_ids = boxes[keep], confs[keep], class_ids[keep]
        if mask_coeffs is not None:
            mask_coeffs = mask_coeffs[keep]
        if boxes.size == 0:
            return []

        # Convert xywh (center) to xyxy in letterboxed space.
        xyxy = np.zeros_like(boxes)
        xyxy[:, 0] = boxes[:, 0] - boxes[:, 2] / 2
        xyxy[:, 1] = boxes[:, 1] - boxes[:, 3] / 2
        xyxy[:, 2] = boxes[:, 0] + boxes[:, 2] / 2
        xyxy[:, 3] = boxes[:, 1] + boxes[:, 3] / 2

        keep_idx = self._nms(xyxy, confs, iou_thresh=0.45)
        detections: list[Detection2D] = []
        for i in keep_idx:
            x1, y1, x2, y2 = xyxy[i]
            # Undo letterbox
            x1 = (x1 - pad[0]) / scale
            y1 = (y1 - pad[1]) / scale
            x2 = (x2 - pad[0]) / scale
            y2 = (y2 - pad[1]) / scale
            x1i, y1i, x2i, y2i = map(int, [np.floor(x1), np.floor(y1), np.ceil(x2), np.ceil(y2)])
            x1i, y1i = max(0, x1i), max(0, y1i)
            x2i, y2i = min(w, x2i), min(h, y2i)
            if x2i <= x1i or y2i <= y1i:
                continue

            mask = np.zeros((h, w), dtype=bool)
            if protos is not None and mask_coeffs is not None and nm > 0:
                # Compose prototype mask: (nm) x (nm, mh, mw) -> (mh, mw)
                proto = protos.reshape(nm, -1)
                m = (mask_coeffs[i] @ proto).reshape(protos.shape[1], protos.shape[2])
                m = 1.0 / (1.0 + np.exp(-m))  # sigmoid
                # Resize mask to letterbox size then crop/pad back.
                m_resized = self._resize_nn(m, (640, 640))
                # Remove padding and scale to original.
                px0, py0 = int(pad[0]), int(pad[1])
                px1 = 640 - int(pad[0])
                py1 = 640 - int(pad[1])
                m_crop = m_resized[py0:py1, px0:px1]
                if m_crop.size == 0:
                    m_orig = self._resize_nn(m_resized, (h, w))
                else:
                    m_orig = self._resize_nn(m_crop, (h, w))
                mask = m_orig >= 0.5
                # Constrain to bbox for cleanliness.
                bbox_mask = np.zeros((h, w), dtype=bool)
                bbox_mask[y1i:y2i, x1i:x2i] = True
                mask = mask & bbox_mask
            else:
                mask[y1i:y2i, x1i:x2i] = True

            mask = mask & valid_mask
            area = int(mask.sum())
            if area < 16:
                continue
            detections.append(
                Detection2D(
                    class_id=int(class_ids[i]),
                    class_name=str(int(class_ids[i])),
                    confidence=float(confs[i]),
                    mask=mask,
                )
            )
        return detections

    @staticmethod
    def _letterbox(img: np.ndarray, new_size: int = 640) -> tuple[np.ndarray, float, tuple[float, float]]:
        h, w = img.shape[:2]
        scale = min(new_size / w, new_size / h)
        nw, nh = int(round(w * scale)), int(round(h * scale))
        # nearest-neighbor resize
        ys = (np.linspace(0, h - 1, nh)).astype(np.int32)
        xs = (np.linspace(0, w - 1, nw)).astype(np.int32)
        resized = img[ys][:, xs]
        canvas = np.full((new_size, new_size, 3), 114, dtype=img.dtype)
        pad_x = (new_size - nw) / 2
        pad_y = (new_size - nh) / 2
        px, py = int(round(pad_x)), int(round(pad_y))
        canvas[py : py + nh, px : px + nw] = resized
        return canvas, float(scale), (float(px), float(py))

    @staticmethod
    def _resize_nn(img: np.ndarray, out_hw: tuple[int, int]) -> np.ndarray:
        oh, ow = out_hw
        h, w = img.shape[:2]
        if h == oh and w == ow:
            return img.astype(np.float32)
        ys = (np.linspace(0, h - 1, oh)).astype(np.int32)
        xs = (np.linspace(0, w - 1, ow)).astype(np.int32)
        return img[ys][:, xs].astype(np.float32)

    @staticmethod
    def _nms(xyxy: np.ndarray, scores: np.ndarray, iou_thresh: float = 0.45) -> list[int]:
        order = scores.argsort()[::-1]
        keep: list[int] = []
        while order.size > 0:
            i = int(order[0])
            keep.append(i)
            if order.size == 1:
                break
            rest = order[1:]
            xx1 = np.maximum(xyxy[i, 0], xyxy[rest, 0])
            yy1 = np.maximum(xyxy[i, 1], xyxy[rest, 1])
            xx2 = np.minimum(xyxy[i, 2], xyxy[rest, 2])
            yy2 = np.minimum(xyxy[i, 3], xyxy[rest, 3])
            inter_w = np.maximum(0.0, xx2 - xx1)
            inter_h = np.maximum(0.0, yy2 - yy1)
            inter = inter_w * inter_h
            area_i = np.maximum(0.0, xyxy[i, 2] - xyxy[i, 0]) * np.maximum(0.0, xyxy[i, 3] - xyxy[i, 1])
            area_r = np.maximum(0.0, xyxy[rest, 2] - xyxy[rest, 0]) * np.maximum(0.0, xyxy[rest, 3] - xyxy[rest, 1])
            union = area_i + area_r - inter + 1e-6
            iou = inter / union
            order = rest[iou <= iou_thresh]
        return keep

    # ------------------------ Heuristic backend ------------------------
    def _segment_heuristic(
        self,
        rgb_uint8: np.ndarray,
        valid_mask: np.ndarray,
        depth_metric: np.ndarray | None,
    ) -> list[Detection2D]:
        h, w = valid_mask.shape
        total = float(h * w)
        if total <= 0:
            return []

        # Base: illuminated valid pixels.
        base = valid_mask.astype(bool)

        # If depth is available, bias toward nearby illuminated regions (likely objects).
        if depth_metric is not None and depth_metric.shape == valid_mask.shape:
            dm = depth_metric.astype(np.float32)
            dm_valid = dm[base]
            if dm_valid.size > 0:
                # Keep pixels that are valid and not in far background.
                near_thresh = float(np.quantile(dm_valid, 0.75))
                near_thresh = float(np.clip(near_thresh, 0.3, 5.0))
                near = dm <= near_thresh
                candidate = base & near
                # If too restrictive, fall back to base.
                if candidate.sum() < 0.005 * total:
                    candidate = base
            else:
                candidate = base
        else:
            candidate = base

        # Light morphological closing/opening via simple binary dilation/erosion (numpy-only)
        # to connect flashlight blobs and remove speckles.
        candidate = self._binary_open(candidate, iterations=1)
        candidate = self._binary_close(candidate, iterations=2)

        if sk_label is not None:
            labels = sk_label(candidate.astype(np.uint8), connectivity=2)
        else:
            labels = self._label_components_fallback(candidate)

        if labels.size == 0:
            return []

        detections: list[Detection2D] = []
        min_area = 0.008 * total
        max_area = 0.60 * total
        # Compute per-component stats.
        max_label = int(labels.max()) if labels.size else 0
        for lab in range(1, max_label + 1):
            comp = labels == lab
            area = float(comp.sum())
            if area < min_area or area > max_area:
                continue
            comp = comp & valid_mask
            area = float(comp.sum())
            if area < min_area:
                continue

            # Confidence heuristic: combination of relative area and mean brightness in component.
            ys, xs = np.where(comp)
            if ys.size == 0:
                continue
            rgb = rgb_uint8[ys, xs].astype(np.float32) / 255.0
            lum = 0.299 * rgb[:, 0] + 0.587 * rgb[:, 1] + 0.114 * rgb[:, 2]
            mean_lum = float(np.mean(lum))
            # Area score peaks around medium objects.
            area_ratio = area / total
            area_score = float(np.clip((area_ratio - 0.008) / 0.15, 0.0, 1.0))
            lum_score = float(np.clip((mean_lum - 0.10) / 0.6, 0.0, 1.0))
            conf = 0.35 + 0.35 * lum_score + 0.30 * area_score
            conf = float(np.clip(conf, self.conf_thresh, 0.95))

            detections.append(
                Detection2D(
                    class_id=0,
                    class_name="objeto_iluminado",
                    confidence=conf,
                    mask=comp.astype(bool),
                )
            )

        # Sort by confidence desc and limit to a few plausible instances.
        detections.sort(key=lambda d: (d.confidence, int(d.mask.sum())), reverse=True)
        return detections[:10]

    @staticmethod
    def _binary_dilate(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
        out = mask.astype(bool)
        for _ in range(max(1, iterations)):
            p = np.pad(out, 1, mode="constant", constant_values=False)
            # 8-neighborhood dilation
            neigh = (
                p[:-2, :-2] | p[:-2, 1:-1] | p[:-2, 2:]
                | p[1:-1, :-2] | p[1:-1, 1:-1] | p[1:-1, 2:]
                | p[2:, :-2] | p[2:, 1:-1] | p[2:, 2:]
            )
            out = neigh
        return out

    @staticmethod
    def _binary_erode(mask: np.ndarray, iterations: int = 1) -> np.ndarray:
        out = mask.astype(bool)
        for _ in range(max(1, iterations)):
            p = np.pad(out, 1, mode="constant", constant_values=False)
            neigh = (
                p[:-2, :-2] & p[:-2, 1:-1] & p[:-2, 2:]
                & p[1:-1, :-2] & p[1:-1, 1:-1] & p[1:-1, 2:]
                & p[2:, :-2] & p[2:, 1:-1] & p[2:, 2:]
            )
            out = neigh
        return out

    def _binary_close(self, mask: np.ndarray, iterations: int = 1) -> np.ndarray:
        return self._binary_erode(self._binary_dilate(mask, iterations), iterations)

    def _binary_open(self, mask: np.ndarray, iterations: int = 1) -> np.ndarray:
        return self._binary_dilate(self._binary_erode(mask, iterations), iterations)

    @staticmethod
    def _label_components_fallback(mask: np.ndarray) -> np.ndarray:
        """Simple BFS/stack connected-components labeling (4-connectivity).

        Used only when skimage is unavailable. Implemented with Python loops but
        only over foreground pixels; acceptable for fallback/low-res frames.
        """
        h, w = mask.shape
        labels = np.zeros((h, w), dtype=np.int32)
        lab = 0
        ys, xs = np.where(mask)
        # Use a set-like visited check via labels array.
        for i in range(ys.size):
            sy, sx = int(ys[i]), int(xs[i])
            if labels[sy, sx] != 0:
                continue
            lab += 1
            stack = [(sy, sx)]
            labels[sy, sx] = lab
            while stack:
                cy, cx = stack.pop()
                # 4-neighborhood
                ny1, ny2 = cy - 1, cy + 1
                nx1, nx2 = cx - 1, cx + 1
                if ny1 >= 0 and mask[ny1, cx] and labels[ny1, cx] == 0:
                    labels[ny1, cx] = lab
                    stack.append((ny1, cx))
                if ny2 < h and mask[ny2, cx] and labels[ny2, cx] == 0:
                    labels[ny2, cx] = lab
                    stack.append((ny2, cx))
                if nx1 >= 0 and mask[cy, nx1] and labels[cy, nx1] == 0:
                    labels[cy, nx1] = lab
                    stack.append((cy, nx1))
                if nx2 < w and mask[cy, nx2] and labels[cy, nx2] == 0:
                    labels[cy, nx2] = lab
                    stack.append((cy, nx2))
        return labels
