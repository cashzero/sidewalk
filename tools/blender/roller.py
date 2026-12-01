"""Build an original 10-tonne vibratory single-drum roller with articulated steering."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, IVORY, LIGHT, RED, RUBBER, STEEL,
                          YELLOW, Mesh, blender_point, material, pivot)
from tyre_finish import TYRE_TINT, TYRE_UV, tyre_lug, tyre_material
from vehicle_lod import export_vehicle, triangles


HINGE_Z = 0.35
DRUM_R = 0.75
DRUM_Y = 0.75
DRUM_LOCAL_Z = 1.25  # world z = 1.60 m at steer = 0
REAR_WHEEL = (0.82, 0.72, -1.30)

STEER_BASE = (0.44, 0.88, -0.18)
STEER_PIN = (0.44, 0.88, 0.40)  # relative to front hinge -> world z = 0.75 at steer = 0
STEER_BARREL = 0.50
STEER_OVERLAP = 0.05


def loft_rings(mesh, rings, tint):
    n = len(rings[0])
    verts = [p for ring in rings for p in ring]
    faces = [tuple(reversed(range(n)))]
    for r in range(len(rings) - 1):
        a, b = r * n, (r + 1) * n
        for i in range(n):
            j = (i + 1) % n
            faces.append((a + i, a + j, b + j, b + i))
    last = (len(rings) - 1) * n
    faces.append(tuple(range(last, last + n)))
    mesh.add(verts, faces, tint)


def rear_tractor_wheel(detail):
    """Wide deep-lug agricultural/compactor rear tyre (r = 0.72 m, w = 0.56 m)."""
    mesh = Mesh()
    if detail:
        profile = [
            (-0.275, 0.36), (-0.275, 0.56), (-0.235, 0.66), (-0.175, 0.70),
            (0.175, 0.70), (0.235, 0.66), (0.275, 0.56), (0.275, 0.36),
        ]
        mesh.lathe_x(profile, TYRE_TINT, 20, TYRE_UV[1])
        mesh.cylinder((-0.278, 0, 0), (0.278, 0, 0), 0.37, YELLOW, 14)
        mesh.cylinder((-0.292, 0, 0), (0.292, 0, 0), 0.16, FRAME, 10)
        lugs = 14
        for i in range(lugs):
            a = tau * i / lugs
            for x, off, slant in [(-0.115, -0.04, 0.10), (0.115, 0.04, -0.10)]:
                t = a + off
                tyre_lug(mesh, [(x + u, r, t + v) for u, r, v in [
                    (-0.105, 0.720, -0.075 - slant * 0.4), (-0.105, 0.720, 0.075 - slant * 0.4),
                    (0.105, 0.720, 0.075 + slant * 0.4), (0.105, 0.720, -0.075 + slant * 0.4),
                ]], .175)
        for s in (-1, 1):
            for i in range(8):
                a = tau * i / 8
                y, z = cos(a) * 0.25, sin(a) * 0.25
                mesh.cylinder((s * 0.276, y, z), (s * 0.298, y, z), 0.024, STEEL, 5)
    else:
        profile = [(-0.275, 0.37), (-0.275, 0.69), (-0.18, 0.72), (0.18, 0.72), (0.275, 0.69), (0.275, 0.37)]
        mesh.lathe_x(profile, TYRE_TINT, 32, TYRE_UV[0])
        mesh.cylinder((-0.278, 0, 0), (0.278, 0, 0), 0.37, YELLOW, 8)
    return mesh


def steel_drum(detail):
    """Machined 2.08 m wide vibratory steel drum with recessed hubs and rotation witness ribs."""
    mesh = Mesh()
    segs = 28 if detail else 16
    half_w = 1.04
    # Main cylindrical drum shell (recessed 6 mm so witness strips and edge bands meet DRUM_R = 0.75 m at ground)
    mesh.cylinder((-half_w, 0, 0), (half_w, 0, 0), DRUM_R - 0.006, STEEL, segs)
    # Recessed vibration-motor hubs on both sides
    for s in (-1, 1):
        mesh.cylinder((s * half_w, 0, 0), (s * (half_w + 0.055), 0, 0), 0.48, DARK_YELLOW, 14 if detail else 8)
        mesh.cylinder((s * (half_w + 0.05), 0, 0), (s * (half_w + 0.09), 0, 0), 0.24, FRAME, 10 if detail else 6)
        if detail:
            for i in range(8):
                a = tau * i / 8
                y, z = cos(a) * 0.35, sin(a) * 0.35
                mesh.cylinder((s * (half_w + 0.05), y, z), (s * (half_w + 0.075), y, z), 0.024, STEEL, 5)
    # Subtle welded edge rings & rotation witness strips flush with outer rolling radius DRUM_R
    for x in (-0.98, 0.98):
        mesh.cylinder((x - 0.025, 0, 0), (x + 0.025, 0, 0), DRUM_R, FRAME, segs)
    strips = 6 if detail else 4
    for i in range(strips):
        a = tau * i / strips
        y, z = cos(a) * (DRUM_R - 0.006), sin(a) * (DRUM_R - 0.006)
        mesh.box((0, y, z), (1.92, 0.012, 0.012), FRAME)
    return mesh


def front_yoke(detail):
    """Articulated front drum fork, shock mounts, front bumper, scraper bars and front work lamps."""
    body, lamps = Mesh(), Mesh()
    # Articulation clevis housing at local (0, 0.88, 0)
    body.cylinder((0, 0.56, 0), (0, 1.22, 0), 0.20, FRAME, 12 if detail else 8)
    body.box((0, 0.88, 0.26), (0.98, 0.42, 0.34), FRAME)
    # Rear crossbar behind drum + heavy side yoke arms + front wrap-around bumper
    if detail:
        body.section((0, 0.96, 0.42), (2.34, 0.32, 0.26), 0.05, YELLOW)
        body.section((0, 0.92, 2.16), (2.34, 0.30, 0.24), 0.05, YELLOW)
    else:
        body.box((0, 0.96, 0.42), (2.34, 0.32, 0.26), YELLOW)
        body.box((0, 0.92, 2.16), (2.34, 0.30, 0.24), YELLOW)
    for s in (-1, 1):
        x = s * 1.14
        if detail:
            body.section((x, 0.86, DRUM_LOCAL_Z), (0.14, 0.42, 1.88), 0.03, YELLOW)
        else:
            body.box((x, 0.86, DRUM_LOCAL_Z), (0.14, 0.42, 1.88), YELLOW)
        # Side drum-drive bearing housing & rubber isolator pad
        body.cylinder((x - s * 0.07, DRUM_Y, DRUM_LOCAL_Z),
                      (x + s * 0.11, DRUM_Y, DRUM_LOCAL_Z), 0.28, FRAME, 12 if detail else 8)
        body.cylinder((x + s * 0.10, DRUM_Y, DRUM_LOCAL_Z),
                      (x + s * 0.14, DRUM_Y, DRUM_LOCAL_Z), 0.16, DARK_YELLOW, 10 if detail else 6)
        # Steering ram mounting lug on front frame
        body.box((s * STEER_PIN[0], STEER_PIN[1], STEER_PIN[2]), (0.10, 0.14, 0.12), FRAME)
        # Front work lamps recessed on bumper corners
        body.box((s * 0.88, 0.94, 2.27), (0.18, 0.11, 0.04), BLACK)
        lamps.box((s * 0.88, 0.94, 2.295), (0.14, 0.08, 0.025), IVORY)
    # Front and rear drum scraper bars clearing the steel cylinder
    for dz in (-0.80, 0.80):
        body.box((0, 0.72, DRUM_LOCAL_Z + dz), (2.06, 0.06, 0.05), FRAME)
        body.box((0, 0.67, DRUM_LOCAL_Z + dz * 0.97), (2.04, 0.05, 0.024), RUBBER)
    return body, lamps


def rear_tractor(detail):
    """Rear chassis, sloped diesel engine hood, open ROPS canopy, operator station and controls."""
    body, lamps_front, lamps_rear, beacon = Mesh(), Mesh(), Mesh(), Mesh()

    # Lower rear chassis spine & rear axle housing (clears large rear tyres at x = +/- 0.82, z = -1.30)
    if detail:
        body.section((0, 0.82, -0.92), (0.98, 0.56, 2.48), 0.06, FRAME)
    else:
        body.box((0, 0.82, -0.92), (0.98, 0.56, 2.48), FRAME)
    body.cylinder((-0.78, REAR_WHEEL[1], REAR_WHEEL[2]),
                  (0.78, REAR_WHEEL[1], REAR_WHEEL[2]), 0.15, FRAME, 10 if detail else 6)
    # Front articulation yoke ears mating with front hinge at z = HINGE_Z
    for y in (0.52, 1.24):
        body.box((0, y, 0.20), (0.44, 0.10, 0.42), FRAME)
    body.cylinder((0, 0.46, HINGE_Z), (0, 1.30, HINGE_Z), 0.085, STEEL, 10 if detail else 6)

    # Rear mudguards / upper fenders & side platform deck
    if detail:
        body.section((0, 1.56, -0.25), (1.76, 0.24, 1.22), 0.05, YELLOW)
        body.section((0, 1.72, -0.25), (1.58, 0.10, 1.14), 0.03, FRAME)  # anti-slip operator floor
    else:
        body.box((0, 1.58, -0.25), (1.76, 0.30, 1.22), YELLOW)
        body.box((0, 1.74, -0.25), (1.58, 0.08, 1.14), FRAME)

    # Sloped rear engine hood (modern compactor silhouette sloping down toward the tail for visibility)
    if detail:
        hood_rings = [
            body.ring((0, 1.54, -0.82), 1.48, 0.86, 0.10),
            body.ring((0, 1.50, -1.55), 1.44, 0.80, 0.10),
            body.ring((0, 1.38, -2.18), 1.34, 0.68, 0.10),
            body.ring((0, 1.26, -2.42), 1.16, 0.54, 0.09),
        ]
        loft_rings(body, hood_rings, YELLOW)
        # Rear radiator louver grille & lower cast bumper counterweight
        body.box((0, 1.28, -2.43), (0.86, 0.34, 0.04), BLACK)
        for y in (1.17, 1.24, 1.31, 1.38):
            body.box((0, y, -2.455), (0.78, 0.022, 0.022), STEEL)
        body.section((0, 0.86, -2.30), (1.64, 0.36, 0.34), 0.06, FRAME)
        for s in (-1, 1):
            for i in range(6):
                body.box((s * 0.725, 1.52 - i * 0.02, -1.06 - i * 0.14), (0.025, 0.26, 0.055), FRAME)
        # Curved vertical exhaust muffler stack on rear-left of hood
        body.cylinder((-0.56, 1.78, -1.55), (-0.56, 2.38, -1.58), 0.052, FRAME, 8)
        body.cylinder((-0.56, 2.36, -1.58), (-0.56, 2.48, -1.68), 0.044, STEEL, 8)
        # Air intake pre-cleaner stack on rear-right
        body.cylinder((0.52, 1.80, -1.48), (0.52, 2.16, -1.48), 0.045, FRAME, 8)
        body.cylinder((0.52, 2.16, -1.48), (0.52, 2.26, -1.48), 0.095, BLACK, 10)
    else:
        body.box((0, 1.48, -1.56), (1.44, 0.78, 1.56), YELLOW)
        body.box((0, 0.86, -2.28), (1.60, 0.34, 0.30), FRAME)
        body.cylinder((-0.56, 1.78, -1.55), (-0.56, 2.42, -1.60), 0.05, FRAME, 6)

    # Rear tail lamps
    for s in (-1, 1):
        if detail:
            body.box((s * 0.62, 0.90, -2.47), (0.18, 0.10, 0.04), BLACK)
        lamps_rear.box((s * 0.62, 0.90, -2.495 if detail else -2.44), (0.14, 0.07, 0.025), RED)

    # Side access ladder & handrails on left and right sides of operator platform
    if detail:
        for s in (-1, 1):
            lx = s * 0.90
            for z in (-0.36, -0.02):
                body.cylinder((lx, 0.62, z), (lx, 1.72, z), 0.020, FRAME, 6)
            for y in (0.72, 1.04, 1.36):
                body.box((lx, y, -0.19), (0.08, 0.032, 0.34), STEEL)
            # Platform safety guardrail
            body.cylinder((s * 0.82, 1.74, -0.68), (s * 0.82, 2.38, -0.68), 0.022, FRAME, 6)
            body.cylinder((s * 0.82, 2.38, -0.68), (s * 0.82, 2.38, 0.24), 0.022, FRAME, 6)
            body.cylinder((s * 0.82, 2.38, 0.24), (s * 0.82, 1.74, 0.24), 0.022, FRAME, 6)

    # Open ROPS canopy (4 dark steel pillars + sculpted yellow roof + work lights + amber beacon)
    psegs = 6 if detail else 4
    for s in (-1, 1):
        px = s * 0.68
        body.cylinder((px, 1.74, 0.24), (px, 3.24, 0.16), 0.044, FRAME, psegs)
        body.cylinder((px, 1.74, -0.78), (px, 3.24, -0.74), 0.048, FRAME, psegs)
        # Canopy front work lights
        body.box((s * 0.56, 3.20, 0.26), (0.12, 0.09, 0.09), FRAME)
        lamps_front.box((s * 0.56, 3.20, 0.31), (0.09, 0.065, 0.022), IVORY)
    if detail:
        body.section((0, 3.29, -0.29), (1.56, 0.11, 1.32), 0.045, YELLOW)
        body.section((0, 3.35, -0.29), (1.42, 0.05, 1.18), 0.025, LIGHT)
    else:
        body.box((0, 3.30, -0.29), (1.56, 0.12, 1.32), YELLOW)
    # Roof amber beacon
    body.cylinder((0.0, 3.38, -0.28), (0.0, 3.43, -0.28), 0.065, FRAME, 8 if detail else 6)
    beacon.cylinder((0.0, 3.43, -0.28), (0.0, 3.55, -0.28), 0.055, LIGHT, 10 if detail else 6)

    # Instrument console, steering column, throttle lever & visible seated operator
    body.box((0, 2.02, 0.16), (0.64, 0.52, 0.24), FRAME)
    body.cylinder((0, 2.18, 0.10), (0, 2.52, -0.04), 0.036, BLACK, 8 if detail else 6)
    body.cylinder((0, 2.51, -0.04), (0, 2.56, -0.06), 0.17, BLACK, 12 if detail else 8)
    # Seat
    body.box((0, 2.12, -0.44), (0.46, 0.12, 0.44), BLACK)
    body.section((0, 2.44, -0.63), (0.44, 0.52, 0.10), 0.035, BLACK)
    if detail:
        body.cylinder((0.36, 2.06, -0.10), (0.36, 2.40, -0.14), 0.014, STEEL, 6)
        body.cylinder((0.36, 2.40, -0.14), (0.36, 2.45, -0.14), 0.028, RED, 6)
        # Operator (hi-vis yellow vest, dark trousers, boots, hands on wheel & throttle, white hard hat)
        body.section((0, 2.44, -0.45), (0.36, 0.44, 0.23), 0.045, 0xD8CC46)
        body.section((0, 2.76, -0.42), (0.19, 0.21, 0.19), 0.04, 0xB88968)
        body.section((0, 2.88, -0.41), (0.25, 0.13, 0.26), 0.045, IVORY)
        body.box((0, 2.845, -0.28), (0.20, 0.025, 0.07), IVORY)
        for s in (-1, 1):
            body.box((s * 0.10, 2.21, -0.24), (0.13, 0.12, 0.36), 0x3A454F)
            body.box((s * 0.10, 1.97, -0.07), (0.12, 0.40, 0.12), 0x3A454F)
            body.box((s * 0.10, 1.79, -0.01), (0.13, 0.09, 0.22), 0x2F241C)
        body.cylinder((-0.18, 2.55, -0.42), (-0.12, 2.52, -0.06), 0.050, 0xB88968, 6)
        body.cylinder((0.18, 2.55, -0.42), (0.34, 2.42, -0.14), 0.050, 0xB88968, 6)
    else:
        body.box((0, 2.44, -0.45), (0.36, 0.44, 0.23), 0xD8CC46)
        body.box((0, 2.76, -0.42), (0.19, 0.21, 0.19), 0xB88968)
        body.box((0, 2.88, -0.41), (0.25, 0.12, 0.26), IVORY)
        body.box((0, 2.21, -0.24), (0.34, 0.12, 0.34), 0x3A454F)
    return body, lamps_front, lamps_rear, beacon


def steer_ram_parts(detail):
    segs = 8 if detail else 6
    barrel, eye, piston = Mesh(), Mesh(), Mesh()
    barrel.cylinder((0, 0, 0), (0, STEER_BARREL, 0), 0.044, FRAME, segs)
    barrel.cylinder((0, STEER_BARREL - 0.04, 0), (0, STEER_BARREL + 0.01, 0), 0.052, STEEL, segs)
    eye.cylinder((0, 0, -0.04), (0, 0, 0.04), 0.034, FRAME, 6)
    piston.cylinder((0, -1, 0), (0, 0, 0), 0.024, CHROME, segs)
    return barrel, eye, piston


def pose(objects, steer):
    front = objects['front']
    front.rotation_euler.z = steer * 0.75
    rot = front.rotation_euler.to_matrix()
    for name in ('left', 'right'):
        barrel = objects[f'steer_barrel_{name}']
        rod = objects[f'steer_rod_{name}']
        pin = objects[f'steer_pin_{name}']
        rod.location = front.location + rot @ pin.location
        delta = rod.location - barrel.location
        barrel.rotation_quaternion = rod.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
        objects[f'steer_piston_{name}'].scale.z = delta.length - (STEER_BARREL - STEER_OVERLAP)


def build_model(collection, root):
    paint = material('Painted industrial steel', 0xffffff, 0.54, 0.18, vertex_color=True)
    drum_mat = material('Machined drum steel', 0xffffff, 0.34, 0.68, vertex_color=True)
    rubber = tyre_material('roller')
    white_lamp = material('Clear lamp lenses', 0xFFF2D0, 0.25, 0.10, emissive=True)
    red_lamp = material('Red lamp lenses', RED, 0.35, 0.10, emissive=True)
    amber_lamp = material('Amber beacon', 0xE8A540, 0.30, 0.10, emissive=True)

    low = {}

    def part(parent, name, hi_mesh, lo_mesh, mat, tint=True):
        obj = hi_mesh.build(collection, parent, name, mat, tint=tint)
        if lo_mesh is not None:
            tmp = lo_mesh.build(collection, parent, f'{name} LOD1', mat, tint=tint)
            low[obj.name] = tmp.data
            bpy.data.objects.remove(tmp)
        return obj

    rear_hi, flamp_hi, rlamp_hi, bcn_hi = rear_tractor(True)
    rear_lo, flamp_lo, rlamp_lo, bcn_lo = rear_tractor(False)
    part(root, 'Rear tractor, hood and canopy', rear_hi, rear_lo, paint)
    part(root, 'headlight_cab', flamp_hi, flamp_lo, white_lamp, tint=False)
    part(root, 'tail', rlamp_hi, rlamp_lo, red_lamp, tint=False)
    part(root, 'beacon', bcn_hi, bcn_lo, amber_lamp, tint=False)

    wheel_parent = pivot(collection, 'wheel_prototype', (-REAR_WHEEL[0], REAR_WHEEL[1], REAR_WHEEL[2]), root)
    part(wheel_parent, 'wheel', rear_tractor_wheel(True), rear_tractor_wheel(False), rubber)

    front = pivot(collection, 'front', (0, 0, HINGE_Z), root)
    yoke_hi, yoke_lamp_hi = front_yoke(True)
    yoke_lo, yoke_lamp_lo = front_yoke(False)
    part(front, 'Front articulated drum yoke', yoke_hi, yoke_lo, paint)
    part(front, 'headlight', yoke_lamp_hi, yoke_lamp_lo, white_lamp, tint=False)

    drum = pivot(collection, 'drum', (0, DRUM_Y, DRUM_LOCAL_Z), front)
    part(drum, 'Steel vibratory drum', steel_drum(True), steel_drum(False), drum_mat)

    hi_ram, lo_ram = steer_ram_parts(True), steer_ram_parts(False)
    for sign, name in [(-1, 'left'), (1, 'right')]:
        pivot(collection, f'steer_pin_{name}', (sign * STEER_PIN[0], STEER_PIN[1], STEER_PIN[2]), front)
        barrel = pivot(collection, f'steer_barrel_{name}', (sign * STEER_BASE[0], STEER_BASE[1], STEER_BASE[2]), root)
        rod = pivot(collection, f'steer_rod_{name}', parent=root)
        for obj in (barrel, rod):
            obj.rotation_mode = 'QUATERNION'
        part(barrel, f'steer_shell_{name}', hi_ram[0], lo_ram[0], paint)
        part(rod, f'steer_eye_{name}', hi_ram[1], lo_ram[1], paint)
        part(rod, f'steer_piston_{name}', hi_ram[2], lo_ram[2], paint)
    return low


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    roller = bpy.data.collections.new('Vibratory road roller')
    scene.collection.children.link(roller)
    root = pivot(roller, 'carrier')
    low = build_model(roller, root)
    pose(roller.objects, 0.0)

    meshes = [o for o in roller.objects if o.type == 'MESH']
    lod0_total = sum(triangles(o) * (2 if o.name == 'wheel' else 1) for o in meshes)
    print(f'{Path(glb).name}: {lod0_total} triangles with instances', flush=True)
    if lod0_total > 6_000:
        raise RuntimeError(f'LOD0 budget exceeded: {lod0_total} > 6000')

    export_vehicle(
        roller, glb, 2_000, {'wheel': 2},
        protected=('headlight', 'headlight_cab', 'tail', 'beacon'),
        simplified_meshes=low,
    )
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)

    preview = bpy.data.collections.new('Preview wheels')
    scene.collection.children.link(preview)
    wheel = roller.objects['wheel']
    linked = wheel.copy()
    linked.parent = root
    linked.location = blender_point((REAR_WHEEL[0], REAR_WHEEL[1], REAR_WHEEL[2]))
    preview.objects.link(linked)

    for frame, steer in [(1, 0.0), (41, 0.45), (81, -0.45), (121, 0.0)]:
        pose(roller.objects, steer)
        roller.objects['front'].keyframe_insert(data_path='rotation_euler', frame=frame)
        for side in ('left', 'right'):
            for key in ('steer_barrel', 'steer_rod'):
                obj = roller.objects[f'{key}_{side}']
                obj.keyframe_insert(data_path='rotation_quaternion', frame=frame)
                if key == 'steer_rod':
                    obj.keyframe_insert(data_path='location', frame=frame)
            roller.objects[f'steer_piston_{side}'].keyframe_insert(data_path='scale', frame=frame)
    scene.timeline_markers.new('Straight', frame=1)
    scene.timeline_markers.new('TurnLeft', frame=41)
    scene.timeline_markers.new('TurnRight', frame=81)
    scene.frame_end = 121
    scene.frame_set(1)

    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active
        view.region_3d.view_distance = 10
        view.region_3d.view_location = (0, 0.0, 1.5)
        view.region_3d.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        view.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
