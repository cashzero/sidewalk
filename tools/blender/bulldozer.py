"""Build a tracked dozer with a curved cutting blade and a jointed lift mechanism."""
from math import cos, hypot, pi, sin, sqrt, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from crawler_track import linked_track_shoes, simple_shoe
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, IVORY, LIGHT, STEEL, YELLOW,
                          Mesh, blender_point, cab, material, pivot)
from vehicle_lod import export_vehicle


TRACK = 1.20
AXLE = 1.64
CENTRE_Y = 0.470
GROUND = 0.043
PITCH = 0.245
PUSH_X, PUSH_Y, PUSH_Z = 1.647, 0.56, -1.25
LUG_Y, LUG_Z = 0.38, -0.21
BLADE_Y, BLADE_Z = 0.045, 3.0
PUSH_LENGTH = hypot(BLADE_Y + LUG_Y - PUSH_Y, BLADE_Z + LUG_Z - PUSH_Z)
BARREL_LENGTH = 0.90


def tread(detail):
    if not detail:
        return simple_shoe(0.64)
    mesh = Mesh()
    mesh.section((0, 0.001, 0), (0.64, 0.056, 0.207), 0.018, FRAME)
    mesh.box((0, -0.034, 0.024), (0.596, 0.018, 0.044), STEEL)
    mesh.box((0, 0.036, -0.024), (0.294, 0.026, 0.109), BLACK)
    return mesh


def undercarriage(detail):
    frame = Mesh()
    frame.section((0, 0.98, -0.03), (2.36, 0.34, 4.11), 0.09, FRAME)
    for sign in (-1, 1):
        x = sign * TRACK
        frame.section((x, 0.49, 0), (0.41, 0.49, 3.14), 0.075, FRAME)
        frame.section((x + sign * 0.201, 0.469, -0.03), (0.042, 0.30, 2.71), 0.017, DARK_YELLOW)
        for i in range(6 if detail else 4):
            z = (-1.25 + i * 0.50) if detail else (-1.18 + i * 0.79)
            frame.cylinder((x - 0.195, 0.23, z), (x + 0.196, 0.23, z), 0.154, FRAME, 8 if detail else 6)
            if detail:
                frame.cylinder((x + sign * 0.192, 0.23, z), (x + sign * 0.215, 0.23, z), 0.084, STEEL, 7)
        if detail:
            for z in (-0.77, 0.76):
                frame.cylinder((x - 0.126, 0.75, z), (x + 0.126, 0.75, z), 0.107, FRAME, 8)
            for z in (-1.10, -0.55, 0, 0.55, 1.10):
                frame.cylinder((x + sign * 0.222, 0.472, z), (x + sign * 0.244, 0.472, z), 0.026, STEEL, 6)
        frame.cylinder((sign * 1.44, PUSH_Y, PUSH_Z), (sign * 1.711, PUSH_Y, PUSH_Z), 0.103, DARK_YELLOW, 9 if detail else 6)
    return frame


def wheel(sign, drive, detail):
    mesh = Mesh()
    rad = 0.377 if drive else 0.365
    mesh.cylinder((-0.215, 0, 0), (0.215, 0, 0), rad, FRAME, 15 if detail else 10)
    mesh.cylinder((sign * 0.209, 0, 0), (sign * 0.233, 0, 0), rad * 0.83, STEEL, 13 if detail else 8)
    mesh.cylinder((sign * 0.232, 0, 0), (sign * 0.251, 0, 0), rad * 0.37, DARK_YELLOW, 10 if detail else 6)
    if detail:
        for k in range(8):
            a = tau * (k + 0.08) / 8
            y, z = cos(a) * rad * 0.62, sin(a) * rad * 0.62
            mesh.cylinder((sign * 0.230, y, z), (sign * 0.253, y, z), 0.023, FRAME, 5)
        if drive:
            for k in range(12):
                a = tau * k / 12
                y, z = cos(a) * rad * 0.94, sin(a) * rad * 0.94
                mesh.cylinder((-0.16, y, z), (0.16, y, z), 0.039, BLACK, 5)
    return mesh


