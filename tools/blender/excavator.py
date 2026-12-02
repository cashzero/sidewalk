"""Original tracked excavator. The boom pivots and bucket lip use the game rig's metre coordinates."""
from math import atan2, cos, pi, sin, sqrt, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, LIGHT, STEEL, YELLOW,
                          Mesh, cab, material, pivot)
from vehicle_lod import export_vehicle
from crawler_track import linked_track_shoes, simple_shoe


AXLE = 1.875
TRACK = 1.25
GROUND = 0.043
LINK = (0, 0.30, 2.34)
ROCKER, TIE = 0.51, 0.64
BUCKET_PIN = (0, 0.50, 0.08)
REST = (0.0, 0.72, -1.65, 1.55)

# Backhoe bowl, mirrored by src/render/models/excavatorBucket.ts (the soil and the procedural stand-in use it).
# The bowl is laid out in its own (f, u) frame: f along the floor out to the teeth, u from the floor toward the
# top plate. The floor follows the tooth tip's curling motion, so the mouth faces the stick underside.
TOOTH_TIP = (-1.12, 0.82)          # EXCAVATOR.toothY / toothZ in src/sim/earthmoverGeometry.ts
BUCKET = dict(tooth=0.26, shell=0.05, inner=0.60, outer=0.66, floor=0.38, heel=0.48,
              back=0.86, corner=0.14, top=1.0, front=0.30)
_FLOOR = (-0.877 / sqrt(0.877 ** 2 + 0.485 ** 2), -0.485 / sqrt(0.877 ** 2 + 0.485 ** 2))
_EDGE = (TOOTH_TIP[0] - BUCKET['tooth'] * _FLOOR[0], TOOTH_TIP[1] - BUCKET['tooth'] * _FLOOR[1])


def bowl_point(f, u, x=0.0):
    """Bucket-frame (x, y, z) of a point in the bowl's (f, u) frame."""
    ty, tz = _FLOOR
    return (x, _EDGE[0] + f * ty - u * tz, _EDGE[1] + f * tz + u * ty)


def bowl_section(d):
    """Section (f, u) from the cutting edge round the heel and back plate to the top front edge, offset d outward."""
    b = BUCKET
    out = [(0, -d), (-b['floor'], -d)]
    for k in range(1, 6):
        a = (-90 - 18 * k) * pi / 180
        out.append((-b['floor'] + (b['heel'] + d) * cos(a), b['heel'] + (b['heel'] + d) * sin(a)))
    cf, cu = -b['back'] + b['corner'], b['top'] - b['corner']
    for k in range(4):
        a = (180 - 30 * k) * pi / 180
        out.append((cf + (b['corner'] + d) * cos(a), cu + (b['corner'] + d) * sin(a)))
    out.append((-b['front'], b['top'] + d))
    return out


LIP = bowl_point(-0.02, 0.04)      # poured soil leaves over the middle of the cutting edge


def taper(mesh, stations, color, bevel):
    vertices = [p for z, y, w, h in stations for p in mesh.ring((0, y, z), w, h, bevel)]
    faces = [(i + k, i + (k + 1) % 8, i + 8 + (k + 1) % 8, i + 8 + k)
             for i in range(0, len(vertices) - 8, 8) for k in range(8)]
    mesh.add(vertices, [tuple(reversed(range(8))), *faces, tuple(range(len(vertices) - 8, len(vertices)))], color)


def roller(mesh, x, y, z, r, w, driven=False):
    mesh.cylinder((x - w / 2, y, z), (x + w / 2, y, z), r, FRAME, 14 if driven else 10)
    for s in (-1, 1):
        mesh.cylinder((x + s * w / 2, y, z), (x + s * (w / 2 + 0.013), y, z), r * 0.84, STEEL, 10)
        mesh.cylinder((x + s * (w / 2 + 0.01), y, z), (x + s * (w / 2 + 0.039), y, z), r * 0.36, BLACK, 8)
    if driven:
        for k in range(12):
            a = tau * k / 12
            mesh.cylinder((x - w * 0.39, y + cos(a) * (r - 0.012), z + sin(a) * (r - 0.012)),
                          (x + w * 0.39, y + cos(a) * (r - 0.012), z + sin(a) * (r - 0.012)),
                          0.035, FRAME, 5)


