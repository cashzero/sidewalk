"""Generate an enclosed rack-and-pinion construction hoist and repeatable landings."""
from math import pi
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import BLACK, FRAME, IVORY, STEEL, Mesh, blender_point, material, pivot
from vehicle_lod import export_vehicle, triangles

ORANGE, DARK, GALV, DECK = 0xDB733E, 0x914932, 0xA1A7A7, 0x646962
MAST_X, SECTION, BRIDGE = 1.54, 1.50, 3.35
CAR_X, GATE_X, CAR_HINGE, LANDING_HINGE = -.55, -.14, 1.04, 1.18
REPEATS = {'mast_segment': 31, 'landing_platform': 13, 'landing_left': 13, 'landing_right': 13, 'mast_tie': 6}


def strut(mesh, start, end, width, color):
    a, b = Vector(start), Vector(end)
    axis = (b - a).normalized()
    other = Vector((1, 0, 0) if abs(axis.x) < .8 else (0, 0, 1))
    u = axis.cross(other).normalized() * width / 2
    v = axis.cross(u)
    points = [p + s*u + t*v for p in (a, b) for s, t in ((-1,-1),(1,-1),(1,1),(-1,1))]
    faces = [(i, (i + 1) % 4, (i + 1) % 4 + 4, i + 4) for i in range(4)]
    mesh.add(points, [(3,2,1,0), (4,5,6,7), *faces], color)


def ribbon(mesh, a, b, width, color, along_x=True):
    u0, v0 = (a[0], a[1]) if along_x else (a[2], a[1])
    u1, v1 = (b[0], b[1]) if along_x else (b[2], b[1])
    direction = Vector((v1-v0, u0-u1)).normalized() * width/2
    dx, dy = direction
    if along_x:
        mesh.quad((a[0]+dx,a[1]+dy,a[2]), (a[0]-dx,a[1]-dy,a[2]),
                  (b[0]-dx,b[1]-dy,b[2]), (b[0]+dx,b[1]+dy,b[2]), color)
    else:
        mesh.quad((a[0],a[1]+dy,a[2]+dx), (a[0],a[1]-dy,a[2]-dx),
                  (b[0],b[1]-dy,b[2]-dx), (b[0],b[1]+dy,b[2]+dx), color)


def section(high):
    m = Mesh()
    for x in (-.317, .317):
        for z in (-.317, .317):
            if high:
                m.box((x,.744,z), (.095,1.486,.095), GALV)
                m.box((x,.084,z), (.135,.13,.135), STEEL)
            else:
                ribbon(m,(x,.006,z),(x,1.494,z),.083,GALV)
                ribbon(m,(x,.006,z),(x,1.494,z),.083,GALV,False)
    for side in (-1, 1):
        p = side*.317
        for along_x in (True, False):
            pt = (lambda u,y: (u,y,p)) if along_x else (lambda u,y: (p,y,u))
            for a,b,w in [((-.277,.11),(.277,.11),.067), ((-.283,.15),(.283,1.43),.06)]:
                if high and a[1] != b[1]:
                    strut(m, pt(*a), pt(*b), w, GALV)
                else:
                    ribbon(m, pt(*a), pt(*b), w, GALV, along_x)
    m.box((-.394,.75,0), (.076,1.49,.11), FRAME)
    if high:
        for i in range(14):
            y = .05 + i*.10
            m.quad((-.436,y,-.049),(-.436,y+.047,-.049),(-.436,y+.047,.049),(-.436,y,.049), STEEL)
    return m


