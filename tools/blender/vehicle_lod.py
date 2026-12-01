"""Export a shared pivot hierarchy with an independently compressed simplified mesh set."""
from pathlib import Path

import bpy


def triangles(obj):
    obj.data.calc_loop_triangles()
    return len(obj.data.loop_triangles)


def export_vehicle(collection, path, budget, instances, protected=(), simplified_meshes=None):
    path = Path(path)
    options = dict(export_format='GLB', collection=collection.name, export_yup=True,
                   export_animations=False, export_extras=True, export_meshopt_compression_enable=True)
    bpy.ops.export_scene.gltf(filepath=str(path), **options)
    path = path.with_name(f'{path.stem}-lod1.glb')

    simplified_meshes = simplified_meshes or {}
    keep = {*protected, *simplified_meshes}
    meshes = [obj for obj in collection.objects if obj.type == 'MESH']
    keep.update(obj.name for obj in meshes if any(mat and mat.diffuse_color[3] < 1 for mat in obj.data.materials))
    original = {obj: obj.data for obj in meshes if obj.name in simplified_meshes}
    modifiers = []
    try:
        for obj in original:
            obj.data = simplified_meshes[obj.name]
        fixed = sum(triangles(obj) * instances.get(obj.name, 1) for obj in meshes if obj.name in keep)
        reducible = sum(triangles(obj) * instances.get(obj.name, 1) for obj in meshes if obj.name not in keep)
        # Leave headroom for small disconnected details whose topology limits the achievable ratio.
        ratio = min(1, max(0.06, (budget * 0.87 - fixed) / max(1, reducible)))
        for obj in meshes:
            if obj.name in keep or triangles(obj) <= 8:
                continue
            modifier = obj.modifiers.new('LOD1', 'DECIMATE')
            modifier.ratio = ratio
            modifier.use_collapse_triangulate = True
            modifiers.append((obj, modifier))
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        total = sum(triangles(obj.evaluated_get(depsgraph)) * instances.get(obj.name, 1) for obj in meshes)
        if total > budget:
            raise RuntimeError(f'{path.name} is {total} triangles with instances (budget {budget})')
        print(f'{path.name}: {total} triangles with instances', flush=True)
        bpy.ops.export_scene.gltf(filepath=str(path), export_apply=True, **options)
    finally:
        for obj, modifier in modifiers:
            obj.modifiers.remove(modifier)
        for obj, mesh in original.items():
            obj.data = mesh
