"""Build an original 3 m^3 articulated wheel loader with Z-bar linkage, lift rams and glazed cab."""
from math import atan2, cos, hypot, pi, sin, sqrt, tau
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import (BLACK, CHROME, DARK_YELLOW, FRAME, IVORY, LIGHT, RED, STEEL,
                          YELLOW, Mesh, blender_point, cab, driver_seat, material, pivot)
from tyre_finish import TYRE_TINT, TYRE_UV, tyre_lug, tyre_material
from vehicle_lod import export_vehicle, triangles


HINGE_Z = 0.30
ARM_Y, ARM_Z = 1.70, 0.50
BUCKET_Z = 2.90
MOUTH_POS = (0.0, -0.70, 1.00)

WHEEL_R = 0.78
REAR_WHEEL = (1.06, WHEEL_R, -1.75)
FRONT_WHEEL = (1.06, WHEEL_R, 1.18)  # local to front hinge -> world z = 1.48

STEER_BASE = (0.54, 1.05, -0.45)
STEER_PIN = (0.54, 1.05, 0.42)  # local to front
STEER_BARREL = 0.62
STEER_OVERLAP = 0.06

LIFT_BASE = (0.68, 0.85, 0.42)  # local to front
LIFT_PIN = (0.68, -0.22, 1.38)  # local to arms
LIFT_BARREL = 1.08
LIFT_OVERLAP = 0.06

BELL_Y, BELL_Z = 0.24, 1.48     # local to arms
L_LOW, L_UP, L_LINK = 0.54, 0.48, 1.46
D_PIN_Y, D_PIN_Z = 0.42, -0.14  # local to bucket
TILT_BASE = (0.0, 1.98, 0.16)   # local to front
TILT_BARREL = 1.10
TILT_OVERLAP = 0.06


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


def otr_wheel(detail):
    """Heavy earthmover OTR wheel-loader tyre (r = 0.78 m, w = 0.58 m)."""
    mesh = Mesh()
    if detail:
        profile = [
            (-0.285, 0.39), (-0.285, 0.60), (-0.245, 0.71), (-0.180, 0.76),
            (0.180, 0.76), (0.245, 0.71), (0.285, 0.60), (0.285, 0.39),
        ]
        mesh.lathe_x(profile, TYRE_TINT, 20, TYRE_UV[1])
        mesh.cylinder((-0.288, 0, 0), (0.288, 0, 0), 0.40, YELLOW, 14)
        mesh.cylinder((-0.304, 0, 0), (0.304, 0, 0), 0.19, FRAME, 10)
        lugs = 16
        for i in range(lugs):
            a = tau * i / lugs
            for x, off, slant in [(-0.125, -0.04, 0.10), (0.125, 0.04, -0.10)]:
                t = a + off
                tyre_lug(mesh, [(x + u, r, t + v) for u, r, v in [
                    (-0.108, 0.780, -0.065 - slant * 0.35), (-0.108, 0.780, 0.065 - slant * 0.35),
                    (0.108, 0.780, 0.065 + slant * 0.35), (0.108, 0.780, -0.065 + slant * 0.35),
                ]], .180)
        for s in (-1, 1):
            for i in range(8):
                a = tau * i / 8
                y, z = cos(a) * 0.28, sin(a) * 0.28
                mesh.cylinder((s * 0.288, y, z), (s * 0.312, y, z), 0.026, STEEL, 5)
    else:
        profile = [(-0.285, 0.40), (-0.285, 0.74), (-0.18, 0.78), (0.18, 0.78), (0.285, 0.74), (0.285, 0.40)]
        mesh.lathe_x(profile, TYRE_TINT, 36, TYRE_UV[0])
        mesh.cylinder((-0.288, 0, 0), (0.288, 0, 0), 0.40, YELLOW, 8)
    return mesh


