"""Build the ten-tyre dump truck and export both game detail levels."""
from math import pi, sin, cos
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (CHROME, FRAME, IVORY, RED, RUBBER, STEEL, Mesh,
                          blender_point, material, pivot, truck_wheel)
from road_truck import front_apron, truck_cab
from vehicle_lod import export_vehicle, triangles


CAB = 0xB76340
ROOF = 0xD29674
TRIM = 0x46484A
BODY = 0xA58348
EDGE = 0xBE9B61
DARK = 0x82633A
LINER = 0x756A56
HINGE = (0, 1.54, -3.77)
GATE = (0, 1.39, -0.34)
GATE_START, GATE_OPEN, GATE_SWING = 0.20, 0.61, 2.40
OUTLET = (0, 0.15, -0.29)
RAM_BASE = (0, 0.64, 1.94)
RAM_TOP = (0, -0.27, 4.70)
AXLES = (2.79, -1.40, -2.75)
REAR_SOIL = -0.257


def cab_shapes(detail):
    cab, glass, apron, front = (Mesh() for _ in range(4))
    if detail:
        truck_cab(cab, glass, front, (CAB, ROOF, TRIM))
        front_apron(apron, TRIM)
        return cab, glass, apron, front
    truck_cab(Mesh(), glass, Mesh(), (CAB, ROOF, TRIM))
    cab.section((0, 1.55, 3.92), (2.34, 0.86, 2.04), 0.105, CAB)
    cab.box((0, 2.86, 3.80), (2.33, 0.22, 1.82), ROOF)
    cab.box((0, 2.37, 2.96), (2.27, 0.82, 0.125), CAB)
    cab.box((0, 1.51, 4.969), (1.47, 0.43, 0.10), FRAME)
    for y in (1.36, 1.51, 1.66):
        cab.box((0, y, 5.028), (1.35, 0.034, 0.031), STEEL)
    for s in (-1, 1):
        cab.cylinder((s * 1.06, 1.985, 4.87), (s * 1.09, 2.80, 4.62), 0.066, CAB, 5)
        cab.box((s * 1.14, 2.03, 3.86), (0.075, 0.078, 1.54), FRAME)
        cab.box((s * 1.15, 2.393, 3.06), (0.083, 0.86, 0.083), CAB)
        cab.box((s * 1.35, 2.36, 4.56), (0.115, 0.27, 0.15), FRAME)
        front.box((s * 1.005, 1.46, 5.016), (0.28, 0.14, 0.043), IVORY)
    cab.box((0, 1.95, 4.57), (2.08, 0.13, 0.40), FRAME)
    cab.box((-0.58, 1.92, 3.73), (0.32, 0.47, 0.23), 0xC3B54C)
    cab.box((-0.58, 2.16, 3.75), (0.19, 0.19, 0.19), 0xA88466)
    apron.section((0, 0.905, 4.632), (2.48, 0.65, 0.79), 0.056, TRIM)
    apron.box((0, 0.87, 5.039), (1.53, 0.14, 0.057), FRAME)
    for s in (-1, 1):
        apron.box((s * 1.138, 0.924, 2.88), (0.25, 0.075, 0.41), STEEL)
        apron.box((s * 1.17, 0.786, 2.85), (0.28, 0.061, 0.30), STEEL)
    return cab, glass, apron, front


