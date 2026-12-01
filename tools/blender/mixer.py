"""Build the three-axle mixer and its gravity-fed, two-piece delivery chute."""
from math import ceil, cos, pi, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, FRAME, IVORY, RED, RUBBER, STEEL, Mesh,
                          blender_point, material, pivot, truck_wheel)
from vehicle_lod import export_vehicle
from road_truck import front_apron, truck_cab


GREEN = 0x537D70
LIGHT_GREEN = 0x658C7B
DARK_GREEN = 0x3D5854
CREAM = 0xE0DFCF
AXLES = (3.1, -1.2, -2.6)
CHUTE_PIVOT = (0, 2.88, -3.88)
HINGE_HEIGHT = 0.15
MAIN, EXTENSION = 0.90, 0.76


def channel(mesh, stations, paint=STEEL):
    # Folded sheet with a thick, rounded lip and an unobstructed open top.
    shape = [(-1, 0.143), (-0.83, 0.062), (-0.49, 0), (0.49, 0), (0.83, 0.062), (1, 0.143)]
    pairs = []
    for z, floor, half in stations:
        inside = [(x * half, y + floor, z) for x, y in shape]
        outside = [(x * (half + 0.022), y + floor - 0.033, z) for x, y in shape]
        pairs.append((inside, outside))
    for (a, b), (c, d) in zip(pairs, pairs[1:]):
        for k in range(len(shape) - 1):
            mesh.quad(a[k], a[k + 1], c[k + 1], c[k], 0x8F9590)
            mesh.quad(b[k], d[k], d[k + 1], b[k + 1], paint)
        mesh.quad(a[0], c[0], d[0], b[0], CHROME)
        mesh.quad(b[-1], d[-1], c[-1], a[-1], CHROME)
    for i in [0, len(pairs) - 1]:
        a, b = pairs[i]
        for k in range(len(shape) - 1):
            wall = [a[k], b[k], b[k + 1], a[k + 1]]
            mesh.quad(*(wall if i == 0 else reversed(wall)), paint)


