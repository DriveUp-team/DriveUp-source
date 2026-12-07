"""Persistent spatial index of directed MOCT links shared by incident and speed lookups."""
from concurrent.futures import Future
from contextlib import closing
from functools import lru_cache
from hashlib import sha256
from math import dist
from pathlib import Path
from struct import Struct
from tempfile import gettempdir
from threading import Lock, Thread
from time import monotonic
import getpass
import logging
import os
import sqlite3

import shapefile

from .its_link_matching import DirectedLink
from .its_traffic import TrafficUnavailable


POINT = Struct("<dd")
FIELDS = ["LINK_ID", "F_NODE", "T_NODE", "ROAD_RANK", "MAX_SPD"]


def dataset_version(directory):
    fingerprint = sha256(str(directory.resolve()).encode())
    for name in ("MOCT_LINK", "MOCT_NODE"):
        for ext in (".shp", ".shx", ".dbf", ".prj"):
            stat = (directory / (name + ext)).stat()
            fingerprint.update(f"/{stat.st_size}/{stat.st_mtime_ns}".encode())
    return fingerprint.hexdigest()


def build_index(directory, version, destination):
    """A single SQLite transaction publishes the index, even across worker restarts."""
    destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(destination, timeout=900)) as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM sqlite_master WHERE name='links'").fetchone():
            return destination
        db.execute("CREATE TABLE links(id INTEGER PRIMARY KEY, link TEXT, rank TEXT, speed REAL, points BLOB)")
        db.execute("CREATE VIRTUAL TABLE boxes USING rtree(id, minx, maxx, miny, maxy)")
        db.execute("CREATE TEMP TABLE nodes(id TEXT PRIMARY KEY, x REAL, y REAL) WITHOUT ROWID")
        with shapefile.Reader(str(directory / "MOCT_NODE"), encoding="cp949", encodingErrors="replace") as src:
            db.executemany("INSERT INTO nodes VALUES(?,?,?)", (
                (row.record["NODE_ID"], *row.shape.points[0]) for row in src.iterShapeRecords(fields=["NODE_ID"])
                if row.shape.points))
        with shapefile.Reader(str(directory / "MOCT_LINK"), encoding="cp949", encodingErrors="replace") as src:
            for row in src.iterShapeRecords(fields=FIELDS):
                record, shape = row.record, row.shape
                points = shape.points
                if len(points) < 2 or len(shape.parts) != 1:
                    continue
                endpoints = db.execute(
                    "SELECT a.x,a.y,b.x,b.y FROM nodes a,nodes b WHERE a.id=? AND b.id=?",
                    (record["F_NODE"], record["T_NODE"])).fetchone()
                if endpoints is None or endpoints[:2] == endpoints[2:]:
                    continue
                first, last = endpoints[:2], endpoints[2:]
                forward = max(dist(points[0], first), dist(points[-1], last))
                reverse = max(dist(points[-1], first), dist(points[0], last))
                if min(forward, reverse) > 30 or abs(forward - reverse) < 1:
                    continue
                oriented = points if forward < reverse else reversed(points)
                packed = b"".join(POINT.pack(*point) for point in oriented)
                oid = db.execute("INSERT INTO links(link,rank,speed,points) VALUES(?,?,?,?)",
                                 (str(record["LINK_ID"]), str(record["ROAD_RANK"]).strip(),
                                  record["MAX_SPD"], packed)).lastrowid
                x1, y1, x2, y2 = shape.bbox
                db.execute("INSERT INTO boxes VALUES(?,?,?,?,?)", (oid, x1, x2, y1, y2))
        if version != dataset_version(directory):
            raise TrafficUnavailable("Road network changed during indexing")
        db.commit()
    return destination


@lru_cache(maxsize=4)
def configured_index(directory):
    cache = os.getenv("DRIVEUP_ITS_INDEX_DIR")
    owner = sha256(getpass.getuser().encode()).hexdigest()[:12]
    state = os.getenv("DRIVEUP_STATE_DIR")
    default_cache = Path(state) / "its-index" if state else Path(gettempdir()) / ("driveup-its-" + owner)
    cache = Path(cache).resolve() if cache else default_cache.resolve()
    lock = Lock()
    version, pending, last_attempt = None, None, 0.

    def warm():
        nonlocal version, pending, last_attempt
        latest = dataset_version(directory)
        with lock:
            if version == latest and pending is not None:
                if not pending.done() or pending.exception() is None or monotonic() - last_attempt < 60:
                    return pending
            version, pending, last_attempt = latest, Future(), monotonic()
            future = pending

            def worker():
                try:
                    future.set_result(build_index(directory, latest, cache / ("v1-" + latest + ".sqlite")))
                except Exception as error:
                    logging.getLogger(__name__).warning("ITS road index unavailable (%s)", type(error).__name__)
                    future.set_exception(error)

            Thread(target=worker, name="its-road-index", daemon=True).start()
            return future

    try:
        warm()
    except OSError:
        pass  # An optional volume can be mounted after startup.

    def ready():
        try:
            return warm().result(timeout=0.25)
        except (TimeoutError, OSError, sqlite3.Error, shapefile.ShapefileException, ValueError):
            raise TrafficUnavailable("Road network index is not ready") from None

    return ready


def indexed_links(database, boxes):
    """Only hydrate geometry for links intersecting the requested route corridor."""
    links, ranks, limits = [], {}, {}
    seen = set()
    try:
        with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True)) as db:
            for x1, y1, x2, y2 in boxes:
                matches = db.execute("SELECT id FROM boxes WHERE minx<=? AND maxx>=? AND miny<=? AND maxy>=?",
                                     (x2, x1, y2, y1))
                for (oid,) in matches:
                    if oid in seen:
                        continue
                    seen.add(oid)
                    link, rank, speed, points = db.execute("SELECT link,rank,speed,points FROM links WHERE id=?",
                                                           (oid,)).fetchone()
                    links.append(DirectedLink(link, tuple(POINT.iter_unpack(points))))
                    ranks[link] = rank
                    if speed and speed > 0:
                        limits[link] = speed
    except sqlite3.Error:
        raise TrafficUnavailable("Road network index unavailable") from None
    return links, ranks, limits
