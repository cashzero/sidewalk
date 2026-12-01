"""Build an original 3-tonne counterbalance forklift with a two-stage mast and tilt rams."""
from math import cos, pi, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Matrix, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, IVORY, LIGHT, RED, STEEL,
                          YELLOW, Mesh, blender_point, material, pivot)
from tyre_finish import TYRE_TINT, TYRE_UV, tyre_lug, tyre_material
from vehicle_lod import export_vehicle, triangles


FORK_REACH = 1.92
FORK_LOAD_DY = 0.18
MAST_Y = 0.10
MAST_Z = 0.39
LOAD_Y = FORK_LOAD_DY - MAST_Y
LOAD_Z = FORK_REACH - MAST_Z

FRONT_WHEEL = (0.58, 0.35, 0.18)
REAR_WHEEL = (0.53, 0.27, -0.96)
REAR_SCALE = (0.79, REAR_WHEEL[1] / FRONT_WHEEL[1], REAR_WHEEL[1] / FRONT_WHEEL[1])

TILT_BASE = (0.37, 0.60, -0.44)
TILT_PIN = (0.37, 0.56, -0.08)
TILT_BARREL = 0.42
TILT_OVERLAP = 0.04


def forklift_wheel(detail):
    """Pneumatic industrial drive tyre (built at front r = 0.35 m, scaled for rear steer axle)."""
    mesh = Mesh()
    if detail:
        profile = [
            (-0.118, 0.175), (-0.118, 0.275), (-0.098, 0.325), (-0.068, 0.344),
            (0.068, 0.344), (0.098, 0.325), (0.118, 0.275), (0.118, 0.175),
        ]
        mesh.lathe_x(profile, TYRE_TINT, 18, TYRE_UV[1])
        mesh.cylinder((-0.120, 0, 0), (0.120, 0, 0), 0.182, DARK_YELLOW, 12)
        mesh.cylinder((-0.128, 0, 0), (0.128, 0, 0), 0.078, FRAME, 10)
        treads = 12
        for i in range(treads):
            a = tau * i / treads
            for x, off in [(-0.042, -0.05), (0.042, 0.05)]:
                t = a + off
                tyre_lug(mesh, [(x + u, r, t + v) for u, r, v in [
                    (-0.036, 0.350, -0.09), (-0.036, 0.350, 0.09),
                    (0.036, 0.350, 0.05), (0.036, 0.350, -0.13),
                ]], .068)
        for s in (-1, 1):
            for i in range(6):
                a = tau * i / 6
                y, z = cos(a) * 0.125, sin(a) * 0.125
                mesh.cylinder((s * 0.120, y, z), (s * 0.132, y, z), 0.015, STEEL, 5)
    else:
        profile = [(-0.118, 0.18), (-0.118, 0.338), (-0.08, 0.350), (0.08, 0.350), (0.118, 0.338), (0.118, 0.18)]
        mesh.lathe_x(profile, TYRE_TINT, 22, TYRE_UV[0])
        mesh.cylinder((-0.120, 0, 0), (0.120, 0, 0), 0.182, DARK_YELLOW, 8)
    return mesh


def loft_rings(mesh, rings, tint):
    """Loft a sequence of equal-length 8-point rings with flat end caps."""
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