def rear_body(detail):
    """Rear chassis, sculpted counterweight, engine hood, hollow glazed cab, ladders and beacon."""
    body, glazing, lamps_cab, lamps_rear, beacon = Mesh(), Mesh(), Mesh(), Mesh(), Mesh()

    # Main rear frame spine & rear axle housing
    if detail:
        body.section((0, 0.94, -1.55), (1.28, 0.64, 3.12), 0.08, FRAME)
    else:
        body.box((0, 0.94, -1.55), (1.28, 0.64, 3.12), FRAME)
    body.cylinder((-1.02, WHEEL_R, REAR_WHEEL[2]),
                  (1.02, WHEEL_R, REAR_WHEEL[2]), 0.18, FRAME, 10 if detail else 6)
    # Articulation clevis ears at z = HINGE_Z
    for y in (0.64, 1.44):
        body.box((0, y, 0.16), (0.58, 0.12, 0.44), FRAME)
    body.cylinder((0, 0.56, HINGE_Z), (0, 1.52, HINGE_Z), 0.095, STEEL, 10 if detail else 6)

    # Side deck platform, fuel/hydraulic tanks & rear wheel mudguards
    for s in (-1, 1):
        if detail:
            body.section((s * 0.92, 1.24, -0.70), (0.52, 0.48, 0.76), 0.05, FRAME)
            body.section((s * 0.98, 1.72, -1.68), (0.56, 0.08, 1.48), 0.02, DARK_YELLOW)
            body.box((s * 0.98, 1.48, -2.42), (0.54, 0.44, 0.06), FRAME)
            # Side access ladders
            lx = s * 1.18
            for z in (-0.90, -0.52):
                body.cylinder((lx, 0.58, z), (lx, 1.76, z), 0.022, FRAME, 6)
            for y in (0.68, 1.02, 1.36):
                body.box((lx, y, -0.71), (0.09, 0.036, 0.38), STEEL)
            # Platform safety handrail
            body.cylinder((s * 1.12, 1.76, -1.42), (s * 1.12, 2.38, -1.42), 0.022, FRAME, 6)
            body.cylinder((s * 1.12, 2.38, -1.42), (s * 1.12, 2.38, -0.46), 0.022, FRAME, 6)
            body.cylinder((s * 1.12, 2.38, -0.46), (s * 1.12, 1.76, -0.46), 0.022, FRAME, 6)
        else:
            body.box((s * 0.92, 1.24, -0.70), (0.52, 0.48, 0.76), FRAME)
            body.box((s * 0.98, 1.72, -1.68), (0.56, 0.08, 1.48), DARK_YELLOW)

    # Engine hood behind cab (sculpted tapered rear profile)
    if detail:
        hood_rings = [
            body.ring((0, 1.88, -1.56), 1.62, 1.12, 0.12),
            body.ring((0, 1.86, -2.35), 1.58, 1.08, 0.12),
            body.ring((0, 1.78, -3.02), 1.46, 0.96, 0.12),
            body.ring((0, 1.68, -3.26), 1.24, 0.80, 0.10),
        ]
        loft_rings(body, hood_rings, YELLOW)
        body.section((0, 2.46, -2.26), (1.36, 0.10, 1.34), 0.04, LIGHT)
        for s in (-1, 1):
            for i in range(6):
                body.box((s * 0.795, 1.88, -1.78 - i * 0.16), (0.026, 0.42, 0.065), FRAME)
        # Rear radiator louver grille
        body.box((0, 1.74, -3.27), (0.94, 0.48, 0.04), BLACK)
        for y in (1.58, 1.68, 1.78, 1.88):
            body.box((0, y, -3.295), (0.86, 0.025, 0.022), STEEL)
        # Sculpted wrap-around cast iron rear counterweight
        cw_rings = [
            body.ring((0, 1.06, -2.65), 2.18, 0.72, 0.10),
            body.ring((0, 1.06, -3.22), 2.12, 0.72, 0.12),
            body.ring((0, 1.08, -3.48), 1.72, 0.64, 0.14),
            body.ring((0, 1.10, -3.58), 1.20, 0.52, 0.12),
        ]
        loft_rings(body, cw_rings, FRAME)
        body.box((0, 1.04, -3.59), (0.28, 0.18, 0.05), BLACK)
        body.cylinder((0, 0.96, -3.60), (0, 1.12, -3.60), 0.028, STEEL, 6)
        # Vertical exhaust stack (left) & air intake pre-cleaner (right)
        body.cylinder((-0.58, 2.42, -2.20), (-0.58, 3.16, -2.24), 0.062, FRAME, 8)
        body.cylinder((-0.58, 3.14, -2.24), (-0.58, 3.28, -2.36), 0.052, STEEL, 8)
        body.cylinder((0.54, 2.42, -2.14), (0.54, 2.84, -2.14), 0.052, FRAME, 8)
        body.cylinder((0.54, 2.84, -2.14), (0.54, 2.98, -2.14), 0.115, BLACK, 10)
    else:
        body.box((0, 1.84, -2.38), (1.56, 1.04, 1.70), YELLOW)
        body.box((0, 1.06, -3.14), (2.10, 0.70, 0.86), FRAME)
        body.cylinder((-0.58, 2.40, -2.20), (-0.58, 3.22, -2.26), 0.06, FRAME, 6)

    # Rear tail lamps
    for s in (-1, 1):
        if detail:
            body.box((s * 0.72, 1.16, -3.46), (0.22, 0.12, 0.04), BLACK)
        lamps_rear.box((s * 0.72, 1.16, -3.49 if detail else -3.58), (0.18, 0.085, 0.025), RED)

    # Hollow glazed operator cab with visible seated operator (fixing closed-cab TODO!)
    cab_y, cab_z = 2.02, -0.78
    if detail:
        cab(body, glazing, 0, cab_y, cab_z, 1.54, 1.56, True)
        body.section((0, cab_y + 1.54, cab_z - 0.12), (1.64, 0.15, 1.46), 0.05, YELLOW)
        for s in (-1, 1):
            body.cylinder((s * 0.77, cab_y + 1.18, cab_z + 0.32), (s * 0.98, cab_y + 1.18, cab_z + 0.36), 0.020, FRAME, 6)
            body.box((s * 1.00, cab_y + 1.10, cab_z + 0.37), (0.06, 0.24, 0.12), FRAME)
    else:
        dummy, detail_glass = Mesh(), Mesh()
        cab(dummy, detail_glass, 0, cab_y, cab_z, 1.54, 1.56, True)
        glazing = detail_glass
        body.box((0, cab_y + 0.23, cab_z), (1.54, 0.46, 1.56), YELLOW)
        body.box((0, cab_y + 1.54, cab_z - 0.12), (1.64, 0.16, 1.46), YELLOW)
        for s in (-1, 1):
            for z, lean in [(cab_z - 0.73, 0.025), (cab_z + 0.73, -0.22)]:
                body.cylinder((s * 0.72, cab_y + 0.46, z), (s * 0.72, cab_y + 1.46, z + lean), 0.048, DARK_YELLOW, 4)
        driver_seat(body, 0, cab_y, cab_z, 1.56, True, detail=False)

    # Cab front roof work lights & roof amber safety beacon
    for s in (-1, 1):
        body.box((s * 0.62, cab_y + 1.56, cab_z + 0.60), (0.14, 0.10, 0.10), FRAME)
        lamps_cab.box((s * 0.62, cab_y + 1.56, cab_z + 0.655), (0.11, 0.075, 0.022), IVORY)
    body.cylinder((0.0, cab_y + 1.62, cab_z - 0.18), (0.0, cab_y + 1.67, cab_z - 0.18), 0.070, FRAME, 8 if detail else 6)
    beacon.cylinder((0.0, cab_y + 1.67, cab_z - 0.18), (0.0, cab_y + 1.80, cab_z - 0.18), 0.058, LIGHT, 10 if detail else 6)

    return body, glazing, lamps_cab, lamps_rear, beacon


