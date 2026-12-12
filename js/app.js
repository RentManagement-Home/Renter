import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  db,
  COLLECTIONS,
  STORAGE_KEYS,
  ACCESS_DENIED_MSG,
  SESSION_REVOCATION_MESSAGES,
  configureFirebaseAuthPersistence,
} from "./config.js";
import {
  sanitizeUserFacingMessage,
  showToast,
  matchUid,
  isRenterRole,
  isBlockedUser,
  normalizeAccountStatus,
  sanitizeMediaUid,
  formatMonthLabel,
  formatDateTimeIST,
  todayISOIST,
  compressAndStampImage,
} from "./utils.js";
import {
  callAppsScript,
  uploadImageToDrive,
} from "./api-drive.js";
import {
  state,
  applyTheme,
  normalizePortalTab,
  saveStoredSession,
  saveStoredUiState,
  syncPortalHistory,
  initRouterListeners,
} from "./state-router.js";
import { isSessionRemembered } from "./session-persistence.js";
import {
  initAuthHandlers,
  generateSessionId,
  persistSessionToFirestore,
  forceLogout,
} from "./auth-session.js";
import {
  initSyncHandlers,
  startBrandingListener,
  refreshAppsScriptData,
  startSessionListeners,
} from "./firebase-sync.js";
import {
  initChatHandlers,
  markChatRead,
  sendChat,
} from "./chat.js";
import { mountPaymentRoseEffects } from "./payment-rose.js";
import {
  initPwa,
  triggerPwaInstall,
  closeIosInstallGuide,
} from "./pwa.js";
import {
  renderLogin,
  renderPortal,
} from "./views.js";

/* ======================================================================
 * APPLICATION RENDER ORCHESTRATOR
 * ==================================================================== */
export function render(options = {}) {
  const historyMode = options?.historyMode || "auto";
  if (state.session) {
    state.activeTab = normalizePortalTab(state.activeTab, "dashboard");
    state.selectedReceiptId = state.selectedReceipt?.id
      ? String(state.selectedReceipt.id)
      : "";
    saveStoredUiState();
    syncPortalHistory(historyMode);
  }
  const root = document.getElementById("app");
  if (!root) return;
  root.innerHTML = state.session ? renderPortal() : renderLogin();
  bindEvents();
  mountPaymentRoseEffects();

  // Render QR canvases if visible
  ["upi-qr-canvas", "receipt-qr-canvas"].forEach((id) => {
    const canvas = document.getElementById(id);
    if (canvas && canvas.dataset.upiUri && window.QRCode) {
      window.QRCode.toCanvas(canvas, canvas.dataset.upiUri, {
        width: id === "upi-qr-canvas" ? 200 : 164,
        margin: 1,
      });
    }
  });

  const chatBox = document.getElementById("chat-scroll-box");
  if (chatBox) chatBox.scrollTop = chatBox.scrollHeight;
}

/* ======================================================================
 * DOM EVENT BINDINGS
 * ==================================================================== */
