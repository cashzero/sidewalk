"""Build a generic flat-top tower crane with three meshes for the same working rig.

blender --background --factory-startup --python-exit-code 1 --python tools/blender/tower-crane.py -- assets/blender/tower-crane.blend public/models/tower-crane.glb
"""
from math import cos, pi, sin
from pathlib import Path
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vehicle_mesh import Mesh, blender_point, cab, driver_seat, material, pivot
from vehicle_lod import export_vehicle, triangles


PAINT, LIGHT, SHADE = 0xD6A23A, 0xEABB5B, 0xA76F28
METAL, GALV, DARK = 0x414A4D, 0x8D9B9E, 0x282F32
STONE, IVORY, WINDOW = 0x9F9B8C, 0xE7E4D8, 0x40606C
BASE, SECTION, SECTIONS = 1.2, 2.8, 20
SLEW_Y, RAIL_Y, JIB_END, COUNTER_END = 57.2, .93, 55, -16
ROPE_X, ROPE_TOP, ROPE_BOTTOM, HOOK_EYE = .22, -.43, .79, -.30


def bar(mesh, start, end, width, tint, normal=None):
    a, b = Vector(start), Vector(end)
    axis = (b - a).normalized()
    if normal:
        u = axis.cross(Vector(normal)).normalized() * width / 2
        mesh.quad(a-u, a+u, b+u, b-u, tint)
        return
    u = axis.cross(Vector((1, 0, 0) if abs(axis.x) < .8 else (0, 0, 1))).normalized() * width / 2
    v = axis.cross(u)
    pts = [p + s*u + t*v for p in (a, b) for s, t in ((-1,-1),(1,-1),(1,1),(-1,1))]
    faces = [(i, (i+1)%4, (i+1)%4+4, i+4) for i in range(4)]
    mesh.add(pts, [(3,2,1,0), (4,5,6,7), *faces], tint)


def foot(lod):
    m = Mesh()
    if lod == 0:
        m.section((0,.6,0),(6.15,1.2,6.15),.09,STONE)
        m.section((0,1.10,0),(2.8,.22,2.8),.06,GALV)
    else:
        m.box((0,.6,0),(6.15,1.2,6.15),STONE)
        m.box((0,1.12,0),(2.8,.18,2.8),GALV)
    for sign in (-1,1):
        for x in (-1.02, 1.02):
            z = sign*1.02
            m.box((x,1.26,z),(.46,.12,.46),METAL)
            if lod == 0:
                for dx in (-.135,.135):
                    for dz in (-.134,.134):
                        m.cylinder((x+dx,1.31,z+dz),(x+dx,1.373,z+dz),.045,DARK,6)
    if lod < 2:
        m.box((-1.9,1.64,-1.34),(.49,.87,.59),METAL)
        m.box((-1.9,1.75,-1.646),(.37,.35,.034),GALV)
        m.box((0,1.255,1.87),(.69,.13,1.24),SHADE)
    return m


def mast(lod):
    m = Mesh()
    for x in (-1.02,1.02):
        for z in (-1.02,1.02):
            a, b = (x,.008,z), (x,SECTION-.008,z)
            if lod < 2:
                bar(m,a,b,.16,PAINT)
            else:
                # Two perpendicular strips preserve open corners when the camera orbits.
                bar(m,a,b,.17,PAINT,(0,0,1))
                bar(m,(x+.014,a[1],z),(x+.014,b[1],z),.17,PAINT,(1,0,0))
            if lod == 0:
                m.box((x,.16,z),(.246,.27,.244),LIGHT)
                m.cylinder((x-.151,.198,z),(x+.151,.198,z),.051,METAL,6)
    for side in (-1,1):
        for across in (True,False):
            p = side * 1.02
            point = (lambda u,y:(u,y,p)) if across else (lambda u,y:(p,y,u))
            n = (0,0,1) if across else (1,0,0)
            dy = 1 if (side > 0) == across else -1
            bar(m,point(-.94,.16),point(.94,.16),.113,PAINT,n if lod else None)
            bar(m,point(-.94,1.39-dy*1.17),point(.94,1.39+dy*1.17),.104,PAINT,n if lod else None)
            if lod == 0:
                bar(m,point(-.94,2.64),point(.94,2.64),.095,SHADE)
    if lod <= 1:
        for x in (-.279,.279):
            bar(m,(x,.016,.704),(x,2.784,.704),.041,METAL,(0,0,1) if lod else None)
        for i in range(9) if lod == 0 else range(4):
            y = .19 + (.293 if lod == 0 else .70) * i
            bar(m,(-.252,y,.733),(.252,y,.733),.040,GALV,(0,0,1))
    return m