def cage(high):
    m = Mesh()
    m.section((.20,-.088,0), (1.60,.176,2.20), .035 if high else .018, FRAME)
    m.box((.207,-.181,0), (1.24,.07,2.0), DARK)
    m.section((.22,2.21,0), (1.66,.128,2.27), .047, ORANGE)
    for x in (-.529, .925):
        for z in (-1.069, 1.069):
            m.box((x,1.112,z), (.083,2.15,.085), ORANGE)
    for z in (-1.082, 1.082):
        m.box((.22,.32,z), (1.399,.55,.045), DARK)
        for y in ([.64,.76,.88,1.,1.12,1.24,1.36,1.48,1.60,1.72,1.84,1.96,2.08] if high else [.71,.93,1.15,1.37,1.59,1.81,2.03]):
            ribbon(m,(-.48,y,z),(.88,y,z),.022 if high else .029,FRAME)
        for k in range(10 if high else 4):
            x = -.42 + 1.23 * k / (9 if high else 3)
            ribbon(m,(x,.62,z+.006),(x,2.12,z+.006),.021 if high else .028,STEEL)
    m.box((.971,.47,0), (.046,.89,2.06), ORANGE)
    for y in ([.94,1.06,1.18,1.3,1.42,1.54,1.66,1.78,1.90,2.02,2.10] if high else [1.,1.22,1.44,1.66,1.88,2.10]):
        ribbon(m,(.972,y,-1.02),(.972,y,1.02),.026,FRAME,False)
    for z in (-.99, -.51, 0, .51, .99):
        ribbon(m,(.978,.93,z),(.978,2.14,z),.024, STEEL, False)
    m.section((1.053,1.23,0), (.13,2.72,.59), .039, FRAME)
    for y in (.44, 1.72):
        m.cylinder((1.019,y,-.29),(1.019,y,.30),.137,STEEL,12 if high else 6)
        m.cylinder((1.019,y,.27),(1.019,y,.43),.101,DARK,10 if high else 5)
        for z in (-.332,.332):
            m.cylinder((1.027,y+.29,z),(1.173,y+.29,z),.064,FRAME,10 if high else 5)
    m.section((.86,1.30,-.73), (.15,.43,.28), .038, STEEL)
    m.box((.773,1.37,-.733), (.026,.106,.16), BLACK)
    m.box((.755,1.39,-.684), (.021,.037,.031), 0x9DD29D)
    m.box((.18,2.284,.41), (.65,.053,.75), DECK)
    if high:
        for z in (-.94, .94):
            for x in (-.36, .21, .80):
                m.box((x,2.68,z), (.045,.76,.045), GALV)
            for y in (2.57,3.04):
                m.box((.22,y,z), (1.29,.042,.042), GALV)
        for i in range(9):
            m.box((.03, .006, -.94 + i*.235), (1.14,.012,.022), STEEL)
    else:
        for z in (-.94,.94):
            for x in (-.35,.81):
                ribbon(m,(x,2.31,z),(x,3.053,z),.065,GALV)
            ribbon(m,(-.35,3.04,z),(.81,3.04,z),.045,GALV)
    return m


def gate(sign, high, landing):
    m = Mesh()
    length = 1.16 if landing else 1.024
    h = 1.95 if landing else 2.10
    def z(u): return sign * -u
    color = GALV if landing else ORANGE
    if landing and not high:
        # Thin folded angle sections retain the framed silhouette cheaply on every floor.
        for y in (.12,.66,1.90):
            ribbon(m,(0,y,z(.012)),(0,y,z(length)),.07,color,False)
        for u in (.031,length-.027):
            ribbon(m,(.004,.07,z(u)),(.004,1.93,z(u)),.061,color,False)
        m.box((0,.15,z(length/2)),(.041,.19,length-.07),DARK)
    else:
        for u in (.025,length-.025):
            m.box((0,h/2+.03,z(u)),(.048,h-.055,.05),color)
        for y in (.076,.60,h):
            m.box((.004,y,z(length/2)),(.052,.069,length-.105),color)
        m.box((.006,.272,z(length/2)),(.023,.31,length-.116),DARK)
    for i in range((7 if high else 3) if landing else (11 if high else 6)):
        y = .611 + i * (.177 if landing and high else .29 if landing else .131 if high else .25)
        ribbon(m,(.008,y,z(.058)),(.008,y,z(length-.058)),.020 if high else .032,FRAME,False)
    for i in range(7 if high else 3):
        u = .1 + (length-.20) * (i + .5) / (7 if high else 3)
        ribbon(m,(.015,.646,z(u)),(.015,h-.041,z(u)),.017 if high else .024,STEEL,False)
    if high or not landing:
        m.box(((.038 if landing else -.025),1.01,z(length-.091)),(.055,.16,.068),BLACK)
    return m


