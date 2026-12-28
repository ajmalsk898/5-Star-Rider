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
            st === "Replace Packed" || st === "Return Accepted & Packed";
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
window.executeAppActionAcceptanceRouter = function(orderKey, statusTarget) {
    const o = S.ordersCache[orderKey];
    if (o && o.status === "Awaiting Payment") {
        return alert("⏳ কাস্টমারের পেমেন্ট এখনো কনফার্ম হয়নি!");
    }

    if (statusTarget === "Pending") {
        if (confirm("আপনি কি নিশ্চিত যে এই অর্ডার জবটি পাস বা ড্রপ করতে চান?")) {
            update(ref(db, `orders/${orderKey}`), {
                riderId: "",
                assignedRiderId: "",
                deliveryId: "",
                courierId: "",
                riderRejected: true,
                rejectedByRiderId: String(S.riderId).trim().toUpperCase(),
                rejectedAt: Date.now(),
                lastUpdated: Date.now()
            }).then(() => {
                alert("⚠️ অর্ডার জবটি পাস/ড্রপ করা হয়েছে। অ্যাডমিন প্যানেলে এজেন্ট রিসেট করা হলো।");
            }).catch((err) => {
                alert("❌ ড্রপ আপডেট ব্যর্থ হয়েছে: " + err.message);
            });
        }
    } else {
        const patch = { status: statusTarget, lastUpdated: Date.now() };
        if (statusTarget === "Out For Delivery" || statusTarget === "Replace Out for Delivery") {
            patch.pickedUpFromSellerAt = Date.now();
        }
        update(ref(db, `orders/${orderKey}`), patch).catch(err => alert("❌ আপডেট এরর: " + err.message));
    }
};

window.executeMaskedPrivacyCallRouter = function(orderId, realPhoneNumber) {
    const clean = String(realPhoneNumber || "").replace(/\D/g, "");
    if (!clean) return alert("❌ কাস্টমারের ফোন নম্বর পাওয়া যায়নি!");
    window.location.href = `tel:${clean}`;
};

window.sendWhatsAppOutreachMessage = function(realPhoneNumber, orderId) {
    let clean = String(realPhoneNumber || "").replace(/\D/g, "");
    if (clean.length === 10) clean = "91" + clean;
    if (!clean) return alert("❌ কাস্টমারের হোয়াটসঅ্যাপ নম্বর নেই!");
    const text = encodeURIComponent(`Hello! 5 Star Bazaar Express Rider is on the way / at your location for Order #${orderId}. Please receive your package.`);
    window.open(`https://wa.me/${clean}?text=${text}`, "_blank");
};

window.toggleWalletAccordionItemDisplay = function(wrapperEl) {
    wrapperEl.classList.toggle("dropdown-open");
    const icon = wrapperEl.querySelector(".accordion-chevron");
    if (icon) {
        icon.classList.toggle("fa-chevron-down");
        icon.classList.toggle("fa-chevron-up");
    }
};

// =========================================================================
// 3. PHONEPE WEBHOOK-VERIFIED ON-SPOT COD QR ENGINE (FRESH SESSIONS + ANTI-CANCEL)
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
        statusBox.innerHTML = `<span class="text-rose-400 font-bold">❌ PhonePe QR তৈরি ব্যর্থ: ${safeErr}<br><span class="text-[10px] text-slate-400">উপরের Retry QR বাটনে চাপ দিন অথবা নগদ (Cash) সংগ্রহ করুন।</span></span>`;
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

