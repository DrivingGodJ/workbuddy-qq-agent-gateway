// Select only freshly verified QQ favorites; historical IDs never authorize deletion.
export function validMd5(value) {
  return typeof value === "string" && /^[a-f0-9]{32}$/iu.test(value.trim()) ? value.trim().toLowerCase() : "";
}

export function collectEntryDigests(entry) {
  if (!entry || typeof entry !== "object") return [];
  return [...new Set([
    entry.md5,
    entry.favoriteOptimizedMd5,
    ...(Array.isArray(entry.md5s) ? entry.md5s : [])
  ].map(validMd5).filter(Boolean))];
}

export function validateRemoteFaces(faces) {
  if (!Array.isArray(faces)) {
    throw new Error("QQ 收藏列表无效，未选择任何删除目标");
  }
  const byId = new Map();
  const normalized = faces.map((face) => {
    const emojiId = typeof face?.emoji_id === "string" ? face.emoji_id.trim() : "";
    const md5 = validMd5(face?.md5);
    if (!emojiId || !md5) {
      throw new Error("QQ 收藏列表包含无效标识或指纹，未选择任何删除目标");
    }
    if (!byId.has(emojiId)) byId.set(emojiId, new Set());
    byId.get(emojiId).add(md5);
    return { emojiId, md5 };
  });

  const ambiguousIds = new Set();
  const uniqueById = new Map();
  const byMd5 = new Map();
  for (const [emojiId, md5s] of byId) {
    if (md5s.size !== 1) {
      ambiguousIds.add(emojiId);
      continue;
    }
    const [md5] = md5s;
    uniqueById.set(emojiId, md5);
    if (!byMd5.has(md5)) byMd5.set(md5, []);
    byMd5.get(md5).push({ emojiId, md5 });
  }
  return { favorites: normalized, byId, ambiguousIds, uniqueById, byMd5 };
}

export function buildProtectedFavoriteSets(state, extraEntries = []) {
  const active = [
    ...Object.values(state?.stickers || {}),
    ...Object.values(state?.candidates || {}),
    ...(Array.isArray(extraEntries) ? extraEntries : [])
  ].filter(Boolean);
  const protectedMd5s = new Set(active.flatMap(collectEntryDigests));
  const protectedIds = new Set(
    active.map((entry) => String(entry?.favoriteEmojiId || "").trim()).filter(Boolean)
  );
  return { protectedMd5s, protectedIds };
}

export function selectBlacklistedFavorites(state, faces) {
  const { uniqueById } = validateRemoteFaces(faces);
  const { protectedMd5s, protectedIds } = buildProtectedFavoriteSets(state);
  const blockedMd5s = new Set([
    ...Object.values(state?.excluded || {}).flatMap((entry) => [
      ...collectEntryDigests(entry),
      ...collectEntryDigests(entry?.archivedSticker)
    ]),
    ...Object.values(state?.trash || {}).flatMap((record) => [
      ...collectEntryDigests(record),
      ...collectEntryDigests(record?.entry)
    ])
  ]);
  const targets = [];
  for (const [emojiId, md5] of uniqueById) {
    // An ID resolving to different contents is ambiguous even if both are blocked.
    if (protectedIds.has(emojiId)) continue;
    if (blockedMd5s.has(md5) && !protectedMd5s.has(md5)) {
      targets.push({ emojiId, md5 });
    }
  }
  return targets;
}
