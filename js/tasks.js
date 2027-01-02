import {
    db, auth, ref, onValue, update, get,
    query, orderByChild, equalTo,
    S, t, RIDER_API_URL, PHONEPE_API_PRIMARY, PHONEPE_API_BACKUP,
    getOrderTatkalMeta, isOrderVerifiedPrepaid, extractOrderIdFromQrText,
    playNewTaskAlertSound, playPaymentSuccessChime
} from "./core.js";

// =========================================================================
// 1. MERGED FILTERED ORDER ENGINE (ZERO FULL-DB SCAN)
// =========================================================================
function rebuildMergedOrdersCache() {
    S.ordersCache = {
        ...S.ordersByDeliveryId,
        ...S.ordersByRiderId
    };

    const activeCount = Object.values(S.ordersCache).filter(o => {
        if (!o) return false;
        const st = String(o.status || "Pending");
        return st === "Pending" || st === "Packed" || st === "Shipped" ||
            st === "Replacement Requested" || st === "Return Requested" ||
            st === "Replace Packed" || st === "Replacement Accepted & Packed" || st === "Return Accepted & Packed";
    }).length;

    if (S.previousTaskCount > 0 && activeCount > S.previousTaskCount && S.isOnDuty) {
        playNewTaskAlertSound();
    }
    S.previousTaskCount = activeCount;
    window.processAndRenderRiderEngine();
}

export function bindFilteredRiderOrderPipelines() {
    if (!S.riderId) return;

    // 1. Public sellers map (Allowed by database.rules.json, zero merchants read error)
    if (!S.unsubs.publicSellers) {
        S.unsubs.publicSellers = onValue(ref(db, "settings/public_sellers"), (snap) => {
            S.publicSellersCache = snap.exists() ? (snap.val() || {}) : {};
            window.processAndRenderRiderEngine();
        }, () => {});
    }

    // 2. Filtered orders where deliveryId == riderId
    if (typeof S.unsubs.ordersDelivery === "function") {
        try { S.unsubs.ordersDelivery(); } catch (e) {}
    }
    S.unsubs.ordersDelivery = onValue(
        query(ref(db, "orders"), orderByChild("deliveryId"), equalTo(S.riderId)),
        (snap) => {
            S.ordersByDeliveryId = snap.exists() ? (snap.val() || {}) : {};
            rebuildMergedOrdersCache();
        },
        (err) => console.warn("deliveryId query warning:", err && err.message)
    );

    // 3. Filtered orders where riderId == riderId
    if (typeof S.unsubs.ordersRider === "function") {
        try { S.unsubs.ordersRider(); } catch (e) {}
    }
    S.unsubs.ordersRider = onValue(
        query(ref(db, "orders"), orderByChild("riderId"), equalTo(S.riderId)),
        (snap) => {
            S.ordersByRiderId = snap.exists() ? (snap.val() || {}) : {};
            rebuildMergedOrdersCache();
        },
        (err) => console.warn("riderId query warning:", err && err.message)
    );
}

// =========================================================================
// 2. ACCEPT / PASS-DROP, CALL, WHATSAPP, MAPS & ACCORDION
// =========================================================================
const riderToPaise = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n * 100) : 0; };
const riderFromPaise = (p) => { const n = Number(p); return Number.isFinite(n) ? Number((Math.round(n) / 100).toFixed(2)) : 0; };

window.executeAppActionAcceptanceRouter = function(orderKey, statusTarget) {
    const o = S.ordersCache[orderKey];
    if (o && o.status === "Awaiting Payment") {
        return alert("⏳ কাস্টমারের পেমেন্ট এখনো কনফার্ম হয়নি!");
    }

    // 🔒 Strict Policy: Riders cannot cancel or reject assigned orders
    const blockedLower = String(statusTarget || "").toLowerCase().trim();
    if (blockedLower === "pending" || blockedLower === "cancelled" || blockedLower === "rejected" || blockedLower === "unsuccessful") {
        return alert("🔒 রাইডার কোনো অর্ডার ক্যানসেল বা রিজেক্ট করতে পারবেন না। ডেলিভারিতে সমস্যা হলে কারণ উল্লেখ করে Delivery Failed রিপোর্ট দিন।");
    }

    const patch = { status: statusTarget, lastUpdated: Date.now() };
    if (S.profile && typeof S.profile === "object") {
        if (S.profile.name) patch.riderName = String(S.profile.name).trim();
        if (S.profile.phone) patch.riderPhone = String(S.profile.phone).trim();
        if (S.profile.vehicleNumber) patch.riderVehicle = String(S.profile.vehicleNumber).trim();
        const rPhoto = String(S.profile.photoUrl || S.profile.passportPhoto || S.profile.avatarUrl || "").trim();
        if (rPhoto) patch.riderPhotoUrl = rPhoto;
    }
    if (statusTarget === "Out For Delivery" || statusTarget === "Replace Out for Delivery") {
        patch.pickedUpFromSellerAt = Date.now();
    }
    update(ref(db, `orders/${orderKey}`), patch).catch(err => alert("❌ আপডেট এরর: " + err.message));
};

window.executeMaskedPrivacyCallRouter = function(orderId, realPhoneNumber) {
    const clean = String(realPhoneNumber || "").replace(/\D/g, "");
    if (!clean) return alert("❌ কাস্টমারের ফোন নম্বর পাওয়া যায়নি!");
    window.location.href = `tel:${clean}`;
};

function openRiderWhatsAppSafe(phoneDigits, messageText) {
    const cleanPhone = String(phoneDigits || "").replace(/\D/g, "");
    const encMsg = encodeURIComponent(String(messageText || ""));
    const waWebUrl = cleanPhone ? `https://wa.me/${cleanPhone}?text=${encMsg}` : `https://wa.me/?text=${encMsg}`;
    const waNativeUrl = cleanPhone ? `whatsapp://send?phone=${cleanPhone}&text=${encMsg}` : `whatsapp://send?text=${encMsg}`;
    const isNativeOrMobile = /Android|iPhone|iPad|iPod|wv/i.test(navigator.userAgent || "") || Boolean(window.Capacitor);
    if (isNativeOrMobile) {
        try {
            window.location.href = waNativeUrl;
            setTimeout(() => {
                if (document.hasFocus()) window.location.href = waWebUrl;
            }, 1100);
            return;
        } catch (e) {}
    }
    const opened = window.open(waWebUrl, "_blank", "noopener,noreferrer");
    if (!opened) window.location.href = waWebUrl;
}

window.sendWhatsAppOutreachMessage = function(realPhoneNumber, orderId) {
    let clean = String(realPhoneNumber || "").replace(/\D/g, "");
    if (clean.length === 10) clean = "91" + clean;
    if (!clean) return alert("❌ কাস্টমারের হোয়াটসঅ্যাপ নম্বর নেই!");
    openRiderWhatsAppSafe(clean, `Hello! 5 Star Bazaar Express Rider is on the way / at your location for Order #${orderId}. Please receive your package.`);
};

window.toggleWalletAccordionItemDisplay = function(wrapperEl) {
    if (!wrapperEl) return;
    const isNowOpen = wrapperEl.classList.toggle("dropdown-open");
    const bodyEl = wrapperEl.querySelector(".dropdown-content");
    if (bodyEl) {
        bodyEl.classList.toggle("hidden", !isNowOpen);
    }
    const icon = wrapperEl.querySelector(".accordion-chevron");
    if (icon) {
        icon.classList.toggle("fa-chevron-down", !isNowOpen);
        icon.classList.toggle("fa-chevron-up", isNowOpen);
    }
};

// =========================================================================
// 3. PHONEPE WEBHOOK-VERIFIED ON-SPOT COD QR ENGINE (5STARBAZAAR.IN BRIDGE)
// =========================================================================
function buildUniqueSpotMerchantOrderId(baseOrderId) {
    const cleanBase = String(baseOrderId || "ORD")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 32);
    const ts = Date.now().toString().slice(-7);
    const rnd = Math.floor(10 + Math.random() * 89);
    return `${cleanBase}_S${ts}${rnd}`;
}

