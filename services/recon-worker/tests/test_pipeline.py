from __future__ import annotations

import sys
import unittest
from pathlib import Path

import numpy as np


# Add worker src to path for direct module imports.
SRC_DIR = Path(__file__).resolve().parents[1] / "src"
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from depth_estimator import MonocularDepthEstimator  # noqa: E402
from photometric import compute_photometric_mask  # noqa: E402
from semantic_tsdf import SemanticTSDFVolume  # noqa: E402
from worker import _instances_to_api_payload  # noqa: E402


class PhotometricMaskTests(unittest.TestCase):
    def test_discards_underexposed_and_overexposed_pixels(self) -> None:
        # 10x10 image: left column underexposed, right column overexposed, middle valid.
        rgb = np.full((10, 10, 3), 120, dtype=np.uint8)
        rgb[:, 0, :] = 5      # < 10% luminance -> should be discarded
        rgb[:, -1, :] = 250   # > 95% luminance -> should be discarded

        valid_mask, weight_map, valid_ratio = compute_photometric_mask(rgb)

        self.assertEqual(valid_mask.shape, (10, 10))
        self.assertFalse(bool(valid_mask[5, 0]))
        self.assertFalse(bool(valid_mask[5, -1]))
        self.assertTrue(bool(valid_mask[5, 5]))

        # Discarded pixels must have zero weight.
        self.assertEqual(float(weight_map[5, 0]), 0.0)
        self.assertEqual(float(weight_map[5, -1]), 0.0)
        self.assertGreater(float(weight_map[5, 5]), 0.0)

        # Ratio should reflect that 20% of pixels were invalid.
        self.assertGreater(valid_ratio, 0.7)
        self.assertLess(valid_ratio, 0.9)


class DepthCalibrationTests(unittest.TestCase):
    def test_calibrate_metric_depth_recovers_scale_on_arkit_y_up_points(self) -> None:
        h, w = 96, 128
        fx, fy = 100.0, 100.0
        cx, cy = 64.0, 48.0
        intrinsics = {"fx": fx, "fy": fy, "cx": cx, "cy": cy}

        # Identity camera-to-world (row-major): camera at origin, ARKit Y-up looking to -Z.
        camera_to_world = np.eye(4, dtype=np.float32).reshape(-1).tolist()

        # Build a synthetic relative depth map with spatial variation.
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
        rel_pred = (0.4 + 0.003 * xx + 0.002 * yy).astype(np.float32)
        valid_mask = np.ones((h, w), dtype=bool)

        # Create synthetic ARKit feature points (world meters, Y-up) that project to known pixels.
        # Projection convention (matches estimator):
        #   p_ar = w2c @ [x,y,z,1]; z_cv = -p_ar[2]
        #   u = fx * (p_ar[0] / z_cv) + cx
        #   v = fy * (-p_ar[1] / z_cv) + cy
        # For identity camera, p_ar == world point and z_world = -z_cv.
        pixels = [
            (32, 24),
            (64, 24),
            (96, 24),
            (32, 48),
            (64, 48),
            (96, 48),
            (32, 72),
            (64, 72),
            (96, 72),
        ]
        z_cvs = [1.2, 1.5, 1.8, 1.4, 1.6, 2.0, 1.3, 1.7, 2.2]
        feature_points = []
        expected_metric = []
        for (u, v), z_cv in zip(pixels, z_cvs):
            x_w = (u - cx) * z_cv / fx
            y_w = -((v - cy) * z_cv / fy)
            z_w = -z_cv  # in front of camera (-Z)
            feature_points.append({"x": float(x_w), "y": float(y_w), "z": float(z_w)})
            expected_metric.append((u, v, z_cv))

        estimator = MonocularDepthEstimator(model_cache_dir=None, depth_onnx_url=None)
        metric_depth, (scale, shift) = estimator.calibrate_metric_depth(
            rel_pred=rel_pred,
            valid_mask=valid_mask,
            intrinsics=intrinsics,
            camera_to_world=camera_to_world,
            feature_points=feature_points,
            prev_scale_shift=None,
        )

        self.assertEqual(metric_depth.shape, rel_pred.shape)
        self.assertTrue(np.isfinite(metric_depth).all())
        self.assertGreater(float(scale), 0.0)
        self.assertTrue(np.isfinite(float(shift)))

        # Calibrated depth at sampled pixels should be close to ground-truth z_cv.
        errors = []
        for u, v, z_cv in expected_metric:
            pred_z = float(metric_depth[v, u])
            errors.append(abs(pred_z - z_cv))
        mean_abs_error = float(np.mean(errors))
        self.assertLess(mean_abs_error, 0.25, f"mean abs depth error too high: {mean_abs_error:.4f}m")


