"""
Builds the landing's 3D assets in Blender, headless:
  blender --background --factory-startup --python scripts/build-3d-assets.py -- <out_dir>

Writes raw GLBs to <out_dir>; scripts/build-3d-assets.mjs then optimises them into public/models/.
  vale-analyst, vale-associate, vale-vp, vale-md-rooftop, vale-md-penthouse  (1 unit = 1 m, feet at y = 0, facing +z)
  vantaris-tower  (the steel exoskeleton and the crown blades; glass, floors and interiors stay procedural)
  elevator-cabin  (origin at the cabin floor's centre)

Everything is authored in three.js coordinates (y up, the figure faces +z) and converted once, in `bl()`.
Surfaces are lofted rings (elliptical, super-elliptical for the chest), then Subdivision Surface and smooth
shading: no raw cylinders. Each figure is joined by material, so the runtime draws ~8 meshes per Vale.
Colours come from src/styles/tokens.css (the runtime re-reads them anyway, by material name).
"""
import math
import os
import re
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = sys.argv[sys.argv.index("--") + 1] if "--" in sys.argv else os.path.join(ROOT, "public", "models")
os.makedirs(OUT, exist_ok=True)

# ---------------------------------------------------------------- tokens
TOKENS = {}
with open(os.path.join(ROOT, "src", "styles", "tokens.css")) as f:
    for name, value in re.findall(r"(--[\w-]+):\s*#([0-9A-Fa-f]{6})\b", f.read()):
        TOKENS.setdefault(name, value)


def token(name):
    h = TOKENS[name]
    srgb = [int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    lin = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in srgb]
    return (*lin, 1.0)


# ---------------------------------------------------------------- scene helpers
def bl(p):
    """three.js (x, y up, z toward the viewer) → Blender (x, -z, y)."""
    return Vector((p[0], -p[2], p[1]))


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


MATS = {}


def material(name, color, metallic=0.0, roughness=0.8, clearcoat=0.0, emission=None, strength=0.0):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = color
    b.inputs["Metallic"].default_value = metallic
    b.inputs["Roughness"].default_value = roughness
    b.inputs["Coat Weight"].default_value = clearcoat
    b.inputs["Coat Roughness"].default_value = 0.04
    if emission:
        b.inputs["Emission Color"].default_value = emission
        b.inputs["Emission Strength"].default_value = strength
    MATS[name] = m
    return m


def link(obj, mat_name):
    obj.data.materials.clear()
    obj.data.materials.append(MATS[mat_name])
    obj["mat"] = mat_name
    return obj