def front_frame(detail):
    """Articulated front loader tower, axle housing, fenders and front driving headlights."""
    body, lamps = Mesh(), Mesh()
    # Articulation hinge column at local (0, *, 0)
    body.cylinder((0, 0.66, 0), (0, 1.42, 0), 0.22, FRAME, 12 if detail else 8)
    # Front heavy box frame & lift-arm tower
    if detail:
        body.section((0, 1.06, 0.86), (1.30, 0.68, 1.54), 0.07, YELLOW)
    else:
        body.box((0, 1.06, 0.86), (1.30, 0.68, 1.54), YELLOW)
    body.cylinder((-1.02, WHEEL_R, FRONT_WHEEL[2]),
                  (1.02, WHEEL_R, FRONT_WHEEL[2]), 0.18, FRAME, 10 if detail else 6)
    # Twin vertical loader tower cheeks supporting arms pivot (0, 1.70, 0.50) & tilt cylinder base (0, 1.98, 0.16)
    for s in (-1, 1):
        if detail:
            body.section((s * 0.58, 1.56, 0.58), (0.20, 0.78, 0.88), 0.04, YELLOW)
        else:
            body.box((s * 0.58, 1.56, 0.58), (0.20, 0.78, 0.88), YELLOW)
        body.cylinder((s * 0.58, ARM_Y, ARM_Z), (s * 0.84, ARM_Y, ARM_Z), 0.11, STEEL, 10 if detail else 6)
        # Front wheel fenders & front headlight stalks
        body.box((s * 1.02, 1.66, 0.96), (0.56, 0.07, 1.06), DARK_YELLOW)
        body.box((s * 0.80, 1.58, 1.50), (0.16, 0.12, 0.12), FRAME)
        lamps.box((s * 0.80, 1.58, 1.565), (0.12, 0.09, 0.025), IVORY)
        # Steering & lift ram mounting lugs
        body.box((s * STEER_PIN[0], STEER_PIN[1], STEER_PIN[2]), (0.12, 0.16, 0.14), FRAME)
        body.box((s * LIFT_BASE[0], LIFT_BASE[1], LIFT_BASE[2]), (0.14, 0.18, 0.18), FRAME)
    # Central upper tilt-cylinder tower bracket at TILT_BASE
    body.box((0, 1.76, 0.24), (0.48, 0.56, 0.34), FRAME)
    body.cylinder((-0.14, TILT_BASE[1], TILT_BASE[2]), (0.14, TILT_BASE[1], TILT_BASE[2]), 0.075, STEEL, 10 if detail else 6)
    return body, lamps


