"""Package or verify the Windows-built DriveUp release for a Linux host."""
import argparse
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import tarfile
import tempfile


ROOT = Path(__file__).resolve().parents[1]
ARCHIVE_NAME = "DriveUp-Oracle-20261118.tar.gz"
MANIFEST = "RELEASE-MANIFEST.sha256"
PROVENANCE = "RELEASE-PROVENANCE.json"
RELEASE_PROVENANCE = {
    "release_date": "2026-11-18",
    "main_base": "6657c64f8e752ac1292eed517efdd885c567f461",
    "source": "codex/aws-oracle-integration-20261118 worktree",
    "aws_handoff": {
        "archive": "DriveUp-AWS-Oracle-Handoff-20261117-220016.zip",
        "archive_sha256": "23e8cc7b85520247f4af7ba3f8200801aa3d0e61e4bf4e411679bebe80cd9156",
        "snapshot_sha256": "bcc1f7f0f9a23071d600e1dd5daa958b06550de110cda399669a8c9dd07623bc",
        "collected_utc": "2026-11-17T13:00:20.077011+00:00",
    },
}
REQUIRED = (
    "backend/app/__init__.py",
    "backend/app/main.py",
    "backend/app/static/index.html",
    "backend/pyproject.toml",
    "backend/uv.lock",
    "scripts/run_navigation_test_server.py",
    "scripts/run_shared_web.py",
    "deploy/its.env.example",
    "deploy/launch.py",
    "deploy/ngrok-team-policy.json",
    "deploy/ngrok.yml.example",
    "deploy/package_release.py",
    "deploy/runtime.env.example",
    "deploy/start-tunnel.sh",
    "deploy/team_web.py",
    "deploy/web.env.example",
    "deploy/systemd/driveup-tunnel.service",
    "deploy/systemd/driveup@.service",
    "deploy/systemd/driveup@apk.service.d/40-guest-preview.conf",
    "deploy/systemd/driveup@guest.service.d/its-experiment.conf",
    "deploy/systemd/driveup@member.service.d/its-experiment.conf",
    "deploy/systemd/driveup@web.service.d/40-guest-preview.conf",
    "frontend/dist/index.html",
)
ASSET_SUFFIXES = {".css", ".js", ".png", ".svg", ".webp", ".woff", ".woff2"}


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def git_object_id(value: str) -> str:
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", value, flags=re.ASCII | re.IGNORECASE):
        raise ValueError("A Git object ID must be a full 40- or 64-digit hexadecimal hash")
    return value.lower()


def allowed(name: str) -> bool:
    path = PurePosixPath(name)
    if path.as_posix() != name or path.is_absolute() or ".." in path.parts or "\\" in name:
        return False
    if name in REQUIRED or name == PROVENANCE:
        return True
    if path.parent == PurePosixPath("backend/app"):
        return path.suffix == ".py" and not path.name.startswith(".")
    return (
        path.is_relative_to("frontend/dist/assets")
        and path.suffix in ASSET_SUFFIXES
        and all(not part.startswith(".") and part != "__pycache__" for part in path.parts)
    )


def check_source_path(path: Path, *, directory: bool = False) -> None:
    expected_kind = path.is_dir() if directory else path.is_file()
    if not expected_kind or path.is_symlink() or path.resolve() != path:
        raise ValueError(f"Missing, non-regular or linked release input: {path.relative_to(ROOT)}")


