"""Offline regression checks: real native previews, no QQ/model/HA calls."""
import asyncio
import base64
import hashlib
import importlib.util
import json
import pathlib
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import zlib
from unittest.mock import AsyncMock, patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location('preview_bridge', ROOT / 'modules/workbuddy-agent/bridge.py')
BRIDGE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = BRIDGE
SPEC.loader.exec_module(BRIDGE)


def png(width, height):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    header = struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0)
    pixels = (b'\x00' + b'\x22\x44\x66' * width) * height
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', header) + chunk(b'IDAT', zlib.compress(pixels)) + chunk(b'IEND', b'')


class PreviewTests(unittest.IsolatedAsyncioTestCase):
    @unittest.skipUnless(pathlib.Path(BRIDGE.SIPS_PATH).is_file(), 'macOS native converter required')
    def test_small_gif_is_a_bounded_jpeg_preview_not_the_original_animation(self):
        with tempfile.TemporaryDirectory() as directory:
            original = pathlib.Path(directory, 'original.gif')
            original.write_bytes(base64.b64decode('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'))
            before = original.read_bytes()
            data, mime, optimized = BRIDGE.Bridge._prepare_prompt_image(str(original), 64*1024, directory, 0)
            self.assertEqual(mime, 'image/jpeg')
            self.assertTrue(optimized)
            self.assertTrue(data.startswith(b'\xff\xd8'))
            self.assertLessEqual(len(data), 64*1024)
            self.assertEqual(original.read_bytes(), before)

    @unittest.skipUnless(pathlib.Path(BRIDGE.SIPS_PATH).is_file(), 'macOS native converter required')
    def test_small_bytes_with_huge_dimensions_are_still_resized(self):
        with tempfile.TemporaryDirectory() as directory:
            original = pathlib.Path(directory, 'wide.png')
            original.write_bytes(png(4096, 64))
            original_hash = hashlib.sha256(original.read_bytes()).hexdigest()
            data, mime, optimized = BRIDGE.Bridge._prepare_prompt_image(str(original), 64*1024, directory, 0)
            self.assertEqual(mime, 'image/jpeg')
            self.assertTrue(optimized)
            preview = pathlib.Path(directory, 'verified.jpg')
            preview.write_bytes(data)
            result = subprocess.run([BRIDGE.SIPS_PATH, '-g', 'pixelWidth', '-g', 'pixelHeight', str(preview)], capture_output=True, check=True)
            import re
            self.assertTrue(all(0 < int(v) <= 1280 for v in re.findall(rb'pixel(?:Width|Height):\s*(\d+)', result.stdout)))
            self.assertEqual(hashlib.sha256(original.read_bytes()).hexdigest(), original_hash)

    @unittest.skipUnless(pathlib.Path(BRIDGE.SIPS_PATH).is_file(), 'macOS native converter required')
    def test_safe_png_is_not_reencoded_and_total_base64_decodes_within_budget(self):
        with tempfile.TemporaryDirectory() as directory:
            original = pathlib.Path(directory, 'small.png')
            original.write_bytes(png(32, 16))
            data, mime, optimized = BRIDGE.Bridge._prepare_prompt_image(str(original), 64*1024, directory, 0)
            self.assertFalse(optimized)
            self.assertEqual(data, original.read_bytes())
            payload = BRIDGE.Bridge._build_prompt('offline test', [str(original)] * 50)
            images = [x for x in payload['message']['content'] if x['type'] == 'image']
            self.assertLessEqual(len(images), BRIDGE.MAX_PROMPT_IMAGE_COUNT)
            self.assertLessEqual(sum(len(base64.b64decode(x['source']['data'])) for x in images), BRIDGE.MAX_PROMPT_IMAGE_RAW_BYTES)

    def test_expired_image_budget_cannot_start_another_conversion(self):
        with tempfile.TemporaryDirectory() as directory:
            original = pathlib.Path(directory, 'image.gif')
            original.write_bytes(b'not decoded because time is expired')
            with patch.object(BRIDGE.subprocess, 'run') as conversion:
                self.assertIsNone(BRIDGE.Bridge._prepare_prompt_image(str(original), 64*1024, directory, 0, time.monotonic()-1))
            conversion.assert_not_called()

    async def test_preprocessing_does_not_block_interrupt_event_loop(self):
        bridge = BRIDGE.Bridge()
        class Client:
            query = AsyncMock()
        client = Client()
        def slow_payload(*args):
            time.sleep(0.15)
            return 'prepared'
        with patch.object(bridge, '_prompt_payload', side_effect=slow_payload):
            task = asyncio.create_task(bridge._send_prompt(client, 'offline', ['image']))
            await asyncio.sleep(0.02)
            self.assertFalse(task.done(), 'event loop must run while image worker is busy')
            await task
        client.query.assert_awaited_once_with('prepared')

    async def test_native_tool_attempt_is_reported_before_execution_and_late_calls_stop(self):
        import codebuddy_agent_sdk
        bridge = BRIDGE.Bridge()
        session = BRIDGE.Session('offline-thread', '/tmp')
        class Client:
            connect = AsyncMock()
        with patch.object(codebuddy_agent_sdk, 'CodeBuddySDKClient', return_value=Client()) as factory:
            await bridge._make_client(session)
        hook = factory.call_args.kwargs['options'].hooks['PreToolUse'][0].hooks[0]
        turn = BRIDGE.Turn(session.thread_id, 'offline-turn', 'offline-group')
        bridge.turns[turn.turn_id] = turn
        events = []
        with patch.object(BRIDGE, 'emit', side_effect=events.append):
            result = await hook({'tool_name': 'Bash'}, None, {})
            self.assertTrue(result['continue_'])
            self.assertEqual(events[-1]['params']['name'], 'Bash')
            await hook({'tool_name': 'DeferExecuteTool', 'tool_input': {'toolName': 'mcp__qq_gateway__send_message'}}, None, {})
            self.assertEqual(events[-1]['params']['name'], 'mcp__qq_gateway__send_message')
            turn.cancelled = True
            self.assertFalse((await hook({'tool_name': 'Bash'}, None, {}))['continue_'])
            self.assertEqual(len(events), 2)

    async def test_view_image_permission_scope(self):
        import codebuddy_agent_sdk
        self.assertIn('ViewImage', BRIDGE.READ_ONLY_TOOLS)

        with tempfile.TemporaryDirectory() as cwd_dir, \
                tempfile.TemporaryDirectory() as outside_dir, \
                tempfile.TemporaryDirectory() as extra_root, \
                tempfile.TemporaryDirectory() as blob_cfg:
            cwd_real = pathlib.Path(cwd_dir).resolve()
            cwd_img = cwd_real / 'photo.jpg'
            cwd_img.write_bytes(b'jpg')
            cwd_sub_dir = cwd_real / 'subdir'
            cwd_sub_dir.mkdir()

            outside_img = pathlib.Path(outside_dir).resolve() / 'secret.png'
            outside_img.write_bytes(b'png')
            escaped_symlink = cwd_real / 'leak.jpg'
            escaped_symlink.symlink_to(outside_img)

            extra_img = pathlib.Path(extra_root).resolve() / 'nas.heic'
            extra_img.write_bytes(b'heic')

            blob_dir = pathlib.Path(blob_cfg).resolve() / 'blobs' / '03'
            blob_dir.mkdir(parents=True)
            blob_img = blob_dir / 'abc.jpg'
            blob_img.write_bytes(b'blob')

            bridge = BRIDGE.Bridge()

            class Client:
                connect = AsyncMock()

            async def make_permission_cb(permission_mode):
                session = BRIDGE.Session(
                    f'offline-view-{permission_mode}',
                    cwd_dir,
                )
                session.permission_mode = permission_mode
                with patch.object(codebuddy_agent_sdk, 'CodeBuddySDKClient', return_value=Client()) as factory:
                    await bridge._make_client(session)
                return factory.call_args.kwargs['options'].can_use_tool

            accept_edits_cb = await make_permission_cb('acceptEdits')
            bypass_cb = await make_permission_cb('bypassPermissions')

            with patch.dict(BRIDGE.os.environ, {'CODEBUDDY_CONFIG_DIR': blob_cfg}), \
                    patch.object(BRIDGE, 'full_access_roots', return_value=[str(pathlib.Path(extra_root).resolve())]):
                # Relayed prompt image blob inside CODEBUDDY_CONFIG_DIR/blobs
                res = await accept_edits_cb('ViewImage', {'image_path': str(blob_img), 'query': 'describe'}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)

                # Deferred ViewImage call wrapping image_path inside toolInput
                res = await accept_edits_cb(
                    'DeferExecuteTool',
                    {'toolName': 'ViewImage', 'toolInput': {'image_path': str(blob_img)}},
                    {},
                )
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)

                # Image inside session.cwd (absolute & relative)
                res = await accept_edits_cb('ViewImage', {'image_path': str(cwd_img)}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)
                res = await accept_edits_cb('ViewImage', {'image_path': 'photo.jpg'}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)

                # Path traversal escaping blobs or session.cwd must be denied
                traversal = str(blob_dir / '..' / '..' / '..' / 'secret.png')
                res = await accept_edits_cb('ViewImage', {'image_path': traversal}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultDeny)
                self.assertEqual(res.message, 'ViewImage path outside allowed roots')

                # Outside file, symlink escape, directory, and missing path must be denied
                for bad_input in [
                    {'image_path': str(outside_img)},
                    {'image_path': str(escaped_symlink)},
                    {'image_path': str(cwd_sub_dir)},
                    {},
                    {'image_path': ''},
                ]:
                    res = await accept_edits_cb('ViewImage', bad_input, {})
                    self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultDeny)
                    self.assertEqual(res.message, 'ViewImage path outside allowed roots')

                # Extra root allowed only under bypassPermissions
                res = await accept_edits_cb('ViewImage', {'image_path': str(extra_img)}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultDeny)
                res = await bypass_cb('ViewImage', {'image_path': str(extra_img)}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)

                # MCP gateway tools stay allowed; unknown tools stay denied
                res = await accept_edits_cb('mcp__qq_gateway__send_message', {'text': 'hi'}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultAllow)
                res = await accept_edits_cb('UnknownTool', {}, {})
                self.assertIsInstance(res, codebuddy_agent_sdk.PermissionResultDeny)
                self.assertEqual(res.message, 'No permission handler provided')

    async def test_workspace_write_and_read_only_tool_permissions(self):
        import codebuddy_agent_sdk

        self.assertIn((256, 28), BRIDGE.IMAGE_REDUCTION_ATTEMPTS)
        self.assertIn((192, 24), BRIDGE.IMAGE_REDUCTION_ATTEMPTS)

        with tempfile.TemporaryDirectory() as cwd_dir, \
                tempfile.TemporaryDirectory() as outside_dir, \
                tempfile.TemporaryDirectory() as extra_root, \
                tempfile.TemporaryDirectory() as blob_cfg:
            cwd_real = pathlib.Path(cwd_dir).resolve()
            cwd_file = cwd_real / 'notes.txt'
            cwd_file.write_text('hello', encoding='utf-8')
            outside_file = pathlib.Path(outside_dir).resolve() / 'secret.txt'
            outside_file.write_text('secret', encoding='utf-8')
            escaped_link = cwd_real / 'escape.txt'
            escaped_link.symlink_to(outside_file)
            extra_file = pathlib.Path(extra_root).resolve() / 'nas.txt'
            extra_file.write_text('nas', encoding='utf-8')
            blob_dir = pathlib.Path(blob_cfg).resolve() / 'blobs'
            blob_dir.mkdir(parents=True)
            blob_file = blob_dir / 'prompt.png'
            blob_file.write_bytes(b'png')

            bridge = BRIDGE.Bridge()

            class Client:
                connect = AsyncMock()

            async def make_cb(permission_mode):
                session = BRIDGE.Session(f'offline-tools-{permission_mode}', cwd_dir)
                session.permission_mode = permission_mode
                with patch.object(codebuddy_agent_sdk, 'CodeBuddySDKClient', return_value=Client()) as factory:
                    await bridge._make_client(session)
                return factory.call_args.kwargs['options'].can_use_tool

            dont_ask_cb = await make_cb('dontAsk')
            accept_edits_cb = await make_cb('acceptEdits')
            bypass_cb = await make_cb('bypassPermissions')

            with patch.dict(BRIDGE.os.environ, {'CODEBUDDY_CONFIG_DIR': blob_cfg}), \
                    patch.object(BRIDGE, 'full_access_roots', return_value=[str(pathlib.Path(extra_root).resolve())]):
                # Read/Glob/Grep/LS in dontAsk & acceptEdits
                for cb in (dont_ask_cb, accept_edits_cb):
                    self.assertIsInstance(await cb('Read', {'file_path': str(cwd_file)}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('Read', {'file_path': 'notes.txt'}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('Read', {'file_path': str(blob_file)}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('Read', {'file_path': str(outside_file)}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                    self.assertIsInstance(await cb('Read', {'file_path': str(escaped_link)}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                    self.assertIsInstance(await cb('Glob', {'pattern': '*.txt'}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('Glob', {'pattern': '../secret.txt'}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                    self.assertIsInstance(await cb('Grep', {'pattern': 'hello', 'path': str(cwd_real)}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('Grep', {'pattern': 'secret', 'path': str(outside_dir)}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                    self.assertIsInstance(await cb('LS', {}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                    self.assertIsInstance(await cb('LS', {'path': str(outside_dir)}, {}), codebuddy_agent_sdk.PermissionResultDeny)

                # dontAsk (readOnly) completely denies Edit/Write/MultiEdit/Bash
                for tool_name, tool_input in [
                    ('Edit', {'file_path': str(cwd_file)}),
                    ('Write', {'file_path': str(cwd_real / 'new.txt')}),
                    ('MultiEdit', {'file_path': str(cwd_file), 'edits': []}),
                    ('Bash', {'command': 'ls'}),
                ]:
                    self.assertIsInstance(await dont_ask_cb(tool_name, tool_input, {}), codebuddy_agent_sdk.PermissionResultDeny)

                # acceptEdits (workspaceWrite) allows Edit/Write/MultiEdit strictly inside cwd
                self.assertIsInstance(await accept_edits_cb('Edit', {'file_path': str(cwd_file)}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                self.assertIsInstance(await accept_edits_cb('Write', {'file_path': 'created.txt'}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                self.assertIsInstance(await accept_edits_cb('MultiEdit', {'file_path': str(cwd_file), 'edits': []}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                self.assertIsInstance(await accept_edits_cb('Edit', {'file_path': str(outside_file)}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                self.assertIsInstance(await accept_edits_cb('Write', {'file_path': str(escaped_link)}, {}), codebuddy_agent_sdk.PermissionResultDeny)
                self.assertIsInstance(await accept_edits_cb('Write', {'file_path': str(extra_file)}, {}), codebuddy_agent_sdk.PermissionResultDeny)

                # acceptEdits (workspaceWrite) Bash allowlist/denylist
                for safe_cmd in [
                    'id',
                    'ls -la',
                    'python3 script.py > out.txt 2>/dev/null',
                    f'cat "{cwd_file}"',
                ]:
                    self.assertIsInstance(
                        await accept_edits_cb('Bash', {'command': safe_cmd}, {}),
                        codebuddy_agent_sdk.PermissionResultAllow,
                        f'expected safe workspace bash to be allowed: {safe_cmd}',
                    )

                for bad_cmd in [
                    '',
                    '   ',
                    'sudo ls',
                    'su root',
                    'shutdown -h now',
                    'reboot',
                    'mkfs.ext4 /dev/sda1',
                    'dd if=/dev/zero of=disk.img',
                    'rm -rf /',
                    'format C:',
                    'diskutil list',
                    'security find-generic-password -s qq',
                    'printenv',
                    'env',
                    'env | grep SECRET',
                    'cat ~/.ssh/id_rsa',
                    'ls ~/.aws',
                    'ls ~/.gnupg',
                    'cat /etc/shadow',
                    'cat /etc/passwd',
                    'reg query HKLM\\Software /v Password',
                    'cmdkey /list',
                    'cat ~/secret.txt',
                    'ls /Users/other',
                    'ls /Volumes/NAS',
                    'type C:\\Windows\\win.ini',
                    'dir \\\\fileserver\\share',
                    'cd /',
                    'cd ..',
                    'cat ../secret.txt',
                ]:
                    self.assertIsInstance(
                        await accept_edits_cb('Bash', {'command': bad_cmd}, {}),
                        codebuddy_agent_sdk.PermissionResultDeny,
                        f'expected unsafe bash to be denied: {bad_cmd}',
                    )

                # bypassPermissions allows full_access_roots and Bash
                self.assertIsInstance(await bypass_cb('Edit', {'file_path': str(extra_file)}, {}), codebuddy_agent_sdk.PermissionResultAllow)
                self.assertIsInstance(await bypass_cb('Bash', {'command': 'printenv'}, {}), codebuddy_agent_sdk.PermissionResultAllow)

    def test_windows_image_jpeg_prompt_image_and_max_pixels(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest('Pillow not installed in current Python environment')
        win_spec = importlib.util.spec_from_file_location('windows_image_test', ROOT / 'scripts/windows-image.py')
        win_img = importlib.util.module_from_spec(win_spec)
        win_spec.loader.exec_module(win_img)
        self.assertEqual(Image.MAX_IMAGE_PIXELS, 200_000_000)

        with tempfile.TemporaryDirectory() as directory:
            small_jpg = pathlib.Path(directory, 'small.jpg')
            Image.new('RGB', (64, 48), (12, 34, 56)).save(small_jpg, format='JPEG')
            result = win_img.prompt_image(str(small_jpg), 64 * 1024, BRIDGE.IMAGE_REDUCTION_ATTEMPTS, time.monotonic() + 10)
            self.assertIsNotNone(result)
            data, mime, optimized = result
            self.assertEqual(mime, 'image/jpeg')
            self.assertFalse(optimized)
            self.assertTrue(data.startswith(b'\xff\xd8'))

            large_jpg = pathlib.Path(directory, 'large.jpg')
            Image.new('RGB', (2000, 1500), (90, 120, 150)).save(large_jpg, format='JPEG', quality=95)
            resized = win_img.prompt_image(str(large_jpg), 32 * 1024, BRIDGE.IMAGE_REDUCTION_ATTEMPTS, time.monotonic() + 10)
            self.assertIsNotNone(resized)
            data2, mime2, optimized2 = resized
            self.assertEqual(mime2, 'image/jpeg')
            self.assertTrue(optimized2)
            self.assertLessEqual(len(data2), 32 * 1024)

            with patch.object(win_img.Image, 'open', side_effect=Image.DecompressionBombError('too big')):
                self.assertIsNone(win_img.prompt_image(str(small_jpg), 64 * 1024, BRIDGE.IMAGE_REDUCTION_ATTEMPTS, time.monotonic() + 10))

    async def test_model_catalog_auto_refresh_and_force_reprobe(self):
        import codebuddy_agent_sdk
        bridge = BRIDGE.Bridge()
        responses = [
            RuntimeError("Model __probe__ not found. Currently supported models:\n- model-a\n- model-b"),
            RuntimeError("Model __probe__ not found. Currently supported models:\n- model-a\n- model-c\n- model-b"),
            RuntimeError("temporary network failure"),
        ]
        call_count = 0

        def fake_query(prompt=None, options=None):
            nonlocal call_count
            err = responses[min(call_count, len(responses) - 1)]
            call_count += 1
            async def gen():
                raise err
                yield None
            return gen()

        events = []
        with patch.object(codebuddy_agent_sdk, 'query', side_effect=fake_query), \
                patch.object(BRIDGE, 'emit', side_effect=events.append):
            first = await bridge.model_list({})
            self.assertEqual([item['model'] for item in first['data']], ['model-a', 'model-b'])
            self.assertEqual(first['source'], 'live')
            self.assertIsNotNone(first['updatedAt'])
            self.assertEqual(events[-1]['method'], 'models/updated')

            # Cached call within TTL does not re-probe
            cached = await bridge.model_list({})
            self.assertEqual(call_count, 1)
            self.assertEqual([item['model'] for item in cached['data']], ['model-a', 'model-b'])

            # Force refresh picks up newly added model-c
            refreshed = await bridge.model_list({'force': True})
            self.assertEqual(call_count, 2)
            self.assertEqual([item['model'] for item in refreshed['data']], ['model-a', 'model-c', 'model-b'])

            # Transient probe error preserves existing live models
            preserved = await bridge.model_list({'force': True})
            self.assertEqual(call_count, 3)
            self.assertEqual([item['model'] for item in preserved['data']], ['model-a', 'model-c', 'model-b'])

            # Expired TTL triggers automatic re-probe without force=True
            responses.append(RuntimeError("Model __probe__ not found. Currently supported models:\n- model-d"))
            bridge._last_probe_monotonic = time.monotonic() - (BRIDGE.MODEL_CACHE_TTL_S + 5)
            expired_refresh = await bridge.model_list({})
            self.assertEqual(call_count, 4)
            self.assertEqual([item['model'] for item in expired_refresh['data']], ['model-d'])


if __name__ == '__main__':
    unittest.main()
