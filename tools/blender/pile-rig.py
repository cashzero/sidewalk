"""Build a crawler-mounted rotary piling rig with a folding telescopic leader."""
from math import cos, sin, tau
from pathlib import Path
import sys

import bpy
from mathutils import Quaternion, Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from crawler_track import linked_track_shoes, simple_shoe
from vehicle_lod import export_vehicle
from vehicle_mesh import BLACK, CHROME, FRAME, IVORY, STEEL, Mesh, blender_point, cab, material, pivot


AXLE, TRACK, CENTRE_Y, GROUND, PITCH = 1.92, 1.24, .49, .043, .245
PIVOT_Y, PIVOT_Z, TOOL_Z = 2.25, 1.96, .64
FOLD, EXTENSION, BARREL = -1.48, 2.34, 1.18
OCHRE, LIGHT, SHADE, MAST, RAIL = 0xD6A348, 0xF3C970, 0x9B6C33, 0xB95F38, 0x7C402C


def tread(high):
    if not high:
        return simple_shoe(.68)
    shoe = Mesh()
    shoe.section((0, .003, 0), (.68, .054, .212), .018, FRAME)
    shoe.box((0, -.032, .020), (.64, .022, .048), STEEL)
    shoe.box((0, .037, -.028), (.31, .027, .12), BLACK)
    return shoe


def crawler(high):
    mesh = Mesh()
    mesh.section((0, .70, -.05), (2.11, .38, 3.09), .095, FRAME)
    mesh.cylinder((0, .88, 0), (0, 1.14, 0), .87, FRAME, 20 if high else 10)
    for s in (-1, 1):
        x = s * TRACK
        mesh.section((x, .51, 0), (.41, .46, 3.44), .09, FRAME)
        mesh.section((x + s * .204, .48, -.06), (.047, .27, 3.05), .017, SHADE)
        for z in ([-1.47, -.98, -.49, 0, .49, .98, 1.47] if high else [-1.18, 0, 1.18]):
            mesh.cylinder((x - .218, .235, z), (x + .218, .235, z), .157, FRAME, 10 if high else 6)
            if high:
                mesh.cylinder((x + s * .213, .235, z), (x + s * .248, .235, z), .081, STEEL, 8)
        if high:
            for z in (-.86, .86):
                mesh.cylinder((x - .21, .766, z), (x + .21, .766, z), .091, STEEL, 8)
    return mesh


def gear(side, drive, high):
    mesh = Mesh()
    mesh.cylinder((-.223, 0, 0), (.223, 0, 0), .411 if drive else .391, FRAME, 14 if high else 8)
    mesh.cylinder((side * .219, 0, 0), (side * .253, 0, 0), .333, STEEL, 12 if high else 6)
    mesh.cylinder((side * .251, 0, 0), (side * .278, 0, 0), .116, SHADE, 10 if high else 6)
    if high:
        for i in range(9):
            a = tau * i / 9
            y, z = .23 * cos(a), .23 * sin(a)
            mesh.cylinder((side * .251, y, z), (side * .28, y, z), .023, FRAME, 5)
        if drive:
            for i in range(14):
                a = tau * i / 14
                y, z = .390 * cos(a), .390 * sin(a)
                mesh.cylinder((-.144, y, z), (.144, y, z), .037, BLACK, 5)
    return mesh


