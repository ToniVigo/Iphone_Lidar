from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
from skimage.measure import marching_cubes

try:
    from .glb_writer import pack_glb_mesh
except ImportError:
    from glb_writer import pack_glb_mesh


@dataclass
class TrackedInstance3D:
    track_id: int
    class_name: str
    confidence: float
    vote_count: int
    voxel_keys: set[int]
    centroid: np.ndarray
    bbox_min: np.ndarray
    bbox_max: np.ndarray
    color_rgb: tuple[int, int, int]


def _pack_key(ix: int, iy: int, iz: int) -> int:
    # 21-bit signed-safe packing with +2^20 offset (reversible), stored as int64.
    off = 1 << 20
    return ((int(ix) + off) & ((1 << 21) - 1)) | (((int(iy) + off) & ((1 << 21) - 1)) << 21) | (((int(iz) + off) & ((1 << 21) - 1)) << 42)


def _unpack_key(key: int) -> tuple[int, int, int]:
    mask = (1 << 21) - 1
    off = 1 << 20
    return int((key & mask) - off), int(((key >> 21) & mask) - off), int(((key >> 42) & mask) - off)


def _deterministic_color(track_id: int) -> tuple[int, int, int]:
    rng = np.random.default_rng(track_id * 97 + 13)
    c = rng.integers(60, 236, size=3)
    return int(c[0]), int(c[1]), int(c[2])