def chassis(detail):
    body, rear = Mesh(), Mesh()
    add = body.section if detail else lambda at, size, _r, tint: body.box(at, size, tint)
    for s in (-1, 1):
        add((s * 0.62, 1.003, 0.01), (0.23, 0.31, 8.12), 0.044, FRAME)
        add((s * 0.813, 1.230, -2.067), (0.80, 0.116, 2.68), 0.037, RUBBER)
        add((s * 0.855, 0.764, -3.43), (0.73, 0.52, 0.06), 0.017, RUBBER)
        add((s * 1.007, 0.84, 0.68), (0.40, 0.48, 1.06), 0.052, TRIM)
        add((s * 1.084, 0.56, 0.58), (0.068, 0.09, 1.70), 0.016, FRAME)
        add((s * 0.66, 1.33, -3.78), (0.27, 0.45, 0.47), 0.061, FRAME)
        rear.box((s * 0.929, 1.041, -4.092), (0.242, 0.099, 0.063), RED)
        if detail:
            body.cylinder((s * 0.73, 1.54, -3.77), (s * 0.92, 1.54, -3.77), 0.095, STEEL, 10)
            body.box((s * 1.214, 0.89, 0.68), (0.039, 0.078, 0.30), STEEL)
            body.box((s * 1.226, 1.195, -1.5), (0.026, 0.048, 0.118), 0xC59148)
    add((0, 0.91, -4.02), (2.25, 0.207, 0.23), 0.044, TRIM)
    add((0, 0.74, -4.04), (1.88, 0.103, 0.16), 0.031, FRAME)
    add((0, 0.81, 1.94), (1.25, 0.29, 0.40), 0.041, FRAME)
    for s in (-1, 1):
        body.box((s * 0.22, 0.66, 1.94), (0.08, 0.27, 0.235), FRAME)
    if detail:
        for z in AXLES:
            body.cylinder((-0.91, 0.55, z), (0.91, 0.55, z), 0.087, FRAME, 8)
        body.box((0.11, 0.953, -4.15), (0.33, 0.092, 0.026), STEEL)
        body.cylinder((-1.07, 0.93, 1.91), (-1.07, 2.47, 1.91), 0.066, FRAME, 10)
        body.cylinder((-1.07, 1.85, 1.91), (-1.07, 2.61, 1.91), 0.074, STEEL, 8)
    return body, rear


def bed_shape(detail):
    mesh = Mesh()
    # Folded tub cross-section; the two steel faces share the top edge cap.
    profile = [(0.927, 0.105), (1.085, 0.345), (1.12, 1.345),
               (1.199, 1.34), (1.153, 0.318), (0.961, 0.024)]
    n = len(profile)
    for side in (-1, 1):
        contour = [(side * x, y, z) for z in (-0.285, 5.378) for x, y in profile]
        sides = [(i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n)]
        faces = [tuple(reversed(range(n))), tuple(range(n, 2 * n)), *sides]
        if side == 1:
            faces = [tuple(reversed(f)) for f in faces]
        mesh.add(contour, faces, [DARK, DARK, LINER, LINER, EDGE, BODY, DARK, DARK])
        if detail:
            for z in (0.56, 1.55, 2.57, 3.60, 4.63):
                # The tapered ribs bear on the outer sheet from lower flange to header.
                mesh.section((side * 1.17, 0.844, z), (0.114, 0.99, 0.125), 0.027, DARK)
            for z in (0.93, 1.98, 3.01, 4.06, 5.03):
                mesh.box((side * 1.144, 0.446, z), (0.039, 0.054, 0.156), 0xCFB985)
        else:
            for z in (0.77, 2.56, 4.40):
                mesh.box((side * 1.181, 0.844, z), (0.101, 0.95, 0.117), DARK)
        rail = (side * 1.155, 1.365, 2.56)
        if detail:
            mesh.section(rail, (0.182, 0.126, 5.76), 0.035, EDGE)
        else:
            mesh.box(rail, (0.182, 0.126, 5.76), EDGE)
        mesh.box((side * 0.68, -0.057, 2.21), (0.194, 0.22, 5.02), DARK)
    mesh.box((0, 0.051, 2.547), (1.88, 0.107, 5.664), LINER)
    mesh.box((0, 0.034, -0.271), (1.926, 0.079, 0.12), STEEL)
    mesh.section((0, 0.808, 5.383), (2.244, 1.58, 0.125), 0.090, BODY)
    mesh.section((0, 1.579, 5.60), (2.48, 0.156, 0.58), 0.048, EDGE)
    mesh.box((0, 1.662, 5.873), (2.36, 0.061, 0.103), DARK)
    mesh.box((0, -0.153, 4.70), (1.54, 0.16, 0.25), DARK)
    for s in (-1, 1):
        mesh.box((s * 0.17, -0.22, 4.70), (0.066, 0.24, 0.22), DARK)
        if detail:
            mesh.cylinder((s * 0.69, 1.42, 5.44), (s * 0.925, 1.51, 5.822), 0.066, DARK, 8)
            mesh.box((s * 1.203, 1.224, 4.32), (0.028, 0.073, 0.92), 0xC6AE7B)
    return mesh