def lift_arms_mesh(detail):
    """Twin heavy tapered box-section loader boom arms + central torque cross-tube & bellcrank tower."""
    mesh = Mesh()
    for s in (-1, 1):
        x = s * 0.72
        if detail:
            rings = [
                mesh.ring((x, 0.0, -0.04), 0.16, 0.34, 0.03),
                mesh.ring((x, -0.02, 1.38), 0.17, 0.40, 0.03),
                mesh.ring((x, 0.0, 2.30), 0.16, 0.32, 0.03),
                mesh.ring((x, 0.0, 2.94), 0.15, 0.26, 0.03),
            ]
            loft_rings(mesh, rings, YELLOW)
        else:
            mesh.box((x, -0.01, 1.45), (0.16, 0.34, 2.96), YELLOW)
        # Lift cylinder lower clevis lug at LIFT_PIN
        mesh.box((s * LIFT_PIN[0], LIFT_PIN[1], LIFT_PIN[2]), (0.14, 0.18, 0.20), DARK_YELLOW)
        mesh.cylinder((s * LIFT_PIN[0] - 0.08, LIFT_PIN[1], LIFT_PIN[2]),
                      (s * LIFT_PIN[0] + 0.08, LIFT_PIN[1], LIFT_PIN[2]), 0.048, STEEL, 8 if detail else 6)
        # Pivot boss & bucket hinge pin
        mesh.cylinder((x - 0.10, 0.0, 0.0), (x + 0.10, 0.0, 0.0), 0.12, DARK_YELLOW, 10 if detail else 6)
        mesh.cylinder((x - 0.11, 0.0, BUCKET_Z), (x + 0.11, 0.0, BUCKET_Z), 0.095, STEEL, 10 if detail else 6)
    # Heavy structural torque cross-tube connecting left and right boom arms + bellcrank saddle
    mesh.cylinder((-0.66, 0.04, BELL_Z), (0.66, 0.04, BELL_Z), 0.16, DARK_YELLOW, 12 if detail else 8)
    for s in (-1, 1):
        mesh.box((s * 0.14, 0.15, BELL_Z), (0.075, 0.28, 0.26), FRAME)
    mesh.cylinder((-0.20, BELL_Y, BELL_Z), (0.20, BELL_Y, BELL_Z), 0.068, STEEL, 10 if detail else 6)
    return mesh


def bellcrank_mesh(detail):
    """Central forged Z-bar bellcrank pivoting at (0,0,0), lower pin (0,-L_LOW,0), upper pin (0,+L_UP,0)."""
    mesh = Mesh()
    mesh.box((0, (L_UP - L_LOW) / 2, 0), (0.14, L_UP + L_LOW, 0.19), DARK_YELLOW)
    for y, r in ((0.0, 0.12), (-L_LOW, 0.085), (L_UP, 0.095)):
        mesh.cylinder((-0.11, y, 0), (0.11, y, 0), r, FRAME, 10 if detail else 6)
    return mesh


def zlink_mesh(detail):
    """Rigid Z-bar connecting link along +Z from (0,0,0) to (0,0,L_LINK)."""
    mesh = Mesh()
    mesh.box((0, 0, L_LINK / 2), (0.11, 0.14, L_LINK - 0.06), FRAME)
    for z in (0.0, L_LINK):
        mesh.cylinder((-0.095, 0, z), (0.095, 0, z), 0.075, STEEL, 8 if detail else 6)
    return mesh


