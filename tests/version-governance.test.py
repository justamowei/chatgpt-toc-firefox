import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("restore", "scripts/restore-version-refs.py")
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)
# Keep the historical seven-tag recovery program scoped to its original input.
frozen = subprocess.run(["git", "-c", "safe.directory=" + Path.cwd().as_posix(), "show", "73a2908390bae11e98af99fba407797466cb2550:docs/version-catalog.json"], capture_output=True, text=True, encoding="utf-8", check=True)
catalog = json.loads(frozen.stdout)
current_catalog = json.loads(Path("docs/version-catalog.json").read_text(encoding="utf-8"))
tags = {version["tag"]: version["tagObject"] for version in catalog["versions"]}
source = "a" * 40


def local_git(*args, check=True):
    if args == ("show", source + ":docs/version-catalog.json"):
        return json.dumps(catalog, ensure_ascii=False, indent=2) + "\n"
    result = subprocess.run(["git", "-c", "safe.directory=" + Path.cwd().as_posix(), *args], capture_output=True, text=True, encoding="utf-8")
    if check:
        if result.returncode:
            raise RuntimeError(result.stderr)
        return result.stdout
    return result.returncode


class Governance(unittest.TestCase):
    def test_current_selection_matches_product_and_retired_refs_stay_absent(self):
        candidate = current_catalog.get("workingCandidate")
        baseline = current_catalog.get("mainBaseline")
        selected = candidate or baseline
        source_version = selected["version"] if selected else current_catalog["currentVersion"]
        if candidate:
            self.assertEqual(candidate["status"], "test-candidate")
            self.assertTrue(candidate["branch"].startswith("fix/"))
            self.assertNotIn("v" + source_version, [v["tag"] for v in current_catalog["versions"]])
        if baseline:
            self.assertEqual(baseline["branch"], "main")
            package = json.loads(local_git("show", baseline["runtimeCommit"] + ":package.json"))
            self.assertEqual((baseline["version"], baseline["revision"]), (package["version"], package["tocRevision"]))
        self.assertEqual(source_version, json.loads(Path("package.json").read_text(encoding="utf-8"))["version"])
        self.assertEqual([v["tag"] for v in current_catalog["versions"]], list(tags) + [
            "v0.3.4", "v0.3.5", "v0.4.0", "v0.3.6", "v0.3.7", "v0.3.8", "v0.3.9"
        ])
        active = [v for v in current_catalog["versions"] if v["status"] != "withdrawn"]
        self.assertEqual(current_catalog["currentVersion"], active[-1]["version"])
        self.assertNotIn(current_catalog["versionCorrection"]["wrongTagObject"],
                         [v["tagObject"] for v in active])
        for name, original in {"v0.3.4": "1cdc2d3e4aa1f7059115a20e6a1ecccafac29e6c", "v0.3.5": "3245ec5e68f5fb45bda22b96daa41ea466621e4b", "v0.4.0": "f64d4454b80935866081ab30210b1f7ebc951f6d"}.items():
            self.assertEqual(next(v["tagObject"] for v in current_catalog["versions"] if v["tag"] == name), original)
        self.assertEqual(current_catalog["maintenanceBranch"], "release/v0.3")
        self.assertEqual(next(v["status"] for v in current_catalog["versions"] if v["version"] == "0.4.0"), "withdrawn")
        self.assertEqual(current_catalog["rollbackV04"]["baselineTag"], "v0.3.5")
        self.assertEqual(current_catalog["versions"][:7], catalog["versions"])
        for version in current_catalog["versions"]:
            if version["status"] == "withdrawn" and local_git(
                "show-ref", "--verify", "--quiet", "refs/tags/" + version["tag"], check=False
            ) == 1:
                # The public repository omits withdrawn tags. Never recreate them for a test.
                self.assertEqual(local_git("cat-file", "-t", version["deliveryCommit"]).strip(), "commit")
                continue
            self.assertEqual(local_git("rev-parse", version["tag"]).strip(), version["tagObject"])
            self.assertEqual(local_git("rev-parse", version["tag"] + "^{}").strip(), version["deliveryCommit"])
        for path in ["package.json", "package-lock.json", "manifests/firefox.json"]:
            self.assertEqual(json.loads(Path(path).read_text(encoding="utf-8"))["version"], source_version)
        for tag in current_catalog["removal"]["removedTags"]:
            if tag == "v0.3.5" and current_catalog.get("versionCorrection", {}).get("reissuedVersion") == "0.3.5":
                continue  # Explicit user renumbering; prior removed implementation is not restored.
            if tag == "v0.3.6" and "0.3.6" in current_catalog.get("reissuedVersions", {}):
                continue  # r4 selected by the user; the previous implementation stays withdrawn.
            self.assertNotEqual(local_git("show-ref", "--verify", "refs/tags/" + tag, check=False), 0)

    def test_working_revisions_match_their_source_and_current_build(self):
        candidate = current_catalog.get("workingCandidate")
        if not candidate:
            self.skipTest("No active test candidate")
        previous = candidate["baseCommit"]
        version = candidate["version"]
        for number, build in enumerate(candidate["revisions"], start=1):
            sha = build["runtimeCommit"]
            self.assertNotEqual(sha, previous)
            self.assertEqual(local_git("merge-base", "--is-ancestor", previous, sha, check=False), 0)
            package = json.loads(local_git("show", sha + ":package.json"))
            self.assertEqual((version, build["revision"]), (package["version"], package["tocRevision"]))
            self.assertRegex(build["revision"], rf"^\d{{4}}-\d{{2}}-\d{{2}}-v{version.replace('.', '')}-r{number}$")
            self.assertTrue((Path("docs") / build["report"]).is_file())
            if "package" in build:
                self.assertEqual(build["package"], f"chatgpt-toc-v{version}-r{number}.zip")
                self.assertRegex(build["sha256"], r"^[0-9a-f]{64}$")
                archive = Path("artifacts/packages") / build["package"]
                if archive.is_file():
                    self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), build["sha256"])
            previous = sha
        latest = candidate["revisions"][-1]
        for field in ("revision", "runtimeCommit", "report", "liveStatus"):
            self.assertEqual(candidate[field], latest[field])
        current = json.loads(Path("package.json").read_text(encoding="utf-8"))
        self.assertEqual(candidate["revision"], current["tocRevision"])
        lock = json.loads(Path("package-lock.json").read_text(encoding="utf-8"))
        self.assertEqual(version, lock["packages"][""]["version"])

    def test_entrypoint_refuses_local_execution_before_network_or_git(self):
        # Clearing the Windows process environment loses empty Git configuration values.
        with patch.object(os, "environ", {}), patch.object(restore.urllib.request, "urlopen") as network, patch.object(restore.subprocess, "run") as process:
            with self.assertRaises(SystemExit):
                restore.main()
            network.assert_not_called()
            process.assert_not_called()

    def test_seven_real_local_annotated_tags_match_original_snapshots(self):
        if local_git("show-ref", "--verify", "--quiet", "refs/tags/v0.2.0", check=False) == 1:
            self.skipTest("The seven-tag archive requires the withdrawn local v0.2.0 annotation")
        restore.verify_source(local_git, source, catalog, tags)

    def test_withdrawn_history_cannot_be_promoted_by_catalog(self):
        for change in [lambda c: c["versions"][2].update(status="experimental"), lambda c: c.pop("withdrawal")]:
            bad = copy.deepcopy(catalog)
            change(bad)
            with self.assertRaises(ValueError):
                restore.verify_catalog(bad)

    def test_ref_updates_allow_equal_or_fast_forward_and_reject_rewrite(self):
        old, new = "b" * 40, "c" * 40
        restore.validate_ref_update(None, new, lambda *_: False)
        restore.validate_ref_update(new, new, lambda *_: False)
        restore.validate_ref_update(old, new, lambda *_: True)
        with self.assertRaises(ValueError):
            restore.validate_ref_update(old, new, lambda *_: False)

    def test_tag_object_or_delivery_identity_cannot_change(self):
        bad = dict(tags)
        bad["v0.1.0"] = "0" * 40
        with self.assertRaises(ValueError):
            restore.verify_source(local_git, source, catalog, bad)

    def test_product_revision_build_and_ancestry_changes_are_rejected(self):
        runtime = catalog["versions"][0]["runtimeCommit"]
        for field in ["tocRevision", "build:firefox", "ancestry"]:
            def changed_git(*args, check=True):
                if field == "ancestry" and args[0] == "merge-base":
                    return 1
                result = local_git(*args, check=check)
                if args == ("show", runtime + ":package.json"):
                    package = json.loads(result)
                    if field == "tocRevision":
                        package["tocRevision"] = "unexpected-product-revision"
                    elif field == "build:firefox":
                        package["scripts"]["build:firefox"] = "node unexpected-build.mjs"
                    return json.dumps(package)
                return result
            with self.assertRaises(ValueError):
                restore.verify_source(changed_git, source, catalog, tags)


if __name__ == "__main__":
    unittest.main()