def superstructure(detail):
    body, glazing, beacon = Mesh(), Mesh(), Mesh()
    body.section((0, 1.209, 0.03), (2.22, 0.30, 3.98), 0.09, DARK_YELLOW)
    body.section((0, 1.58, 0.83), (1.64, 0.67, 2.06), 0.106, YELLOW)
    body.section((0, 1.96, 0.68), (1.59, 0.24, 1.98), 0.068, LIGHT)
    body.section((0, 1.616, 1.895), (1.57, 0.59, 0.105), 0.069, FRAME)
    body.section((0, 1.591, 1.954), (1.37, 0.48, 0.048), 0.039, BLACK)
    for y in ((1.415, 1.50, 1.585, 1.67, 1.755) if detail else (1.455, 1.595, 1.735)):
        body.box((0, y, 1.988), (1.264, 0.025, 0.025), STEEL)
    body.section((0, 1.30, -1.663), (1.93, 0.37, 0.47), 0.087, DARK_YELLOW)
    body.section((0.52, 2.087, 1.07), (0.26, 0.094, 0.35), 0.035, FRAME)
    body.cylinder((0.51, 2.101, 1.09), (0.51, 2.64, 1.09), 0.061, FRAME, 9 if detail else 6)
    body.cylinder((0.51, 2.63, 1.09), (0.44, 2.70, 1.10), 0.066, FRAME, 9 if detail else 6)
    for sign in (-1, 1):
        body.section((sign * 1.012, 1.08, -0.32), (0.27, 0.076, 0.65), 0.027, FRAME)
        body.section((sign * 1.069, 0.933, -0.45), (0.23, 0.079, 0.42), 0.026, STEEL)
        body.box((sign * 0.802, 1.668, 0.77), (0.043, 0.34, 1.17), DARK_YELLOW)
        if detail:
            for i in range(7):
                body.box((sign * 0.833, 1.674, 0.361 + i * 0.125), (0.024, 0.204, 0.047), FRAME)
            body.cylinder((sign * 1.007, 1.16, -0.398), (sign * 0.94, 1.87, -0.433), 0.028, FRAME, 8)
            body.cylinder((sign * 0.90, 2.54, -0.14), (sign * 1.137, 2.49, -0.134), 0.023, FRAME, 7)
            body.section((sign * 1.129, 2.42, -0.124), (0.082, 0.22, 0.12), 0.027, FRAME)
        body.cylinder((sign * 0.82, 1.79, 1.36), (sign * .994, 1.79, 1.36), 0.10, DARK_YELLOW, 8)

    if detail:
        cab(body, glazing, 0, 1.42, -0.81, 1.71, 1.56, False)
        body.section((0, 2.96, -0.88), (1.82, 0.20, 1.63), 0.059, YELLOW)
    else:
        cab_mesh, detail_glass = Mesh(), Mesh()
        # Retain the glazing openings and delete the small interior fittings.
        cab(cab_mesh, detail_glass, 0, 1.42, -0.81, 1.71, 1.56, False)
        glazing = detail_glass
        body.box((0, 1.664, -0.81), (1.71, 0.46, 1.56), YELLOW)
        body.box((0, 2.96, -0.88), (1.82, 0.20, 1.63), YELLOW)
        for sign in (-1, 1):
            for z, lean in [(-1.55, 0.02), (-0.09, -0.218)]:
                body.cylinder((sign * 0.805, 1.87, z), (sign * 0.805, 2.90, z + lean), 0.048, DARK_YELLOW, 4)
        body.box((0, 2.16, -0.98), (0.32, 0.55, 0.20), 0xCFC14F)
        body.box((0, 2.52, -0.98), (0.20, 0.19, 0.20), 0xB18465)
        body.box((0, 2.64, -0.98), (0.26, 0.09, 0.26), IVORY)
    body.box((0.63, 3.08, -1.2), (0.21, 0.055, 0.13), FRAME)
    beacon.section((0.63, 3.141, -1.2), (0.14, 0.086, 0.105), 0.023, LIGHT)
    return body, glazing, beacon


