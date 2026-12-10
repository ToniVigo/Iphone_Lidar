from __future__ import annotations

import numpy as np


def compute_photometric_mask(
    rgb_uint8: np.ndarray,
    low_thresh: float = 0.10,
    high_thresh: float = 0.95,
) -> tuple[np.ndarray, np.ndarray, float]:
    """Compute a photometric validity mask and weight map from an RGB frame.

    Luminance is computed as Y = (0.299 * R + 0.587 * G + 0.114 * B) / 255.0.
    Pixels below low_thresh are treated as underexposed and pixels above
    high_thresh as overexposed (e.g. flashlight blowout) and are discarded.

    Returns:
        valid_mask: bool array (H, W) where pixels are photometrically usable.
        weight_map: float32 array (H, W) with 0 outside valid_mask and higher
            weights toward mid exposure and the frame center (beam proxy).
        valid_ratio: fraction of valid pixels in [0, 1].
    """
    if rgb_uint8.ndim != 3 or rgb_uint8.shape[2] != 3:
        raise ValueError("rgb_uint8 must be an (H, W, 3) uint8 array")

    rgb = rgb_uint8.astype(np.float32)
    y = (0.299 * rgb[..., 0] + 0.587 * rgb[..., 1] + 0.114 * rgb[..., 2]) / 255.0
    y = np.clip(y, 0.0, 1.0).astype(np.float32)

    valid_mask = (y >= float(low_thresh)) & (y <= float(high_thresh))

    # Exposure weight: peak at mid exposure, falling to 0 at thresholds.
    mid = 0.5 * (float(low_thresh) + float(high_thresh))
    half_range = max(0.5 * (float(high_thresh) - float(low_thresh)), 1e-6)
    exposure_w = 1.0 - np.abs(y - mid) / half_range
    exposure_w = np.clip(exposure_w, 0.0, 1.0).astype(np.float32)

    # Center/beam weight: radial falloff from image center (flashlight proxy).
    h, w = y.shape
    yy, xx = np.indices((h, w), dtype=np.float32)
    cy = (h - 1) * 0.5
    cx = (w - 1) * 0.5
    # Normalize radius by half-diagonal so corners are ~1.
    denom = np.sqrt(cx * cx + cy * cy)
    if denom < 1e-6:
        radial = np.zeros((h, w), dtype=np.float32)
    else:
        r = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2) / denom
        radial = np.clip(1.0 - r, 0.0, 1.0).astype(np.float32)
    # Keep a floor so off-center but well-exposed pixels are not zeroed.
    center_w = (0.35 + 0.65 * radial).astype(np.float32)

    weight_map = (exposure_w * center_w).astype(np.float32)
    weight_map = np.where(valid_mask, weight_map, 0.0).astype(np.float32)
    # Normalize to [0, 1] for stable downstream use.
    max_w = float(weight_map.max())
    if max_w > 1e-8:
        weight_map = (weight_map / max_w).astype(np.float32)

    valid_ratio = float(np.mean(valid_mask))
    return valid_mask, weight_map, valid_ratio