def landing(high):
    m = Mesh()
    m.box((-BRIDGE/2,-.066,0),(BRIDGE,.132,2.43),DECK)
    for side in (-1,1):
        z = side*1.22
        if high:
            for y,w in [(.12,.147),(.52,.049),(1.11,.061)]:
                m.box((-BRIDGE/2,y,z),(BRIDGE-.08,w,.049),GALV)
            for x in (-BRIDGE+.09,-BRIDGE*.52,-.16):
                m.box((x,.56,z),(.063,1.13,.064),ORANGE)
            strut(m,(-BRIDGE+.16,-.16,z),(-.33,-.24,z),.089,FRAME)
            m.box((GATE_X,1.04,side*LANDING_HINGE),(.089,2.08,.083),ORANGE)
        else:
            for y,w in [(.12,.12),(.52,.04),(1.11,.057)]:
                ribbon(m,(-BRIDGE+.045,y,z),(-.06,y,z),w,GALV)
            for x in (-BRIDGE+.09,-BRIDGE*.52):
                ribbon(m,(x,.03,z),(x,1.13,z),.055,ORANGE)
            ribbon(m,(GATE_X,.02,z),(GATE_X,2.08,z),.077,ORANGE)
            ribbon(m,(GATE_X,.02,z-.027),(GATE_X,2.08,z-.027),.055,ORANGE,False)
    m.box((GATE_X,2.081,0),(.087,.071,2.46),ORANGE)
    m.box((-.15,1.28,1.236),(.146,.26,.06),FRAME)
    if high:
        m.box((-.12,1.30,1.274),(.057,.069,.027),0x719473)
        for i in range(10):
            x = -3.18 + i*.315
            m.quad((x-.011,.021,-1.1),(x+.011,.021,-1.1),(x+.011,.021,1.1),(x-.011,.021,1.1),GALV)
    return m


def wall_tie(high):
    m = Mesh()
    for s in (-1,1):
        if high:
            strut(m,(0,-.18,s*1.52),(5.16,-.18,s*1.52),.096,DARK)
            strut(m,(5.16,-.18,s*1.52),(5.54,-.18,s*.34),.096,DARK)
            m.box((.035,-.22,s*1.52),(.14,.31,.218),STEEL)
            m.box((5.52,-.18,s*.372),(.25,.14,.087),GALV)
        else:
            ribbon(m,(0,-.18,s*1.52),(5.16,-.18,s*1.52),.115,DARK)
            ribbon(m,(5.16,-.18,s*1.52),(5.16,-.18,s*.34),.109,DARK,False)
    return m


