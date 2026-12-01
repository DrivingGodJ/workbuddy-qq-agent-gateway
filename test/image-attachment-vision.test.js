import test from "node:test";
import assert from "node:assert/strict";
import { isImageAttachment, uniqueImagePaths } from "../src/security/subscription-input.js";

test("uniqueImagePaths collects standard images, GIF storyboards, and downloaded image file attachments", () => {
  const messages = [
    {
      images: [
        { localPath: "/tmp/m1/photo.jpg" },
        { localPath: "/tmp/m1/anim.gif", gif: { previewSheetPath: "/tmp/m1/anim-sheet.jpg" } },
        { localPath: "/tmp/m1/photo.jpg" },
        { localPath: null, error: "download failed" }
      ],
      attachments: [
        { type: "file", name: "IMG_1024.HEIC", localPath: "/tmp/m1/attachment-1-IMG_1024.HEIC" },
        { type: "file", name: "raw-photo.jpg", localPath: "/tmp/m1/attachment-2-raw-photo.jpg" },
        { type: "file", name: "frame.png", localPath: "/tmp/m1/attachment-3-frame.png" },
        { type: "file", name: "shot.webp", localPath: "/tmp/m1/attachment-4-shot.webp" },
        { type: "file", name: "manual.pdf", localPath: "/tmp/m1/attachment-5-manual.pdf" },
        { type: "file", name: "archive.zip", localPath: "/tmp/m1/attachment-6-archive.zip" },
        { type: "file", name: "broken.jpg", localPath: "/tmp/m1/broken.jpg", error: "HTTP 404" },
        { type: "file", name: "unfetched.jpg", localPath: null },
        { type: "forward", name: "album", localPath: "/tmp/m1/forward.jpg" },
        { type: "json", name: "card.jpg", localPath: "/tmp/m1/card.jpg" }
      ]
    },
    {
      attachments: [
        { type: "file", name: "dup.jpg", localPath: "/tmp/m1/attachment-2-raw-photo.jpg" }
      ]
    }
  ];

  assert.equal(isImageAttachment(messages[0].attachments[0]), true);
  assert.equal(isImageAttachment(messages[0].attachments[4]), false);
  assert.equal(isImageAttachment(messages[0].attachments[6]), false);
  assert.equal(isImageAttachment(messages[0].attachments[8]), false);

  assert.deepEqual(uniqueImagePaths(messages), [
    "/tmp/m1/photo.jpg",
    "/tmp/m1/anim-sheet.jpg",
    "/tmp/m1/attachment-1-IMG_1024.HEIC",
    "/tmp/m1/attachment-2-raw-photo.jpg",
    "/tmp/m1/attachment-3-frame.png",
    "/tmp/m1/attachment-4-shot.webp"
  ]);
});