def moldboard(detail):
    mesh = Mesh()
    # Local origin is the central cutting edge. The concave face opens in the direction of travel.
    profile = [(0, 0.03), (0.15, -0.057), (0.39, -0.203), (0.67, -0.227),
               (0.94, -0.144), (1.16, 0.023), (1.27, 0.191)]
    if not detail:
        profile = [profile[i] for i in (0, 1, 3, 5, 6)]
    xs = [(-1.80, .188), (-1.55, .073), (-1.20, 0), (0, 0), (1.20, 0), (1.55, .073), (1.80, .188)]
    for (a, az), (b, bz) in zip(xs, xs[1:]):
        for j, ((c, cz), (d, dz)) in enumerate(zip(profile, profile[1:])):
            face = [(a, c, cz + az), (b, c, cz + bz), (b, d, dz + bz), (a, d, dz + az)]
            mesh.quad(*face, STEEL if j == 0 else (0x70736C if detail else 0x7D8178))
            mesh.quad(*[(x, y, z - .081) for x, y, z in reversed(face)], YELLOW)
        for j in (0, len(profile) - 1):
            h, z = profile[j]
            edge = [(a, h, z + az), (b, h, z + bz), (b, h, z + bz - .081), (a, h, z + az - .081)]
            mesh.quad(*(edge if j else list(reversed(edge))), STEEL)
    for sign in (-1, 1):
        for (a, za), (b, zb) in zip(profile, profile[1:]):
            face = [(sign * 1.80, a, za + .188), (sign * 1.80, b, zb + .188),
                    (sign * 1.80, b, zb + .071), (sign * 1.80, a, za + .071)]
            mesh.quad(*(face if sign < 0 else reversed(face)), FRAME)
        mesh.section((sign * PUSH_X, 0.397, -0.147), (0.105, 0.23, 0.24), 0.027, DARK_YELLOW)
        mesh.cylinder((sign * 1.572, LUG_Y, LUG_Z), (sign * 1.72, LUG_Y, LUG_Z), 0.084, STEEL, 9 if detail else 6)
        mesh.cylinder((sign * 0.823, 0.79, -0.266), (sign * 0.999, 0.79, -0.266), 0.083, STEEL, 9 if detail else 6)
        if detail:
            for x in (0.62, 1.19):
                mesh.cylinder((sign * x, .22, -.201), (sign * x, 1.085, -.109), .036, DARK_YELLOW, 7)
    if detail:
        for i in range(15):
            x = (i - 7) * 0.216
            rise = max(0, abs(x) - 1.21) * .24
            mesh.cylinder((x, .093, -.041 + rise), (x, .093, -.009 + rise), .024, FRAME, 6)
    return mesh


def rear_ripper(detail):
    mesh = Mesh()
    mesh.section((0, 1.014, -2.20), (1.94, .238, .33), .046, DARK_YELLOW)
    for x in (-.68, 0, .68):
        points = [(x + s * .057, y, z) for s in (-1, 1) for y, z in
                  [(1.13, -2.10), (1.11, -2.34), (.70, -2.54), (.53, -2.43), (.86, -2.22)]]
        faces = [(i, (i + 1) % 5, (i + 1) % 5 + 5, i + 5) for i in range(5)]
        mesh.add(points, [tuple(reversed(range(5))), tuple(range(5, 10)), *faces], DARK_YELLOW)
        mesh.section((x, .613, -2.474), (.135, .15, .223), .031, STEEL)
    return mesh