def base(collection, root, paint):
    frame = Mesh()
    frame.section((0, 0.60, 0), (1.98, 0.47, 2.51), 0.095, FRAME)
    frame.cylinder((0, 0.81, -0.02), (0, 1.035, -0.02), 0.86, BLACK, 18)
    frame.cylinder((0, 1.035, -0.02), (0, 1.11, -0.02), 0.74, STEEL, 18)
    for s, name in [(-1, 'left'), (1, 'right')]:
        x = TRACK * s
        frame.section((x, 0.50, 0), (0.38, 0.51, 3.43), 0.085, FRAME)
        frame.section((x + s * 0.197, 0.43, -0.04), (0.043, 0.31, 2.67), 0.017, DARK_YELLOW)
        frame.section((x, 0.72, -0.02), (0.37, 0.10, 2.8), 0.038, BLACK)
        for i in range(6):
            roller(frame, x, 0.233, 1.49 - i * 0.596, 0.156, 0.33)
        for z in (-0.9, 0.9):
            roller(frame, x, 0.725, z, 0.137, 0.22)
        idler = pivot(collection, f'idler_{name}', (x, 0.475, AXLE), root)
        drive = pivot(collection, f'sprocket_{name}', (x, 0.475, -AXLE), root)
        for joint, r, sign in [(idler, 0.375, 1), (drive, 0.364, -1)]:
            wheel = Mesh()
            roller(wheel, 0, 0, 0, r, 0.38, sign < 0)
            for k in range(5):
                a = k * tau / 5
                wheel.cylinder((s * 0.189, cos(a) * r * 0.62, sin(a) * r * 0.62),
                               (s * 0.225, cos(a) * r * 0.62, sin(a) * r * 0.62), 0.033, FRAME, 5)
            wheel.build(collection, joint, f'{joint.name} assembly', paint)
    frame.build(collection, root, 'Carbody, track frames and rollers', paint)

    # An instanced shoe spans the belt, with its low rolled edges facing the ground.
    pad = Mesh()
    pad.section((0, 0.004, 0), (0.64, 0.052, 0.204), 0.018, FRAME)
    pad.box((0, -0.033, 0.02), (0.596, 0.020, 0.038), STEEL)
    pad.box((0, 0.042, 0), (0.238, 0.024, 0.113), BLACK)
    prototype = pivot(collection, 'track_prototype', (0, -4, 0), root)
    pad.build(collection, prototype, 'track_shoe', paint)


