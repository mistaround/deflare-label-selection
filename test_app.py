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

    def test_vlm(self):
        self.api.post(
            "/api/label/" + str(self.a["id"]) + "?label=rejected"
        ).raise_for_status()

        def answer(decision):
            from unittest.mock import Mock

            response = Mock()
            response.json.return_value = {
                "choices": [
                    {
                        "message": {
                            "content": '{"decision":"' + decision + '","reason":"test"}'
                        }
                    }
                ]
            }
            return response

        with patch(
            "app.httpx.post",
            side_effect=[
                answer("present"),
                answer("accepted"),
                ValueError(),
                answer("no_flare"),
            ],
        ) as mock:
            self.run_job("both")
            self.assertEqual(app.jobs[self.d]["errors"], 1)
            self.run_job("vlm")
            self.assertEqual(mock.call_count, 4)
            self.assertEqual(
                len(mock.call_args_list[1].kwargs["json"]["messages"][0]["content"]), 3
            )
        a, b = app.items(self.d)
        self.assertEqual(a["label"], "rejected")
        self.assertEqual(a["metric"]["decision"], "unavailable")
        self.assertEqual(a["vlm"]["decision"], "accepted")
        self.assertEqual(b["vlm"]["decision"], "no_flare")
