import base64
import csv
import io
import json
import os
import shutil
import sqlite3
import threading
import time
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

import httpx
from fastapi import Body, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from pydantic import BaseModel, Field

import metrics

app = FastAPI()


@app.middleware("http")
async def same_origin(request: Request, call_next):
    origin = request.headers.get("origin")
    if (
        request.method == "POST"
        and origin
        and urlsplit(origin).netloc != request.headers.get("host")
    ):
        return Response(status_code=403)
    return await call_next(request)


Path("data").mkdir(exist_ok=True)
roots = [Path(p).resolve() for p in os.getenv("DATA_ROOTS", "data").split(":") if p]
states = {
    "accepted": ("present", "good"),
    "rejected": ("present", "bad"),
    "no_flare": ("absent", "not_applicable"),
    "uncertain": ("uncertain", "uncertain"),
    "invalid": ("uncertain", "not_applicable"),
    "pending": ("uncertain", "uncertain"),
}


@contextmanager
def db():
    c = sqlite3.connect(os.getenv("DB_PATH", "labels.sqlite"), timeout=20)
    c.row_factory = sqlite3.Row
    try:
        with c:
            yield c
    finally:
        c.close()


with db() as c:
    c.executescript("""
    CREATE TABLE IF NOT EXISTS datasets(id INTEGER PRIMARY KEY, name TEXT, src TEXT, gt TEXT);
    CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, dataset INTEGER, path TEXT,
      target TEXT, warning TEXT, label TEXT DEFAULT 'pending', note TEXT DEFAULT '',
      metric TEXT, vlm TEXT);
    CREATE INDEX IF NOT EXISTS by_dataset ON items(dataset);
    CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, item INTEGER, label TEXT, note TEXT);
    """)


def check(condition, message):
    if not condition:
        raise HTTPException(400, message)


def safe(p):
    path = Path(p).resolve()
    check(
        Path(p).is_absolute() and any(path.is_relative_to(r) for r in roots),
        "路径超出允许的数据目录",
    )
    return path


def folder(p):
    path = safe(p)
    check(path.is_dir(), "目录不存在")
    return path


@app.get("/api/info")
def info():
    with db() as c:
        return {
            "roots": roots,
            "datasets": [
                dict(r) for r in c.execute("SELECT * FROM datasets ORDER BY id DESC")
            ],
            "model": os.getenv("VLM_MODEL", ""),
            "endpoint": os.getenv("VLM_BASE_URL", ""),
        }


@app.get("/api/dirs")
def dirs(path: str):
    return sorted(
        str(p)
        for p in folder(path).iterdir()
        if not p.is_symlink() and p.is_dir() and not p.name.startswith(".")
    )


class Import(BaseModel):
    name: str
    src: str
    gt: str = ""
    suffix: str = Field("", pattern=r"^[^/]*$")
    recursive: bool = True
    save: bool = False


def picture(path):
    with Image.open(safe(path)) as im:
        return ImageOps.exif_transpose(im).convert("RGB")


@app.post("/api/import")
def scan(q: Import):
    src = folder(q.src)
    gt = folder(q.gt) if q.gt else None
    check(
        not gt or not (src.is_relative_to(gt) or gt.is_relative_to(src)),
        "原图和 GT 目录需分开",
    )
    rows = []
    for p in sorted(src.glob("**/*" if q.recursive else "*")):
        if (
            p.suffix.lower()
            not in {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".tiff", ".tif"}
            or not p.is_file()
        ):
            continue
        safe(p)
        rel = p.relative_to(src)
        dest = gt / rel.with_stem(rel.stem + q.suffix) if gt else None
        target = str(safe(dest)) if dest and dest.is_file() else None
        warning = "" if target else "缺少 GT"
        try:
            size = picture(p).size
            if target and picture(target).size != size:
                warning = "尺寸不匹配"
        except (OSError, ValueError, Image.DecompressionBombError):
            warning = "图像损坏"
        rows.append((str(rel), target, warning))
    check(rows, "未找到支持的图片")
    result = {
        "total": len(rows),
        "counts": Counter(w or "正常配对" for _, _, w in rows),
    }
    if q.save:
        with db() as c:
            d = c.execute(
                "INSERT INTO datasets(name,src,gt) VALUES(?,?,?)",
                (q.name or src.name, str(src), q.gt),
            ).lastrowid
            c.executemany(
                "INSERT INTO items(dataset,path,target,warning) VALUES(?,?,?,?)",
                ((d, *r) for r in rows),
            )
            result["id"] = d
    return result