class SemanticTSDFPipelineTests(unittest.TestCase):
    def test_integrates_three_views_and_exports_glb_with_metric_instances(self) -> None:
        h, w = 72, 96
        fx, fy = 80.0, 80.0
        cx, cy = w / 2.0, h / 2.0
        intrinsics = {"fx": fx, "fy": fy, "cx": cx, "cy": cy}

        volume = SemanticTSDFVolume(voxel_size=0.05, trunc_dist=0.10, max_voxels=120000)

        # Synthetic illuminated object: a small patch around image center, 1.2m in front.
        yy, xx = np.mgrid[0:h, 0:w]
        obj_mask = (np.abs(xx - cx) <= 10) & (np.abs(yy - cy) <= 8)

        class _Det:
            def __init__(self, mask: np.ndarray):
                self.mask = mask
                self.class_name = "objeto_iluminado"
                self.confidence = 0.9

        # Three camera poses around the object (Y-up, looking to -Z in camera space).
        # Object is placed near world (0, 0, -1.2) in front of the identity camera.
        poses = [
            np.eye(4, dtype=np.float32),
            np.array(
                [
                    [0.9961947, 0.0, 0.08715574, 0.10],
                    [0.0, 1.0, 0.0, 0.0],
                    [-0.08715574, 0.0, 0.9961947, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                dtype=np.float32,
            ),
            np.array(
                [
                    [0.9961947, 0.0, -0.08715574, -0.10],
                    [0.0, 1.0, 0.0, 0.0],
                    [0.08715574, 0.0, 0.9961947, 0.0],
                    [0.0, 0.0, 0.0, 1.0],
                ],
                dtype=np.float32,
            ),
        ]

        for cam_to_world in poses:
            rgb = np.zeros((h, w, 3), dtype=np.uint8)
            rgb[obj_mask] = np.array([210, 180, 120], dtype=np.uint8)  # illuminated object
            rgb[~obj_mask] = np.array([5, 5, 5], dtype=np.uint8)        # dark background

            depth = np.full((h, w), 1.2, dtype=np.float32)
            photometric_mask = np.zeros((h, w), dtype=bool)
            photometric_mask[obj_mask] = True
            photometric_weights = np.zeros((h, w), dtype=np.float32)
            photometric_weights[obj_mask] = 1.0

            volume.integrate_frame(
                rgb_uint8=rgb,
                depth_metric=depth,
                photometric_mask=photometric_mask,
                photometric_weights=photometric_weights,
                intrinsics=intrinsics,
                camera_to_world=cam_to_world,
                detections=[_Det(obj_mask.copy())],
            )

        glb_bytes, raw_instances, stats = volume.extract_glb_and_instances()

        self.assertIsInstance(glb_bytes, (bytes, bytearray))
        self.assertGreater(len(glb_bytes), 20)
        self.assertEqual(bytes(glb_bytes)[:4], b"glTF")

        # The TSDF should have integrated voxels and produce a mesh.
        self.assertGreater(int(stats.get("voxelCount", 0)), 0)
        self.assertGreater(int(stats.get("vertexCount", 0)), 0)
        self.assertGreater(int(stats.get("faceCount", 0)), 0)

        # Instances should be present and have metric bounding boxes.
        self.assertIsInstance(raw_instances, list)
        self.assertGreater(len(raw_instances), 0)
        inst = raw_instances[0]
        bbox = inst["boundingBox"]
        self.assertIn("min", bbox)
        self.assertIn("max", bbox)
        min_pt = bbox["min"]
        max_pt = bbox["max"]
        # Bounding box should be metric and non-degenerate.
        dims = [float(max_pt[i]) - float(min_pt[i]) for i in range(3)]
        self.assertTrue(all(d >= 0.0 for d in dims))
        self.assertGreater(max(dims), 0.01)
        self.assertLess(max(dims), 2.0)

        # Validate _instances_to_api_payload output has boundingBox with min, max, size.
        api_payload = _instances_to_api_payload(volume)
        inst_with_bb = next((i for i in api_payload if "boundingBox" in i), None)
        self.assertIsNotNone(inst_with_bb, "Expected at least one instance with boundingBox in API payload")
        bb = inst_with_bb["boundingBox"]
        self.assertIn("min", bb)
        self.assertIn("max", bb)
        self.assertIn("size", bb)
        for key in ("min", "max", "size"):
            for axis in ("x", "y", "z"):
                self.assertIn(axis, bb[key], f"boundingBox.{key} missing axis '{axis}'")


if __name__ == "__main__":
    unittest.main()