def linkage(detail):
    push, barrel, rod, pin = Mesh(), Mesh(), Mesh(), Mesh()
    push.section((0, -.031, PUSH_LENGTH / 2), (.135, .226, PUSH_LENGTH), .027, DARK_YELLOW)
    if detail:
        for z in (.48, 2.97):
            push.section((0, .082, z), (.10, .047, .25), .016, LIGHT)
    barrel.cylinder((0, 0, 0), (0, BARREL_LENGTH, 0), .107, DARK_YELLOW, 12 if detail else 7)
    barrel.cylinder((0, BARREL_LENGTH - .061, 0), (0, BARREL_LENGTH + .032, 0), .128, FRAME, 10 if detail else 6)
    rod.cylinder((0, -1, 0), (0, 0, 0), .057, CHROME, 10 if detail else 6)
    pin.cylinder((-.09, 0, 0), (.09, 0, 0), .078, STEEL, 10 if detail else 6)
    return push, barrel, rod, pin


def model(collection, root, paint, glass, beacon):
    low = {}

    def part(parent, name, high, simplified, mat=paint, tint=True):
        high.build(collection, parent, name, mat, tint=tint)
        if simplified:
            temp = simplified.build(collection, root, f'{name} simplified', mat, tint=tint)
            low[name] = temp.data
            bpy.data.objects.remove(temp, do_unlink=True)

    hi_body, windows, lamp = superstructure(True)
    lo_body, _, _ = superstructure(False)
    part(root, 'Upper body and cab', hi_body, lo_body)
    part(root, 'Cab glazing', windows, None, glass, tint=False)
    part(root, 'beacon', lamp, None, beacon, tint=False)
    part(root, 'Crawler frames and rollers', undercarriage(True), undercarriage(False))
    track_prototype = pivot(collection, 'track_prototype', (0, -4, 0), root)
    part(track_prototype, 'track_shoe', tread(True), tread(False))

    blade = pivot(collection, 'blade', (0, BLADE_Y, BLADE_Z), root)
    part(blade, 'Curved moldboard and cutting edge', moldboard(True), moldboard(False))
    pivot(collection, 'blade_edge', (0, 0, 0.03), blade)
    ripper = pivot(collection, 'ripper', (0, 0, -0.17), root)
    part(ripper, 'Sliding three-shank ripper', rear_ripper(True), rear_ripper(False))
    for s, name in ((-1, 'left'), (1, 'right')):
        frame, chrome = Mesh(), Mesh()
        frame.section((s * .73, .89, -2.19), (.19, 1.10, .22), .029, DARK_YELLOW)
        frame.box((s * .73, 1.28, -2.01), (.18, .18, .32), FRAME)
        frame.cylinder((s * .73, 1.16, -2.37), (s * .73, 1.60, -2.37), .105, DARK_YELLOW, 8)
        part(root, f'Ripper guide {name}', frame, frame)
        ram = pivot(collection, f'ripper_rod_{name}', (s * .73, 1.36, -2.37), root)
        chrome.cylinder((0, -1, 0), (0, 0, 0), .051, CHROME, 8)
        part(ram, f'Ripper piston {name}', chrome, chrome)

    for side, name in [(-1, 'left'), (1, 'right')]:
        x = side * TRACK
        for axle, label in [(AXLE, 'idler'), (-AXLE, 'sprocket')]:
            joint = pivot(collection, f'{label}_{name}', (x, CENTRE_Y, axle), root)
            part(joint, f'{label} {name} assembly', wheel(side, axle < 0, True), wheel(side, axle < 0, False))
        pivot(collection, f'push_pin_{name}', (side * PUSH_X, LUG_Y, LUG_Z), blade)
        pivot(collection, f'lift_pin_{name}', (side * 0.914, 0.79, -0.266), blade)
        push = pivot(collection, f'push_arm_{name}', (side*PUSH_X, PUSH_Y, PUSH_Z), root)
        barrel = pivot(collection, f'lift_barrel_{name}', (side*.914, 1.79, 1.36), root)
        rod = pivot(collection, f'lift_rod_{name}', parent=root)
        hi, lo = linkage(True), linkage(False)
        for parent, label, i in [(push, f'push_beam_{name}', 0), (barrel, f'barrel_shell_{name}', 1),
                                 (rod, f'piston_{name}', 2), (rod, f'rod_eye_{name}', 3)]:
            part(parent, label, hi[i], lo[i])
        for obj in (push, barrel, rod):
            obj.rotation_mode = 'QUATERNION'
    return low


