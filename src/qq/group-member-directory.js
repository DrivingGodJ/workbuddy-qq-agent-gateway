import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

export const GROUP_MEMBER_DIRECTORY_FILE = "qq-members.json";
const QQ_ID = /^\d{5,14}$/u;
const MAX_KNOWN_NAMES = 24;
const MAX_NOTE_LENGTH = 1000;

function cleanName(value, qqId = "") {
  const name = [...String(value || "").replace(/[\u0000-\u001f\u007f]/gu, " ").replace(/\s+/gu, " ").trim()]
    .slice(0, 100).join("");
  return name && name !== qqId && name !== "群成员" ? name : null;
}

function cleanNote(value) {
  if (typeof value !== "string") return "";
  return [...value].slice(0, MAX_NOTE_LENGTH).join("");
}

function directoryState(groupId) {
  return { version: 2, groupId, members: {} };
}

function privateDirectoryState(userId) {
  return { version: 2, targetType: "private", userId, members: {} };
}

function normalizeMemberEntry(qqId, entry) {
  return {
    qqId,
    displayName: entry?.displayName ?? null,
    nickname: entry?.nickname ?? null,
    groupCard: entry?.groupCard ?? null,
    knownNames: Array.isArray(entry?.knownNames) ? entry.knownNames : [],
    note: cleanNote(entry?.note),
    updatedAt: entry?.updatedAt || null
  };
}

function mergeSpeaker(state, message, sender, clock) {
  if (message?.eventType === "poke" || message?.source !== "qq") return false;
  const qqId = String(message.senderId || "");
  if (!QQ_ID.test(qqId)) return false;
  const previous = state.members[qqId];
  const nickname = sender && Object.hasOwn(sender, "nickname")
    ? cleanName(sender.nickname, qqId) : previous?.nickname || null;
  const groupCard = sender && Object.hasOwn(sender, "card")
    ? cleanName(sender.card, qqId) : previous?.groupCard || null;
  const displayName = groupCard || nickname || cleanName(message.senderName, qqId);
  const oldNames = Array.isArray(previous?.knownNames) ? previous.knownNames : [];
  const knownNames = [...new Set([...oldNames, nickname, groupCard, displayName].filter(Boolean))]
    .slice(-MAX_KNOWN_NAMES);
  const note = cleanNote(previous?.note);
  const hadNote = typeof previous?.note === "string";
  if (previous && hadNote
    && previous.nickname === nickname
    && previous.groupCard === groupCard
    && previous.displayName === (displayName || previous.displayName || null)
    && JSON.stringify(previous.knownNames) === JSON.stringify(knownNames)) return false;
  state.members[qqId] = {
    qqId,
    displayName: displayName || previous?.displayName || null,
    nickname: nickname || previous?.nickname || null,
    groupCard,
    knownNames,
    note,
    updatedAt: message.timestamp || clock().toISOString()
  };
  return true;
}

/** A per-group or per-private-chat local-only name & note index. Message contents are never stored here. */
export class GroupMemberDirectory {
  constructor({ rootDir, privateRootDir = null, clock = () => new Date() } = {}) {
    if (!rootDir) throw new Error("Group member directory root is required");
    this.rootDir = resolve(rootDir);
    this.privateRootDir = privateRootDir ? resolve(privateRootDir) : null;
    this.clock = clock;
    this.cache = new Map();
    this.privateCache = new Map();
    this.chains = new Map();
  }

  pathFor(groupId) {
    const id = String(groupId || "");
    if (!QQ_ID.test(id)) throw new Error("Invalid QQ group ID for member directory");
    const groupDir = resolve(this.rootDir, id);
    if (!groupDir.startsWith(`${this.rootDir}${sep}`)) throw new Error("QQ member directory escaped its root");
    return join(groupDir, GROUP_MEMBER_DIRECTORY_FILE);
  }

