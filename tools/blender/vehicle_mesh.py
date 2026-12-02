"""Shared Blender mesh builders using game-space coordinates in metres."""
import json
from math import cos, sin, tau

import bpy
from mathutils import Vector


YELLOW = 0xD8A430
LIGHT = 0xE6B744
DARK_YELLOW = 0xB48223
FRAME = 0x30383A
RUBBER = 0x292C2B
STEEL = 0x879092
CHROME = 0xBDC5C2
BLACK = 0x1E2427
RED = 0xA6382F
IVORY = 0xE7E1D2


def blender_point(p):
    x, y, z = p
    return (x, -z, y)


def linear(channel):
    c = channel / 255
    return c / 12.92 if c < 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(color):
    return tuple(linear((color >> shift) & 255) for shift in (16, 8, 0))


def material(name, color, roughness, metalness, alpha=1, emissive=False, vertex_color=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mat.use_backface_culling = alpha == 1
    shader = mat.node_tree.nodes.get('Principled BSDF')
    rgba = (*rgb(color), alpha)
    mat.diffuse_color = rgba
    shader.inputs['Base Color'].default_value = rgba
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metalness
    shader.inputs['Alpha'].default_value = alpha
    if alpha < 1:
        mat.surface_render_method = 'BLENDED'
    if emissive:
        shader.inputs['Emission Color'].default_value = rgba
        shader.inputs['Emission Strength'].default_value = 1
    if vertex_color:
        tint = mat.node_tree.nodes.new('ShaderNodeVertexColor')
        tint.layer_name = 'Finish'
        mat.node_tree.links.new(tint.outputs['Color'], shader.inputs['Base Color'])
    return mat


def pivot(collection, name, at=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    obj.empty_display_size = 0.12
    collection.objects.link(obj)
    obj.parent = parent
    obj.location = blender_point(at)
    return obj


class Mesh:
    def __init__(self):
        self.vertices = []
        self.faces = []
        self.finish = []
        self.uvs = {}
        self.worker_seat = None

    def seat_worker(self, at, scale, grips, role='operator', **pose):
        self.worker_seat = dict(at=at, scale=scale, grips=grips, role=role, **pose)

    def add(self, vertices, faces, color, smooth=False):
        offset = len(self.vertices)
        self.vertices.extend(map(blender_point, vertices))
        for face_index, face in enumerate(faces):
            self.faces.append(tuple(offset + i for i in face))
            self.finish.append((rgb(color[face_index] if isinstance(color, list) else color), smooth))

    def quad(self, a, b, c, d, tint, uv=None):
        if uv is not None:
            self.uvs[len(self.faces)] = uv
        self.add([a, b, c, d], [(0, 1, 2, 3)], tint)

    def box(self, at, size, tint):
        x, y, z = at
        w, h, length = (value / 2 for value in size)
        points = [(x + dx, y + dy, z + dz) for dz in (-length, length)
                  for dx, dy in [(-w, -h), (w, -h), (w, h), (-w, h)]]
        sides = [(i, (i + 1) % 4, (i + 1) % 4 + 4, i + 4) for i in range(4)]
        self.add(points, [(3, 2, 1, 0), (4, 5, 6, 7), *sides], tint)

    def ring(self, at, w, h, chamfer):
        x, y, z = at
        return [(x + u, y + v, z) for u, v in [
            (-w / 2 + chamfer, -h / 2), (w / 2 - chamfer, -h / 2),
            (w / 2, -h / 2 + chamfer), (w / 2, h / 2 - chamfer),
            (w / 2 - chamfer, h / 2), (-w / 2 + chamfer, h / 2),
            (-w / 2, h / 2 - chamfer), (-w / 2, -h / 2 + chamfer),
        ]]

    def section(self, at, size, bevel, tint, wall=0):
        x, y, z = at
        w, h, length = size
        near, far = (x, y, z - length / 2), (x, y, z + length / 2)
        rings = [self.ring(end, w, h, bevel) for end in (near, far)]
        if wall:
            rings += [self.ring(end, w - 2 * wall, h - 2 * wall, bevel * 0.7)
                      for end in (near, far)]
        sides = []
        for i in range(8):
            j = (i + 1) % 8
            sides.append((i, j, j + 8, i + 8))
            if wall:
                sides += [(j + 16, i + 16, i + 24, j + 24),
                          (j, i, i + 16, j + 16), (i + 8, j + 8, j + 24, i + 24)]
        if not wall:
            sides += [tuple(reversed(range(8))), tuple(range(8, 16))]
        self.add([p for ring in rings for p in ring], sides, tint)

    def cylinder(self, a, b, radius, tint, segments=10):
        axis = (Vector(b) - Vector(a)).normalized()
        u = axis.cross(Vector((1, 0, 0)) if abs(axis.x) < 0.8 else Vector((0, 1, 0))).normalized()
        v = axis.cross(u)
        ring = [radius * (u * cos(tau * i / segments) + v * sin(tau * i / segments))
                for i in range(segments)]
        points = [Vector(end) + p for end in (a, b) for p in ring]
        self.add(points, [(i, (i + 1) % segments, (i + 1) % segments + segments, i + segments)
                          for i in range(segments)], tint, smooth=True)
        self.add(points, [tuple(reversed(range(segments))), tuple(range(segments, 2 * segments))], tint)

    def lathe_x(self, profile, tint, segments, uv_rows=None):
        points = [(x, r * cos(tau * i / segments), r * sin(tau * i / segments))
                  for x, r in profile for i in range(segments)]
        sides = []
        for k in range(len(profile) - 1):
            for i in range(segments):
                j = (i + 1) % segments
                a, b = k * segments, (k + 1) * segments
                if uv_rows is not None:
                    u, next_u = i / segments, (i + 1) / segments
                    v, next_v = uv_rows[k:k + 2]
                    self.uvs[len(self.faces) + len(sides)] = ((u, v), (next_u, v), (next_u, next_v), (u, next_v))
                sides.append((a + i, a + j, b + j, b + i))
        self.add(points, sides, tint, smooth=True)

    def build(self, collection, parent, name, mat, tint=True):
        data = bpy.data.meshes.new(name)
        data.from_pydata(self.vertices, [], self.faces)
        data.update()
        data.materials.append(mat)
        colors = data.color_attributes.new(name='Finish', type='BYTE_COLOR', domain='CORNER') if tint else None
        uv = data.uv_layers.new(name='UVMap') if self.uvs else None
        for face, (color, smooth) in zip(data.polygons, self.finish):
            face.use_smooth = smooth
            if uv:
                coords = self.uvs.get(face.index)
                for i, loop in enumerate(face.loop_indices):
                    # The atlas reserves a white, flat-normal strip for the painted hubs and bolts.
                    uv.uv[loop].vector = coords[i] if coords else (0.5, 0.025)
            if colors:
                # A small, fixed directional wear variation preserves the painted surfaces at a distance.
                factor = 0.83 + 0.13 * (face.normal.z + 1) / 2
                for loop in face.loop_indices:
                    colors.data[loop].color = (*(c * factor for c in color), 1)
        obj = bpy.data.objects.new(name, data)
        collection.objects.link(obj)
        obj.parent = parent
        if self.worker_seat:
            obj['workerSeat'] = json.dumps(self.worker_seat)
        return obj


def cab(body, glass, x, y, z, w, length, driving, paint=YELLOW, roof_paint=LIGHT, driver_x=None):
    driver_x = x if driver_x is None else driver_x
    front, back, side = z + length / 2, z - length / 2, w / 2
    sill, roof = y + 0.49, y + 1.43
    body.section((x, y + 0.23, z), (w, 0.46, length), 0.08, paint)
    body.section((x, roof + 0.06, z - 0.10), (w, 0.12, length - 0.20), 0.055, roof_paint)
    for s in (-1, 1):
        px = x + s * (side - 0.045)
        for end, inset in ((back + 0.045, 0.025), (front - 0.045, -0.225)):
            body.cylinder((px, sill - 0.03, end), (px, roof + 0.02, end + inset), 0.042, paint, 5)
        body.box((x + s * side, sill - 0.12, z + 0.14), (0.035, 0.045, 0.17), BLACK)
        body.box((x + s * (side - 0.045), sill - 0.03, z), (0.06, 0.07, length - 0.1), BLACK)
        p = x + s * (side - 0.047)
        glass.quad((p, sill, front - 0.05), (p, roof, front - 0.27),
                   (p, roof, back + 0.07), (p, sill, back + 0.045), IVORY)
    for end, inset in ((front - 0.052, -0.22), (back + 0.047, 0.023)):
        glass.quad((x - side + 0.045, sill, end), (x + side - 0.045, sill, end),
                   (x + side - 0.045, roof, end + inset), (x - side + 0.045, roof, end + inset), IVORY)
    body.box((x, y + 0.51, z + length * 0.30), (w - 0.18, 0.15, 0.26), FRAME)
    driver_seat(body, driver_x, y, z, length, driving)


def driver_seat(body, driver_x, y, z, length, driving, detail=True):
    body.box((driver_x, y + 0.39, z - length * 0.15), (0.38, 0.12, 0.40), BLACK)
    if detail:
        body.section((driver_x, y + 0.70, z - length * 0.27), (0.34, 0.52, 0.11), 0.04, BLACK)
    else:
        body.box((driver_x, y + 0.70, z - length * 0.27), (0.34, 0.52, 0.11), BLACK)
    if driving:
        body.cylinder((driver_x, y + 0.71, z + 0.20), (driver_x, y + 0.75, z + 0.22), 0.14, BLACK, 12 if detail else 8)
        grips = [(driver_x + s * .128, y + .75, z + .175) for s in (-1, 1)]
    else:
        grips = [(driver_x + s * .185, y + .74, z + .18) for s in (-1, 1)]
        for s, grip in zip((-1, 1), grips):
            body.cylinder((driver_x + s * .20, y + .44, z + .12), grip, .027, BLACK, 6 if detail else 4)
    body.seat_worker((driver_x, y + .45, z - .18), .80, grips, lean=.10)

def truck_wheel(compact=False):
    wheel = Mesh()
    wheel.lathe_x([(-0.236, 0.33), (-0.236, 0.49), (-0.202, 0.558), (-0.145, 0.59),
                   (0.145, 0.59), (0.202, 0.558), (0.236, 0.49), (0.236, 0.33)], RUBBER, 16 if compact else 20)
    wheel.cylinder((-0.239, 0, 0), (0.239, 0, 0), 0.333, STEEL, 12 if compact else 14)
    wheel.cylinder((-0.250, 0, 0), (0.250, 0, 0), 0.136, FRAME, 10 if compact else 12)
    treads = 9 if compact else 12
    for i in range(treads):
        a = tau * i / treads
        # The outer edge of each tread meets the 0.60 m rolling radius.
        for x, offset in [(-0.081, -0.04), (0.081, 0.04)]:
            t = a + offset
            wheel.quad(*[(x + u, r * cos(t + v), r * sin(t + v)) for u, r, v in [
                (-0.074, 0.603, -0.095), (-0.074, 0.603, 0.095),
                (0.074, 0.603, 0.053), (0.074, 0.603, -0.137),
            ]], BLACK)
    bolts = 5 if compact else 6
    for s in (-1, 1):
        for i in range(bolts):
            a = tau * i / bolts
            y, z = cos(a) * 0.218, sin(a) * 0.218
            wheel.cylinder((s * 0.238, y, z), (s * 0.255, y, z), 0.032, FRAME, 5)
    return wheel
