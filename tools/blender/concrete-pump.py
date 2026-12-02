"""Build an original truck-mounted concrete pump with the simulator's four arm pivots."""
from math import atan2, cos, pi, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, FRAME, IVORY, RED, RUBBER, STEEL,
                          Mesh, blender_point, cab, material, pivot, truck_wheel)
from vehicle_lod import export_vehicle


AMBER = 0xCA873D
DARK_AMBER = 0xA86833
CREAM = 0xD9DBD1
GREEN = 0x4D6562
DARK_GREEN = 0x415854
LENGTHS = (9.6, 8.6, 8.0, 7.2)
FOLD = (0.045, -3.12, 3.135, -3.14)
AXLES = (3.6, 2.2, -2.2, -3.6)
LANES = (-0.57, -0.18, 0.23, 0.60)


def hopper(collection, root, paint):
    shell, hardware, paddle = Mesh(), Mesh(), Mesh()
    bottom = [(-0.57, 1.23, -4.92), (0.57, 1.23, -4.92), (0.57, 1.23, -4.21), (-0.57, 1.23, -4.21)]
    lip = [(-0.91, 1.99, -5.22), (0.91, 1.99, -5.22), (0.91, 1.99, -3.97), (-0.91, 1.99, -3.97)]
    outer = [(x * 1.09, y + 0.04, -4.595 + (z + 4.595) * 1.10) for x, y, z in lip]
    shell.quad(*reversed(bottom), FRAME)
    for k in range(4):
        j = (k + 1) % 4
        shell.quad(bottom[j], lip[j], lip[k], bottom[k], STEEL)
        shell.quad(lip[j], outer[j], outer[k], lip[k], CHROME)
        shell.quad(outer[j], (bottom[j][0], 1.14, bottom[j][2]),
                   (bottom[k][0], 1.14, bottom[k][2]), outer[k], GREEN)
    shell.box((0, 1.16, -4.56), (1.16, 0.15, 0.72), FRAME)
    for k in range(8):
        hardware.box(((k - 3.5) * 0.225, 1.99, -4.595), (0.042, 0.036, 1.24), STEEL)
    for z in (-5.02, -4.59, -4.17):
        hardware.box((0, 1.96, z), (1.78, 0.038, 0.05), FRAME)
    for s in (-1, 1):
        hardware.box((s * 0.87, 1.70, -4.37), (0.12, 0.28, 0.23), FRAME)
        hardware.box((s * 0.97, 2.07, -4.08), (0.07, 0.085, 0.22), STEEL)
    hardware.cylinder((0.30, 1.32, -4.84), (0.30, 1.25, -5.08), 0.135, DARK_AMBER)
    hardware.cylinder((0.30, 1.25, -5.08), (0.46, 0.83, -5.08), 0.135, DARK_AMBER)
    hardware.cylinder((0.46, 0.83, -5.08), (0.98, 0.83, -5.08), 0.135, DARK_AMBER)
    hardware.cylinder((0.98, 0.83, -5.08), (1.14, 0.83, -5.08), 0.163, STEEL)
    shell.build(collection, root, 'Open receiving hopper', paint)
    hardware.build(collection, root, 'Hopper guard and line coupling', paint)
    agitator = pivot(collection, 'hopper_agitator', (0, 1.49, -4.57), root)
    paddle.cylinder((-0.67, 0, 0), (0.67, 0, 0), 0.09, DARK_AMBER)
    for x, y, z in [(-0.42, 0.22, 0), (0, -0.15, 0.15), (0.42, 0.1, -0.18)]:
        paddle.cylinder((x, 0, 0), (x, y, z), 0.052, DARK_AMBER, 6)
        paddle.box((x, y, z), (0.23, 0.074, 0.12), STEEL)
    paddle.build(collection, agitator, 'Agitator shaft and paddles', paint)