def bucket_mesh(detail):
    """Open general-purpose bucket with a rolled shell, welded cheeks and replaceable teeth."""
    mesh = Mesh()
    # Paired (y, z) stations from the bevel through the heel to the spill guard.
    # The heel rolls forwards to clear the lift arms as the bucket tips to dump.
    profile = [
        ((-.690, 1.060), (-.723, 1.060)),
        ((-.660, .860), (-.746, .860)),
        ((-.660, .350), (-.726, .350)),
        ((-.650, .282), (-.717, .271)),
        ((-.622, .233), (-.687, .213)),
        ((-.568, .198), (-.627, .165)),
        ((-.486, .181), (-.533, .138)),
        ((-.370, .188), (-.396, .150)),
        ((-.245, .213), (-.241, .167)),
        ((-.112, .235), (-.101, .190)),
        ((.120, .250), (.148, .203)),
        ((.325, .280), (.359, .227)),
        ((.407, .308), (.467, .253)),
    ]
    if not detail:
        profile = [profile[i] for i in (0, 1, 2, 4, 6, 8, 10, 11, 12)]
    inner, outer = zip(*profile)
    wi, wo = 1.246, 1.30
    worn = 0x646A68
    for width, points, inside in ((wi, inner, True), (wo, outer, False)):
        rings = [(x, y, z) for y, z in points for x in (-width, width)]
        faces = [(i, i + 1, i + 3, i + 2) for i in range(0, len(rings) - 2, 2)]
        tints = [STEEL] + [worn if inside else DARK_YELLOW] * (len(faces) - 2) + [DARK_YELLOW]
        mesh.add(rings, faces if inside else [tuple(reversed(face)) for face in faces], tints, smooth=True)

    for i in (0, -1):
        rim = [(-wi, *inner[i]), (-wo, *outer[i]), (wo, *outer[i]), (wi, *inner[i])]
        mesh.quad(*(rim if i == 0 else reversed(rim)), STEEL if i == 0 else YELLOW)

    # The cheek's raked top edge leaves the front of the bowl and its load visible.
    sweep = ((.389, .410), (.243, .595), (-.095, .799), (-.452, 1.014))
    inner_cheek, outer_cheek = inner + sweep, outer + sweep
    cheek_indices = tuple(range(len(inner_cheek)))

    def plate(x0, x1, outline, tint):
        loft_rings(mesh, [[(x, y, z) for y, z in outline] for x in sorted((x0, x1))], tint)

    for s in (-1, 1):
        iv = [(s * wi, y, z) for y, z in inner_cheek]
        ov = [(s * wo, y, z) for y, z in outer_cheek]
        forward, backward = cheek_indices, tuple(reversed(cheek_indices))
        mesh.add(iv, [backward if s > 0 else forward], worn)
        mesh.add(ov, [forward if s > 0 else backward], YELLOW)
        for i in range(len(profile) - 1, len(cheek_indices)):
            j = (i + 1) % len(cheek_indices)
            rim = [ov[j], ov[i], iv[i], iv[j]]
            mesh.quad(*(rim if s > 0 else reversed(rim)), STEEL)

        cutter = [(-.706, .687), (-.618, .748), (-.510, .921),
                  (-.510, .986), (-.682, 1.065), (-.711, .982)]
        plate(s * 1.29, s * 1.333, cutter, FRAME)
        if detail:
            for y, z in ((-.641, .856), (-.598, .951)):
                mesh.cylinder((s * 1.325, y, z), (s * 1.35, y, z), .026, STEEL, 6)
            rib = [(-.587, .181), (-.510, .081), (-.360, .102), (-.190, .131), (.110, .154),
                   (.150, .225), (-.100, .212), (-.240, .190), (-.400, .172), (-.530, .158)]
            plate(s * .94, s * 1.05, rib, DARK_YELLOW)

    # Split mounting ears straddle the boom eyes and the Z-bar link eye.
    hinge = [(-.235, .188), (-.140, -.114), (.020, -.140), (.117, -.075),
             (.139, .224), (-.040, .213), (-.140, .199)]
    clevis = [(.290, .241), (.305, -.130), (.367, -.216), (.466, -.214),
              (.515, -.134), (.471, .247), (.354, .247)]
    for s in (-1, 1):
        for a, b in ((.54, .625), (.815, .90)):
            plate(s * a, s * b, hinge, DARK_YELLOW)
        plate(s * .092, s * .170, clevis, DARK_YELLOW)
        mesh.cylinder((s * .878, 0, 0), (s * .922, 0, 0), .072, STEEL, 8 if detail else 6)
    mesh.cylinder((-.184, D_PIN_Y, D_PIN_Z), (.184, D_PIN_Y, D_PIN_Z), .055, STEEL, 8 if detail else 6)

    # The adapters widen at the shoulder and taper to a short, flat chisel point.
    for i in range(-3, 4):
        x = i * .36
        root = (x, -.697, .945)
        shoulder = (x, -.688, 1.055)
        tip = (x, -.713, 1.280)
        if detail:
            rings = [mesh.ring(root, .132, .090, .016), mesh.ring(shoulder, .150, .106, .021),
                     mesh.ring(tip, .092, .035, .007)]
        else:
            rings = [[(x + dx, y + dy, z) for dx, dy in [(-w, -h), (w, -h), (w, h), (-w, h)]]
                     for (_, y, z), w, h in ((root, .066, .045), (shoulder, .075, .053), (tip, .046, .0175))]
        loft_rings(mesh, rings, STEEL)
    return mesh