def chassis_body(detail):
    """Main frame, sculpted counterweight, engine hood, ROPS overhead guard, controls and operator."""
    body, lamps_front, lamps_rear, beacon = Mesh(), Mesh(), Mesh(), Mesh()

    # Lower structural frame (narrowed around front and rear wheel wells so steered tyres never clip)
    if detail:
        body.section((0, 0.37, -0.35), (0.72, 0.24, 1.38), 0.04, FRAME)
    else:
        body.box((0, 0.37, -0.35), (0.72, 0.24, 1.38), FRAME)
    # Front drive axle housing & mast pivot trunnions
    body.cylinder((-0.56, 0.35, 0.18), (0.56, 0.35, 0.18), 0.095, FRAME, 10 if detail else 6)
    for s in (-1, 1):
        body.box((s * 0.37, 0.22, 0.28), (0.09, 0.20, 0.24), FRAME)
        if detail:
            body.cylinder((s * 0.37, TILT_BASE[1], TILT_BASE[2]),
                          (s * 0.30, TILT_BASE[1], TILT_BASE[2]), 0.045, FRAME, 8)
    # Rear steer axle beam
    if detail:
        body.cylinder((-0.44, 0.27, -0.96), (0.44, 0.27, -0.96), 0.068, FRAME, 8)

    # Side body skirts & boarding steps between front and rear wheels
    for s in (-1, 1):
        if detail:
            body.section((s * 0.50, 0.56, -0.34), (0.24, 0.20, 0.64), 0.035, YELLOW)
            body.box((s * 0.56, 0.38, -0.34), (0.14, 0.04, 0.42), STEEL)  # serrated boarding step
            body.box((s * 0.49, 0.48, -0.34), (0.03, 0.14, 0.40), FRAME)  # step recess backing
            body.section((s * 0.58, 0.745, 0.14), (0.26, 0.06, 0.62), 0.02, YELLOW)
            body.box((s * 0.58, 0.63, -0.14), (0.25, 0.20, 0.055), DARK_YELLOW)
            body.box((s * 0.58, 0.69, 0.43), (0.25, 0.10, 0.045), DARK_YELLOW)
        else:
            body.box((s * 0.50, 0.56, -0.34), (0.24, 0.20, 0.64), YELLOW)
            body.box((s * 0.58, 0.745, 0.14), (0.26, 0.06, 0.62), YELLOW)

    # Floorboard & front cowl dashboard bulkhead
    if detail:
        body.section((0, 0.53, -0.10), (0.94, 0.07, 0.58), 0.02, FRAME)
        body.section((0, 0.76, 0.14), (0.92, 0.42, 0.22), 0.05, YELLOW)
        body.section((0, 0.99, 0.10), (0.86, 0.10, 0.26), 0.03, FRAME)
    else:
        body.box((0, 0.53, -0.10), (0.94, 0.07, 0.58), FRAME)
        body.box((0, 0.78, 0.14), (0.92, 0.46, 0.22), YELLOW)

    # Engine hood / seat deck
    if detail:
        body.section((0, 0.80, -0.52), (0.88, 0.46, 0.66), 0.07, YELLOW)
        body.section((0, 1.055, -0.52), (0.80, 0.08, 0.60), 0.03, LIGHT)
        for s in (-1, 1):
            for i in range(5):
                body.box((s * 0.452, 0.82, -0.36 - i * 0.08), (0.022, 0.18, 0.032), FRAME)
    else:
        body.box((0, 0.82, -0.52), (0.88, 0.50, 0.66), YELLOW)

    # Sculpted curved rear counterweight (multi-station loft: dark lower cast iron + yellow upper profile)
    if detail:
        cw_lower = [
            body.ring((0, 0.54, -0.82), 0.72, 0.36, 0.06),
            body.ring((0, 0.54, -1.24), 1.24, 0.38, 0.10),
            body.ring((0, 0.55, -1.42), 1.04, 0.34, 0.12),
            body.ring((0, 0.57, -1.49), 0.74, 0.26, 0.10),
        ]
        loft_rings(body, cw_lower, FRAME)
        cw_upper = [
            body.ring((0, 0.90, -0.84), 1.18, 0.38, 0.09),
            body.ring((0, 0.91, -1.22), 1.26, 0.40, 0.12),
            body.ring((0, 0.89, -1.41), 1.04, 0.36, 0.13),
            body.ring((0, 0.86, -1.48), 0.72, 0.28, 0.10),
        ]
        loft_rings(body, cw_upper, YELLOW)
        body.section((0, 1.09, -1.16), (0.94, 0.07, 0.46), 0.03, DARK_YELLOW)
        body.box((0, 0.86, -1.49), (0.48, 0.16, 0.04), BLACK)
        for y in (0.81, 0.86, 0.91):
            body.box((0, y, -1.515), (0.42, 0.018, 0.02), STEEL)
        body.box((0, 0.58, -1.50), (0.16, 0.12, 0.05), BLACK)
        body.cylinder((0, 0.53, -1.515), (0, 0.64, -1.515), 0.022, STEEL, 6)
    else:
        body.box((0, 0.55, -1.24), (1.14, 0.36, 0.50), FRAME)
        body.box((0, 0.90, -1.16), (1.20, 0.40, 0.64), YELLOW)

    # Rear vertical exhaust pipe on rear-left of counterweight
    if detail:
        body.cylinder((-0.44, 1.06, -1.22), (-0.44, 1.38, -1.25), 0.030, FRAME, 8)
        body.cylinder((-0.44, 1.37, -1.25), (-0.44, 1.44, -1.32), 0.028, STEEL, 8)

    # Rear combination taillights recessed on upper counterweight corners
    for s in (-1, 1):
        if detail:
            body.box((s * 0.44, 0.94, -1.43), (0.15, 0.09, 0.04), BLACK)
        lamps_rear.box((s * 0.44, 0.94, -1.455 if detail else -1.49), (0.12, 0.065, 0.025), RED)

    # ROPS Overhead Guard (open 4-pillar cage with slatted protective roof bars)
    pillar_segs = 6 if detail else 4
    for s in (-1, 1):
        px = s * 0.51
        # Front angled pillar (rises from cowl at z=0.16 to roof at z=-0.04, y=2.16)
        body.cylinder((px, 0.78, 0.16), (px, 2.16, -0.04), 0.036, FRAME, pillar_segs)
        # Rear angled pillar (rises from counterweight at z=-1.04 to roof at z=-0.94, y=2.16)
        body.cylinder((px, 1.06, -1.04), (px, 2.16, -0.94), 0.038, FRAME, pillar_segs)
        # Side roof longitudinal rail
        body.box((px, 2.17, -0.49), (0.075, 0.075, 0.98), FRAME)
        # Front work headlights mounted on upper front pillars
        body.box((s * 0.555, 1.88, 0.04), (0.09, 0.09, 0.10), FRAME)
        lamps_front.box((s * 0.555, 1.88, 0.095), (0.072, 0.068, 0.022), IVORY)
    # Front and rear roof headers
    body.box((0, 2.17, -0.03), (1.06, 0.075, 0.085), FRAME)
    body.box((0, 2.17, -0.95), (1.06, 0.075, 0.085), FRAME)
    # Slatted overhead guard protective bars (lets light and sight pass through the cage roof)
    for x in ((-0.36, -0.22, -0.08, 0.08, 0.22, 0.36) if detail else (-0.30, 0.0, 0.30)):
        body.box((x, 2.175, -0.49), (0.028, 0.055, 0.84), FRAME)
    if detail:
        # Boarding grab handle on front-left pillar + side rear-view mirrors
        body.cylinder((-0.56, 1.12, 0.10), (-0.56, 1.56, 0.04), 0.016, STEEL, 6)
        body.cylinder((-0.51, 1.12, 0.10), (-0.56, 1.12, 0.10), 0.014, STEEL, 5)
        body.cylinder((-0.51, 1.56, 0.04), (-0.56, 1.56, 0.04), 0.014, STEEL, 5)
        for s in (-1, 1):
            body.cylinder((s * 0.52, 1.72, 0.02), (s * 0.62, 1.72, 0.04), 0.012, FRAME, 5)
            body.box((s * 0.64, 1.70, 0.04), (0.035, 0.13, 0.08), FRAME)

    # Rear roof amber safety beacon
    body.cylinder((0.36, 2.21, -0.94), (0.36, 2.25, -0.94), 0.052, FRAME, 8 if detail else 6)
    beacon.cylinder((0.36, 2.25, -0.94), (0.36, 2.34, -0.94), 0.046, LIGHT, 10 if detail else 6)

    # Steering column, steering wheel & hydraulic control levers
    body.cylinder((0, 0.78, 0.10), (0, 1.32, -0.08), 0.034, FRAME, 8 if detail else 6)
    body.cylinder((0, 1.32, -0.08), (0, 1.36, -0.10), 0.155, BLACK, 12 if detail else 8)
    body.cylinder((0, 1.33, -0.09), (0, 1.37, -0.105), 0.042, FRAME, 6)
    if detail:
        for i, dx in enumerate((0.20, 0.25, 0.30)):
            body.cylinder((dx, 0.99, 0.06), (dx, 1.24 - i * 0.015, 0.01), 0.010, STEEL, 5)
            body.cylinder((dx, 1.24 - i * 0.015, 0.01), (dx, 1.28 - i * 0.015, 0.0), 0.018, BLACK, 5)
        # Floor pedals
        for dx in (-0.16, -0.04, 0.10):
            body.box((dx, 0.59, 0.03), (0.06, 0.025, 0.12), BLACK)

    # Operator suspension seat & seated operator (open ROPS -> clearly visible from all angles)
    body.box((0, 1.14, -0.48), (0.44, 0.10, 0.42), BLACK)
    body.section((0, 1.44, -0.66), (0.42, 0.50, 0.09), 0.035, BLACK)
    if detail:
        # Torso (hi-vis vest), head, hard hat, thighs, shins, boots and arms on steering wheel + levers
        body.section((0, 1.44, -0.50), (0.34, 0.42, 0.22), 0.045, 0xD8CC46)  # hi-vis vest
        body.section((0, 1.74, -0.47), (0.18, 0.20, 0.18), 0.04, 0xB88968)   # head
        body.section((0, 1.86, -0.46), (0.24, 0.12, 0.25), 0.045, YELLOW)    # hard hat
        body.box((0, 1.825, -0.34), (0.19, 0.025, 0.07), YELLOW)             # hat brim
        for s in (-1, 1):
            body.box((s * 0.10, 1.22, -0.28), (0.12, 0.12, 0.36), 0x3A454F)  # thighs
            body.box((s * 0.10, 0.95, -0.11), (0.11, 0.42, 0.11), 0x3A454F)  # shins
            body.box((s * 0.10, 0.62, -0.05), (0.12, 0.09, 0.22), 0x2F241C)  # boots
        # Left arm reaching to steering wheel; right arm reaching to hydraulic levers
        body.cylinder((-0.18, 1.54, -0.46), (-0.11, 1.36, -0.10), 0.048, 0xB88968, 6)
        body.cylinder((0.18, 1.54, -0.46), (0.22, 1.28, -0.02), 0.048, 0xB88968, 6)
    else:
        body.box((0, 1.44, -0.50), (0.34, 0.42, 0.22), 0xD8CC46)
        body.box((0, 1.74, -0.47), (0.18, 0.20, 0.18), 0xB88968)
        body.box((0, 1.86, -0.46), (0.24, 0.11, 0.25), YELLOW)
        body.box((0, 1.22, -0.28), (0.32, 0.12, 0.34), 0x3A454F)
    return body, lamps_front, lamps_rear, beacon


