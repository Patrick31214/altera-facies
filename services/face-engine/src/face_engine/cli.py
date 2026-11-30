"""Command line: serve the API, export OpenAPI, verify/convert the FLAME file, sign requests, make demo inputs."""

from __future__ import annotations

import argparse
import json
import logging
import sys
import time
from pathlib import Path


def _cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn  # noqa: PLC0415

    from face_engine.api.app import create_app  # noqa: PLC0415
    from face_engine.config import get_settings  # noqa: PLC0415
    from face_engine.logging_setup import configure_logging  # noqa: PLC0415
    from face_engine.morphable.flame import ModelIntegrityError, ModelNotInstalledError  # noqa: PLC0415
    from face_engine.runtime import load_model  # noqa: PLC0415

    settings = get_settings()
    configure_logging(settings.log_level)
    try:
        load_model(settings)  # fail fast with one clear line naming the missing or wrong file
    except (ModelNotInstalledError, ModelIntegrityError) as exc:
        logging.getLogger("face_engine").error(str(exc))
        return 2
    uvicorn.run(
        create_app(settings),
        host=args.host,
        port=args.port,
        log_config=None,
        access_log=False,
        proxy_headers=False,
        server_header=False,
        timeout_graceful_shutdown=30,
    )
    return 0


def openapi_document() -> dict[str, object]:
    from face_engine.api.app import create_app  # noqa: PLC0415

    return create_app(None).openapi()


def _cmd_openapi(args: argparse.Namespace) -> int:
    text = json.dumps(openapi_document(), indent=2, sort_keys=True, ensure_ascii=False) + "\n"
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 0


def _cmd_flame_verify(args: argparse.Namespace) -> int:
    from face_engine.morphable.flame import load_flame, sha256_file  # noqa: PLC0415

    path = Path(args.path)
    digest = sha256_file(path)
    model = load_flame(path, digest)
    print(
        json.dumps(
            {
                "sha256": digest,
                "vertices": model.n_vertices,
                "faces": len(model.faces),
                "shapeComponents": model.n_shape,
                "expressionComponents": model.n_expr,
                "set": f"FACE_ENGINE_FLAME_MODEL_SHA256={digest}",
            },
            indent=2,
        )
    )
    return 0


def _cmd_flame_convert(args: argparse.Namespace) -> int:
    from face_engine.morphable.flame import convert_to_npz  # noqa: PLC0415

    print(convert_to_npz(Path(args.source), Path(args.target)))
    return 0


def _cmd_sign(args: argparse.Namespace) -> int:
    import os  # noqa: PLC0415

    from face_engine.api.auth import signature  # noqa: PLC0415

    key = os.environ.get("FACE_ENGINE_HMAC_KEY", "").encode()
    if not key:
        print("FACE_ENGINE_HMAC_KEY is not set", file=sys.stderr)
        return 2
    body = Path(args.body).read_bytes() if args.body else b""
    ts = str(int(time.time()))
    print(f"X-AF-Timestamp: {ts}")
    print(f"X-AF-Signature: {signature(key, ts, args.method, args.path, body)}")
    return 0


def _cmd_synth(args: argparse.Namespace) -> int:
    """Write demonstration inputs rendered from the synthetic development model (never patient data)."""
    import io  # noqa: PLC0415

    import numpy as np  # noqa: PLC0415
    from PIL import Image  # noqa: PLC0415

    from face_engine.geometry.camera import FRONT_VIEW_ROTATION, Intrinsics, Pose  # noqa: PLC0415
    from face_engine.geometry.rotation import rotation_from_euler_yxz_degrees  # noqa: PLC0415
    from face_engine.morphable.assets import assets_for  # noqa: PLC0415
    from face_engine.morphable.synthetic import build_synthetic_model  # noqa: PLC0415
    from face_engine.render.afscan_synth import make_scan_package  # noqa: PLC0415
    from face_engine.render.synthetic import paint_synthetic_texture, render_view  # noqa: PLC0415

    out = Path(args.output)
    out.mkdir(parents=True, exist_ok=True)
    model = build_synthetic_model()
    assets = assets_for(model)
    tex = paint_synthetic_texture(model, assets, 1024)
    betas = np.random.default_rng(args.seed).normal(0.0, 0.8, model.n_shape)
    verts = model.shaped(betas)
    K = Intrinsics.from_focal_35mm(26.0, 1440, 1920)
    for label, yaw in (("front", 0.0), ("left", -40.0), ("right", 40.0)):
        R = FRONT_VIEW_ROTATION @ rotation_from_euler_yxz_degrees(yaw, 2.0, 0.0)
        view = render_view(
            verts, model.faces, model.uv.coords, model.uv.faces, tex, K, Pose(R, np.array([0, 0, 0.45]))
        )
        exif = Image.Exif()
        exif.get_ifd(0x8769)[0xA405] = 26
        buf = io.BytesIO()
        Image.fromarray(view.image).save(buf, format="JPEG", quality=95, exif=exif.tobytes())
        (out / f"{label}.jpg").write_bytes(buf.getvalue())
    (out / "scan.afscan").write_bytes(make_scan_package(assets, verts, tex))
    print(str(out))
    return 0