def pose(objects, lift):
    blade = objects['blade']
    blade.rotation_euler.x = -.12 * lift
    blade.location.z = BLADE_Y + .75 * lift
    rotation = blade.rotation_euler.to_matrix()
    anchor = rotation @ blender_point_vector((0, LUG_Y, LUG_Z))
    dy = blade.location.z + anchor.z - PUSH_Y
    blade.location.y = -(PUSH_Z + sqrt(PUSH_LENGTH ** 2 - dy ** 2) + anchor.y)
    for name in ('left', 'right'):
        push, barrel, rod = (objects[f'{key}_{name}'] for key in ('push_arm', 'lift_barrel', 'lift_rod'))
        push_end = blade.location + rotation @ objects[f'push_pin_{name}'].location
        push.rotation_quaternion = Vector((0, -1, 0)).rotation_difference((push_end - push.location).normalized())
        rod.location = blade.location + rotation @ objects[f'lift_pin_{name}'].location
        axis = rod.location - barrel.location
        barrel.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(axis.normalized())
        rod.rotation_quaternion = barrel.rotation_quaternion
        objects[f'piston_{name}'].scale.z = axis.length - BARREL_LENGTH + .053


def blender_point_vector(p):
    return Vector(blender_point(p))


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    dozer = bpy.data.collections.new('Tracked bulldozer')
    scene.collection.children.link(dozer)
    paint = material('Weathered industrial finishes', 0xffffff, .58, .17, vertex_color=True)
    glass = material('Tinted cabin glazing', 0x91A7B1, .14, .11, alpha=.32)
    beacon = material('Amber beacon', 0xE8A540, .31, .10, emissive=True)
    root = pivot(dozer, 'carrier')
    low = model(dozer, root, paint, glass, beacon)
    pose(dozer.objects, 0.6)
    export_vehicle(dozer, glb, 4_000, {'track_shoe': 76}, protected=('Cab glazing', 'beacon'), simplified_meshes=low)
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)
    linked_track_shoes(scene, root, dozer.objects['track_shoe'], AXLE, TRACK, CENTRE_Y, GROUND, PITCH)
    dozer.objects['track_prototype'].hide_set(True)
    for frame, lift in [(1, .6), (61, 0), (121, .6)]:
        pose(dozer.objects, lift)
        blade = dozer.objects['blade']
        blade.keyframe_insert(data_path='location', frame=frame)
        blade.keyframe_insert(data_path='rotation_euler', frame=frame)
        for name in ('left', 'right'):
            for key in ('push_arm', 'lift_barrel', 'lift_rod'):
                obj = dozer.objects[f'{key}_{name}']
                obj.keyframe_insert(data_path='rotation_quaternion', frame=frame)
                if key == 'lift_rod':
                    obj.keyframe_insert(data_path='location', frame=frame)
            dozer.objects[f'piston_{name}'].keyframe_insert(data_path='scale', frame=frame)
    tool = dozer.objects['ripper']
    for frame, depth in ((1, 0), (121, 0), (162, 1), (202, 1), (238, 0)):
        tool.location.z = -0.71 * depth
        tool.keyframe_insert(data_path='location', index=2, frame=frame)
        for side in ('left', 'right'):
            piston = dozer.objects[f'ripper_rod_{side}']
            piston.scale.z = 0.34 + 0.71 * depth
            piston.keyframe_insert(data_path='scale', index=2, frame=frame)
    scene.timeline_markers.new('Travel', frame=1)
    scene.timeline_markers.new('Cut', frame=61)
    scene.timeline_markers.new('Return', frame=121)
    scene.timeline_markers.new('Ripping', frame=162)
    scene.timeline_markers.new('Ripper stowed', frame=238)
    scene.frame_end = 238
    scene.frame_set(1)
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active
        view.region_3d.view_distance = 11
        view.region_3d.view_location = (0, -.7, 1.60)
        view.region_3d.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        view.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
