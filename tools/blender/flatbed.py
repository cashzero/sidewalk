"""Build an original three-axle flatbed with a clear loading side and a shared cargo origin."""
from math import radians
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (CHROME, FRAME, IVORY, RED, RUBBER, STEEL, Mesh,
                          blender_point, material, pivot, truck_wheel)
from vehicle_lod import export_vehicle
from road_truck import BLUE, DARK_BLUE, front_apron, truck_cab

WOOD = (0x817465, 0x7B6958, 0x8C7C6B, 0x73695E, 0x8D7C65)
AXLES = (3.5, -1.8, -3.2)
BED_Y, BED_Z, BED_LENGTH = 1.37, -0.95, 6.4


def deck(collection, root, paint):
    planks, stakes, edging = Mesh(), Mesh(), Mesh()
    pivot(collection, 'deck_cargo', (0, BED_Y, BED_Z), root)
    width = 2.44
    count = 12
    pitch = width / count
    # The plank surfaces define the load plane. The steel frame sits below it.
    for i in range(count):
        x = -width / 2 + pitch * (i + 0.5)
        length = BED_LENGTH
        planks.box((x, BED_Y - 0.033, BED_Z), (pitch - 0.009, 0.066, length), WOOD[i % len(WOOD)])
    planks.build(collection, root, 'Deck boards', paint)

    for side in (-1, 1):
        x = side * 1.186
        edging.section((x, 1.188, BED_Z), (0.103, 0.223, BED_LENGTH + 0.031), 0.025, DARK_BLUE)
        for z in (-3.73, -2.62, -1.50, -0.39, 0.73, 1.84):
            edging.box((side * 1.234, 1.200, z), (0.087, 0.136, 0.17), FRAME)
            edging.box((side * 1.264, 1.246, z), (0.030, 0.027, 0.11), STEEL)
        for z in (-2.98, -0.94, 1.02):
            edging.box((side * 1.241, 1.175, z), (0.022, 0.042, 0.20), 0xBD955B)
    edging.box((0, 1.218, -4.229), (2.43, 0.157, 0.126), DARK_BLUE)
    edging.box((0, 1.217, 2.309), (2.43, 0.162, 0.092), DARK_BLUE)
    for z in (-3.60, -2.30, -1.00, 0.30, 1.60):
        edging.box((0, 1.155, z), (2.20, 0.14, 0.12), FRAME)
    edging.build(collection, root, 'Steel subframe and recessed tie-down pockets', paint)

    # Four separately hinged panels hang outside the bed when both sides are opened.
    for side, side_name in [(-1, 'left'), (1, 'right')]:
        for z, end in [(-2.56, 'rear'), (0.66, 'front')]:
            gate = pivot(collection, f'gate_{side_name}_{end}', (side * 1.283, 1.27, z), root)
            panel = Mesh()
            panel.section((0, 0.148, 0), (0.062, 0.19, 3.12), 0.019, DARK_BLUE)
            panel.section((0, 0.475, 0), (0.070, 0.067, 3.12), 0.018, BLUE)
            for t in (-1.49, -0.48, 0.48, 1.49):
                panel.box((0, 0.335, t), (0.055, 0.248, 0.056), BLUE)
            for t in (-1.18, 1.18):
                panel.box((0, 0.044, t), (0.052, 0.094, 0.13), FRAME)
                stakes.cylinder((side * 1.283, 1.27, z + t - 0.076),
                                (side * 1.283, 1.27, z + t + 0.076), 0.038, STEEL, 8)
            for t in (-1.38, 1.38):
                panel.box((side * 0.041, 0.117, t), (0.032, 0.078, 0.18), STEEL)
            panel.build(collection, gate, f'{side_name} {end} side panel', paint)
    for x in (-1.112, 1.112):
        stakes.box((x, 1.31, 2.36), (0.20, 0.22, 0.26), FRAME)
        stakes.section((x, 1.947, 2.38), (0.14, 1.16, 0.13), 0.029, DARK_BLUE)
    for y, h in ((1.48, 0.18), (1.70, 0.11), (1.94, 0.095), (2.19, 0.095), (2.47, 0.09)):
        stakes.box((0, y, 2.406), (2.11, h, 0.075), BLUE)
    for x in (-0.68, 0.68):
        stakes.box((x, 2.01, 2.46), (0.072, 0.91, 0.067), DARK_BLUE)
    stakes.build(collection, root, 'Cab guard and side hinges', paint)