def upper(collection, house, paint, transparent, lamp):
    panels, glazing, beacon = Mesh(), Mesh(), Mesh()
    panels.section((0, 0.25, -0.43), (2.76, 0.37, 4.18), 0.11, FRAME)
    taper(panels, [
        (-2.63, 0.61, 2.03, 0.73), (-2.51, 0.66, 2.53, 0.99),
        (-2.14, 0.65, 2.78, 1.02), (-1.76, 0.66, 2.77, 1.00),
    ], DARK_YELLOW, 0.17)
    taper(panels, [(-2.679, 0.46, 1.65, 0.245), (-2.607, 0.48, 2.20, 0.31),
                   (-2.43, 0.48, 2.48, 0.31)], FRAME, 0.09)
    panels.section((-0.55, 0.67, -0.96), (1.65, 0.59, 1.75), 0.11, YELLOW)
    panels.section((-0.65, 1.065, -1.19), (1.30, 0.23, 1.59), 0.066, LIGHT)
    panels.section((-0.96, 0.67, 0.43), (0.76, 0.57, 1.20), 0.09, YELLOW)
    panels.box((-1.384, 0.775, -0.94), (0.043, 0.37, 1.14), DARK_YELLOW)
    for i in range(8):
        panels.box((-1.418, 0.79, -1.41 + i * 0.133), (0.035, 0.225, 0.043), FRAME)
    for i in range(8):
        panels.box((-0.68 + (i - 3.5) * 0.114, 1.191, -1.35), (0.042, 0.036, 0.56), FRAME)
    panels.cylinder((-1.17, 1.12, -1.67), (-1.17, 1.52, -1.67), 0.061, FRAME, 9)
    panels.cylinder((-1.17, 1.51, -1.67), (-1.04, 1.59, -1.73), 0.067, FRAME, 9)
    panels.box((-1.16, 0.87, 0.45), (0.24, 0.061, 0.62), FRAME)
    for x in (-0.46, 0.16):
        panels.section((x, 0.48, 0.78), (0.22, 0.57, 0.62), 0.055, DARK_YELLOW)

    cab(panels, glazing, 0.81, 0.64, 0.39, 1.05, 1.77, False)
    panels.section((0.81, 2.16, 0.25), (1.09, 0.145, 1.60), 0.053, DARK_YELLOW)
    panels.box((0.82, 1.21, 1.25), (0.87, 0.105, 0.086), FRAME)
    panels.cylinder((1.327, 0.90, 0.86), (1.327, 1.57, 0.74), 0.031, FRAME, 7)
    panels.cylinder((1.318, 1.19, -0.379), (1.318, 2.05, -0.33), 0.032, FRAME, 6)
    panels.box((1.364, 0.58, 0.25), (0.235, 0.101, 0.70), FRAME)
    panels.box((1.354, 0.38, 0.16), (0.258, 0.107, 0.45), STEEL)
    for z in (-0.80, -1.76):
        panels.cylinder((1.32, 0.42, z), (1.32, 1.27, z), 0.032, FRAME, 7)
    panels.cylinder((1.32, 1.27, -0.80), (1.32, 1.27, -1.76), 0.032, FRAME, 7)
    panels.cylinder((1.32, 0.92, -0.80), (1.32, 0.92, -1.76), 0.027, FRAME, 7)
    panels.cylinder((1.26, 1.83, 0.91), (1.42, 1.78, 1.03), 0.026, FRAME, 6)
    panels.section((1.42, 1.74, 1.038), (0.085, 0.24, 0.12), 0.025, FRAME)
    panels.section((1.09, 2.255, -0.21), (0.24, 0.05, 0.15), 0.024, FRAME)
    beacon.section((1.09, 2.31, -0.21), (0.17, 0.085, 0.10), 0.027, LIGHT)
    panels.build(collection, house, 'Counterweight, engine housing and cab interior', paint)
    glazing.build(collection, house, 'Cab glazing', transparent, tint=False)
    beacon.build(collection, house, 'beacon', lamp, tint=False)


def solid(mesh, points, faces, color, inside=None):
    """Add a convex part with every face wound away from its centre (or from `inside` when given)."""
    centre = inside or tuple(sum(p[i] for p in points) / len(points) for i in range(3))
    oriented = []
    for face in faces:
        a, b, c = (Vector(points[i]) for i in face[:3])
        middle = sum((Vector(points[i]) for i in face), Vector()) / len(face)
        oriented.append(face if (b - a).cross(c - a).dot(middle - Vector(centre)) > 0 else tuple(reversed(face)))
    mesh.add(points, oriented, color)