def release_inputs(*, source_commit: str | None = None, source_tree: str | None = None) -> dict[str, bytes]:
    provenance = RELEASE_PROVENANCE
    if source_commit is not None or source_tree is not None:
        git_source = {
            name: git_object_id(value)
            for name, value in (("commit", source_commit), ("tree", source_tree))
            if value is not None
        }
        provenance = {
            "source": "Git checkout",
            "git": git_source,
            "aws_handoff": RELEASE_PROVENANCE["aws_handoff"],
        }

    app = ROOT / "backend/app"
    assets = ROOT / "frontend/dist/assets"
    check_source_path(app, directory=True)
    check_source_path(assets, directory=True)
    names = set(REQUIRED)
    names.update(path.relative_to(ROOT).as_posix() for path in app.glob("*.py"))
    for path in assets.rglob("*"):
        if path.is_dir() and not path.is_symlink():
            check_source_path(path, directory=True)
            continue
        name = path.relative_to(ROOT).as_posix()
        if not allowed(name):
            raise ValueError(f"Unexpected release asset: {name}")
        names.add(name)
    if not any(name.startswith("frontend/dist/assets/") for name in names):
        raise ValueError("The frontend build has no assets")

    files = {}
    for name in sorted(names):
        if not allowed(name):
            raise ValueError(f"Unexpected release input: {name}")
        path = ROOT / name
        check_source_path(path)
        data = path.read_bytes()
        if path.suffix == ".sh" and b"\r" in data:
            raise ValueError(f"Shell script must use LF line endings: {name}")
        files[name] = data
    files[PROVENANCE] = (json.dumps(provenance, indent=2) + "\n").encode("utf-8")
    return files


def verify_archive(path: Path) -> dict:
    # Read the complete GZip stream so CRC verification includes the footer.
    with gzip.open(path, "rb") as stream:
        uncompressed = stream.read()
    with tarfile.open(fileobj=io.BytesIO(uncompressed), mode="r:") as archive:
        members = archive.getmembers()
        names = {member.name for member in members}
        if len(members) != len(names) or not all(
            member.isfile() and (allowed(member.name) or member.name == MANIFEST)
            for member in members
        ):
            raise ValueError("Unexpected archive path, duplicate or non-regular member")
        if not set(REQUIRED) | {PROVENANCE, MANIFEST} <= names:
            raise ValueError("Archive is missing required release files")
        if not any(name.startswith("frontend/dist/assets/") for name in names):
            raise ValueError("Archive has no frontend assets")

        manifest = archive.extractfile(MANIFEST).read().decode("utf-8")
        expected = {}
        for line in manifest.splitlines():
            digest, name = line.split("  ", 1)
            if name in expected:
                raise ValueError(f"Duplicate manifest entry: {name}")
            expected[name] = digest
        if set(expected) != names - {MANIFEST}:
            raise ValueError("Archive contents do not match the release manifest")
        for name, digest in expected.items():
            if sha256(archive.extractfile(name).read()) != digest:
                raise ValueError(f"SHA-256 mismatch: {name}")
    return {"archive": str(path), "sha256": sha256(path.read_bytes()), "files": len(members)}


def package(path: Path, *, source_commit: str | None = None, source_tree: str | None = None) -> dict:
    files = release_inputs(source_commit=source_commit, source_tree=source_tree)
    files[MANIFEST] = "".join(f"{sha256(data)}  {name}\n" for name, data in sorted(files.items())).encode("utf-8")
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as output:
        temporary = Path(output.name)
        try:
            with gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as compressed:
                with tarfile.open(fileobj=compressed, mode="w", format=tarfile.USTAR_FORMAT) as archive:
                    for name, data in sorted(files.items()):
                        info = tarfile.TarInfo(name)
                        info.size = len(data)
                        info.mode = 0o755 if name.endswith(".sh") else 0o644
                        archive.addfile(info, io.BytesIO(data))
            output.close()
            result = verify_archive(temporary)
            os.replace(temporary, path)
        finally:
            output.close()
            temporary.unlink(missing_ok=True)
    result["archive"] = str(path)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    operation = parser.add_mutually_exclusive_group()
    operation.add_argument("--output", type=Path, default=ROOT / "share" / ARCHIVE_NAME)
    operation.add_argument("--verify", type=Path, metavar="ARCHIVE")
    parser.add_argument("--source-commit", type=git_object_id, metavar="SHA", help="Record the source Git commit")
    parser.add_argument("--source-tree", type=git_object_id, metavar="SHA", help="Record the source Git tree")
    args = parser.parse_args()
    if args.verify is not None:
        if args.source_commit is not None or args.source_tree is not None:
            parser.error("--source-commit and --source-tree apply only when creating a release")
        result = verify_archive(args.verify.resolve())
    else:
        result = package(args.output.resolve(), source_commit=args.source_commit, source_tree=args.source_tree)
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