def gate_shape(detail):
    mesh = Mesh()
    if detail:
        mesh.section((0, -0.666, -0.042), (2.21, 1.275, 0.095), 0.06, BODY)
        for x in (-0.72, -0.24, 0.24, 0.72):
            mesh.section((x, -0.642, -0.127), (0.106, 1.10, 0.111), 0.024, DARK)
        for s in (-1, 1):
            mesh.box((s * 0.94, -1.15, -0.131), (0.2, 0.086, 0.034), 0xDDC68D)
            mesh.cylinder((s * 0.93, 0, 0), (s * 1.23, 0, 0), 0.063, STEEL, 10)
    else:
        mesh.box((0, -0.666, -0.042), (2.21, 1.275, 0.095), BODY)
        for x in (-0.71, 0.71):
            mesh.box((x, -0.655, -0.115), (0.122, 1.11, 0.07), DARK)
    mesh.box((0, -0.278, -0.16), (2.22, 0.11, 0.089), EDGE)
    mesh.box((0, -1.27, -0.102), (2.21, 0.099, 0.085), DARK)
    return mesh


def soil_shape(collection, parent, mat):
    mesh = Mesh()
    cross, length = 8, 12
    low, full, faces, colors = [], [], [], []
    for row in range(length + 1):
        t = row / length
        for col in range(cross + 1):
            s = 2 * col / cross - 1
            z = REAR_SOIL + t * 5.49
            x = s * (0.925 - 0.013 * cos(t * 7.9))
            h = (0.23 + (1 - s * s) ** 0.50) * sin(pi * t) ** 0.32
            h *= 1.12 + 0.095 * sin(t * 16 + s) + 0.05 * cos(row * 2.35 + col * 1.67)
            low.append((x, 0.125, z))
            full.append((x + s * min(0.104, h * 0.15), 0.125 + h, z))
            if row < length and col < cross:
                a, b = row * (cross + 1) + col, (row + 1) * (cross + 1) + col
                faces += [(a, b, a + 1), (b, b + 1, a + 1)]
                colors += [0x8F6748 + 0x040302 * ((row * 3 + col + k) % 4) for k in (0, 2)]
    # The pile has a skirt down to the floor where the full profile rises against the sides.
    for col in (0, cross):
        for row in range(length):
            a = row * (cross + 1) + col
            b = a + cross + 1
            i = len(low)
            for top in (a, b):
                x, _, z = low[top]
                foot = (x * 0.99, 0.119, z)
                low.append(foot)
                full.append(foot)
            faces.append((a, i, i + 1, b) if col == 0 else (b, i + 1, i, a))
            colors.append(0x896147)
    mesh.add(low, faces, colors)
    obj = mesh.build(collection, parent, 'bed_soil', mat)
    obj.shape_key_add(name='Empty')
    load = obj.shape_key_add(name='Loaded')
    for p, vertex in zip(load.data, full):
        p.co = blender_point(vertex)
    return obj, load