def jib_section(lod, i0, i1, tip_end=False):
    m = Mesh()
    # A tall first section transfers load into the compact head. Trolley rails stay level.
    zs = (1.32,5.8,10.0,14.2,18.4,22.6,26.8,31,35.2,39.4,43.6,47.8,52, JIB_END)
    ws = (1.93,1.76,1.67,1.67,1.67,1.67,1.67,1.67,1.67,1.67,1.67,1.67,1.67,1.67)
    hs = (2.63,2.62,2.18,1.92,1.92,1.92,1.83,1.83,1.75,1.55,1.46,1.39,1.31,.92)
    for i in range(i0, i1):
        z, end = zs[i], zs[i+1]
        # trim chord ends by 4 mm at erection split joints so adjacent sections never share coplanar end caps
        za = z + (.004 if i == i0 and i0 > 0 else 0)
        zb = end - (.004 if i + 1 == i1 and not tip_end else 0)
        crown = (0,RAIL_Y+hs[i],za)
        tip = (0,RAIL_Y+hs[i+1],zb)
        bar(m,crown,tip,.14, LIGHT, (1,0,0) if lod == 2 else None)
        for s in (-1,1):
            a, b = (s*ws[i]/2,RAIL_Y,za), (s*ws[i+1]/2,RAIL_Y,zb)
            normal = (1, .43*s, 0)
            bar(m,a,b,.15,PAINT,normal if lod == 2 else None)
            if lod == 2:
                bar(m,(a[0],a[1]-.039,za),(b[0],b[1]-.039,zb),.14,SHADE,(0,1,0))
            bar(m,a,crown,.077,SHADE,normal if lod else None)
            bar(m, a if i%2==0 else crown, tip if i%2==0 else b, .082, PAINT, normal if lod else None)
            if lod == 0:
                q = (s*(ws[i]+ws[i+1])/4,RAIL_Y,(za+zb)/2)
                bar(m,q,crown if i%2==0 else tip,.063,LIGHT)
                if i in (0,2,4,6,8,10,12):
                    for x,y in [(a[0],a[1]),(0,crown[1])]:
                        m.box((x,y+.011,z),(.217,.225,.16),SHADE)
        if lod <= 1:
            bar(m,(-ws[i]/2,RAIL_Y+.07,za),(ws[i+1]/2,RAIL_Y+.07,zb),.065,PAINT,(0,1,0) if lod else None)
    if tip_end:
        for side in (-1,1):
            m.box((side*.835,RAIL_Y-.06,54.8),(.13,.25,.17),DARK)
        m.box((0,2.,54.76),(.104,.26,.104),METAL)
        if lod == 0:
            m.cylinder((-.18,1.38,54.64),(.18,1.38,54.64),.24,METAL,14)
            m.cylinder((-.22,1.38,54.64),(.22,1.38,54.64),.09,GALV,8)
    return m


def jib_1(lod): return jib_section(lod, 0, 4, False)
def jib_2(lod): return jib_section(lod, 4, 9, False)
def jib_3(lod): return jib_section(lod, 9, 13, True)


def railings(m, x, z0, z1, deck, lod):
    if lod == 2:
        return
    for y in ([deck+.51,deck+1.01] if lod == 0 else [deck+1.01]):
        bar(m,(x,y,z0),(x,y,z1),.042,GALV,(1,0,0) if lod else None)
    spans = max(1, int((z1-z0)/1.7))
    for i in range(spans+1):
        z = z0 + (z1-z0)*i/spans
        bar(m,(x,deck+.04,z),(x,deck+.99,z),.046,METAL,(1,0,0) if lod else None)


def counterjib(lod):
    m = Mesh()
    m.box((0,1.08,-8.61),(2.14,.24,14.76),SHADE)
    for s in (-1,1):
        x = s*1.07
        bar(m,(x,.74,COUNTER_END+.12),(x,.92,-1.23),.17,PAINT,(1,0,0) if lod else None)
        for i in range(4):
            a = -1.64-i*3.54
            bar(m,(x,.70,a),(x,1.04,a-2.78),.091,PAINT,(1,0,0) if lod else None)
        railings(m,s*1.108,-12.22,-1.95,1.21,lod)
    m.box((0,1.55,-5.42),(1.64,.68,1.85),METAL)
    if lod < 2:
        for x,x2,r,tint in [(-.56,.56,.35,DARK),(-.66,-.56,.45,GALV),(.56,.66,.45,GALV)]:
            m.cylinder((x,1.97,-5.43),(x2,1.97,-5.43),r,tint,12 if lod == 0 else 6)
        m.box((-.79,2.19,-3.08),(.47,1.84,1.05),IVORY)
    if lod == 0:
        for i in range(8):
            m.box((-1.053,2.247+i*.062,-3.08),(.046,.024,.68),METAL)
        for x in (-.84,.84):
            bar(m,(x,1.32,-12.84),(x,1.32,-6.58),.064,DARK)
    return m