def ram_parts(length, radius, detail):
    segs = 8 if detail else 6
    barrel, eye, piston = Mesh(), Mesh(), Mesh()
    barrel.cylinder((0, 0, 0), (0, length, 0), radius, FRAME, segs)
    barrel.cylinder((0, length - 0.05, 0), (0, length + 0.015, 0), radius * 1.16, STEEL, segs)
    eye.cylinder((-radius * 1.1, 0, 0), (radius * 1.1, 0, 0), radius * 0.85, FRAME, 6)
    piston.cylinder((0, -1, 0), (0, 0, 0), radius * 0.58, CHROME, segs)
    return barrel, eye, piston


def rot_x(y, z, rx):
    return y * cos(rx) - z * sin(rx), y * sin(rx) + z * cos(rx)


def aim_ram(barrel, rod, piston, end_loc, net_barrel):
    rod.location = end_loc
    delta = rod.location - barrel.location
    barrel.rotation_quaternion = rod.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(delta.normalized())
    piston.scale.z = delta.length - net_barrel


def pose(objects, steer, lift, tilt):
    front = objects['front']
    arms = objects['arms']
    bucket = objects['bucket']
    bell = objects['bellcrank']
    zlink = objects['zlink']

    front.rotation_euler.z = steer * 0.9
    arms_rx = 0.45 - lift * 1.15
    bucket_rx = -arms_rx - tilt * 0.9 + 0.1
    arms.rotation_euler.x = arms_rx
    bucket.rotation_euler.x = bucket_rx

    # Articulation steering cylinders (carrier space)
    f_rot = front.rotation_euler.to_matrix()
    for name in ('left', 'right'):
        pin = objects[f'steer_pin_{name}']
        aim_ram(objects[f'steer_barrel_{name}'], objects[f'steer_rod_{name}'],
                objects[f'steer_piston_{name}'], front.location + f_rot @ pin.location,
                STEER_BARREL - STEER_OVERLAP)

    # Twin lift cylinders (front local space)
    a_rot = arms.rotation_euler.to_matrix()
    for name in ('left', 'right'):
        pin = objects[f'lift_pin_{name}']
        aim_ram(objects[f'lift_barrel_{name}'], objects[f'lift_rod_{name}'],
                objects[f'lift_piston_{name}'], arms.location + a_rot @ pin.location,
                LIFT_BARREL - LIFT_OVERLAP)

    # Exact Z-bar bellcrank & connecting link in arms local space (game-space Y/Z -> Blender Z/-Y)
    dy_b, dz_b = rot_x(D_PIN_Y, D_PIN_Z, bucket_rx)
    Dy, Dz = dy_b, BUCKET_Z + dz_b
    vy, vz = Dy - BELL_Y, Dz - BELL_Z
    d = hypot(vy, vz)
    a = (L_LOW * L_LOW - L_LINK * L_LINK + d * d) / (2 * d)
    h = sqrt(max(0.0, L_LOW * L_LOW - a * a))
    my, mz = BELL_Y + a * vy / d, BELL_Z + a * vz / d
    p1 = (my - h * vz / d, mz + h * vy / d)
    p2 = (my + h * vz / d, mz - h * vy / d)
    Ey, Ez = p1 if p1[0] < p2[0] else p2

    bell_rx = atan2(-(Ez - BELL_Z), -(Ey - BELL_Y))
    bell.rotation_euler.x = bell_rx
    zlink.location = blender_point((0.0, Ey, Ez))
    zlink.rotation_euler.x = -atan2(Dy - Ey, Dz - Ez)

    # Central tilt cylinder (front local space) targeting bellcrank upper pin U
    Uy = BELL_Y + L_UP * cos(bell_rx)
    Uz = BELL_Z + L_UP * sin(bell_rx)
    u_local = Vector(blender_point((0.0, Uy, Uz)))
    aim_ram(objects['tilt_barrel'], objects['tilt_rod'], objects['tilt_piston'],
            arms.location + a_rot @ u_local, TILT_BARREL - TILT_OVERLAP)


