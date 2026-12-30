import bpy
import bmesh
import math
import os
from mathutils import Vector, Matrix

OUT_DIR = "/workspace/assets/models"
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_mat(name, base_color, roughness=0.55, metallic=0.0, emission=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic

    # Wire vertex color AO/tint multiplied with base_color
    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.inputs["A"].default_value = (*base_color, 1.0)

    nt.links.new(vcol.outputs["Color"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])

    if emission is not None and emission_strength > 0:
        bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength

    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def finalize_mesh(obj, mat, ao_min=0.68, ao_max=1.05):
    """Apply smooth shading, generate clean UVs, and bake vertical gradient vertex AO."""
    mesh = obj.data
    if mat:
        mesh.materials.clear()
        mesh.materials.append(mat)

    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()

    # Compute local Z bounds for gradient AO
    zs = [v.co.z for v in bm.verts]
    zmin = min(zs) if zs else 0.0
    zmax = max(zs) if zs else 1.0
    zspan = max(zmax - zmin, 1e-4)

    # Box-projected UVs
    uv_layer = bm.loops.layers.uv.verify()
    col_layer = bm.loops.layers.color.get("Col") or bm.loops.layers.color.new("Col")

    for f in bm.faces:
        f.smooth = True
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            v = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (v.x * 0.5 + 0.5, v.y * 0.5 + 0.5)
            elif ax >= ay:
                loop[uv_layer].uv = (v.y * 0.5 + 0.5, v.z * 0.5 + 0.5)
            else:
                loop[uv_layer].uv = (v.x * 0.5 + 0.5, v.z * 0.5 + 0.5)
            t = (v.z - zmin) / zspan
            ao = ao_min + (ao_max - ao_min) * (t ** 0.7)
            ao = max(0.0, min(1.0, ao))
            loop[col_layer] = (ao, ao, ao, 1.0)

    bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def create_lathe(name, profile, segments=16, mat=None, location=(0, 0, 0), rotation=(0, 0, 0)):
    """Create a sculpted mesh of revolution from (radius, z) profile points."""
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        if r <= 1e-4:
            v = bm.verts.new((0.0, 0.0, z))
            rings.append([v])
        else:
            ring = []
            for i in range(segments):
                ang = 2 * math.pi * i / segments
                ring.append(bm.verts.new((r * math.cos(ang), r * math.sin(ang), z)))
            rings.append(ring)

    for ri in range(len(rings) - 1):
        r0 = rings[ri]
        r1 = rings[ri + 1]
        if len(r0) == 1 and len(r1) > 1:
            for i in range(segments):
                bm.faces.new((r0[0], r1[(i + 1) % segments], r1[i]))
        elif len(r0) > 1 and len(r1) == 1:
            for i in range(segments):
                bm.faces.new((r0[i], r0[(i + 1) % segments], r1[0]))
        elif len(r0) > 1 and len(r1) > 1:
            for i in range(segments):
                ni = (i + 1) % segments
                bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = rotation
    finalize_mesh(obj, mat)
    return obj


def create_beveled_box(name, size=(1, 1, 1), bevel=0.06, mat=None, location=(0, 0, 0), rotation=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if bevel > 0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=2, affect="EDGES", clamp_overlap=True)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = rotation
    finalize_mesh(obj, mat)
    return obj


def create_icosphere(name, radius=0.5, subdiv=2, scale=(1, 1, 1), mat=None, location=(0, 0, 0), rotation=(0, 0, 0)):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=radius)
    bmesh.ops.scale(bm, vec=scale, verts=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    obj.rotation_euler = rotation
    finalize_mesh(obj, mat)
    return obj


def create_empty(name, location=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(obj)
    obj.location = location
    if parent:
        obj.parent = parent
    return obj


def export_glb(filepath):
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format="GLB",
        export_lights=False,
        export_cameras=False,
        export_vertex_color="ACTIVE",
        export_yup=True,
    )
    print(f"Exported {filepath}")


# ============================================================
# 1. WIZARD MODEL (assets/models/wizard.glb)
# ============================================================
def build_wizard():
    clear_scene()
    root = create_empty("WizardRoot", (0, 0, 0))

    mat_robe = make_mat("WizardRobeMat", (0.20, 0.30, 0.68), roughness=0.62)
    mat_trim = make_mat("WizardTrimMat", (0.92, 0.74, 0.28), roughness=0.35, metallic=0.45)
    mat_skin = make_mat("WizardSkinMat", (0.90, 0.72, 0.58), roughness=0.55)
    mat_hair = make_mat("WizardHairMat", (0.25, 0.16, 0.10), roughness=0.65)
    mat_boot = make_mat("WizardBootMat", (0.24, 0.16, 0.12), roughness=0.5)
    mat_wood = make_mat("StaffWoodMat", (0.36, 0.22, 0.12), roughness=0.6)
    mat_orb = make_mat("StaffOrbMat", (1.0, 0.52, 0.20), roughness=0.18, emission=(1.0, 0.45, 0.15), emission_strength=1.8)
    mat_tome = make_mat("TomeCoverMat", (0.45, 0.16, 0.48), roughness=0.45)
    mat_pages = make_mat("TomePagesMat", (0.94, 0.89, 0.76), roughness=0.7)
    mat_eye = make_mat("WizardEyeMat", (0.08, 0.08, 0.12), roughness=0.2)

    # Boots (Left & Right pivots at hip/knee for walk swing)
    left_leg = create_empty("LeftLegPivot", (-0.14, 0, 0.42), root)
    right_leg = create_empty("RightLegPivot", (0.14, 0, 0.42), root)

    boot_l = create_beveled_box("BootL", (0.16, 0.26, 0.24), bevel=0.04, mat=mat_boot, location=(0, 0.03, -0.30))
    boot_l.parent = left_leg
    boot_r = create_beveled_box("BootR", (0.16, 0.26, 0.24), bevel=0.04, mat=mat_boot, location=(0, 0.03, -0.30))
    boot_r.parent = right_leg

    # Flowing Wizard Robe (sculpted lathe with waist cinch & flared hem)
    robe_profile = [
        (0.0, 0.18),
        (0.42, 0.18),
        (0.44, 0.24),
        (0.36, 0.52),
        (0.24, 0.82),
        (0.28, 1.06),
        (0.30, 1.24),
        (0.18, 1.32),
        (0.0, 1.32),
    ]
    robe = create_lathe("RobeBody", robe_profile, segments=20, mat=mat_robe)
    robe.parent = root

    # Gold Robe Belt & Collar Trim
    belt = create_lathe(
        "RobeTrimBelt",
        [(0.23, 0.78), (0.28, 0.80), (0.28, 0.88), (0.23, 0.90)],
        segments=20,
        mat=mat_trim,
    )
    belt.parent = root

    collar = create_lathe(
        "RobeTrimCollar",
        [(0.17, 1.24), (0.33, 1.24), (0.35, 1.29), (0.20, 1.34)],
        segments=20,
        mat=mat_trim,
    )
    collar.parent = root

    # Shoulder Mantle / Capelet
    cape = create_beveled_box("RobeCape", (0.50, 0.12, 0.78), bevel=0.04, mat=mat_robe, location=(0, -0.24, 0.88), rotation=(0.18, 0, 0))
    cape.parent = root

    # Head Group
    head_pivot = create_empty("HeadPivot", (0, 0, 1.34), root)
    head = create_icosphere("SkinHead", radius=0.23, subdiv=3, scale=(0.96, 1.0, 1.05), mat=mat_skin, location=(0, 0, 0.21))
    head.parent = head_pivot

    # Eyes
    eye_l = create_icosphere("EyeL", radius=0.032, subdiv=2, mat=mat_eye, location=(-0.08, 0.20, 0.23))
    eye_l.parent = head_pivot
    eye_r = create_icosphere("EyeR", radius=0.032, subdiv=2, mat=mat_eye, location=(0.08, 0.20, 0.23))
    eye_r.parent = head_pivot

    # Stylized Hair Back & Fringe
    hair = create_icosphere("Hair", radius=0.245, subdiv=3, scale=(1.02, 1.02, 0.96), mat=mat_hair, location=(0, -0.04, 0.24))
    hair.parent = head_pivot

    # HAT OPTION 1: Classic Pointed Wizard Hat (bent tip)
    hat_pointed = create_empty("HatPointed", (0, 0, 0.36), head_pivot)
    brim = create_lathe(
        "HatPointedBrim",
        [(0.18, 0.0), (0.48, -0.02), (0.49, 0.02), (0.24, 0.07), (0.22, 0.14), (0.16, 0.32), (0.08, 0.52), (0.0, 0.68)],
        segments=20,
        mat=mat_robe,
    )
    brim.parent = hat_pointed
    hat_band = create_lathe(
        "HatPointedBand",
        [(0.23, 0.06), (0.25, 0.08), (0.24, 0.14), (0.21, 0.15)],
        segments=20,
        mat=mat_trim,
    )
    hat_band.parent = hat_pointed

    # HAT OPTION 2: Mystic Hood (sculpted dark wizard's hood with overhanging brow,
    # dark shadow lining, pointed back crown/tail, and draped cowl collar)
    mat_hood_inner = make_mat("WizardHoodInnerMat", (0.04, 0.03, 0.06), roughness=0.92)
    hat_hood = create_empty("HatHood", (0, 0, 0.0), head_pivot)

    def build_dark_wizard_hood():
        """Build a thickened, open-faced dark wizard hood with gothic peaked crown,
        overhanging brow, dark shadow lining, pointed back tail, and draped shoulder cowl."""
        # Longitudinal profile slices from front opening (u=0) to pointed back tip (u=1).
        # Each tuple: (y_top, z_top, y_side, z_side, rx, y_bot, z_bot, peak_height, brow_dip)
        # Coordinates are in HeadPivot local space (Head center=(0,0,0.21), Eyes z=0.23 y=0.20, Hair z<=0.475 y>=-0.29 |x|<=0.25)
        slices = [
            # Front brow rim: projects forward over forehead/eyebrows with a subtle gothic brow dip, leaving eyes & face visible
            (0.345, 0.295,  0.145, 0.140, 0.285,  0.135, -0.095, 0.045, -0.022),
            # Front-to-forehead arch: rises steeply into a gothic peak above the forehead
            (0.235, 0.445,  0.070, 0.165, 0.305,  0.085, -0.095, 0.095,  0.000),
            # Upper crown: tall peaked dark-wizard silhouette well above hair (z_hair<=0.475)
            (0.050, 0.545, -0.045, 0.190, 0.305, -0.015, -0.095, 0.135,  0.000),
            # Rear crown: clears back of hair (y_hair>=-0.29) and sweeps back into a pointed ridge
            (-0.165, 0.545, -0.185, 0.215, 0.280, -0.175, -0.090, 0.140,  0.000),
            # Back of hood: narrows into a dramatic pointed dark-wizard hood tail
            (-0.365, 0.475, -0.345, 0.250, 0.195, -0.320, -0.025, 0.115,  0.000),
            # Mid tail
            (-0.500, 0.395, -0.475, 0.285, 0.100, -0.455,  0.160, 0.075,  0.000),
            # Near tip
            (-0.590, 0.345, -0.580, 0.305, 0.036, -0.565,  0.270, 0.035,  0.000),
        ]
        tip_pos = Vector((0.0, -0.655, 0.315))

        # Angular samples around cross-section: theta = 0 (top center) -> +pi (bottom) -> 2*pi (top center)
        n_ang = 24
        thickness = 0.025

        def eval_ring(sl, is_outer):
            y_top, z_top, y_side, z_side, rx, y_bot, z_bot, peak_height, brow_dip = sl
            pts = []
            for i in range(n_ang):
                theta = (2.0 * math.pi * i) / n_ang
                c = math.cos(theta)  # +1 at top, 0 at sides, -1 at bottom
                s = math.sin(theta)  # +1 right, -1 left

                if c >= 0.0:
                    w = c
                    # Gothic peaked arch: narrow the upper width smoothly and raise a crisp dorsal peak
                    peak = (w ** 2.6) * peak_height
                    # Subtle downward dark-wizard point at the front brow center (between eyebrows)
                    dip = (w ** 4.0) * brow_dip
                    x = s * rx * (1.0 - 0.34 * (w ** 1.6))
                    y = y_side + (y_top - y_side) * (w ** 1.1) + (w ** 3.0) * (0.028 if brow_dip < 0 else 0.0)
                    z = z_side + (z_top - z_side) * (w ** 0.88) + peak + dip
                else:
                    w = -c
                    # Flare gently downward/outward toward the shoulders so it drapes instead of closing under the chin
                    x = s * rx * (1.0 + 0.14 * w)
                    y = y_side + (y_bot - y_side) * (w ** 1.05)
                    z = z_side + (z_bot - z_side) * (w ** 0.92)

                p = Vector((x, y, z))
                if is_outer:
                    center = Vector((0.0, (y_top + y_bot) * 0.5, (z_top + z_bot) * 0.5))
                    d = p - center
                    if d.length > 1e-4:
                        d.normalize()
                    # Extra subtle lift along the top dorsal peak for a sharp silhouette
                    peak_boost = (max(0.0, c) ** 3.0) * 0.016
                    t_scale = thickness * (1.12 if c > 0.3 else 1.0)
                    p = p + Vector((d.x * t_scale, d.y * t_scale * 0.85, max(0.0, d.z) * t_scale + min(0.0, d.z) * t_scale * 0.45 + peak_boost))
                pts.append(p)
            return pts

        outer_rings = [eval_ring(sl, True) for sl in slices]
        inner_rings = [eval_ring(sl, False) for sl in slices]

        # Ensure inner shell never clips SkinHead or Hair
        head_c = Vector((0.0, 0.0, 0.21))
        head_r = Vector((0.232, 0.242, 0.252))
        hair_c = Vector((0.0, -0.04, 0.24))
        hair_r = Vector((0.262, 0.262, 0.248))

        def push_outside_ellipsoid(p, center, radii):
            rel = Vector(((p.x - center.x) / radii.x, (p.y - center.y) / radii.y, (p.z - center.z) / radii.z))
            mag = rel.length
            if mag < 1.0 and mag > 1e-5:
                rel /= mag
                return Vector((center.x + rel.x * radii.x, center.y + rel.y * radii.y, center.z + rel.z * radii.z))
            return p

        for ri in range(len(inner_rings)):
            for ai in range(n_ang):
                p_in = inner_rings[ri][ai]
                p_in = push_outside_ellipsoid(p_in, head_c, head_r)
                p_in = push_outside_ellipsoid(p_in, hair_c, hair_r)
                delta = p_in - inner_rings[ri][ai]
                if delta.length > 1e-5:
                    inner_rings[ri][ai] = p_in
                    outer_rings[ri][ai] = outer_rings[ri][ai] + delta

        # 1) Outer Hood Mesh (WizardRobeMat)
        bm_out = bmesh.new()
        v_out_rings = [[bm_out.verts.new(p) for p in ring] for ring in outer_rings]
        v_tip_out = bm_out.verts.new(tip_pos + Vector((0.0, -0.03, 0.015)))
        v_lip_rings = [bm_out.verts.new(outer_rings[0][i].lerp(inner_rings[0][i], 0.55)) for i in range(n_ang)]

        for i in range(n_ang):
            ni = (i + 1) % n_ang
            bm_out.faces.new((v_lip_rings[i], v_lip_rings[ni], v_out_rings[0][ni], v_out_rings[0][i]))

        for ri in range(len(v_out_rings) - 1):
            r0 = v_out_rings[ri]
            r1 = v_out_rings[ri + 1]
            for i in range(n_ang):
                ni = (i + 1) % n_ang
                bm_out.faces.new((r0[i], r0[ni], r1[ni], r1[i]))

        last_out = v_out_rings[-1]
        for i in range(n_ang):
            ni = (i + 1) % n_ang
            bm_out.faces.new((last_out[i], last_out[ni], v_tip_out))

        bmesh.ops.recalc_face_normals(bm_out, faces=bm_out.faces)
        mesh_out = bpy.data.meshes.new("HatHoodOuter")
        bm_out.to_mesh(mesh_out)
        bm_out.free()
        obj_out = bpy.data.objects.new("HatHoodOuter", mesh_out)
        bpy.context.collection.objects.link(obj_out)
        finalize_mesh(obj_out, mat_robe, ao_min=0.58, ao_max=1.02)
        obj_out.parent = hat_hood

        # 2) Inner Dark Shadow Lining Mesh (WizardHoodInnerMat)
        bm_in = bmesh.new()
        v_in_rings = [[bm_in.verts.new(p) for p in ring] for ring in inner_rings]
        v_tip_in = bm_in.verts.new(tip_pos)
        v_in_lip = [bm_in.verts.new(outer_rings[0][i].lerp(inner_rings[0][i], 0.55)) for i in range(n_ang)]

        for i in range(n_ang):
            ni = (i + 1) % n_ang
            bm_in.faces.new((v_in_rings[0][i], v_in_rings[0][ni], v_in_lip[ni], v_in_lip[i]))

        for ri in range(len(v_in_rings) - 1):
            r0 = v_in_rings[ri]
            r1 = v_in_rings[ri + 1]
            for i in range(n_ang):
                ni = (i + 1) % n_ang
                bm_in.faces.new((r0[i], r1[i], r1[ni], r0[ni]))

        last_in = v_in_rings[-1]
        for i in range(n_ang):
            ni = (i + 1) % n_ang
            bm_in.faces.new((last_in[i], v_tip_in, last_in[ni]))

        bm_in.normal_update()
        mesh_in = bpy.data.meshes.new("HatHoodInner")
        bm_in.to_mesh(mesh_in)
        bm_in.free()
        obj_in = bpy.data.objects.new("HatHoodInner", mesh_in)
        bpy.context.collection.objects.link(obj_in)
        finalize_mesh(obj_in, mat_hood_inner, ao_min=0.40, ao_max=0.80)
        obj_in.parent = hat_hood

        # 3) Front Opening Gold Trim Piping (WizardTrimMat) arching over the brow and down both cheeks
        #    (open at the bottom collar so it drapes cleanly into the robe instead of forming a tight chin ring)
        bm_trim = bmesh.new()
        trim_r = 0.013
        tube_segs = 8
        # Indices from left-collar (-135 deg) through top brow (0 deg) to right-collar (+135 deg)
        # In n_ang=24, i=0 is top, i=1..9 is right side down to collar, i=15..23 is left side up to top
        arch_indices = list(range(15, n_ang)) + list(range(0, 10))
        rim_pts = [outer_rings[0][idx].lerp(inner_rings[0][idx], 0.28) for idx in arch_indices]
        tube_rings = []
        for k in range(len(rim_pts)):
            p_prev = rim_pts[max(0, k - 1)]
            p_curr = rim_pts[k]
            p_next = rim_pts[min(len(rim_pts) - 1, k + 1)]
            tang = (p_next - p_prev).normalized()
            ref = Vector((0.0, 1.0, 0.0))
            if abs(tang.dot(ref)) > 0.9:
                ref = Vector((1.0, 0.0, 0.0))
            n1 = tang.cross(ref).normalized()
            n2 = tang.cross(n1).normalized()
            # Taper ends subtly where trim meets the robe collar
            end_t = min(k, len(rim_pts) - 1 - k)
            r_here = trim_r * (0.55 if end_t == 0 else 0.82 if end_t == 1 else 1.0)
            ring_v = []
            for j in range(tube_segs):
                a = 2.0 * math.pi * j / tube_segs
                pt = p_curr + (n1 * math.cos(a) + n2 * math.sin(a)) * r_here
                ring_v.append(bm_trim.verts.new(pt))
            tube_rings.append(ring_v)

        for k in range(len(tube_rings) - 1):
            for j in range(tube_segs):
                nj = (j + 1) % tube_segs
                bm_trim.faces.new((tube_rings[k][j], tube_rings[k + 1][j], tube_rings[k + 1][nj], tube_rings[k][nj]))
        # Cap ends
        bm_trim.faces.new(list(reversed(tube_rings[0])))
        bm_trim.faces.new(tube_rings[-1])

        bmesh.ops.recalc_face_normals(bm_trim, faces=bm_trim.faces)
        mesh_trim = bpy.data.meshes.new("HatHoodTrim")
        bm_trim.to_mesh(mesh_trim)
        bm_trim.free()
        obj_trim = bpy.data.objects.new("HatHoodTrim", mesh_trim)
        bpy.context.collection.objects.link(obj_trim)
        finalize_mesh(obj_trim, mat_trim, ao_min=0.75, ao_max=1.05)
        obj_trim.parent = hat_hood

        # 4) Draped Shoulder Cowl Collar connecting hood base cleanly to the wizard's robe
        cowl_mantle = create_lathe(
            "HatHoodCowl",
            [
                (0.24, -0.05),
                (0.34, -0.08),
                (0.39, -0.13),
                (0.37, -0.17),
                (0.26, -0.12),
                (0.22, -0.06),
            ],
            segments=20,
            mat=mat_robe,
            location=(0, -0.02, 0.0),
        )
        cowl_mantle.parent = hat_hood

    build_dark_wizard_hood()

    # HAT OPTION 3: Astral Circlet Crown
    hat_crown = create_empty("HatCrown", (0, 0, 0.35), head_pivot)
    crown_ring = create_lathe("HatCrownRing", [(0.21, 0.0), (0.24, 0.0), (0.25, 0.09), (0.21, 0.09)], segments=18, mat=mat_trim)
    crown_ring.parent = hat_crown
    crown_gem = create_icosphere("HatCrownGem", radius=0.06, subdiv=1, scale=(0.8, 0.6, 1.3), mat=mat_orb, location=(0, 0.24, 0.09))
    crown_gem.parent = hat_crown

    # Arms (pivots at shoulders)
    left_arm = create_empty("LeftArmPivot", (-0.32, 0, 1.22), root)
    right_arm = create_empty("RightArmPivot", (0.32, 0, 1.22), root)

    sleeve_l = create_lathe("SleeveL", [(0.0, 0.0), (0.10, -0.02), (0.11, -0.22), (0.15, -0.44), (0.0, -0.44)], segments=14, mat=mat_robe)
    sleeve_l.parent = left_arm
    hand_l = create_icosphere("SkinHandL", radius=0.07, subdiv=2, mat=mat_skin, location=(0, 0.02, -0.47))
    hand_l.parent = left_arm

    sleeve_r = create_lathe("SleeveR", [(0.0, 0.0), (0.10, -0.02), (0.11, -0.22), (0.15, -0.44), (0.0, -0.44)], segments=14, mat=mat_robe)
    sleeve_r.parent = right_arm
    hand_r = create_icosphere("SkinHandR", radius=0.07, subdiv=2, mat=mat_skin, location=(0, 0.02, -0.47))
    hand_r.parent = right_arm

    # WEAPON 1: Arcane Staff (attached to RightArmPivot)
    staff_group = create_empty("WeaponStaff", (0.05, 0.10, -0.46), right_arm)
    staff_shaft = create_lathe(
        "StaffWood",
        [(0.0, -0.70), (0.035, -0.68), (0.04, 0.0), (0.045, 0.68), (0.07, 0.78), (0.0, 0.80)],
        segments=12,
        mat=mat_wood,
        rotation=(0.25, 0, 0),
    )
    staff_shaft.parent = staff_group
    staff_cradle = create_lathe(
        "StaffCradle",
        [(0.05, 0.74), (0.13, 0.84), (0.14, 0.94), (0.09, 0.96)],
        segments=12,
        mat=mat_trim,
        rotation=(0.25, 0, 0),
    )
    staff_cradle.parent = staff_group
    staff_orb = create_icosphere("StaffOrb", radius=0.11, subdiv=2, mat=mat_orb, location=(0, -0.23, 0.90))
    staff_orb.parent = staff_group

    # WEAPON 2: Floating Grimoire Tome (attached to LeftArmPivot)
    tome_group = create_empty("WeaponTome", (-0.12, 0.24, -0.34), left_arm)
    tome_cover = create_beveled_box("TomeCover", (0.28, 0.34, 0.07), bevel=0.015, mat=mat_tome, rotation=(0.45, 0.2, -0.2))
    tome_cover.parent = tome_group
    tome_pages = create_beveled_box("TomePages", (0.25, 0.30, 0.05), bevel=0.01, mat=mat_pages, location=(0, 0, 0.02), rotation=(0.45, 0.2, -0.2))
    tome_pages.parent = tome_group
    tome_gem = create_icosphere("TomeGem", radius=0.045, subdiv=1, mat=mat_orb, location=(0, 0.02, 0.05))
    tome_gem.parent = tome_group

    export_glb(os.path.join(OUT_DIR, "wizard.glb"))


# ============================================================
# 2. COMPANION PET MODEL (assets/models/pet.glb)
# ============================================================
def build_pet():
    clear_scene()
    root = create_empty("PetRoot", (0, 0, 0))

    mat_body = make_mat("PetBodyMat", (0.35, 0.78, 0.96), roughness=0.4)
    mat_belly = make_mat("PetBellyMat", (0.94, 0.96, 1.0), roughness=0.5)
    mat_wing = make_mat("PetWingMat", (0.98, 0.80, 0.32), roughness=0.35, emission=(0.95, 0.72, 0.25), emission_strength=0.6)
    mat_eye = make_mat("PetEyeMat", (0.08, 0.10, 0.18), roughness=0.15)
    mat_gem = make_mat("PetGemMat", (0.40, 0.95, 1.0), roughness=0.15, emission=(0.35, 0.90, 1.0), emission_strength=1.8)

    body = create_icosphere("PetBody", radius=0.26, subdiv=3, scale=(1.0, 1.15, 0.95), mat=mat_body, location=(0, 0, 0.26))
    body.parent = root
    belly = create_icosphere("PetBelly", radius=0.18, subdiv=2, scale=(0.95, 0.8, 0.9), mat=mat_belly, location=(0, 0.14, 0.22))
    belly.parent = root

    ear_l = create_lathe("PetEarL", [(0.08, 0.0), (0.05, 0.12), (0.0, 0.22)], segments=10, mat=mat_body, location=(-0.14, 0.02, 0.44), rotation=(0.15, -0.35, 0))
    ear_l.parent = root
    ear_r = create_lathe("PetEarR", [(0.08, 0.0), (0.05, 0.12), (0.0, 0.22)], segments=10, mat=mat_body, location=(0.14, 0.02, 0.44), rotation=(0.15, 0.35, 0))
    ear_r.parent = root

    eye_l = create_icosphere("PetEyeL", radius=0.042, subdiv=2, mat=mat_eye, location=(-0.09, 0.25, 0.32))
    eye_l.parent = root
    eye_r = create_icosphere("PetEyeR", radius=0.042, subdiv=2, mat=mat_eye, location=(0.09, 0.25, 0.32))
    eye_r.parent = root

    gem = create_icosphere("PetCrystal", radius=0.055, subdiv=1, scale=(0.8, 0.6, 1.2), mat=mat_gem, location=(0, 0.22, 0.42))
    gem.parent = root

    wing_l_pivot = create_empty("PetWingLPivot", (-0.24, -0.02, 0.30), root)
    wing_l = create_beveled_box("PetWingL", (0.34, 0.18, 0.04), bevel=0.015, mat=mat_wing, location=(-0.17, 0, 0))
    wing_l.parent = wing_l_pivot

    wing_r_pivot = create_empty("PetWingRPivot", (0.24, -0.02, 0.30), root)
    wing_r = create_beveled_box("PetWingR", (0.34, 0.18, 0.04), bevel=0.015, mat=mat_wing, location=(0.17, 0, 0))
    wing_r.parent = wing_r_pivot

    export_glb(os.path.join(OUT_DIR, "pet.glb"))


# ============================================================
# 3. ENEMIES PACK (assets/models/enemies.glb)
# ============================================================
def build_enemies():
    clear_scene()

    # --- Enemy 1: Stone & Moss Golem ---
    golem_root = create_empty("EnemyGolem", (0, 0, 0))
    mat_stone = make_mat("GolemStoneMat", (0.42, 0.46, 0.44), roughness=0.82)
    mat_moss = make_mat("GolemMossMat", (0.24, 0.62, 0.30), roughness=0.75)
    mat_core = make_mat("GolemCoreMat", (0.35, 0.95, 0.52), roughness=0.2, emission=(0.25, 0.95, 0.45), emission_strength=1.8)

    create_beveled_box("GolemLegL", (0.32, 0.34, 0.58), 0.06, mat_stone, (-0.28, 0, 0.29)).parent = golem_root
    create_beveled_box("GolemLegR", (0.32, 0.34, 0.58), 0.06, mat_stone, (0.28, 0, 0.29)).parent = golem_root
    create_beveled_box("GolemTorso", (0.96, 0.68, 0.86), 0.12, mat_stone, (0, 0, 0.98)).parent = golem_root
    create_beveled_box("GolemMossCap", (0.90, 0.62, 0.22), 0.08, mat_moss, (0, 0, 1.44)).parent = golem_root
    create_icosphere("GolemCore", 0.18, 2, (1.0, 0.6, 1.0), mat_core, (0, 0.32, 1.02)).parent = golem_root
    create_beveled_box("GolemHead", (0.46, 0.42, 0.38), 0.07, mat_stone, (0, 0.08, 1.62)).parent = golem_root
    create_icosphere("GolemEyeL", 0.06, 1, (1, 1, 1), mat_core, (-0.11, 0.28, 1.65)).parent = golem_root
    create_icosphere("GolemEyeR", 0.06, 1, (1, 1, 1), mat_core, (0.11, 0.28, 1.65)).parent = golem_root
    create_beveled_box("GolemArmL", (0.34, 0.36, 0.92), 0.08, mat_stone, (-0.68, 0.06, 0.86), (0.12, 0, 0.1)).parent = golem_root
    create_beveled_box("GolemArmR", (0.34, 0.36, 0.92), 0.08, mat_stone, (0.68, 0.06, 0.86), (0.12, 0, -0.1)).parent = golem_root

    # --- Enemy 2: Arcane Rift Wisp / Phantom ---
    wisp_root = create_empty("EnemyWisp", (0, 0, 0))
    mat_wisp = make_mat("WispCloakMat", (0.28, 0.14, 0.52), roughness=0.45)
    mat_wisp_glow = make_mat("WispGlowMat", (0.68, 0.35, 1.0), roughness=0.2, emission=(0.68, 0.30, 1.0), emission_strength=2.0)

    wisp_body = create_lathe(
        "WispBody",
        [(0.0, 0.12), (0.10, 0.26), (0.34, 0.65), (0.42, 1.08), (0.28, 1.48), (0.0, 1.68)],
        segments=18,
        mat=mat_wisp,
    )
    wisp_body.parent = wisp_root
    create_icosphere("WispCore", 0.20, 2, (1, 1, 1.2), mat_wisp_glow, (0, 0.16, 1.12)).parent = wisp_root
    create_icosphere("WispOrbL", 0.10, 2, (1, 1, 1), mat_wisp_glow, (-0.54, 0.12, 1.05)).parent = wisp_root
    create_icosphere("WispOrbR", 0.10, 2, (1, 1, 1), mat_wisp_glow, (0.54, 0.12, 1.05)).parent = wisp_root
    create_lathe("WispHornL", [(0.08, 0), (0.04, 0.25), (0.0, 0.45)], 10, mat_wisp_glow, (-0.22, 0, 1.45), (0, -0.45, 0)).parent = wisp_root
    create_lathe("WispHornR", [(0.08, 0), (0.04, 0.25), (0.0, 0.45)], 10, mat_wisp_glow, (0.22, 0, 1.45), (0, 0.45, 0)).parent = wisp_root

    # --- Enemy 3: Obsidian Archon (Rival Spellcaster / Boss) ---
    rival_root = create_empty("EnemyRival", (0, 0, 0))
    mat_obs = make_mat("ArchonRobeMat", (0.14, 0.10, 0.20), roughness=0.45, metallic=0.2)
    mat_crimson = make_mat("ArchonTrimMat", (0.95, 0.24, 0.18), roughness=0.25, emission=(0.95, 0.22, 0.12), emission_strength=1.8)
    mat_armor = make_mat("ArchonArmorMat", (0.34, 0.28, 0.42), roughness=0.35, metallic=0.65)

    create_lathe(
        "ArchonRobe",
        [(0.0, 0.0), (0.56, 0.0), (0.50, 0.45), (0.34, 0.96), (0.42, 1.45), (0.24, 1.62), (0.0, 1.62)],
        segments=20,
        mat=mat_obs,
    ).parent = rival_root
    create_beveled_box("ArchonPauldronL", (0.36, 0.36, 0.26), 0.06, mat_armor, (-0.48, 0, 1.48), (0, -0.35, 0)).parent = rival_root
    create_beveled_box("ArchonPauldronR", (0.36, 0.36, 0.26), 0.06, mat_armor, (0.48, 0, 1.48), (0, 0.35, 0)).parent = rival_root
    create_icosphere("ArchonHelm", 0.26, 2, (0.95, 1.0, 1.15), mat_armor, (0, 0, 1.84)).parent = rival_root
    create_icosphere("ArchonEyeL", 0.055, 1, (1.2, 0.7, 0.8), mat_crimson, (-0.09, 0.22, 1.86)).parent = rival_root
    create_icosphere("ArchonEyeR", 0.055, 1, (1.2, 0.7, 0.8), mat_crimson, (0.09, 0.22, 1.86)).parent = rival_root
    create_lathe("ArchonCrownL", [(0.07, 0), (0.04, 0.30), (0.0, 0.56)], 10, mat_crimson, (-0.18, 0, 1.98), (0, -0.25, 0)).parent = rival_root
    create_lathe("ArchonCrownR", [(0.07, 0), (0.04, 0.30), (0.0, 0.56)], 10, mat_crimson, (0.18, 0, 1.98), (0, 0.25, 0)).parent = rival_root
    create_lathe("ArchonStaff", [(0.0, 0.0), (0.05, 0.05), (0.055, 1.90), (0.0, 1.95)], 12, mat_armor, (0.58, 0.22, 0.0)).parent = rival_root
    create_icosphere("ArchonStaffOrb", 0.17, 2, (1, 1, 1), mat_crimson, (0.58, 0.22, 2.08)).parent = rival_root

    # --- Enemy 4: Galebound Storm Elemental (Tempest Crags) ---
    storm_root = create_empty("EnemyStormElemental", (0, 0, 0))
    mat_slate = make_mat("StormSlateMat", (0.20, 0.24, 0.36), roughness=0.55, metallic=0.25)
    mat_volt = make_mat("StormVoltMat", (0.30, 0.85, 1.0), roughness=0.18, emission=(0.25, 0.82, 1.0), emission_strength=2.1)
    mat_violet = make_mat("StormVioletMat", (0.64, 0.34, 1.0), roughness=0.22, emission=(0.60, 0.30, 1.0), emission_strength=1.7)

    # Swirling vortex base
    create_lathe(
        "StormVortexBase",
        [(0.0, 0.04), (0.14, 0.16), (0.44, 0.52), (0.26, 0.84), (0.52, 1.18), (0.32, 1.44), (0.0, 1.56)],
        segments=16,
        mat=mat_slate,
    ).parent = storm_root
    # Glowing tempest core
    create_icosphere("StormCore", 0.28, 2, (1.0, 0.95, 1.18), mat_volt, (0, 0.10, 1.18)).parent = storm_root
    # Floating armored shoulder crags
    create_beveled_box("StormShoulderL", (0.42, 0.36, 0.44), 0.08, mat_slate, (-0.66, 0, 1.32), (0.15, -0.25, 0.2)).parent = storm_root
    create_beveled_box("StormShoulderR", (0.42, 0.36, 0.44), 0.08, mat_slate, (0.66, 0, 1.32), (0.15, 0.25, -0.2)).parent = storm_root
    # Crackling forearm crystals
    create_lathe("StormShardL", [(0.0, 0.0), (0.16, 0.25), (0.0, 0.72)], 6, mat_volt, (-0.78, 0.15, 0.65), (0.4, -0.2, 0)).parent = storm_root
    create_lathe("StormShardR", [(0.0, 0.0), (0.16, 0.25), (0.0, 0.72)], 6, mat_volt, (0.78, 0.15, 0.65), (0.4, 0.2, 0)).parent = storm_root
    # Horned storm helm & eyes
    create_icosphere("StormHead", 0.26, 2, (0.95, 0.95, 1.1), mat_slate, (0, 0.02, 1.78)).parent = storm_root
    create_icosphere("StormEyeL", 0.055, 1, (1.3, 0.6, 0.8), mat_volt, (-0.09, 0.24, 1.80)).parent = storm_root
    create_icosphere("StormEyeR", 0.055, 1, (1.3, 0.6, 0.8), mat_volt, (0.09, 0.24, 1.80)).parent = storm_root
    create_lathe("StormHornL", [(0.09, 0), (0.045, 0.32), (0.0, 0.62)], 6, mat_violet, (-0.18, -0.02, 1.94), (-0.15, -0.45, 0)).parent = storm_root
    create_lathe("StormHornR", [(0.09, 0), (0.045, 0.32), (0.0, 0.62)], 6, mat_violet, (0.18, -0.02, 1.94), (-0.15, 0.45, 0)).parent = storm_root
    # Orbiting energy ring
    create_lathe("StormHaloRing", [(0.62, 0.62), (0.70, 0.64), (0.70, 0.70), (0.62, 0.72)], 20, mat_violet).parent = storm_root

    export_glb(os.path.join(OUT_DIR, "enemies.glb"))


# ============================================================
# 4. WORLD PROPS PACK (assets/models/props.glb)
# ============================================================
def build_props():
    clear_scene()

    mat_stone = make_mat("PropStoneMat", (0.76, 0.72, 0.64), roughness=0.75)
    mat_darkstone = make_mat("PropDarkStoneMat", (0.28, 0.26, 0.34), roughness=0.72)
    mat_roof = make_mat("PropRoofMat", (0.22, 0.34, 0.66), roughness=0.45)
    mat_gold = make_mat("PropGoldMat", (0.94, 0.76, 0.28), roughness=0.32, metallic=0.6)
    mat_bark = make_mat("PropBarkMat", (0.36, 0.24, 0.16), roughness=0.82)
    mat_leaf = make_mat("PropLeafMat", (0.22, 0.62, 0.32), roughness=0.68)
    mat_crystal = make_mat("PropCrystalMat", (0.36, 0.86, 1.0), roughness=0.18, emission=(0.25, 0.78, 1.0), emission_strength=1.5)
    mat_portal_vortex = make_mat("PortalVortexMat", (0.45, 0.88, 1.0), roughness=0.15, emission=(0.40, 0.82, 1.0), emission_strength=2.0)
    mat_crag = make_mat("PropCragStoneMat", (0.24, 0.28, 0.40), roughness=0.76)
    mat_storm_glow = make_mat("PropStormGlowMat", (0.45, 0.85, 1.0), roughness=0.18, emission=(0.35, 0.82, 1.0), emission_strength=1.9)
    mat_storm_violet = make_mat("PropStormVioletMat", (0.68, 0.38, 1.0), roughness=0.22, emission=(0.64, 0.32, 1.0), emission_strength=1.7)

    # --- Prop 1: Astral Spire Portal ---
    portal_root = create_empty("SpirePortal", (0, 0, 0))
    create_lathe("PortalBase", [(0.0, 0.0), (2.2, 0.0), (2.0, 0.25), (1.7, 0.32), (0.0, 0.32)], 16, mat_stone).parent = portal_root
    create_beveled_box("PortalPillarL", (0.55, 0.55, 3.6), 0.08, mat_stone, (-1.45, 0, 2.05)).parent = portal_root
    create_beveled_box("PortalPillarR", (0.55, 0.55, 3.6), 0.08, mat_stone, (1.45, 0, 2.05)).parent = portal_root
    create_beveled_box("PortalArchTop", (3.6, 0.68, 0.55), 0.10, mat_gold, (0, 0, 4.05)).parent = portal_root
    create_icosphere("PortalKeystone", 0.32, 1, (1.0, 0.6, 1.4), mat_crystal, (0, 0, 4.55)).parent = portal_root
    create_icosphere("PortalVortex", 1.25, 2, (0.95, 0.08, 1.45), mat_portal_vortex, (0, 0, 2.15)).parent = portal_root

    # --- Prop 2: Aether Academy Tower ---
    tower_root = create_empty("AcademyTower", (0, 0, 0))
    create_lathe(
        "TowerBody",
        [(0.0, 0.0), (2.6, 0.0), (2.3, 0.8), (2.0, 6.2), (2.3, 6.6), (2.3, 7.2), (0.0, 7.2)],
        16,
        mat_stone,
    ).parent = tower_root
    create_lathe(
        "TowerRoof",
        [(0.0, 7.0), (2.65, 7.0), (1.8, 9.2), (0.7, 11.4), (0.0, 12.8)],
        16,
        mat_roof,
    ).parent = tower_root
    create_icosphere("TowerFinial", 0.35, 2, (1, 1, 1.4), mat_gold, (0, 0, 13.0)).parent = tower_root

    # --- Prop 3: Stylized Fantasy Tree ---
    tree_root = create_empty("FantasyTree", (0, 0, 0))
    create_lathe(
        "TreeTrunk",
        [(0.0, 0.0), (0.55, 0.0), (0.38, 1.0), (0.30, 2.6), (0.22, 3.6), (0.0, 3.7)],
        12,
        mat_bark,
    ).parent = tree_root
    create_icosphere("TreeCanopy1", 1.45, 2, (1.1, 1.1, 0.85), mat_leaf, (0, 0, 4.1)).parent = tree_root
    create_icosphere("TreeCanopy2", 1.10, 2, (1.0, 1.0, 0.85), mat_leaf, (0.85, 0.45, 3.6)).parent = tree_root
    create_icosphere("TreeCanopy3", 1.05, 2, (1.0, 1.0, 0.85), mat_leaf, (-0.80, -0.40, 3.7)).parent = tree_root
    create_icosphere("TreeCanopy4", 0.95, 2, (1.0, 1.0, 0.95), mat_leaf, (0.0, 0.0, 5.1)).parent = tree_root

    # --- Prop 4: Astral Crystal Cluster ---
    crys_root = create_empty("CrystalCluster", (0, 0, 0))
    create_lathe("CrystalMain", [(0.0, 0.0), (0.24, 0.15), (0.22, 0.75), (0.0, 1.15)], 6, mat_crystal).parent = crys_root
    create_lathe("CrystalSide1", [(0.0, 0.0), (0.16, 0.10), (0.14, 0.52), (0.0, 0.82)], 6, mat_crystal, (0.22, 0.08, 0), (0.15, 0.35, 0)).parent = crys_root
    create_lathe("CrystalSide2", [(0.0, 0.0), (0.15, 0.10), (0.13, 0.48), (0.0, 0.74)], 6, mat_crystal, (-0.20, -0.10, 0), (-0.20, -0.30, 0)).parent = crys_root

    # --- Prop 5: Arcane Fountain / Obelisk Centerpiece ---
    fountain_root = create_empty("ArcaneFountain", (0, 0, 0))
    create_lathe(
        "FountainBasin",
        [(0.0, 0.0), (2.8, 0.0), (2.9, 0.55), (2.5, 0.75), (2.2, 0.45), (0.8, 0.45), (0.55, 2.2), (0.0, 2.3)],
        20,
        mat_stone,
    ).parent = fountain_root
    create_lathe("FountainWater", [(0.0, 0.58), (2.35, 0.58), (2.35, 0.62), (0.0, 0.62)], 20, mat_portal_vortex).parent = fountain_root
    create_icosphere("FountainCrystal", 0.52, 1, (0.85, 0.85, 1.45), mat_crystal, (0, 0, 3.15)).parent = fountain_root

    # --- Prop 6: Obsidian Spire Monolith ---
    mono_root = create_empty("ObsidianMonolith", (0, 0, 0))
    create_lathe(
        "MonolithShaft",
        [(0.0, 0.0), (1.1, 0.0), (0.85, 1.2), (0.65, 5.0), (0.0, 6.4)],
        6,
        mat_darkstone,
    ).parent = mono_root
    create_icosphere("MonolithCore", 0.42, 1, (0.9, 0.9, 1.5), mat_gold, (0, 0, 6.95)).parent = mono_root

    # --- Prop 7: Tempest Lightning Spire (Tempest Crags landmark) ---
    spire_root = create_empty("StormSpire", (0, 0, 0))
    create_lathe(
        "StormSpireBase",
        [(0.0, 0.0), (1.65, 0.0), (1.35, 0.8), (0.85, 4.4), (0.52, 6.2), (0.0, 7.6)],
        6,
        mat_crag,
    ).parent = spire_root
    create_lathe("StormSpireRing1", [(1.05, 3.2), (1.22, 3.25), (1.22, 3.45), (1.05, 3.5)], 16, mat_storm_violet).parent = spire_root
    create_lathe("StormSpireRing2", [(0.82, 5.0), (0.96, 5.05), (0.96, 5.22), (0.82, 5.27)], 16, mat_storm_glow).parent = spire_root
    create_icosphere("StormSpireOrb", 0.48, 2, (0.85, 0.85, 1.55), mat_storm_glow, (0, 0, 8.2)).parent = spire_root

    # --- Prop 8: Tempest Crag Rock Formation ---
    crag_root = create_empty("TempestCragRock", (0, 0, 0))
    create_lathe(
        "CragMain",
        [(0.0, 0.0), (1.4, 0.0), (1.25, 1.1), (0.85, 2.4), (0.35, 3.3), (0.0, 3.6)],
        7,
        mat_crag,
    ).parent = crag_root
    create_lathe(
        "CragSide",
        [(0.0, 0.0), (0.95, 0.0), (0.8, 0.9), (0.45, 1.8), (0.0, 2.2)],
        6,
        mat_crag,
        (0.95, 0.4, 0.0),
        (0.12, 0.18, 0.4),
    ).parent = crag_root
    create_lathe(
        "CragCrystal",
        [(0.0, 0.0), (0.28, 0.25), (0.22, 1.25), (0.0, 1.9)],
        6,
        mat_storm_glow,
        (-0.55, 0.35, 0.6),
        (0.25, -0.35, 0.2),
    ).parent = crag_root

    export_glb(os.path.join(OUT_DIR, "props.glb"))


# ============================================================
# 5. MAGICAL MOUNTS PACK (assets/models/mounts.glb)
# ============================================================
def build_mounts():
    clear_scene()

    # --- Mount 1: Astral Flying Carpet ---
    carpet_root = create_empty("MountCarpet", (0, 0, 0))
    mat_fabric = make_mat("CarpetFabricMat", (0.22, 0.14, 0.56), roughness=0.68)
    mat_border = make_mat("CarpetBorderMat", (0.92, 0.74, 0.26), roughness=0.35, metallic=0.5)
    mat_rune = make_mat("CarpetRuneMat", (0.36, 0.88, 1.0), roughness=0.18, emission=(0.30, 0.85, 1.0), emission_strength=1.9)
    mat_crimson = make_mat("CarpetAccentMat", (0.72, 0.16, 0.36), roughness=0.58)

    # Main woven body (curved slightly up at front and back)
    create_beveled_box("CarpetBase", (1.28, 2.15, 0.08), 0.025, mat_fabric, (0, 0, 0.05)).parent = carpet_root
    create_beveled_box("CarpetInner", (0.96, 1.72, 0.09), 0.02, mat_crimson, (0, 0, 0.055)).parent = carpet_root
    # Gold border strips
    create_beveled_box("CarpetTrimL", (0.10, 2.12, 0.095), 0.02, mat_border, (-0.58, 0, 0.055)).parent = carpet_root
    create_beveled_box("CarpetTrimR", (0.10, 2.12, 0.095), 0.02, mat_border, (0.58, 0, 0.055)).parent = carpet_root
    create_beveled_box("CarpetTrimF", (1.26, 0.12, 0.095), 0.02, mat_border, (0, 1.02, 0.075), (0.14, 0, 0)).parent = carpet_root
    create_beveled_box("CarpetTrimB", (1.26, 0.12, 0.095), 0.02, mat_border, (0, -1.02, 0.075), (-0.14, 0, 0)).parent = carpet_root
    # Center glowing arcane medallion
    create_icosphere("CarpetMedallion", 0.32, 2, (1.0, 1.35, 0.18), mat_rune, (0, 0, 0.09)).parent = carpet_root
    # 4 corner golden tassels
    for idx, (tx, ty) in enumerate([(-0.62, 1.08), (0.62, 1.08), (-0.62, -1.08), (0.62, -1.08)]):
        create_lathe(
            f"CarpetTassel{idx}",
            [(0.0, 0.0), (0.07, 0.06), (0.04, 0.22), (0.0, 0.28)],
            8,
            mat_border,
            (tx, ty, 0.04),
            (math.pi * 0.85 if ty > 0 else math.pi * 1.15, 0, 0),
        ).parent = carpet_root

    # --- Mount 2: Starlight Stag (Enchanted Beast) ---
    stag_root = create_empty("MountStag", (0, 0, 0))
    mat_coat = make_mat("StagCoatMat", (0.20, 0.34, 0.68), roughness=0.42, metallic=0.12)
    mat_belly = make_mat("StagBellyMat", (0.72, 0.86, 1.0), roughness=0.45)
    mat_saddle = make_mat("StagSaddleMat", (0.52, 0.16, 0.32), roughness=0.52)
    mat_gold = make_mat("StagGoldMat", (0.94, 0.76, 0.28), roughness=0.30, metallic=0.6)
    mat_antler = make_mat("StagAntlerMat", (0.42, 0.94, 1.0), roughness=0.16, emission=(0.35, 0.90, 1.0), emission_strength=2.0)

    # Torso & chest
    create_icosphere("StagTorso", 0.44, 3, (0.85, 1.75, 0.88), mat_coat, (0, 0.0, 1.02)).parent = stag_root
    create_icosphere("StagChest", 0.38, 2, (0.88, 0.95, 0.95), mat_belly, (0, 0.56, 1.06)).parent = stag_root
    # Saddle & golden trim
    create_beveled_box("StagSaddle", (0.64, 0.68, 0.16), 0.05, mat_saddle, (0, -0.02, 1.38)).parent = stag_root
    create_beveled_box("StagSaddleTrim", (0.68, 0.72, 0.06), 0.02, mat_gold, (0, -0.02, 1.33)).parent = stag_root

    # Graceful neck & head (facing +Y in Blender, which becomes +Z/-Z in glTF)
    create_lathe(
        "StagNeck",
        [(0.0, 0.0), (0.26, 0.04), (0.20, 0.36), (0.16, 0.72), (0.0, 0.78)],
        14,
        mat_coat,
        (0, 0.62, 1.16),
        (-0.42, 0, 0),
    ).parent = stag_root
    create_icosphere("StagHead", 0.22, 2, (0.82, 1.35, 0.85), mat_coat, (0, 0.98, 1.80), (0.18, 0, 0)).parent = stag_root
    create_icosphere("StagMuzzle", 0.13, 2, (0.80, 1.25, 0.78), mat_belly, (0, 1.18, 1.72), (0.22, 0, 0)).parent = stag_root
    create_icosphere("StagEyeL", 0.036, 1, (1, 1, 1), mat_antler, (-0.14, 1.04, 1.84)).parent = stag_root
    create_icosphere("StagEyeR", 0.036, 1, (1, 1, 1), mat_antler, (0.14, 1.04, 1.84)).parent = stag_root

    # Glowing Crystalline Antlers
    for side in (-1, 1):
        suffix = "L" if side < 0 else "R"
        create_lathe(
            f"StagAntlerMain{suffix}",
            [(0.045, 0.0), (0.032, 0.28), (0.022, 0.56), (0.0, 0.78)],
            8,
            mat_antler,
            (side * 0.12, 0.88, 1.94),
            (-0.28, side * 0.42, 0),
        ).parent = stag_root
        create_lathe(
            f"StagAntlerTine{suffix}",
            [(0.03, 0.0), (0.018, 0.22), (0.0, 0.36)],
            7,
            mat_antler,
            (side * 0.24, 0.82, 2.26),
            (0.32, side * 0.15, 0),
        ).parent = stag_root

    # Glowing tail
    create_lathe("StagTail", [(0.08, 0.0), (0.11, 0.16), (0.0, 0.34)], 8, mat_antler, (0, -0.78, 1.08), (1.15, 0, 0)).parent = stag_root

    # 4 Articulated Legs with hip pivots for galloping
    leg_defs = [
        ("StagLegFL", (-0.24, 0.48, 0.86)),
        ("StagLegFR", (0.24, 0.48, 0.86)),
        ("StagLegBL", (-0.24, -0.52, 0.86)),
        ("StagLegBR", (0.24, -0.52, 0.86)),
    ]
    for leg_name, loc in leg_defs:
        piv = create_empty(leg_name, loc, stag_root)
        create_lathe(
            f"{leg_name}Mesh",
            [(0.0, -0.84), (0.075, -0.84), (0.065, -0.42), (0.095, 0.0), (0.0, 0.04)],
            10,
            mat_coat,
        ).parent = piv
        create_lathe(
            f"{leg_name}Hoof",
            [(0.0, -0.86), (0.085, -0.86), (0.08, -0.74), (0.0, -0.74)],
            10,
            mat_antler,
        ).parent = piv

    export_glb(os.path.join(OUT_DIR, "mounts.glb"))


if __name__ == "__main__":
    build_wizard()
    build_pet()
    build_enemies()
    build_props()
    build_mounts()
    print("All GLB models generated successfully.")