def ballast_block(lod, zs):
    m = Mesh()
    if lod == 2 and len(zs) > 1:
        zc = (zs[0] + zs[-1]) / 2
        span = abs(zs[-1] - zs[0]) + .59
        m.box((0,1.43,zc),(1.87,1.61,span),STONE)
        return m
    for z in zs:
        size = (1.87,1.61,.59)
        if lod == 0:
            m.section((0,1.43,z),size,.079,STONE)
            m.cylinder((-.17,2.253,z),(.17,2.253,z),.037,METAL,6)
        else:
            m.box((0,1.43,z),size,STONE)
    return m


def ballast_1(lod): return ballast_block(lod, [-15.3])
def ballast_rest(lod): return ballast_block(lod, [-14.63, -13.96, -13.29])


def slew_deck(lod):
    m = Mesh()
    sides = [24,12,8][lod]
    m.cylinder((0,.011,0),(0,.25,0),1.32,DARK,sides)
    m.cylinder((0,.255,0),(0,.47,0),1.25,GALV,sides)
    m.box((0,.66,0),(2.53,.37,2.64),PAINT)
    m.box((1.69,.58,-.6),(1.13,.14,2.28),METAL)
    m.box((2.14,.585,1.14),(1.73,.13,1.31),GALV)
    if lod < 2:
        railings(m,2.35,-1.68,-.47,.66,lod)
        for s in (-1,1):
            m.box((s*.85,1.53,.11),(.32,1.26,2.45),PAINT)
        m.box((0,2.28,.09),(2.11,.26,2.6),LIGHT)
        m.box((-.77,1.07,-.91),(.32,.53,.57),DARK)
    else:
        m.box((0,1.85,0),(1.88,1.66,2.63),PAINT)
    m.box((-.71,2.68,.6),(.106,.68,.106),METAL)
    if lod == 0:
        for i in range(14):
            i *= 2*pi/14
            x, z = cos(i)*1.185,sin(i)*1.185
            m.cylinder((x,.451,z),(x,.499,z),.041,DARK,6)
        for x in (-.86,.86):
            bar(m,(x,2.386,-1.08),(x,2.72,1.30),.068,GALV)
        m.box((-.26,2.44,.20),(.86,.16,.44),DARK)
    return m


def cabin(lod):
    body, glass = Mesh(), Mesh()
    x, y, z = 2.04,.665,1.12
    if lod == 0:
        cab(body,glass,x,y,z,1.48,2.05,False,IVORY,IVORY)
        # Wipers and the window sill are offset from the sloped front glazing.
        bar(body,(2.43,1.216,2.093),(1.91,1.765,1.974),.025,DARK)
        bar(body,(1.79,1.85,1.946),(2.14,1.57,2.012),.024,DARK)
        body.box((2.441,2.17,1.32),(.48,.057,.61),GALV)
    elif lod == 1:
        body.box((x,.89,z),(1.48,.44,2.05),IVORY)
        body.box((x,2.162,z-.1),(1.48,.16,1.85),IVORY)
        for s in (-1,1):
            u = x+s*.697
            bar(body,(u,1.09,2.094),(u,2.10,1.86),.076,IVORY)
            bar(body,(u,1.09,.144),(u,2.10,.16),.074,IVORY)
            glass.quad((u,1.102,.152),(u,1.102,2.084),(u,2.09,1.85),(u,2.09,.165),IVORY)
        for a,b in [(2.084,1.85),(.152,.165)]:
            glass.quad((x-.691,1.102,a),(x+.689,1.102,a),(x+.689,2.09,b),(x-.691,2.09,b),IVORY)
        driver_seat(body,x,y,z,2.05,False,detail=False)
    else:
        body.box((x,1.421,z),(1.48,1.51,2.05),IVORY)
        for s in (-1,1):
            pane = x+s*.765
            body.box((pane,1.625,z+.104),(.055,.888,1.817),WINDOW)
        body.box((x,1.621,2.163),(1.317,.852,.039),WINDOW)
    return body, glass


