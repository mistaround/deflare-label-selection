import tempfile
import os
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from fastapi.testclient import TestClient

tmp = tempfile.TemporaryDirectory()
root = Path(tmp.name)
os.environ.update(
    DATA_ROOTS=str(root),
    DB_PATH=str(root / "test.sqlite"),
    VLM_BASE_URL="http://mock/v1",
)
import app


class Workflow(unittest.TestCase):
    def setUp(self):
        self.api = TestClient(app.app)
        for group, count in (("input", 2), ("gt", 1)):
            folder = root / group
            folder.mkdir(exist_ok=True)
            for i in range(count):
                Image.new("RGB", (64, 32)).save(folder / f"{i}.png")
        result = self.api.post(
            "/api/import",
            json=dict(
                src=str(root / "input"), gt=str(root / "gt"), name="test", save=True
            ),
        ).json()
        self.assertEqual(result["counts"], {"正常配对": 1, "缺少 GT": 1})
        self.d = result["id"]
        self.a, self.b = app.items(self.d)

    def test_paths(self):
        (root / "outside").symlink_to("/etc")
        self.assertEqual(
            self.api.get(
                "/api/dirs", params=dict(path=str(root / "outside"))
            ).status_code,
            400,
        )
        self.assertEqual(
            self.api.post(
                f"/api/export/{self.d}",
                json=dict(out=str(root / "input"), mode="copy", clean="pair"),
            ).status_code,
            400,
        )

    def test_labels(self):
        url = "/api/label/" + str(self.b["id"])
        self.assertEqual(self.api.post(url + "?label=accepted").status_code, 400)
        self.api.post(url + "?label=no_flare").raise_for_status()
        dest = Path(
            self.api.post(
                f"/api/export/{self.d}",
                json=dict(out=str(root / "out"), mode="copy", clean="identity"),
            ).json()
        )
        self.assertEqual(
            (dest / "no_flare/gt/1.png").read_bytes(),
            (root / "input/1.png").read_bytes(),
        )
        self.api.post(f"/api/undo/{self.d}").raise_for_status()
        self.assertEqual(app.items(self.d)[1]["label"], "pending")

    def run_job(self, stage):
        self.api.post(
            f"/api/run/{self.d}", json=dict(stage=stage, model="mock", scope="all")
        ).raise_for_status()
        for _ in range(100):
            if not app.jobs[self.d]["running"]:
                return
            time.sleep(0.02)
        self.fail("timeout")

    def multi(self):
        for i, level in enumerate([255, None, 200, 60]):
            path = root / f"candidate{i}"
            path.mkdir(exist_ok=True)
            if level is not None:
                Image.new("RGB", (64, 32), (level,) * 3).save(path / "0.png")
        lq = root / "lq"
        lq.mkdir(exist_ok=True)
        Image.new("RGB", (64, 32), "white").save(lq / "0.png")
        self.d = self.api.post(
            "/api/import",
            json=dict(
                src=str(lq),
                gts=[str(root / f"candidate{i}") for i in range(4)],
                name="multi",
                save=True,
            ),
        ).json()["id"]
        return app.items(self.d)[0]["id"]

    def test_ranking_and_override(self):
        i = self.multi()
        with patch("app.httpx.post", return_value=answer("accepted", 2)) as mock:
            app.worker(
                self.d,
                app.Run(stage="both", model="mock", threshold=0.1, max_gap=0.2),
                dict(errors=0, done=0),
            )
            content = mock.call_args.kwargs["json"]["messages"][0]["content"]
            self.assertEqual(
                [v["text"] for v in content[1:] if v["type"] == "text"],
                ["LQ", "GT index=2", "GT index=3"],
            )
            self.assertEqual(sum(v["type"] == "image_url" for v in content), 3)
        r = app.items(self.d)[0]
        self.assertEqual(r["vlm"]["best_index"], 2)
        self.assertEqual(r["metric"]["best_index"], 2)
        self.assertEqual(r["label"], "pending")
        url = f"/api/label/{i}?label=accepted&selected="
        self.assertEqual(self.api.post(url + "1").status_code, 400)
        self.api.post(url + "3").raise_for_status()
        self.api.post(url + "0").raise_for_status()
        self.api.post(f"/api/undo/{self.d}").raise_for_status()
        self.assertEqual(app.items(self.d)[0]["selected"], 3)
        out = self.api.post(
            f"/api/export/{self.d}",
            json=dict(out=str(root / "output"), mode="copy", clean="original"),
        ).json()
        self.assertEqual(
            (Path(out) / "accepted/gt/0.png").read_bytes(),
            (root / "candidate3/0.png").read_bytes(),
        )
        with patch("app.httpx.post") as mock:
            app.worker(
                self.d,
                app.Run(stage="both", scope="all", threshold=1),
                dict(errors=0, done=0),
            )
            mock.assert_not_called()
        r = app.items(self.d)[0]
        self.assertEqual(r["vlm"]["decision"], "uncertain")
        self.assertEqual(r["selected"], 3)

    def test_invalid_index_and_retry(self):
        self.multi()
        with patch(
            "app.httpx.post",
            side_effect=[answer("accepted", 1), answer("uncertain", None)],
        ) as mock:
            self.run_job("both")
            self.assertEqual(app.jobs[self.d]["errors"], 1)
            self.run_job("vlm")
            self.run_job("vlm")
            self.assertEqual(mock.call_count, 2)
        self.assertIsNone(app.items(self.d)[0]["vlm"]["best_index"])

    def test_relative_gap(self):
        self.multi()
        app.worker(
            self.d, app.Run(stage="metric", max_gap=0.01), dict(errors=0, done=0)
        )
        r = app.items(self.d)[0]
        self.assertEqual([x["index"] for x in app.finalists_for(r)], [2])
        self.assertAlmostEqual(r["metric"]["scores"][0]["delta"], 55 / 95)

    def test_no_flare(self):
        with patch("app.httpx.post", return_value=answer("no_flare", None)):
            self.run_job("both")
        self.assertEqual(
            [r["vlm"]["decision"] for r in app.items(self.d)], ["no_flare", "no_flare"]
        )


def answer(decision, index):
    import json
    from unittest.mock import Mock

    response = Mock()
    response.json.return_value = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        dict(decision=decision, best_index=index, reason="test")
                    )
                }
            }
        ]
    }
    return response