class SemanticTSDFVolume:
    def __init__(self, voxel_size: float = 0.025, trunc_dist: float = 0.075, max_voxels: int = 250000):
        self.voxel_size = float(voxel_size)
        self.trunc_dist = float(trunc_dist)
        self.max_voxels = int(max_voxels)
        self._key_to_idx: dict[int, int] = {}
        self._keys: list[int] = []
        self._tsdf = np.empty(0, dtype=np.float32)
        self._weight = np.empty(0, dtype=np.float32)
        self._color = np.empty((0, 3), dtype=np.float32)
        self._inst_id = np.empty(0, dtype=np.int32)
        self._inst_vote = np.empty(0, dtype=np.float32)
        self._instances: dict[int, TrackedInstance3D] = {}
        self._next_track_id = 1

    def _voxel_origin(self, ix: int, iy: int, iz: int) -> np.ndarray:
        vs = self.voxel_size
        return np.array([(ix + 0.5) * vs, (iy + 0.5) * vs, (iz + 0.5) * vs], dtype=np.float32)

    def _ensure_voxel(self, key: int) -> int | None:
        idx = self._key_to_idx.get(key)
        if idx is not None:
            return idx
        if len(self._keys) >= self.max_voxels:
            return None
        idx = len(self._keys)
        self._key_to_idx[key] = idx
        self._keys.append(key)
        self._tsdf = np.concatenate([self._tsdf, np.array([1.0], dtype=np.float32)])
        self._weight = np.concatenate([self._weight, np.array([0.0], dtype=np.float32)])
        self._color = np.concatenate([self._color, np.zeros((1, 3), dtype=np.float32)], axis=0)
        self._inst_id = np.concatenate([self._inst_id, np.array([-1], dtype=np.int32)])
        self._inst_vote = np.concatenate([self._inst_vote, np.array([0.0], dtype=np.float32)])
        return idx

    def integrate_frame(
        self,
        rgb_uint8: np.ndarray,
        depth_metric: np.ndarray,
        photometric_mask: np.ndarray,
        photometric_weights: np.ndarray,
        intrinsics: dict,
        camera_to_world: np.ndarray,
        detections: list[Any],
    ) -> None:
        fx, fy, cx, cy = float(intrinsics["fx"]), float(intrinsics["fy"]), float(intrinsics["cx"]), float(intrinsics["cy"])
        T = np.asarray(camera_to_world, dtype=np.float32)
        R, t = T[:3, :3], T[:3, 3]
        h, w = depth_metric.shape[:2]
        stride = 3
        valid = photometric_mask.astype(bool) & (depth_metric >= 0.2) & (depth_metric <= 6.0)
        ys = np.arange(0, h, stride)
        xs = np.arange(0, w, stride)
        gy, gx = np.meshgrid(ys, xs, indexing="ij")
        sel = valid[gy, gx]
        vv, uu = gy[sel], gx[sel]
        if vv.size == 0:
            return
        d = depth_metric[vv, uu].astype(np.float32)
        pw = photometric_weights[vv, uu].astype(np.float32)
        cols = rgb_uint8[vv, uu].astype(np.float32)
        # ARKit landscapeRight camera-space convention (as specified) + world transform.
        p_cam = np.stack([(uu - cx) * d / fx, -((vv - cy) * d / fy), -d], axis=1).astype(np.float32)
        p_world = (R @ p_cam.T).T + t
        rays = p_world - t[None, :]
        ray_dir = rays / (np.linalg.norm(rays, axis=1, keepdims=True) + 1e-8)
        steps = np.arange(-self.trunc_dist, self.trunc_dist + 1e-6, self.voxel_size, dtype=np.float32)
        det_masks = [(det, np.asarray(getattr(det, "mask")).astype(bool)) for det in detections if getattr(det, "mask", None) is not None]
        frame_inst_voxels: dict[int, set[int]] = {id(det): set() for det, _ in det_masks}

        for i in range(p_world.shape[0]):
            pi, di, wi, ci, ui, vi = p_world[i], float(d[i]), float(max(0.05, pw[i])), cols[i], int(uu[i]), int(vv[i])
            sample_pts = pi[None, :] + ray_dir[i][None, :] * steps[:, None]
            vox = np.floor(sample_pts / self.voxel_size).astype(np.int32)
            seen: set[int] = set()
            for j in range(vox.shape[0]):
                key = _pack_key(int(vox[j, 0]), int(vox[j, 1]), int(vox[j, 2]))
                if key in seen:
                    continue
                seen.add(key)
                idx = self._ensure_voxel(key)
                if idx is None:
                    continue
                s = float(steps[j])
                sdf = float(np.clip((di - (di + s)) / self.trunc_dist, -1.0, 1.0))
                w_old = float(self._weight[idx])
                w_new = w_old + wi
                self._tsdf[idx] = (self._tsdf[idx] * w_old + sdf * wi) / max(w_new, 1e-8)
                self._color[idx] = (self._color[idx] * w_old + ci * wi) / max(w_new, 1e-8)
                self._weight[idx] = min(w_new, 64.0)
                if abs(sdf) < 0.6:
                    for det, m in det_masks:
                        if vi < m.shape[0] and ui < m.shape[1] and m[vi, ui]:
                            frame_inst_voxels[id(det)].add(key)
                            conf = float(getattr(det, "confidence", 0.5))
                            if conf >= float(self._inst_vote[idx]):
                                self._inst_vote[idx] = conf

        for det, _ in det_masks:
            vox_keys = frame_inst_voxels.get(id(det), set())
            if not vox_keys:
                continue
            class_name = str(getattr(det, "class_name", "objeto"))
            conf = float(getattr(det, "confidence", 0.5))
            best_id, best_overlap = None, 0.0
            for tid, inst in self._instances.items():
                if inst.class_name != class_name:
                    continue
                inter = len(vox_keys & inst.voxel_keys)
                if inter == 0:
                    continue
                overlap = inter / max(1, min(len(vox_keys), len(inst.voxel_keys)))
                if overlap > best_overlap:
                    best_id, best_overlap = tid, overlap
            if best_id is None or best_overlap < 0.12:
                best_id = self._next_track_id
                self._next_track_id += 1
                self._instances[best_id] = TrackedInstance3D(
                    track_id=best_id, class_name=class_name, confidence=conf, vote_count=0,
                    voxel_keys=set(), centroid=np.zeros(3, dtype=np.float32),
                    bbox_min=np.zeros(3, dtype=np.float32), bbox_max=np.zeros(3, dtype=np.float32),
                    color_rgb=_deterministic_color(best_id),
                )
            inst = self._instances[best_id]
            inst.voxel_keys |= vox_keys
            inst.vote_count += 1
            inst.confidence = max(inst.confidence, conf)
            for key in vox_keys:
                idx = self._key_to_idx.get(key)
                if idx is not None:
                    self._inst_id[idx] = int(best_id)
                    self._inst_vote[idx] = max(float(self._inst_vote[idx]), conf)

    def _nearest_color(self, points: np.ndarray, ref_points: np.ndarray, ref_colors: np.ndarray) -> np.ndarray:
        # Chunked nearest-neighbor color lookup to avoid large temporary matrices.
        out = np.zeros((points.shape[0], 3), dtype=np.uint8)
        for i in range(0, points.shape[0], 512):
            chunk = points[i : i + 512]
            d2 = np.sum((chunk[:, None, :] - ref_points[None, :, :]) ** 2, axis=2)
            nn = np.argmin(d2, axis=1)
            out[i : i + chunk.shape[0]] = np.clip(ref_colors[nn], 0, 255).astype(np.uint8)
        return out

    def _fallback_surface_mesh(self, surf_keys: list[int]) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        # Simple axis-aligned quads per surface voxel (cheap fallback).
        verts: list[list[float]] = []
        faces: list[list[int]] = []
        cols: list[list[int]] = []
        s = self.voxel_size * 0.5
        for key in surf_keys[:4000]:
            idx = self._key_to_idx[key]
            ix, iy, iz = _unpack_key(key)
            c = self._voxel_origin(ix, iy, iz)
            col = np.clip(self._color[idx], 0, 255).astype(np.uint8).tolist()
            # +Y quad (visible in Y-up scenes)
            base = len(verts)
            verts.extend([
                (c + np.array([-s, s, -s], dtype=np.float32)).tolist(),
                (c + np.array([s, s, -s], dtype=np.float32)).tolist(),
                (c + np.array([s, s, s], dtype=np.float32)).tolist(),
                (c + np.array([-s, s, s], dtype=np.float32)).tolist(),
            ])
            faces.extend([[base, base + 1, base + 2], [base, base + 2, base + 3]])
            cols.extend([col, col, col, col])
        if not verts:
            return np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint32), np.zeros((0, 3), np.uint8)
        return np.asarray(verts, np.float32), np.asarray(faces, np.uint32), np.asarray(cols, np.uint8)

    def extract_glb_and_instances(self) -> tuple[bytes, list[dict[str, Any]], dict[str, Any]]:
        valid_idx = np.where(self._weight > 0.2)[0]
        if valid_idx.size == 0:
            glb = pack_glb_mesh(np.zeros((0, 3), np.float32), np.zeros((0, 3), np.uint32), None)
            return glb, [], {"voxelCount": 0, "vertexCount": 0, "faceCount": 0, "instanceCount": 0}

        vox_ijk = np.array([_unpack_key(self._keys[i]) for i in valid_idx], dtype=np.int32)
        vmin = vox_ijk.min(axis=0)
        vmax = vox_ijk.max(axis=0)
        size_cells = (vmax - vmin + 1).astype(np.int32)
        step = int(np.ceil(float(size_cells.max()) / 144.0)) if size_cells.max() > 144 else 1
        grid_shape = tuple(int(min(144, int(np.ceil(size_cells[d] / step)))) for d in range(3))
        grid = np.ones(grid_shape, dtype=np.float32)  # outside surface
        color_grid = np.zeros(grid_shape + (3,), dtype=np.float32)
        seen_grid = np.zeros(grid_shape, dtype=bool)

        for idx in valid_idx:
            ix, iy, iz = _unpack_key(self._keys[idx])
            gx = min(grid_shape[0] - 1, (int(ix) - int(vmin[0])) // step)
            gy = min(grid_shape[1] - 1, (int(iy) - int(vmin[1])) // step)
            gz = min(grid_shape[2] - 1, (int(iz) - int(vmin[2])) // step)
            tsdf = float(self._tsdf[idx])
            if (not seen_grid[gx, gy, gz]) or (abs(tsdf) < abs(grid[gx, gy, gz])):
                grid[gx, gy, gz] = tsdf
                color_grid[gx, gy, gz] = self._color[idx]
                seen_grid[gx, gy, gz] = True

        vertices = np.zeros((0, 3), np.float32)
        faces = np.zeros((0, 3), np.uint32)
        colors_u8 = np.zeros((0, 3), np.uint8)
        spacing = (self.voxel_size * step, self.voxel_size * step, self.voxel_size * step)
        origin = self._voxel_origin(int(vmin[0]), int(vmin[1]), int(vmin[2]))
        try:
            if np.any(grid < 0.0) and np.any(grid > 0.0):
                verts, fcs, _, _ = marching_cubes(grid, level=0.0, spacing=spacing)
                vertices = verts.astype(np.float32) + origin[None, :]
                faces = fcs.astype(np.uint32)
                ref_pts = (np.argwhere(seen_grid).astype(np.float32) * np.array(spacing, dtype=np.float32)) + origin[None, :]
                ref_cols = color_grid[seen_grid]
                if ref_pts.size > 0 and vertices.size > 0:
                    colors_u8 = self._nearest_color(vertices, ref_pts, ref_cols)
                elif vertices.size > 0:
                    colors_u8 = np.full((vertices.shape[0], 3), 180, dtype=np.uint8)
        except Exception:
            vertices = np.zeros((0, 3), np.float32)
            faces = np.zeros((0, 3), np.uint32)

        if vertices.size == 0 or faces.size == 0:
            surf_keys = [self._keys[i] for i in valid_idx if abs(float(self._tsdf[i])) < 0.45]
            vertices, faces, colors_u8 = self._fallback_surface_mesh(surf_keys)
            if vertices.size > 0 and colors_u8.size == 0:
                colors_u8 = np.full((vertices.shape[0], 3), 180, dtype=np.uint8)

        glb = pack_glb_mesh(vertices, faces, colors_u8 if colors_u8.size else None)

        instances_out: list[dict[str, Any]] = []
        for inst in self._instances.values():
            if len(inst.voxel_keys) < 6:
                continue
            pts = np.array([self._voxel_origin(*_unpack_key(k)) for k in inst.voxel_keys], dtype=np.float32)
            bmin = pts.min(axis=0)
            bmax = pts.max(axis=0)
            centroid = pts.mean(axis=0)
            dims = np.maximum(bmax - bmin, self.voxel_size)
            instances_out.append({
                "label": inst.class_name,
                "confidence": float(np.clip(inst.confidence, 0.0, 1.0)),
                "centroid": [float(centroid[0]), float(centroid[1]), float(centroid[2])],
                "dimensions": [float(dims[0]), float(dims[1]), float(dims[2])],
                "boundingBox": {"min": [float(bmin[0]), float(bmin[1]), float(bmin[2])], "max": [float(bmax[0]), float(bmax[1]), float(bmax[2])]},
                "voxelCount": int(len(inst.voxel_keys)),
            })

        stats = {
            "voxelCount": int(valid_idx.size),
            "vertexCount": int(vertices.shape[0]),
            "faceCount": int(faces.shape[0]),
            "instanceCount": int(len(instances_out)),
        }
        return glb, instances_out, stats