def outer_mast(detail):
    """Fixed outer C-channel mast rails, tie bars and central hydraulic lift barrel."""
    mesh = Mesh()
    for s in (-1, 1):
        x = s * 0.37
        if detail:
            mesh.box((x + s * 0.032, 1.11, 0.0), (0.046, 2.14, 0.13), FRAME)
            for z in (-0.052, 0.052):
                mesh.box((x - s * 0.008, 1.11, z), (0.042, 2.14, 0.024), BLACK)
            mesh.box((x, TILT_PIN[1], -0.075), (0.075, 0.11, 0.07), FRAME)
            mesh.cylinder((x - 0.045, TILT_PIN[1], TILT_PIN[2]),
                          (x + 0.045, TILT_PIN[1], TILT_PIN[2]), 0.024, STEEL, 8)
        else:
            mesh.box((x + s * 0.015, 1.11, 0.0), (0.08, 2.14, 0.13), FRAME)
    mesh.box((0, 0.12, -0.02), (0.68, 0.12, 0.09), FRAME)
    if detail:
        mesh.box((0, 1.15, -0.05), (0.68, 0.08, 0.045), FRAME)
    mesh.box((0, 2.12, -0.045), (0.78, 0.10, 0.065), FRAME)
    mesh.cylinder((0, 0.14, -0.02), (0, 1.96, -0.02), 0.048, FRAME, 10 if detail else 6)
    if detail:
        mesh.cylinder((0, 1.94, -0.02), (0, 2.00, -0.02), 0.056, STEEL, 10)
    return mesh


