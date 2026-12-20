import importlib.util
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("sdk_manager", Path(__file__).resolve().parents[1]
                                              / "modules/workbuddy-agent/sdk_manager.py")
sdk = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sdk)


class SdkManagerTests(unittest.TestCase):
    def test_lock_overrides_only_sdk_hash(self):
        with tempfile.TemporaryDirectory() as d:
            source = Path(d) / "requirements.txt"
            dest = Path(d) / "current.txt"
            original = "codebuddy-agent-sdk==0.3.267 --hash=sha256:original\nPillow==1 --hash=sha256:unchanged\n"
            source.write_text(original, encoding="utf-8")
            line = "codebuddy-agent-sdk==0.3.314 --hash=sha256:" + "a" * 64
            with patch.object(sdk, "resolve", return_value=("0.3.314", line)):
                sdk.windows_lock(source, dest)
            self.assertEqual(source.read_text(encoding="utf-8"), original)
            self.assertEqual(dest.read_text(encoding="utf-8"), line + "\nPillow==1 --hash=sha256:unchanged\n")

    def test_failed_verification_keeps_previous_selection_and_restore_uses_base(self):
        with tempfile.TemporaryDirectory() as d, patch.object(sdk, "ROOT", Path(d)), patch.object(sys, "prefix", d):
            def install(*args):
                dest = Path(args[args.index("--target") + 1]) / "codebuddy_agent_sdk"
                dest.mkdir()
                (dest / "__init__.py").touch()
            with patch.object(sdk, "pip", side_effect=install), patch.object(sdk, "validate") as probe:
                sdk.stage("1.0.0", "fixture")
                good = sdk.selected()
                self.assertIsNotNone(good)
                probe.side_effect = ValueError("incompatible")
                with self.assertRaises(ValueError):
                    sdk.stage("1.0.1", "fixture")
                self.assertEqual(sdk.selected(), good)
                self.assertEqual(list(Path(d).glob("sdk-*")), [good])
            with patch.object(sdk.importlib.metadata, "version", return_value="0.3.267"), patch("sys.stdout", io.StringIO()):
                sdk.main(["restore"])
            self.assertIsNone(sdk.selected())

    def test_check_does_not_install(self):
        with patch.object(sdk, "activate"), patch.object(sdk.importlib.metadata, "version", return_value="0.3.267"), \
                patch.object(sdk, "resolve", return_value=("0.3.314", "pin")), \
                patch.object(sdk, "stage") as stage, patch("sys.stdout", io.StringIO()) as out:
            sdk.main(["check"])
            self.assertIn("0.3.314", out.getvalue())
            stage.assert_not_called()


if __name__ == "__main__":
    unittest.main()