export function bindEvents() {
  // Login Form
  const loginRemember = document.getElementById("login-remember");
  if (loginRemember) {
    loginRemember.addEventListener("change", () => {
      state.rememberMe = Boolean(loginRemember.checked);
    });
  }

  const loginForm = document.getElementById("login-form");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const u = document.getElementById("login-user").value.trim().toLowerCase();
      const p = document.getElementById("login-pass").value;
      const rememberMe = Boolean(document.getElementById("login-remember")?.checked);
      state.rememberMe = rememberMe;
      state.loginError = "";
      state.kickoutNotice = "";
      state.loginBusy = true;
      render();
      try {
        const all = [];
        for (const col of [COLLECTIONS.PRIMARY_USERS, COLLECTIONS.FALLBACK_USERS]) {
          try {
            const snap = await getDocs(collection(db, col));
            snap.forEach((d) => all.push({ docId: d.id, collection: col, ...d.data() }));
          } catch (_) {}
        }
        const matched = all.find((r) => {
          const ru = String(r.username || r.userName || "").trim().toLowerCase();
          const rid = String(r.uniqueId || r.renterId || r.userId || "").trim().toLowerCase();
          return (ru === u || (rid && rid === u)) && String(r.password || "") === p;
        });
        if (!matched) {
          state.loginError = "Invalid Username or Password.";
        } else if (!isRenterRole(matched.role)) {
          state.loginError = ACCESS_DENIED_MSG;
        } else if (normalizeAccountStatus(matched) === "blocked" || isBlockedUser(matched)) {
          state.loginError = SESSION_REVOCATION_MESSAGES.BLOCKED;
        } else {
          const uid = String(matched.uniqueId || matched.renterId || matched.userId || "").trim();
          if (!uid) {
            state.loginError = "Your Renter account is missing a Unique ID.";
          } else {
            const nowMs = Date.now();
            const sessionId = generateSessionId(nowMs);
            const sess = {
              docId: matched.docId,
              collection: matched.collection,
              username: String(matched.username || "").trim(),
              uniqueId: uid,
              name: String(matched.name || matched.username || "Renter").trim(),
              email: String(matched.email || "").trim(),
              role: "renter",
              status: "active",
              sessionId,
              rememberMe,
              aadhaar: String(matched.aadhaar || ""),
              assignedProperty: String(matched.assignedProperty || ""),
              assignedFlat: String(matched.assignedFlat || ""),
              propertyId: String(matched.propertyId || ""),
              flatId: String(matched.flatId || ""),
              renterPhotoUrl: String(matched.renterPhotoUrl || ""),
              aadhaarFrontUrl: String(matched.aadhaarFrontUrl || ""),
              aadhaarBackUrl: String(matched.aadhaarBackUrl || ""),
              loggedInAtMs: nowMs,
            };
            await configureFirebaseAuthPersistence(rememberMe);
            await persistSessionToFirestore(sess);
            const persistedSession = saveStoredSession(sess, rememberMe);
            state.session = persistedSession;
            state.loginBusy = false;
            startSessionListeners(persistedSession);
            render();
            showToast("Signed in successfully.", "success", { title: "Welcome Back" });
            return;
          }
        }
      } catch {
        state.loginError = "Connection error while verifying credentials.";
      }
      state.loginBusy = false;
      if (state.loginError) {
        showToast(state.loginError, "error", { title: "Sign In Failed" });
      }
      render();
    });
  }

  const toggleLoginPass = document.getElementById("toggle-login-pass");
  if (toggleLoginPass) {
    toggleLoginPass.addEventListener("click", () => {
      state.showPass = !state.showPass;
      const passInput = document.getElementById("login-pass");
      if (passInput) {
        passInput.type = state.showPass ? "text" : "password";
      }
      toggleLoginPass.setAttribute("aria-label", state.showPass ? "Hide password" : "Show password");
      toggleLoginPass.setAttribute("aria-pressed", state.showPass ? "true" : "false");
      toggleLoginPass.innerHTML = state.showPass
        ? `<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/></svg>`
        : `<svg xmlns="http://www.w3.org/2000/svg" class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;
    });
  }

  const forgotPassHelpBtn = document.getElementById("forgot-pass-help-btn");
  if (forgotPassHelpBtn) {
    forgotPassHelpBtn.addEventListener("click", () => {
      state.showForgotHelp = !state.showForgotHelp;
      forgotPassHelpBtn.setAttribute("aria-expanded", state.showForgotHelp ? "true" : "false");
      const slot = document.getElementById("forgot-pass-help-slot");
      if (slot) {
        slot.innerHTML = state.showForgotHelp
          ? `<p class="mt-2 rounded-xl border border-teal-200 bg-teal-50/80 px-3 py-2 text-xs text-[#0f766e]">For account security, Renter passwords are reset directly by your Property Admin.</p>`
          : "";
      }
    });
  }

  // Tab Switching
  document.querySelectorAll("[data-tab]").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      state.mobileMenuOpen = false;
      state.passwordFeedback = { error: "", success: "", busy: false };
      state.profileFeedback = { error: "", success: "", busy: false };
      if (btn.dataset.tab !== "manage-profile") state.profileAction = "";
      render();
    })
  );

  // Quick Actions
  document.querySelectorAll("[data-action]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const act = btn.dataset.action;
      if (act === "logout") forceLogout("", { clearRemote: true, notifyLogout: true });
      if (act === "refresh-ws") refreshAppsScriptData({ notify: true });
      if (act === "open-chat") {
        state.mobileMenuOpen = false;
        state.chatOpen = true;
        markChatRead();
        render();
      }
      if (act === "open-notifs") {
        state.mobileMenuOpen = false;
        state.notifsOpen = true;
        const hadUnread = state.notifications.some((n) => !state.readNotifIds.has(n.id));
        state.notifications.forEach((n) => state.readNotifIds.add(n.id));
        localStorage.setItem(STORAGE_KEYS.READ_NOTIFS, JSON.stringify([...state.readNotifIds]));
        render();
        if (hadUnread) {
          showToast("Notices marked as read.", "info", { title: "Notices" });
        }
      }
      if (act === "open-contact") {
        state.mobileMenuOpen = false;
        state.contactOpen = true;
        render();
      }
      if (act === "toggle-mobile-menu") {
        const opening = !state.mobileMenuOpen;
        state.mobileMenuOpen = opening;
        render({ historyMode: opening ? "push" : "pop-if-back" });
      }
      if (act === "close-mobile-menu") {
        state.mobileMenuOpen = false;
        render({ historyMode: "pop-if-back" });
      }
      if (act === "toggle-profile-menu") {
        const opening = !state.profileMenuOpen;
        state.profileMenuOpen = opening;
        render({ historyMode: opening ? "push" : "pop-if-back" });
      }
      if (act === "toggle-qr") {
        const opening = !state.qrOpen;
        state.qrOpen = opening;
        render({ historyMode: opening ? "push" : "pop-if-back" });
      }
      if (act === "open-full-profile") {
        state.profileMenuOpen = false;
        state.profileModalOpen = false;
        state.activeTab = "profile";
        state.profileFeedback = { error: "", success: "", busy: false };
        state.passwordFeedback = { error: "", success: "", busy: false };
        render();
      }
      if (act === "install-pwa") {
        const wasMenuOpen = state.mobileMenuOpen;
        state.mobileMenuOpen = false;
        void triggerPwaInstall().then((res) => {
          if (wasMenuOpen && (res?.status === "unavailable" || res?.status === "iframe-blocked")) {
            render({ historyMode: "skip" });
          }
        });
      }
    })
  );

  // Overlays Close
  document.querySelectorAll("[data-close-overlay]").forEach((el) =>
    el.addEventListener("click", () => {
      const t = el.dataset.closeOverlay;
      if (t === "receipt") state.selectedReceipt = null;
      if (t === "chat") state.chatOpen = false;
      if (t === "notifs") state.notifsOpen = false;
      if (t === "contact") state.contactOpen = false;
      if (t === "lightbox") state.lightbox = null;
      if (t === "profile-menu") state.profileMenuOpen = false;
      if (t === "profile-modal") {
        state.profileModalOpen = false;
        state.profileAction = "";
      }
      if (t === "ios-install") {
        closeIosInstallGuide();
        render({ historyMode: "skip" });
        return;
      }
      render({ historyMode: "pop-if-back" });
    })
  );

  // Open Receipt
  document.querySelectorAll("[data-open-receipt]").forEach((btn) =>
    btn.addEventListener("click", () => {
      state.selectedReceipt = state.bills.find((b) => String(b.id) === btn.dataset.openReceipt) || null;
      render();
    })
  );

  // Zoom Lightbox
  document.querySelectorAll("[data-zoom-src]").forEach((btn) =>
    btn.addEventListener("click", () => {
      let fallbacks = [];
      if (btn.dataset.zoomFallbacks) {
        try {
          fallbacks = JSON.parse(btn.dataset.zoomFallbacks);
        } catch (_) {}
      }
      state.lightbox = {
        src: btn.dataset.zoomSrc,
        title: btn.dataset.zoomTitle || "Preview",
        fallbacks,
      };
      render();
    })
  );

  // Resilient Google Drive Chat & Lightbox Image Fallback Loader
  document.querySelectorAll('img[data-chat-img="1"]').forEach((imgEl) => {
    imgEl.addEventListener("error", () => {
      let urls = [];
      try {
        urls = JSON.parse(imgEl.dataset.fallbacks || "[]");
      } catch (_) {}
      const nextIdx = Number(imgEl.dataset.fallbackIdx || "0") + 1;
      if (Array.isArray(urls) && nextIdx < urls.length && urls[nextIdx]) {
        imgEl.dataset.fallbackIdx = String(nextIdx);
        imgEl.src = urls[nextIdx];
        const parentBtn = imgEl.closest("[data-zoom-src]");
        if (parentBtn) parentBtn.dataset.zoomSrc = urls[nextIdx];
      } else {
        imgEl.classList.add("hidden");
        const fallbackNotice = imgEl.parentElement?.querySelector('[data-chat-img-fallback="1"]');
        if (fallbackNotice) fallbackNotice.classList.remove("hidden");
      }
    });
    imgEl.addEventListener("load", () => {
      const box = document.getElementById("chat-scroll-box");
      if (box) box.scrollTop = box.scrollHeight;
    });
  });

  // Copy UPI
  document.querySelectorAll("[data-copy-upi]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(btn.dataset.copyUpi);
        btn.textContent = "Copied";
        showToast("UPI ID copied to clipboard.", "success", { title: "Copied" });
        setTimeout(() => (btn.textContent = "Copy"), 1800);
      } catch (_) {
        showToast("Could not copy UPI ID.", "error", { title: "Copy Failed" });
      }
    })
  );

  // Meter Photo Capture & Upload
  document.querySelectorAll("[data-trigger-meter]").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelector(`[data-meter-input="${btn.dataset.triggerMeter}"]`)?.click();
    })
  );
  document.querySelectorAll("[data-meter-input]").forEach((inp) =>
    inp.addEventListener("change", async () => {
      const file = inp.files?.[0];
      if (!file || !state.session) return;
      const cat = inp.dataset.meterInput;
      state.uploadingSlot = cat;
      state.slotFeedback[cat] = "";
      render();
      try {
        const s = state.session;
        const flatName = state.flat?.flatName || s.assignedFlat || "Flat";
        const propName = state.property?.name || s.assignedProperty || "Property";
        const comp = await compressAndStampImage(file, [
          `KirayaHub Verified Meter | ID: ${s.uniqueId} | ${flatName}`,
          `${propName} | ${formatDateTimeIST(Date.now())} IST`,
        ]);
        const up = await uploadImageToDrive({
          fileBase64: comp.base64,
          fileName: `${s.uniqueId}_${cat}_${state.monthKey}.jpg`,
          mimeType: comp.mimeType,
          category: `meter_${cat}`,
          label: `${s.uniqueId}_${flatName}`,
        });
        const nowMs = Date.now();
        const uploadedAt = formatDateTimeIST(nowMs);
        const rDocId = `${sanitizeMediaUid(s.uniqueId)}__${state.monthKey}`;
        const hDocId = `${sanitizeMediaUid(s.uniqueId)}__${cat}__${state.monthKey}`;
        await setDoc(
          doc(db, COLLECTIONS.MEDIA_RENTERS, rDocId),
          {
            id: rDocId,
            uniqueId: s.uniqueId,
            renterName: state.flat?.renterName || s.name,
            flatId: state.flat?.id || s.flatId || "",
            flatName,
            propertyId: state.property?.id || s.propertyId || "",
            propertyName: propName,
            monthKey: state.monthKey,
            monthLabel: formatMonthLabel(state.monthKey),
            slots: {
              [cat]: {
                category: cat,
                status: "uploaded",
                fileId: up.fileId,
                imageUrl: up.directUrl,
                uploadedAt,
                uploadedAtMs: nowMs,
                uploadedBy: `${s.name} (${s.uniqueId})`,
                rejectionReason: "",
              },
            },
            updatedAtMs: nowMs,
            updatedAt: uploadedAt,
          },
          { merge: true }
        );
        await setDoc(
          doc(db, COLLECTIONS.MEDIA_HISTORY, hDocId),
          {
            id: hDocId,
            uniqueId: s.uniqueId,
            renterName: state.flat?.renterName || s.name,
            flatName,
            propertyName: propName,
            category: cat,
            monthKey: state.monthKey,
            fileId: up.fileId,
            imageUrl: up.directUrl,
            uploadedAt,
            uploadedAtMs: nowMs,
          },
          { merge: true }
        );
        state.slotFeedback[cat] = "Photo uploaded and locked for verification.";
        showToast("Photo uploaded and locked for verification.", "success", { title: "Photo Uploaded" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Photo upload failed. Please try again.");
        state.slotFeedback[cat] = safeErr;
        showToast(safeErr, "error", { title: "Upload Failed" });
      } finally {
        state.uploadingSlot = null;
        render();
      }
    })
  );

  // UTR Payment Submit
  const utrForm = document.getElementById("utr-form");
  if (utrForm) {
    utrForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const utr = document.getElementById("utr-num").value.replace(/\s+/g, "").toUpperCase();
      const amt = Number(document.getElementById("utr-amt").value);
      const mode = document.getElementById("utr-mode").value;
      const file = document.getElementById("utr-file").files?.[0];
      state.utrFeedback = { error: "", success: "", busy: false };

      if (!/^[A-Z0-9]{12,22}$/.test(utr)) {
        state.utrFeedback.error = "UTR must be 12 to 22 letters/digits.";
        showToast(state.utrFeedback.error, "error", { title: "Invalid UTR" });
        return render();
      }
      if (state.allUtrNumbers.some((x) => x.replace(/\s+/g, "").toUpperCase() === utr)) {
        state.utrFeedback.error = `Duplicate UTR detected: ${utr} already submitted.`;
        showToast(state.utrFeedback.error, "error", { title: "Duplicate UTR" });
        return render();
      }
      if (!file) {
        state.utrFeedback.error = "Please attach your payment screenshot.";
        showToast(state.utrFeedback.error, "error", { title: "Attachment Required" });
        return render();
      }

      state.utrFeedback.busy = true;
      render();
      try {
        const s = state.session;
        const comp = await compressAndStampImage(file);
        const up = await uploadImageToDrive({
          fileBase64: comp.base64,
          fileName: `UTR_${s.uniqueId}_${utr}.jpg`,
          mimeType: comp.mimeType,
          category: "utr_payment",
          label: `${s.uniqueId}_${utr}`,
        });
        const latest = state.bills[0];
        const res = await callAppsScript("submit_utr_payment", {
          payment: {
            id: `UTR_${s.uniqueId}_${Date.now()}`,
            renterName: state.flat?.renterName || s.name,
            propertyName: state.property?.name || s.assignedProperty || "",
            flatName: state.flat?.flatName || s.assignedFlat || "",
            uniqueId: s.uniqueId,
            amount: amt,
            utrNumber: utr,
            billingMonth: latest?.billingMonth || "Current Month",
            receiptId: latest?.id || "",
            paymentDate: todayISOIST(),
            paymentMode: mode,
            proofUrl: up.directUrl,
            proofFileId: up.fileId,
            status: "Pending",
          },
        });
        if (res.ok === false) throw new Error(sanitizeUserFacingMessage(res.error, "Payment submission failed."));
        state.allUtrNumbers.push(utr);
        if (Array.isArray(res.data)) {
          state.myUtrs = res.data.filter((u) => matchUid(u.uniqueId, s.uniqueId));
        }
        state.utrFeedback = { error: "", success: `UTR ${utr} submitted for Admin verification.`, busy: false };
        showToast(state.utrFeedback.success, "success", { title: "Payment Submitted" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Submission failed. Please try again.");
        state.utrFeedback = { error: safeErr, success: "", busy: false };
        showToast(safeErr, "error", { title: "Submission Failed" });
      }
      render();
    });
  }

  // Maintenance Complaint Submit
  const maintForm = document.getElementById("maint-form");
  if (maintForm) {
    maintForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const cat = document.getElementById("maint-cat").value;
      const prio = document.getElementById("maint-prio").value;
      const desc = document.getElementById("maint-desc").value.trim();
      const file = document.getElementById("maint-file").files?.[0];
      state.maintFeedback = { error: "", success: "", busy: true };
      render();
      try {
        const s = state.session;
        const nowMs = Date.now();
        const ticketId = `TKT-${String(nowMs).slice(-6)}`;
        let photoUrl = "";
        let photoFileId = "";
        if (file) {
          const comp = await compressAndStampImage(file);
          const up = await uploadImageToDrive({
            fileBase64: comp.base64,
            fileName: `TKT_${s.uniqueId}_${nowMs}.jpg`,
            mimeType: comp.mimeType,
            category: "maintenance_issue",
            label: `${s.uniqueId}_${ticketId}`,
          });
          photoUrl = up.directUrl;
          photoFileId = up.fileId;
        }
        const ticket = {
          id: `tkt_${nowMs}`,
          ticketId,
          uniqueId: s.uniqueId,
          renterId: s.uniqueId,
          userName: state.flat?.renterName || s.name,
          renterName: state.flat?.renterName || s.name,
          propertyId: state.property?.id || s.propertyId || "",
          propertyName: state.property?.name || s.assignedProperty || "",
          flatId: state.flat?.id || s.flatId || "",
          flatName: state.flat?.flatName || s.assignedFlat || "",
          category: cat,
          priority: prio,
          issue: desc,
          description: desc,
          photoUrl,
          photoFileId,
          status: "Pending",
          adminNotes: "",
          date: todayISOIST(),
          createdAtMs: nowMs,
          updatedAt: formatDateTimeIST(nowMs),
        };
        await setDoc(doc(db, COLLECTIONS.MAINTENANCE, ticket.id), ticket);
        callAppsScript("submit_maintenance_ticket", { ticket }).catch(() => {});
        state.maintFeedback = { error: "", success: "Maintenance request saved successfully.", busy: false };
        showToast(state.maintFeedback.success, "success", { title: "Request Saved" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Failed to log request. Please try again.");
        state.maintFeedback = { error: safeErr, success: "", busy: false };
        showToast(safeErr, "error", { title: "Submission Failed" });
      }
      render();
    });
  }

  // Private Chat Composer
  const chatForm = document.getElementById("chat-form");
  const chatAttachBtn = document.getElementById("chat-attach-btn");
  const chatFile = document.getElementById("chat-file");
  if (chatForm) {
    chatForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const inp = document.getElementById("chat-input");
      const val = inp.value.trim();
      if (!val) return;
      inp.value = "";
      await sendChat(val);
    });
  }
  if (chatAttachBtn && chatFile) {
    chatAttachBtn.addEventListener("click", () => chatFile.click());
    chatFile.addEventListener("change", async () => {
      if (chatFile.files?.[0]) {
        const inp = document.getElementById("chat-input");
        const txt = inp?.value.trim() || "";
        const fileObj = chatFile.files[0];
        if (inp) inp.value = "";
        chatFile.value = "";
        await sendChat(txt, fileObj);
      }
    });
  }

  // Manage My Profile Actions (Change Name, Username, Email, Password, Theme)
  document.querySelectorAll("[data-profile-action]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const target = btn.dataset.profileAction;
      const nextAction = state.profileAction === target ? "" : target;
      state.profileAction = nextAction;
      state.profileFeedback = { error: "", success: "", busy: false };
      state.passwordFeedback = { error: "", success: "", busy: false };
      render({ historyMode: nextAction ? "push" : "pop-if-back" });
    })
  );

  document.querySelectorAll("[data-select-theme]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const chosen = btn.dataset.selectTheme || "light";
      state.theme = chosen;
      applyTheme(chosen);
      const labelMap = { dark: "Dark Mode", light: "White Mode", system: "System" };
      state.profileFeedback = {
        error: "",
        success: `Theme switched to ${labelMap[chosen] || "White Mode"}.`,
        busy: false,
      };
      showToast(state.profileFeedback.success, "success", { title: "Theme Updated" });
      render();
    })
  );

  const mpNameForm = document.getElementById("mp-name-form");
  if (mpNameForm) {
    mpNameForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.session) return;
      const newName = document.getElementById("mp-name-input").value.trim();
      state.profileFeedback = { error: "", success: "", busy: false };
      if (newName.length < 2) {
        state.profileFeedback.error = "Name must be at least 2 characters.";
        showToast(state.profileFeedback.error, "error", { title: "Invalid Name" });
        return render();
      }
      state.profileFeedback.busy = true;
      render();
      try {
        const s = state.session;
        await updateDoc(doc(db, s.collection, s.docId), {
          name: newName,
          updatedAtMs: Date.now(),
        });
        state.session = saveStoredSession(
          { ...s, name: newName },
          isSessionRemembered(s)
        );
        state.profileFeedback = {
          error: "",
          success: "Your display name has been updated.",
          busy: false,
        };
        showToast(state.profileFeedback.success, "success", { title: "Saved Successfully" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Could not update name. Please try again.");
        state.profileFeedback = {
          error: safeErr,
          success: "",
          busy: false,
        };
        showToast(safeErr, "error", { title: "Update Failed" });
      }
      render();
    });
  }

  const mpUserForm = document.getElementById("mp-username-form");
  if (mpUserForm) {
    mpUserForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.session) return;
      const rawUser = document.getElementById("mp-username-input").value.trim();
      const cleanUser = rawUser.replace(/^@+/, "");
      state.profileFeedback = { error: "", success: "", busy: false };
      if (!/^[a-zA-Z0-9._-]{3,30}$/.test(cleanUser)) {
        state.profileFeedback.error = "Username must be 3–30 characters (letters, numbers, ., _, -).";
        showToast(state.profileFeedback.error, "error", { title: "Invalid Username" });
        return render();
      }
      state.profileFeedback.busy = true;
      render();
      try {
        const s = state.session;
        const lowerTarget = cleanUser.toLowerCase();
        let taken = false;
        for (const col of [COLLECTIONS.PRIMARY_USERS, COLLECTIONS.FALLBACK_USERS]) {
          try {
            const snap = await getDocs(collection(db, col));
            snap.forEach((d) => {
              if (col === s.collection && d.id === s.docId) return;
              const u = String(d.data()?.username || d.data()?.userName || "").trim().toLowerCase();
              if (u && u === lowerTarget) taken = true;
            });
          } catch (_) {}
        }
        if (taken) {
          state.profileFeedback = {
            error: `Username "@${cleanUser}" is already taken. Please choose another.`,
            success: "",
            busy: false,
          };
          showToast(state.profileFeedback.error, "error", { title: "Username Taken" });
          return render();
        }
        await updateDoc(doc(db, s.collection, s.docId), {
          username: cleanUser,
          updatedAtMs: Date.now(),
        });
        state.session = saveStoredSession(
          { ...s, username: cleanUser },
          isSessionRemembered(s)
        );
        state.profileFeedback = {
          error: "",
          success: `Username updated to @${cleanUser}.`,
          busy: false,
        };
        showToast(state.profileFeedback.success, "success", { title: "Saved Successfully" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Could not update username. Please try again.");
        state.profileFeedback = {
          error: safeErr,
          success: "",
          busy: false,
        };
        showToast(safeErr, "error", { title: "Update Failed" });
      }
      render();
    });
  }

  const mpEmailForm = document.getElementById("mp-email-form");
  if (mpEmailForm) {
    mpEmailForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.session) return;
      const newEmail = document.getElementById("mp-email-input").value.trim();
      state.profileFeedback = { error: "", success: "", busy: false };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        state.profileFeedback.error = "Please enter a valid email address.";
        showToast(state.profileFeedback.error, "error", { title: "Invalid Email" });
        return render();
      }
      state.profileFeedback.busy = true;
      render();
      try {
        const s = state.session;
        await updateDoc(doc(db, s.collection, s.docId), {
          email: newEmail,
          updatedAtMs: Date.now(),
        });
        state.session = saveStoredSession(
          { ...s, email: newEmail },
          isSessionRemembered(s)
        );
        state.profileFeedback = {
          error: "",
          success: "Your email address has been updated.",
          busy: false,
        };
        showToast(state.profileFeedback.success, "success", { title: "Saved Successfully" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Could not update email. Please try again.");
        state.profileFeedback = {
          error: safeErr,
          success: "",
          busy: false,
        };
        showToast(safeErr, "error", { title: "Update Failed" });
      }
      render();
    });
  }

  // Change Password Form
  const cpToggleShow = document.getElementById("cp-toggle-show");
  if (cpToggleShow) {
    cpToggleShow.addEventListener("change", () => {
      const inputType = cpToggleShow.checked ? "text" : "password";
      ["cp-current", "cp-new", "cp-confirm"].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.type = inputType;
      });
    });
  }
  const cpForm = document.getElementById("change-password-form");
  if (cpForm) {
    cpForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!state.session) return;
      const currentPass = document.getElementById("cp-current").value;
      const newPass = document.getElementById("cp-new").value;
      const confirmPass = document.getElementById("cp-confirm").value;
      state.passwordFeedback = { error: "", success: "", busy: false };

      if (!currentPass || !newPass || !confirmPass) {
        state.passwordFeedback.error = "Please fill in all password fields.";
        showToast(state.passwordFeedback.error, "error", { title: "Missing Fields" });
        return render();
      }
      if (newPass.length < 4) {
        state.passwordFeedback.error = "New password must be at least 4 characters long.";
        showToast(state.passwordFeedback.error, "error", { title: "Weak Password" });
        return render();
      }
      if (newPass !== confirmPass) {
        state.passwordFeedback.error = "New password and confirm password do not match.";
        showToast(state.passwordFeedback.error, "error", { title: "Password Mismatch" });
        return render();
      }
      if (newPass === currentPass) {
        state.passwordFeedback.error = "New password must be different from your current password.";
        showToast(state.passwordFeedback.error, "error", { title: "Invalid Password" });
        return render();
      }

      state.passwordFeedback.busy = true;
      render();
      try {
        const s = state.session;
        const userRef = doc(db, s.collection, s.docId);
        const snap = await getDoc(userRef);
        if (!snap.exists()) {
          forceLogout("Your Renter account was removed by the Administrator. You have been signed out.");
          return;
        }
        const liveData = snap.data() || {};
        if (String(liveData.password || "") !== currentPass) {
          state.passwordFeedback = {
            error: "Current password is incorrect.",
            success: "",
            busy: false,
          };
          showToast(state.passwordFeedback.error, "error", { title: "Incorrect Password" });
          return render();
        }
        const nowMs = Date.now();
        await updateDoc(userRef, {
          password: newPass,
          passwordUpdatedAtMs: nowMs,
          passwordUpdatedAt: formatDateTimeIST(nowMs),
        });
        state.passwordFeedback = {
          error: "",
          success: "Password updated successfully! Use your new password next time you sign in.",
          busy: false,
        };
        showToast("Password updated successfully.", "success", { title: "Saved Successfully" });
      } catch (err) {
        const safeErr = sanitizeUserFacingMessage(err?.message, "Could not update password. Please try again.");
        state.passwordFeedback = {
          error: safeErr,
          success: "",
          busy: false,
        };
        showToast(safeErr, "error", { title: "Update Failed" });
      }
      render();
    });
  }
}

/* ======================================================================
 * MODULE CALLBACK WIRING & BOOT (FIREBASE SESSION PERSISTENCE HYDRATION)
 * ==================================================================== */
initAuthHandlers({ onRender: render });
initSyncHandlers({ onRender: render });
initChatHandlers({ onRender: render });
initRouterListeners({ onRender: render, onChatOpen: markChatRead });
initPwa({ onUpdate: () => render({ historyMode: "skip" }) });

startBrandingListener();
applyTheme(state.theme);

if (state.session) {
  const remembered = isSessionRemembered(state.session);
  void configureFirebaseAuthPersistence(remembered);
  if (!state.session.sessionId) {
    state.session = saveStoredSession(
      {
        ...state.session,
        status: "active",
        sessionId: generateSessionId(),
      },
      remembered
    );
    persistSessionToFirestore(state.session).finally(() => {
      if (state.session) startSessionListeners(state.session);
    });
  } else {
    startSessionListeners(state.session);
  }
} else {
  void configureFirebaseAuthPersistence(false);
}

render();