def build(collection):
    paint = material('Painted chassis and timber', 0xffffff, 0.61, 0.10, vertex_color=True)
    wheel_mat = material('Tyre and rim finishes', 0xffffff, 0.70, 0.07, vertex_color=True)
    glass = material('Tinted glazing', 0x8DA7B2, 0.18, 0.13, alpha=0.34)
    lamp = material('White lamp lenses', 0xFFF1CC, 0.29, 0.13, emissive=True)
    tail = material('Tail lamp lenses', RED, 0.35, 0.09, emissive=True)
    root = pivot(collection, 'carrier')
    body, glazing, front, rear = Mesh(), Mesh(), Mesh(), Mesh()
    truck_cab(body, glazing, front)
    bumper = Mesh()
    front_apron(bumper)
    bumper.build(collection, root, 'Wraparound bumper and wheel arches', paint)
    for side in (-1, 1):
        body.box((side * 0.62, 0.90, 0.03), (0.24, 0.38, 8.82), FRAME)
        body.section((side * 1.04, 1.16, -2.50), (0.40, 0.146, 2.62), 0.031, RUBBER)
        body.box((side * 1.01, 0.61, -3.87), (0.49, 0.47, 0.068), RUBBER)
        body.section((side * 0.98, 0.85, 0.23), (0.40, 0.49, 1.69), 0.078, DARK_BLUE)
        body.box((side * 1.20, 0.92, 0.32), (0.032, 0.080, 0.26), STEEL)
        body.box((side * 1.14, 0.67, 0.23), (0.104, 0.09, 2.20), FRAME)
        rear.box((side * 0.94, 0.91, -4.23), (0.18, 0.096, 0.062), RED)
    for z in AXLES:
        body.cylinder((-0.98, 0.50, z), (0.98, 0.50, z), 0.081, FRAME, 8)
    body.section((0, 0.91, -4.18), (2.40, 0.19, 0.15), 0.043, FRAME)
    body.box((0, 0.86, -4.28), (0.38, 0.095, 0.045), STEEL)
    body.build(collection, root, 'Chassis and crew cab', paint)
    glazing.build(collection, root, 'Cab glazing', glass, tint=False)
    front.build(collection, root, 'headlight', lamp, tint=False)
    rear.build(collection, root, 'tail', tail, tint=False)
    deck(collection, root, paint)

    mount = pivot(collection, 'wheel_prototype', (-0.98, 0.50, AXLES[0]), root)
    wheel_obj = truck_wheel(compact=True).build(collection, mount, 'wheel', wheel_mat)
    wheel_obj.data.transform(Matrix.Diagonal((0.38 / 0.51, 0.50 / 0.603, 0.50 / 0.603, 1.0)))


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    truck = bpy.data.collections.new('Material flatbed')
    scene.collection.children.link(truck)
    build(truck)
    export_vehicle(truck, glb, 3_000, {'wheel': 6}, protected=('Deck boards',))

    # The editable scene previews the gates independently of the simulation.
    for gate in (obj for obj in truck.objects if obj.name.startswith('gate_')):
        side = -1 if gate.location.x < 0 else 1
        for frame, angle in [(1, 0), (73, side * radians(165)), (145, 0)]:
            gate.rotation_euler.y = angle
            gate.keyframe_insert(data_path='rotation_euler', index=1, frame=frame)
    scene.frame_end = 145
    scene.timeline_markers.new('Road', frame=1)
    scene.timeline_markers.new('Unloading', frame=73)
    scene.timeline_markers.new('Ready to depart', frame=145)
    scene.frame_set(1)
    preview = bpy.data.collections.new('Linked wheel previews')
    scene.collection.children.link(preview)
    wheel = truck.objects['wheel']
    for x in (-0.98, 0.98):
        for z in AXLES:
            if (x, z) == (-0.98, AXLES[0]):
                continue
            linked = wheel.copy()
            linked.parent = truck.objects['carrier']
            linked.location = blender_point((x, 0.50, z))
            linked.scale.x = 0.55 / 0.38 if z < 0 else 1
            preview.objects.link(linked)
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active.region_3d
        view.view_distance = 12
        view.view_location = (0, 0, 1.35)
        view.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        area.spaces.active.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