def upper(high):
    body, glazing, lamp = Mesh(), Mesh(), Mesh()
    body.section((0, 1.27, -.54), (2.89, .27, 4.63), .065, FRAME)
    body.section((0, 1.70, -2.43), (2.78, .93, 1.26), .20, SHADE)
    body.section((0, 1.72, -3.055), (2.36, .56, .114), .051, FRAME)
    body.section((-.81, 1.79, -.82), (1.21, .76, 1.91), .083, OCHRE)
    body.section((-.81, 2.19, -.91), (1.16, .14, 1.72), .060, LIGHT)
    body.section((.80, 1.69, -1.55), (1.09, .57, .49), .075, OCHRE)
    body.section((0, 1.44, 1.61), (1.17, .47, 1.19), .128, SHADE)
    for s in (-1, 1):
        body.section((s * .402, 1.89, 1.75), (.22, .83, .51), .061, OCHRE)
        body.cylinder((s * .28, PIVOT_Y, PIVOT_Z), (s * .49, PIVOT_Y, PIVOT_Z), .122, STEEL, 10 if high else 6)
    body.box((0, 2.337, -2.47), (.94, .225, .23), FRAME)
    for x in (-.425, .425):
        body.box((x, 2.56, -2.47), (.087, .23, .24), BLACK)
    if high:
        cab(body, glazing, 1.00, 1.43, .59, .90, 1.53, False, OCHRE, LIGHT)
        body.section((1.00, 2.94, .45), (.98, .13, 1.43), .053, FRAME)
        body.box((-1.416, 1.84, -.85), (.043, .48, 1.34), BLACK)
        for k in range(10):
            body.box((-1.443, 1.85, -1.42 + .127 * k), (.027, .356, .058), SHADE)
        body.cylinder((-1.14, 2.20, -1.43), (-1.14, 2.82, -1.43), .061, FRAME, 10)
        body.cylinder((-1.14, 2.80, -1.43), (-1.14, 2.876, -1.52), .066, BLACK, 10)
        for y in (1.01, 1.21):
            body.section((1.47, y, .36), (.21, .068, .64), .022, STEEL)
        body.cylinder((1.44, 1.25, -.02), (1.46, 2.41, -.02), .024, FRAME, 7)
        body.cylinder((1.44, 2.64, 1.10), (1.56, 2.64, 1.12), .022, FRAME, 7)
        body.section((1.56, 2.56, 1.12), (.071, .23, .128), .028, FRAME)
        body.box((.91, 2.15, 1.245), (.28, .047, .034), BLACK)
        for z in (-.47, .15):
            body.cylinder((-.52, 1.69, z), (.48, 1.69, z), .21, FRAME, 12)
            body.cylinder((-.49, 1.69, z), (.45, 1.69, z), .238, STEEL, 10)
        for x in (-.92, .92):
            body.section((x, 1.66, -3.123), (.32, .15, .042), .025, SHADE)
            body.box((x, 1.68, -3.149), (.23, .055, .02), 0xA94130)
    else:
        # Keep the transparent windows, roof shape and operator at distance.
        cab(Mesh(), glazing, 1.00, 1.43, .59, .90, 1.53, False, OCHRE, LIGHT)
        body.box((1.0, 1.66, .59), (.90, .45, 1.53), OCHRE)
        body.box((1.0, 2.92, .49), (.96, .11, 1.36), FRAME)
        for x in (.592, 1.408):
            body.cylinder((x, 1.90, -.13), (x, 2.88, -.10), .044, FRAME, 4)
            body.cylinder((x, 1.90, 1.31), (x, 2.88, 1.08), .044, FRAME, 4)
        body.box((1.0, 2.14, .46), (.29, .46, .19), OCHRE)
        body.box((1.0, 2.47, .46), (.17, .19, .18), 0xB38565)
        body.box((1.0, 2.60, .46), (.22, .095, .22), IVORY)
    body.box((1.29, 3.005, .1), (.165, .06, .17), FRAME)
    lamp.box((1.29, 3.085, .1), (.13, .095, .11), LIGHT)
    return body, glazing, lamp


def leader(high, extension):
    m = Mesh()
    if extension:
        for s in (-1, 1):
            m.box((s * .131, 2.90, -.031), (.099, 4.29, .18), MAST)
            m.box((s * .115, 3.19, .078), (.052, 3.38, .032), STEEL)
        m.section((0, 4.92, .243), (.405, .29, .829), .054, RAIL)
        m.cylinder((-.206, 4.985, TOOL_Z), (.206, 4.985, TOOL_Z), .121, STEEL, 10 if high else 6)
        if high:
            for y in (1.12, 2.10, 3.07, 4.09):
                m.box((0, y, -.075), (.179, .079, .10), MAST)
    else:
        for s in (-1, 1):
            m.section((s * .273, 2.06, -.022), (.167, 5.08, .355), .032, MAST)
            m.box((s * .242, 2.13, .180), (.065, 4.71, .054), STEEL)
        for y in ((-.30, .32, 1.17, 2.04, 2.91, 3.78, 4.53) if high else (-.30, 1.49, 3.13, 4.53)):
            m.box((0, y, -.266), (.548, .14, .13), RAIL)
        m.cylinder((-.392, 0, 0), (.392, 0, 0), .146, RAIL, 12 if high else 6)
        if high:
            for x in (-.31, .31):
                m.cylinder((x, .24, -.15), (x, 4.41, -.15), .024, BLACK, 6)
    return m


def rotary(high):
    m = Mesh()
    m.section((0, 0, .463), (.758, .44, .407), .067, OCHRE)
    m.cylinder((0, -.35, TOOL_Z), (0, .235, TOOL_Z), .244, FRAME, 14 if high else 8)
    m.cylinder((0, .237, TOOL_Z), (0, .30, TOOL_Z), .156, STEEL, 12 if high else 6)
    if high:
        for s in (-1, 1):
            m.section((s * .29, .03, .23), (.131, .31, .10), .024, RAIL)
            m.cylinder((s * .27, .23, .45), (s * .27, .37, .59), .047, BLACK, 8)
    return m