function sanitizeSpotFirebaseKey(rawKey) {
    return String(rawKey || "").trim().replace(/[.#$\[\]\/]/g, "_");
}

// সব পেমেন্ট ফ্লো (QR, Official Page, WhatsApp Link) অনুমোদিত ডোমেইন https://5starbazaar.in/api/spotPay হয়ে যাবে
function buildApprovedSpotPayUrl(merchantOrderId, baseOrderId, orderKey, amount, customerPhone) {
    const params = new URLSearchParams({
        orderId: String(merchantOrderId || "").trim(),
        origOrderId: String(baseOrderId || "").trim(),
        orderKey: String(orderKey || "").trim(),
        amount: String(Number(parseFloat(amount || 0).toFixed(2))),
        phone: String(customerPhone || "").replace(/\D/g, "").slice(-10)
    });
    return `${PHONEPE_API_PRIMARY}/api/spotPay?${params.toString()}`;
}

function cleanupPhonePeQrMonitors() {
    if (typeof S.unsubs.qrOrder === "function") {
        try { S.unsubs.qrOrder(); } catch (e) {}
        S.unsubs.qrOrder = null;
    }
    if (typeof S.unsubs.qrPayment === "function") {
        try { S.unsubs.qrPayment(); } catch (e) {}
        S.unsubs.qrPayment = null;
    }
    if (typeof S.unsubs.qrPaymentAttempt === "function") {
        try { S.unsubs.qrPaymentAttempt(); } catch (e) {}
        S.unsubs.qrPaymentAttempt = null;
    }
    if (Array.isArray(S.unsubs.qrExtraAttempts)) {
        S.unsubs.qrExtraAttempts.forEach(fn => {
            if (typeof fn === "function") {
                try { fn(); } catch (e) {}
            }
        });
        S.unsubs.qrExtraAttempts = [];
    }
    if (S.qrPollTimer) {
        clearInterval(S.qrPollTimer);
        S.qrPollTimer = null;
    }
}

function bindSpotPaymentAttemptListener(attemptId, mySession) {
    const safeKey = sanitizeSpotFirebaseKey(attemptId);
    if (!safeKey) return;
    if (!Array.isArray(S.unsubs.qrExtraAttempts)) {
        S.unsubs.qrExtraAttempts = [];
    }
    const unsub = onValue(ref(db, `payments/${safeKey}`), (snap) => {
        if (!snap.exists() || S.activeQrVerified || mySession !== S.qrSessionToken) return;
        const pVal = snap.val() || {};
        const pSt = String(pVal.status || pVal.paymentStatus || pVal.state || "").toUpperCase();
        if (pSt === "SUCCESS" || pSt === "PAYMENT_SUCCESS" || pSt === "COMPLETED" || pSt === "PAID") {
            renderPhonePeVerifiedSuccessState(pVal.transactionId || pVal.paymentTxnId || attemptId);
        }
    }, () => {});
    S.unsubs.qrExtraAttempts.push(unsub);
}

function setPhonePeQrLoadingSpinnerHtml(htmlContent) {
    const qrSpinner = document.getElementById("phonePeQrLoadingSpinner");
    if (qrSpinner) {
        qrSpinner.innerHTML = htmlContent;
        qrSpinner.classList.remove("hidden");
    }
}

function renderPhonePeQrErrorState(errorMsg) {
    const safeErr = String(errorMsg || "Gateway error").replace(/[<>&"]/g, "");
    const qrImg = document.getElementById("generatedUpiQrImg");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");

    if (qrImg) {
        qrImg.src = "";
        qrImg.classList.add("hidden");
    }

    setPhonePeQrLoadingSpinnerHtml(`
        <div class="flex flex-col items-center justify-center gap-2 px-2 text-center">
            <i class="fa-solid fa-triangle-exclamation text-3xl text-rose-500"></i>
            <span class="text-[11px] font-black text-slate-800">QR লোড হয়নি</span>
            <button type="button" onclick="retryDynamicUpiQrNow()" class="bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-black px-3 py-1.5 rounded-xl shadow cursor-pointer flex items-center gap-1">
                <i class="fa-solid fa-rotate-right"></i> Retry QR
            </button>
        </div>
    `);

    if (statusBox) {
        statusBox.innerHTML = `<span class="text-rose-400 font-bold">❌ QR লোড ব্যর্থ: ${safeErr}<br><span class="text-[10px] text-slate-400">নিচের Open PhonePe Official Page বা Share Link ব্যবহার করুন।</span></span>`;
    }
}

function renderPhonePeVerifiedSuccessState(txnId) {
    if (S.activeQrVerified) return;
    S.activeQrVerified = true;
    cleanupPhonePeQrMonitors();
    playPaymentSuccessChime();

    const qrWrap = document.getElementById("phonePeQrViewportWrap");
    const successWrap = document.getElementById("phonePeQrSuccessBanner");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");
    const openPageBtn = document.getElementById("btnOpenPhonePeOfficialPage");
    const recheckBtn = document.getElementById("btnRecheckPhonePeStatus");
    const shareBtn = document.getElementById("btnSharePhonePeLink");
    const proceedBtn = document.getElementById("btnProceedOtpAfterPhonePe");
    const txnDisplay = document.getElementById("phonePeSuccessTxnText");
    const amtDisplay = document.getElementById("phonePeSuccessAmtText");

    if (qrWrap) qrWrap.classList.add("hidden");
    if (successWrap) {
        successWrap.classList.remove("hidden");
        successWrap.classList.add("rider-success-pop");
    }
    if (amtDisplay) amtDisplay.innerText = "₹" + parseFloat(S.activeQrAmount || 0).toFixed(2);
    if (txnDisplay) txnDisplay.innerText = "Txn ID: " + (txnId || S.activeQrMerchantOrderId || S.activeQrOrderId);
    if (statusBox) {
        statusBox.innerHTML = `<span class="text-emerald-400 font-black text-xs flex items-center justify-center gap-1.5"><i class="fa-solid fa-circle-check text-sm"></i> ✅ PhonePe Webhook Confirmed — PAID!</span>`;
    }
    if (openPageBtn) openPageBtn.classList.add("hidden");
    if (recheckBtn) recheckBtn.classList.add("hidden");
    if (shareBtn) shareBtn.classList.add("hidden");
    if (proceedBtn) proceedBtn.classList.remove("hidden");

    // Local immediate update so Cash-in-Hand drops to 0 right away
    if (S.activeQrOrderKey && S.ordersCache[S.activeQrOrderKey]) {
        S.ordersCache[S.activeQrOrderKey].paymentStatus = "SUCCESS";
        S.ordersCache[S.activeQrOrderKey].onSpotUpiPaid = true;
        S.ordersCache[S.activeQrOrderKey].paymentMethod = "Online Payment (PhonePe On-Spot)";
        S.ordersCache[S.activeQrOrderKey].paymentTxnId = txnId || S.activeQrMerchantOrderId || S.activeQrOrderId;
        window.processAndRenderRiderEngine();
    }
}

window.recheckPhonePeCodStatusNow = async function(isSilentPoll = false) {
    if (!S.activeQrOrderId || !S.activeQrOrderKey || S.activeQrVerified) return;

    const btn = document.getElementById("btnRecheckPhonePeStatus");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");
    if (!isSilentPoll && btn) {
        btn.disabled = true;
        btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Checking...`;
    }

    try {
        const candidateIds = Array.from(new Set(
            [S.activeQrMerchantOrderId, ...(Array.isArray(S.activeQrAttemptIds) ? S.activeQrAttemptIds : [])]
                .map(x => String(x || "").trim())
                .filter(Boolean)
        )).slice(0, 6);
        if (candidateIds.length === 0) candidateIds.push(S.activeQrOrderId);

        let lastStatusText = "";
        for (const candOrderId of candidateIds) {
            // 1. Primary: Rider Server-side Admin SDK verification
            try {
                const res = await fetch(RIDER_API_URL, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        action: "verifyCodPhonePePayment",
                        orderId: candOrderId,
                        originalOrderId: S.activeQrOrderId,
                        orderKey: S.activeQrOrderKey,
                        riderId: S.riderId
                    })
                });
                const data = await res.json().catch(() => ({}));
                if (data.success && data.verified === true) {
                    renderPhonePeVerifiedSuccessState(data.transactionId || candOrderId);
                    return;
                }
                if (data.status) lastStatusText = data.status;
            } catch (primaryErr) {}

            // 2. Fallback: Direct 5starbazaar.in PhonePe Status API (instant Admin SDK sync if Rider API fails)
            try {
                const stUrl = `${PHONEPE_API_PRIMARY}/api/checkPhonePeStatus?orderId=${encodeURIComponent(candOrderId)}&orderKey=${encodeURIComponent(S.activeQrOrderKey)}&codToPrepaid=1`;
                const fbRes = await fetch(stUrl, { cache: "no-store" });
                const fbData = await fbRes.json().catch(() => ({}));
                if (fbData.success && (fbData.status === "PAYMENT_SUCCESS" || fbData.rawState === "COMPLETED")) {
                    renderPhonePeVerifiedSuccessState(fbData.transactionId || candOrderId);
                    return;
                }
                if (!lastStatusText && fbData.status) lastStatusText = fbData.status;
            } catch (fallbackErr) {}
        }

        if (!isSilentPoll && statusBox) {
            const stateTxt = lastStatusText ? ` (${lastStatusText})` : "";
            statusBox.innerHTML = `<span class="text-amber-400 font-bold"><i class="fa-solid fa-clock mr-1"></i> ⏳ পেমেন্ট এখনো কনফার্ম হয়নি${stateTxt}। কাস্টমার পেমেন্ট করলে অটো সাকসেস হবে।</span>`;
        }
    } catch (e) {
        if (!isSilentPoll && statusBox) {
            statusBox.innerHTML = `<span class="text-rose-400 font-bold">⚠️ সার্ভার চেক এরর — ওয়েবহুক লিসেনার চালু আছে।</span>`;
        }
    } finally {
        if (!isSilentPoll && btn && !S.activeQrVerified) {
            btn.disabled = false;
            btn.innerHTML = `<i class="fa-solid fa-rotate mr-1"></i> ${t("qr_recheck_btn")}`;
        }
    }
};

// WhatsApp-এ সরাসরি https://5starbazaar.in/api/spotPay লিংক শেয়ার করবে (ফ্রেশ সেশন + অনুমোদিত ডোমেইন!)
window.sharePhonePePaymentLinkWhatsApp = function() {
    if (!S.activeQrOrderKey || !S.activeQrOrderId || S.activeQrVerified) return;

    const mySession = S.qrSessionToken;
    const statusBox = document.getElementById("upiPayLiveStatusTracker");
    const freshMerchantOrderId = buildUniqueSpotMerchantOrderId(S.activeQrOrderId);
    const spotPayUrl = buildApprovedSpotPayUrl(
        freshMerchantOrderId,
        S.activeQrOrderId,
        S.activeQrOrderKey,
        S.activeQrAmount,
        S.activeQrPhone
    );

    S.activeQrMerchantOrderId = freshMerchantOrderId;
    if (!Array.isArray(S.activeQrAttemptIds)) S.activeQrAttemptIds = [];
    if (!S.activeQrAttemptIds.includes(freshMerchantOrderId)) S.activeQrAttemptIds.unshift(freshMerchantOrderId);
    S.activeQrPaymentUrl = spotPayUrl;
    bindSpotPaymentAttemptListener(freshMerchantOrderId, mySession);

    if (statusBox) {
        statusBox.innerHTML = `<span class="text-emerald-300 font-bold"><i class="fa-brands fa-whatsapp mr-1"></i> 5starbazaar.in পেমেন্ট লিংক তৈরি হয়েছে! কাস্টমার লিংকে ট্যাপ করলেই পেমেন্ট করতে পারবেন।</span><br><span class="text-amber-400 text-[10px]"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span>`;
    }

    let clean = String(S.activeQrPhone || "").replace(/\D/g, "");
    if (clean.length === 10) clean = "91" + clean;
    const msg = `5 Star Bazaar — Order #${S.activeQrOrderId}\nAmount: ₹${parseFloat(S.activeQrAmount || 0).toFixed(2)}\n\nComplete your secure PhonePe / UPI payment using our official 5 Star Bazaar link:\n${spotPayUrl}`;
    openRiderWhatsAppSafe(clean, msg);
};

// রাইডারের ফোনেই 5starbazaar.in/api/spotPay হয়ে PhonePe-র অফিশিয়াল Dynamic QR পেজ খুলবে (কোনো রাইডার ডোমেইন লিক ছাড়া!)
window.openOfficialPhonePeCheckoutPage = function() {
    if (!S.activeQrOrderKey || !S.activeQrOrderId || S.activeQrVerified) return;

    const mySession = S.qrSessionToken;
    const statusBox = document.getElementById("upiPayLiveStatusTracker");
    const freshMerchantOrderId = buildUniqueSpotMerchantOrderId(S.activeQrOrderId);
    const spotPayUrl = buildApprovedSpotPayUrl(
        freshMerchantOrderId,
        S.activeQrOrderId,
        S.activeQrOrderKey,
        S.activeQrAmount,
        S.activeQrPhone
    );

    S.activeQrMerchantOrderId = freshMerchantOrderId;
    if (!Array.isArray(S.activeQrAttemptIds)) S.activeQrAttemptIds = [];
    if (!S.activeQrAttemptIds.includes(freshMerchantOrderId)) S.activeQrAttemptIds.unshift(freshMerchantOrderId);
    S.activeQrPaymentUrl = spotPayUrl;
    bindSpotPaymentAttemptListener(freshMerchantOrderId, mySession);

    if (statusBox) {
        statusBox.innerHTML = `<span class="text-purple-300 font-bold"><i class="fa-solid fa-up-right-from-square mr-1"></i> 5starbazaar.in হয়ে PhonePe অফিশিয়াল পেজ খোলা হয়েছে। পেমেন্ট শেষ হলে এখানে ফিরে আসুন।</span><br><span class="text-amber-400 text-[10px]"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span>`;
    }

    // noopener,noreferrer ব্যবহার করায় PhonePe-তে কখনোই 5-star-rider.vercel.app Referer যাবে না
    const opened = window.open(spotPayUrl, "_blank", "noopener,noreferrer");
    if (!opened) {
        window.location.href = spotPayUrl;
    }
};

window.proceedToOtpFromPhonePeModal = function() {
    const key = S.activeQrOrderKey;
    window.closeDynamicUpiQrModal();
    if (key) window.openSecureOtpValidationModal(key);
};

window.retryDynamicUpiQrNow = function() {
    if (!S.activeQrOrderKey) return;
    window.openDynamicUpiQrGeneratorModal(S.activeQrOrderKey, S.activeQrOrderId, S.activeQrAmount);
};

window.openDynamicUpiQrGeneratorModal = function(orderKey, orderId, amount) {
    cleanupPhonePeQrMonitors();
    S.qrSessionToken = (S.qrSessionToken || 0) + 1;
    const mySession = S.qrSessionToken;

    const o = S.ordersCache[orderKey] || {};
    const amtNum = parseFloat(amount || o.grandTotal || o.price || 0);
    const cleanOrderId = String(orderId || o.orderId || orderKey).trim().replace(/^#/, "");
    const merchantOrderId = buildUniqueSpotMerchantOrderId(cleanOrderId);
    const customerPhone = o.shippingAddress?.phone || o.customerPhone || o.userPhone || o.phone || "";
    const spotPayUrl = buildApprovedSpotPayUrl(merchantOrderId, cleanOrderId, orderKey, amtNum, customerPhone);

    S.activeQrOrderKey = orderKey;
    S.activeQrOrderId = cleanOrderId;
    S.activeQrMerchantOrderId = merchantOrderId;
    S.activeQrAttemptIds = [merchantOrderId];
    S.activeQrAmount = amtNum;
    S.activeQrPaymentUrl = spotPayUrl;
    S.activeQrIsDirectUpi = false;
    S.activeQrPhone = customerPhone;
    S.activeQrCustomerUid = o.customerUid || "cod_spot";
    S.activeQrVerified = false;

    const modal = document.getElementById("dynamicUpiQrModalOverlay");
    const qrWrap = document.getElementById("phonePeQrViewportWrap");
    const successWrap = document.getElementById("phonePeQrSuccessBanner");
    const qrImg = document.getElementById("generatedUpiQrImg");
    const amtEl = document.getElementById("qrModalAmountDisplay");
    const orderLbl = document.getElementById("qrModalTargetUpiDisplay");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");
    const openPageBtn = document.getElementById("btnOpenPhonePeOfficialPage");
    const recheckBtn = document.getElementById("btnRecheckPhonePeStatus");
    const shareBtn = document.getElementById("btnSharePhonePeLink");
    const proceedBtn = document.getElementById("btnProceedOtpAfterPhonePe");

    if (qrWrap) qrWrap.classList.remove("hidden");
    if (successWrap) successWrap.classList.add("hidden");
    if (openPageBtn) {
        openPageBtn.classList.remove("hidden");
        openPageBtn.disabled = false;
        openPageBtn.innerHTML = `<i class="fa-solid fa-up-right-from-square text-xs"></i> <span>Open PhonePe Official Page (QR / Pay)</span>`;
    }
    if (recheckBtn) {
        recheckBtn.classList.remove("hidden");
        recheckBtn.disabled = false;
        recheckBtn.innerHTML = `<i class="fa-solid fa-rotate mr-1"></i> ${t("qr_recheck_btn")}`;
    }
    if (shareBtn) {
        shareBtn.classList.remove("hidden");
        shareBtn.disabled = false;
        shareBtn.innerHTML = `<i class="fa-brands fa-whatsapp text-sm"></i> <span>${t("qr_share_wa")}</span>`;
    }
    if (proceedBtn) proceedBtn.classList.add("hidden");
    if (amtEl) amtEl.innerText = "₹" + amtNum.toFixed(2);
    if (orderLbl) orderLbl.innerText = `Order #${cleanOrderId} • 5starbazaar.in Verified Pay`;
    if (qrImg) {
        qrImg.onload = null;
        qrImg.onerror = null;
        qrImg.src = "";
        qrImg.classList.add("hidden");
    }
    setPhonePeQrLoadingSpinnerHtml(`
        <i class="fa-solid fa-spinner fa-spin text-2xl text-sky-600"></i>
        <span class="text-[10px] font-bold">Loading Verified QR...</span>
    `);

    if (modal && modal.classList.contains("hidden")) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "dynamicUpiQrModalOverlay" }, "");
    }

    // If order is ALREADY verified paid in DB, show instant success right away!
    if (isOrderVerifiedPrepaid(o)) {
        renderPhonePeVerifiedSuccessState(o.paymentTxnId || o.transactionId || cleanOrderId);
        return;
    }

    // 1. Bind Real-Time PhonePe Webhook Listener on orders/{orderKey}
    S.unsubs.qrOrder = onValue(ref(db, `orders/${orderKey}`), (snap) => {
        if (!snap.exists() || S.activeQrVerified || mySession !== S.qrSessionToken) return;
        const liveO = snap.val() || {};
        if (isOrderVerifiedPrepaid(liveO)) {
            renderPhonePeVerifiedSuccessState(liveO.paymentTxnId || liveO.transactionId || S.activeQrMerchantOrderId || merchantOrderId);
        }
    });

    // 2. Bind Real-Time PhonePe Webhook Listener on payments/{cleanOrderId} & payments/{merchantOrderId}
    const handlePaymentNodeSnap = (snap) => {
        if (!snap.exists() || S.activeQrVerified || mySession !== S.qrSessionToken) return;
        const pVal = snap.val() || {};
        const pSt = String(pVal.status || pVal.paymentStatus || pVal.state || "").toUpperCase();
        if (pSt === "SUCCESS" || pSt === "PAYMENT_SUCCESS" || pSt === "COMPLETED" || pSt === "PAID") {
            renderPhonePeVerifiedSuccessState(pVal.transactionId || pVal.paymentTxnId || S.activeQrMerchantOrderId || merchantOrderId);
        }
    };
    S.unsubs.qrPayment = onValue(ref(db, `payments/${sanitizeSpotFirebaseKey(cleanOrderId)}`), handlePaymentNodeSnap, () => {});
    S.unsubs.qrPaymentAttempt = onValue(ref(db, `payments/${sanitizeSpotFirebaseKey(merchantOrderId)}`), handlePaymentNodeSnap, () => {});

    // 3. Render Instant QR Code pointing to Approved Domain https://5starbazaar.in/api/spotPay
    const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=${encodeURIComponent(spotPayUrl)}`;
    if (qrImg) {
        qrImg.onload = () => {
            if (mySession !== S.qrSessionToken) return;
            document.getElementById("phonePeQrLoadingSpinner")?.classList.add("hidden");
            qrImg.classList.remove("hidden");
        };
        qrImg.onerror = () => {
            if (mySession !== S.qrSessionToken) return;
            renderPhonePeQrErrorState("QR ছবি লোড হয়নি — নিচের Open PhonePe Official Page বা Share Link ব্যবহার করুন");
        };
        qrImg.src = qrApiUrl;
    }

    if (statusBox) {
        statusBox.innerHTML = `<span class="text-amber-400 font-bold"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span><br><span class="text-[10px] text-sky-300">দোকানের মতো PhonePe QR দেখাতে নিচের <b>Open PhonePe Official Page</b> চাপুন, অথবা কাস্টমারকে <b>Share Link</b> পাঠান।</span>`;
    }

    // 4. Auto-poll PhonePe server status every 4s (max 45 polls = 3 min)
    let pollAttempts = 0;
    S.qrPollTimer = setInterval(() => {
        pollAttempts++;
        if (S.activeQrVerified || mySession !== S.qrSessionToken || pollAttempts > 45) {
            if (S.qrPollTimer) { clearInterval(S.qrPollTimer); S.qrPollTimer = null; }
            return;
        }
        window.recheckPhonePeCodStatusNow(true);
    }, 4000);
};

window.closeDynamicUpiQrModal = function() {
    S.qrSessionToken = (S.qrSessionToken || 0) + 1;
    cleanupPhonePeQrMonitors();
    document.getElementById("dynamicUpiQrModalOverlay")?.classList.add("hidden");
};

// =========================================================================
// 4. CAMERA LIVE QR / BARCODE SCANNER (WITH SELLER LABEL QR PARSER)
// =========================================================================
export function stopAndCleanupCameraEngineOnly() {
    if (S.html5QrInstance) {
        try {
            S.html5QrInstance.stop().catch(() => {}).finally(() => {
                try { S.html5QrInstance.clear(); } catch (e) {}
                S.html5QrInstance = null;
            });
        } catch (e) {
            S.html5QrInstance = null;
        }
    }
    S.html5QrInstance = null;

    const container = document.getElementById("interactiveCameraScannerView");
    if (container) {
        container.innerHTML = `
            <button id="startLiveCameraFeedBtn" onclick="triggerInteractiveCameraScanner()" class="bg-amber-500/20 text-amber-300 border border-amber-500/40 px-3 py-2 rounded-xl text-xs font-bold transition hover:bg-amber-500/30 flex items-center gap-1.5 cursor-pointer shadow">
                <i class="fa-solid fa-camera text-sm"></i> 📷 Open Camera Scanner
            </button>
            <span id="cameraFeedLoadingText" class="text-[10px] text-slate-500 hidden animate-pulse"><i class="fa-solid fa-spinner fa-spin mr-1"></i> Starting Camera Feed...</span>`;
    }
}

window.openBarcodeScannerModal = function(mode) {
    S.scannerMode = mode || "PICKUP";
    stopAndCleanupCameraEngineOnly();

    const inputField = document.getElementById("manualScanOrderInput");
    if (inputField) inputField.value = "";

    const modalTitle = document.querySelector("#barcodeScannerModalOverlay h4");
    const actionBtn = document.getElementById("btnSubmitScannedOrderAction");

    if (modalTitle) {
        modalTitle.innerHTML = S.scannerMode === "PICKUP"
            ? `<i class="fa-solid fa-qrcode mr-1"></i> Live Camera Pickup Scanner`
            : `<i class="fa-solid fa-camera mr-1"></i> Live Camera Delivery Scanner`;
    }
    if (actionBtn) {
        actionBtn.innerText = S.scannerMode === "PICKUP" ? "Confirm Pickup" : "Open Delivery Card";
    }

    const modal = document.getElementById("barcodeScannerModalOverlay");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "barcodeScannerModalOverlay" }, "");
    }
};

window.triggerInteractiveCameraScanner = function() {
    const startBtn = document.getElementById("startLiveCameraFeedBtn");
    const loadingTxt = document.getElementById("cameraFeedLoadingText");
    if (startBtn) startBtn.classList.add("hidden");
    if (loadingTxt) loadingTxt.classList.remove("hidden");

    stopAndCleanupCameraEngineOnly();

    setTimeout(() => {
        try {
            if (typeof Html5Qrcode === "undefined") {
                alert("❌ ক্যামেরা স্ক্যানার লাইব্রেরি লোড হয়নি। ইন্টারনেট চেক করুন।");
                return;
            }
            S.html5QrInstance = new Html5Qrcode("interactiveCameraScannerView");
            S.html5QrInstance.start(
                { facingMode: "environment" },
                { fps: 12, qrbox: { width: 220, height: 220 } },
                (decodedText) => {
                    const parsedOrderId = extractOrderIdFromQrText(decodedText);
                    try { playNewTaskAlertSound(); } catch (e) {}
                    const inputField = document.getElementById("manualScanOrderInput");
                    if (inputField) inputField.value = parsedOrderId;
                    stopAndCleanupCameraEngineOnly();
                },
                () => {}
            ).then(() => {
                document.getElementById("cameraFeedLoadingText")?.classList.add("hidden");
            }).catch(() => {
                alert("📷 ক্যামেরা পারমিশন এলাউ করা নেই! ব্রাউজার সেটিংস চেক করুন।");
                stopAndCleanupCameraEngineOnly();
            });
        } catch (e) {
            stopAndCleanupCameraEngineOnly();
        }
    }, 120);
};

window.submitScannedParcelPickupStatus = function() {
    const inputField = document.getElementById("manualScanOrderInput");
    const rawVal = inputField ? inputField.value : "";
    const scannedId = extractOrderIdFromQrText(rawVal);

    if (!scannedId) return alert("❌ Order ID প্রদান করুন!");

    stopAndCleanupCameraEngineOnly();
    document.getElementById("barcodeScannerModalOverlay")?.classList.add("hidden");
    processContinuousParcelPickup(scannedId);
};

function processContinuousParcelPickup(scannedId) {
    if (!scannedId) return;
    let matchedKey = null;

    Object.keys(S.ordersCache || {}).forEach(k => {
        const o = S.ordersCache[k];
        if (!o) return;
        const targetId = String(o.orderId || k).trim().toUpperCase();
        if (targetId === scannedId) matchedKey = k;
    });

    if (!matchedKey) {
        return alert(`❌ Order ID: #${scannedId} টি আপনার অ্যাকাউন্টে অ্যাসাইন করা নেই!`);
    }

    const o = S.ordersCache[matchedKey];
    if (o.status === "Awaiting Payment") {
        return alert("⏳ এই অর্ডারের পেমেন্ট এখনো কনফার্ম হয়নি!");
    }

    if (S.scannerMode === "PICKUP") {
        const curSt = String(o.status || "");
        let nextSt = "Out For Delivery";
        if (curSt.includes("Replace")) nextSt = "Replace Out for Delivery";
        else if (curSt.includes("Return")) nextSt = "Out for Pickup";

        const pickupPatch = {
            status: nextSt,
            pickedUpFromSellerAt: Date.now(),
            lastUpdated: Date.now()
        };
        if (S.profile && typeof S.profile === "object") {
            if (S.profile.name) pickupPatch.riderName = String(S.profile.name).trim();
            if (S.profile.phone) pickupPatch.riderPhone = String(S.profile.phone).trim();
            if (S.profile.vehicleNumber) pickupPatch.riderVehicle = String(S.profile.vehicleNumber).trim();
            const rPhoto = String(S.profile.photoUrl || S.profile.passportPhoto || S.profile.avatarUrl || "").trim();
            if (rPhoto) pickupPatch.riderPhotoUrl = rPhoto;
        }
        update(ref(db, `orders/${matchedKey}`), pickupPatch).then(() => {
            alert(`🟢 Order #${scannedId} Pickup Verified! Status: ${nextSt}`);
        }).catch((err) => {
            alert("❌ Database update failed: " + err.message);
        });
    } else {
        renderScannedOrderCardModal(matchedKey, o);
    }
}

window.closeScannedOrderCardModal = function() {
    stopAndCleanupCameraEngineOnly();
    document.getElementById("scannedOrderDetailsModalOverlay")?.classList.add("hidden");
};

window.closeBarcodeScannerModal = function() {
    stopAndCleanupCameraEngineOnly();
    document.getElementById("barcodeScannerModalOverlay")?.classList.add("hidden");
};

window.triggerScannedCardUpiQrFlow = function(orderKey, orderIdStr, amountVal) {
    document.getElementById("scannedOrderDetailsModalOverlay")?.classList.add("hidden");
    document.getElementById("barcodeScannerModalOverlay")?.classList.add("hidden");
    stopAndCleanupCameraEngineOnly();
    window.openDynamicUpiQrGeneratorModal(orderKey, orderIdStr, amountVal);
};

function resolveSellerDisplayName(o) {
    const rawSellerId = o.sellerId || o.sellerID || "Global";
    if (S.publicSellersCache && S.publicSellersCache[rawSellerId]) {
        const pub = S.publicSellersCache[rawSellerId];
        return pub.shopName || pub.businessName || pub.name || rawSellerId;
    }
    return o.sellerBusiness || o.shopName || o.sellerShopName || rawSellerId;
}

function buildOrderAddressStr(o) {
    if (o.shippingAddress && typeof o.shippingAddress === "object") {
        const line = o.shippingAddress.address_line || o.shippingAddress.address || "";
        const city = o.shippingAddress.city || "";
        const state = o.shippingAddress.state || "";
        const pin = o.shippingAddress.pincode || o.shippingAddress.pin || "";
        const landmark = o.shippingAddress.landmark ? ` [Landmark: ${o.shippingAddress.landmark}]` : "";
        return `${line}, ${city} ${state} - ${pin}${landmark}`.replace(/^,\s*|,\s*$/g, "");
    }
    return o.address || "N/A";
}

function buildTatkalBannerHtml(o) {
    const tm = getOrderTatkalMeta(o);
    if (!tm.isTatkal) return "";
    const deadlineStr = o.promisedDeadlineAt
        ? new Date(o.promisedDeadlineAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
        : "";
    return tm.isPremium
        ? `<div class="bg-gradient-to-r from-amber-500/25 to-rose-500/25 border border-amber-400/50 px-2.5 py-1.5 rounded-xl flex items-center justify-between text-[10px] font-black text-amber-300"><span class="flex items-center gap-1"><i class="fa-solid fa-bolt text-amber-400 animate-pulse"></i> ⚡ PREMIUM TATKAL (${tm.label})</span><span class="font-mono text-white">${deadlineStr ? "By " + deadlineStr : "URGENT"}</span></div>`
        : `<div class="bg-gradient-to-r from-sky-500/25 to-indigo-500/25 border border-sky-400/50 px-2.5 py-1.5 rounded-xl flex items-center justify-between text-[10px] font-black text-sky-300"><span class="flex items-center gap-1"><i class="fa-solid fa-rocket text-sky-400 animate-pulse"></i> 🚀 TATKAL (${tm.label})</span><span class="font-mono text-white">${deadlineStr ? "By " + deadlineStr : "EXPRESS"}</span></div>`;
}

function renderScannedOrderCardModal(orderKey, o) {
    const container = document.getElementById("scannedOrderCardContent");
    if (!container) return;

    const itemSummary = o.items && Array.isArray(o.items)
        ? o.items.map(i => i.title || i.productTitle).join(", ")
        : (o.productTitle || "Bazaar Store Item");

    const isPrepaid = isOrderVerifiedPrepaid(o);
    const paymentBadgeText = isPrepaid ? "PREPAID ORDER" : "CASH ON DELIVERY";
    const paymentBadgeStyle = isPrepaid
        ? "bg-sky-500/20 text-sky-400 border border-sky-500/30"
        : "bg-red-500/20 text-red-400 border border-red-500/30";

    const comprehensiveAddressStr = buildOrderAddressStr(o);
    const customerPhone = o.shippingAddress?.phone || o.customerPhone || o.userPhone || o.phone || "";
    const originalOrderIdStr = o.orderId || orderKey;

    let calcSum = 0;
    if (o.items && Array.isArray(o.items)) {
        o.items.forEach(itm => { calcSum += parseFloat(itm.price || 0) * (parseInt(itm.qty || itm.quantity || 1, 10) || 1); });
    } else {
        calcSum = parseFloat(o.price || 0);
    }
    const orderGrandTotal = o.grandTotal ? parseFloat(o.grandTotal) : (o.totalPrice ? parseFloat(o.totalPrice) : calcSum);

    const upiQrButtonHtml = !isPrepaid
        ? `<button type="button" onclick="triggerScannedCardUpiQrFlow('${orderKey}', '${originalOrderIdStr}', '${orderGrandTotal}')" class="w-full bg-sky-500 hover:bg-sky-600 text-white font-black py-2.5 rounded-2xl text-xs uppercase tracking-wider shadow-lg transition flex items-center justify-center gap-2 cursor-pointer">
               <i class="fa-solid fa-qrcode text-sm"></i> ${t("btn_phonepe_qr")}
           </button>`
        : "";

    container.innerHTML = `
        <div class="bg-[#0b1120] border-2 border-purple-500/40 p-5 rounded-3xl space-y-4 shadow-2xl relative">
            <button onclick="closeScannedOrderCardModal()" class="absolute top-3 right-3 text-slate-400 hover:text-white text-base cursor-pointer">✕</button>
            ${buildTatkalBannerHtml(o)}
            <div class="flex justify-between items-start pt-1">
                <div class="flex flex-wrap gap-1.5 items-center">
                    <span class="bg-blue-600/30 text-blue-400 border border-blue-500/40 text-[9px] px-2 py-0.5 rounded-md font-black uppercase tracking-wider flex items-center gap-1">
                        <i class="fa-solid fa-truck-fast"></i> ${o.status || "DELIVERY"}
                    </span>
                    <span class="text-[9px] font-mono px-2 py-0.5 rounded-md font-black tracking-wider ${paymentBadgeStyle}">
                        ${paymentBadgeText}
                    </span>
                </div>
                <span class="text-base font-mono font-black text-emerald-400">₹${orderGrandTotal}</span>
            </div>
            <div>
                <p class="text-[10px] text-purple-400 font-bold font-mono">ORDER ID: #${originalOrderIdStr}</p>
                <p class="text-[10px] text-slate-400 font-bold font-sans flex items-center gap-1 mt-0.5">
                    <i class="fa-solid fa-store text-amber-400 text-[9px]"></i> Seller: ${resolveSellerDisplayName(o)}
                </p>
                <h3 class="text-sm font-black text-white mt-1">${itemSummary}</h3>
            </div>
            <div class="bg-slate-950/60 p-3 rounded-2xl border border-slate-800/80 space-y-1 text-xs">
                <p class="font-black text-white flex items-center gap-1.5">
                    <i class="fa-solid fa-user text-purple-400"></i> ${o.shippingAddress?.fullname || o.customerName || o.userName || "Customer"}
                </p>
                <p class="text-slate-300 font-sans text-[11px] leading-relaxed pt-1">
                    <i class="fa-solid fa-location-dot text-slate-500 mr-1"></i>${comprehensiveAddressStr}
                </p>
            </div>
            <div class="grid grid-cols-4 gap-1.5 font-sans pt-1">
                <button onclick="executeMaskedPrivacyCallRouter('${originalOrderIdStr}', '${customerPhone}')" class="bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 py-2 rounded-xl text-center text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
                    <i class="fa-solid fa-phone text-emerald-400"></i> ${t("btn_call")}
                </button>
                <button onclick="sendWhatsAppOutreachMessage('${customerPhone}', '${originalOrderIdStr}')" class="bg-emerald-950/50 hover:bg-emerald-900/50 text-emerald-400 border border-emerald-900/40 py-2 rounded-xl text-center text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
                    <i class="fa-brands fa-whatsapp"></i> ${t("btn_chat")}
                </button>
                <a href="geo:0,0?q=${encodeURIComponent(comprehensiveAddressStr)}" target="_blank" class="bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 py-2 rounded-xl text-center text-xs font-bold flex items-center justify-center gap-1 cursor-pointer">
                    <i class="fa-solid fa-location-arrow text-sky-400"></i> ${t("btn_map")}
                </a>
                <button onclick="closeScannedOrderCardModal(); openFailedDeliveryReasonModal('${orderKey}');" class="bg-red-950/50 hover:bg-red-900/50 text-red-400 border border-red-900/40 font-bold py-2 rounded-xl text-xs cursor-pointer">
                    ${t("btn_failed")}
                </button>
            </div>
            <div class="space-y-2 pt-1">
                ${upiQrButtonHtml}
                <button onclick="closeScannedOrderCardModal(); openSecureOtpValidationModal('${orderKey}');" class="w-full bg-purple-600 hover:bg-purple-700 text-white font-black py-3 rounded-2xl text-xs uppercase tracking-wider shadow-lg transition cursor-pointer">
                    ${t("btn_deliver_otp")}
                </button>
            </div>
        </div>`;

    const overlay = document.getElementById("scannedOrderDetailsModalOverlay");
    if (overlay) {
        overlay.classList.remove("hidden");
        history.pushState({ modal: "scannedOrderDetailsModalOverlay" }, "");
    }
}

// =========================================================================
// 5. MAIN RIDER ENGINE (TASKS, ACTIVE, SELLERS, PERFORMANCE, HISTORY, WALLET)
// =========================================================================
window.processAndRenderRiderEngine = function() {
    const taskBox = document.getElementById("assignedJobsContainer");
    const activeBox = document.getElementById("activeHandoverContainer");
    const sellerBox = document.getElementById("sellerLoadMetricsContainer");
    const homeHistoryBox = document.getElementById("homeScreenDeliveryHistoryLogs");

    if (!taskBox || !activeBox || !sellerBox) return;
    taskBox.innerHTML = "";
    activeBox.innerHTML = "";
    sellerBox.innerHTML = "";
    if (homeHistoryBox) homeHistoryBox.innerHTML = "";

    if (!S.isOnDuty) {
        taskBox.innerHTML = `<div class="bg-[#0F1524] border border-rose-500/20 p-6 rounded-2xl text-center space-y-2"><i class="fa-solid fa-bed text-rose-400 text-2xl"></i><h4 class="text-xs font-bold text-white">SHIFT OFF-DUTY</h4><p class="text-[10px] text-slate-400">আপনি বর্তমানে অফ-ডিউটিতে আছেন। অন-ডিউটি করতে ওপরের স্ট্যাটাসে ট্যাপ করুন।</p></div>`;
    }

    let totalCashCollectedPaise = 0;
    let baseEarningPaise = 0;
    const sellerMapCounter = {};
    const historicalDeliveryList = [];

    let todayAssignedCounter = 0;
    let todayTransitCounter = 0;
    let todayDeliveredCounter = 0;
    const todayStartDate = new Date();
    todayStartDate.setHours(0, 0, 0, 0);
    const todayStartMs = todayStartDate.getTime();

    const activeRiderData = S.profile || {};
    const fee03 = parseFloat(activeRiderData.fee_0_3kg || activeRiderData.perDeliveryFee || 10);
    const feeAbove3 = parseFloat(activeRiderData.fee_above_3kg || 20);
    const rIdStr = String(S.riderId || "").trim().toUpperCase();
    const rPhoneStr = activeRiderData.phone ? String(activeRiderData.phone).trim().toUpperCase() : "";
    const isThisRider = (x) => {
        const up = String(x || "").trim().toUpperCase();
        return !!up && (up === rIdStr || (rPhoneStr && up === rPhoneStr));
    };

    const calcSingleRiderFeePaise = (o) => {
        const pWeight = parseFloat(o.weight || o.productWeight || (o.items && o.items[0] && o.items[0].weight) || 0.5);
        let orderRiderFee = (pWeight <= 3) ? fee03 : feeAbove3;
        if (!orderRiderFee || isNaN(orderRiderFee) || orderRiderFee <= 0) {
            orderRiderFee = parseFloat(activeRiderData.perDeliveryFee) || 10;
        }
        return riderToPaise(orderRiderFee);
    };

    // Deduplicated Per-Trip Earnings Map (`${orderKey}_${tripType}`) combining permanent tripLedger + live ordersCache
    // Guarantees Rider A NEVER loses Trip 1's fee even when Admin reassigns the order to Rider B for Return/Replacement!
    const myCompletedTripsMap = new Map();
    if (activeRiderData.tripLedger && typeof activeRiderData.tripLedger === "object") {
        Object.keys(activeRiderData.tripLedger).forEach(tLedgerKey => {
            const tr = activeRiderData.tripLedger[tLedgerKey];
            if (!tr || typeof tr !== "object") return;
            const feeP = riderToPaise(tr.fee || 0);
            if (feeP <= 0) return;
            const tripType = String(tr.tripType || "DELIVERY").toUpperCase();
            const oKey = String(tr.orderKey || tLedgerKey.replace(/_(DELIVERY|REPLACEMENT|RETURN_PICKUP)$/i, ""));
            const uniq = `${oKey}_${tripType}`;
            myCompletedTripsMap.set(uniq, {
                orderKey: oKey,
                orderId: tr.orderId || oKey,
                tripType,
                feePaise: feeP,
                isCod: tr.isCod === true,
                codAmountPaise: tr.isCod === true ? riderToPaise(tr.codAmount || 0) : 0,
                codHandedOver: tr.codHandedOver === true,
                status: tr.status || (tripType === "REPLACEMENT" ? "Replacement Delivered" : (tripType === "RETURN_PICKUP" ? "Picked Up Successfully" : "Delivered")),
                completedAt: Number(tr.completedAt || 0),
                fromProfileLedger: true
            });
        });
    }

    // Priority sort: Premium Tatkal -> Tatkal -> Newest first
    const sortedKeys = Object.keys(S.ordersCache || {}).sort((a, b) => {
        const oa = S.ordersCache[a];
        const ob = S.ordersCache[b];
        const ta = getOrderTatkalMeta(oa);
        const tb = getOrderTatkalMeta(ob);
        const pa = ta.isPremium ? 2 : (ta.isTatkal ? 1 : 0);
        const pb = tb.isPremium ? 2 : (tb.isTatkal ? 1 : 0);
        if (pa !== pb) return pb - pa;
        return (ob?.timestamp || 0) - (oa?.timestamp || 0);
    });

    sortedKeys.forEach(key => {
        const o = S.ordersCache[key];
        if (!o) return;
        const status = String(o.status || "Pending");

        // 🔒 Never show Awaiting Payment (Unpaid PhonePe drafts) to Rider!
        if (status === "Awaiting Payment") return;

        let calcSum = 0;
        if (o.items && Array.isArray(o.items)) {
            o.items.forEach(itm => { calcSum += parseFloat(itm.price || 0) * (parseInt(itm.qty || itm.quantity || 1, 10) || 1); });
        } else {
            calcSum = parseFloat(o.price || 0);
        }
        const orderGrandTotal = o.grandTotal ? parseFloat(o.grandTotal) : (o.totalPrice ? parseFloat(o.totalPrice) : calcSum);

        const isAssignableQueueStatus = (
            status === "Pending" || status === "Packed" || status === "Shipped" ||
            status === "Replacement Requested" || status === "Return Requested" ||
            status === "Replace Packed" || status === "Replacement Accepted & Packed" || status === "Return Accepted & Packed"
        );
        const isInTransitStatus = (
            status === "Out For Delivery" || status === "Replace Out for Delivery" || status === "Out for Pickup"
        );
        const isDeadStatus = (status === "Failed" || status === "Cancelled" || status === "Unsuccessful");
        const isFinalCompletedStatus = (
            status === "Delivered" ||
            status === "Replacement Delivered" ||
            status === "Return Rejected" ||
            status === "Replacement Rejected" ||
            status === "Picked Up Successfully" ||
            status === "Returned"
        );

        // Extract this rider's locked completed trips on this order (supports Same-Rider 2x & Multi-Rider split!)
        const orderOwnTrips = [];
        if (!isDeadStatus && status !== "Pending" && status !== "Packed" && status !== "Shipped" && status !== "Out For Delivery" && status !== "Delivery Failed") {
            if (o.riderTrips && typeof o.riderTrips === "object") {
                Object.keys(o.riderTrips).forEach(tKey => {
                    const tr = o.riderTrips[tKey];
                    if (!tr || !isThisRider(tr.riderId)) return;
                    const fP = riderToPaise(tr.fee || 0);
                    if (fP <= 0) return;
                    const tType = String(tr.tripType || tKey).toUpperCase();
                    orderOwnTrips.push({
                        tripType: tType,
                        feePaise: fP,
                        status: tr.status || (tType === "REPLACEMENT" ? "Replacement Delivered" : (tType === "RETURN_PICKUP" ? "Picked Up Successfully" : "Delivered")),
                        completedAt: Number(tr.completedAt || o.deliveredAt || o.lastUpdated || o.timestamp || 0)
                    });
                });
            } else {
                // Legacy orders without riderTrips
                const origR = String(o.deliveredRiderId || (o.riderEarningSnapshot && o.riderEarningSnapshot.riderId) || o.deliveryId || o.riderId || "").trim();
                const currR = String(o.replacementRiderId || o.returnPickupRiderId || o.deliveryId || o.riderId || origR || "").trim();
                const baseP = calcSingleRiderFeePaise(o);
                if (status === "Delivered" || status === "Return Rejected" || status === "Replacement Rejected" || ((isAssignableQueueStatus || isInTransitStatus) && (o.deliveredByRider === true || !!o.deliveredRiderId || !!o.deliveredAt))) {
                    if (isThisRider(origR)) {
                        const f1 = (o.riderEarningSnapshot && Number(o.riderEarningSnapshot.fee || 0) > 0 && o.riderEarningSnapshot.status !== "Replacement Delivered")
                            ? riderToPaise(o.riderEarningSnapshot.fee)
                            : baseP;
                        orderOwnTrips.push({ tripType: "DELIVERY", feePaise: f1, status: "Delivered", completedAt: Number(o.deliveredAt || o.lastUpdated || o.timestamp || 0) });
                    }
                } else if (status === "Replacement Delivered") {
                    if (isThisRider(origR) && isThisRider(currR) && o.riderEarningSnapshot && Number(o.riderEarningSnapshot.fee || 0) > 0 && o.riderEarningSnapshot.status === "Replacement Delivered") {
                        const snapP = riderToPaise(o.riderEarningSnapshot.fee);
                        const f1 = Math.floor(snapP / 2);
                        orderOwnTrips.push({ tripType: "DELIVERY", feePaise: f1, status: "Delivered", completedAt: Number(o.deliveredAt || o.timestamp || 0) });
                        orderOwnTrips.push({ tripType: "REPLACEMENT", feePaise: snapP - f1, status: "Replacement Delivered", completedAt: Number(o.replacementDeliveredAt || o.deliveredAt || o.lastUpdated || o.timestamp || 0) });
                    } else {
                        if (isThisRider(origR)) orderOwnTrips.push({ tripType: "DELIVERY", feePaise: baseP, status: "Delivered", completedAt: Number(o.deliveredAt || o.timestamp || 0) });
                        if (isThisRider(currR)) orderOwnTrips.push({ tripType: "REPLACEMENT", feePaise: baseP, status: "Replacement Delivered", completedAt: Number(o.replacementDeliveredAt || o.deliveredAt || o.lastUpdated || o.timestamp || 0) });
                    }
                } else if (status === "Picked Up Successfully" || status === "Returned") {
                    if (isThisRider(origR)) orderOwnTrips.push({ tripType: "DELIVERY", feePaise: baseP, status: "Delivered", completedAt: Number(o.deliveredAt || o.timestamp || 0) });
                    if (isThisRider(currR)) orderOwnTrips.push({ tripType: "RETURN_PICKUP", feePaise: baseP, status: "Picked Up Successfully", completedAt: Number(o.returnPickupCompletedAt || o.lastUpdated || o.deliveredAt || o.timestamp || 0) });
                }
            }
        }

        let didTrip1Delivery = false;
        orderOwnTrips.forEach(tr => {
            if (tr.tripType === "DELIVERY") didTrip1Delivery = true;
            myCompletedTripsMap.set(`${key}_${tr.tripType}`, {
                orderKey: key,
                orderId: o.orderId || key,
                tripType: tr.tripType,
                feePaise: tr.feePaise,
                status: tr.status,
                completedAt: tr.completedAt,
                obj: o,
                total: orderGrandTotal
            });
        });

        // Board active counters (When OFF DUTY, New Tasks shows 0 to match OFF-DUTY empty screen!)
        if (S.isOnDuty && isAssignableQueueStatus) todayAssignedCounter++;
        if (isInTransitStatus) todayTransitCounter++;

        // Delivery Failed history entry
        if (status === "Delivery Failed") {
            historicalDeliveryList.push({
                key,
                obj: o,
                displayStatus: "Delivery Failed",
                isSuccess: false,
                tripFee: 0,
                total: orderGrandTotal,
                timestamp: Number(o.failedAt || o.lastUpdated || o.timestamp || Date.now())
            });
        }

        const isVerifiedPrepaid = isOrderVerifiedPrepaid(o);
        const isOrderRefunded = (o.paymentStatus === "REFUNDED" || !!o.refundTxnId);

        // COD Cash-in-Hand strictly for Trip 1 (DELIVERY) rider when not prepaid, not returned, not refunded, not handed over
        if (didTrip1Delivery) {
            const isCod = !isVerifiedPrepaid && status !== "Picked Up Successfully" && status !== "Returned" && !isOrderRefunded;
            const isHandedOver = o.cashHandedOverToAdmin === true;
            if (isCod && !isHandedOver) {
                totalCashCollectedPaise += riderToPaise(orderGrandTotal);
            }
        }

        const currentOrderSellerLabel = resolveSellerDisplayName(o);
        const originalOrderIdStr = o.orderId || key;

        // Sellers Load includes ALL non-final, non-dead orders (including ongoing Return Pickup & Replacement!)
        if (!isFinalCompletedStatus && !isDeadStatus && status !== "Delivery Failed") {
            if (!sellerMapCounter[currentOrderSellerLabel]) {
                sellerMapCounter[currentOrderSellerLabel] = [];
            }
            sellerMapCounter[currentOrderSellerLabel].push({ id: originalOrderIdStr, obj: o });
        }

        const itemSummary = o.items && Array.isArray(o.items)
            ? o.items.map(i => i.title || i.productTitle).join(", ")
            : (o.productTitle || "Bazaar Store Item");

        const paymentMethodLabel = isVerifiedPrepaid ? "PREPAID ORDER" : "CASH ON DELIVERY";
        const paymentBadgeStyleCss = isVerifiedPrepaid
            ? "bg-sky-500/20 text-sky-400 border border-sky-500/30"
            : "bg-red-500/20 text-red-400 border border-red-500/30";

        const comprehensiveAddressStr = buildOrderAddressStr(o);
        const tatkalBannerHtml = buildTatkalBannerHtml(o);
        const packedTagHtml = status === "Packed"
            ? `<span class="bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 text-[9px] px-1.5 py-0.5 rounded font-black uppercase">📦 PACKED</span>`
            : "";

        let taskTypeBadgeHtml = "";
        let nextAcceptStatus = "Out For Delivery";
        if (status.includes("Return") || status === "Picked Up Successfully" || status === "Out for Pickup" || status === "Return Accepted & Packed") {
            taskTypeBadgeHtml = `<span class="bg-rose-500/20 text-rose-400 border border-rose-500/30 text-[9px] px-2 py-0.5 rounded font-black tracking-wider uppercase flex items-center gap-1"><i class="fa-solid fa-truck-ramp-box"></i> REVERSE PICKUP</span>`;
            nextAcceptStatus = "Out for Pickup";
        } else if (status.includes("Replace") || status.includes("Replacement") || status === "Replace Packed") {
            taskTypeBadgeHtml = `<span class="bg-purple-500/20 text-purple-400 border border-purple-500/30 text-[9px] px-2 py-0.5 rounded font-black tracking-wider uppercase flex items-center gap-1"><i class="fa-solid fa-arrows-spin"></i> REPLACEMENT</span>`;
            nextAcceptStatus = "Replace Out for Delivery";
        } else {
            taskTypeBadgeHtml = `<span class="bg-blue-500/20 text-blue-400 border border-blue-500/30 text-[9px] px-2 py-0.5 rounded font-black tracking-wider uppercase flex items-center gap-1"><i class="fa-solid fa-truck-fast"></i> STANDARD DELIVERY</span>`;
            nextAcceptStatus = "Out For Delivery";
        }

        let variantExchangeMetaAreaHtml = "";
        if ((status.includes("Replace") || status.includes("Replacement")) && o.replacementRequest) {
            variantExchangeMetaAreaHtml = `
                <div class="bg-purple-950/30 border border-purple-900/40 p-2 rounded-xl text-[10px] font-mono text-purple-300 space-y-0.5 text-left mt-1.5">
                    <p class="text-purple-400 font-bold uppercase tracking-wider text-[8px]"><i class="fa-solid fa-arrows-left-right"></i> Customer Exchange Matrix:</p>
                    <p>Requested Mode: <strong class="text-white">${o.replacementRequest.type || "N/A"}</strong></p>
                    <p>Target Specification: <strong class="text-white">${o.replacementRequest.value || "N/A"}</strong></p>
                </div>`;
        }

        if (S.isOnDuty && isAssignableQueueStatus) {
            taskBox.innerHTML += `
                <div class="bg-[#0F1524] border border-slate-800 p-4 rounded-2xl space-y-3 shadow-lg">
                    ${tatkalBannerHtml}
                    <div class="flex justify-between items-start border-b border-slate-800 pb-2">
                        <div>
                            <div class="mb-1.5 flex flex-wrap gap-1.5 items-center">
                                ${taskTypeBadgeHtml}
                                ${packedTagHtml}
                                <span class="text-[9px] font-mono px-1.5 py-0.5 rounded font-black tracking-wider ${paymentBadgeStyleCss}">${paymentMethodLabel}</span>
                            </div>
                            <p class="text-[9px] text-purple-400 font-bold font-mono mt-0.5">ORDER ID: #${originalOrderIdStr}</p>
                            <p class="text-[9px] text-slate-400 font-bold font-sans flex items-center gap-1 mt-0.5"><i class="fa-solid fa-store text-amber-400 text-[8px]"></i> Seller: ${currentOrderSellerLabel}</p>
                            <h4 class="text-xs font-black text-white truncate max-w-[185px] mt-1">${itemSummary}</h4>
                        </div>
                        <span class="text-xs font-mono font-black text-emerald-400">₹${orderGrandTotal}</span>
                    </div>
                    <div class="text-[11px] text-slate-400 space-y-0.5 bg-slate-950/40 p-2 rounded-xl border border-slate-900/40">
                        <p class="font-bold text-slate-200"><i class="fa-solid fa-user text-[10px] text-purple-400 mr-1"></i> ${o.shippingAddress?.fullname || o.customerName || o.userName || "Shopper"}</p>
                        <p class="text-slate-300 leading-relaxed font-sans mt-0.5"><i class="fa-solid fa-location-dot text-[9px] text-slate-500 mr-1"></i>${comprehensiveAddressStr}</p>
                    </div>
                    ${variantExchangeMetaAreaHtml}
                    <div class="pt-1 font-sans">
                        <button onclick="window.executeAppActionAcceptanceRouter('${key}', '${nextAcceptStatus}')" class="w-full bg-purple-600 hover:bg-purple-700 text-white font-black py-2.5 rounded-xl text-xs shadow-md cursor-pointer">${t("btn_accept_job")}</button>
                    </div>
                </div>`;
        }

        if (isInTransitStatus) {
            const customerPhone = o.shippingAddress?.phone || o.customerPhone || o.userPhone || o.phone || "";
            const otpBtnLabel = status === "Out for Pickup" ? t("btn_pickup_otp") : t("btn_deliver_otp");

            const upiQrActionBtnHtml = (!isVerifiedPrepaid && status !== "Out for Pickup")
                ? `<button onclick="openDynamicUpiQrGeneratorModal('${key}', '${originalOrderIdStr}', '${orderGrandTotal}')" class="bg-sky-600 hover:bg-sky-700 text-white font-black py-2 rounded-xl text-[11px] shadow-md cursor-pointer flex items-center justify-center gap-1"><i class="fa-solid fa-qrcode text-xs"></i> ${t("btn_phonepe_qr")}</button>`
                : "";

            const cleanAddressForMap = comprehensiveAddressStr.replace(/['"]/g, "");
            const googleMapsNavigationUri = `geo:0,0?q=${encodeURIComponent(cleanAddressForMap)}`;

            activeBox.innerHTML += `
                <div class="bg-[#0F1524] border border-purple-500/15 p-4 rounded-2xl space-y-3.5 shadow-xl border-l-4 border-l-purple-500">
                    ${tatkalBannerHtml}
                    <div class="flex justify-between items-start border-b border-slate-800 pb-2">
                        <div>
                            <div class="mb-1.5 flex flex-wrap gap-1.5 items-center">
                                ${taskTypeBadgeHtml}
                                <span class="text-[9px] font-mono px-1.5 py-0.5 rounded font-black tracking-wider ${paymentBadgeStyleCss}">${paymentMethodLabel}</span>
                            </div>
                            <p class="text-[9px] text-purple-300 font-bold font-mono mt-0.5">ORDER ID: #${originalOrderIdStr}</p>
                            <p class="text-[9px] text-slate-400 font-bold font-sans flex items-center gap-1 mt-0.5"><i class="fa-solid fa-store text-amber-400 text-[8px]"></i> Seller: ${currentOrderSellerLabel}</p>
                            <h4 class="text-xs font-black text-white truncate max-w-[185px] mt-0.5">${itemSummary}</h4>
                        </div>
                        <span class="text-sm font-mono font-black text-emerald-400">₹${orderGrandTotal}</span>
                    </div>
                    <div class="bg-slate-950/50 p-2.5 rounded-xl border border-slate-900 space-y-1 text-[11px] text-slate-300">
                        <p class="font-bold text-white flex items-center gap-1"><i class="fa-solid fa-user-check text-[10px] text-purple-400"></i> ${o.shippingAddress?.fullname || o.customerName || o.userName || "Shopper Client"}</p>
                        <p class="text-slate-300 font-sans leading-relaxed mt-0.5"><i class="fa-solid fa-map-location-dot text-[9px] text-slate-500 mr-1"></i>${comprehensiveAddressStr}</p>
                    </div>
                    ${variantExchangeMetaAreaHtml}
                    <div class="grid grid-cols-2 gap-1.5 pt-1 font-sans">
                        <div class="grid grid-cols-2 gap-1">
                            <button onclick="executeMaskedPrivacyCallRouter('${originalOrderIdStr}', '${customerPhone}')" class="bg-slate-800 text-slate-200 border border-slate-700 py-1.5 rounded-xl text-center text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"><i class="fa-solid fa-phone text-emerald-400"></i> ${t("btn_call")}</button>
                            <button onclick="sendWhatsAppOutreachMessage('${customerPhone}', '${originalOrderIdStr}')" class="bg-emerald-950/40 text-emerald-400 border border-emerald-900/30 py-1.5 rounded-xl text-center text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"><i class="fa-brands fa-whatsapp text-emerald-400"></i> ${t("btn_chat")}</button>
                        </div>
                        <div class="grid grid-cols-2 gap-1">
                            <a href="${googleMapsNavigationUri}" target="_blank" rel="noopener noreferrer" class="bg-slate-800 text-slate-200 border border-slate-700 py-1.5 rounded-xl text-center text-[10px] font-bold flex items-center justify-center gap-1 cursor-pointer"><i class="fa-solid fa-location-arrow text-sky-400"></i> ${t("btn_map")}</a>
                            <button onclick="openFailedDeliveryReasonModal('${key}')" class="bg-red-950/40 text-red-400 border border-red-900/30 font-bold py-1.5 rounded-xl text-[10px] cursor-pointer">${t("btn_failed")}</button>
                        </div>
                    </div>
                    <div class="${upiQrActionBtnHtml ? "grid grid-cols-2 gap-2" : "grid grid-cols-1"} pt-1">
                        ${upiQrActionBtnHtml}
                        <button onclick="openSecureOtpValidationModal('${key}')" class="bg-purple-600 hover:bg-purple-700 text-white font-black py-2 rounded-xl text-xs shadow-md cursor-pointer">${otpBtnLabel}</button>
                    </div>
                </div>`;
        }
    });

    // Aggregate all deduplicated completed trips (both active ordersCache & preserved tripLedger from reassigned orders!)
    myCompletedTripsMap.forEach((tr) => {
        baseEarningPaise += (tr.feePaise || 0);
        // Include unpaid COD for reassigned orders where this rider completed Trip 1 (DELIVERY)
        if (!tr.obj && tr.tripType === "DELIVERY" && tr.isCod === true && tr.codHandedOver !== true && (tr.codAmountPaise || 0) > 0) {
            totalCashCollectedPaise += tr.codAmountPaise;
        }
        if (Number(tr.completedAt || 0) >= todayStartMs) {
            todayDeliveredCounter++;
        }
        const tripLabel = tr.tripType === "REPLACEMENT"
            ? "REPLACEMENT DELIVERED"
            : (tr.tripType === "RETURN_PICKUP" ? "RETURN PICKED UP" : "DELIVERED");
        historicalDeliveryList.push({
            key: tr.orderKey,
            obj: tr.obj || { orderId: tr.orderId, status: tr.status, customerName: "Verified Trip" },
            displayStatus: tripLabel,
            isSuccess: true,
            tripFee: riderFromPaise(tr.feePaise),
            total: tr.total !== undefined ? tr.total : riderFromPaise(tr.feePaise),
            hasOrderTotal: tr.total !== undefined,
            timestamp: Number(tr.completedAt || Date.now())
        });
    });

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setTxt("boardStatAssigned", todayAssignedCounter);
    setTxt("boardStatTransit", todayTransitCounter);
    setTxt("boardStatDelivered", todayDeliveredCounter);

    // Dynamic Daily Delivery Task & Offer Config set by Admin
    const rawTarget = activeRiderData.dailyIncentiveTarget !== undefined ? parseInt(activeRiderData.dailyIncentiveTarget, 10) : 15;
    const dailyGoalBenchmark = Number.isFinite(rawTarget) && rawTarget >= 0 ? rawTarget : 15;
    const rawBonus = activeRiderData.dailyIncentiveBonus !== undefined ? parseFloat(activeRiderData.dailyIncentiveBonus) : 50;
    const dailyBonusAmt = Number.isFinite(rawBonus) && rawBonus >= 0 ? riderFromPaise(riderToPaise(rawBonus)) : 50;
    const dailyOfferReason = String(activeRiderData.dailyIncentiveReason || "Daily Incentive").trim() || "Daily Incentive";

    const progressPercentage = dailyGoalBenchmark > 0
        ? Math.min(Math.round((todayDeliveredCounter / dailyGoalBenchmark) * 100), 100)
        : (todayDeliveredCounter > 0 ? 100 : 0);
    setTxt("boardProgressPercent", progressPercentage + "%");
    const progBar = document.getElementById("boardProgressBar");
    if (progBar) progBar.style.width = progressPercentage + "%";

    // Compute Admin-credited Bonus Ledger in exact integer paise (100% parity with Admin)
    const todayYmd = `${todayStartDate.getFullYear()}-${String(todayStartDate.getMonth() + 1).padStart(2, "0")}-${String(todayStartDate.getDate()).padStart(2, "0")}`;
    let totalBonusPaise = 0;
    let todayDailyBonusCredited = false;
    let todayCreditedBonusAmt = dailyBonusAmt;
    const seenBonusIds = new Set();
    if (S.profile && S.profile.bonusLedger && typeof S.profile.bonusLedger === "object") {
        Object.keys(S.profile.bonusLedger).forEach(bKey => {
            const b = S.profile.bonusLedger[bKey];
            if (!b || typeof b !== "object") return;
            const bUniq = String(b.bonusId || bKey).trim();
            if (seenBonusIds.has(bUniq)) return;
            seenBonusIds.add(bUniq);
            totalBonusPaise += riderToPaise(b.amount || 0);
            if (bUniq === `DAILY_${todayYmd}` || (b.type === "DAILY_INCENTIVE" && b.dateKey === todayYmd)) {
                todayDailyBonusCredited = true;
                todayCreditedBonusAmt = riderFromPaise(riderToPaise(b.amount || dailyBonusAmt));
            }
        });
    }

    const incentiveBannerBox = document.getElementById("dailyIncentiveBannerBox");
    const incentiveTitleEl = document.getElementById("dailyIncentiveTitleText");
    const incentiveBadge = document.getElementById("incentiveStatusBadge");
    const safeOfferReason = dailyOfferReason.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    if (incentiveBannerBox) {
        const shouldHideBanner = !todayDailyBonusCredited && (dailyGoalBenchmark <= 0 || dailyBonusAmt <= 0);
        incentiveBannerBox.classList.toggle("hidden", shouldHideBanner);
    }
    if (incentiveTitleEl) {
        incentiveTitleEl.innerHTML = dailyGoalBenchmark > 0
            ? `🎁 <strong>${safeOfferReason}</strong> (${todayDeliveredCounter}/${dailyGoalBenchmark})`
            : `🎁 <strong>${safeOfferReason}</strong>`;
    }
    if (incentiveBadge) {
        if (todayDailyBonusCredited) {
            incentiveBadge.className = "shrink-0 text-emerald-300 font-bold bg-emerald-500/20 px-2 py-0.5 rounded border border-emerald-500/40";
            incentiveBadge.innerText = `✅ ₹${todayCreditedBonusAmt} Credited!`;
        } else if (dailyGoalBenchmark > 0 && todayDeliveredCounter >= dailyGoalBenchmark) {
            incentiveBadge.className = "shrink-0 text-amber-300 font-bold bg-amber-500/20 px-2 py-0.5 rounded border border-amber-500/40 animate-pulse";
            incentiveBadge.innerText = `🎉 Target Met! ₹${dailyBonusAmt} Pending`;
        } else if (dailyGoalBenchmark > 0) {
            incentiveBadge.className = "shrink-0 text-amber-400 font-bold bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20";
            incentiveBadge.innerText = `${dailyGoalBenchmark - todayDeliveredCounter} left for ₹${dailyBonusAmt}`;
        }
    }

    setTxt("riderLifetimeHistoryBadge", historicalDeliveryList.length);
    if (homeHistoryBox) {
        historicalDeliveryList.sort((x, y) => y.timestamp - x.timestamp);
        if (historicalDeliveryList.length === 0) {
            homeHistoryBox.innerHTML = `<p class="text-[10px] text-slate-600 font-sans text-center py-8">${t("empty_history")}</p>`;
        } else {
            historicalDeliveryList.forEach(item => {
                const isSuccess = item.isSuccess === true;
                const statusBadgeStyle = isSuccess
                    ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                    : "bg-red-500/10 text-red-400 border border-red-500/20";
                const d = new Date(item.timestamp);
                const dateText = d.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" });
                const timeText = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                const failureBlockHtml = (!isSuccess && item.obj.failureReason)
                    ? `<p class="text-red-400 font-sans text-[10px] mt-1 bg-red-950/20 p-1.5 rounded border border-red-900/30"><i class="fa-solid fa-triangle-exclamation text-[9px] mr-1"></i><strong>কারণ:</strong> ${item.obj.failureReason}</p>`
                    : "";
                const rightAmtHtml = item.hasOrderTotal
                    ? `<p class="font-mono font-black text-slate-200">₹${item.total}</p>${item.tripFee > 0 ? `<p class="text-[9px] font-mono text-emerald-400 font-bold">+₹${item.tripFee.toFixed(0)} Fee</p>` : ''}`
                    : `<p class="font-mono font-black text-emerald-400">+₹${(item.tripFee || item.total || 0).toFixed(0)} Fee</p>`;

                homeHistoryBox.innerHTML += `
                    <div class="bg-slate-950 rounded-xl border border-slate-900 transition duration-200" onclick="toggleWalletAccordionItemDisplay(this)">
                        <div class="p-2.5 flex justify-between items-center text-xs cursor-pointer select-none">
                            <div class="flex items-center gap-2">
                                <i class="fa-solid fa-chevron-down text-slate-600 text-[10px] accordion-chevron"></i>
                                <div>
                                    <p class="font-mono text-slate-300 font-bold">ID: #${item.obj.orderId || item.key}</p>
                                    <span class="text-[8px] px-1.5 py-0.5 rounded font-bold uppercase ${statusBadgeStyle}">${item.displayStatus || item.obj.status}</span>
                                </div>
                            </div>
                            <div class="text-right">${rightAmtHtml}</div>
                        </div>
                        <div class="dropdown-content hidden bg-slate-950/90 border-t border-slate-900/60 px-3 py-2 text-[10px]">
                            <p class="text-slate-400"><i class="fa-solid fa-calendar text-[9px] mr-1"></i> <strong>তারিখ ও সময়:</strong> ${dateText} @ ${timeText}</p>
                            <p class="text-slate-400 mt-0.5"><i class="fa-solid fa-user text-[9px] mr-1"></i> <strong>গ্রাহক:</strong> ${item.obj.shippingAddress?.fullname || item.obj.customerName || item.obj.userName || "N/A"}</p>
                            ${failureBlockHtml}
                        </div>
                    </div>`;
            });
        }
    }

    if (Object.keys(sellerMapCounter).length === 0) {
        sellerBox.innerHTML = `<p class="text-[10px] text-slate-600 text-center py-6 font-sans">${t("empty_sellers")}</p>`;
    } else {
        Object.keys(sellerMapCounter).forEach(sName => {
            const linkedOrders = sellerMapCounter[sName];
            let nestedOrdersHtml = `<div class="mt-2 pt-2 border-t border-slate-800/60 space-y-1.5 text-[10px] font-mono">`;
            linkedOrders.forEach(item => {
                const pre = isOrderVerifiedPrepaid(item.obj);
                const pLabel = pre ? "PREPAID" : "CASH ON DELIVERY";
                const pColor = pre ? "text-sky-400" : "text-red-400";
                nestedOrdersHtml += `
                    <div class="flex justify-between items-center bg-slate-950/40 px-2 py-1 rounded border border-slate-900/60">
                        <span class="text-slate-300 font-bold">Order #${item.id}</span>
                        <span class="${pColor} font-black font-mono">[${pLabel}]</span>
                    </div>`;
            });
            nestedOrdersHtml += `</div>`;

            sellerBox.innerHTML += `
                <div class="bg-[#111827] border border-slate-800 p-3 rounded-xl shadow-md">
                    <div class="flex justify-between items-center">
                        <div class="flex items-center gap-2">
                            <div class="w-7 h-7 bg-amber-500/10 rounded-lg flex items-center justify-center border border-amber-500/20"><i class="fa-solid fa-store text-amber-400 text-xs"></i></div>
                            <div><h5 class="text-xs font-black text-slate-200 font-mono">${sName}</h5><p class="text-[9px] text-slate-500">Merchant Hub Logistics</p></div>
                        </div>
                        <span class="bg-purple-600 text-white font-mono text-[10px] font-black px-2.5 py-0.5 rounded-full shadow">${linkedOrders.length} Orders</span>
                    </div>
                    ${nestedOrdersHtml}
                </div>`;
        });
    }

    // 🔒 DEDUPLICATED WITHDRAWAL CALCULATION (Fixes Double-Subtraction Bug!)
    const seenWithdrawIds = new Set();
    let totalWithdrawnPaise = 0;

    const processWithdrawalList = (objMap) => {
        if (!objMap || typeof objMap !== "object") return;
        Object.keys(objMap).forEach(wKey => {
            const w = objMap[wKey];
            if (!w || typeof w !== "object") return;
            const dedupeKey = String(w.withdrawalId || wKey).trim();
            if (seenWithdrawIds.has(dedupeKey)) return;
            const stLow = String(w.status || "").toLowerCase().trim();
            const isSuccess = (stLow === "approved" || stLow === "success" || stLow === "successful" || stLow === "completed");
            if (isSuccess && w.method !== "CASH_HANDOVER" && w.userType !== "Rider_Cash") {
                seenWithdrawIds.add(dedupeKey);
                totalWithdrawnPaise += riderToPaise(w.amount || 0);
            }
        });
    };

    processWithdrawalList(S.profile.withdrawalHistory);
    processWithdrawalList(S.localPendingWithdrawals);

    S.netEarnedBalance = riderFromPaise(Math.max(0, baseEarningPaise + totalBonusPaise - totalWithdrawnPaise));
    const totalBonusRupees = riderFromPaise(totalBonusPaise);
    const totalCashCollected = riderFromPaise(totalCashCollectedPaise);
    setTxt("walletRiderEarning", "₹" + S.netEarnedBalance.toFixed(2));
    setTxt("walletRiderCashInHand", "₹" + totalCashCollected.toFixed(2));
    const bonusRateSuffix = totalBonusRupees > 0 ? ` • 🎁 +₹${totalBonusRupees.toFixed(2)} Bonus` : "";
    setTxt("payoutRateDisplay", `Slab: 0-3KG (₹${fee03}) | 3KG+ (₹${feeAbove3})${bonusRateSuffix}`);

    if (S.isOnDuty && taskBox.innerHTML === "") {
        taskBox.innerHTML = `<p class="text-[10px] text-slate-600 text-center py-8 font-sans">${t("empty_tasks")}</p>`;
    }
    if (activeBox.innerHTML === "") {
        activeBox.innerHTML = `<p class="text-[10px] text-slate-600 text-center py-8 font-sans">${t("empty_active")}</p>`;
    }
};

// =========================================================================
// 6. SECURE OTP HANDOVER (SUPPORTS otp / replacementOtp / returnOtp) & FAILED DELIVERY
// =========================================================================
window.openSecureOtpValidationModal = function(orderKey) {
    S.processingOrderKey = orderKey;
    const inp = document.getElementById("secureOtpInput");
    if (inp) inp.value = "";
    const modal = document.getElementById("otpValidationOverlay");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "otpValidationOverlay" }, "");
    }
};

window.closeSecureOtpModal = function() {
    document.getElementById("otpValidationOverlay")?.classList.add("hidden");
};

window.executeFinalSecureDeliverySubmit = function() {
    const inputOtp = String(document.getElementById("secureOtpInput")?.value || "").trim();
    const targetedOrder = S.ordersCache[S.processingOrderKey];
    if (!targetedOrder) return alert("❌ অর্ডার খুঁজে পাওয়া যায়নি!");

    const currentStatus = String(targetedOrder.status || "Out For Delivery");
    const validOtps = new Set();
    if (targetedOrder.otp) validOtps.add(String(targetedOrder.otp).trim());
    if (currentStatus.includes("Replace") && targetedOrder.replacementOtp) {
        validOtps.add(String(targetedOrder.replacementOtp).trim());
    }
    if (currentStatus.includes("Return") || currentStatus === "Out for Pickup") {
        if (targetedOrder.returnOtp) validOtps.add(String(targetedOrder.returnOtp).trim());
    }

    if (inputOtp && validOtps.has(inputOtp)) {
        let newTargetStatus = "Delivered";
        let successMessage = "🟢 পার্সেল হ্যান্ডওভার সম্পন্ন! ইনকাম ওয়ালেটে যোগ করা হয়েছে।";

        if (currentStatus === "Replace Out for Delivery" || currentStatus.includes("Replace")) {
            newTargetStatus = "Replacement Delivered";
            successMessage = "🟢 রিপ্লেসমেন্ট প্রোডাক্ট সফলভাবে গ্রাহকের কাছে রি-ডেলিভারি করা হয়েছে!";
        } else if (currentStatus === "Out for Pickup" || currentStatus.includes("Return")) {
            newTargetStatus = "Picked Up Successfully";
            successMessage = "🟢 রিটার্ন প্রোডাক্ট গ্রাহকের কাছ থেকে সফলভাবে পিকআপ সম্পন্ন হয়েছে!";
        }

        const nowTs = Date.now();
        const rProf = S.profile || {};
        const rFee03 = parseFloat(rProf.fee_0_3kg || rProf.perDeliveryFee || 10);
        const rFeeAbove3 = parseFloat(rProf.fee_above_3kg || 20);
        const pWeight = parseFloat(targetedOrder.weight || targetedOrder.productWeight || (targetedOrder.items && targetedOrder.items[0] && targetedOrder.items[0].weight) || 0.5);
        let baseFee = (pWeight <= 3) ? rFee03 : rFeeAbove3;
        if (!baseFee || isNaN(baseFee) || baseFee <= 0) baseFee = parseFloat(rProf.perDeliveryFee) || 10;
        const singleTripFee = riderFromPaise(riderToPaise(baseFee));
        const myRiderKey = String(S.riderId).trim();
        const myRiderUpper = myRiderKey.toUpperCase();
        const tripTypeKey = newTargetStatus === "Replacement Delivered"
            ? "REPLACEMENT"
            : (newTargetStatus === "Picked Up Successfully" ? "RETURN_PICKUP" : "DELIVERY");
        const ordIsVerifiedPrepaid = isOrderVerifiedPrepaid(targetedOrder);
        const ordIsRefunded = (targetedOrder.paymentStatus === "REFUNDED" || !!targetedOrder.refundTxnId);
        let ordGrandForTrip = parseFloat(targetedOrder.grandTotal || targetedOrder.totalPrice || targetedOrder.price || 0) || 0;
        if (ordGrandForTrip <= 0 && targetedOrder.items && Array.isArray(targetedOrder.items)) {
            targetedOrder.items.forEach(it => { ordGrandForTrip += parseFloat(it.price || 0) * (parseInt(it.qty || it.quantity || 1, 10) || 1); });
        }
        const tripIsCod = (tripTypeKey === "DELIVERY") && !ordIsVerifiedPrepaid && !ordIsRefunded;
        const tripRecord = {
            tripType: tripTypeKey,
            riderId: myRiderUpper,
            fee: singleTripFee,
            weight: pWeight,
            orderId: targetedOrder.orderId || S.processingOrderKey,
            orderKey: S.processingOrderKey,
            status: newTargetStatus,
            isCod: tripIsCod,
            codAmount: tripIsCod ? riderFromPaise(riderToPaise(ordGrandForTrip)) : 0,
            codHandedOver: tripIsCod ? (targetedOrder.cashHandedOverToAdmin === true) : true,
            completedAt: nowTs
        };

        const policyDays = parseInt(window.__riderGlobalPolicyDays || 7, 10) || 7;
        const policyMs = policyDays * 24 * 60 * 60 * 1000;
        const existingSnap = (targetedOrder.settlementSnapshot && typeof targetedOrder.settlementSnapshot === "object")
            ? targetedOrder.settlementSnapshot
            : null;
        const existingTrips = (targetedOrder.riderTrips && typeof targetedOrder.riderTrips === "object")
            ? targetedOrder.riderTrips
            : {};

        const otpOrderPatch = {
            status: newTargetStatus,
            lastUpdated: nowTs,
            deliveredByRider: true,
            [`riderTrips/${tripTypeKey}`]: tripRecord
        };

        // Lock Trip 1 permanently! Never overwrite Trip 1's deliveredRiderId when another rider completes Trip 2!
        if (tripTypeKey === "DELIVERY") {
            otpOrderPatch.deliveredRiderId = myRiderUpper;
            otpOrderPatch.riderEarningSnapshot = {
                fee: singleTripFee,
                weight: pWeight,
                status: newTargetStatus,
                riderId: myRiderUpper,
                lockedAt: nowTs
            };
        } else {
            // Preserve legacy Trip 1 if it wasn't recorded in riderTrips yet
            if (!existingTrips.DELIVERY && targetedOrder.deliveredRiderId) {
                const origRiderUp = String(targetedOrder.deliveredRiderId).trim().toUpperCase();
                const origFeeVal = (targetedOrder.riderEarningSnapshot && Number(targetedOrder.riderEarningSnapshot.fee || 0) > 0 && targetedOrder.riderEarningSnapshot.status === "Delivered")
                    ? riderFromPaise(riderToPaise(targetedOrder.riderEarningSnapshot.fee))
                    : singleTripFee;
                otpOrderPatch["riderTrips/DELIVERY"] = {
                    tripType: "DELIVERY",
                    riderId: origRiderUp,
                    fee: origFeeVal,
                    weight: pWeight,
                    orderId: targetedOrder.orderId || S.processingOrderKey,
                    orderKey: S.processingOrderKey,
                    status: "Delivered",
                    completedAt: Number(targetedOrder.deliveredAt || targetedOrder.timestamp || nowTs)
                };
            }
            if (tripTypeKey === "REPLACEMENT") otpOrderPatch.replacementRiderId = myRiderUpper;
            if (tripTypeKey === "RETURN_PICKUP") otpOrderPatch.returnPickupRiderId = myRiderUpper;
        }

        if (newTargetStatus === "Picked Up Successfully") {
            // Return Pickup Completed: IMMEDIATELY clear Hold Wallet escrow & flag return penalty!
            otpOrderPatch.returnPickupCompletedAt = nowTs;
            otpOrderPatch.escrowHeldAmount = 0;
            otpOrderPatch.escrowReleaseAt = null;
            otpOrderPatch.escrowSettled = false;
            otpOrderPatch.escrowSettledToWithdrawable = false;
            otpOrderPatch.settledAmount = null;
            otpOrderPatch.returnPenaltyDeducted = true;
            if (existingSnap && existingSnap.deliveryFee !== undefined) {
                const delivP = riderToPaise(existingSnap.deliveryFee || 0);
                const pickP = riderToPaise(existingSnap.returnPickupCharge !== undefined ? existingSnap.returnPickupCharge : 40);
                otpOrderPatch.returnPenaltyAmount = riderFromPaise(delivP + pickP);
            }
        } else if (newTargetStatus === "Replacement Delivered") {
            // Replacement Delivered: preserve original deliveredAt, update replacementDeliveredAt & restart 7-day Hold timer!
            if (!targetedOrder.deliveredAt) otpOrderPatch.deliveredAt = nowTs;
            otpOrderPatch.replacementDeliveredAt = nowTs;
            otpOrderPatch.earlyReleasedByAdmin = false;
            if (existingSnap && existingSnap.netPayout !== undefined) {
                const repNetPaise = riderToPaise(existingSnap.netPayout) - riderToPaise(existingSnap.deliveryFee || 0);
                const repNet = riderFromPaise(repNetPaise);
                if (repNetPaise < 0) {
                    otpOrderPatch.escrowHeldAmount = 0;
                    otpOrderPatch.escrowReleaseAt = null;
                    otpOrderPatch.escrowSettled = true;
                    otpOrderPatch.escrowSettledToWithdrawable = true;
                    otpOrderPatch.settledAmount = repNet;
                    otpOrderPatch.escrowSettledAt = nowTs;
                } else {
                    otpOrderPatch.escrowHeldAmount = repNet;
                    otpOrderPatch.escrowReleaseAt = nowTs + policyMs;
                    otpOrderPatch.escrowSettled = false;
                    otpOrderPatch.escrowSettledToWithdrawable = false;
                    otpOrderPatch.settledAmount = null;
                    otpOrderPatch.escrowSettledAt = null;
                }
            } else {
                otpOrderPatch.escrowReleaseAt = nowTs + policyMs;
                otpOrderPatch.escrowSettled = false;
                otpOrderPatch.escrowSettledToWithdrawable = false;
                otpOrderPatch.settledAmount = null;
                otpOrderPatch.escrowSettledAt = null;
            }
        } else {
            // First-time Delivered: start 7-day Hold timer
            otpOrderPatch.deliveredAt = nowTs;
            otpOrderPatch.escrowReleaseAt = nowTs + policyMs;
            otpOrderPatch.escrowSettled = false;
            otpOrderPatch.escrowSettledToWithdrawable = false;
        }

        update(ref(db, `orders/${S.processingOrderKey}`), otpOrderPatch).then(() => {
            // Permanently save this rider's trip inside riders/{riderId}/tripLedger so reassignment can NEVER erase earnings!
            update(ref(db, `riders/${myRiderKey}/tripLedger`), {
                [`${S.processingOrderKey}_${tripTypeKey}`]: tripRecord
            }).catch(() => {});
            playPaymentSuccessChime();
            alert(successMessage);
            window.closeSecureOtpModal();
        }).catch(err => {
            alert("❌ ডেলিভারি আপডেট এরর: " + (err && err.message ? err.message : err));
        });
    } else {
        alert("❌ ভুল ওটিপি কোড! কাস্টমারের সঠিক OTP দিন।");
    }
};

window.openFailedDeliveryReasonModal = function(orderKey) {
    S.processingOrderKey = orderKey;
    const modal = document.getElementById("failedDeliveryReasonOverlay");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "failedDeliveryReasonOverlay" }, "");
    }
};