  pathForPrivate(userId, workspaceDir = null) {
    const id = String(userId || "");
    if (!QQ_ID.test(id)) throw new Error("Invalid QQ user ID for member directory");
    if (workspaceDir) {
      return join(resolve(workspaceDir), GROUP_MEMBER_DIRECTORY_FILE);
    }
    if (!this.privateRootDir) throw new Error("Private member directory root is required");
    const userDir = resolve(this.privateRootDir, id);
    if (!userDir.startsWith(`${this.privateRootDir}${sep}`)) throw new Error("QQ private member directory escaped its root");
    return join(userDir, GROUP_MEMBER_DIRECTORY_FILE);
  }

  async initGroup(groupId, retainedMessages = []) {
    const id = String(groupId);
    return this.enqueue(`group:${id}`, async () => {
      const { state, exists } = await this.load(id);
      if (exists) return false;
      for (const message of [...retainedMessages].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))) {
        mergeSpeaker(state, message, null, this.clock);
      }
      await this.save(id, state);
      this.cache.set(id, state);
      return true;
    });
  }

  async record(message, sender = null) {
    const id = String(message?.groupId || "");
    return this.enqueue(`group:${id}`, async () => {
      const { state, upgraded } = await this.load(id);
      const next = { ...state, version: 2, members: { ...state.members } };
      const changed = mergeSpeaker(next, message, sender, this.clock);
      if (!changed && !upgraded) return false;
      await this.save(id, next);
      this.cache.set(id, next);
      return changed;
    });
  }

  knownMemberIds(groupId) {
    return Object.keys(this.cache.get(String(groupId))?.members || {}).filter((id) => QQ_ID.test(id));
  }

  async forgetGroup(groupId) {
    const id = String(groupId || "");
    this.pathFor(id);
    return this.enqueue(`group:${id}`, async () => {
      this.cache.delete(id);
    });
  }

  async resetGroup(groupId) {
    const id = String(groupId || "");
    this.pathFor(id);
    return this.enqueue(`group:${id}`, async () => {
      this.cache.delete(id);
      const fresh = directoryState(id);
      await this.save(id, fresh);
      this.cache.set(id, fresh);
      return true;
    });
  }

  async initPrivate(userId, { displayName = null, workspaceDir = null } = {}) {
    const id = String(userId || "");
    const filePath = this.pathForPrivate(id, workspaceDir);
    return this.enqueue(`private:${filePath}`, async () => {
      const { state, exists } = await this.loadPrivate(id, workspaceDir);
      const cleanedDisplayName = cleanName(displayName, id);
      if (exists) {
        if (cleanedDisplayName && !state.members[id]) {
          const next = { ...state, version: 2, members: { ...state.members } };
          next.members[id] = {
            qqId: id,
            displayName: cleanedDisplayName,
            nickname: cleanedDisplayName,
            groupCard: null,
            knownNames: [cleanedDisplayName],
            note: "",
            updatedAt: this.clock().toISOString()
          };
          await this.saveToPath(filePath, next);
          this.privateCache.set(filePath, next);
          return true;
        }
        return false;
      }
      if (cleanedDisplayName) {
        state.members[id] = {
          qqId: id,
          displayName: cleanedDisplayName,
          nickname: cleanedDisplayName,
          groupCard: null,
          knownNames: [cleanedDisplayName],
          note: "",
          updatedAt: this.clock().toISOString()
        };
      }
      await this.saveToPath(filePath, state);
      this.privateCache.set(filePath, state);
      return true;
    });
  }

  async recordPrivate(message, { sender = null, workspaceDir = null } = {}) {
    const userId = String(message?.groupId || message?.senderId || "");
    const filePath = this.pathForPrivate(userId, workspaceDir);
    return this.enqueue(`private:${filePath}`, async () => {
      const { state, upgraded } = await this.loadPrivate(userId, workspaceDir);
      const next = { ...state, version: 2, members: { ...state.members } };
      const changed = mergeSpeaker(next, message, sender, this.clock);
      if (!changed && !upgraded) return false;
      await this.saveToPath(filePath, next);
      this.privateCache.set(filePath, next);
      return changed;
    });
  }

  async resetPrivate(userId, { workspaceDir = null } = {}) {
    const id = String(userId || "");
    const filePath = this.pathForPrivate(id, workspaceDir);
    return this.enqueue(`private:${filePath}`, async () => {
      this.privateCache.delete(filePath);
      const fresh = privateDirectoryState(id);
      await this.saveToPath(filePath, fresh);
      this.privateCache.set(filePath, fresh);
      return true;
    });
  }

  async forgetPrivate(userId, { workspaceDir = null } = {}) {
    const id = String(userId || "");
    if (!QQ_ID.test(id)) throw new Error("Invalid QQ user ID for member directory");
    if (!workspaceDir && !this.privateRootDir) return;
    const filePath = this.pathForPrivate(id, workspaceDir);
    return this.enqueue(`private:${filePath}`, async () => {
      this.privateCache.delete(filePath);
    });
  }

  enqueue(key, action) {
    const previous = this.chains.get(key) || Promise.resolve();
    const task = previous.catch(() => {}).then(action);
    this.chains.set(key, task);
    task.finally(() => { if (this.chains.get(key) === task) this.chains.delete(key); }).catch(() => {});
    return task;
  }

  async load(groupId) {
    const filePath = this.pathFor(groupId);
    const result = await this.loadFromDisk(filePath, () => directoryState(groupId), (parsed) => {
      if (![1, 2].includes(parsed?.version) || parsed.groupId !== groupId
        || !parsed.members || typeof parsed.members !== "object" || Array.isArray(parsed.members)) {
        throw new Error(`Invalid QQ member directory for group ${groupId}`);
      }
      return {
        version: 2,
        groupId,
        members: normalizeMembersMap(parsed.members)
      };
    });
    this.cache.set(groupId, result.state);
    return result;
  }

  async loadPrivate(userId, workspaceDir = null) {
    const filePath = this.pathForPrivate(userId, workspaceDir);
    const result = await this.loadFromDisk(filePath, () => privateDirectoryState(userId), (parsed) => {
      if (![1, 2].includes(parsed?.version)
        || !parsed.members || typeof parsed.members !== "object" || Array.isArray(parsed.members)) {
        throw new Error(`Invalid QQ private member directory for user ${userId}`);
      }
      if (parsed.groupId) {
        return {
          version: 2,
          groupId: String(parsed.groupId),
          members: normalizeMembersMap(parsed.members)
        };
      }
      return {
        version: 2,
        targetType: "private",
        userId: String(parsed.userId || userId),
        members: normalizeMembersMap(parsed.members)
      };
    });
    this.privateCache.set(filePath, result.state);
    return result;
  }

  async loadFromDisk(filePath, createFresh, normalizeParsed) {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw);
      const upgraded = parsed?.version === 1;
      const state = normalizeParsed(parsed);
      return { state, exists: true, upgraded };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { state: createFresh(), exists: false, upgraded: false };
      }
      const timestamp = this.clock().getTime ? this.clock().getTime() : Date.now();
      const backupPath = join(dirname(filePath), `${GROUP_MEMBER_DIRECTORY_FILE}.corrupt-${timestamp}.bak`);
      await rename(filePath, backupPath).catch(() => {});
      console.warn(`Corrupt ${GROUP_MEMBER_DIRECTORY_FILE} backed up to ${backupPath}: ${error.message}`);
      const fresh = createFresh();
      await this.saveToPath(filePath, fresh);
      return { state: fresh, exists: false, upgraded: false };
    }
  }

  async save(groupId, state) {
    return this.saveToPath(this.pathFor(groupId), state);
  }

  async saveToPath(filePath, state) {
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
    try {
      await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await rename(temporary, filePath);
    } finally {
      await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; });
    }
  }
}

function normalizeMembersMap(members) {
  const normalized = {};
  for (const [key, entry] of Object.entries(members || {})) {
    if (!QQ_ID.test(key) || !entry || typeof entry !== "object") continue;
    normalized[key] = normalizeMemberEntry(key, entry);
  }
  return normalized;
}