def items(d):
    with db() as c:
        rows = [
            dict(r)
            for r in c.execute("SELECT * FROM items WHERE dataset=? ORDER BY id", (d,))
        ]
    for r in rows:
        for key in ("metric", "vlm"):
            r[key] = json.loads(r[key] or "null")
        r["flare_presence"], r["gt_quality"] = states[r["label"]]
    return rows


jobs = {}
lock = threading.Lock()


@app.get("/api/status/{d}")
def status(d: int):
    return jobs.get(d)


@app.get("/api/list/{d}")
def listing(d: int):
    return {"rows": items(d), "job": jobs.get(d)}


def original(r):
    with db() as c:
        src = c.execute(
            "SELECT src FROM datasets WHERE id=?", (r["dataset"],)
        ).fetchone()[0]
    return safe(Path(src) / r["path"])


@app.get("/api/image/{i}")
def image(i: int, gt: bool = False, thumb: bool = False):
    with db() as c:
        r = c.execute("SELECT * FROM items WHERE id=?", (i,)).fetchone()
    check(r and (not gt or r["target"]), "无图片")
    try:
        im = picture(r["target"] if gt else original(r))
    except (OSError, ValueError, Image.DecompressionBombError):
        raise HTTPException(422, "图片读取失败")
    if thumb:
        im.thumbnail((144, 100))
    buf = io.BytesIO()
    im.save(buf, "JPEG" if thumb else "PNG")
    return Response(
        buf.getvalue(),
        "image/jpeg" if thumb else "image/png",
        headers={"Cache-Control": "private, max-age=120"},
    )


@app.post("/api/label/{i}")
def label(i: int, label: str, note: str = Body("", embed=True, max_length=4096)):
    check(label in states, "分类无效")
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        r = c.execute("SELECT * FROM items WHERE id=?", (i,)).fetchone()
        check(r and (label not in ("accepted", "rejected") or r["target"]), "需配对 GT")
        check(label != "accepted" or not r["warning"], "异常配对无法保留")
        c.execute(
            "INSERT INTO history(item,label,note) VALUES(?,?,?)",
            (i, r["label"], r["note"]),
        )
        c.execute("UPDATE items SET label=?,note=? WHERE id=?", (label, note, i))


@app.post("/api/undo/{d}")
def undo(d: int):
    with db() as c:
        c.execute("BEGIN IMMEDIATE")
        r = c.execute(
            "SELECT h.* FROM history h JOIN items i ON i.id=h.item WHERE i.dataset=? ORDER BY h.id DESC LIMIT 1",
            (d,),
        ).fetchone()
        check(r, "没有可撤销的标注")
        c.execute(
            "UPDATE items SET label=?,note=? WHERE id=?",
            (r["label"], r["note"], r["item"]),
        )
        c.execute("DELETE FROM history WHERE id=?", (r["id"],))
        return r["item"]


class Run(BaseModel):
    stage: Literal["metric", "vlm", "both"]
    threshold: float = Field(0.5, ge=0, le=1)
    prompt: str = ""
    model: str = ""
    resume: bool = True
    scope: Literal["all", "pending", "review"] = "pending"


def ask(images, instruction, q):
    content = [
        {
            "type": "text",
            "text": q.prompt
            + "\n"
            + instruction
            + ' 仅输出 JSON {"decision":"...","reason":"中文原因"}',
        }
    ]
    for im in images:
        preview = im.copy()
        preview.thumbnail((1280, 1280))
        buf = io.BytesIO()
        preview.save(buf, "JPEG", quality=93)
        url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
        content.append({"type": "image_url", "image_url": {"url": url}})
    headers = {}
    if os.getenv("VLM_API_KEY"):
        headers["Authorization"] = "Bearer " + os.environ["VLM_API_KEY"]
    res = httpx.post(
        os.environ["VLM_BASE_URL"].rstrip("/") + "/chat/completions",
        json={"model": q.model, "messages": [{"role": "user", "content": content}]},
        headers=headers,
        timeout=90,
    )
    res.raise_for_status()
    raw = res.json()["choices"][0]["message"]["content"]
    obj = json.loads(raw[raw.index("{") : raw.rindex("}") + 1])
    return {k: str(obj[k]) for k in ("decision", "reason")}