def inner_mast_mesh(detail):
    """Telescoping inner mast rails, top chain sheaves and central chrome lift piston rod."""
    mesh = Mesh()
    for s in (-1, 1):
        x = s * 0.292
        mesh.box((x, 1.10, 0.0), (0.052, 2.02, 0.092), BLACK)
        if detail:
            mesh.box((x + s * 0.028, 1.10, 0.0), (0.008, 1.96, 0.055), STEEL)
            mesh.cylinder((s * 0.145, 2.05, 0.025), (s * 0.195, 2.05, 0.025), 0.068, STEEL, 10)
            mesh.cylinder((s * 0.135, 2.05, 0.025), (s * 0.205, 2.05, 0.025), 0.024, FRAME, 6)
            mesh.box((s * 0.17, 1.12, 0.055), (0.028, 1.84, 0.016), FRAME)
    mesh.box((0, 2.08, -0.01), (0.62, 0.09, 0.075), FRAME)
    if detail:
        mesh.box((0, 0.15, -0.01), (0.56, 0.07, 0.06), FRAME)
    mesh.cylinder((0, 0.24, -0.02), (0, 2.05, -0.02), 0.032, CHROME, 10 if detail else 6)
    return mesh


def carriage_mesh(detail):
    """ITA fork carriage, slatted load backrest extension and vertical fork shanks."""
    mesh = Mesh()
    mesh.box((0, 0.17, 0.095), (0.98, 0.085, 0.048), FRAME)
    mesh.box((0, 0.55, 0.095), (0.98, 0.085, 0.048), FRAME)
    for s in (-1, 1):
        mesh.box((s * 0.45, 0.36, 0.095), (0.075, 0.46, 0.048), FRAME)
        if detail:
            mesh.box((s * 0.28, 0.36, 0.05), (0.045, 0.48, 0.065), BLACK)
        mesh.box((s * 0.47, 0.79, 0.095), (0.045, 0.48, 0.042), FRAME)
        mesh.box((s * 0.33, 0.366, 0.136), (0.12, 0.444, 0.038), STEEL)
        if detail:
            mesh.box((s * 0.33, 0.568, 0.118), (0.124, 0.062, 0.032), FRAME)
            mesh.box((s * 0.33, 0.168, 0.118), (0.124, 0.052, 0.032), FRAME)
    mesh.box((0, 1.01, 0.095), (0.98, 0.045, 0.042), FRAME)
    for y in ((0.66, 0.77, 0.88) if detail else (0.78,)):
        mesh.box((0, y, 0.095), (0.90, 0.026, 0.028), FRAME)
    return mesh