window.closeFailedDeliveryReasonModal = function() {
    document.getElementById("failedDeliveryReasonOverlay")?.classList.add("hidden");
};

window.toggleRescheduleDateInputBox = function(show) {
    document.getElementById("rescheduleDateInputWrapper")?.classList.toggle("hidden", !show);
};

window.executeFinalFailedDeliveryStatusSubmit = function() {
    const selectedRadio = document.querySelector('input[name="failedReasonRadio"]:checked');
    if (!selectedRadio || !S.processingOrderKey) return;

    let finalReasonText = selectedRadio.value;
    if (finalReasonText === "Reschedule Requested") {
        const dateVal = document.getElementById("rescheduledTargetDateInput")?.value;
        if (!dateVal) return alert("❌ Please select a valid reschedule date!");
        finalReasonText = `Reschedule Requested for ${dateVal}`;
    }

    const curOrd = S.ordersCache[S.processingOrderKey] || {};
    const nextAttemptCount = (parseInt(curOrd.deliveryFailedAttemptCount || 0, 10) || 0) + 1;
    update(ref(db, `orders/${S.processingOrderKey}`), {
        status: "Delivery Failed",
        failureReason: finalReasonText,
        failedAt: Date.now(),
        failedByRiderId: String(S.riderId || "").trim().toUpperCase(),
        deliveryFailedAttemptCount: nextAttemptCount,
        lastUpdated: Date.now()
    }).then(() => {
        alert(`⚠️ ডেলিভারি ফেইল্ড রিপোর্ট অ্যাডমিনের কাছে পাঠানো হয়েছে (অর্ডার ক্যানসেল করা হয়নি)।\nকারণ: ${finalReasonText}`);
        window.closeFailedDeliveryReasonModal();
    }).catch(err => alert("❌ আপডেট এরর: " + err.message));
};