def support(collection, root, body, paint, name, side, end):
    # Long diagonal tubes meet at staggered heights so the left and right slides clear each other.
    height = 2.02 + side * 0.135
    z = 1.83 if end == 1 else -2.95
    direction = Vector((side * 0.84, end * 0.54, 0)).normalized()
    guide = pivot(collection, f'guide_{name}', (side * 1.01, height, z), root)
    guide.rotation_euler.z = atan2(direction.x, direction.y)
    housing, beam_mesh, foot_mesh, rod_mesh = Mesh(), Mesh(), Mesh(), Mesh()
    housing.section((0, 0, -0.85), (0.32, 0.26, 1.54), 0.027, DARK_GREEN, wall=0.036)
    housing.build(collection, guide, f'Support guide {name}', paint)
    beam = pivot(collection, f'beam_{name}', parent=guide)
    beam_mesh.section((0, 0, -1.34), (0.218, 0.171, 2.55), 0.024, AMBER)
    beam_mesh.cylinder((0, -0.30, 0), (0, 0.34, 0), 0.12, AMBER)
    for i in range(3):
        beam_mesh.box((0, 0.099, -0.12 - i * 0.13), (0.205, 0.018, 0.045), FRAME)
    beam_mesh.build(collection, beam, f'Beam and jack housing {name}', paint)
    foot = pivot(collection, f'foot_{name}', (0, -0.27, 0), beam)
    foot_mesh.section((0, 0, 0), (0.57, 0.10, 0.56), 0.06, FRAME)
    foot_mesh.build(collection, foot, f'Pad {name}', paint)
    rod_mesh.cylinder((0, 0, 0), (0, 1, 0), 0.062, CHROME, 8)
    rod_mesh.build(collection, foot, f'jack_rod_{name}', paint).scale.z = 0.27
    body.box((side * 0.79, height + 0.20, z), (0.52, 0.12, 0.56), DARK_GREEN)


def aim_rams(objects):
    for k in range(1, 5):
        base, anchor, rod = (objects[f'ram_{part}_{k}'] for part in ('barrel', 'anchor', 'rod'))
        section = anchor.parent
        rod.location = section.location + section.rotation_euler.to_matrix() @ anchor.location
        delta = rod.location - base.location
        base.rotation_quaternion = rod.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
        objects[f'ram_piston_{k}'].scale.z = delta.length - 0.77


def boom(collection, root, paint):
    turret = pivot(collection, 'turret', (0, 3.5, 1.9), root)
    upper = Mesh()
    upper.cylinder((0, -1.35, 0), (0, -1.14, 0), 0.68, GREEN, 16)
    upper.section((0, -0.82, 0), (1.05, 0.81, 0.92), 0.12, AMBER)
    upper.cylinder((-0.73, 0, 0), (0.16, 0, 0), 0.143, DARK_AMBER)
    upper.section((-0.57, -0.35, 0), (0.24, 0.68, 0.48), 0.046, AMBER)
    upper.cylinder((0.32, -1.05, -0.16), (0.32, -0.25, -0.16), 0.084, STEEL)
    upper.cylinder((0.32, -0.25, -0.16), (0, 0, 0), 0.077, STEEL)
    upper.build(collection, turret, 'Slew pedestal', paint)
    parent = turret
    for k, (length, lane) in enumerate(zip(LENGTHS, LANES)):
        i = k + 1
        offset = LENGTHS[k - 1] if k else 0
        arm = pivot(collection, f'boom_{i}', (0, 0, offset), parent)
        tube, barrel, eye, piston = Mesh(), Mesh(), Mesh(), Mesh()
        width = (0.269, 0.249, 0.226, 0.204)[k]
        depth = (0.43, 0.35, 0.29, 0.25)[k]
        stations = [(0.075, width * 0.91, depth * 0.77), (0.48, width, depth),
                    (length * 0.49, width * 0.86, depth * 0.81),
                    (length - 0.38, width * 0.70, depth * 0.66), (length - 0.08, width * 0.63, depth * 0.59)]
        vertices = [point for z, w, h in stations for point in tube.ring((lane, 0, z), w, h, 0.045)]
        faces = [(a + j, a + (j + 1) % 8, a + 8 + (j + 1) % 8, a + 8 + j)
                 for a in range(0, 32, 8) for j in range(8)]
        tube.add(vertices, [tuple(reversed(range(8))), *faces, tuple(range(32, 40))], AMBER)
        tube.cylinder((lane - width / 2 - 0.04, 0, 0),
                      (lane + width / 2 + 0.035, 0, 0), depth * 0.50, DARK_AMBER, 10)
        tube.cylinder((lane - width / 2 - 0.063, 0, 0),
                      (lane + width / 2 + 0.065, 0, 0), 0.076, STEEL, 8)
        tube.cylinder((lane - width * 0.36, 0, length),
                      (lane + width * 0.36, 0, length), depth * 0.34, DARK_AMBER, 10)

        # The line elbows run through a swivel on each hinge axis, so the pipes stay connected while folding.
        px = lane + 0.153
        py = -depth * 0.29
        radius = 0.055
        previous_pipe = LANES[k - 1] + 0.153 if k else 0
        tube.cylinder((previous_pipe, 0, 0), (px, 0, 0), 0.066, STEEL, 10)
        for end, dz in [(0, 1), (length, -1)]:
            tube.cylinder((px, 0, end), (px, py * 0.72, end + dz * 0.13), radius, STEEL, 8)
            tube.cylinder((px, py * 0.72, end + dz * 0.13), (px, py, end + dz * 0.23), radius, STEEL, 8)
        tube.cylinder((px, py, 0.23), (px, py, length - 0.23), radius, GREEN, 8)
        for z in (0.29, length * 0.33, length * 0.67, length - 0.29):
            tube.cylinder((px, py, z - 0.036), (px, py, z + 0.036), 0.075, STEEL, 8)
        if k == 3:
            tube.cylinder((0, 0, length), (px, 0, length), 0.068, STEEL, 10)
            tip = pivot(collection, 'boom_tip', (0, 0, length), arm)
            coupling = Mesh()
            coupling.cylinder((0, 0, -0.08), (0, 0, 0.075), 0.093, DARK_GREEN, 10)
            coupling.build(collection, tip, 'End hose swivel', paint)
        tube.build(collection, arm, f'Section {i} and delivery pipe', paint)

        side = lane - width * 0.71
        base_at = (side, -0.68, -0.42) if k == 0 else (side, 0.20 if k % 2 else -0.20, offset - 0.53)
        end_at = (side, -0.22 if k % 2 == 0 else 0.22, 1.67 if k == 0 else 1.45)
        base = pivot(collection, f'ram_barrel_{i}', base_at, parent)
        rod = pivot(collection, f'ram_rod_{i}', parent=parent)
        pivot(collection, f'ram_anchor_{i}', end_at, arm)
        bracket = Mesh()
        bracket.cylinder((side, end_at[1], end_at[2]), (lane, 0, end_at[2]), 0.069, DARK_AMBER, 8)
        bracket.build(collection, arm, f'Ram rod mounting lug {i}', paint)
        mounting = Mesh()
        mounting.cylinder(base_at, ((LANES[k - 1] if k else -0.44), 0 if k else -0.67, base_at[2]),
                          0.076, DARK_AMBER, 8)
        mounting.build(collection, parent, f'Ram barrel mounting lug {i}', paint)
        for pivot_obj in (base, rod):
            pivot_obj.rotation_mode = 'QUATERNION'
        barrel.cylinder((0, 0, 0), (0, 0.86, 0), 0.088, DARK_AMBER, 10)
        barrel.cylinder((0, 0.77, 0), (0, 0.88, 0), 0.10, FRAME, 10)
        barrel.cylinder((-0.08, 0, 0), (0.08, 0, 0), 0.069, STEEL, 8)
        eye.cylinder((-0.08, 0, 0), (0.08, 0, 0), 0.069, STEEL, 8)
        piston.cylinder((0, -1, 0), (0, 0, 0), 0.050, CHROME, 10)
        barrel.build(collection, base, f'Ram barrel {i}', paint)
        eye.build(collection, rod, f'Ram pin {i}', paint)
        piston.build(collection, rod, f'ram_piston_{i}', paint)
        parent = arm
    aim_rams(collection.objects)


