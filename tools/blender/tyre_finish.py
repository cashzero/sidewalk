"""Bake seamless tyre tread and sidewall maps for the instanced industrial wheels."""
from math import cos, sin, sqrt, tau
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
from zlib import compress, crc32

import bpy

from vehicle_mesh import material

WIDTH, HEIGHT = 512, 128
TYRE_TINT = 0x66645E
TYRE_UV = (
    (.115, .270, .337, .663, .730, .885),
    (.115, .225, .277, .337, .663, .723, .775, .885),
)
# Pitch around one revolution, sweep across the crown, stagger and groove width.
PATTERNS = {
    'forklift': (12, .28, .30, .15),
    'roller': (14, .77, .31, .22),
    'loader': (16, .54, .43, .21),
}

SIDEWALL_MARKS = {'forklift': '7.00-12', 'roller': '18.4-26', 'loader': '20.5-25'}
GLYPHS = {
    '0': (7, 5, 5, 5, 7), '1': (2, 6, 2, 2, 7), '2': (7, 1, 7, 4, 7),
    '4': (5, 5, 7, 1, 1), '5': (7, 4, 7, 1, 7), '6': (7, 4, 7, 5, 7),
    '7': (7, 1, 2, 2, 2), '8': (7, 5, 7, 5, 7), '.': (0, 0, 0, 0, 2),
    '-': (0, 0, 7, 0, 0),
}


def molded_mark(label, u, across, side):
    if not .148 <= across < .198:
        return 0
    x = int(((u * side + .045) % .5) * 210)
    character, column = divmod(x, 4)
    if character >= len(label) or column == 3:
        return 0
    row = 4 - int((across - .148) * 100)
    return (GLYPHS[label[character]][row] >> (2 - column)) & 1


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def ridge(x, at, width):
    return 1 - smooth(0, width, abs(x - at))


def tyre_maps(kind):
    pitches, sweep, stagger, gap = PATTERNS[kind]
    label = SIDEWALL_MARKS[kind]
    heights = []
    colors = bytearray()
    for y in range(HEIGHT):
        v = (y + .5) / HEIGHT
        across = min(v, 1 - v)
        shoulder = smooth(.21, .33, across)
        for x in range(WIDTH):
            if v < .08 or v > .92:
                colors.extend((255, 255, 255))
                heights.append(0)
                continue
            u = (x + .5) / WIDTH
            side = 1 if v < .5 else -1
            width = abs(v - .5) / .26
            phase = (u * pitches + sweep * width + stagger * (side > 0) + .16 * width * width) % 1
            pitch_edge = min(phase, 1 - phase)
            block = smooth(gap * .5, gap * .5 + .11, pitch_edge)
            center = smooth(.01, .035, abs(v - .5))
            if kind == 'forklift':
                # A narrow sipe across each industrial tread block and a rib along either shoulder.
                sipe = .25 * ridge(phase, .47, .045) * smooth(.24, .31, across)
                block = block * (1 - sipe)
            molded = .85 * ridge(across, .141, .010) + .55 * ridge(across, .209, .009)
            molded += .20 * ridge(across, .223, .007) * smooth(.35, .6, pitch_edge)
            marks = molded_mark(label, u, across, side)
            grain = (((x * 197 + y * 101) ^ (x * y * 13)) & 255) / 255 - .5
            dust = .5 + .24 * sin(tau * (3 * u + 2 * v)) + .18 * sin(tau * (7 * u - v))
            tread = block * center
            wear = .49 + .15 * tread + .055 * dust + .033 * grain
            wall = .54 + .105 * molded + .090 * marks + .065 * dust + .030 * grain
            brightness = wall * (1 - shoulder) + wear * shoulder
            warm = .014 * dust * (1 - .65 * tread)
            colors.extend(round(255 * c) for c in (brightness + warm, brightness, brightness - warm * .65))
            heights.append(((.39 * molded + .35 * marks) * (1 - shoulder) + tread * shoulder + grain * .025))

    normals = bytearray()
    for y in range(HEIGHT):
        for x in range(WIDTH):
            dx = .87 * (heights[y * WIDTH + (x - 1) % WIDTH] - heights[y * WIDTH + (x + 1) % WIDTH])
            dy = .50 * (heights[max(0, y - 1) * WIDTH + x] - heights[min(HEIGHT - 1, y + 1) * WIDTH + x])
            length = sqrt(1 + dx * dx + dy * dy)
            normals.extend(round(127.5 + 127.5 * k / length) for k in (dx, dy, 1))
    return colors, normals


def packed_image(name, pixels, linear=False):
    def chunk(tag, data):
        return pack('>I', len(data)) + tag + data + pack('>I', crc32(tag + data))

    stride = WIDTH * 3
    # PNG stores scan lines top down, while the atlas is sampled in Blender UV order.
    scan = b''.join(b'\0' + pixels[y * stride:(y + 1) * stride] for y in reversed(range(HEIGHT)))
    png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', pack('>IIBBBBB', WIDTH, HEIGHT, 8, 2, 0, 0, 0)) +
           chunk(b'IDAT', compress(scan, 9)) + chunk(b'IEND', b''))
    with TemporaryDirectory(prefix='cstr-tyre-') as directory:
        path = Path(directory) / (name + '.png')
        path.write_bytes(png)
        image = bpy.data.images.load(str(path))
        image.colorspace_settings.name = 'Non-Color' if linear else 'sRGB'
        image.pack()
        image.filepath = '//' + path.name
    return image


def tyre_lug(mesh, corners, crown_half_width):
    points = [(x, r * cos(a), r * sin(a)) for x, r, a in corners]
    uv = tuple((a / tau, .5 + .163 * x / crown_half_width) for x, _, a in corners)
    mesh.quad(*points, TYRE_TINT, uv=uv)


def tyre_material(kind):
    mat = material('Tyre and painted wheel finishes', 0xffffff, .75, .06, vertex_color=True)
    tree = mat.node_tree
    shader = tree.nodes.get('Principled BSDF')
    vertex = next(n for n in tree.nodes if n.type == 'VERTEX_COLOR')
    albedo, normals = tyre_maps(kind)
    base = tree.nodes.new('ShaderNodeTexImage')
    base.image = packed_image(kind + '-tyre-color', albedo)
    relief = tree.nodes.new('ShaderNodeTexImage')
    relief.image = packed_image(kind + '-tyre-normal', normals, linear=True)
    finish = tree.nodes.new('ShaderNodeMix')
    finish.data_type = 'RGBA'
    finish.blend_type = 'MULTIPLY'
    finish.inputs[0].default_value = 1
    tree.links.new(vertex.outputs['Color'], finish.inputs[6])
    tree.links.new(base.outputs['Color'], finish.inputs[7])
    tree.links.new(finish.outputs[2], shader.inputs['Base Color'])
    normal = tree.nodes.new('ShaderNodeNormalMap')
    normal.inputs['Strength'].default_value = .68
    tree.links.new(relief.outputs['Color'], normal.inputs['Color'])
    tree.links.new(normal.outputs['Normal'], shader.inputs['Normal'])
    return mat