def fork_blades_mesh():
    """Twin forged horizontal fork blades matching cargo pallet fork pockets exactly."""
    mesh = Mesh()
    blade_start = 0.14
    blade_end = LOAD_Z + 0.60
    taper_start = blade_end - 0.24
    y_bot = LOAD_Y + 0.024
    y_top = LOAD_Y + 0.064
    y_tip = LOAD_Y + 0.036
    hw = 0.06
    for s in (-1, 1):
        cx = s * 0.33
        # Straight section + forged tapered tip, strictly inside y in [0.104, 0.144], x in [cx-0.06, cx+0.06]
        r0 = [(cx - hw, y_bot, blade_start), (cx + hw, y_bot, blade_start),
              (cx + hw, y_top, blade_start), (cx - hw, y_top, blade_start)]
        r1 = [(cx - hw, y_bot, taper_start), (cx + hw, y_bot, taper_start),
              (cx + hw, y_top, taper_start), (cx - hw, y_top, taper_start)]
        r2 = [(cx - hw * 0.85, y_bot, blade_end), (cx + hw * 0.85, y_bot, blade_end),
              (cx + hw * 0.85, y_tip, blade_end), (cx - hw * 0.85, y_tip, blade_end)]
        verts = [*r0, *r1, *r2]
        faces = [(3, 2, 1, 0)]
        for base in (0, 4):
            for i in range(4):
                j = (i + 1) % 4
                faces.append((base + i, base + j, base + 4 + j, base + 4 + i))
        faces.append((8, 9, 10, 11))
        mesh.add(verts, faces, STEEL)
    return mesh


