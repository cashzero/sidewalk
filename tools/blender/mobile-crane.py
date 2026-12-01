"""Build the original four-axle crane in Blender. All authoring dimensions are in metres."""
from math import cos, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector


sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, IVORY, LIGHT, RED, RUBBER, STEEL, YELLOW,
                          Mesh, blender_point, cab, material, pivot, truck_wheel)
from vehicle_lod import export_vehicle


def forged_hook(mesh, tint):
    # Open forged hook, with a tapered nose and a separate latch.
    points = []
    for i in range(15):
        a = -0.8 + i / 14 * 4.8
        r = 0.057 - 0.028 * (i / 14) ** 2
        for j in range(6):
            t = tau * j / 6
            points.append((-0.12 + (0.17 + r * cos(t)) * cos(a),
                           -0.19 - (0.18 + r * cos(t)) * sin(a),
                           r * sin(t)))
    faces = [(i * 6 + j, i * 6 + (j + 1) % 6, (i + 1) * 6 + (j + 1) % 6, (i + 1) * 6 + j)
             for i in range(14) for j in range(6)]
    faces += [tuple(range(6)), tuple(reversed(range(84, 90)))]
    mesh.add(points, faces, tint, smooth=True)



def build(collection):
    paint = material('Painted and weathered steel', 0xffffff, 0.55, 0.16, vertex_color=True)
    tyre = material('Tyre and wheel finishes', 0xffffff, 0.72, 0.05, vertex_color=True)
    glass = material('Tinted cab glazing', 0x8EA9B4, 0.15, 0.1, alpha=0.34)
    lamp = material('Clear lamp lenses', 0xFFF1CB, 0.28, 0.1, emissive=True)
    tail = material('Red lamp lenses', RED, 0.34, 0.08, emissive=True)
    root = pivot(collection, 'carrier')
    body, glazing, lamps, rear_lamps = Mesh(), Mesh(), Mesh(), Mesh()
    for x in (-0.60, 0.60):
        body.box((x, 1.02, -0.05), (0.24, 0.40, 11.00), FRAME)
    body.box((0, 1.40, -0.05), (2.10, 0.26, 10.95), FRAME)
    for side in (-1, 1):
        x = side * 1.11
        for z, length in [(-5.04, 1.22), (-0.19, 3.14), (4.88, 1.42)]:
            y = 1.46 if z > 4 else 1.36
            body.section((x, y, z), (0.33, 0.45, length), 0.072, YELLOW)
            body.box((x, y + 0.25, z), (0.28, 0.045, length - 0.12), FRAME)
        for z in (4.2, 2.8, -2.4, -3.8):
            body.section((x - side * 0.04, 1.31, z), (0.34, 0.12, 1.25), 0.035, DARK_YELLOW)
        for z in (-0.95, 0.02, 0.99):
            body.box((x, 1.655, z), (0.25, 0.045, 0.74), STEEL)
            body.box((side * 1.287, 1.39, z), (0.023, 0.065, 0.25), FRAME)
        for y in (0.66, 0.84):
            body.box((x, y, 5.16), (0.27, 0.047, 0.43), STEEL)
        lamps.box((side * 0.91, 1.02, 5.69), (0.31, 0.13, 0.07), IVORY)
        rear_lamps.box((side * 0.93, 1.02, -5.64), (0.25, 0.11, 0.06), RED)
    body.section((0, 1.02, 5.57), (2.53, 0.26, 0.18), 0.075, FRAME)
    body.section((0, 1.04, -5.53), (2.49, 0.30, 0.18), 0.075, FRAME)
    for z in (4.2, 2.8, -2.4, -3.8):
        body.cylinder((-1.02, 0.60, z), (1.02, 0.60, z), 0.097, FRAME, 8)
    cab(body, glazing, -0.63, 1.09, 4.76, 1.19, 1.65, True)
    body.box((0.58, 1.74, 4.87), (0.78, 0.36, 1.05), YELLOW)
    body.section((0.56, 1.54, 3.56), (0.81, 0.25, 1.25), 0.08, FRAME)
    body.section((0, 2.04, 3.63), (0.43, 1.01, 0.38), 0.05, DARK_YELLOW)
    body.box((0, 2.59, 3.63), (0.56, 0.06, 0.42), RUBBER)
    body.cylinder((0, 1.57, -2.2), (0, 1.77, -2.2), 1.08, BLACK, 20)
    body.cylinder((0, 1.77, -2.2), (0, 1.88, -2.2), 0.94, STEEL, 20)
    for i in range(12):
        a = tau * i / 12
        p = (cos(a) * 0.93, sin(a) * 0.93 - 2.2)
        body.cylinder((p[0], 1.87, p[1]), (p[0], 1.92, p[1]), 0.04, FRAME, 5)

    for end, z in [('front', 3.50), ('rear', -4.68)]:
        body.box((0, 1.50, z), (2.18, 0.23, 0.57), DARK_YELLOW)
        for side, s in [('left', -1), ('right', 1)]:
            name = f'{end}_{side}'
            beam = pivot(collection, f'beam_{name}', (s * 0.95, 1.46, z + s * 0.13), root)
            slider, pad, rod = Mesh(), Mesh(), Mesh()
            slider.box((-s * 0.98, 0, 0), (1.96, 0.17, 0.22), YELLOW)
            slider.cylinder((0, -0.27, 0), (0, 0.16, 0), 0.115, DARK_YELLOW)
            slider.box((0, -0.12, 0), (0.31, 0.16, 0.30), YELLOW)
            slider.build(collection, beam, f'{name}_jack_housing', paint)
            foot = pivot(collection, f'foot_{name}', (0, -0.23, 0), beam)
            pad.section((0, 0, 0), (0.63, 0.10, 0.57), 0.06, FRAME)
            pad.build(collection, foot, f'{name}_pad', paint)
            rod.cylinder((0, 0, 0), (0, 1, 0), 0.064, CHROME)
            rod.build(collection, foot, f'jack_rod_{name}', paint).scale.z = 0.22

    body.build(collection, root, 'Carrier frame and road cab', paint)
    glazing.build(collection, root, 'Road cab glazing', glass, tint=False)
    lamps.build(collection, root, 'headlight', lamp, tint=False)
    rear_lamps.build(collection, root, 'tail', tail, tint=False)

    wheel = truck_wheel()
    wheel_parent = pivot(collection, 'wheel_prototype', (-1.02, 0.603, 4.2), root)
    wheel.build(collection, wheel_parent, 'wheel', tyre)

    turret = pivot(collection, 'turret', (0, 2.6, -2.2), root)
    upper, windows = Mesh(), Mesh()
    upper.section((0, -0.45, -0.67), (2.34, 0.54, 3.35), 0.13, YELLOW)
    upper.section((0, -0.17, -2.02), (2.28, 0.72, 0.94), 0.13, DARK_YELLOW)
    upper.section((0, -0.05, -2.42), (2.15, 0.48, 0.16), 0.08, FRAME)
    upper.section((0, -0.69, 1.12), (0.59, 0.25, 1.05), 0.045, DARK_YELLOW)
    for s in (-1, 1):
        upper.section((0.52 * s, -0.12, -0.48), (0.17, 0.90, 1.20), 0.07, YELLOW)
        upper.cylinder((0.58 * s, 0, 0), (0.64 * s, 0, 0), 0.18, STEEL)
        for y in (-0.17, -0.065, 0.04, 0.145):
            upper.box((s * 1.147, y, -2.08), (0.04, 0.038, 0.44), FRAME)
        for y in (-0.21, -0.02, 0.17):
            upper.box((0.78 * s, y, -2.503), (0.26, 0.12, 0.044), RED if y != -0.02 else IVORY)
    cab(upper, windows, 0.88, -0.36, 0.85, 0.84, 1.39, False)
    upper.build(collection, turret, 'Slew deck, counterweights and lift cab', paint)
    windows.build(collection, turret, 'Lift cab glazing', glass, tint=False)

    boom = pivot(collection, 'boom', parent=turret)
    for i in range(5):
        stage = pivot(collection, f'boom_{i + 1}', (0, 0, 0.11 * i), boom)
        steel = Mesh()
        length, w, h = 10.56 - 0.128 * i, 0.88 - 0.137 * i, 0.86 - 0.132 * i
        steel.section((0, 0, length / 2), (w, h, length), 0.08 - i * 0.011,
                      LIGHT if i % 2 == 0 else YELLOW, wall=0.024)
        steel.section((0, 0, length - 0.21), (w + 0.045, h + 0.043, 0.20),
                      0.08 - i * 0.011, DARK_YELLOW, wall=0.021)
        if i == 0:
            for s in (-1, 1):
                for z in (0.8, 2.3, 3.8):
                    steel.box((s * (w / 2 + 0.013), 0.025, z), (0.032, 0.055, 0.31), DARK_YELLOW)
        steel.build(collection, stage, f'Telescoping tube {i + 1}', paint)

    head = pivot(collection, 'boom_head', (0, 0, 11), boom)
    cheek = Mesh()
    cheek.cylinder((-0.17, 0, -0.22), (0.17, 0, -0.22), 0.22, FRAME, 14)
    for s in (-1, 1):
        cheek.section((s * 0.18, 0, -0.28), (0.075, 0.36, 0.58), 0.024, YELLOW)
        cheek.cylinder((s * 0.215, 0, -0.22), (s * 0.245, 0, -0.22), 0.065, CHROME, 8)
    cheek.build(collection, head, 'Boom head sheave', paint)

    barrel = Mesh()
    base_pin = (0, -0.72, 1.47)
    barrel.cylinder((0, 0, 0), (0, 2.03, 0), 0.17, DARK_YELLOW, 12)
    barrel.cylinder((0, 1.94, 0), (0, 2.12, 0), 0.188, FRAME, 12)
    barrel.cylinder((-0.22, 0, 0), (0.22, 0, 0), 0.113, STEEL)
    barrel_joint = pivot(collection, 'luff_barrel', base_pin, turret)
    barrel.build(collection, barrel_joint, 'Luff cylinder barrel', paint)
    rod_at = (0, -0.40, 3.75)
    rod_anchor = pivot(collection, 'luff_anchor', rod_at, boom)
    rod_joint = pivot(collection, 'luff_rod', rod_at, turret)
    pin, piston = Mesh(), Mesh()
    pin.cylinder((-0.17, 0, 0), (0.17, 0, 0), 0.14, DARK_YELLOW)
    pin.build(collection, rod_joint, 'Luff rod pin', paint)
    piston.cylinder((0, -1, 0), (0, 0, 0), 0.095, CHROME, 12)
    piston.build(collection, rod_joint, 'luff_piston', paint).scale.z = 0.31
    direction = (rod_anchor.location - barrel_joint.location).normalized()
    for joint in (barrel_joint, rod_joint):
        joint.rotation_mode = 'QUATERNION'
        joint.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(direction)

    block = Mesh()
    for s in (-1, 1):
        block.section((s * 0.135, 0.32, 0), (0.10, 0.51, 0.35), 0.034, YELLOW)
        block.cylinder((s * 0.183, 0.35, 0), (s * 0.207, 0.35, 0), 0.075, STEEL, 10)
    block.cylinder((-0.14, 0.35, 0), (0.14, 0.35, 0), 0.20, FRAME, 14)
    block.cylinder((0, -0.06, 0), (0, 0.18, 0), 0.085, STEEL)
    forged_hook(block, FRAME)
    block.cylinder((-0.115, -0.05, 0), (-0.25, -0.18, 0), 0.025, STEEL, 6)
    block.build(collection, pivot(collection, 'hook_block', (0, -0.73, 11), boom), 'Hook and sheave block', paint)


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    crane = bpy.data.collections.new('Mobile crane')
    scene.collection.children.link(crane)
    build(crane)
    export_vehicle(crane, glb, 4_000, {'wheel': 8})

    # Show all eight linked wheels and the road pose in the editable file.
    preview = bpy.data.collections.new('Linked wheel previews')
    scene.collection.children.link(preview)
    wheel = crane.objects['wheel']
    for x in (-1.02, 1.02):
        for z in (4.2, 2.8, -2.4, -3.8):
            if (x, z) == (-1.02, 4.2):
                continue
            linked = wheel.copy()
            linked.parent = crane.objects['carrier']
            linked.location = blender_point((x, 0.603, z))
            preview.objects.link(linked)
    boom, hook = crane.objects['boom'], crane.objects['hook_block']
    rod, barrel = crane.objects['luff_rod'], crane.objects['luff_barrel']
    boom.rotation_euler.x = -0.08
    rotation = boom.rotation_euler.to_matrix()
    hook.location = crane.objects['boom_head'].location + rotation.inverted() @ Vector((0, 0, -1.5))
    hook.rotation_euler.x = 0.08
    rod.location = rotation @ crane.objects['luff_anchor'].location
    delta = rod.location - barrel.location
    barrel.rotation_quaternion = rod.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    crane.objects['luff_piston'].scale.z = delta.length - 1.98
    for obj in scene.objects:
        obj.select_set(False)
    for viewport in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = viewport.spaces.active.region_3d
        view.view_distance = 16
        view.view_location = (0, -0.8, 1.45)
        view.view_rotation = Vector((7, -12, 7)).to_track_quat('Z', 'Y')
        viewport.spaces.active.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