def mesh_object(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def finish(ob, subsurf=2, smooth=True, bevel=0.0):
    """Bevel and/or subdivide, apply, shade."""
    if bevel:
        m = ob.modifiers.new("bevel", "BEVEL")
        m.width = bevel
        m.segments = 3
        m.limit_method = "ANGLE"
    if subsurf:
        m = ob.modifiers.new("subsurf", "SUBSURF")
        m.levels = subsurf
        m.render_levels = subsurf
    bpy.context.view_layer.objects.active = ob
    for o in bpy.context.selected_objects:
        o.select_set(False)
    ob.select_set(True)
    for mod in list(ob.modifiers):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    for p in ob.data.polygons:
        p.use_smooth = smooth
    return ob


def frame(direction, hint):
    """Two unit vectors perpendicular to `direction`; `u` as close to `hint` as possible."""
    d = direction.normalized()
    u = (hint - d * hint.dot(d))
    if u.length < 1e-4:
        u = Vector((1, 0, 0)) - d * d.x
    u.normalize()
    return u, d.cross(u).normalized()


def loft(name, pts, radii, hint=(1, 0, 0), seg=20, caps=(True, True), power=2.0):
    """
    A tube through `pts` (three coords) with per-point elliptical radii (a along `hint`, b across).
    `power` > 2 squares the section (a super-ellipse), for shoulders and chests.
    """
    P = [bl(p) for p in pts]
    H = bl(hint)
    bm = bmesh.new()
    rings = []
    for i, p in enumerate(P):
        if i == 0:
            d = P[1] - P[0]
        elif i == len(P) - 1:
            d = P[-1] - P[-2]
        else:
            d = (P[i + 1] - P[i]).normalized() + (P[i] - P[i - 1]).normalized()
        u, v = frame(d, H)
        a, b = radii[i] if isinstance(radii[i], (tuple, list)) else (radii[i], radii[i])
        ring = []
        for k in range(seg):
            t = 2 * math.pi * k / seg
            c, s = math.cos(t), math.sin(t)
            e = 2.0 / power
            x = math.copysign(abs(c) ** e, c) * a
            y = math.copysign(abs(s) ** e, s) * b
            ring.append(bm.verts.new(p + u * x + v * y))
        rings.append(ring)
    for r0, r1 in zip(rings, rings[1:]):
        for k in range(seg):
            bm.faces.new((r0[k], r0[(k + 1) % seg], r1[(k + 1) % seg], r1[k]))
    if caps[0]:
        bm.faces.new(list(reversed(rings[0])))
    if caps[1]:
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def ellipsoid(name, c, r, seg=32, rings=20):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    bmesh.ops.scale(bm, vec=Vector((r[0], r[2], r[1])), verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    return mesh_object(name, bm)


def box(name, c, size, rot=(0, 0, 0)):
    """size and rot in three coords (rot: Euler XYZ radians, as three.js)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector((size[0], size[2], size[1])), verts=bm.verts)
    # three Euler (x, y, z) → Blender axes (x, -z, y)
    R = Matrix.Rotation(rot[1], 4, "Z") @ Matrix.Rotation(-rot[2], 4, "Y") @ Matrix.Rotation(rot[0], 4, "X")
    bmesh.ops.transform(bm, matrix=R, verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    return mesh_object(name, bm)


def beam(name, a, b, w, d, hint=(0, 0, 1)):
    """A rectangular member from a to b (three coords): w across, d along `hint`."""
    A, B = bl(a), bl(b)
    axis = (B - A)
    u, v = frame(axis, bl(hint))
    bm = bmesh.new()
    corners = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    ra = [bm.verts.new(A + u * (cx * d / 2) + v * (cy * w / 2)) for cx, cy in corners]
    rb = [bm.verts.new(B + u * (cx * d / 2) + v * (cy * w / 2)) for cx, cy in corners]
    for k in range(4):
        bm.faces.new((ra[k], ra[(k + 1) % 4], rb[(k + 1) % 4], rb[k]))
    bm.faces.new(list(reversed(ra)))
    bm.faces.new(rb)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def torus(name, c, axis, R, r, seg=32, ring_seg=12):
    bm = bmesh.new()
    verts = []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        ring = []
        for j in range(ring_seg):
            b = 2 * math.pi * j / ring_seg
            x = (R + r * math.cos(b)) * math.cos(a)
            y = (R + r * math.cos(b)) * math.sin(a)
            z = r * math.sin(b)
            ring.append(bm.verts.new((x, y, z)))
        verts.append(ring)
    for i in range(seg):
        for j in range(ring_seg):
            a0, a1 = verts[i], verts[(i + 1) % seg]
            bm.faces.new((a0[j], a1[j], a1[(j + 1) % ring_seg], a0[(j + 1) % ring_seg]))
    rot = Vector((0, 0, 1)).rotation_difference(bl(axis).normalized()).to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=rot, verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def cut(ob, cutter):
    m = ob.modifiers.new("cut", "BOOLEAN")
    m.operation = "DIFFERENCE"
    m.solver = "EXACT"
    m.object = cutter
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier=m.name)
    bpy.data.objects.remove(cutter, do_unlink=True)
    return ob


def wedge(name, y0, y1, half_top, z0, z1):
    """A V-shaped prism (point down at y0, half width half_top at y1) spanning z0..z1: the jacket's opening."""
    bm = bmesh.new()
    pts = [(0, y0 - 0.01), (half_top, y1 + 0.2), (-half_top, y1 + 0.2)]
    front = [bm.verts.new(bl((x, y, z1))) for x, y in pts]
    back = [bm.verts.new(bl((x, y, z0))) for x, y in pts]
    bm.faces.new(front)
    bm.faces.new(list(reversed(back)))
    for k in range(3):
        bm.faces.new((front[k], back[k], back[(k + 1) % 3], front[(k + 1) % 3]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return mesh_object(name, bm)


def export(path, join=True, budget=None):
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if join:
        by_mat = {}
        for o in objs:
            by_mat.setdefault(o.get("mat", "x"), []).append(o)
        for mat, group in by_mat.items():
            for o in bpy.context.selected_objects:
                o.select_set(False)
            for o in group:
                o.select_set(True)
            bpy.context.view_layer.objects.active = group[0]
            if len(group) > 1:
                bpy.ops.object.join()
            group[0].name = mat
            group[0].data.name = mat
            if budget and mat in budget:
                decimate(group[0], budget[mat])
    bpy.ops.export_scene.gltf(
        filepath=path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_normals=True,
        export_texcoords=False,
        export_draco_mesh_compression_enable=False,
        export_extras=False,
        export_cameras=False,
        export_lights=False,
    )
    print("wrote", path)


# ---------------------------------------------------------------- Vale
#
# Tailoring, not tubes. Every garment is lofted (48-segment super-elliptic rings), subdivided at level 3, given its folds
# (small ridges where cloth gathers: the crook of the elbow, the stacked cuff, the back of the knee, the break
# of the trousers on the shoe, the shirt blousing over the belt), then fused into ONE continuous mesh by a voxel
# remesh (then relaxed, and evened by a Corrective Smooth): no seams, no part floating off another. The jacket's V
# opening is cut afterwards (exact boolean),
# lapels and collars are laid on as their own cloth layers, and each mesh is decimated to a web budget.
# Chrome limbs are articulated: ball joints at the shoulder and elbow, three phalanges and two knuckles per
# finger. The head is not here: at runtime the app's own Vale head (src/vale/valeShape.ts) sits on the neck.
def vale_materials():
    MATS.clear()
    material("chrome", token("--chrome-200"), metallic=1.0, roughness=0.03, clearcoat=1.0)
    material("steel", token("--chrome-300"), metallic=1.0, roughness=0.32)
    material("screen", token("--sky-2"), roughness=0.2, emission=token("--sky-2"), strength=1.5)
    material("shirt", token("--fabric-oxford"), roughness=0.8)
    material("jacket", token("--fabric-md"), roughness=0.84)
    material("vest", token("--fabric-md"), roughness=0.8)
    material("trousers", token("--steel-800"), roughness=0.84)
    material("tie", token("--void-2"), roughness=0.45)
    material("dark", token("--void-2"), roughness=0.4, metallic=0.2)
    material("light", token("--window-1"), roughness=0.55)


DESKS = {
    "analyst": dict(w=0.97, stance=0.105, trousers="--steel-800", shirt="--window-2", jacket="--fabric-analyst", kind="fleece", tie=False),
    "associate": dict(w=0.99, stance=0.112, trousers="--fabric-vp", shirt="--fabric-oxford", jacket=None, kind="shirt", tie=True),
    "vp": dict(w=1.02, stance=0.13, trousers="--steel-800", shirt="--fabric-oxford", jacket="--fabric-vp", kind="blazer", tie=False),
    "md": dict(w=1.04, stance=0.125, trousers="--fabric-md", shirt="--fabric-oxford", jacket="--fabric-md", kind="suit", tie=True),
}

# torso rings (y, half width, half depth, z offset, squareness): hips → waist → chest → shoulders → neck.
# Editorial, 7.5 heads tall (the runtime head is 24.6 cm on a 1.85 m figure): a long, tapered V, a fitted waist,
# an open chest and shoulders that fall away in a soft curve from the collar (rounder rings up top, the
# trapezius sloping down to the arm), never a square yoke.
TORSO = [
    (0.90, 0.148, 0.099, 0.000, 2.3),
    (0.97, 0.143, 0.096, 0.002, 2.3),
    (1.05, 0.128, 0.089, 0.004, 2.15),
    (1.15, 0.142, 0.097, 0.008, 2.35),
    (1.25, 0.165, 0.106, 0.012, 2.5),
    (1.33, 0.181, 0.108, 0.010, 2.6),
    (1.395, 0.186, 0.100, 0.004, 2.5),
    (1.44, 0.155, 0.086, -0.002, 2.2),
    (1.48, 0.098, 0.067, -0.004, 2.0),
    (1.51, 0.056, 0.053, 0.000, 2.0),
]
SHOULDER_Y = 1.385


def torso_shell(name, w, grow, y0, y1, seg=48):
    """The torso, or a garment over it (`grow` metres outward), between heights y0 and y1."""
    rings = [r for r in TORSO if y0 - 1e-6 <= r[0] <= y1 + 1e-6]
    if rings[0][0] > y0 + 1e-6:
        rings.insert(0, (y0, *ring_at(y0)[1:]))
    if rings[-1][0] < y1 - 1e-6:
        rings.append((y1, *ring_at(y1)[1:]))
    pts = [(0, r[0], r[3]) for r in rings]
    radii = [(r[1] * w + grow, r[2] + grow) for r in rings]
    power = sum(r[4] for r in rings) / len(rings)
    return loft(name, pts, radii, hint=(1, 0, 0), seg=seg, power=power)


def ring_at(y):
    for a, b in zip(TORSO, TORSO[1:]):
        if a[0] <= y <= b[0]:
            k = (y - a[0]) / (b[0] - a[0])
            return tuple(a[i] + (b[i] - a[i]) * k for i in range(5))
    return TORSO[0] if y < TORSO[0][0] else TORSO[-1]


def front_z(y, grow=0.0):
    r = ring_at(y)
    return r[2] + r[3] + grow


def back_z(y, grow=0.0):
    r = ring_at(y)
    return -r[2] + r[3] - grow


def lerp(a, b, k):
    return tuple(a[i] + (b[i] - a[i]) * k for i in range(3))


def V3(p):
    return Vector(p)


def oriented_ellipsoid(name, c, u, v, n, r, seg=16, rings=10):
    """An ellipsoid with radii r along the (three) axes u, v, n: a fold ridge, a knuckle, a pad."""
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=1.0)
    U, Vv, Nn = bl(u).normalized(), bl(v).normalized(), bl(n).normalized()
    M = Matrix((U * r[0], Vv * r[1], Nn * r[2])).transposed().to_4x4()
    bmesh.ops.transform(bm, matrix=M, verts=bm.verts)
    bmesh.ops.translate(bm, vec=bl(c), verts=bm.verts)
    return mesh_object(name, bm)


def capsule(name, a, b, r0, r1, seg=14):
    """A limb segment a → b with rounded ends (radius r0 → r1)."""
    A, B = V3(a), V3(b)
    d = (B - A).normalized()
    pts = [A - d * r0 * 0.7, A - d * r0 * 0.25, A, lerp(A, B, 0.5), B, B + d * r1 * 0.25, B + d * r1 * 0.7]
    radii = [r0 * 0.35, r0 * 0.85, r0, (r0 + r1) / 2, r1, r1 * 0.85, r1 * 0.35]
    return loft(name, [tuple(p) for p in pts], radii, seg=seg)


def fuse(name, objs, mat, voxel=0.004, faces=9000, smooth=2):
    """Join closed parts, voxel-remesh them into one continuous surface, relax it, decimate it, shade smooth."""
    for o in bpy.context.selected_objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = objs[0]
    ob.name = name
    m = ob.modifiers.new("remesh", "REMESH")
    m.mode = "VOXEL"
    m.voxel_size = voxel
    m.adaptivity = 0.0
    m.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=m.name)
    if smooth:
        s = ob.modifiers.new("relax", "SMOOTH")
        s.factor = 0.5
        s.iterations = smooth
        bpy.ops.object.modifier_apply(modifier=s.name)
        # Corrective Smooth: evens the voxel grid's stair-steps along the folds without shrinking the garment
        c = ob.modifiers.new("even", "CORRECTIVE_SMOOTH")
        c.smooth_type = "LENGTH_WEIGHTED"
        c.use_only_smooth = True
        c.factor = 0.5
        c.iterations = 4
        bpy.ops.object.modifier_apply(modifier=c.name)
    decimate(ob, faces)
    link(ob, mat)
    return ob


def decimate(ob, faces):
    n = len(ob.data.polygons)
    if n > faces:
        d = ob.modifiers.new("budget", "DECIMATE")
        d.ratio = faces / n
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.modifier_apply(modifier=d.name)
    for p in ob.data.polygons:
        p.use_smooth = True
    return ob


def sub3(ob):
    """Subdivision Surface level 3, applied (the cage → the smooth garment surface)."""
    return finish(ob, subsurf=3)


def folds_ring(prefix, center, axis, R, count, size, phase=0.0, keep=None):
    """`count` small ridges around a ring (centre, axis, radius R): cuffs stacking, a shirt blousing over a belt."""
    ax = V3(axis).normalized()
    u, v = frame_three(ax)
    out = []
    for k in range(count):
        a = phase + 2 * math.pi * k / count
        radial = u * math.cos(a) + v * math.sin(a)
        if keep and not keep(radial):
            continue
        c = V3(center) + radial * R
        tangent = ax.cross(radial)
        out.append(oriented_ellipsoid(f"{prefix}{k}", tuple(c), tuple(tangent), tuple(ax), tuple(radial), size))
    return out


def frame_three(d):
    """Two unit vectors perpendicular to d, in three coords."""
    hint = Vector((0, 1, 0)) if abs(d.y) < 0.9 else Vector((1, 0, 0))
    u = (hint - d * hint.dot(d)).normalized()
    return u, d.cross(u).normalized()


def crook_folds(prefix, S, E, W, r, count=3):
    """Ridges in the crook of a bent joint (elbow, knee): on the inner side, across the limb."""
    S, E, W = V3(S), V3(E), V3(W)
    a, b = (S - E).normalized(), (W - E).normalized()
    inner = a + b
    if inner.length < 0.15:  # a straight limb still gathers a little cloth at the back
        inner = Vector((0, 0, -1)) - a * a.z
    inner.normalize()
    axis = (b - a).normalized()
    out = []
    for k in range(count):
        o = (k - (count - 1) / 2) * 0.024
        c = E + inner * r * 0.92 + axis * o
        across = axis.cross(inner).normalized()
        out.append(oriented_ellipsoid(f"{prefix}{k}", tuple(c), tuple(across), tuple(axis), tuple(inner), (r * 0.62 - abs(o) * 0.6, 0.006, 0.007)))
    return out


# ---- arms and hands
def arm_pose(desk, pose, w):
    """Per arm (L = +x, the figure's left; R = −x): shoulder S, elbow E, wrist W, the hand's direction d (wrist →
    fingers), its palm normal n, the thumb's side, and the fingers' curl (rad per joint)."""
    sx = 0.19 * w
    S = {"L": (sx, SHOULDER_Y, -0.012), "R": (-sx, SHOULDER_Y, -0.012)}
    out = {}
    for key, s in (("L", 1), ("R", -1)):
        if pose == "rooftop":
            # hands joined at the small of the back: the left hand's back against it, the right holding its wrist
            if key == "L":
                E, W = (s * (sx + 0.055), 1.13, -0.105), (0.05, 0.985, -0.19)
                out[key] = dict(S=S[key], E=E, W=W, d=(-1, -0.25, -0.15), n=(0, 0.1, -1), thumb=(0, 1, 0), curl=0.45)
            else:
                E, W = (s * (sx + 0.055), 1.13, -0.105), (-0.045, 0.975, -0.2)
                out[key] = dict(S=S[key], E=E, W=W, d=(1, -0.15, -0.2), n=(0, 0.1, 1), thumb=(0, 1, 0), curl=0.95)
        elif pose == "penthouse":
            # sovereign: feet apart, hands loosely clasped in front at the jacket's last button
            if key == "L":
                E, W = (s * (sx + 0.04), 1.115, 0.0), (0.06, 0.965, front_z(0.97, 0.06))
                out[key] = dict(S=S[key], E=E, W=W, d=(-1, -0.35, 0.1), n=(0, 0.15, -1), thumb=(0, 1, 0), curl=0.4)
            else:
                E, W = (s * (sx + 0.04), 1.115, 0.0), (-0.06, 0.955, front_z(0.96, 0.085))
                out[key] = dict(S=S[key], E=E, W=W, d=(1, -0.3, 0.05), n=(0, 0.1, -1), thumb=(0, 1, 0), curl=0.75)
        elif desk == "analyst":
            # the tablet, held in both hands at the chest, tilted toward the visor
            E, W = (s * (sx + 0.025), 1.12, -0.005), (s * 0.15, 1.075, 0.235)
            out[key] = dict(S=S[key], E=E, W=W, d=(-s * 0.2, 0.05, 1), n=(-s, 0.45, 0), thumb=(0, 1, 0), curl=0.55)
        elif desk == "vp":
            # assured: both hands in the trouser pockets, elbows easy
            E, W = (s * (sx + 0.075), 1.105, -0.055), (s * 0.135, 0.93, 0.055)
            out[key] = dict(S=S[key], E=E, W=W, d=(0, -1, 0.2), n=(-s, 0, 0), thumb=(0, 0, 1), curl=0.3, hidden=True)
        else:
            # relaxed and charismatic: the elbow a touch back and out, a ~28° bend, the forearm carried forward
            fwd = 0.085 if desk == "associate" else 0.07
            E, W = (s * (sx + 0.03), 1.105, -0.035), (s * (sx + 0.012), 0.87, fwd)
            out[key] = dict(S=S[key], E=E, W=W, d=(s * 0.06, -1, 0.28), n=(-s, 0, 0.25), thumb=(0, 0, 1), curl=0.42)
    return out


def chrome_arm(key, a):
    """Upper arm, elbow ball, forearm, wrist: articulated chrome, each part its own smooth solid. (No shoulder ball:
    a sleeve always covers the shoulder, and a ball there poked through the slimmer jackets.)"""
    S, E, W = V3(a["S"]), V3(a["E"]), V3(a["W"])
    parts = [
        # starts 4 cm down the arm: a capsule's rounded end at the shoulder point poked out of the sleeve head
        finish(capsule(f"upper{key}", tuple(S + (E - S).normalized() * 0.04), tuple(E), 0.043, 0.04, seg=16), subsurf=2),
        finish(capsule(f"fore{key}", tuple(E), tuple(W), 0.039, 0.03, seg=16), subsurf=2),
        finish(ellipsoid(f"elbow{key}", tuple(E), (0.043, 0.043, 0.043), seg=20, rings=12), subsurf=1),
        finish(ellipsoid(f"wrist{key}", tuple(W), (0.029, 0.029, 0.029), seg=16, rings=10), subsurf=1),
    ]
    for p in parts:
        link(p, "chrome")
    return parts


def chrome_hand(key, a):
    """Palm, four fingers of three phalanges with knuckle balls, a two-joint thumb: an articulated chrome hand."""
    W = V3(a["W"])
    d = V3(a["d"]).normalized()
    n = V3(a["n"])
    n = (n - d * n.dot(d)).normalized()          # palm normal ⟂ d
    lat = d.cross(n).normalized()
    side = 1.0 if lat.dot(V3(a["thumb"])) >= 0 else -1.0
    lat *= side                                   # +lat: the thumb's side
    curl = a["curl"]
    base = W + d * 0.012
    knuckles = base + d * 0.088
    palm = loft(f"palm{key}", [tuple(base - d * 0.006), tuple(base + d * 0.03), tuple(base + d * 0.07), tuple(knuckles)],
                [(0.03, 0.013), (0.038, 0.0145), (0.042, 0.0135), (0.04, 0.012)], hint=tuple(lat), seg=16, power=2.6)
    parts = [finish(palm, subsurf=2)]

    def bend(vec, ang):
        q = Matrix.Rotation(-ang, 3, lat)          # curls toward the palm (−n side of d)
        return (q @ vec).normalized()

    for i, (o, ln, r) in enumerate(((0.029, 0.078, 0.0098), (0.0098, 0.086, 0.0102), (-0.0098, 0.081, 0.0098), (-0.028, 0.064, 0.0088))):
        p = knuckles + lat * o - n * 0.002
        dirv = d.copy()
        for j, frac in enumerate((0.45, 0.32, 0.23)):
            dirv = bend(dirv, curl * (0.7 if j == 0 else 1.0))
            q = p + dirv * ln * frac
            rr = r * (1.0 - 0.12 * j)
            parts.append(finish(capsule(f"ph{key}{i}{j}", tuple(p), tuple(q), rr, rr * 0.92, seg=10), subsurf=1))
            parts.append(finish(ellipsoid(f"kn{key}{i}{j}", tuple(p), (rr * 1.08,) * 3, seg=12, rings=8), subsurf=0))
            p = q
    t0 = base + d * 0.022 + lat * 0.03 + n * 0.006
    tdir = (d * 0.55 + lat * 0.55 + n * 0.45).normalized()
    p = t0
    for j, ln in enumerate((0.04, 0.032)):
        tdir = bend(tdir, curl * 0.6)
        q = p + tdir * ln
        parts.append(finish(capsule(f"th{key}{j}", tuple(p), tuple(q), 0.0118 - j * 0.0012, 0.0104 - j * 0.001, seg=10), subsurf=1))
        parts.append(finish(ellipsoid(f"tk{key}{j}", tuple(p), (0.0125,) * 3, seg=12, rings=8), subsurf=0))
        p = q
    for o in parts:
        link(o, "chrome")
    return parts


def sleeve_path(a, end_k):
    """Shoulder → elbow → `end_k` of the forearm, rounded at the elbow so the rings never pinch."""
    S, E, W = V3(a["S"]), V3(a["E"]), V3(a["W"])
    out = (E - (S + W) / 2)
    bulge = out.normalized() * 0.008 if out.length > 1e-4 else Vector()
    return [tuple(S + (E - S) * k) for k in (0.0, 0.35, 0.72)] + [tuple(E + bulge)] + [tuple(E + (W - E) * k) for k in (0.3, end_k * 0.7, end_k)]


def build_vale(desk, pose):
    reset()
    vale_materials()
    D = DESKS[desk]
    w, stance = D["w"], D["stance"]
    bpy.data.materials["shirt"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(D["shirt"])
    bpy.data.materials["trousers"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(D["trousers"])
    if D["jacket"]:
        bpy.data.materials["jacket"].node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = token(D["jacket"])
    if pose == "penthouse":
        stance += 0.03  # the summit's stance: feet a touch wider

    # ---- articulated chrome neck (the head is mounted on it at runtime)
    link(sub3(loft("neck", [(0, 1.46, 0.0), (0, 1.56, 0.007), (0, 1.66, 0.012)], [0.043, 0.04, 0.037], seg=24)), "chrome")
    for k, y in enumerate((1.556, 1.595)):
        link(finish(torus(f"neckring{k}", (0, y, 0.007), (0, 1, 0.08), 0.0405, 0.0038, seg=32, ring_seg=8), subsurf=1), "chrome")

    # ---- trousers: one continuous garment (seat, two tailored legs, front creases, folds, the break on the shoe)
    tparts = [sub3(torso_shell("hips", w, 0.01, 0.84, 1.08))]
    for side in (1, -1):
        hip = (side * 0.082 * w, 0.96, 0.0)
        knee = (side * (0.07 + stance * 0.5), 0.5, 0.014)
        hem = (side * stance, 0.075, 0.0)
        tparts.append(sub3(loft(f"leg{side}", [hip, lerp(hip, knee, 0.45), knee, lerp(knee, hem, 0.5), hem],
                                [0.092 * w, 0.082 * w, 0.067, 0.064, 0.063], hint=(1, 0, 0), seg=48, power=2.15)))
        # the front crease: a fine ridge from the waistband pleat to the hem
        # (it stops above the shoe: a ridge centred on the hem reached 9 cm down, through the floor)
        for k in range(6):
            p = lerp(lerp(hip, knee, 0.15), hem, k / 5 * 0.8)
            r = 0.09 - (0.09 - 0.064) * min(1, (0.96 * 0.85 - p[1]) / 0.75) if p[1] < 0.85 else 0.088
            tparts.append(oriented_ellipsoid(f"crease{side}{k}", (p[0], p[1], p[2] + r * 0.93), (1, 0, 0), (0, 1, 0), (0, 0, 1), (0.004, 0.09, 0.006)))
        # the back of the knee and the break over the shoe
        tparts += crook_folds(f"kneef{side}", lerp(hip, knee, 0.5), knee, lerp(knee, hem, 0.5), 0.068, count=2)
        tparts.append(oriented_ellipsoid(f"brk{side}", (hem[0], 0.12, hem[2] + 0.05), (1, 0, 0), (0, 1, 0.3), (0, -0.3, 1), (0.04, 0.012, 0.012)))
    fuse("trousers", tparts, "trousers", voxel=0.0042, faces=9000)
    # a fine belt over the waistband (shirt-only desks show it; under a jacket it is barely seen)
    link(finish(torso_shell("belt", w, 0.0135, 1.035, 1.07), subsurf=1), "dark")
    link(finish(box("buckle", (0, 1.052, front_z(1.052, 0.016)), (0.046, 0.032, 0.008)), subsurf=0, bevel=0.003), "steel")

    # ---- shoes: oxfords with a flat sole and a toe cap
    for side in (1, -1):
        x = side * stance
        shoe = loft(f"shoe{side}", [(x, 0.06, -0.07), (x, 0.064, -0.01), (x * 1.01, 0.058, 0.07), (x * 1.03, 0.045, 0.15), (x * 1.04, 0.032, 0.2)],
                    [(0.041, 0.05), (0.047, 0.05), (0.047, 0.042), (0.041, 0.03), (0.026, 0.02)], hint=(1, 0, 0), seg=22, power=2.5)
        shoe = sub3(shoe)
        for v in shoe.data.vertices:  # the sole: flat on the ground
            if v.co.z < 0.004:
                v.co.z = 0.004 + (v.co.z - 0.004) * 0.08
        link(decimate(shoe, 1600), "dark")
        link(finish(loft(f"sole{side}", [(x, 0.006, -0.08), (x * 1.04, 0.006, 0.205)], [(0.043, 0.006), (0.03, 0.006)], hint=(1, 0, 0), seg=18, power=3.0), subsurf=2), "dark")

    # ---- arms, hands
    arms = arm_pose(desk, pose, w)
    for key in ("L", "R"):
        chrome_arm(key, arms[key])
        if not arms[key].get("hidden"):
            chrome_hand(key, arms[key])

    # ---- the shirt: tucked in (it starts inside the trousers), sleeves per desk, collar
    sparts = [sub3(torso_shell("shirt_torso", w, 0.0, 1.0, 1.515))]
    rolled = D["kind"] == "shirt"
    for key in ("L", "R"):
        a = arms[key]
        if rolled:
            # sleeve rolled above the elbow: a short sleeve, then a thick soft roll
            S, E = V3(a["S"]), V3(a["E"])
            end = S + (E - S) * 0.78
            sparts.append(sub3(loft(f"sleeve{key}", [tuple(S), tuple(S + (E - S) * 0.4), tuple(end)], [0.062, 0.06, 0.056], seg=48)))
            sparts.append(sub3(torus(f"roll{key}", tuple(end + (E - S).normalized() * 0.008), tuple(E - S), 0.056, 0.016, seg=28, ring_seg=10)))
            sparts += folds_ring(f"rollf{key}", tuple(end + (E - S).normalized() * 0.008), tuple(E - S), 0.07, 6, (0.016, 0.006, 0.005))
            sparts.append(finish(ellipsoid(f"shoulder{key}", (a["S"][0] * 0.95, SHOULDER_Y + 0.004, -0.012), (0.064, 0.05, 0.066), seg=22, rings=14), subsurf=2))
            if key == "L":
                # the brushed-steel watch on the left wrist: a case, a crystal, a bracelet
                Wv, Ev = V3(a["W"]), V3(a["E"])
                at = Wv + (Ev - Wv).normalized() * 0.035
                link(finish(torus("watchband", tuple(at), tuple(Wv - Ev), 0.034, 0.0065, seg=28, ring_seg=8), subsurf=1), "steel")
                out = Vector((1, 0, 0.35)).normalized()
                link(finish(loft("watchcase", [tuple(at + out * 0.03), tuple(at + out * 0.042)], [0.016, 0.016], seg=24), subsurf=0, bevel=0.002), "steel")
                link(finish(loft("watchface", [tuple(at + out * 0.042), tuple(at + out * 0.0435)], [0.013, 0.013], seg=24), subsurf=0), "dark")
        elif D["kind"] in ("fleece",):
            # long shirt sleeves with buttoned cuffs (under the sleeveless fleece)
            path = sleeve_path(a, 0.9)
            sparts.append(sub3(loft(f"sleeve{key}", path, [0.06, 0.058, 0.055, 0.052, 0.048, 0.045, 0.043], seg=48)))
            sparts += crook_folds(f"elf{key}", a["S"], a["E"], a["W"], 0.052, count=3)
            sparts.append(finish(ellipsoid(f"shoulder{key}", (a["S"][0] * 0.95, SHOULDER_Y + 0.004, -0.012), (0.064, 0.05, 0.066), seg=22, rings=14), subsurf=2))
            cuff_c = lerp(a["E"], a["W"], 0.9)
            sparts.append(sub3(loft(f"cuff{key}", [lerp(a["E"], a["W"], 0.84), lerp(a["E"], a["W"], 0.97)], [0.046, 0.045], seg=20)))
            sparts += folds_ring(f"cufff{key}", lerp(a["E"], a["W"], 0.8), tuple(V3(a["W"]) - V3(a["E"])), 0.049, 5, (0.014, 0.005, 0.005))
    if rolled:
        # the shirt blousing softly over the belt
        sparts += folds_ring("blouse", (0, 1.088, 0.004), (0, 1, 0), 0.142 * w, 14, (0.026, 0.012, 0.007), phase=0.2)
    shirt = fuse("shirt", sparts, "shirt", voxel=0.0038, faces=9500)
    if desk == "vp":
        # the open collar: the top buttons undone, chrome under it
        link(finish(ellipsoid("chest", (0, 1.43, 0.01), (0.07, 0.07, 0.07), seg=20, rings=12), subsurf=1), "chrome")
        cut(shirt, wedge("open", 1.4, 1.53, 0.045, 0.0, 0.3))
    # collar: a stand around the neck and two crisp points (Solidify gives the cloth its thickness)
    band = loft("collarband", [(0, 1.485, -0.004), (0, 1.54, -0.003)], [(0.066, 0.062), (0.062, 0.058)], seg=28, caps=(False, False))
    sol = band.modifiers.new("thick", "SOLIDIFY")
    sol.thickness = 0.004
    link(finish(band, subsurf=2), "shirt")
    open_collar = not D["tie"]
    for side in (1, -1):
        spread = 0.62 if open_collar else 0.32
        link(finish(box(f"collarpt{side}", (side * 0.037, 1.497, front_z(1.497) + 0.006), (0.058, 0.05, 0.005), rot=(-0.6, 0, side * spread)), subsurf=1, bevel=0.002), "shirt")
    if D["tie"]:
        link(finish(loft("knot", [(0, 1.505, front_z(1.5) + 0.012), (0, 1.47, front_z(1.47) + 0.014)], [(0.018, 0.011), (0.012, 0.009)], seg=16, power=2.4), subsurf=2), "tie")
        pts = [(0, 1.468, front_z(1.468) + 0.008), (0, 1.36, front_z(1.36) + 0.007), (0, 1.22, front_z(1.22) + 0.007), (0, 1.1, front_z(1.1) + 0.006), (0, 1.075, front_z(1.075) + 0.006)]
        link(finish(loft("tie", pts, [(0.016, 0.003), (0.024, 0.003), (0.032, 0.003), (0.034, 0.003), (0.004, 0.003)], hint=(1, 0, 0), seg=12, power=3.2), subsurf=2), "tie")

    # ---- the outer layer
    if D["kind"] == "fleece":
        # sleeveless zipped polar fleece: a stand-up collar fused to the body, a zip, the badge on its lanyard
        vparts = [sub3(torso_shell("fleece", w, 0.022, 0.93, 1.495))]
        vparts.append(sub3(loft("fleececollar", [(0, 1.46, -0.002), (0, 1.56, -0.002)], [(0.088, 0.08), (0.08, 0.073)], seg=26)))
        vparts.append(oriented_ellipsoid("fleecehem", (0, 0.94, 0.003), (1, 0, 0), (0, 0, 1), (0, 1, 0), (0.152 * w + 0.024, 0.102 + 0.024, 0.012)))
        fleece = fuse("fleece", vparts, "jacket", voxel=0.004, faces=7500)
        cut(fleece, box("neckhole", (0, 1.56, 0.0), (0.1, 0.25, 0.09)))
        link(finish(box("zip", (0, 1.24, front_z(1.24, 0.022) + 0.002), (0.006, 0.6, 0.004)), subsurf=0), "steel")
        link(finish(box("zippull", (0.008, 1.5, front_z(1.47, 0.03) + 0.004), (0.012, 0.026, 0.004)), subsurf=0, bevel=0.002), "steel")
        bz = front_z(1.26, 0.024) + 0.004
        link(finish(box("badge", (0.07, 1.25, bz + 0.002), (0.058, 0.084, 0.005), rot=(-0.05, 0, 0.04)), subsurf=0, bevel=0.003), "light")
        link(finish(box("badgeclip", (0.07, 1.296, bz + 0.004), (0.016, 0.012, 0.006)), subsurf=0, bevel=0.002), "steel")
        for side in (1, -1):
            pts = [(side * 0.06, 1.54, 0.03), (side * 0.064, 1.46, front_z(1.46, 0.026)), (0.07 + side * 0.018, 1.36, front_z(1.36, 0.028)), (0.07 + side * 0.004, 1.3, bz + 0.003)]
            link(finish(loft(f"lanyard{side}", pts, [0.0035] * 4, seg=8), subsurf=1), "dark")
        # the tablet between the hands, its screen tilted up toward the visor
        a = 0.55
        c = (0.0, 1.085, 0.315)
        link(finish(box("tablet", c, (0.25, 0.012, 0.175), rot=(-a, 0, 0)), subsurf=0, bevel=0.005), "dark")
        n = Vector((0, math.cos(-a), math.sin(-a)))
        link(finish(box("tabletscreen", tuple(V3(c) + n * 0.0065), (0.232, 0.001, 0.158), rot=(-a, 0, 0)), subsurf=0), "screen")

    if D["kind"] in ("blazer", "suit"):
        hem = 0.79 if desk == "md" else 0.8
        top = 1.5
        jparts = [sub3(torso_shell("coat", w, 0.026, hem, top))]
        for key in ("L", "R"):
            a = arms[key]
            path = sleeve_path(a, 0.86)
            jparts.append(sub3(loft(f"sleeve{key}", path, [0.072, 0.07, 0.066, 0.063, 0.06, 0.058, 0.056], seg=48)))
            # a natural shoulder: a light pad inside the cloth, following the slope from the collar to the sleeve head
            jparts.append(finish(oriented_ellipsoid(f"pad{key}", (a["S"][0] * 0.84, SHOULDER_Y - 0.002, -0.012), (1, -0.42, 0), (0, 0, 1), (0.42, 1, 0), (0.066, 0.06, 0.015)), subsurf=1))
            jparts += crook_folds(f"elbow{key}", a["S"], a["E"], a["W"], 0.066, count=3)
            jparts += folds_ring(f"cuffstack{key}", lerp(a["E"], a["W"], 0.74), tuple(V3(a["W"]) - V3(a["E"])), 0.062, 6, (0.018, 0.006, 0.006))
        # the coat's back: two soft drag folds at the waist
        for s in (1, -1):
            jparts.append(oriented_ellipsoid(f"drag{s}", (s * 0.09 * w, 1.06, back_z(1.06, 0.03)), (0.3 * s, 1, 0), (1, -0.3 * s, 0), (0, 0, -1), (0.006, 0.07, 0.006)))
        jparts.append(sub3(loft("coatcollar", [(0, 1.44, -0.012), (0, 1.535, -0.02)], [(0.094, 0.082), (0.083, 0.071)], seg=26)))
        coat = fuse("jacket", jparts, "jacket", voxel=0.004, faces=12000)
        vbottom = 1.035 if desk == "md" else 1.06
        vtop = 0.075
        cut(coat, wedge("v", vbottom, top, vtop, 0.0, 0.3))
        cut(coat, box("neckhole", (0, 1.56, -0.01), (0.12, 0.22, 0.11)))
        # lapels: folded cloth along each side of the V, widest at the notch, then the collar behind the neck
        for side in (1, -1):
            y_a, y_b = vbottom + 0.015, 1.44
            pts, widths = [], []
            for k in (0.0, 0.25, 0.5, 0.75, 1.0):
                y = y_a + (y_b - y_a) * k
                x = side * (0.012 + (vtop + 0.004 - 0.012) * (y - vbottom) / (top - vbottom))
                wd = 0.012 + 0.05 * k ** 0.8
                pts.append((x + side * wd * 0.85, y, front_z(y, 0.03)))
                widths.append((wd, 0.0035))
            lap = loft(f"lapel{side}", pts, widths, hint=(side, 0, 0.0), seg=12, power=3.2)
            link(finish(lap, subsurf=2), "jacket")
            # the notch: a small step where the lapel meets the collar
            link(finish(box(f"notch{side}", (side * 0.1, 1.455, front_z(1.455, 0.028)), (0.05, 0.022, 0.006), rot=(-0.2, 0, side * 0.5)), subsurf=1, bevel=0.002), "jacket")
            # the breast welt and the flap pockets
            if side == -1 or desk == "vp":
                pass
        for s in (1, -1):
            link(finish(box(f"flap{s}", (s * 0.085 * w, 0.93, front_z(0.93, 0.028)), (0.095, 0.035, 0.006), rot=(-0.05, s * 0.45, 0)), subsurf=1, bevel=0.002), "jacket")
        link(finish(box("welt", (0.11 * w, 1.315, front_z(1.315, 0.029)), (0.085, 0.012, 0.005), rot=(-0.1, 0, 0.05)), subsurf=1, bevel=0.0015), "jacket")
        for k, y in enumerate([vbottom - 0.012] + ([vbottom - 0.11] if desk == "vp" else [])):
            link(finish(loft(f"button{k}", [(0, y, front_z(y, 0.026)), (0, y, front_z(y, 0.026) + 0.006)], [0.0095, 0.0095], seg=16), subsurf=0, bevel=0.002), "dark")
        if desk == "md":
            pz = front_z(1.33, 0.03)
            # the white pocket square, two crisp points above the welt
            link(finish(box("pocketsquare", (0.11 * w, 1.335, pz + 0.001), (0.05, 0.024, 0.005), rot=(-0.1, 0, 0.05)), subsurf=0, bevel=0.002), "light")
            for k, o in enumerate((-0.012, 0.01)):
                link(finish(box(f"sqpt{k}", (0.11 * w + o, 1.35, pz + 0.002), (0.016, 0.022, 0.004), rot=(-0.1, 0, 0.6 * (1 if o > 0 else -1))), subsurf=0, bevel=0.0015), "light")
    if D["kind"] == "suit":
        # the buttoned waistcoat (three-piece), seen in the jacket's V
        waist = sub3(torso_shell("waistcoat", w, 0.015, 0.95, 1.46))
        vest = fuse("vest", [waist], "vest", voxel=0.004, faces=5000)
        cut(vest, wedge("vv", 1.27, 1.48, 0.052, 0.0, 0.3))
        cut(vest, box("neckhole2", (0, 1.56, -0.01), (0.12, 0.22, 0.11)))
        for k, y in enumerate((1.245, 1.19, 1.135, 1.08)):
            link(finish(loft(f"vbutton{k}", [(0, y, front_z(y, 0.015)), (0, y, front_z(y, 0.015) + 0.004)], [0.0062, 0.0062], seg=12), subsurf=0), "dark")

    # standing exactly on y = 0: the lowest vertex of the figure (a sole) sets the floor (scripts/check-grounding.mjs)
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    floor = min((o.matrix_world @ v.co).z for o in meshes for v in o.data.vertices)
    for o in meshes:
        o.location.z -= floor
    name = f"vale-{desk}" if desk != "md" else f"vale-md-{pose}"
    # web budget per material (faces), the silhouette kept: chrome holds two articulated hands, so it gets most
    export(os.path.join(OUT, name + ".glb"), budget={"chrome": 11000, "jacket": 8000, "shirt": 5000, "vest": 3500, "trousers": 4500})


# ---------------------------------------------------------------- tower exoskeleton + crown blades
VOLUMES = [(0, 200, 50, 150), (200, 400, 48, 300), (400, 570, 46, 450)]
CROWN = dict(y0=570, y1=600, size=46, portal=8)


def build_tower():
    reset()
    MATS.clear()
    material("exo", token("--steel-800"), metallic=0.85, roughness=0.32)
    material("platinum", token("--chrome-200"), metallic=1.0, roughness=0.12)
    vista = [(f - 6, f + 12) for _y0, _y1, _s, f in VOLUMES]  # south: open bands at each trading floor

    def clear_of_vista(y):
        return all(not (a <= y <= b) for a, b in vista)

    for y0, y1, size, floor in VOLUMES:
        half = size / 2 + 0.55
        ystart = max(y0, 12)
        # corner mega-columns
        for cx in (-1, 1):
            for cz in (-1, 1):
                link(finish(beam(f"col{y0}{cx}{cz}", (cx * half, ystart, cz * half), (cx * half, y1, cz * half), 1.4, 1.4), subsurf=0, bevel=0.08), "exo")
        # belt trusses at each setback
        for face in range(4):
            ang = face * math.pi / 2
            ca, sa = math.cos(ang), math.sin(ang)

            def P(a, y):
                return (a * ca + half * sa, y, -a * sa + half * ca)

            link(finish(beam(f"belt{y0}{face}", P(-half, y1 - 1.2), P(half, y1 - 1.2), 2.4, 0.9, hint=(sa, 0, ca)), subsurf=0, bevel=0.06), "exo")
            # diagonals: X-bracing per 25 m module; the south face (face 0) skips modules that cross a floor's view
            module = 25.0
            y = ystart
            while y + 4 < y1 - 2.4:
                ya, yb = y, min(y + module, y1 - 2.4)
                if face != 0 or (clear_of_vista(ya) and clear_of_vista(yb) and clear_of_vista((ya + yb) / 2)):
                    for s in (-1, 1):
                        link(finish(beam(f"d{y0}{face}{int(y)}{s}", P(-half * s, ya), P(0, (ya + yb) / 2), 0.9, 0.7, hint=(sa, 0, ca)), subsurf=0), "exo")
                        link(finish(beam(f"e{y0}{face}{int(y)}{s}", P(0, (ya + yb) / 2), P(half * s, yb), 0.9, 0.7, hint=(sa, 0, ca)), subsurf=0), "exo")
                y += module
    # crown: platinum blades every 2 m (none across the south portal), and a top ring
    half = CROWN["size"] / 2
    h = CROWN["y1"] - CROWN["y0"]
    a = -half + 1
    while a < half:
        for face in range(4):
            if face == 0 and abs(a) < CROWN["portal"]:
                continue
            ang = face * math.pi / 2
            ca, sa = math.cos(ang), math.sin(ang)
            c = (a * ca + (half + 0.4) * sa, CROWN["y0"] + h / 2, -a * sa + (half + 0.4) * ca)
            blade = box(f"blade{face}{a}", c, (0.3, h, 0.8), rot=(0, ang, 0))
            link(finish(blade, subsurf=0, bevel=0.05), "platinum")
        a += 2
    for face in range(4):
        ang = face * math.pi / 2
        c = ((half + 0.4) * math.sin(ang), CROWN["y1"] - 0.2, (half + 0.4) * math.cos(ang))
        link(finish(box(f"ring{face}", c, (CROWN["size"] + 1.6, 0.4, 0.8), rot=(0, ang, 0)), subsurf=0, bevel=0.05), "platinum")
    export(os.path.join(OUT, "vantaris-tower.glb"))


# ---------------------------------------------------------------- panoramic cabin
def build_cabin():
    reset()
    MATS.clear()
    material("glass", token("--window-1"), roughness=0.02, metallic=0.1)
    material("chrome", token("--chrome-300"), metallic=1.0, roughness=0.22)
    material("ceiling", token("--window-1"), emission=token("--window-1"), strength=1.0)
    material("panel", token("--void-2"), metallic=0.3, roughness=0.15, clearcoat=1.0)
    material("floor", token("--void-2"), metallic=0.3, roughness=0.1)
    material("led", token("--window-1"), emission=token("--window-1"), strength=3.0)
    W, H, D = 3.0, 3.2, 3.0
    # glass: front and both sides (thin slabs), rounded front corners
    link(finish(box("gF", (0, H / 2, D / 2), (W - 0.12, H - 0.2, 0.02)), subsurf=0), "glass")
    for s in (-1, 1):
        link(finish(box(f"gS{s}", (s * W / 2, H / 2, 0), (0.02, H - 0.2, D - 0.12)), subsurf=0), "glass")
    # brushed posts, sills and a handrail
    for x in (-W / 2, W / 2):
        for z in (-D / 2, D / 2):
            link(finish(box(f"post{x}{z}", (x, H / 2, z), (0.06, H, 0.06)), subsurf=0, bevel=0.012), "chrome")
    link(finish(box("roof", (0, H - 0.05, 0), (W + 0.08, 0.1, D + 0.08)), subsurf=0, bevel=0.02), "chrome")
    link(finish(box("sill", (0, 0.06, 0), (W + 0.08, 0.12, D + 0.08)), subsurf=0, bevel=0.02), "chrome")
    link(finish(box("deck", (0, 0.125, 0), (W - 0.04, 0.01, D - 0.04)), subsurf=0), "floor")
    link(finish(loft("rail", [(-W / 2 + 0.1, 1.0, D / 2 - 0.1), (W / 2 - 0.1, 1.0, D / 2 - 0.1)], [0.02, 0.02], seg=12), subsurf=0), "chrome")
    for s in (-1, 1):
        link(finish(loft(f"railS{s}", [(s * (W / 2 - 0.1), 1.0, D / 2 - 0.1), (s * (W / 2 - 0.1), 1.0, -D / 2 + 0.3)], [0.02, 0.02], seg=12), subsurf=0), "chrome")
    # light ceiling: a lit panel inside a recessed frame
    link(finish(box("ceil", (0, H - 0.11, 0), (W - 0.4, 0.02, D - 0.4)), subsurf=0), "ceiling")
    # cold-white LED band around the ceiling, and thin brushed mullions halving each glass side
    for z in (-D / 2 + 0.12, D / 2 - 0.12):
        link(finish(box(f"ledX{z}", (0, H - 0.13, z), (W - 0.2, 0.025, 0.03)), subsurf=0), "led")
    for x in (-W / 2 + 0.12, W / 2 - 0.12):
        link(finish(box(f"ledZ{x}", (x, H - 0.13, 0), (0.03, 0.025, D - 0.2)), subsurf=0), "led")
    for s in (-1, 1):
        link(finish(box(f"mullS{s}", (s * W / 2, H / 2, 0.2), (0.035, H - 0.1, 0.035)), subsurf=0, bevel=0.006), "chrome")
    link(finish(box("transom", (0, 0.42, D / 2), (W, 0.035, 0.035)), subsurf=0, bevel=0.006), "chrome")
    # back wall (toward the rail): dark glass with a control panel, and the landing door (x −1.46 … −0.25,
    # 2.3 m high), open: the camera boards here from the corridor in front of the crown (towerCamera CABIN_DOOR)
    DX0, DX1, DH = -1.46, -0.25, 2.3
    link(finish(box("back", ((DX1 + W / 2) / 2, H / 2, -D / 2 + 0.03), (W / 2 - DX1, H, 0.06)), subsurf=0, bevel=0.01), "panel")
    link(finish(box("backT", ((DX0 + DX1) / 2, (DH + H) / 2, -D / 2 + 0.03), (DX1 - DX0, H - DH, 0.06)), subsurf=0, bevel=0.01), "panel")
    for x in (DX0, DX1):
        link(finish(box(f"jamb{x}", (x, DH / 2, -D / 2 + 0.03), (0.045, DH, 0.09)), subsurf=0, bevel=0.008), "chrome")
    link(finish(box("lintel", ((DX0 + DX1) / 2, DH, -D / 2 + 0.03), (DX1 - DX0 + 0.045, 0.045, 0.09)), subsurf=0, bevel=0.008), "chrome")
    link(finish(box("threshold", ((DX0 + DX1) / 2, 0.13, -D / 2 + 0.03), (DX1 - DX0, 0.012, 0.12)), subsurf=0, bevel=0.003), "chrome")
    link(finish(box("controls", (W / 2 - 0.45, 1.25, -D / 2 + 0.08), (0.3, 0.46, 0.03)), subsurf=0, bevel=0.008), "chrome")
    # the floor indicator above the controls (lit strip) and the call buttons
    link(finish(box("indicator", (W / 2 - 0.45, 1.62, -D / 2 + 0.09), (0.24, 0.05, 0.01)), subsurf=0), "led")
    for k in range(4):
        link(finish(loft(f"btn{k}", [(W / 2 - 0.45, 1.13 + k * 0.08, -D / 2 + 0.095), (W / 2 - 0.45, 1.13 + k * 0.08, -D / 2 + 0.105)], [0.017, 0.017], seg=14), subsurf=0), "panel")
    # the arm to the rail, right of the door
    link(finish(box("arm", (0.1, H / 2, -D / 2 - 0.45), (0.3, H * 0.7, 0.9)), subsurf=0, bevel=0.02), "chrome")
    export(os.path.join(OUT, "elevator-cabin.glb"))


ONLY = os.environ.get("VALE_ONLY")  # iterate on one figure: VALE_ONLY=vp (or md-rooftop, md-penthouse)
for desk, pose in (("analyst", "stand"), ("associate", "stand"), ("vp", "stand"), ("md", "rooftop"), ("md", "penthouse")):
    if not ONLY or ONLY in (desk, f"{desk}-{pose}"):
        build_vale(desk, pose)
if not ONLY:
    build_tower()
    build_cabin()