def bowl_box(mesh, f0, f1, u0, u1, x0, x1, color, tip=1.0):
    """Box in the bowl frame; the f1 end can taper toward a tooth tip."""
    fm, um, xm = (f0 + f1) / 2, (u0 + u1) / 2, (x0 + x1) / 2
    uh, xh = (u1 - u0) / 2, (x1 - x0) / 2
    points = [bowl_point(f, um + su * uh * (tip if f == f1 else 1), xm + sx * xh * (tip if f == f1 else 1))
              for f in (f0, f1) for su, sx in [(-1, -1), (-1, 1), (1, 1), (1, -1)]]
    faces = [(0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    solid(mesh, points, faces, color, inside=bowl_point(fm, um, xm))


def hull(points):
    """Convex hull of 2D points, counter-clockwise."""
    pts = sorted(set(points))
    def half(seq):
        out = []
        for p in seq:
            while len(out) > 1 and ((out[-1][0] - out[-2][0]) * (p[1] - out[-2][1])
                                    - (out[-1][1] - out[-2][1]) * (p[0] - out[-2][0])) <= 0:
                out.pop()
            out.append(p)
        return out
    lower, upper = half(pts), half(reversed(pts))
    return lower[:-1] + upper[:-1]


def scoop(collection, bucket, paint):
    bowl = Mesh()
    # Parallel inner and outer rolled sheets (shared arc centres), welded cheeks and an open mouth that faces
    # the stick underside. The section runs counter-clockwise in (z, y) from the cutting edge to the top plate.
    wo, wi, shell = BUCKET['outer'], BUCKET['inner'], BUCKET['shell']
    outer = [(wo, *bowl_point(f, u)[1:]) for f, u in bowl_section(shell)]
    inner = [(wi, *bowl_point(f, u)[1:]) for f, u in bowl_section(0)]
    for i in range(len(outer) - 1):
        wo, yo, zo = outer[i]
        wp, yp, zp = outer[i + 1]
        wi, yi, zi = inner[i]
        wj, yj, zj = inner[i + 1]
        bowl.quad((-wo, yo, zo), (wo, yo, zo), (wp, yp, zp), (-wp, yp, zp), FRAME)
        bowl.quad((-wi, yi, zi), (-wj, yj, zj), (wj, yj, zj), (wi, yi, zi), 0x676C69)
    for i in (0, len(outer) - 1):
        w, y, z = outer[i]
        v, t, u = inner[i]
        rim = [(-w, y, z), (-v, t, u), (v, t, u), (w, y, z)]
        bowl.quad(*(rim if i == 0 else reversed(rim)), STEEL)
    middle = bowl_point(-0.45, 0.5)
    for s in (-1, 1):
        for profile, inside in [(outer, False), (inner, True)]:
            vertices = [(s * w, y, z) for w, y, z in profile]
            order = tuple(range(len(vertices)))
            if (s > 0) != inside:
                order = tuple(reversed(order))
            bowl.add(vertices, [order], STEEL if inside else FRAME)
        # Strip closing the cheek plate edge along the mouth, then the side cutter welded over it.
        _, a0, b0 = inner[0]
        _, a1, b1 = inner[-1]
        _, c1, d1 = outer[-1]
        _, c0, d0 = outer[0]
        solid(bowl, [(s * wi, a0, b0), (s * wi, a1, b1), (s * wo, c1, d1), (s * wo, c0, d0)], [(0, 1, 2, 3)],
              STEEL, inside=(s * (wi + wo) / 2, *middle[1:]))
        bowl.cylinder(bowl_point(-0.29, 1.0, s * 0.665), bowl_point(-0.005, 0.03, s * 0.665), 0.032, STEEL, 7)
    w = BUCKET['outer'] + 0.02
    bowl_box(bowl, -0.16, 0.02, -0.07, 0.02, -w, w, STEEL)
    for k in range(5):
        x = (k - 2) * 0.245
        bowl_box(bowl, -0.05, BUCKET['tooth'], -0.085, 0.035, x - 0.075, x + 0.075, STEEL, tip=0.45)
    # Pin ears welded on the top plate: the stick pin above its front edge, the link pin above its back.
    pins = [(0, 0, 0.15), (BUCKET_PIN[1], BUCKET_PIN[2], 0.13)]
    ty, tz = _FLOOR
    outline = []
    for y, z, r in pins:
        dy, dz = y - _EDGE[0], z - _EDGE[1]
        f, u = dy * ty + dz * tz, -dy * tz + dz * ty
        outline += [(f + r * cos(tau * k / 12), u + r * sin(tau * k / 12)) for k in range(12)]
    mid = BUCKET['top'] + shell / 2
    outline += [(-BUCKET['front'] - 0.02, mid), (-BUCKET['back'] + BUCKET['corner'], mid)]
    for a in (120, 150):
        r = BUCKET['corner'] + shell / 2
        outline.append((-BUCKET['back'] + BUCKET['corner'] + r * cos(a * pi / 180),
                        BUCKET['top'] - BUCKET['corner'] + r * sin(a * pi / 180)))
    ring = hull([(round(f, 5), round(u, 5)) for f, u in outline])
    n = len(ring)
    for s in (-1, 1):
        points = [bowl_point(f, u, s * x) for x in (0.176, 0.276) for f, u in ring]
        faces = [tuple(range(n)), tuple(range(n, 2 * n))] + [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
        solid(bowl, points, faces, DARK_YELLOW)
    bowl.cylinder((-0.31, 0, 0), (0.31, 0, 0), 0.104, STEEL, 10)
    bowl.cylinder((-0.29, BUCKET_PIN[1], BUCKET_PIN[2]), (0.29, BUCKET_PIN[1], BUCKET_PIN[2]), 0.081, STEEL, 10)
    bowl.build(collection, bucket, 'Open bucket shell, edge and teeth', paint)
    pivot(collection, 'mouth', LIP, bucket)
    pivot(collection, 'bucket_link_pin', BUCKET_PIN, bucket)


def ram(collection, name, parent, at, length, radius, paint):
    barrel = pivot(collection, f'barrel_{name}', at, parent)
    rod = pivot(collection, f'rod_{name}', parent=parent)
    for obj in (barrel, rod):
        obj.rotation_mode = 'QUATERNION'
    body, piston, eye = Mesh(), Mesh(), Mesh()
    body.cylinder((0, 0, 0), (0, length, 0), radius, DARK_YELLOW, 10)
    body.cylinder((0, length - 0.12, 0), (0, length + 0.035, 0), radius + 0.019, FRAME, 10)
    body.cylinder((-radius, 0, 0), (radius, 0, 0), radius * 0.86, STEEL, 8)
    piston.cylinder((0, -1, 0), (0, 0, 0), radius * 0.56, CHROME, 10)
    eye.cylinder((-radius, 0, 0), (radius, 0, 0), radius * 0.7, STEEL, 8)
    body.build(collection, barrel, f'{name} cylinder', paint)
    eye.build(collection, rod, f'{name} pin', paint)
    piston.build(collection, rod, f'piston_{name}', paint)
    barrel['length'] = length
    return barrel, rod


def coupler(collection, name, arm, length, paint):
    node = pivot(collection, name, parent=arm)
    node.rotation_mode = 'QUATERNION'
    mesh = Mesh()
    for s in (-1, 1):
        mesh.box((s * 0.231, length / 2, 0), (0.075, length, 0.11), DARK_YELLOW)
    mesh.cylinder((-0.276, length, 0), (0.276, length, 0), 0.068, STEEL, 8)
    mesh.build(collection, node, f'{name} forked plates', paint)


def rig(collection, house, paint):
    boom = pivot(collection, 'boom', (-0.15, 0.65, 0.9), house)
    arm = pivot(collection, 'stick', (0, 0, 5.7), boom)
    bucket = pivot(collection, 'bucket', (0, 0, 2.9), arm)
    main, dipper = Mesh(), Mesh()
    taper(main, [(-0.23, -0.02, 0.50, 0.46), (0.17, 0.03, 0.61, 0.64),
                 (1.30, 0.20, 0.58, 0.81), (2.74, 0.59, 0.59, 0.88),
                 (3.38, 0.59, 0.53, 0.77), (4.25, 0.38, 0.45, 0.55),
                 (5.62, 0.027, 0.37, 0.41), (5.87, 0.00, 0.32, 0.32)], YELLOW, 0.055)
    taper(dipper, [(-0.69, 0.20, 0.34, 0.51), (-0.42, 0.13, 0.45, 0.55),
                   (0.10, 0.0, 0.44, 0.57), (0.62, 0.0, 0.405, 0.48),
                   (2.22, 0.07, 0.32, 0.33), (2.84, 0.016, 0.27, 0.32),
                   (3.02, -0.002, 0.26, 0.21)], LIGHT, 0.040)
    for mesh, z, w, r in [(main, 0, 0.72, 0.139), (main, 5.7, 0.48, 0.138), (dipper, 2.9, 0.40, 0.114)]:
        mesh.cylinder((-w / 2, 0, z), (w / 2, 0, z), r, STEEL, 12)
    for s, name in [(-1, 'left'), (1, 'right')]:
        for a, b in [((s * 0.22, 0.30, 0.13), (s * 0.28, 0.90, 2.68)),
                     ((s * 0.28, 0.90, 2.68), (s * 0.25, 0.87, 3.63)),
                     ((s * 0.25, 0.87, 3.63), (s * 0.20, 0.30, 5.48))]:
            main.cylinder(a, b, 0.028, FRAME, 6)
        for at, end in [((s * 0.15, 0.38, 0.04), (s * 0.14, 0.28, 0.88)),
                        ((s * 0.14, 0.28, 0.88), (s * 0.11, 0.26, 2.29))]:
            dipper.cylinder(at, end, 0.023, FRAME, 6)
        x = s * 0.313
        main.cylinder((s * 0.19, -0.18, 2.69), (x, -0.22, 2.69), 0.11, DARK_YELLOW, 8)
        ram(collection, f'boom_{name}', house, (-0.15 + x, 0.31, 1.42), 1.39, 0.121, paint)
        pivot(collection, f'anchor_boom_{name}', (x, -0.22, 2.69), boom)
    main.build(collection, boom, 'Welded curved boom and hydraulic lines', paint)
    dipper.build(collection, arm, 'Tapered stick and steel pins', paint)
    ram(collection, 'stick', boom, (0, 1.035, 2.97), 1.43, 0.107, paint)
    pivot(collection, 'anchor_stick', (0, 0.435, -0.52), arm)
    ram(collection, 'bucket', arm, (0, 0.30, 0.76), 1.08, 0.087, paint)
    coupler(collection, 'bucket_rocker', arm, ROCKER, paint)
    coupler(collection, 'bucket_link', arm, TIE, paint)
    pivot(collection, 'rocker_pin', LINK, arm)
    scoop(collection, bucket, paint)


def aim(node, at, end):
    delta = end - at
    node.location = at
    node.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    return delta.length


def pose(objects, slew, boom, stick, curl):
    objects['house'].rotation_euler.z = slew
    objects['boom'].rotation_euler.x = -boom
    objects['stick'].rotation_euler.x = -stick
    objects['bucket'].rotation_euler.x = curl - 0.60
    for name in ('boom_left', 'boom_right', 'stick'):
        barrel = objects[f'barrel_{name}']
        anchor = objects[f'anchor_{name}']
        joint = anchor.parent
        end = joint.location + joint.rotation_euler.to_matrix() @ anchor.location
        length = aim(barrel, barrel.location.copy(), end)
        rod = objects[f'rod_{name}']
        rod.location, rod.rotation_quaternion = end, barrel.rotation_quaternion
        objects[f'piston_{name}'].scale.z = length - barrel['length'] + 0.06
    bucket = objects['bucket']
    p = objects['rocker_pin'].location
    q = bucket.location + bucket.rotation_euler.to_matrix() @ objects['bucket_link_pin'].location
    delta = q - p
    distance = delta.length
    along = (ROCKER ** 2 - TIE ** 2 + distance ** 2) / (2 * distance)
    height = sqrt(max(0, ROCKER ** 2 - along ** 2))
    c = p + delta * (along / distance) + Vector((0, delta.z, -delta.y)) * (height / distance)
    aim(objects['bucket_rocker'], p, c)
    aim(objects['bucket_link'], c, q)
    barrel = objects['barrel_bucket']
    length = aim(barrel, barrel.location.copy(), c)
    rod = objects['rod_bucket']
    rod.location, rod.rotation_quaternion = c, barrel.rotation_quaternion
    objects['piston_bucket'].scale.z = length - barrel['length'] + 0.06


def preview_tracks(scene, root, shoe):
    linked_track_shoes(scene, root, shoe, AXLE, TRACK, 0.475, GROUND, 0.245)


def simple_meshes():
    forms = {}

    frame = Mesh()
    frame.box((0, 0.60, 0), (1.98, 0.47, 2.51), FRAME)
    frame.cylinder((0, 0.81, -0.02), (0, 1.105, -0.02), 0.76, BLACK, 8)
    for s in (-1, 1):
        x = TRACK * s
        frame.box((x, 0.51, 0), (0.40, 0.52, 3.45), FRAME)
        frame.box((x + s * 0.204, 0.43, -0.04), (0.042, 0.31, 2.67), DARK_YELLOW)
        for z in (-1.49, -0.50, 0.50, 1.49):
            frame.cylinder((x - 0.188, 0.233, z), (x + 0.188, 0.233, z), 0.156, STEEL, 6)
    forms['Carbody, track frames and rollers'] = frame

    for kind, radius in [('idler', 0.375), ('sprocket', 0.377)]:
        for name, s in [('left', -1), ('right', 1)]:
            wheel = Mesh()
            wheel.cylinder((-0.189, 0, 0), (0.189, 0, 0), radius, FRAME, 10)
            wheel.cylinder((s * 0.186, 0, 0), (s * 0.212, 0, 0), radius * 0.78, STEEL, 8)
            wheel.cylinder((s * 0.207, 0, 0), (s * 0.235, 0, 0), radius * 0.33, BLACK, 6)
            forms[f'{kind}_{name} assembly'] = wheel

    house = Mesh()
    house.box((0, 0.25, -0.43), (2.76, 0.37, 4.18), FRAME)
    taper(house, [(-2.64, 0.66, 2.06, 0.76), (-2.46, 0.66, 2.56, 0.99),
                 (-1.76, 0.66, 2.77, 1.00)], DARK_YELLOW, 0.11)
    house.box((-0.57, 0.74, -0.97), (1.52, 0.73, 1.75), YELLOW)
    house.box((-0.96, 0.62, 0.43), (0.70, 0.49, 1.12), YELLOW)
    house.box((-1.41, 0.78, -0.94), (0.037, 0.27, 0.97), FRAME)
    house.box((0.81, 0.871, 0.39), (1.05, 0.462, 1.77), YELLOW)
    house.box((0.81, 2.14, 0.29), (1.09, 0.16, 1.58), DARK_YELLOW)
    for x in (0.333, 1.286):
        house.cylinder((x, 1.08, 1.224), (x, 2.09, 0.994), 0.039, YELLOW, 4)
        house.box((x, 1.58, -0.449), (0.066, 1.01, 0.067), YELLOW)
        house.box((x, 1.10, 0.39), (0.062, 0.07, 1.65), FRAME)
    house.box((0.81, 1.16, 0.93), (0.83, 0.1, 0.22), FRAME)
    house.box((0.81, 1.36, 0.12), (0.34, 0.48, 0.10), FRAME)
    house.box((0.81, 1.37, 0.28), (0.31, 0.41, 0.23), 0xC3B54C)
    house.box((0.81, 1.68, 0.26), (0.18, 0.21, 0.19), 0xA78465)
    house.box((0.81, 1.80, 0.27), (0.23, 0.114, 0.23), 0xEBE3D6)
    for z in (-1.76, -0.80):
        house.box((1.32, 0.85, z), (0.05, 0.85, 0.052), FRAME)
    house.box((1.32, 1.27, -1.28), (0.05, 0.052, 1.01), FRAME)
    house.box((1.37, 0.57, 0.25), (0.23, 0.094, 0.68), STEEL)
    forms['Counterweight, engine housing and cab interior'] = house

    main, dipper = Mesh(), Mesh()
    taper(main, [(-0.23, -0.02, 0.50, 0.46), (1.30, 0.20, 0.58, 0.81),
                 (2.74, 0.59, 0.59, 0.88), (3.38, 0.59, 0.53, 0.77),
                 (5.87, 0.00, 0.32, 0.32)], YELLOW, 0.045)
    taper(dipper, [(-0.69, 0.20, 0.34, 0.51), (0.10, 0, 0.44, 0.57),
                   (2.22, 0.07, 0.32, 0.33), (3.02, -0.002, 0.26, 0.21)], LIGHT, 0.040)
    forms['Welded curved boom and hydraulic lines'] = main
    forms['Tapered stick and steel pins'] = dipper

    for name, length, radius in [('boom_left', 1.39, 0.121), ('boom_right', 1.39, 0.121),
                                 ('stick', 1.43, 0.107), ('bucket', 1.08, 0.087)]:
        barrel, piston, eye = Mesh(), Mesh(), Mesh()
        barrel.cylinder((0, 0, 0), (0, length, 0), radius, DARK_YELLOW, 6)
        piston.cylinder((0, -1, 0), (0, 0, 0), radius * 0.56, CHROME, 6)
        eye.cylinder((-radius, 0, 0), (radius, 0, 0), radius * 0.70, STEEL, 6)
        forms[f'{name} cylinder'] = barrel
        forms[f'piston_{name}'] = piston
        forms[f'{name} pin'] = eye
    for name, length in [('bucket_rocker', ROCKER), ('bucket_link', TIE)]:
        linkage = Mesh()
        for s in (-1, 1):
            linkage.box((s * 0.231, length / 2, 0), (0.075, length, 0.11), DARK_YELLOW)
        forms[f'{name} forked plates'] = linkage
    return forms


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    excavator = bpy.data.collections.new('Tracked excavator')
    scene.collection.children.link(excavator)
    paint = material('Painted steel and worn edges', 0xffffff, 0.59, 0.17, vertex_color=True)
    glass = material('Tinted glazing', 0x8EA9B4, 0.13, 0.1, alpha=0.32)
    lamp = material('Amber beacon', 0xFDB448, 0.31, 0.1, emissive=True)
    root = pivot(excavator, 'carrier')
    house = pivot(excavator, 'house', (0, 1.10, 0), root)
    base(excavator, root, paint)
    upper(excavator, house, paint, glass, lamp)
    rig(excavator, house, paint)
    pose(excavator.objects, *REST)
    forms = simple_meshes()
    forms['track_shoe'] = simple_shoe(0.64)
    lod_meshes = {}
    for name, shape in forms.items():
        donor = shape.build(excavator, root, f'{name} simplified', paint)
        lod_meshes[name] = donor.data
        bpy.data.objects.remove(donor, do_unlink=True)
    export_vehicle(excavator, glb, 4_000, {'track_shoe': 84},
                   protected=('Open bucket shell, edge and teeth', 'beacon'),
                   simplified_meshes=lod_meshes)
    for geometry in lod_meshes.values():
        bpy.data.meshes.remove(geometry)

    shoe = excavator.objects['track_shoe']
    preview_tracks(scene, root, shoe)
    excavator.objects['track_prototype'].hide_set(True)
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        viewport = area.spaces.active
        viewport.region_3d.view_distance = 14
        viewport.region_3d.view_location = (0, -1.65, 2)
        viewport.region_3d.view_rotation = Vector((8, -14, 7)).to_track_quat('Z', 'Y')
        viewport.shading.color_type = 'VERTEX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