def tilt_ram_parts(detail):
    segs = 8 if detail else 6
    barrel, rod_eye, piston = Mesh(), Mesh(), Mesh()
    barrel.cylinder((0, 0, 0), (0, TILT_BARREL, 0), 0.036, FRAME, segs)
    barrel.cylinder((0, TILT_BARREL - 0.04, 0), (0, TILT_BARREL + 0.01, 0), 0.042, STEEL, segs)
    rod_eye.cylinder((-0.035, 0, 0), (0.035, 0, 0), 0.026, FRAME, 6)
    piston.cylinder((0, -1, 0), (0, 0, 0), 0.020, CHROME, segs)
    return barrel, rod_eye, piston


def pose(objects, fork_h, tilt):
    mast = objects['mast']
    mast.rotation_euler.x = -tilt
    objects['inner_mast'].location.z = max(0.0, (fork_h - 0.15) * 0.5)
    objects['carriage'].location.z = fork_h
    rot = mast.rotation_euler.to_matrix()
    for name in ('left', 'right'):
        barrel = objects[f'tilt_barrel_{name}']
        rod = objects[f'tilt_rod_{name}']
        pin = objects[f'tilt_pin_{name}']
        rod.location = mast.location + rot @ pin.location
        delta = rod.location - barrel.location
        barrel.rotation_quaternion = rod.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
        objects[f'tilt_piston_{name}'].scale.z = delta.length - (TILT_BARREL - TILT_OVERLAP)