def base(high):
    m = Mesh()
    m.section((1.55,-.101,0),(1.35,.19,1.40),.055,STEEL)
    m.box((1.55,.053,0),(1.05,.12,1.02),FRAME)
    m.section((1.94,.45,1.57),(.50,.91,.42),.06,DARK)
    m.box((1.94,.62,1.791),(.32,.16,.03),FRAME)
    # The ground lobby gate closes the approach; fixed fencing surrounds the other three sides.
    for z in (-1.33, 1.33):
        for x in (-.30, .89, 2.17):
            m.box((x,1.02,z),(.055,2.04,.056),ORANGE)
        for y in ([.12,.37,.62,.87,1.12,1.37,1.62,1.88,2.01] if high else [.14,.51,.88,1.26,1.62,2.01]):
            ribbon(m,(-.27,y,z),(2.14,y,z),.032,GALV)
        if high:
            for x in (-.10,.14,.39,.62,1.11,1.35,1.59,1.81,2.02):
                ribbon(m,(x,.124,z+.007),(x,2.01,z+.007),.016,GALV)
    for y in ([.12,.37,.62,.87,1.12,1.37,1.62,1.88,2.01] if high else [.14,.51,.88,1.26,1.62,2.01]):
        ribbon(m,(2.164,y,-1.31),(2.164,y,1.31),.032,GALV,False)
    if high:
        for z in (-1.16,-.87,-.58,-.29,0,.29,.58,.87,1.16):
            ribbon(m,(2.17,.12,z),(2.17,2.01,z),.017,GALV,False)
    if high:
        for x in (1.08,2.02):
            for z in (-.45,.45):
                m.cylinder((x,.094,z),(x,.158,z),.041,STEEL,8)
    return m


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    rig = bpy.data.collections.new('Rack and pinion hoist')
    scene.collection.children.link(rig)
    finish = material('Galvanized steel and safety orange', 0xffffff, .57, .23, vertex_color=True)
    finish.use_backface_culling = False
    root = pivot(rig, 'hoist')
    car = pivot(rig, 'car', parent=root)
    low = {}

    def part(parent, name, hi, lo):
        obj = hi.build(rig, parent, name, finish)
        donor = lo.build(rig, parent, name + ' LOD1', finish)
        low[name] = donor.data
        bpy.data.objects.remove(donor, do_unlink=True)
        return obj

    part(root, 'Foundation and ground panel', base(True), base(False))
    part(car, 'Enclosed cage and twin drive', cage(True), cage(False))
    pivot(rig, 'car_sill', (-.60,0,0), car)
    for sign,label in [(-1,'left'),(1,'right')]:
        joint = pivot(rig, 'car_' + label, (CAR_X,0,sign*CAR_HINGE), car)
        part(joint, 'Car door ' + label, gate(sign, True, False), gate(sign, False, False))
    templates = pivot(rig, 'templates', (0,-8,0), root)
    part(templates, 'mast_segment', section(True), section(False))
    part(templates, 'landing_platform', landing(True), landing(False))
    part(templates, 'mast_tie', wall_tie(True), wall_tie(False))
    for sign,label in [(-1,'left'),(1,'right')]:
        part(templates, 'landing_' + label, gate(sign, True, True), gate(sign, False, True))
    count = sum(triangles(o)*REPEATS.get(o.name,1) for o in rig.objects if o.type=='MESH')
    print(f'{glb.name}: {count} triangles at full height', flush=True)
    if count > 15_000:
        raise RuntimeError('Hoist exceeds the detailed triangle budget')
    export_vehicle(rig, glb, 4000, REPEATS, simplified_meshes=low)
    for mesh in low.values():
        bpy.data.meshes.remove(mesh)

    preview = bpy.data.collections.new('Preview section and landing instances')
    scene.collection.children.link(preview)

    def linked(name, at):
        obj = rig.objects[name].copy()
        obj.parent = root
        obj.location = blender_point(at)
        preview.objects.link(obj)
        return obj

    for i in range(11):
        linked('mast_segment',(MAST_X, i*SECTION, 0))
    level_gates = []
    for i in range(4):
        y = i*3.4 if i else .045
        linked('landing_platform',(-.63,y,0))
        level_gates.append([linked('landing_left',(-.63+GATE_X,y,-LANDING_HINGE)),
                            linked('landing_right',(-.63+GATE_X,y,LANDING_HINGE))])
        if i > 0 and i % 2 == 0:
            linked('mast_tie',(-4,y,0))
    templates.hide_set(True)
    for obj in templates.children:
        obj.hide_set(True)
        obj.hide_render = True
    poses = [
        (1, 0, 0, 0), (16, 0, 1, 0), (32, 0, 1, 1),
        (49, 0, 1, 0), (65, 0, 0, 0), (128, 2, 0, 0),
        (143, 2, 1, 0), (159, 2, 1, 1), (184, 2, 1, 0), (209, 2, 0, 0),
    ]
    for frame, level, landing_open, car_open in poses:
        car.location.z = level * 3.4 if level else .045
        car.keyframe_insert(data_path='location', frame=frame)
        for i, sign in enumerate((-1, 1)):
            door = rig.objects['car_' + ('left' if sign < 0 else 'right')]
            door.rotation_euler.z = sign*pi*.5*car_open
            door.keyframe_insert(data_path='rotation_euler', frame=frame)
            for j, gates in enumerate(level_gates):
                gates[i].rotation_euler.z = sign*pi*.5*landing_open if j == level else 0
                gates[i].keyframe_insert(data_path='rotation_euler', frame=frame)
    for frame,name in [(1,'Ground closed'),(32,'Ground boarding'),(128,'Second floor closed'),(159,'Second floor boarding')]:
        scene.timeline_markers.new(name, frame=frame)
    scene.frame_end = 209
    scene.frame_set(159)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source), compress=True)


if __name__ == '__main__':
    source, glb = (Path(x).resolve() for x in sys.argv[sys.argv.index('--')+1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source, glb)
