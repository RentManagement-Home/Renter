import {
  doc,
  setDoc,
  updateDoc,
  arrayUnion,
  increment,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  db,
  COLLECTIONS,
  CHAT_DRIVE_CONFIG,
  MAX_CHAT_TEXT_LENGTH,
  ADMIN_ROLES,
  INTERNAL_ONLY_VISIBILITIES,
} from "./config.js";
import {
  normUid,
  matchUid,
  sanitizeChatKey,
  buildChatRoomId,
  isActiveRenterSession,
  assertActiveRenterSession,
  sanitizeUserFacingMessage,
  showToast,
  compressAndStampImage,
} from "./utils.js";
import {
  extractGoogleDriveFileId,
  normalizeDriveDirectUrl,
  isSafeAccessibleImageUrl,
  getDriveImageFallbackUrls,
  extractMessageImageFields,
  validateChatImageFile,
  uploadChatImageToDrive,
} from "./api-drive.js";
import { state } from "./state-router.js";

let chatHandlers = {
  onRender: () => {},
};

export function initChatHandlers({ onRender } = {}) {
  if (typeof onRender === "function") {
    chatHandlers.onRender = onRender;
  }
}

/* ======================================================================
 * PRIVATE CHAT ISOLATION, SANITIZATION & PAYLOAD BUILDERS
 * ==================================================================== */