async function fetchPhonePePaymentUrl(merchantOrderId, baseOrderId, orderKey, amount, customerPhone, customerUid, options = {}) {
    const forceWebLink = options.forceWebLink === true;
    // spotPayReturn=1 ব্যবহার করা হয়েছে যাতে পেমেন্ট কাটলে মূল ওয়েবসাইট কখনোই COD অর্ডার Unsuccessful না করে
    const bodyPayload = JSON.stringify({
        orderId: merchantOrderId,
        originalOrderId: baseOrderId,
        orderKey: orderKey,
        amount: Math.round(parseFloat(amount || 0)),
        customerPhone: String(customerPhone || "").replace(/\D/g, ""),
        customerUid: customerUid || "cod_spot",
        paymentMode: forceWebLink ? "ALL" : "UPI_QR",
        isSpotPay: true,
        forceWebLink: forceWebLink,
        isNativeSdk: false,
        redirectUrl: `${PHONEPE_API_PRIMARY}/?spotPayReturn=1&orderId=${encodeURIComponent(merchantOrderId)}&origOrderId=${encodeURIComponent(baseOrderId)}&orderKey=${encodeURIComponent(orderKey)}`
    });

    const endpoints = [
        `${PHONEPE_API_PRIMARY}/createPhonePePayment`,
        `${PHONEPE_API_PRIMARY}/api/createPhonePePayment`,
        `${PHONEPE_API_BACKUP}/createPhonePePayment`,
        `${PHONEPE_API_BACKUP}/api/createPhonePePayment`
    ];

    let gatewayErr = "";
    let networkErr = "PhonePe gateway unavailable";

    for (const url of endpoints) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
            const res = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: bodyPayload,
                signal: controller.signal
            });
            clearTimeout(timer);

            const data = await res.json().catch(() => ({}));
            const resolvedQrData = data.qrData || data.paymentUrl || "";
            if (res.ok && data.success && resolvedQrData) {
                const isDirectUpi = !forceWebLink && (data.upiQrActive === true || String(resolvedQrData).toLowerCase().startsWith("upi://"));
                return {
                    ok: true,
                    qrData: resolvedQrData,
                    paymentUrl: data.paymentUrl || resolvedQrData,
                    upiQrActive: isDirectUpi,
                    fallbackReason: data.upiQrFallbackReason || "",
                    orderId: data.orderId || merchantOrderId
                };
            }

            if (res.status === 404 || res.status === 405) {
                continue;
            }

            // সার্ভার থেকে আসল PhonePe এরর এলে সেটিই সংরক্ষণ করবে এবং লুপ থামিয়ে দেবে
            gatewayErr = data.message || data.error || `HTTP ${res.status}`;
            break;
        } catch (e) {
            clearTimeout(timer);
            networkErr = (e && e.name === "AbortError")
                ? "Server timeout — আবার চেষ্টা করুন"
                : (e && e.message ? e.message : "Network error");
        }
    }

    return { ok: false, error: gatewayErr || networkErr };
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
        const targetMerchantOrderId = S.activeQrMerchantOrderId || S.activeQrOrderId;
        // Server-side Admin SDK verification (queries PhonePe status & writes SUCCESS to DB securely)
        const res = await fetch(RIDER_API_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action: "verifyCodPhonePePayment",
                orderId: targetMerchantOrderId,
                originalOrderId: S.activeQrOrderId,
                orderKey: S.activeQrOrderKey,
                riderId: S.riderId
            })
        });
        const data = await res.json().catch(() => ({}));

        if (data.success && data.verified === true) {
            renderPhonePeVerifiedSuccessState(data.transactionId || targetMerchantOrderId);
            return;
        }

        if (!isSilentPoll && statusBox) {
            const stateTxt = data.status ? ` (${data.status})` : "";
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

// প্রতিবার Share Link চাপলে একদম ফ্রেশ PhonePe সেশন তৈরি করে WhatsApp-এ পাঠাবে (Something went wrong বন্ধ!)
window.sharePhonePePaymentLinkWhatsApp = async function() {
    if (!S.activeQrOrderKey || !S.activeQrOrderId || S.activeQrVerified) return;
    if (S.isCreatingSpotLink) return;

    const mySession = S.qrSessionToken;
    const shareBtn = document.getElementById("btnSharePhonePeLink");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");

    S.isCreatingSpotLink = true;
    if (shareBtn) {
        shareBtn.disabled = true;
        shareBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs"></i> <span>Fresh Link...</span>`;
    }

    try {
        const freshMerchantOrderId = buildUniqueSpotMerchantOrderId(S.activeQrOrderId);
        const payRes = await fetchPhonePePaymentUrl(
            freshMerchantOrderId,
            S.activeQrOrderId,
            S.activeQrOrderKey,
            S.activeQrAmount,
            S.activeQrPhone,
            S.activeQrCustomerUid || "cod_spot",
            { forceWebLink: true }
        );

        if (mySession !== S.qrSessionToken || S.activeQrVerified) return;

        if (!payRes.ok || !payRes.paymentUrl) {
            alert("❌ নতুন WhatsApp লিংক তৈরি ব্যর্থ: " + (payRes.error || "Gateway error"));
            return;
        }

        const resolvedId = payRes.orderId || freshMerchantOrderId;
        S.activeQrMerchantOrderId = resolvedId;
        S.activeQrPaymentUrl = payRes.paymentUrl;
        bindSpotPaymentAttemptListener(resolvedId, mySession);

        if (statusBox) {
            statusBox.innerHTML = `<span class="text-emerald-300 font-bold"><i class="fa-brands fa-whatsapp mr-1"></i> নতুন ফ্রেশ লিংক তৈরি হয়েছে! কাস্টমারকে Chrome-এ খুলে পেমেন্ট করতে বলুন।</span><br><span class="text-amber-400 text-[10px]"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span>`;
        }

        let clean = String(S.activeQrPhone || "").replace(/\D/g, "");
        if (clean.length === 10) clean = "91" + clean;
        const msg = `5 Star Bazaar — Order #${S.activeQrOrderId}\nAmount: ₹${parseFloat(S.activeQrAmount || 0).toFixed(2)}\n\nPlease open this official PhonePe / UPI payment link in Chrome browser to pay:\n${payRes.paymentUrl}`;
        const waUrl = clean ? `https://wa.me/${clean}?text=${encodeURIComponent(msg)}` : `https://wa.me/?text=${encodeURIComponent(msg)}`;

        const opened = window.open(waUrl, "_blank");
        if (!opened) {
            window.location.href = waUrl;
        }
    } finally {
        S.isCreatingSpotLink = false;
        if (shareBtn && !S.activeQrVerified) {
            shareBtn.disabled = false;
            shareBtn.innerHTML = `<i class="fa-brands fa-whatsapp text-sm"></i> <span>${t("qr_share_wa")}</span>`;
        }
    }
};

// রাইডারের ফোনেই আলাদা ট্যাবে PhonePe-র অফিশিয়াল পেমেন্ট / ডায়নামিক QR পেজ খোলার বাটন
window.openOfficialPhonePeCheckoutPage = async function() {
    if (!S.activeQrOrderKey || !S.activeQrOrderId || S.activeQrVerified) return;
    if (S.isCreatingSpotLink) return;

    const mySession = S.qrSessionToken;
    const openBtn = document.getElementById("btnOpenPhonePeOfficialPage");
    const statusBox = document.getElementById("upiPayLiveStatusTracker");

    // মোবাইল ব্রাউজারের পপআপ ব্লকার এড়াতে ক্লিকের সাথে সাথেই নতুন ট্যাব প্রস্তুত করা
    let payWindow = null;
    try {
        payWindow = window.open("", "_blank");
        if (payWindow && payWindow.document) {
            payWindow.document.write("<html><body style='background:#090D16;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;'><div style='text-align:center;'><h3>Opening Official PhonePe Page...</h3><p style='color:#94a3b8;font-size:13px;'>Please wait 1-2 seconds</p></div></body></html>");
        }
    } catch (e) {
        payWindow = null;
    }

    S.isCreatingSpotLink = true;
    if (openBtn) {
        openBtn.disabled = true;
        openBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-xs"></i> <span>Opening PhonePe Page...</span>`;
    }

    try {
        const freshMerchantOrderId = buildUniqueSpotMerchantOrderId(S.activeQrOrderId);
        const payRes = await fetchPhonePePaymentUrl(
            freshMerchantOrderId,
            S.activeQrOrderId,
            S.activeQrOrderKey,
            S.activeQrAmount,
            S.activeQrPhone,
            S.activeQrCustomerUid || "cod_spot",
            { forceWebLink: true }
        );

        if (mySession !== S.qrSessionToken || S.activeQrVerified) {
            if (payWindow && !payWindow.closed) try { payWindow.close(); } catch (e) {}
            return;
        }

        if (!payRes.ok || !payRes.paymentUrl) {
            if (payWindow && !payWindow.closed) try { payWindow.close(); } catch (e) {}
            alert("❌ PhonePe পেজ ওপেন ব্যর্থ: " + (payRes.error || "Gateway error"));
            return;
        }

        const resolvedId = payRes.orderId || freshMerchantOrderId;
        S.activeQrMerchantOrderId = resolvedId;
        S.activeQrPaymentUrl = payRes.paymentUrl;
        bindSpotPaymentAttemptListener(resolvedId, mySession);

        if (statusBox) {
            statusBox.innerHTML = `<span class="text-purple-300 font-bold"><i class="fa-solid fa-up-right-from-square mr-1"></i> PhonePe অফিশিয়াল পেজ খোলা হয়েছে। পেমেন্ট শেষ হলে এখানে ফিরে আসুন।</span><br><span class="text-amber-400 text-[10px]"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span>`;
        }

        if (payWindow && !payWindow.closed) {
            payWindow.location.href = payRes.paymentUrl;
        } else {
            const fallbackWin = window.open(payRes.paymentUrl, "_blank");
            if (!fallbackWin) {
                window.location.href = payRes.paymentUrl;
            }
        }
    } finally {
        S.isCreatingSpotLink = false;
        if (openBtn && !S.activeQrVerified) {
            openBtn.disabled = false;
            openBtn.innerHTML = `<i class="fa-solid fa-up-right-from-square text-xs"></i> <span>Open PhonePe Official Page (QR / Pay)</span>`;
        }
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

window.openDynamicUpiQrGeneratorModal = async function(orderKey, orderId, amount) {
    cleanupPhonePeQrMonitors();
    S.qrSessionToken = (S.qrSessionToken || 0) + 1;
    const mySession = S.qrSessionToken;

    const o = S.ordersCache[orderKey] || {};
    const amtNum = parseFloat(amount || o.grandTotal || o.price || 0);
    const cleanOrderId = String(orderId || o.orderId || orderKey).trim().replace(/^#/, "");
    const merchantOrderId = buildUniqueSpotMerchantOrderId(cleanOrderId);
    const customerPhone = o.shippingAddress?.phone || o.customerPhone || o.userPhone || o.phone || "";

    S.activeQrOrderKey = orderKey;
    S.activeQrOrderId = cleanOrderId;
    S.activeQrMerchantOrderId = merchantOrderId;
    S.activeQrAmount = amtNum;
    S.activeQrPaymentUrl = "";
    S.activeQrIsDirectUpi = false;
    S.activeQrPhone = customerPhone;
    S.activeQrCustomerUid = o.customerUid || "cod_spot";
    S.activeQrVerified = false;
    S.isCreatingSpotLink = false;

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
    if (orderLbl) orderLbl.innerText = `Order #${cleanOrderId} • Official PhonePe Gateway`;
    if (qrImg) {
        qrImg.onload = null;
        qrImg.onerror = null;
        qrImg.src = "";
        qrImg.classList.add("hidden");
    }
    setPhonePeQrLoadingSpinnerHtml(`
        <i class="fa-solid fa-spinner fa-spin text-2xl text-sky-600"></i>
        <span class="text-[10px] font-bold">Generating PhonePe QR...</span>
    `);
    if (statusBox) {
        statusBox.innerHTML = `<span class="text-sky-400 font-bold"><i class="fa-solid fa-spinner fa-spin mr-1"></i> PhonePe পেমেন্ট QR তৈরি হচ্ছে...</span>`;
    }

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

    // 3. Request Official PhonePe Checkout URL with unique merchantOrderId & render as QR Code
    const payRes = await fetchPhonePePaymentUrl(merchantOrderId, cleanOrderId, orderKey, amtNum, customerPhone, o.customerUid, { forceWebLink: false });
    if (mySession !== S.qrSessionToken || S.activeQrVerified) return;

    if (payRes.ok && payRes.qrData) {
        S.activeQrMerchantOrderId = payRes.orderId || merchantOrderId;
        S.activeQrPaymentUrl = payRes.paymentUrl || payRes.qrData;
        S.activeQrIsDirectUpi = payRes.upiQrActive === true;

        const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=240x240&margin=6&data=${encodeURIComponent(payRes.qrData)}`;

        if (orderLbl) {
            orderLbl.innerText = S.activeQrIsDirectUpi
                ? `Order #${cleanOrderId} • Direct UPI QR (PhonePe / GPay / Paytm)`
                : `Order #${cleanOrderId} • PhonePe Web Link QR (Tap "Open Link")`;
        }

        if (qrImg) {
            qrImg.onload = () => {
                if (mySession !== S.qrSessionToken) return;
                document.getElementById("phonePeQrLoadingSpinner")?.classList.add("hidden");
                qrImg.classList.remove("hidden");
            };
            qrImg.onerror = () => {
                if (mySession !== S.qrSessionToken) return;
                renderPhonePeQrErrorState("QR ছবি লোড হয়নি — নিচের Share Link দিয়ে পেমেন্ট নিন বা Retry চাপুন");
            };
            qrImg.src = qrApiUrl;
        }

        if (statusBox) {
            if (S.activeQrIsDirectUpi) {
                statusBox.innerHTML = `<span class="text-emerald-400 font-bold"><i class="fa-solid fa-qrcode mr-1"></i> ডাইরেক্ট UPI QR চালু — যেকোনো UPI অ্যাপে স্ক্যান করলেই পেমেন্ট হবে।</span><br><span class="text-amber-400 text-[10px]"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span>`;
            } else {
                statusBox.innerHTML = `<span class="text-amber-400 font-bold"><i class="fa-solid fa-spinner animate-spin mr-1"></i> ${t("qr_waiting_webhook")}</span><br><span class="text-[10px] text-sky-300">টিপস: নিচের Share Link পাঠান বা Open PhonePe Official Page ব্যবহার করুন।</span>`;
            }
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
    } else {
        renderPhonePeQrErrorState(payRes.error);
    }
};

window.closeDynamicUpiQrModal = function() {
    S.qrSessionToken = (S.qrSessionToken || 0) + 1;
    S.isCreatingSpotLink = false;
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

        update(ref(db, `orders/${matchedKey}`), {
            status: nextSt,
            pickedUpFromSellerAt: Date.now(),
            lastUpdated: Date.now()
        }).then(() => {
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

    let totalCashCollected = 0;
    let baseEarningAccumulated = 0;
    const sellerMapCounter = {};
    const historicalDeliveryList = [];

    let todayAssignedCounter = 0;
    let todayTransitCounter = 0;
    let todayDeliveredCounter = 0;

    const activeRiderData = S.profile || {};
    const fee03 = parseFloat(activeRiderData.fee_0_3kg || activeRiderData.perDeliveryFee || 10);
    const feeAbove3 = parseFloat(activeRiderData.fee_above_3kg || 20);
    const rIdStr = String(S.riderId || "").trim().toUpperCase();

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
            status === "Replace Packed" || status === "Return Accepted & Packed"
        );
        const isInTransitStatus = (
            status === "Out For Delivery" || status === "Replace Out for Delivery" || status === "Out for Pickup"
        );
        const isCompletedByRider = (
            status === "Delivered" ||
            status === "Replacement Delivered" ||
            status === "Picked Up Successfully" ||
            o.deliveredByRider === true ||
            (o.deliveredRiderId && String(o.deliveredRiderId).trim().toUpperCase() === rIdStr)
        );

        if (isAssignableQueueStatus) todayAssignedCounter++;
        if (isInTransitStatus) { todayTransitCounter++; todayAssignedCounter++; }
        if (isCompletedByRider) { todayDeliveredCounter++; todayAssignedCounter++; }

        if (isCompletedByRider || status === "Delivery Failed") {
            historicalDeliveryList.push({
                key,
                obj: o,
                total: orderGrandTotal,
                timestamp: o.deliveredAt || o.failedAt || o.lastUpdated || o.timestamp || Date.now()
            });
        }

        const isVerifiedPrepaid = isOrderVerifiedPrepaid(o);

        if (isCompletedByRider) {
            const pWeight = parseFloat(o.weight || o.productWeight || (o.items && o.items[0] && o.items[0].weight) || 0.5);
            let orderRiderFee = (pWeight <= 3) ? fee03 : feeAbove3;
            if (!orderRiderFee || isNaN(orderRiderFee) || orderRiderFee <= 0) {
                orderRiderFee = parseFloat(activeRiderData.perDeliveryFee) || 10;
            }
            if (status === "Replacement Delivered") {
                baseEarningAccumulated += (orderRiderFee * 2);
            } else {
                baseEarningAccumulated += orderRiderFee;
            }

            const isCod = !isVerifiedPrepaid && status !== "Picked Up Successfully";
            const isHandedOver = o.cashHandedOverToAdmin === true;
            if (isCod && !isHandedOver) {
                totalCashCollected += orderGrandTotal;
            }
        }

        const currentOrderSellerLabel = resolveSellerDisplayName(o);
        const originalOrderIdStr = o.orderId || key;

        if (!isCompletedByRider && status !== "Delivery Failed" && status !== "Cancelled" && status !== "Unsuccessful") {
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
                    <div class="grid grid-cols-2 gap-2 pt-1 font-sans">
                        <button onclick="window.executeAppActionAcceptanceRouter('${key}', '${nextAcceptStatus}')" class="bg-purple-600 hover:bg-purple-700 text-white font-black py-2 rounded-xl text-xs shadow-md cursor-pointer">${t("btn_accept_job")}</button>
                        <button onclick="window.executeAppActionAcceptanceRouter('${key}', 'Pending')" class="bg-slate-800 text-red-400 font-bold py-2 rounded-xl text-xs border border-slate-700 cursor-pointer">${t("btn_pass_drop")}</button>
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

    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setTxt("boardStatAssigned", todayAssignedCounter);
    setTxt("boardStatTransit", todayTransitCounter);
    setTxt("boardStatDelivered", todayDeliveredCounter);

    const dailyGoalBenchmark = 15;
    const progressPercentage = Math.min(Math.round((todayDeliveredCounter / dailyGoalBenchmark) * 100), 100);
    setTxt("boardProgressPercent", progressPercentage + "%");
    const progBar = document.getElementById("boardProgressBar");
    if (progBar) progBar.style.width = progressPercentage + "%";

    const incentiveBadge = document.getElementById("incentiveStatusBadge");
    if (incentiveBadge) {
        if (todayDeliveredCounter >= dailyGoalBenchmark) {
            incentiveBadge.className = "text-emerald-300 font-bold bg-emerald-500/20 px-2 py-0.5 rounded border border-emerald-500/40 animate-pulse";
            incentiveBadge.innerText = "🎉 ₹50 Bonus Unlocked!";
        } else {
            incentiveBadge.className = "text-amber-400 font-bold bg-amber-500/10 px-1.5 py-0.5 rounded border border-amber-500/20";
            incentiveBadge.innerText = `${dailyGoalBenchmark - todayDeliveredCounter} left for ₹50 Bonus`;
        }
    }

    if (homeHistoryBox) {
        historicalDeliveryList.sort((x, y) => y.timestamp - x.timestamp);
        if (historicalDeliveryList.length === 0) {
            homeHistoryBox.innerHTML = `<p class="text-[10px] text-slate-600 font-sans text-center py-8">${t("empty_history")}</p>`;
        } else {
            historicalDeliveryList.forEach(item => {
                const isSuccess = (item.obj.status === "Delivered" || item.obj.status === "Replacement Delivered" || item.obj.status === "Picked Up Successfully" || item.obj.deliveredByRider === true);
                const statusBadgeStyle = isSuccess
                    ? "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                    : "bg-red-500/10 text-red-400 border border-red-500/20";
                const d = new Date(item.timestamp);
                const dateText = d.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" });
                const timeText = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                const failureBlockHtml = (!isSuccess && item.obj.failureReason)
                    ? `<p class="text-red-400 font-sans text-[10px] mt-1 bg-red-950/20 p-1.5 rounded border border-red-900/30"><i class="fa-solid fa-triangle-exclamation text-[9px] mr-1"></i><strong>কারণ:</strong> ${item.obj.failureReason}</p>`
                    : "";

                homeHistoryBox.innerHTML += `
                    <div class="bg-slate-950 rounded-xl border border-slate-900 transition duration-200" onclick="toggleWalletAccordionItemDisplay(this)">
                        <div class="p-2.5 flex justify-between items-center text-xs cursor-pointer select-none">
                            <div class="flex items-center gap-2">
                                <i class="fa-solid fa-chevron-down text-slate-600 text-[10px] accordion-chevron"></i>
                                <div>
                                    <p class="font-mono text-slate-300 font-bold">ID: #${item.obj.orderId || item.key}</p>
                                    <span class="text-[8px] px-1.5 py-0.5 rounded font-bold uppercase ${statusBadgeStyle}">${item.obj.status}</span>
                                </div>
                            </div>
                            <div class="text-right font-mono font-black text-slate-200">₹${item.total}</div>
                        </div>
                        <div class="dropdown-content bg-slate-950/90 border-t border-slate-900/60 px-3 py-2 text-[10px]">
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
    let totalWithdrawnAmount = 0;

    const processWithdrawalList = (objMap) => {
        if (!objMap || typeof objMap !== "object") return;
        Object.keys(objMap).forEach(wKey => {
            const w = objMap[wKey];
            if (!w || typeof w !== "object") return;
            const dedupeKey = String(w.withdrawalId || wKey);
            if (seenWithdrawIds.has(dedupeKey)) return;
            const isSuccess = (w.status === "Approved" || w.status === "Success" || w.status === "Successful");
            if (isSuccess && w.method !== "CASH_HANDOVER" && w.userType !== "Rider_Cash") {
                seenWithdrawIds.add(dedupeKey);
                totalWithdrawnAmount += parseFloat(w.amount || 0);
            }
        });
    };

    processWithdrawalList(S.profile.withdrawalHistory);
    processWithdrawalList(S.localPendingWithdrawals);

    S.netEarnedBalance = Math.max(0, baseEarningAccumulated - totalWithdrawnAmount);
    setTxt("walletRiderEarning", "₹" + S.netEarnedBalance.toLocaleString("en-IN"));
    setTxt("walletRiderCashInHand", "₹" + totalCashCollected.toLocaleString("en-IN"));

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
        update(ref(db, `orders/${S.processingOrderKey}`), {
            status: newTargetStatus,
            deliveredAt: nowTs,
            lastUpdated: nowTs,
            deliveredByRider: true,
            deliveredRiderId: String(S.riderId).trim().toUpperCase()
        }).then(() => {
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

    update(ref(db, `orders/${S.processingOrderKey}`), {
        status: "Delivery Failed",
        failureReason: finalReasonText,
        failedAt: Date.now(),
        lastUpdated: Date.now()
    }).then(() => {
        alert(`⚠️ Order updated as Failed. Reason: ${finalReasonText}`);
        window.closeFailedDeliveryReasonModal();
    }).catch(err => alert("❌ আপডেট এরর: " + err.message));
};