def trolley(lod):
    m = Mesh()
    m.box((0,-.30,0),(1.62,.21,1.30),SHADE)
    for x in (-.94,.94):
        m.box((x,-.078,0),(.21,.39,1.55),PAINT)
        if lod < 2:
            for z in (-.54,.54):
                m.cylinder((x-.15,.025,z),(x+.15,.025,z),.17,DARK,10 if lod == 0 else 6)
    m.cylinder((-.38,ROPE_TOP,0),(.38,ROPE_TOP,0),.19,DARK,12 if lod == 0 else 6)
    if lod == 0:
        for x in (-ROPE_X,ROPE_X):
            m.cylinder((x-.05,ROPE_TOP,0),(x+.05,ROPE_TOP,0),.226,GALV,12)
        m.box((-.94,-.11,.82),(.21,.15,.22),GALV)
    return m


def hook(lod):
    m = Mesh()
    for z in (-.244,.244):
        if lod == 2:
            m.box((0,.52,z),(.78,.66,.091),PAINT)
        else:
            m.section((0,.52,z),(.78,.66,.091),.14,PAINT)
        if lod == 0:
            # Recessed panel on each cheek with painted diagonal hazard markings.
            for i in range(4):
                x = -.317 + i*.167
                d = z*1.18
                m.quad((x,.4,d),(x+.076,.4,d),(x+.129,.595,d),(x+.053,.595,d),DARK)
    m.cylinder((-.37,.55,0),(.37,.55,0),.255,METAL,14 if lod == 0 else 8 if lod == 1 else 6)
    m.cylinder((-.19,-.16,0),(0,.196,0),.097,GALV,8 if lod < 2 else 5)
    # Formed hook in the X/Y plane, with the sling master link seated at y = -.30.
    angles = [pi+(1.50*pi)*i/(10 if lod==0 else 6) for i in range((10 if lod==0 else 6)+1)]
    for i, (a,b) in enumerate(zip(angles,angles[1:])):
        def sample(phi):
            return (.19*cos(phi), -.16+.193*sin(phi), 0)
        bar(m,sample(a),sample(b),.106-i*.045/(len(angles)-2),METAL,(0,0,1) if lod==2 else None)
    if lod == 0:
        bar(m,(-.169,-.114,.015),(.097,-.277,.013),.031,GALV)
    return m