def classify(a, b, q):
    det = ask(
        [a],
        "判断镜头散射光晕、鬼影，排除正常灯光和反射。decision 取 present/no_flare/uncertain。",
        q,
    )
    if det["decision"] not in ("present", "no_flare", "uncertain"):
        raise ValueError()
    if det["decision"] != "present":
        return det
    if b is None:
        return {
            "decision": "uncertain",
            "reason": "有光晕但无可评估 GT",
            "detection": det,
        }
    result = ask(
        [a, b],
        "图一为原图，图二为去光晕 GT。检查残留、光源损伤、偏色、内容变化及伪影。decision 取 accepted/rejected/uncertain。",
        q,
    )
    if result["decision"] not in ("accepted", "rejected", "uncertain"):
        raise ValueError()
    return dict(**result, detection=det)


def worker(d, q, status):
    try:
        rows = [
            r
            for r in items(d)
            if q.scope == "all"
            or (q.scope == "pending" and r["label"] == "pending")
            or (q.scope == "review" and r["label"] == "uncertain")
        ]
        status["total"] = len(rows)
        for r in rows:
            if status.get("stop"):
                break
            for stage in ["metric", "vlm"] if q.stage == "both" else [q.stage]:
                params = (
                    {"threshold": q.threshold}
                    if stage == "metric"
                    else {
                        "model": q.model,
                        "prompt": q.prompt,
                        "endpoint": os.getenv("VLM_BASE_URL"),
                    }
                )
                old = r[stage] or {}
                if (
                    q.resume
                    and old.get("params") == params
                    and "error" not in old
                    and old.get("decision") != "unavailable"
                ):
                    continue
                try:
                    a = picture(original(r))
                    b = picture(r["target"]) if not r["warning"] else None
                    result = (
                        metrics.evaluate(a, b, q.threshold)
                        if stage == "metric"
                        else classify(a, b, q)
                    )
                except Exception as ex:  # noqa: BLE001 - isolate plugin errors in the background job
                    result = {"error": type(ex).__name__, "decision": "error"}
                    status["errors"] += 1
                with db() as c:
                    c.execute(
                        f"UPDATE items SET {stage}=? WHERE id=?",
                        (json.dumps(dict(**result, params=params)), r["id"]),
                    )
            status["done"] += 1
    except Exception as ex:  # noqa: BLE001 - isolate plugin errors in the background job
        status["failure"] = type(ex).__name__
    finally:
        status["running"] = False


@app.post("/api/run/{d}")
def run(d: int, q: Run):
    if q.stage != "metric":
        check(
            q.model and os.getenv("VLM_BASE_URL"),
            "请在服务端配置 VLM_BASE_URL 并指定模型",
        )
    with lock:
        check(not jobs.get(d, {}).get("running"), "任务运行中")
        status = jobs[d] = {"running": True, "done": 0, "total": 0, "errors": 0}
        threading.Thread(target=worker, args=(d, q, status), daemon=True).start()


@app.post("/api/stop/{d}")
def stop(d: int):
    if d in jobs:
        jobs[d]["stop"] = True


class Export(BaseModel):
    out: str
    mode: Literal["manifest", "copy", "link"]
    clean: Literal["original", "pair", "identity"]


@app.post("/api/export/{d}")
def export(d: int, q: Export):
    rows = items(d)
    check(rows, "空数据集")
    root = safe(q.out)
    with db() as c:
        dataset = c.execute("SELECT * FROM datasets WHERE id=?", (d,)).fetchone()
    for p in (dataset["src"], dataset["gt"]):
        check(not p or not root.is_relative_to(safe(p)), "导出目录不能位于源目录内")
    dest = root / f"selection-{d}-{time.time_ns()}"
    dest.mkdir(parents=True)
    with (
        (dest / "metadata.jsonl").open("w") as meta,
        (dest / "annotations.csv").open("w") as f,
    ):
        writer = csv.writer(f)
        writer.writerow(["input", "gt", "label", "note"])
        for r in rows:
            src = original(r)
            target = safe(r["target"]) if r["target"] else None
            if r["label"] == "no_flare" and q.clean != "pair":
                target = src if q.clean == "identity" else None
            r.update(input=str(src), export_gt=str(target) if target else None)
            print(json.dumps(r, ensure_ascii=False), file=meta)
            writer.writerow([src, target, r["label"], r["note"]])
            if q.mode == "manifest" or r["label"] == "pending":
                continue
            for side, path in (("input", src), ("gt", target)):
                if path:
                    dst = dest / r["label"] / side / r["path"]
                    dst.parent.mkdir(exist_ok=True, parents=True)
                    if q.mode == "link":
                        dst.symlink_to(path)
                    else:
                        shutil.copyfile(path, dst)
    (dest / "statistics.json").write_text(json.dumps(Counter(r["label"] for r in rows)))
    return str(dest)


app.mount("/", StaticFiles(directory="dist", html=True, check_dir=False))