def hoist_shapes(detail):
    mesh = Mesh()
    mesh.cylinder((0, 0, 0), (0, 1.05, 0), 0.201, DARK, 14 if detail else 8)
    if detail:
        mesh.cylinder((0, 0.96, 0), (0, 1.06, 0), 0.208, FRAME, 14)
        mesh.cylinder((-0.26, 0, 0), (0.26, 0, 0), 0.107, STEEL, 12)
    yield 'Hoist barrel', mesh
    for i, rad in enumerate((0.163, 0.135, 0.105, 0.074)):
        mesh = Mesh()
        mesh.cylinder((0, -1.19, 0), (0, 0, 0), rad, CHROME, 14 if detail else 8)
        if detail and i < 3:
            mesh.cylinder((0, -0.065, 0), (0, -0.007, 0), rad + 0.01, STEEL, 12)
        if detail and i == 3:
            mesh.cylinder((-0.22, 0, 0), (0.22, 0, 0), 0.088, STEEL, 12)
        yield f'Chromed hoist stage {i + 1}', mesh


def wheel_shape(detail):
    if detail:
        return truck_wheel(compact=True)
    mesh = Mesh()
    mesh.lathe_x([(-0.18, 0.32), (-0.18, 0.47), (-0.133, 0.55), (0.133, 0.55),
                 (0.18, 0.47), (0.18, 0.32)], RUBBER, 12)
    mesh.cylinder((-0.181, 0, 0), (0.181, 0, 0), 0.323, STEEL, 8)
    mesh.cylinder((-0.192, 0, 0), (0.192, 0, 0), 0.126, FRAME, 6)
    return mesh


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    collection = bpy.data.collections.new('Dump truck')
    scene.collection.children.link(collection)
    root = pivot(collection, 'carrier')
    cab = pivot(collection, 'cab_mount', (0, 0.24, -0.47), root)
    cab.scale.y = 0.93
    cab.scale.z = 0.93
    bed = pivot(collection, 'dump_bed', HINGE, root)
    gate = pivot(collection, 'tailgate', GATE, bed)
    top = pivot(collection, 'hoist_pin', RAM_TOP, bed)
    ram = pivot(collection, 'hoist', RAM_BASE, root)
    stages = [pivot(collection, f'hoist_stage_{i}', (0, 1.05, 0), ram) for i in range(1, 5)]
    pivot(collection, 'soil_outlet', OUTLET, bed)
    proto = pivot(collection, 'wheel_prototype', (-0.98, 0.55, AXLES[0]), root)
    paint = material('Painted formed steel', 0xffffff, 0.63, 0.16, vertex_color=True)
    tire = material('Rubber and wheel finish', 0xffffff, 0.73, 0.08, vertex_color=True)
    glass = material('Cab glazing', 0x8FA9B3, 0.15, 0.12, alpha=0.32)
    soil = material('Earth', 0xffffff, 0.92, 0, vertex_color=True)
    head = material('White headlamp lens', 0xFFF0CB, 0.32, 0.10, emissive=True)
    tail = material('Rear red lamp lens', RED, 0.37, 0.10, emissive=True)

    def shapes(detail):
        body, windows, apron, front = cab_shapes(detail)
        frame, rear = chassis(detail)
        return [
            (body, cab, 'Cab and interior', paint, True), (windows, cab, 'Cab windows', glass, False),
            (apron, cab, 'Front apron and steps', paint, True), (front, cab, 'headlight', head, False),
            (frame, root, 'Chassis and rear mudguards', paint, True), (rear, root, 'tail', tail, False),
            (bed_shape(detail), bed, 'Reinforced steel tub', paint, True), (gate_shape(detail), gate, 'Tailgate panel', paint, True),
            (wheel_shape(detail), proto, 'wheel', tire, True),
            *((shape, parent, name, paint, True) for parent, (name, shape) in zip((ram, *stages), hoist_shapes(detail))),
        ]
    for shape, parent, name, mat, tint in shapes(True):
        shape.build(collection, parent, name, mat, tint)
    wheel = collection.objects['wheel']
    wheel.data.transform(Matrix.Diagonal((0.36 / 0.51, 0.55 / 0.603, 0.55 / 0.603, 1.0)))
    earth, load = soil_shape(collection, bed, soil)
    # Export at the runtime rest pose with the glTF morph weight set to zero.
    lod = {}
    for shape, parent, name, mat, tint in shapes(False):
        if name == 'Cab windows':
            continue
        donor = shape.build(collection, parent, f'{name} simplified', mat, tint)
        lod[name] = donor.data
        bpy.data.objects.remove(donor, do_unlink=True)
    count = sum(triangles(o) * (10 if o == wheel else 1) for o in collection.objects if o.type == 'MESH')
    print(f'{glb.name}: {count} triangles with instances', flush=True)
    export_vehicle(collection, glb, 3_000, {'wheel': 10}, protected=('bed_soil',), simplified_meshes=lod)
    for mesh in lod.values():
        bpy.data.meshes.remove(mesh)

    tyres = bpy.data.collections.new('Linked wheel previews')
    scene.collection.children.link(tyres)
    for z in AXLES:
        positions = (-0.98, 0.98) if z == AXLES[0] else (-1.035, -0.616, 0.616, 1.035)
        for x in positions:
            if (x, z) == (-0.98, AXLES[0]):
                continue
            obj = wheel.copy()
            obj.parent = root
            obj.location = blender_point((x, 0.55, z))
            tyres.objects.link(obj)
    for frame, tip, payload in [(1, 0, 1), (44, 0.45, 1), (92, 0.91, 0.4), (119, 1, 0), (180, 0, 0)]:
        bed.rotation_euler.x = -0.85 * tip
        bed.keyframe_insert(data_path='rotation_euler', index=0, frame=frame)
        load.value = payload ** 0.59
        load.keyframe_insert(data_path='value', frame=frame)
        shift = max(0, min(1, (tip - 0.32) / 0.43))
        shift *= shift * (3 - 2 * shift)
        road_length = 0.48 + 0.52 * payload ** 0.5
        length = road_length + shift * (0.28 + 0.72 * payload - road_length)
        origin = 2.487 + shift * (REAR_SOIL - 2.487)
        earth.scale.x = 0.66 + 0.34 * payload ** 0.5
        earth.scale.y = length
        earth.location.y = -(1 - length) * origin
        earth.keyframe_insert(data_path='scale', index=0, frame=frame)
        earth.keyframe_insert(data_path='scale', index=1, frame=frame)
        earth.keyframe_insert(data_path='location', index=1, frame=frame)
        earth.hide_render = payload == 0
        earth.keyframe_insert(data_path='hide_render', frame=frame)
        earth.hide_viewport = payload == 0
        earth.keyframe_insert(data_path='hide_viewport', frame=frame)
    ram.rotation_mode = 'QUATERNION'
    for frame in range(1, 181):
        scene.frame_set(frame)
        tip = -bed.rotation_euler.x / 0.85
        swing = max(0, min(1, (tip - GATE_START) / (GATE_OPEN - GATE_START)))
        gate.rotation_euler.x = GATE_SWING * swing * swing * (3 - 2 * swing)
        gate.keyframe_insert(data_path='rotation_euler', index=0, frame=frame)
        delta = top.matrix_world.translation - ram.location
        ram.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
        ram.keyframe_insert(data_path='rotation_quaternion', frame=frame)
        for i, stage in enumerate(stages, 1):
            stage.location.z = 1.05 + (delta.length - 1.05) * i / len(stages)
            stage.keyframe_insert(data_path='location', index=2, frame=frame)
    for label, frame in [('Hauling', 1), ('Tailgate releases', 44), ('Discharge', 92), ('Lower bed', 119), ('Stowed', 180)]:
        scene.timeline_markers.new(label, frame=frame)
    scene.frame_end = 180
    scene.frame_set(1)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active.region_3d
        view.view_distance = 15
        view.view_location = (0, 0, 1.87)
        view.view_rotation = Vector((-8, -12, 6)).to_track_quat('Z', 'Y')
        area.spaces.active.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