def auger(high):
    m = Mesh()
    m.cylinder((0, .03, 0), (0, 1.31, 0), .106, FRAME, 14 if high else 6)
    n = 32 if high else 17
    # Both faces and the outer rim of a single continuous helical flight.
    verts = [(r * cos(a), .090 + i * .99 / n + h, r * sin(a))
             for i in range(n+1) for a in [tau * 1.85 * i / n]
             for r, h in ((.085, .025), (.324, 0), (.324, .043), (.085, .068))]
    faces = [(4*i+j, 4*i+(j+1) % 4, 4*(i+1)+(j+1) % 4, 4*(i+1)+j)
             for i in range(n) for j in range(4)]
    m.add(verts, [(3, 2, 1, 0), *faces, (4*n, 4*n+1, 4*n+2, 4*n+3)], STEEL)
    m.cylinder((0, .064, 0), (0, .109, 0), .259, RAIL, 12 if high else 6)
    for i in range(4 if high else 3):
        a = tau * i / (4 if high else 3)
        m.section((.222 * cos(a), .043, .222 * sin(a)), (.145, .086, .14), .019, FRAME)
    m.cylinder((0, 1.261, 0), (0, 1.36, 0), .135, MAST, 11 if high else 6)
    return m


def hammer(high):
    m = Mesh()
    m.section((0, .08, 0), (.382, .16, .38), .031, STEEL)
    m.section((0, .53, 0), (.474, .82, .45), .055, OCHRE)
    m.section((0, 1.04, 0), (.341, .22, .33), .036, RAIL)
    if high:
        for x in (-.199, .199):
            m.cylinder((x, .22, .145), (x, .88, .145), .036, BLACK, 8)
    return m


def make(collection, root, paint, glass, lamp):
    low = {}

    def part(parent, name, high, simplifier=None, mat=paint, tint=True):
        obj = high.build(collection, parent, name, mat, tint=tint)
        if simplifier is not None:
            donor = simplifier.build(collection, root, name + ' low', mat, tint=tint)
            low[name] = donor.data
            bpy.data.objects.remove(donor, do_unlink=True)
        return obj

    part(root, 'Crawler frames', crawler(True), crawler(False))
    proto = pivot(collection, 'track_prototype', (0, -4, 0), root)
    part(proto, 'track_shoe', tread(True), tread(False))
    house = pivot(collection, 'house', parent=root)
    body, windows, amber = upper(True)
    part(house, 'Upper works and operator', body, upper(False)[0])
    part(house, 'Cab glazing', windows, mat=glass, tint=False)
    part(house, 'beacon', amber, mat=lamp, tint=False)
    for s, side in [(-1, 'left'), (1, 'right')]:
        for z, label in [(-AXLE, 'sprocket'), (AXLE, 'idler')]:
            joint = pivot(collection, f'{label}_{side}', (s * TRACK, CENTRE_Y, z), root)
            part(joint, f'{side} {label}', gear(s, z < 0, True), gear(s, z < 0, False))

    mast = pivot(collection, 'mast', (0, PIVOT_Y, PIVOT_Z), house)
    part(mast, 'Outer leader rails', leader(True, False), leader(False, False))
    inner = pivot(collection, 'mast_extension', parent=mast)
    part(inner, 'Telescopic leader and cathead', leader(True, True), leader(False, True))
    pivot(collection, 'hoist_sheave', (0, 5.03, TOOL_Z), inner)

    drive = pivot(collection, 'rotary', parent=mast)
    part(drive, 'Rotary gearbox', rotary(True), rotary(False))
    cross = pivot(collection, 'cross_slide', parent=mast)
    beam = Mesh()
    beam.box((-.5, 0, .186), (1, .19, .122), STEEL)
    part(cross, 'Tool indexing slide', beam)
    spindle = pivot(collection, 'kelly', parent=mast)
    bar = Mesh()
    bar.box((0, .5, 0), (.152, 1, .152), STEEL)
    part(spindle, 'Square telescoping kelly', bar)
    bit = pivot(collection, 'auger', (0, 0, TOOL_Z), mast)
    part(bit, 'Helical flight and cutter teeth', auger(True), auger(False))
    tup = pivot(collection, 'hammer', (0, 0, TOOL_Z), mast)
    part(tup, 'Hydraulic H-beam hammer', hammer(True), hammer(False))

    for s, side in [(-1, 'left'), (1, 'right')]:
        pin = pivot(collection, f'ram_pin_{side}', (s * .408, 2.27, -.078), mast)
        barrel = pivot(collection, f'ram_base_{side}', (s * .425, 1.535, .80), house)
        piston = pivot(collection, f'ram_rod_{side}', parent=house)
        shell, rod, eyes = Mesh(), Mesh(), Mesh()
        shell.cylinder((0, 0, 0), (0, BARREL, 0), .095, OCHRE, 9)
        shell.cylinder((0, BARREL - .074, 0), (0, BARREL + .021, 0), .106, FRAME, 8)
        rod.cylinder((0, -1, 0), (0, 0, 0), .044, CHROME, 8)
        eyes.cylinder((-.078, 0, 0), (.078, 0, 0), .074, RAIL, 8)
        part(barrel, f'{side} lift cylinder', shell)
        part(piston, f'{side} piston rod', rod)
        part(pin, f'{side} mast lift pin', eyes)
        barrel.rotation_mode = piston.rotation_mode = 'QUATERNION'

    return low


