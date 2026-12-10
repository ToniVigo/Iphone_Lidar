"""glTF 2.0 binary (.glb) writer for 3D meshes with Y-up and metric scaling."""
import json
import struct
import numpy as np


def compute_vertex_normals(vertices: np.ndarray, faces: np.ndarray) -> np.ndarray:
    """Compute vertex normals by accumulating face normals via cross product."""
    n_vertices = len(vertices)
    normals = np.zeros((n_vertices, 3), dtype=np.float32)
    
    if n_vertices == 0 or len(faces) == 0:
        return normals
    
    v0 = vertices[faces[:, 0]].astype(np.float32)
    v1 = vertices[faces[:, 1]].astype(np.float32)
    v2 = vertices[faces[:, 2]].astype(np.float32)
    
    # Compute face normals: (v1 - v0) x (v2 - v0)
    face_normals = np.cross(v1 - v0, v2 - v0)
    
    # Accumulate face normals to vertices using advanced indexing
    np.add.at(normals, faces.reshape(-1), face_normals)
    
    # Normalize with epsilon to avoid division by zero
    eps = 1e-8
    raw_lengths = np.sqrt(np.sum(normals ** 2, axis=1, keepdims=True))
    zero_mask = (raw_lengths.flatten() < eps)
    normals = normals / (raw_lengths + eps)
    
    # For degenerate vertices (zero length), set to Y-up
    if np.any(zero_mask):
        normals[zero_mask] = np.array([0.0, 1.0, 0.0], dtype=np.float32)
    
    return normals.astype(np.float32)


def pack_glb_mesh(
    vertices: np.ndarray,
    faces: np.ndarray,
    colors_rgb: np.ndarray | None = None
) -> bytes:
    """Pack a 3D mesh into a glTF 2.0 binary (.glb) file.
    
    Args:
        vertices: Array of shape (N, 3) float32 for XYZ coordinates in meters.
        faces: Array of shape (M, 3) int/uint32 for triangle indices.
        colors_rgb: Optional array of shape (N, 3) float32 for vertex colors in [0.0, 1.0].
    
    Returns:
        bytes: Binary .glb file content.
    """
    # Handle empty mesh case - create minimal valid glb
    if len(vertices) == 0 or len(faces) == 0:
        vertices = np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], dtype=np.float32)
        faces = np.array([[0, 1, 2]], dtype=np.uint32)
        colors_rgb = None
    
    # Ensure correct dtypes
    vertices = np.asarray(vertices, dtype=np.float32).reshape(-1, 3)
    faces = np.asarray(faces, dtype=np.uint32).reshape(-1, 3)
    
    # Compute normals
    normals = compute_vertex_normals(vertices, faces)
    
    # Flatten indices for accessor
    indices = faces.reshape(-1).astype(np.uint32)
    
    # Compute bounding box for POSITION accessor
    min_pos = vertices.min(axis=0).tolist()
    max_pos = vertices.max(axis=0).tolist()
    
    # Build buffer data
    position_data = vertices.tobytes()
    normal_data = normals.tobytes()
    index_data = indices.tobytes()
    
    if colors_rgb is not None and len(colors_rgb) > 0:
        colors_rgb = np.asarray(colors_rgb, dtype=np.float32).reshape(-1, 3)
        if colors_rgb.dtype == np.uint8 or np.max(colors_rgb) > 1.0:
            colors_rgb = np.clip(colors_rgb / 255.0, 0.0, 1.0)
        color_data = colors_rgb.tobytes()
    else:
        color_data = b''
    
    # Calculate offsets and create bin chunk
    pos_offset = 0
    norm_offset = len(position_data)
    idx_offset = norm_offset + len(normal_data)
    col_offset = idx_offset + len(index_data)
    
    bin_parts = [position_data, normal_data, index_data]
    if color_data:
        bin_parts.append(color_data)
    bin_bytes = b''.join(bin_parts)
    
    # Pad bin chunk to 4-byte boundary
    bin_padding = (4 - (len(bin_bytes) % 4)) % 4
    bin_padded = bin_bytes + (b'\x00' * bin_padding)
    bin_chunk_length = len(bin_padded)
    
    # Build bufferViews
    byte_length = len(bin_padded)
    
    has_colors = bool(color_data)
    
    buffer_views = [
        {
            "buffer": 0,
            "byteOffset": pos_offset,
            "byteLength": len(position_data)
        },
        {
            "buffer": 0,
            "byteOffset": norm_offset,
            "byteLength": len(normal_data)
        },
        {
            "buffer": 0,
            "byteOffset": idx_offset,
            "byteLength": len(index_data)
        }
    ]
    
    if has_colors:
        buffer_views.append({
            "buffer": 0,
            "byteOffset": col_offset,
            "byteLength": len(color_data)
        })
    
    # Build accessors
    accessors = [
        {
            "bufferView": 0,
            "byteOffset": 0,
            "componentType": 5126,
            "count": len(vertices),
            "type": "VEC3",
            "min": min_pos,
            "max": max_pos
        },
        {
            "bufferView": 1,
            "byteOffset": 0,
            "componentType": 5126,
            "count": len(vertices),
            "type": "VEC3"
        },
        {
            "bufferView": 2,
            "byteOffset": 0,
            "componentType": 5125,
            "count": len(indices),
            "type": "SCALAR"
        }
    ]
    
    if has_colors:
        accessors.append({
            "bufferView": 3,
            "byteOffset": 0,
            "componentType": 5126,
            "count": len(vertices),
            "type": "VEC3"
        })
    
    # Build material
    material = {
        "pbrMetallicRoughness": {
            "metallicFactor": 0.0,
            "roughnessFactor": 1.0
        },
        "doubleSided": True
    }
    
    # Build mesh primitive
    attributes = {
        "POSITION": 0,
        "NORMAL": 1
    }
    if has_colors:
        attributes["COLOR_0"] = 3
    
    primitive = {
        "attributes": attributes,
        "indices": 2,
        "material": 0
    }
    
    mesh = {
        "primitives": [primitive],
        "name": "mesh"
    }
    
    # Build glTF JSON structure
    gltf = {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"mesh": 0}],
        "meshes": [mesh],
        "materials": [material],
        "buffers": [{"byteLength": byte_length}],
        "bufferViews": buffer_views,
        "accessors": accessors
    }
    
    # Serialize JSON and pad to 4-byte boundary
    json_bytes = json.dumps(gltf, separators=(',', ':'), indent=None).encode('utf-8')
    json_padding = (4 - (len(json_bytes) % 4)) % 4
    json_padded = json_bytes + (b' ' * json_padding)
    
    # Pack binary glb
    # Header: magic (uint32) = 0x46546C67, version (uint32) = 2, total_length (uint32)
    total_length = 12 + 8 + len(json_padded) + 8 + bin_chunk_length
    header = struct.pack("<III", 0x46546C67, 2, total_length)
    
    # JSON chunk: chunkLength (uint32), chunkType (uint32) = 0x4E4F534A, data
    json_chunk = struct.pack("<II", len(json_padded), 0x4E4F534A) + json_padded
    
    # BIN chunk: chunkLength (uint32), chunkType (uint32) = 0x004E4942, data
    bin_chunk = struct.pack("<II", bin_chunk_length, 0x004E4942) + bin_padded
    
    return header + json_chunk + bin_chunk