def _cmd_ar_pack(args: argparse.Namespace) -> int:
    import hashlib  # noqa: PLC0415

    from face_engine.anatomy.ar_pack import LayerNotInstalledError, ar_pack_bytes  # noqa: PLC0415
    from face_engine.config import get_settings  # noqa: PLC0415
    from face_engine.runtime import load_context  # noqa: PLC0415

    settings = get_settings()
    size = int(args.size or settings.ar_texture_size)
    if size & (size - 1) or not 256 <= size <= 4096:
        print("--size must be a power of two between 256 and 4096", file=sys.stderr)
        return 2
    ctx = load_context(settings)
    try:
        if ctx.anatomy is None:
            raise LayerNotInstalledError(args.layer)
        data = ar_pack_bytes(ctx.assets, ctx.anatomy, args.layer, size)
    except LayerNotInstalledError:
        print(f"layer_not_installed: {args.layer} is not in the installed anatomy pack", file=sys.stderr)
        return 2
    Path(args.output).write_bytes(data)
    print(
        json.dumps(
            {"output": str(args.output), "sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data)}
        )
    )
    return 0


def _converter_assets() -> object:
    from face_engine.config import ModelSettings  # noqa: PLC0415
    from face_engine.morphable.assets import assets_for  # noqa: PLC0415
    from face_engine.runtime import load_model  # noqa: PLC0415

    return assets_for(load_model(ModelSettings()))


def _conversion_failed(exc: Exception, locale: str) -> int:
    from face_engine.convert.scene import SceneError  # noqa: PLC0415
    from face_engine.i18n import t  # noqa: PLC0415

    assert isinstance(exc, SceneError)
    print(f"{exc.code}: {t(f'convert.{exc.code}', locale, **exc.params)}", file=sys.stderr)
    return 2


def _cmd_convert_head(args: argparse.Namespace) -> int:
    from face_engine.convert.head import convert_head  # noqa: PLC0415
    from face_engine.convert.scene import SceneError  # noqa: PLC0415
    from face_engine.morphable.assets import ModelAssets  # noqa: PLC0415

    assets = _converter_assets()
    assert isinstance(assets, ModelAssets)
    try:
        report = convert_head(
            Path(args.input),
            args.id,
            Path(args.licence),
            Path(args.output),
            assets=assets,
            zip_path=Path(args.zip) if args.zip else None,
            scale=args.scale,
            landmarks=Path(args.landmarks) if args.landmarks else None,
            texture_size=args.texture_size,
            normal_map=args.normal_map,
        )
    except SceneError as exc:
        return _conversion_failed(exc, args.locale)
    summary = {k: report[k] for k in ("headId", "placement", "landmarks", "fit", "residuals", "texture")}
    print(json.dumps(summary, indent=2))
    return 0


def _cmd_convert_anatomy(args: argparse.Namespace) -> int:
    from face_engine.convert.anatomy import convert_anatomy  # noqa: PLC0415
    from face_engine.convert.scene import SceneError  # noqa: PLC0415
    from face_engine.morphable.assets import ModelAssets  # noqa: PLC0415

    assets = _converter_assets()
    assert isinstance(assets, ModelAssets)
    try:
        report = convert_anatomy(
            Path(args.input),
            Path(args.mapping),
            Path(args.output),
            assets=assets,
            zip_path=Path(args.zip) if args.zip else None,
            scale=args.scale,
            landmarks=Path(args.landmarks) if args.landmarks else None,
        )
    except SceneError as exc:
        return _conversion_failed(exc, args.locale)
    summary = {k: report[k] for k in ("packId", "placement", "landmarks", "skinRegistration", "anchors")}
    summary["structures"] = [
        {k: s[k] for k in ("id", "layer", "vertices", "pushedInside", "depthBelowSkinMm")}
        for s in report["structures"]
    ]
    print(json.dumps(summary, indent=2))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="face-engine")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("serve", help="run the HTTP API")
    p.add_argument("--host", default="0.0.0.0")  # noqa: S104 - container network
    p.add_argument("--port", type=int, default=8080)
    p.set_defaults(func=_cmd_serve)
    p = sub.add_parser("openapi", help="print the OpenAPI document")
    p.add_argument("--output")
    p.set_defaults(func=_cmd_openapi)
    p = sub.add_parser("flame-verify", help="check a FLAME 2023 Open file and print its SHA-256")
    p.add_argument("path")
    p.set_defaults(func=_cmd_flame_verify)
    p = sub.add_parser("flame-convert", help="convert the FLAME pickle to a pickle-free .npz")
    p.add_argument("source")
    p.add_argument("target")
    p.set_defaults(func=_cmd_flame_convert)
    p = sub.add_parser("sign", help="print service signature headers for a request")
    p.add_argument("method")
    p.add_argument("path")
    p.add_argument("--body")
    p.set_defaults(func=_cmd_sign)
    p = sub.add_parser("synth", help="write synthetic demo inputs (photos and a .afscan)")
    p.add_argument("output")
    p.add_argument("--seed", type=int, default=3)
    p.set_defaults(func=_cmd_synth)
    p = sub.add_parser("ar-pack", help="bake one installed anatomy layer into an AR pack (mediapipe_face_v1)")
    p.add_argument("--layer", required=True)
    p.add_argument("--output", required=True)
    p.add_argument(
        "--size", type=int, help="texture size (power of two; default FACE_ENGINE_AR_TEXTURE_SIZE)"
    )
    p.set_defaults(func=_cmd_ar_pack)
    p = sub.add_parser(
        "convert-head",
        help="convert a licensed textured head scan (OBJ, glTF/GLB, FBX) to an af-builtin-head v1",
    )
    p.add_argument("input", help="the head mesh (OBJ with its MTL and textures, glTF/GLB, or FBX)")
    p.add_argument("--id", required=True, choices=("model_female", "model_male"))
    p.add_argument("--licence", required=True, help="licence.json: id, commercialUse: true, attribution")
    p.add_argument("--output", required=True, help="directory; the head is written to <output>/<id>/")
    p.add_argument("--zip", help="also write the installable archive (PUT /v1/admin/builtin-heads/{id})")
    p.add_argument("--scale", type=float, help="metres per file unit (default: detected)")
    p.add_argument("--landmarks", help="manual 3D landmark correspondences (JSON) when detection fails")
    p.add_argument("--texture-size", type=int, default=2048)
    p.add_argument("--normal-map", action="store_true", help="also bake a tangent-space normal map")
    p.add_argument("--locale", default="pt-BR", choices=("pt-BR", "en", "es"))
    p.set_defaults(func=_cmd_convert_head)
    p = sub.add_parser(
        "convert-anatomy",
        help="convert a licensed anatomy model (glTF/GLB, OBJ, FBX) to an af-anatomy-pack v1",
    )
    p.add_argument("input", help="the vendor model: one node per structure plus the vendor's skin")
    p.add_argument(
        "--mapping", required=True, help="mapping JSON (skin node, structures, anchors, pack, licence)"
    )
    p.add_argument("--output", required=True, help="pack directory (usable as FACE_ENGINE_ANATOMY_DIR)")
    p.add_argument("--zip", help="also write the installable archive (PUT /v1/admin/anatomy-pack)")
    p.add_argument("--scale", type=float, help="metres per file unit (default: detected from the skin)")
    p.add_argument("--landmarks", help="manual 3D landmarks on the vendor skin (JSON) when detection fails")
    p.add_argument("--locale", default="pt-BR", choices=("pt-BR", "en", "es"))
    p.set_defaults(func=_cmd_convert_anatomy)
    args = parser.parse_args(argv)
    result: int = args.func(args)
    return result


if __name__ == "__main__":
    raise SystemExit(main())