export function isAuthorizedAdminRole(role) {
  const normalized = String(role || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  return ADMIN_ROLES.has(normalized);
}

export function sanitizeChatText(raw) {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim();
  if (cleaned.length > MAX_CHAT_TEXT_LENGTH) {
    return cleaned.slice(0, MAX_CHAT_TEXT_LENGTH);
  }
  return cleaned;
}

export function buildOutboundChatPayloads(params) {
  const s = assertActiveRenterSession(params.session);
  const cleanText = sanitizeChatText(params.text || "");
  const explicitFileId = String(params.driveFileId || "").trim();
  const normalizedImg =
    params.imageUrl || explicitFileId
      ? normalizeDriveDirectUrl(params.imageUrl || "", explicitFileId)
      : "";
  const resolvedDriveFileId = extractGoogleDriveFileId(normalizedImg) || explicitFileId;

  if (normalizedImg && !isSafeAccessibleImageUrl(normalizedImg)) {
    throw new Error("Only verified secure image links can be sent in chat.");
  }
  if (!cleanText && !normalizedImg) {
    throw new Error("Cannot send an empty chat message.");
  }

  const uid = s.uniqueId;
  const rKey = sanitizeChatKey(uid);
  const roomId = buildChatRoomId(uid);
  const nowMs = Number(params.nowMs || Date.now());
  const msgId =
    String(params.msgId || "").trim() || `msg_${nowMs}_${Math.random().toString(36).slice(2, 7)}`;
  const renterName = String(params.renterName || s.name || "Renter").trim();
  const flatName = String(params.flatName || s.assignedFlat || "").trim();
  const propertyName = String(params.propertyName || s.assignedProperty || "").trim();
  const driveFolder = String(params.driveFolder || CHAT_DRIVE_CONFIG.dedicatedSubfolderName).trim();

  const messagePayload = {
    id: msgId,
    roomId,
    text: cleanText,
    imageUrl: normalizedImg,
    fileUrl: normalizedImg,
    driveFileId: normalizedImg ? resolvedDriveFileId : "",
    driveFolder: normalizedImg ? driveFolder : "",
    senderId: uid,
    senderKey: rKey,
    senderName: renterName,
    senderRole: "renter",
    senderSite: "site3_renter",
    recipientRole: "admin",
    recipientSite: "site2_admin",
    targetSite: "site2_admin",
    renterUniqueId: uid,
    renterId: uid,
    isolatedToRenterId: uid,
    visibility: "admin_and_owner_renter",
    createdAtMs: nowMs,
    createdAtIso: new Date(nowMs).toISOString(),
    readBy: [rKey],
  };

  const previewText = cleanText || "📷 Shared an attachment";

  const roomHeaderBase = {
    roomId,
    roomType: "admin_renter",
    participants: [rKey, "admin"],
    allowedRoles: ["renter", "admin"],
    renterUniqueId: uid,
    renterId: uid,
    isolatedToRenterId: uid,
    renterName,
    flatName,
    propertyName,
    lastMessageId: msgId,
    lastMessageText: previewText,
    lastMessageSenderRole: "renter",
    lastMessageAtMs: nowMs,
    ...(normalizedImg
      ? { imageUrl: normalizedImg, fileUrl: normalizedImg, driveFileId: resolvedDriveFileId, driveFolder }
      : {}),
    updatedAtMs: nowMs,
    source: "site3_renter",
    sourceSite: "site3_renter",
    targetSite: "site2_admin",
    recipientRole: "admin",
  };

  const chatsDocBase = {
    renterId: uid,
    uniqueId: uid,
    isolatedToRenterId: uid,
    renterName,
    flatName,
    propertyName,
    roomId,
    allowedRoles: ["renter", "admin"],
    lastMessageId: msgId,
    lastMessageText: previewText,
    lastMessageSenderRole: "renter",
    lastMessageAtMs: nowMs,
    updatedAtMs: nowMs,
    source: "site3_renter",
    sourceSite: "site3_renter",
    targetSite: "site2_admin",
    recipientRole: "admin",
    ...(normalizedImg
      ? { imageUrl: normalizedImg, fileUrl: normalizedImg, driveFileId: resolvedDriveFileId, driveFolder }
      : {}),
  };

  return {
    uid,
    rKey,
    roomId,
    msgId,
    messagePayload,
    roomHeaderBase,
    chatsDocBase,
  };
}

export function parseMessageTimestamp(m) {
  if (!m || typeof m !== "object") return 0;
  if (Number(m.createdAtMs || 0)) return Number(m.createdAtMs);
  if (Number(m.timestampMs || 0)) return Number(m.timestampMs);
  if (typeof m.createdAt?.toMillis === "function") return m.createdAt.toMillis();
  if (typeof m.timestamp?.toMillis === "function") return m.timestamp.toMillis();
  const parsed = Date.parse(String(m.createdAtIso || m.createdAt || m.timestamp || ""));
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function isMessageAuthorizedForRenter(msg, renterUid) {
  if (!msg || typeof msg !== "object") return false;
  const activeUid = normUid(renterUid);
  if (!activeUid) return false;
  const expectedRoomId = buildChatRoomId(activeUid);
  const expectedKey = sanitizeChatKey(activeUid);

  const vis = String(msg.visibility || "").trim().toLowerCase();
  if (vis && INTERNAL_ONLY_VISIBILITIES.has(vis)) return false;

  const recipientRole = String(msg.recipientRole || "").trim().toLowerCase();
  if (
    recipientRole &&
    recipientRole !== "renter" &&
    recipientRole !== "admin" &&
    !isAuthorizedAdminRole(recipientRole)
  ) {
    return false;
  }

  const scopedIds = [
    msg.isolatedToRenterId,
    msg.renterId,
    msg.renterUniqueId,
    msg.targetRenterId,
  ]
    .map((v) => String(v ?? "").trim())
    .filter(Boolean);

  for (const sid of scopedIds) {
    if (!matchUid(sid, activeUid)) return false;
  }

  const recipientId = String(msg.recipientId ?? "").trim();
  if (recipientId && !isAuthorizedAdminRole(recipientId) && !matchUid(recipientId, activeUid)) {
    return false;
  }

  const roomId = String(msg.roomId ?? "").trim();
  if (roomId && roomId.toLowerCase() !== expectedRoomId.toLowerCase()) {
    return false;
  }

  const senderRole = String(msg.senderRole || "").trim().toLowerCase();
  if (senderRole === "renter") {
    const senderId = String(msg.senderId ?? "").trim();
    const senderKey = String(msg.senderKey ?? "").trim().toLowerCase();
    if (senderId && !matchUid(senderId, activeUid)) return false;
    if (senderKey && senderKey !== expectedKey) return false;
    return true;
  }

  if (!senderRole || isAuthorizedAdminRole(senderRole)) {
    const recSite = String(msg.recipientSite || "").trim().toLowerCase();
    if (recSite && !recSite.includes("site3") && !recSite.includes("renter")) {
      return false;
    }
    return true;
  }

  return false;
}

export function mergeAndIsolateChatMessages(params) {
  const {
    roomMessages,
    chatsSubMessages,
    chatsDocArrayMessages,
    chatsDocTopMessage,
    renterUid,
    clearedAtMs = 0,
  } = params;

  const byKey = new Map();
  const seenImgUrls = new Set();

  const addMsg = (raw) => {
    if (!isMessageAuthorizedForRenter(raw, renterUid)) return;
    const ts = parseMessageTimestamp(raw);
    if (clearedAtMs && ts && ts <= clearedAtMs) return;

    const { imageUrl: safeImg, driveFileId } = extractMessageImageFields(raw);
    const txt = sanitizeChatText(raw.text ?? raw.message ?? "");
    if (!safeImg && !txt) return;

    if (safeImg) seenImgUrls.add(safeImg);

    const normalized = {
      ...raw,
      id: String(raw.id || ""),
      imageUrl: safeImg,
      fileUrl: safeImg,
      driveFileId: driveFileId || String(raw.driveFileId || ""),
      text: txt,
      createdAtMs: ts,
      readBy: Array.isArray(raw.readBy) ? raw.readBy.map(String) : [],
    };

    const idKey = normalized.id;
    const sigKey = `${String(normalized.senderRole || "")}|${ts}|${safeImg}|${txt}`;
    const key = idKey || sigKey;

    if (byKey.has(key)) {
      const prev = byKey.get(key);
      byKey.set(key, {
        ...prev,
        ...normalized,
        imageUrl: normalized.imageUrl || prev.imageUrl || "",
        fileUrl: normalized.fileUrl || prev.fileUrl || "",
        driveFileId: normalized.driveFileId || prev.driveFileId || "",
        text: normalized.text || prev.text || "",
        readBy: Array.from(
          new Set([
            ...(Array.isArray(prev.readBy) ? prev.readBy : []),
            ...(Array.isArray(normalized.readBy) ? normalized.readBy : []),
          ])
        ),
      });
    } else {
      byKey.set(key, normalized);
    }
  };

  roomMessages.forEach(addMsg);
  chatsSubMessages.forEach(addMsg);
  chatsDocArrayMessages.forEach(addMsg);

  if (chatsDocTopMessage) {
    const { imageUrl: topImg } = extractMessageImageFields(chatsDocTopMessage);
    const topId = String(chatsDocTopMessage.id || "");
    const alreadyPresent =
      (topId && byKey.has(topId)) || (topImg && seenImgUrls.has(topImg));
    if (!alreadyPresent) {
      addMsg(chatsDocTopMessage);
    }
  }

  return [...byKey.values()].sort(
    (a, b) => Number(a.createdAtMs || 0) - Number(b.createdAtMs || 0)
  );
}

export function countUnreadAdminMessages(messages, renterUid) {
  const rKey = sanitizeChatKey(renterUid);
  return messages.filter((m) => {
    const isMine =
      String(m.senderRole || "").toLowerCase() === "renter" || m.senderKey === rKey;
    if (isMine) return false;
    return !(Array.isArray(m.readBy) && m.readBy.includes(rKey));
  }).length;
}

const INLINE_IMG_URL_RE =
  /https?:\/\/(?:lh3\.googleusercontent\.com\/(?:d|drive-viewer)\/[^\s]+|drive\.google\.com\/(?:file\/d\/|open\?|uc\?|thumbnail\?)[^\s]+|drive\.usercontent\.google\.com\/[^\s]+|docs\.google\.com\/uc\?[^\s]+|firebasestorage\.googleapis\.com\/[^\s]+|[^\s]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg)(?:\?[^\s]*)?)/gi;

export function resolveChatBubbleContent(m) {
  const rec = m || {};
  const { imageUrl: fieldImg, driveFileId: fieldFileId, rawUrl } = extractMessageImageFields(rec);
  const rawTxt = String(rec.text ?? rec.message ?? "").trim();

  let imgSrc = fieldImg;
  let driveFileId = fieldFileId;
  let cleanText = rawTxt;

  if (cleanText) {
    const matchedUrls = cleanText.match(INLINE_IMG_URL_RE) || [];
    if (!imgSrc && matchedUrls.length) {
      const inlineId = extractGoogleDriveFileId(matchedUrls[0]);
      const normalizedInline = normalizeDriveDirectUrl(matchedUrls[0], inlineId);
      if (isSafeAccessibleImageUrl(normalizedInline)) {
        imgSrc = normalizedInline;
        if (!driveFileId && inlineId) driveFileId = inlineId;
      }
    }
    if (rawUrl) {
      cleanText = cleanText.split(rawUrl).join("");
    }
    if (imgSrc) {
      cleanText = cleanText.split(imgSrc).join("");
    }
    cleanText = cleanText.replace(INLINE_IMG_URL_RE, "").trim();
  }

  const fallbackUrls = imgSrc ? getDriveImageFallbackUrls(imgSrc, driveFileId) : [];

  return { imgSrc, fallbackUrls, driveFileId, cleanText };
}

/* ======================================================================
 * PRIVATE CHAT ACTIONS (READ RECEIPTS & OUTBOUND SEND)
 * ==================================================================== */
export async function markChatRead() {
  if (!isActiveRenterSession(state.session)) return;
  const uid = state.session.uniqueId;
  const roomId = buildChatRoomId(uid);
  const rKey = sanitizeChatKey(uid);
  await Promise.allSettled([
    updateDoc(doc(db, COLLECTIONS.CHAT_ROOMS, roomId), {
      "unreadCountByRole.renter": 0,
      [`unreadByParticipant.${rKey}`]: 0,
    }),
    updateDoc(doc(db, "chats", uid), {
      "unreadCountByRole.renter": 0,
      [`unreadByParticipant.${rKey}`]: 0,
    }),
  ]);
  const unread = state.chatMessages.filter(
    (m) => m.senderRole !== "renter" && !(Array.isArray(m.readBy) && m.readBy.includes(rKey))
  );
  await Promise.all(
    unread.flatMap((m) => [
      updateDoc(doc(db, COLLECTIONS.CHAT_ROOMS, roomId, "messages", m.id), {
        readBy: arrayUnion(rKey),
      }).catch(() => {}),
      updateDoc(doc(db, "chats", uid, "messages", m.id), {
        readBy: arrayUnion(rKey),
      }).catch(() => {}),
    ])
  );
}

export async function sendChat(textVal, fileObj = null) {
  const s = state.session;
  if (!s || (!textVal && !fileObj)) return;
  state.chatSending = true;
  state.chatError = "";
  chatHandlers.onRender();
  try {
    const activeSession = assertActiveRenterSession(s);
    let imageUrl = "";
    let driveFileId = "";
    let driveFolder = "";
    if (fileObj) {
      validateChatImageFile(fileObj);
      const comp = await compressAndStampImage(fileObj);
      const up = await uploadChatImageToDrive({
        session: activeSession,
        fileBase64: comp.base64,
        mimeType: comp.mimeType,
      });
      imageUrl = up.imageUrl;
      driveFileId = up.fileId;
      driveFolder = up.driveFolder;
    }

    const built = buildOutboundChatPayloads({
      session: activeSession,
      text: textVal,
      imageUrl,
      driveFileId,
      driveFolder,
      renterName: state.flat?.renterName || activeSession.name,
      flatName: state.flat?.flatName || activeSession.assignedFlat || "",
      propertyName: state.property?.name || activeSession.assignedProperty || "",
    });

    const { uid, rKey, roomId, msgId, messagePayload, roomHeaderBase, chatsDocBase } = built;

    const writePromise = Promise.allSettled([
      setDoc(
        doc(db, COLLECTIONS.CHAT_ROOMS, roomId),
        {
          ...roomHeaderBase,
          unreadCountByRole: { admin: increment(1), renter: 0 },
          unreadByParticipant: { admin: increment(1), [rKey]: 0 },
        },
        { merge: true }
      ),
      setDoc(doc(db, COLLECTIONS.CHAT_ROOMS, roomId, "messages", msgId), messagePayload),
      setDoc(
        doc(db, "chats", uid),
        {
          ...chatsDocBase,
          unreadCountByRole: { admin: increment(1), renter: 0 },
          unreadByParticipant: { admin: increment(1), [rKey]: 0 },
          messages: arrayUnion(messagePayload),
        },
        { merge: true }
      ),
      setDoc(doc(db, "chats", uid, "messages", msgId), messagePayload),
    ]);

    writePromise.then((results) => {
      if (results.every((r) => r.status === "rejected")) {
        state.chatError = sanitizeUserFacingMessage(
          results[0]?.reason?.message,
          "Could not send message. Please retry."
        );
        showToast(state.chatError, "error", { title: "Message Failed" });
        chatHandlers.onRender();
      }
    });

    await Promise.race([
      writePromise,
      new Promise((resolve) => setTimeout(resolve, 600)),
    ]);
    if (fileObj) {
      showToast("Photo uploaded and sent.", "success", { title: "Photo Sent" });
    }
  } catch (err) {
    state.chatError = sanitizeUserFacingMessage(err?.message, "Could not send message. Please try again.");
    showToast(state.chatError, "error", { title: "Message Failed" });
  } finally {
    state.chatSending = false;
    chatHandlers.onRender();
  }
}