def drum_mesh(segments, detail):
    shell = Mesh()
    outer = [(-2.48, 0.414), (-2.38, 0.420), (-2.22, 0.445), (-1.78, 0.559),
             (-1.16, 0.948), (-0.48, 1.205), (0.17, 1.249), (0.81, 1.228),
             (1.21, 1.174), (1.74, 0.908), (2.16, 0.59), (2.37, 0.44)]
    if not detail:
        outer = [outer[i] for i in (0, 2, 3, 4, 5, 7, 8, 10, 11)]
    liner = [(-2.48, 0.353), (-2.20, 0.384), (-1.72, 0.532), (-1.17, 0.873)]

    def ring(z, r):
        phase = z * 1.20
        return [(cos(tau * i / segments + phase) * r, sin(tau * i / segments + phase) * r, z)
                for i in range(segments)]

    for profile, inner in [(outer, False), (liner, True)]:
        stations = [profile[0]]
        for (a, ra), (b, rb) in zip(profile, profile[1:]):
            steps = ceil((b - a) / (0.15 if detail else 0.29))
            stations.extend((a + (b - a) * i / steps, ra + (rb - ra) * i / steps) for i in range(1, steps + 1))
        rings = [ring(z, r) for z, r in stations]
        faces, colors = [], []
        for row in range(len(rings) - 1):
            a, b = row * segments, (row + 1) * segments
            for k in range(segments):
                j = (k + 1) % segments
                if inner:
                    faces.append((a + k, b + k, b + j, a + j))
                    colors.append(0x555F5B)
                else:
                    band = (k % (segments // 2)) < max(2, segments // 9)
                    faces.append((a + k, a + j, b + j, b + k))
                    colors.append((GREEN if band else CREAM) if stations[row][0] >= -2.36 else STEEL)
        shell.add([v for ring_points in rings for v in ring_points], faces, colors, smooth=True)
        cap = rings[-1]
        if inner:
            cap = list(reversed(cap))
        shell.add(cap, [tuple(range(segments))], FRAME if inner else CREAM)
    lip_out, lip_in = ring(*outer[0]), ring(*liner[0])
    for k in range(segments):
        j = (k + 1) % segments
        shell.quad(lip_out[j], lip_out[k], lip_in[k], lip_in[j], STEEL)

    def flight_radius(z):
        for (a, r), (b, q) in zip(liner, liner[1:]):
            if z <= b:
                return r + (q - r) * (z - a) / (b - a) - 0.012
        return liner[-1][1] - 0.012

    steps = 28 if detail else 9
    for start in (0, pi):
        edges = []
        for i in range(steps + 1):
            t = i / steps
            a, z = start + t * tau * 1.03, -2.428 + t * 1.18
            r = flight_radius(z)
            width = 0.116 if detail else 0.112
            edges.append(tuple((cos(a) * rad, sin(a) * rad, z + dz)
                               for rad, dz in [(r, 0), (r - width, -0.023), (r - width, 0.019), (r, 0.032)]))
        for a, b in zip(edges, edges[1:]):
            for i in range(4):
                j = (i + 1) % 4
                shell.quad(a[i], a[j], b[j], b[i], STEEL if i in (0, 2) else 0x696D64)
        shell.quad(*reversed(edges[0]), STEEL)
        shell.quad(*edges[-1], STEEL)
    return shell


def loading_hopper(bracket, detail=True):
    dish_top = [(-0.54, 3.438, -3.81), (0.54, 3.438, -3.81), (0.51, 3.438, -3.34), (-0.51, 3.438, -3.34)]
    dish_bottom = [(-0.28, 3.33, -3.51), (0.28, 3.33, -3.51), (0.25, 3.33, -3.27), (-0.25, 3.33, -3.27)]
    for k in range(4):
        j = (k + 1) % 4
        bracket.quad(dish_top[k], dish_top[j], dish_bottom[j], dish_bottom[k], DARK_GREEN)
        bracket.quad((dish_top[j][0] * 0.94, 3.435, dish_top[j][2]), (dish_top[k][0] * 0.94, 3.435, dish_top[k][2]),
                     (dish_bottom[k][0] * 0.91, 3.36, dish_bottom[k][2]), (dish_bottom[j][0] * 0.91, 3.36, dish_bottom[j][2]), STEEL)
    if not detail:
        for side in (-1, 1):
            bracket.box((side * 0.54, 3.045, -3.58), (0.053, 0.72, 0.062), FRAME)
        return
    for z in (-3.82, -3.33):
        bracket.box((0, 3.441, z), (1.10, 0.047, 0.048), STEEL)
    for s in (-1, 1):
        bracket.cylinder((s * 0.57, 2.67, -3.49), (s * 0.54, 3.418, -3.77), 0.041, FRAME, 8)
        bracket.section((s * 0.512, 3.425, -3.57), (0.075, 0.068, 0.482), 0.02, STEEL)
        bracket.cylinder((s * 0.32, 2.88, -3.88), (s * 0.403, 2.88, -3.88), 0.079, STEEL, 9)


def delivery(collection, root, paint):
    bracket, feed, body, flap_graphics = Mesh(), Mesh(), Mesh(), Mesh()
    # Feed from the low edge of the rotating throat to the hinge.
    channel(feed, [(-3.285, 2.999, 0.266), (-3.56, 2.941, 0.290), (-3.88, 2.88, 0.282)], DARK_GREEN)
    loading_hopper(bracket)
    feed.build(collection, root, 'Fixed delivery throat', paint)
    bracket.build(collection, root, 'Loading hopper and mounting arms', paint)
    pivot(collection, 'concrete_inlet', (0, 3.053, -3.302), root)

    chute = pivot(collection, 'chute', CHUTE_PIVOT, root)
    channel(body, [(0, 0, 0.278), (-0.55, 0, 0.268), (-MAIN, 0, 0.249)], LIGHT_GREEN)
    for z in (-0.21, -0.66):
        body.box((0, -0.044, z), (0.47, 0.05, 0.052), FRAME)
    body.cylinder((-0.36, 0, 0), (0.36, 0, 0), 0.039, STEEL, 10)
    for s in (-1, 1):
        body.cylinder((s * 0.266, 0.041, -0.78), (s * 0.287, HINGE_HEIGHT, -MAIN), 0.037, FRAME, 7)
    body.build(collection, chute, 'Primary U-shaped chute', paint)
    pivot(collection, 'chute_feed', (0, 0.06, -0.016), chute)

    flap = pivot(collection, 'chute_extension', (0, HINGE_HEIGHT, -MAIN), chute)
    channel(flap_graphics, [(0, -HINGE_HEIGHT, 0.247), (-0.55, -HINGE_HEIGHT, 0.224),
                            (-EXTENSION, -HINGE_HEIGHT, 0.225)], LIGHT_GREEN)
    flap_graphics.cylinder((-0.311, 0, 0), (0.311, 0, 0), 0.034, STEEL, 10)
    flap_graphics.box((0, -HINGE_HEIGHT - 0.048, -0.56), (0.40, 0.048, 0.072), FRAME)
    flap_graphics.build(collection, flap, 'Hinged chute extension', paint)
    pivot(collection, 'chute_joint', (0, 0.06 - HINGE_HEIGHT, -0.006), flap)
    pivot(collection, 'chute_outlet', (0, 0.048 - HINGE_HEIGHT, -EXTENSION), flap)


def chassis(collection, root, paint, glass, headlamp, tail):
    body, cab_mesh, cab_glass, apron, front, rear = (Mesh() for _ in range(6))
    # Remap the shared cab-over platform to this truck's shorter front overhang and larger tyre.
    cab_at = pivot(collection, 'cab_mount', (0, 0.10, 0.30), root)
    cab_at.scale.y = 0.80
    truck_cab(cab_mesh, cab_glass, front, (CREAM, IVORY, DARK_GREEN))
    front_apron(apron, DARK_GREEN, step_setback=0.18)
    cab_mesh.build(collection, cab_at, 'Cab and interior', paint)
    cab_glass.build(collection, cab_at, 'Cab glazing', glass, tint=False)
    apron.build(collection, cab_at, 'Wraparound front valance', paint)
    front.build(collection, cab_at, 'headlight', headlamp, tint=False)

    for s in (-1, 1):
        body.section((s * 0.62, 0.92, -0.04), (0.24, 0.35, 7.97), 0.052, FRAME)
        body.section((s * 1.021, 1.322, -1.9), (0.43, 0.134, 2.66), 0.037, RUBBER)
        body.box((s * 1.03, 0.75, -3.24), (0.45, 0.50, 0.066), RUBBER)
        body.section((s * 1.012, 0.875, 0.36), (0.40, 0.43, 1.62), 0.065, DARK_GREEN)
        body.box((s * 1.230, 0.95, 0.51), (0.032, 0.065, 0.25), STEEL)
        body.box((s * 1.18, 0.65, 0.11), (0.084, 0.075, 1.66), FRAME)
        body.cylinder((s * 0.92, 1.28, -3.48), (s * 0.52, 2.81, -3.47), 0.107, FRAME, 8)
        body.section((s * 0.52, 2.50, -2.70), (0.34, 0.82, 0.48), 0.035, DARK_GREEN)
        rear.box((s * 0.92, 1.12, -4.17), (0.21, 0.098, 0.066), RED)
    body.section((0, 0.98, -4.16), (2.20, 0.21, 0.22), 0.05, FRAME)
    body.section((0, 1.82, 1.35), (1.52, 0.85, 0.49), 0.066, DARK_GREEN)
    body.cylinder((0, 2.11, 1.14), (0, 2.11, 1.62), 0.36, STEEL, 14)
    body.cylinder((-0.89, 1.66, 1.91), (0.89, 1.66, 1.91), 0.26, STEEL, 14)
    body.box((0.85, 1.92, 1.89), (0.104, 0.093, 0.104), FRAME)
    for x in (0.78, 1.10):
        body.cylinder((x, 1.32, -3.875), (x, 3.06, -3.74), 0.027, FRAME, 7)
    for i in range(6):
        y = 1.48 + 0.252 * i
        z = -3.86 + (y - 1.46) * 0.07
        body.cylinder((0.776, y, z), (1.103, y, z), 0.023, STEEL, 7)
    body.box((0.94, 2.95, -3.55), (0.42, 0.073, 0.46), FRAME)
    body.cylinder((1.14, 2.95, -3.77), (1.14, 3.54, -3.69), 0.026, FRAME, 7)
    body.cylinder((1.14, 3.54, -3.69), (0.72, 3.54, -3.61), 0.026, FRAME, 7)
    for z in AXLES:
        body.cylinder((-0.98, 0.55, z), (0.98, 0.55, z), 0.086, FRAME, 8)
    body.build(collection, root, 'Chassis, water tank, roller mounts and ladder', paint)
    rear.build(collection, root, 'tail', tail, tint=False)


def simplified_cab():
    # Keep the roof and full door silhouettes while reusing the detailed glazing.
    cab = Mesh()
    cab.section((0, 1.55, 3.92), (2.34, 0.86, 2.04), 0.105, CREAM)
    cab.box((0, 2.866, 3.80), (2.33, 0.21, 1.82), IVORY)
    cab.box((0, 1.52, 4.97), (1.43, 0.38, 0.084), FRAME)
    for y in (1.405, 1.53, 1.65):
        cab.box((0, y, 5.022), (1.33, 0.029, 0.043), STEEL)
    cab.box((0, 2.37, 2.96), (2.27, 0.82, 0.125), CREAM)
    for side in (-1, 1):
        cab.cylinder((side * 1.06, 1.985, 4.87), (side * 1.09, 2.80, 4.62), 0.066, CREAM, 5)
        cab.box((side * 1.144, 2.01, 3.86), (0.075, 0.078, 1.54), FRAME)
        cab.box((side * 1.15, 2.393, 3.06), (0.083, 0.86, 0.083), CREAM)
        cab.box((side * 1.35, 2.32, 4.56), (0.113, 0.28, 0.15), FRAME)
    cab.box((0, 1.95, 4.59), (2.08, 0.13, 0.43), FRAME)
    cab.box((-0.58, 1.87, 3.71), (0.32, 0.42, 0.24), 0xC3B54C)
    cab.box((-0.58, 2.17, 3.74), (0.19, 0.18, 0.19), 0xA88466)
    return cab


def simpler_platform():
    frame, valance, hopper, front, rear = (Mesh() for _ in range(5))
    for side in (-1, 1):
        frame.box((side * 0.62, 0.93, -0.04), (0.24, 0.32, 7.97), FRAME)
        frame.box((side * 1.02, 1.32, -1.90), (0.43, 0.12, 2.64), RUBBER)
        frame.box((side * 1.01, 0.89, 0.26), (0.41, 0.40, 1.42), DARK_GREEN)
        frame.box((side * 0.62, 2.20, -3.47), (0.23, 1.36, 0.20), FRAME)
        front.box((side * 1.005, 1.457, 5.016), (0.28, 0.14, 0.043), IVORY)
        rear.box((side * 0.92, 1.12, -4.17), (0.21, 0.098, 0.066), RED)
    frame.box((0, 0.98, -4.16), (2.20, 0.21, 0.22), FRAME)
    frame.box((0, 1.82, 1.35), (1.52, 0.85, 0.49), DARK_GREEN)
    frame.box((0, 1.66, 1.91), (1.69, 0.43, 0.43), STEEL)
    for x in (0.78, 1.10):
        frame.box((x, 2.16, -3.80), (0.047, 1.68, 0.052), FRAME)
    for i in range(5):
        frame.box((0.94, 1.51 + i * 0.31, -3.80), (0.34, 0.041, 0.052), STEEL)
    frame.box((0.94, 2.96, -3.55), (0.42, 0.075, 0.50), FRAME)
    valance.section((0, 0.90, 4.67), (2.49, 0.68, 0.71), 0.065, DARK_GREEN)
    valance.box((0, 0.88, 5.032), (1.53, 0.14, 0.055), FRAME)
    loading_hopper(hopper, detail=False)
    return {
        'Chassis, water tank, roller mounts and ladder': frame,
        'Wraparound front valance': valance, 'Loading hopper and mounting arms': hopper,
        'headlight': front, 'tail': rear,
    }


def simple_wheel():
    wheel = Mesh()
    wheel.lathe_x([(-0.185, 0.32), (-0.184, 0.48), (-0.14, 0.55),
                   (0.14, 0.55), (0.184, 0.48), (0.185, 0.32)], RUBBER, 10)
    wheel.cylinder((-0.187, 0, 0), (0.187, 0, 0), 0.325, STEEL, 8)
    wheel.cylinder((-0.197, 0, 0), (0.197, 0, 0), 0.123, FRAME, 6)
    return wheel


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    truck = bpy.data.collections.new('Concrete mixer')
    scene.collection.children.link(truck)
    paint = material('Painted and worn steel', 0xffffff, 0.58, 0.15, vertex_color=True)
    tires = material('Tyre and rim finishes', 0xffffff, 0.71, 0.08, vertex_color=True)
    glass = material('Tinted glazing', 0x8FA9B3, 0.15, 0.12, alpha=0.32)
    head = material('White lamp lens', 0xFFF0CB, 0.32, 0.10, emissive=True)
    tail = material('Red lamp lens', RED, 0.35, 0.10, emissive=True)
    root = pivot(truck, 'carrier')
    chassis(truck, root, paint, glass, head, tail)
    wheel_mount = pivot(truck, 'wheel_prototype', (-0.98, 0.55, AXLES[0]), root)
    wheel = truck_wheel(compact=True).build(truck, wheel_mount, 'wheel', tires)
    wheel.data.transform(Matrix.Diagonal((0.38 / 0.51, 0.55 / 0.603, 0.55 / 0.603, 1.0)))

    axis = pivot(truck, 'drum_axis', (0, 2.61, -0.83), root)
    axis.rotation_euler.x = 0.255
    drum = pivot(truck, 'drum', parent=axis)
    drum_mesh(24, True).build(truck, drum, 'Hollow drum and helical flights', paint)
    delivery(truck, root, paint)

    lod = {}
    forms = simpler_platform()
    forms.update({'wheel': simple_wheel(), 'Cab and interior': simplified_cab(),
                  'Hollow drum and helical flights': drum_mesh(12, False)})
    for name, shape in forms.items():
        donor = shape.build(truck, root, f'{name} simplified', truck.objects[name].data.materials[0],
                            tint=name not in ('headlight', 'tail'))
        lod[name] = donor.data
        bpy.data.objects.remove(donor, do_unlink=True)
    export_vehicle(truck, glb, 2_850, {'wheel': 6}, protected=('Fixed delivery throat', 'Primary U-shaped chute', 'Hinged chute extension'),
                   simplified_meshes=lod)
    for mesh in lod.values():
        bpy.data.meshes.remove(mesh)

    # Blender preview uses linked tyres and the same two hinges as the running model.
    wheels = bpy.data.collections.new('Linked wheel previews')
    scene.collection.children.link(wheels)
    for x in (-0.98, 0.98):
        for z in AXLES:
            if (x, z) == (-0.98, AXLES[0]):
                continue
            obj = wheel.copy()
            obj.parent = root
            obj.location = blender_point((x, 0.55, z))
            obj.scale.x = 0.55 / 0.38 if z < 0 else 1
            wheels.objects.link(obj)
    for frame, main, extension in [(1, -1.38, pi), (43, -0.27, pi), (73, -0.27, 0), (130, -0.27, 0), (163, -0.27, pi), (202, -1.38, pi)]:
        for name, angle in [('chute', main), ('chute_extension', extension)]:
            obj = truck.objects[name]
            obj.rotation_euler.x = angle
            obj.keyframe_insert(data_path='rotation_euler', index=0, frame=frame)
    for label, frame in [('On the road', 1), ('Discharge', 73), ('Stowed', 202)]:
        scene.timeline_markers.new(label, frame=frame)
    scene.frame_end = 202
    scene.frame_set(1)
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active.region_3d
        view.view_distance = 13
        view.view_location = (0, 0, 1.85)
        view.view_rotation = Vector((8, -12, 7)).to_track_quat('Z', 'Y')
        area.spaces.active.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