def carrier(collection):
    paint = material('Painted and weathered steel', 0xffffff, 0.57, 0.15, vertex_color=True)
    rubber = material('Tyre and rim finishes', 0xffffff, 0.70, 0.07, vertex_color=True)
    glass = material('Tinted glazing', 0x90A5AB, 0.17, 0.10, alpha=0.35)
    white_lamp = material('Clear lamp lenses', 0xFFF2D0, 0.29, 0.10, emissive=True)
    red_lamp = material('Red lamp lenses', RED, 0.38, 0.10, emissive=True)
    root = pivot(collection, 'carrier')
    body, windows, front, rear = Mesh(), Mesh(), Mesh(), Mesh()
    cab(body, windows, 0, 1.12, 4.08, 2.36, 1.97, True, CREAM, IVORY, driver_x=-0.56)
    body.worker_seat['nearLod'] = 2  # The boom and rigging share the carrier's triangle budget.
    for s in (-1, 1):
        body.box((s * 0.61, 0.99, 0.0), (0.25, 0.36, 9.6), FRAME)
        body.section((s * 1.01, 1.42, -2.89), (0.40, 0.20, 3.06), 0.053, FRAME)
        body.section((s * 1.01, 1.40, 2.94), (0.43, 0.17, 2.69), 0.047, FRAME)
        body.section((s * 0.87, 1.55, -0.16), (0.64, 0.64, 2.53), 0.079, GREEN)
        body.box((s * 1.16, 1.78, -0.18), (0.11, 0.047, 2.45), STEEL)
        body.box((s * 1.196, 1.54, -0.65), (0.026, 0.080, 0.28), FRAME)
        body.box((s * 1.174, 0.93, 4.56), (0.18, 0.061, 0.59), STEEL)
        body.cylinder((s * 1.16, 2.02, 4.59), (s * 1.31, 2.15, 4.62), 0.030, FRAME, 6)
        body.box((s * 1.31, 2.17, 4.63), (0.071, 0.26, 0.12), FRAME)
        front.section((s * 0.90, 1.21, 5.079), (0.35, 0.12, 0.052), 0.033, IVORY)
        rear.box((s * 0.94, 1.06, -5.087), (0.24, 0.11, 0.060), RED)
        for k in range(6):
            body.box((s * 1.197, 1.67, 0.54 - k * 0.10), (0.026, 0.12, 0.039), DARK_GREEN)
    body.section((0, 1.10, 4.99), (2.47, 0.25, 0.34), 0.067, FRAME)
    body.section((0, 1.03, -5.0), (2.38, 0.21, 0.16), 0.043, FRAME)
    body.box((0, 1.34, 5.081), (1.29, 0.24, 0.065), FRAME)
    for k in range(4):
        body.box((0, 1.253 + k * 0.057, 5.122), (1.18, 0.018, 0.024), STEEL)
    body.section((0, 1.69, 0.120), (1.60, 0.70, 7.60), 0.08, DARK_GREEN)
    body.cylinder((0, 2.042, 1.9), (0, 2.14, 1.9), 0.79, FRAME, 20)
    body.cylinder((0, 2.14, 1.9), (0, 2.17, 1.9), 0.71, STEEL, 20)
    for s in (-1, 1):
        body.cylinder((s * 0.58, 2.015, -3.40), (s * 0.64, 3.28, -3.52), 0.065, GREEN, 6)
        body.box((s * 0.60, 3.312, -3.52), (0.31, 0.11, 0.25), DARK_GREEN)
        body.box((s * 0.60, 3.388, -3.52), (0.29, 0.045, 0.22), RUBBER)
    body.cylinder((-0.69, 3.30, -3.52), (0.69, 3.30, -3.52), 0.048, FRAME, 6)
    for z in AXLES:
        body.cylinder((-0.98, 0.55, z), (0.98, 0.55, z), 0.089, FRAME, 8)

    for end, end_name in [(1, 'front'), (-1, 'rear')]:
        for side, side_name in [(-1, 'left'), (1, 'right')]:
            support(collection, root, body, paint, f'{end_name}_{side_name}', side, end)

    body.build(collection, root, 'Carrier and road cab', paint)
    windows.build(collection, root, 'Cab glazing', glass, tint=False)
    front.build(collection, root, 'headlight', white_lamp, tint=False)
    rear.build(collection, root, 'tail', red_lamp, tint=False)
    wheel = truck_wheel(compact=True)
    wheel_parent = pivot(collection, 'wheel_prototype', (-0.98, 0.55, AXLES[0]), root)
    wheel_obj = wheel.build(collection, wheel_parent, 'wheel', rubber)
    wheel_obj.data.transform(Matrix.Diagonal((0.38 / 0.51, 0.55 / 0.603, 0.55 / 0.603, 1.0)))
    hopper(collection, root, paint)
    boom(collection, root, paint)


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    truck = bpy.data.collections.new('Concrete pump')
    scene.collection.children.link(truck)
    carrier(truck)
    # Leave room for the articulated hose, concrete stream and ground line drawn by the renderer.
    export_vehicle(truck, glb, 2_750, {'wheel': 8})

    preview = bpy.data.collections.new('Road pose previews')
    scene.collection.children.link(preview)
    wheel = truck.objects['wheel']
    for x in (-0.98, 0.98):
        for z in AXLES:
            if (x, z) == (-0.98, AXLES[0]):
                continue
            linked = wheel.copy()
            linked.parent = truck.objects['carrier']
            linked.location = blender_point((x, 0.55, z))
            linked.scale.x = 0.51 / 0.38 if z < 0 else 1
            preview.objects.link(linked)
    truck.objects['turret'].rotation_euler.z = pi
    for i, angle in enumerate(FOLD, start=1):
        truck.objects[f'boom_{i}'].rotation_euler.x = -angle
    aim_rams(truck.objects)
    # Preview the removable hose in the touring pose. The game creates and positions its own hose.
    hose = Mesh()
    hose.cylinder((0, 0, -2.92), (0, 0, 0), 0.076, RUBBER, 10)
    hose.build(preview, truck.objects['boom_tip'], 'Folded delivery hose', truck.objects['wheel'].data.materials[0])
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active.region_3d
        view.view_distance = 13
        view.view_location = (0, 1.5, 1.9)
        view.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        area.spaces.active.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