def build_model(collection, root):
    paint = material('Painted industrial steel', 0xffffff, 0.54, 0.18, vertex_color=True)
    rubber = tyre_material('loader')
    glass = material('Tinted cabin glazing', 0x91A7B1, 0.14, 0.11, alpha=0.32)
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

    rear_hi, glass_hi, cab_lamp_hi, tail_hi, bcn_hi = rear_body(True)
    rear_lo, glass_lo, cab_lamp_lo, tail_lo, bcn_lo = rear_body(False)
    part(root, 'Rear frame, engine hood and cab', rear_hi, rear_lo, paint)
    part(root, 'Cab glazing', glass_hi, glass_lo, glass, tint=False)
    part(root, 'headlight_cab', cab_lamp_hi, cab_lamp_lo, white_lamp, tint=False)
    part(root, 'tail', tail_hi, tail_lo, red_lamp, tint=False)
    part(root, 'beacon', bcn_hi, bcn_lo, amber_lamp, tint=False)

    wheel_parent = pivot(collection, 'wheel_prototype', (-REAR_WHEEL[0], REAR_WHEEL[1], REAR_WHEEL[2]), root)
    part(wheel_parent, 'wheel', otr_wheel(True), otr_wheel(False), rubber)

    front = pivot(collection, 'front', (0, 0, HINGE_Z), root)
    ff_hi, fl_hi = front_frame(True)
    ff_lo, fl_lo = front_frame(False)
    part(front, 'Front articulated frame and tower', ff_hi, ff_lo, paint)
    part(front, 'headlight', fl_hi, fl_lo, white_lamp, tint=False)

    arms = pivot(collection, 'arms', (0, ARM_Y, ARM_Z), front)
    part(arms, 'Twin lift arms and cross-tube', lift_arms_mesh(True), lift_arms_mesh(False), paint)

    bell = pivot(collection, 'bellcrank', (0, BELL_Y, BELL_Z), arms)
    part(bell, 'Z-bar bellcrank', bellcrank_mesh(True), bellcrank_mesh(False), paint)
    pivot(collection, 'tilt_pin', (0, L_UP, 0), bell)
    pivot(collection, 'zlink_joint', (0, -L_LOW, 0), bell)

    zlink = pivot(collection, 'zlink', (0, BELL_Y - L_LOW, BELL_Z), arms)
    part(zlink, 'Z-bar connecting link', zlink_mesh(True), zlink_mesh(False), paint)

    bucket = pivot(collection, 'bucket', (0, 0, BUCKET_Z), arms)
    part(bucket, 'Hollow bucket, spill guard and teeth', bucket_mesh(True), bucket_mesh(False), paint)
    pivot(collection, 'zlink_pin', (0, D_PIN_Y, D_PIN_Z), bucket)
    pivot(collection, 'bucket_mouth', MOUTH_POS, bucket)

    # Articulation steering cylinders (carrier space)
    s_hi, s_lo = ram_parts(STEER_BARREL, 0.052, True), ram_parts(STEER_BARREL, 0.052, False)
    for sign, name in [(-1, 'left'), (1, 'right')]:
        pivot(collection, f'steer_pin_{name}', (sign * STEER_PIN[0], STEER_PIN[1], STEER_PIN[2]), front)
        barrel = pivot(collection, f'steer_barrel_{name}', (sign * STEER_BASE[0], STEER_BASE[1], STEER_BASE[2]), root)
        rod = pivot(collection, f'steer_rod_{name}', parent=root)
        for obj in (barrel, rod):
            obj.rotation_mode = 'QUATERNION'
        part(barrel, f'steer_shell_{name}', s_hi[0], s_lo[0], paint)
        part(rod, f'steer_eye_{name}', s_hi[1], s_lo[1], paint)
        part(rod, f'steer_piston_{name}', s_hi[2], s_lo[2], paint)

    # Twin boom lift cylinders (front local space)
    l_hi, l_lo = ram_parts(LIFT_BARREL, 0.072, True), ram_parts(LIFT_BARREL, 0.072, False)
    for sign, name in [(-1, 'left'), (1, 'right')]:
        pivot(collection, f'lift_pin_{name}', (sign * LIFT_PIN[0], LIFT_PIN[1], LIFT_PIN[2]), arms)
        barrel = pivot(collection, f'lift_barrel_{name}', (sign * LIFT_BASE[0], LIFT_BASE[1], LIFT_BASE[2]), front)
        rod = pivot(collection, f'lift_rod_{name}', parent=front)
        for obj in (barrel, rod):
            obj.rotation_mode = 'QUATERNION'
        part(barrel, f'lift_shell_{name}', l_hi[0], l_lo[0], paint)
        part(rod, f'lift_eye_{name}', l_hi[1], l_lo[1], paint)
        part(rod, f'lift_piston_{name}', l_hi[2], l_lo[2], paint)

    # Central Z-bar tilt cylinder (front local space)
    t_hi, t_lo = ram_parts(TILT_BARREL, 0.082, True), ram_parts(TILT_BARREL, 0.082, False)
    t_barrel = pivot(collection, 'tilt_barrel', TILT_BASE, front)
    t_rod = pivot(collection, 'tilt_rod', parent=front)
    for obj in (t_barrel, t_rod):
        obj.rotation_mode = 'QUATERNION'
    part(t_barrel, 'tilt_shell', t_hi[0], t_lo[0], paint)
    part(t_rod, 'tilt_eye', t_hi[1], t_lo[1], paint)
    part(t_rod, 'tilt_piston', t_hi[2], t_lo[2], paint)

    return low


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    loader = bpy.data.collections.new('Articulated wheel loader')
    scene.collection.children.link(loader)
    root = pivot(loader, 'carrier')
    low = build_model(loader, root)
    pose(loader.objects, 0.0, 0.1, 0.2)

    meshes = [o for o in loader.objects if o.type == 'MESH']
    lod0_total = sum(triangles(o) * (4 if o.name == 'wheel' else 1) for o in meshes)
    print(f'{Path(glb).name}: {lod0_total} triangles with instances', flush=True)
    if lod0_total > 15_000:
        raise RuntimeError(f'LOD0 budget exceeded: {lod0_total} > 15000')

    export_vehicle(
        loader, glb, 4_000, {'wheel': 4},
        protected=('Cab glazing', 'headlight', 'headlight_cab', 'tail', 'beacon'),
        simplified_meshes=low,
    )
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)

    preview = bpy.data.collections.new('Preview wheels')
    scene.collection.children.link(preview)
    wheel = loader.objects['wheel']
    front = loader.objects['front']
    for parent, pos in [
        (root, (REAR_WHEEL[0], REAR_WHEEL[1], REAR_WHEEL[2])),
        (front, (-FRONT_WHEEL[0], FRONT_WHEEL[1], FRONT_WHEEL[2])),
        (front, (FRONT_WHEEL[0], FRONT_WHEEL[1], FRONT_WHEEL[2])),
    ]:
        linked = wheel.copy()
        linked.parent = parent
        linked.location = blender_point(pos)
        preview.objects.link(linked)

    for frame, steer, lift, tilt in [
        (1, 0.0, 0.10, 0.20),
        (41, 0.25, 0.05, -0.10),
        (81, 0.0, 0.30, 0.90),
        (121, -0.25, 1.00, -0.70),
    ]:
        pose(loader.objects, steer, lift, tilt)
        for name in ('front', 'arms', 'bucket', 'bellcrank', 'zlink'):
            obj = loader.objects[name]
            obj.keyframe_insert(data_path='location', frame=frame)
            obj.keyframe_insert(data_path='rotation_euler', frame=frame)
        for key in ('steer_barrel_left', 'steer_rod_left', 'steer_barrel_right', 'steer_rod_right',
                    'lift_barrel_left', 'lift_rod_left', 'lift_barrel_right', 'lift_rod_right',
                    'tilt_barrel', 'tilt_rod'):
            obj = loader.objects[key]
            obj.keyframe_insert(data_path='rotation_quaternion', frame=frame)
            if 'rod' in key:
                obj.keyframe_insert(data_path='location', frame=frame)
        for pkey in ('steer_piston_left', 'steer_piston_right', 'lift_piston_left', 'lift_piston_right', 'tilt_piston'):
            loader.objects[pkey].keyframe_insert(data_path='scale', frame=frame)
    scene.timeline_markers.new('Idle', frame=1)
    scene.timeline_markers.new('Scoop', frame=41)
    scene.timeline_markers.new('Carry', frame=81)
    scene.timeline_markers.new('Dump', frame=121)
    scene.frame_end = 121
    scene.frame_set(1)

    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        view = area.spaces.active
        view.region_3d.view_distance = 13
        view.region_3d.view_location = (0, -0.3, 1.8)
        view.region_3d.view_rotation = Vector((7, -10, 6)).to_track_quat('Z', 'Y')
        view.shading.color_type = 'VERTEX'
    scene.view_settings.view_transform = 'AgX'
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = map(lambda p: Path(p).resolve(), sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