def build_model(collection, root):
    paint = material('Painted industrial steel', 0xffffff, 0.56, 0.18, vertex_color=True)
    rubber = tyre_material('forklift')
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

    body_hi, front_hi, rear_hi, beacon_hi = chassis_body(True)
    body_lo, front_lo, rear_lo, beacon_lo = chassis_body(False)
    part(root, 'Chassis, counterweight and overhead guard', body_hi, body_lo, paint)
    part(root, 'headlight', front_hi, front_lo, white_lamp, tint=False)
    part(root, 'tail', rear_hi, rear_lo, red_lamp, tint=False)
    part(root, 'beacon', beacon_hi, beacon_lo, amber_lamp, tint=False)

    wheel_parent = pivot(collection, 'wheel_prototype', (-FRONT_WHEEL[0], FRONT_WHEEL[1], FRONT_WHEEL[2]), root)
    part(wheel_parent, 'wheel', forklift_wheel(True), forklift_wheel(False), rubber)

    mast = pivot(collection, 'mast', (0, MAST_Y, MAST_Z), root)
    part(mast, 'Outer mast rails and lift cylinder', outer_mast(True), outer_mast(False), paint)

    inner = pivot(collection, 'inner_mast', (0, 0, 0), mast)
    part(inner, 'Inner telescoping mast and piston', inner_mast_mesh(True), inner_mast_mesh(False), paint)

    carriage = pivot(collection, 'carriage', (0, 0, 0), mast)
    part(carriage, 'Carriage, backrest and fork shanks', carriage_mesh(True), carriage_mesh(False), paint)

    tines = pivot(collection, 'fork_tines', (0, 0, 0), carriage)
    part(tines, 'Fork blades', fork_blades_mesh(), None, paint)
    pivot(collection, 'fork_load', (0, LOAD_Y, LOAD_Z), carriage)

    hi_ram, lo_ram = tilt_ram_parts(True), tilt_ram_parts(False)
    for sign, name in [(-1, 'left'), (1, 'right')]:
        pivot(collection, f'tilt_pin_{name}', (sign * TILT_PIN[0], TILT_PIN[1], TILT_PIN[2]), mast)
        barrel = pivot(collection, f'tilt_barrel_{name}', (sign * TILT_BASE[0], TILT_BASE[1], TILT_BASE[2]), root)
        rod = pivot(collection, f'tilt_rod_{name}', parent=root)
        for obj in (barrel, rod):
            obj.rotation_mode = 'QUATERNION'
        part(barrel, f'tilt_shell_{name}', hi_ram[0], lo_ram[0], paint)
        part(rod, f'tilt_eye_{name}', hi_ram[1], lo_ram[1], paint)
        part(rod, f'tilt_piston_{name}', hi_ram[2], lo_ram[2], paint)
    return low


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    forklift = bpy.data.collections.new('Counterbalance forklift')
    scene.collection.children.link(forklift)
    root = pivot(forklift, 'carrier')
    low = build_model(forklift, root)
    pose(forklift.objects, 0.15, 0.0)

    meshes = [o for o in forklift.objects if o.type == 'MESH']
    lod0_total = sum(triangles(o) * (4 if o.name == 'wheel' else 1) for o in meshes)
    print(f'{Path(glb).name}: {lod0_total} triangles with instances', flush=True)
    if lod0_total > 6_000:
        raise RuntimeError(f'LOD0 budget exceeded: {lod0_total} > 6000')

    export_vehicle(
        forklift, glb, 2_000, {'wheel': 4},
        protected=('Fork blades', 'headlight', 'tail', 'beacon'),
        simplified_meshes=low,
    )
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)

    # Preview wheels & animated pose timeline in .blend file (outside exported collection)
    preview = bpy.data.collections.new('Preview wheels')
    scene.collection.children.link(preview)
    wheel = forklift.objects['wheel']
    for s in (-1, 1):
        for is_rear, pos, scale in [
            (False, (s * FRONT_WHEEL[0], FRONT_WHEEL[1], FRONT_WHEEL[2]), (1.0, 1.0, 1.0)),
            (True, (s * REAR_WHEEL[0], REAR_WHEEL[1], REAR_WHEEL[2]), REAR_SCALE),
        ]:
            if not is_rear and s == -1:
                continue
            linked = wheel.copy()
            linked.parent = root
            linked.location = blender_point(pos)
            linked.scale = (scale[0], scale[2], scale[1])
            if is_rear:
                linked.rotation_euler.z = 0.25
            preview.objects.link(linked)

    for frame, fork_h, tilt in [(1, 0.30, 0.08), (61, 0.15, 0.0), (121, 2.20, 0.04)]:
        pose(forklift.objects, fork_h, tilt)
        for name in ('mast', 'inner_mast', 'carriage'):
            obj = forklift.objects[name]
            obj.keyframe_insert(data_path='location', frame=frame)
            obj.keyframe_insert(data_path='rotation_euler', frame=frame)
        for side in ('left', 'right'):
            for key in ('tilt_barrel', 'tilt_rod'):
                obj = forklift.objects[f'{key}_{side}']
                obj.keyframe_insert(data_path='rotation_quaternion', frame=frame)
                if key == 'tilt_rod':
                    obj.keyframe_insert(data_path='location', frame=frame)
            forklift.objects[f'tilt_piston_{side}'].keyframe_insert(data_path='scale', frame=frame)
    scene.timeline_markers.new('Travel', frame=1)
    scene.timeline_markers.new('LowPick', frame=61)
    scene.timeline_markers.new('HighLift', frame=121)
    scene.frame_end = 121
    scene.frame_set(1)

    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active
        view.region_3d.view_distance = 7.5
        view.region_3d.view_location = (0, -0.3, 1.1)
        view.region_3d.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        view.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