def generate(source, glb):
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    rig = bpy.data.collections.new('TC-1 flat-top tower crane')
    scene.collection.children.link(rig)
    finish = material('Tower crane painted and galvanized steel',0xffffff,.53,.22,vertex_color=True)
    finish.use_backface_culling = False
    window = material('Cab glazing',0xA3C6CA,.24,.10,.28)
    beacon = material('Aviation warning lamps',0xA72719,.42,.09,emissive=True)
    root = pivot(rig,'tower_crane')
    top = pivot(rig,'slew',(0,SLEW_Y,0),root)
    car = pivot(rig,'trolley',(0,RAIL_Y,0),top)
    lift = pivot(rig,'hook',(0,0,0),root)
    templates = pivot(rig,'templates',(0,-7,0),root)
    for s, label in [(-1,'left'),(1,'right')]:
        pivot(rig,'trolley_rope_'+label,(s*ROPE_X,ROPE_TOP,0),car)
        pivot(rig,'hook_rope_'+label,(s*ROPE_X,ROPE_BOTTOM,0),lift)
    pivot(rig,'hook_eye',(0,HOOK_EYE,0),lift)
    donors = [{},{}]

    def detail(parent,name,fn,mat=finish):
        result = fn(0).build(rig,parent,name,mat,tint=mat==finish)
        for level, meshes in enumerate(donors,1):
            donor = fn(level).build(rig,parent,f'{name} detail {level}',mat,tint=mat==finish)
            meshes[name] = donor.data
            bpy.data.objects.remove(donor,do_unlink=True)
        return result

    detail(root,'foundation',foot)
    detail(templates,'mast_segment',mast)
    detail(top,'slewing_platform',slew_deck)
    detail(top,'jib_1',jib_1)
    detail(top,'jib_2',jib_2)
    detail(top,'jib_3',jib_3)
    detail(top,'counter_jib',counterjib)
    detail(top,'ballast_1',ballast_1)
    detail(top,'ballast_rest',ballast_rest)
    detail(top,'cab_structure',lambda lod:cabin(lod)[0])
    # The far cabin has painted windows. Only the two near meshes need transparent glazing.
    glass = cabin(0)[1].build(rig,top,'cab_glazing',window,tint=False)
    low_glass = cabin(1)[1].build(rig,top,'Cab window donor',window,tint=False)
    donors[0][glass.name] = low_glass.data
    bpy.data.objects.remove(low_glass,do_unlink=True)
    detail(car,'trolley_assembly',trolley)
    detail(lift,'hook_block',hook)

    def lamps(lod):
        m = Mesh()
        for x,y,z in [(-.71,3.02,.6),(0,2.13,54.76)]:
            m.cylinder((x,y,z),(x,y+.16,z),.09,0xffffff,8 if lod == 0 else 5)
        return m

    detail(top,'beacons',lamps,beacon)
    repeats = {'mast_segment': SECTIONS}
    count = sum(triangles(o)*repeats.get(o.name,1) for o in rig.objects if o.type=='MESH')
    if count > 15_000:
        raise RuntimeError(f'LOD0 exceeds budget ({count} triangles)')
    print(f'{glb.name}: {count} triangles with instances',flush=True)
    export_vehicle(rig,glb,4000,repeats,simplified_meshes=donors[0])

    old = {rig.objects[name]:rig.objects[name].data for name in donors[1]}
    preview_windows = bpy.data.collections.new('Near cab window')
    scene.collection.children.link(preview_windows)
    # Keep coplanar glazing out of the opaque far cabin export.
    preview_windows.objects.link(glass)
    rig.objects.unlink(glass)
    try:
        for obj in old:
            obj.data = donors[1][obj.name]
        count = sum(triangles(o)*repeats.get(o.name,1) for o in rig.objects if o.type=='MESH')
        if count > 1500:
            raise RuntimeError(f'LOD2 exceeds budget ({count} triangles)')
        print(f'{glb.stem}-lod2.glb: {count} triangles with instances',flush=True)
        bpy.ops.export_scene.gltf(filepath=str(glb.with_name(f'{glb.stem}-lod2.glb')),collection=rig.name,
                                  export_format='GLB',export_yup=True,export_animations=False,
                                  export_meshopt_compression_enable=True)
    finally:
        for obj, mesh in old.items():
            obj.data = mesh
        rig.objects.link(glass)
        bpy.data.collections.remove(preview_windows)
        for meshes in donors:
            for mesh in meshes.values():
                bpy.data.meshes.remove(mesh)

    preview = bpy.data.collections.new('Assembled mast and inspection poses')
    scene.collection.children.link(preview)
    segment = rig.objects['mast_segment']
    for i in range(SECTIONS):
        clone = segment.copy()
        clone.parent = root
        clone.location = blender_point((0,BASE+SECTION*i,0))
        preview.objects.link(clone)
    segment.hide_set(True)
    segment.hide_render = True

    lift.parent = top
    ropes = []
    for label in ('left','right'):
        start, end = rig.objects['trolley_rope_'+label], rig.objects['hook_rope_'+label]
        r = Mesh()
        r.cylinder((0,0,0),(0,1,0),.025,DARK,6)
        ropes.append((r.build(preview,top,'Hoist rope '+label,finish),start,end))
    for frame, angle, radius, height in [(1,0,15,18),(50,0,15,43),(120,.8,34,43),(180,.8,34,23)]:
        top.rotation_euler.z = -angle
        car.location.y = -radius
        lift.location = blender_point((0,height-SLEW_Y,radius))
        for rope, start, end in ropes:
            # Preview joints share the same rope markers that drive the game.
            rope.location = end.location+lift.location
            rope.scale.z = (start.location+car.location-rope.location).z
            rope.keyframe_insert(data_path='location',frame=frame)
            rope.keyframe_insert(data_path='scale',frame=frame)
        top.keyframe_insert(data_path='rotation_euler',frame=frame)
        car.keyframe_insert(data_path='location',frame=frame)
        lift.keyframe_insert(data_path='location',frame=frame)
    for frame, name in [(1,'Lowered hook'),(50,'Raised hook'),(120,'Slew and trolley travel'),(180,'Lowering')]:
        scene.timeline_markers.new(name,frame=frame)
    scene.frame_end = 180
    scene.frame_set(50)
    bpy.context.preferences.filepaths.save_version = 0
    bpy.ops.wm.save_as_mainfile(filepath=str(source),compress=True)


if __name__ == '__main__':
    source, glb = (Path(p).resolve() for p in sys.argv[sys.argv.index('--')+1:])
    bpy.ops.wm.read_factory_settings(use_empty=True)
    generate(source,glb)