def pose(objects, angle, extension, local_tip, park=0, spin=0):
    mast, bit, hammer, bar, drive, cross = (objects[n] for n in ('mast', 'auger', 'hammer', 'kelly', 'rotary', 'cross_slide'))
    mast.rotation_euler.x = angle
    objects['mast_extension'].location.z = extension
    bit.location = blender_point((park, local_tip, TOOL_Z))
    bit.rotation_euler.z = spin
    hammer.location = blender_point((0, local_tip, TOOL_Z))
    bar.location = blender_point((park, local_tip + 1.31, TOOL_Z))
    bar.scale.z = .49
    drive_y = local_tip + 1.97
    drive.location = blender_point((park, drive_y, 0))
    cross.location = blender_point((0, drive_y, 0))
    cross.scale.x = max(.055, -park + .07)
    up = Vector((0, 0, 1))
    rotation = Quaternion((1, 0, 0), angle)
    for side in ('left', 'right'):
        base, rod, pin = (objects[f'ram_{role}_{side}'] for role in ('base', 'rod', 'pin'))
        rod.location = mast.location + rotation @ pin.location
        axis = rod.location - base.location
        base.rotation_quaternion = rod.rotation_quaternion = up.rotation_difference(axis.normalized())
        rod.scale.z = max(.06, axis.length - BARREL + .03)


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    collection = bpy.data.collections.new('Crawler rotary piling rig')
    scene.collection.children.link(collection)
    paint = material('Weathered industrial finishes', 0xffffff, .57, .23, vertex_color=True)
    glass = material('Tinted cab glazing', 0x8EAAB4, .16, .15, alpha=.29)
    lamp = material('Amber beacon', 0xF1A740, .32, .10, emissive=True)
    root = pivot(collection, 'carrier')
    low = make(collection, root, paint, glass, lamp)
    pose(collection.objects, FOLD, 0, .68)
    export_vehicle(collection, glb, 4_000, {'track_shoe': 86}, protected=('Cab glazing', 'beacon'), simplified_meshes=low)
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)
    linked_track_shoes(scene, root, collection.objects['track_shoe'], AXLE, TRACK, CENTRE_Y, GROUND, PITCH)
    collection.objects['track_prototype'].hide_set(True)
    hammer_mesh = collection.objects['hammer'].children[0]
    hammer_mesh.hide_set(True)
    hammer_mesh.hide_render = True

    for frame, angle, length, tip, park, spin, label in [
        (1, FOLD, 0, .68, 0, 0, 'Travel'),
        (51, 0, 0, .68, 0, 0, 'Leader upright'),
        (77, 0, EXTENSION, .15, 0, 0, 'Leader extended'),
        (116, 0, EXTENSION, -2.42, 0, tau*4, 'Drilling'),
        (144, 0, EXTENSION, -.05, 0, tau*8, 'Raise auger'),
        (169, 0, EXTENSION, -.05, -.84, tau*8, 'Clear the bore'),
        (212, 0, EXTENSION, -.05, 0, tau*8, 'Return to centre'),
        (235, 0, 0, .68, 0, tau*8, 'Leader retracted'),
        (285, FOLD, 0, .68, 0, tau*8, 'Stowed'),
    ]:
        pose(collection.objects, angle, length, tip, park, spin)
        scene.timeline_markers.new(label, frame=frame)
        for name in ('mast', 'mast_extension', 'auger', 'hammer', 'rotary', 'cross_slide', 'kelly'):
            obj = collection.objects[name]
            for prop in ('location', 'rotation_euler', 'scale'):
                obj.keyframe_insert(data_path=prop, frame=frame)
        for side in ('left', 'right'):
            for name in ('base', 'rod'):
                obj = collection.objects[f'ram_{name}_{side}']
                for prop in ('location', 'rotation_quaternion', 'scale'):
                    obj.keyframe_insert(data_path=prop, frame=frame)
    scene.frame_end = 285
    scene.frame_set(1)
    for obj in scene.objects:
        obj.select_set(False)
    for area in (a for screen in bpy.data.screens for a in screen.areas if a.type == 'VIEW_3D'):
        area.spaces.active.region_3d.view_distance = 11
        area.spaces.active.region_3d.view_location = (0, 0, 1.7)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = (Path(x).resolve() for x in sys.argv[sys.argv.index('--')+1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
