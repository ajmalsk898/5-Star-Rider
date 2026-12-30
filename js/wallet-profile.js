import {
    db, auth, messaging, ref, onValue, update, push, set, get,
    signInWithEmailAndPassword, signOut, onAuthStateChanged,
    getToken, FCM_VAPID_KEY, RIDER_API_URL,
    S, t
} from "./core.js";
import { bindFilteredRiderOrderPipelines, stopAndCleanupCameraEngineOnly } from "./tasks.js";

// =========================================================================
// 1. LIVE CLOCK, HIGH-CONTRAST & ON-DUTY / OFF-DUTY DB SYNC
// =========================================================================
setInterval(() => {
    const clockEl = document.getElementById("boardLiveClock");
    if (clockEl) {
        clockEl.innerText = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    }
}, 1000);

window.toggleHighContrastDisplayMode = function() {
    document.body.classList.toggle("high-contrast-mode");
};

window.syncRiderDutyButtonUI = function() {
    const isOn = S.isOnDuty !== false;

    // 1. Top HUD Badge
    const dot = document.getElementById("dutyShiftDot");
    const text = document.getElementById("dutyShiftText");
    const btn = document.getElementById("dutyShiftStatusToggleBtn");
    if (dot && text && btn) {
        if (isOn) {
            dot.className = "w-2 h-2 bg-emerald-500 rounded-full animate-pulse";
            text.innerText = t("duty_on");
            btn.className = "text-[10px] font-mono font-bold flex items-center gap-1 text-emerald-400 cursor-pointer";
        } else {
            dot.className = "w-2 h-2 bg-rose-500 rounded-full";
            text.innerText = t("duty_off");
            btn.className = "text-[10px] font-mono font-bold flex items-center gap-1 text-rose-400 cursor-pointer";
        }
    }

    // 2. Home Page Availability ON/OFF Card
    const homeCard = document.getElementById("homeDutyToggleCard");
    const homeDot = document.getElementById("homeDutyStatusDot");
    const homeTitle = document.getElementById("homeDutyStatusTitle");
    const homeSub = document.getElementById("homeDutyStatusSub");
    const homeSwitchBtn = document.getElementById("homeDutySwitchBtn");
    const homeSwitchLabel = document.getElementById("homeDutySwitchLabel");
    const homeSwitchTrack = document.getElementById("homeDutySwitchTrack");
    const homeSwitchKnob = document.getElementById("homeDutySwitchKnob");

    if (homeCard) {
        homeCard.className = isOn
            ? "bg-[#0F1524] border border-emerald-500/35 rounded-2xl p-3.5 shadow-xl flex items-center justify-between gap-3 transition-all"
            : "bg-[#1a1019] border border-rose-500/45 rounded-2xl p-3.5 shadow-xl flex items-center justify-between gap-3 transition-all";
    }
    if (homeDot) {
        homeDot.className = isOn
            ? "w-3 h-3 rounded-full bg-emerald-500 animate-pulse shrink-0"
            : "w-3 h-3 rounded-full bg-rose-500 shrink-0";
    }
    if (homeTitle) {
        homeTitle.innerText = isOn ? "ডেলিভারি চালু (ON DUTY)" : "ডেলিভারি বন্ধ (OFF DUTY)";
        homeTitle.className = isOn
            ? "text-xs font-black text-emerald-400 tracking-wide truncate"
            : "text-xs font-black text-rose-400 tracking-wide truncate";
    }
    if (homeSub) {
        homeSub.innerText = isOn
            ? "অ্যাডমিন ও সেলারের লিস্টে আপনাকে দেখাচ্ছে"
            : "অ্যাডমিন ও সেলারের লিস্ট থেকে হাইড করা আছে";
    }
    if (homeSwitchBtn) {
        homeSwitchBtn.className = isOn
            ? "shrink-0 flex items-center gap-2 bg-slate-950/80 border border-emerald-500/40 px-2.5 py-1.5 rounded-full cursor-pointer transition"
            : "shrink-0 flex items-center gap-2 bg-slate-950/80 border border-rose-500/45 px-2.5 py-1.5 rounded-full cursor-pointer transition";
    }
    if (homeSwitchLabel) {
        homeSwitchLabel.innerText = isOn ? "ON" : "OFF";
        homeSwitchLabel.className = isOn
            ? "text-[10px] font-mono font-black text-emerald-400"
            : "text-[10px] font-mono font-black text-rose-400";
    }
    if (homeSwitchTrack) {
        homeSwitchTrack.className = isOn
            ? "w-10 h-5 rounded-full bg-emerald-500 relative transition-colors flex items-center px-0.5"
            : "w-10 h-5 rounded-full bg-rose-600 relative transition-colors flex items-center px-0.5";
    }
    if (homeSwitchKnob) {
        homeSwitchKnob.className = isOn
            ? "w-4 h-4 rounded-full bg-white shadow transform translate-x-5 transition-transform"
            : "w-4 h-4 rounded-full bg-white shadow transform translate-x-0 transition-transform";
    }

    // 3. Profile Page Availability ON/OFF Card & Live Dots
    const profCard = document.getElementById("profileDutyToggleCard");
    const profIcon = document.getElementById("profileDutyIconWrap");
    const profBadge = document.getElementById("profileDutyBadge");
    const profSub = document.getElementById("profileDutySub");
    const profSwitchBtn = document.getElementById("profileDutySwitchBtn");
    const profSwitchLabel = document.getElementById("profileDutySwitchLabel");
    const profSwitchTrack = document.getElementById("profileDutySwitchTrack");
    const profSwitchKnob = document.getElementById("profileDutySwitchKnob");
    const profHeaderDot = document.getElementById("profileHeaderLiveDot");
    const profAvatarDot = document.getElementById("profileAvatarLiveDot");

    if (profCard) {
        profCard.className = isOn
            ? "bg-[#0F1524] border border-emerald-500/35 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-xl transition-all"
            : "bg-[#1a1019] border border-rose-500/45 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-xl transition-all";
    }
    if (profIcon) {
        profIcon.className = isOn
            ? "text-emerald-400 text-lg w-5 text-center pt-0.5"
            : "text-rose-400 text-lg w-5 text-center pt-0.5";
    }
    if (profBadge) {
        profBadge.innerText = isOn ? "ONLINE / ON" : "OFFLINE / OFF";
        profBadge.className = isOn
            ? "text-[9px] font-black px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
            : "text-[9px] font-black px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40";
    }
    if (profSub) {
        profSub.innerText = isOn
            ? "আপনি ডেলিভারির জন্য এভেলেবেল আছেন — অ্যাডমিন ও সেলার লিস্টে দেখাচ্ছে"
            : "ডেলিভারি OFF করা আছে — অ্যাডমিন ও সেলারের অর্ডার অ্যাসাইন লিস্ট থেকে হাইড হয়ে আছে";
    }
    if (profSwitchBtn) {
        profSwitchBtn.className = isOn
            ? "shrink-0 flex items-center gap-1.5 bg-slate-950/80 border border-emerald-500/40 px-2.5 py-1.5 rounded-full cursor-pointer transition"
            : "shrink-0 flex items-center gap-1.5 bg-slate-950/80 border border-rose-500/45 px-2.5 py-1.5 rounded-full cursor-pointer transition";
    }
    if (profSwitchLabel) {
        profSwitchLabel.innerText = isOn ? "ON" : "OFF";
        profSwitchLabel.className = isOn
            ? "text-[10px] font-mono font-black text-emerald-400"
            : "text-[10px] font-mono font-black text-rose-400";
    }
    if (profSwitchTrack) {
        profSwitchTrack.className = isOn
            ? "w-10 h-5 rounded-full bg-emerald-500 relative transition-colors flex items-center px-0.5"
            : "w-10 h-5 rounded-full bg-rose-600 relative transition-colors flex items-center px-0.5";
    }
    if (profSwitchKnob) {
        profSwitchKnob.className = isOn
            ? "w-4 h-4 rounded-full bg-white shadow transform translate-x-5 transition-transform"
            : "w-4 h-4 rounded-full bg-white shadow transform translate-x-0 transition-transform";
    }
    if (profHeaderDot) {
        profHeaderDot.className = isOn
            ? "w-2.5 h-2.5 bg-emerald-500 rounded-full animate-pulse border border-emerald-400/40"
            : "w-2.5 h-2.5 bg-rose-500 rounded-full border border-rose-400/40";
    }
    if (profAvatarDot) {
        profAvatarDot.className = isOn
            ? "absolute bottom-0.5 right-1 w-4 h-4 bg-emerald-500 border-2 border-[#0F1524] rounded-full"
            : "absolute bottom-0.5 right-1 w-4 h-4 bg-rose-500 border-2 border-[#0F1524] rounded-full";
    }
};

window.toggleRiderDutyShiftStatus = async function() {
    if (!S.riderId || !auth.currentUser) return alert("❌ সেশন যাচাই হয়নি!");
    if (S.isDutyToggling) return;

    const prevDuty = S.isOnDuty !== false;
    const nextDuty = !prevDuty;

    if (!nextDuty) {
        const okOff = confirm("আপনি কি ডেলিভারি স্ট্যাটাস OFF করতে চান?\n\nOFF করলে অ্যাডমিন ও সেলারের অর্ডার অ্যাসাইন লিস্টে আপনাকে দেখাবে না (হাইড হয়ে থাকবে)।");
        if (!okOff) return;
    }

    S.isDutyToggling = true;
    S.isOnDuty = nextDuty;
    window.syncRiderDutyButtonUI();

    const homeBtn = document.getElementById("homeDutySwitchBtn");
    const profBtn = document.getElementById("profileDutySwitchBtn");
    if (homeBtn) homeBtn.disabled = true;
    if (profBtn) profBtn.disabled = true;

    try {
        const nowTs = Date.now();
        await update(ref(db, `riders/${S.riderId}`), {
            onDuty: nextDuty,
            isAvailable: nextDuty,
            availabilityStatus: nextDuty ? "ONLINE" : "OFFLINE",
            dutyUpdatedAt: nowTs,
            lastSeen: nowTs
        });
        alert(nextDuty
            ? "🟢 ডেলিভারি স্ট্যাটাস ON করা হয়েছে! এখন অ্যাডমিন ও সেলার লিস্টে আপনাকে দেখাবে এবং নতুন অর্ডার পাবেন।"
            : "🔴 ডেলিভারি স্ট্যাটাস OFF করা হয়েছে! আপনি এখন অ্যাডমিন ও সেলারের অ্যাসাইন লিস্ট থেকে হাইড আছেন।");
    } catch (err) {
        // ডাটাবেস আপডেট ব্যর্থ হলে আগের স্ট্যাটাসে ফিরিয়ে নেবে
        S.isOnDuty = prevDuty;
        window.syncRiderDutyButtonUI();
        alert("❌ স্ট্যাটাস আপডেট ব্যর্থ হয়েছে (ইন্টারনেট চেক করুন): " + (err && err.message ? err.message : err));
    } finally {
        S.isDutyToggling = false;
        if (homeBtn) homeBtn.disabled = false;
        if (profBtn) profBtn.disabled = false;
        if (typeof window.processAndRenderRiderEngine === "function") {
            window.processAndRenderRiderEngine();
        }
    }
};

// =========================================================================
// 2. PROFILE & SCREEN ROUTER (FIXED HEADER ID + FULL POPSTATE STACK)
// =========================================================================
export function syncAgentProfileMetadata() {
    const r = S.profile || {};
    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setTxt("hudActiveAgentName", r.name || "Rider Agent");
    setTxt("hudActiveAgentId", "ID: " + (S.riderId || "N/A"));
    setTxt("profileNodeName", r.name || "Rider Agent");
    setTxt("profileNodeId", "ID: " + (S.riderId || "N/A"));
    setTxt("profileNodePhone", r.phone || "N/A");
    setTxt("profileNodeVehicle", r.vehicleNumber || "N/A");
    setTxt("profileNodeAddress", r.address || "N/A");

    // Admin-controlled KYC Passport Photo (Read-Only)
    const photoUrl = String(r.photoUrl || "").trim();
    const avatarImg = document.getElementById("profileNodeAvatarImg");
    const avatarFallback = document.getElementById("profileNodeAvatarFallback");
    const verifiedBadge = document.getElementById("profileNodeVerifiedTag");
    if (avatarImg && avatarFallback) {
        if (photoUrl && /^https?:\/\//i.test(photoUrl)) {
            avatarImg.src = photoUrl;
            avatarImg.style.display = "block";
            avatarFallback.style.display = "none";
            if (verifiedBadge) verifiedBadge.classList.remove("hidden");
        } else {
            avatarImg.removeAttribute("src");
            avatarImg.style.display = "none";
            avatarFallback.style.display = "inline-block";
            if (verifiedBadge) verifiedBadge.classList.add("hidden");
        }
    }

    const fee03 = r.fee_0_3kg || r.perDeliveryFee || 10;
    const feeAbove3 = r.fee_above_3kg || 20;
    setTxt("payoutRateDisplay", `Slab: 0-3KG (₹${fee03}) | 3KG+ (₹${feeAbove3})`);
}

window.switchRiderPanelScreen = function(screenId, btnEl, isBack = false) {
    S.currentScreen = screenId;
    if (!isBack) history.pushState({ screen: screenId }, "");

    document.querySelectorAll(".rider-screen").forEach(s => s.classList.add("hidden"));
    document.getElementById(screenId + "View")?.classList.remove("hidden");

    // Fixed HUD Header ID match (riderTopHudHeaderBar)
    const hudHeader = document.getElementById("riderTopHudHeaderBar");
    const perfBoard = document.getElementById("riderStatsPerformanceBoard");
    const showTopBoard = screenId === "tasks";
    if (hudHeader) hudHeader.classList.toggle("hidden", !showTopBoard);
    if (perfBoard) perfBoard.classList.toggle("hidden", !showTopBoard);

    document.querySelectorAll(".rider-nav-btn").forEach(b => b.classList.remove("active-nav"));
    if (btnEl) {
        btnEl.classList.add("active-nav");
    } else {
        const navMap = { tasks: 0, activeJob: 1, sellers: 2, wallet: 3, profile: 4 };
        const btns = document.querySelectorAll(".rider-nav-btn");
        if (navMap[screenId] !== undefined && btns[navMap[screenId]]) {
            btns[navMap[screenId]].classList.add("active-nav");
        }
    }

    if (screenId === "withdrawHistory") {
        renderWalletLedgerHistory();
    }
};

window.toggleRiderPayoutInputsLayout = function(method) {
    document.getElementById("riderUpiFormWrapper")?.classList.toggle("hidden", method !== "UPI");
    document.getElementById("riderBankFormWrapper")?.classList.toggle("hidden", method !== "BANK");
};

// =========================================================================
// 3. WALLET LEDGER, CASH HANDOVER & PAYOUT DISPATCH (RULES-COMPLIANT)
// =========================================================================
function escapeWalletHtml(val) {
    return String(val || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function pruneSyncedLocalWithdrawals(dbHistory) {
    if (!dbHistory || typeof dbHistory !== "object" || !S.localPendingWithdrawals) return;
    Object.keys(S.localPendingWithdrawals).forEach((localKey) => {
        if (Object.prototype.hasOwnProperty.call(dbHistory, localKey)) {
            delete S.localPendingWithdrawals[localKey];
        }
    });
}

export function renderWalletLedgerHistory() {
    const container = document.getElementById("riderPayoutHistoryLogs");
    if (!container) return;
    container.innerHTML = "";

    const mergedMap = new Map();
    const addMap = (obj) => {
        if (!obj || typeof obj !== "object") return;
        Object.keys(obj).forEach(k => {
            const w = obj[k];
            if (w && typeof w === "object") {
                const uniq = String(w.withdrawalId || k);
                mergedMap.set(uniq, { ...w, key: k });
            }
        });
    };
    addMap(S.localPendingWithdrawals);
    addMap(S.profile.withdrawalHistory);

    if (S.profile && S.profile.bonusLedger && typeof S.profile.bonusLedger === "object") {
        Object.keys(S.profile.bonusLedger).forEach(bKey => {
            const b = S.profile.bonusLedger[bKey];
            if (b && typeof b === "object") {
                const uniq = "BONUS_" + String(b.bonusId || bKey);
                mergedMap.set(uniq, {
                    ...b,
                    key: bKey,
                    isBonusEntry: true,
                    method: "ADMIN_BONUS",
                    status: "Credited"
                });
            }
        });
    }

    const mergedLogsList = Array.from(mergedMap.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

    if (mergedLogsList.length === 0) {
        container.innerHTML = `<p class="text-[10px] text-slate-600 font-sans text-center py-6">${t("empty_withdraw")}</p>`;
        return;
    }

    mergedLogsList.forEach(w => {
        if (w.isBonusEntry) {
            const bDateObj = new Date(w.timestamp || Date.now());
            const bDateStr = escapeWalletHtml(w.date || bDateObj.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" }));
            const bTimeStr = escapeWalletHtml(w.time || bDateObj.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
            const bAmtStr = parseFloat(w.amount || 0).toFixed(2);
            const bTitle = w.type === "DAILY_INCENTIVE" ? "🎁 Daily Target Incentive Bonus" : "🎁 Admin Extra Bonus";
            const bReason = escapeWalletHtml(w.reason || "Credited by Admin");
            container.innerHTML += `
                <div class="bg-emerald-950/25 rounded-xl border border-emerald-500/35 transition duration-200" onclick="toggleWalletAccordionItemDisplay(this)">
                    <div class="p-2.5 flex justify-between items-center text-xs cursor-pointer select-none">
                        <div class="flex items-center gap-2">
                            <i class="fa-solid fa-chevron-down text-emerald-500/70 text-[10px] accordion-chevron"></i>
                            <div>
                                <p class="font-mono text-emerald-300 font-bold">${bTitle}</p>
                                <p class="text-[8px] text-amber-300 font-bold tracking-wide font-sans mt-0.5">${bReason}</p>
                            </div>
                        </div>
                        <div class="text-right">
                            <p class="font-mono font-black text-emerald-400">+₹${bAmtStr}</p>
                            <span class="text-[8px] px-1.5 py-0.5 rounded font-bold uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/35">CREDITED</span>
                        </div>
                    </div>
                    <div class="dropdown-content hidden bg-slate-950/90 border-t border-emerald-500/20 px-3 py-2 space-y-1">
                        <p class="text-[10px] font-sans text-slate-400"><i class="fa-solid fa-calendar-days mr-1 text-[9px]"></i> <strong>তারিখ:</strong> ${bDateStr} (${bTimeStr})</p>
                        <p class="text-[10px] font-sans text-emerald-300"><i class="fa-solid fa-shield-check mr-1 text-[9px]"></i> অ্যাডমিন থেকে সরাসরি আপনার Net Earnings ওয়ালেটে যোগ করা হয়েছে।</p>
                    </div>
                </div>`;
            return;
        }
        const rawStatus = String(w.status || "Pending").trim();
        const statusLower = rawStatus.toLowerCase();
        let currentPayoutStatus = rawStatus || "Pending";
        let badgeStyle = "bg-amber-500/10 text-amber-400 border border-amber-500/20";
        if (statusLower === "approved" || statusLower === "success" || statusLower === "successful" || statusLower === "completed") {
            badgeStyle = "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20";
            currentPayoutStatus = "Success";
        } else if (statusLower === "rejected" || statusLower === "failed" || statusLower === "cancelled") {
            badgeStyle = "bg-red-500/10 text-red-400 border border-red-500/20";
        }

        const logDateObject = new Date(w.timestamp || Date.now());
        const formattedDateStr = escapeWalletHtml(w.date || logDateObject.toLocaleDateString("en-IN", { year: "numeric", month: "short", day: "numeric" }));
        const formattedTimeStr = escapeWalletHtml(w.time || logDateObject.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));

        let paymentMethodDetailsHtml = "";
        if (w.method === "UPI") {
            paymentMethodDetailsHtml = `<span class="text-sky-400 font-mono text-[9px] uppercase">UPI ID: ${escapeWalletHtml(w.upiId || "N/A")}</span>`;
        } else if (w.method === "CASH_HANDOVER") {
            paymentMethodDetailsHtml = `<span class="text-amber-400 font-mono text-[9px] uppercase"><i class="fa-solid fa-hand-holding-dollar"></i> Physical Cash Handover Desk Settlement</span>`;
        } else {
            paymentMethodDetailsHtml = `
                <div class="text-[9px] text-slate-400 font-mono flex flex-col space-y-0.5 text-left">
                    <span>Holder: ${escapeWalletHtml(w.holderName || "N/A")}</span>
                    <span class="text-emerald-400">Acc: ${escapeWalletHtml(w.accountNumber || "N/A")}</span>
                    <span class="text-amber-400">IFSC: ${escapeWalletHtml(w.ifsc || "N/A")}</span>
                    <span class="text-slate-400 truncate">Bank: ${escapeWalletHtml(w.bankName || "N/A")}</span>
                </div>`;
        }

        const displayTypeTitle = w.method === "CASH_HANDOVER" ? "Cash Handover Request" : `${escapeWalletHtml(w.method || "Payout")} Payout Request`;
        const safeTxnId = escapeWalletHtml(w.withdrawalId || w.key);
        const safeAmt = escapeWalletHtml(w.amount);

        container.innerHTML += `
            <div class="bg-slate-950 rounded-xl border border-slate-900 transition duration-200" onclick="toggleWalletAccordionItemDisplay(this)">
                <div class="p-2.5 flex justify-between items-center text-xs cursor-pointer select-none">
                    <div class="flex items-center gap-2">
                        <i class="fa-solid fa-chevron-down text-slate-600 text-[10px] accordion-chevron"></i>
                        <div>
                            <p class="font-mono text-slate-300 font-bold">${displayTypeTitle}</p>
                            <p class="text-[8px] text-purple-400 font-bold tracking-wide font-mono mt-0.5">TXN ID: ${safeTxnId}</p>
                        </div>
                    </div>
                    <div class="text-right">
                        <p class="font-mono font-black text-slate-100">₹${safeAmt}</p>
                        <span class="text-[8px] px-1 py-0.5 rounded font-bold uppercase ${badgeStyle}">${escapeWalletHtml(currentPayoutStatus)}</span>
                    </div>
                </div>
                <div class="dropdown-content hidden bg-slate-950/90 border-t border-slate-900/60 px-3 py-2 space-y-1.5">
                    <div class="text-[10px] font-sans text-slate-400 border-b border-slate-900/40 pb-1 flex flex-col gap-0.5">
                        <p><i class="fa-solid fa-calendar-days mr-1 text-[9px]"></i> <strong>তারিখ:</strong> ${formattedDateStr}</p>
                        <p><i class="fa-solid fa-clock mr-1 text-[9px]"></i> <strong>সময়:</strong> ${formattedTimeStr}</p>
                    </div>
                    <div class="flex flex-col space-y-1 text-left bg-slate-900/20 p-2 rounded-lg border border-slate-900/40">
                        <p class="text-[8px] font-bold text-purple-400 uppercase tracking-wider">Transaction Account Parameters</p>
                        ${paymentMethodDetailsHtml}
                    </div>
                </div>
            </div>`;
    });
}

function hasPendingWithdrawalOfType(filterFn) {
    // DB-তে আপডেট হয়ে যাওয়া লোকাল এন্ট্রি আগে পরিষ্কার করে তবেই পেন্ডিং চেক করবে
    pruneSyncedLocalWithdrawals(S.profile.withdrawalHistory);
    const mergedMap = new Map();
    const addMap = (obj) => {
        if (!obj || typeof obj !== "object") return;
        Object.keys(obj).forEach((k) => {
            const w = obj[k];
            if (w && typeof w === "object") {
                mergedMap.set(String(w.withdrawalId || k), w);
            }
        });
    };
    addMap(S.localPendingWithdrawals);
    addMap(S.profile.withdrawalHistory);

    for (const w of mergedMap.values()) {
        const stLower = String(w.status || "").trim().toLowerCase();
        if (stLower === "pending" && filterFn(w)) {
            return true;
        }
    }
    return false;
}

window.requestCashHandoverToAdmin = async function() {
    if (!S.riderId || !auth.currentUser) return alert("❌ সেশন যাচাই হয়নি!");
    if (S.isCashHandoverSubmitting) return;

    const rawCash = parseFloat(document.getElementById("walletRiderCashInHand")?.innerText.replace(/[^0-9.]/g, "") || "0");
    const currentCash = Number.isFinite(rawCash) ? Math.round(rawCash * 100) / 100 : 0;
    if (currentCash <= 0) return alert("❌ সেটেল করার মতো কোনো ক্যাশ বা সিওডি কালেকশন নেই!");

    if (hasPendingWithdrawalOfType(w => w.method === "CASH_HANDOVER")) {
        return alert("❌ আপনার একটি ক্যাশ হ্যান্ডওভার রিকোয়েস্ট ইতিমধ্যেই পেন্ডিং রয়েছে! অ্যাডমিন কনফার্ম করার পর আবার পাঠাতে পারবেন।");
    }

    if (!confirm(`আপনি কি ₹${currentCash} এর সম্পূর্ণ ক্যাশ কালেকশনটি জমা দেওয়ার জন্য অ্যাডমিন প্যানেলে রিকোয়েস্ট পাঠাতে চান?`)) return;

    S.isCashHandoverSubmitting = true;
    const now = new Date();
    const newReqKey = push(ref(db, "withdrawals")).key;
    const handoverPayload = {
        withdrawalId: newReqKey,
        sellerId: S.riderId,
        ownerUid: auth.currentUser.uid,
        userType: "Rider_Cash",
        shopName: (S.profile.name || "Rider") + " (Rider Cash)",
        amount: currentCash,
        method: "CASH_HANDOVER",
        status: "Pending",
        date: now.toLocaleDateString("en-IN"),
        time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        timestamp: Date.now()
    };

    try {
        await set(ref(db, `withdrawals/${newReqKey}`), handoverPayload);
        await set(ref(db, `riders/${S.riderId}/withdrawalHistory/${newReqKey}`), handoverPayload);
        S.localPendingWithdrawals[newReqKey] = handoverPayload;
        renderWalletLedgerHistory();
        alert("🎉 Success! ক্যাশ হ্যান্ডওভার রিকোয়েস্ট পাঠানো হয়েছে। অ্যাডমিন কনফার্ম করলে ক্যাশ ব্যালেন্স ক্লিয়ার হবে।");
    } catch (err) {
        alert("❌ Error: " + (err && err.message ? err.message : err));
    } finally {
        S.isCashHandoverSubmitting = false;
    }
};

window.executeRiderWithdrawalDispatchPipeline = async function() {
    if (!S.riderId || !auth.currentUser) return alert("❌ সেশন যাচাই হয়নি!");
    if (S.isPayoutSubmitting) return;

    const rawAmt = parseFloat(document.getElementById("payoutRiderAmount")?.value);
    const amt = Number.isFinite(rawAmt) ? Math.round(rawAmt * 100) / 100 : NaN;
    const method = document.getElementById("riderPayoutMethodSelector")?.value || "UPI";

    if (isNaN(amt) || amt <= 0) return alert("❌ সঠিক এমাউন্ট লিখুন!");
    if (amt > S.netEarnedBalance) return alert("❌ আপনার ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই!");

    if (hasPendingWithdrawalOfType(w => w.userType === "Rider" && w.method !== "CASH_HANDOVER")) {
        return alert("❌ আপনার একটি উইথড্রয়াল রিকোয়েস্ট ইতিমধ্যেই পেন্ডিং রয়েছে! অ্যাডমিন কনফার্ম করার পর নতুন রিকোয়েস্ট পাঠাতে পারবেন।");
    }

    const now = new Date();
    const newReqKey = push(ref(db, "withdrawals")).key;
    const payoutPayload = {
        withdrawalId: newReqKey,
        sellerId: S.riderId,
        ownerUid: auth.currentUser.uid,
        userType: "Rider",
        shopName: (S.profile.name || "Rider") + " (Rider)",
        amount: amt,
        method,
        timestamp: Date.now(),
        date: now.toLocaleDateString("en-IN"),
        time: now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        status: "Pending"
    };

    if (method === "UPI") {
        const upi = document.getElementById("payoutRiderUpiId")?.value.trim() || "";
        if (!upi || !/^[^\s@]+@[^\s@]+$/.test(upi)) return alert("❌ সঠিক UPI ID প্রদান করুন (স্পেস ছাড়া, যেমন name@upi)!");
        payoutPayload.upiId = upi;
    } else {
        const holder = document.getElementById("payoutRiderBankHolder")?.value.trim() || "";
        const acc = document.getElementById("payoutRiderBankAcc")?.value.trim() || "";
        const ifsc = (document.getElementById("payoutRiderBankIfsc")?.value.trim() || "").toUpperCase();
        const bName = document.getElementById("payoutRiderBankName")?.value.trim() || "";
        if (!holder || !acc || !ifsc || !bName) return alert("❌ ব্যাংকের সমস্ত তথ্য সঠিকভাবে দিন!");
        if (ifsc.length !== 11) return alert("❌ IFSC কোড অবশ্যই ১১ অক্ষরের হতে হবে!");
        payoutPayload.holderName = holder;
        payoutPayload.accountNumber = acc;
        payoutPayload.ifsc = ifsc;
        payoutPayload.bankName = bName;
    }

    S.isPayoutSubmitting = true;
    try {
        await set(ref(db, `withdrawals/${newReqKey}`), payoutPayload);
        await set(ref(db, `riders/${S.riderId}/withdrawalHistory/${newReqKey}`), payoutPayload);
        S.localPendingWithdrawals[newReqKey] = payoutPayload;
        renderWalletLedgerHistory();
        alert("🟢 উইথড্রয়াল রিকোয়েস্ট অ্যাডমিন প্যানেলে পাঠানো হয়েছে! অ্যাডমিন অ্যাপ্রুভ করলে সেটেলমেন্ট সম্পন্ন হবে।");
        ["payoutRiderAmount", "payoutRiderUpiId", "payoutRiderBankHolder", "payoutRiderBankAcc", "payoutRiderBankIfsc", "payoutRiderBankName"].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = "";
        });
    } catch (err) {
        alert("❌ উইথড্রয়াল এরর: " + (err && err.message ? err.message : err));
    } finally {
        S.isPayoutSubmitting = false;
    }
};

// =========================================================================
// 4. RIDER BACKGROUND PUSH NOTIFICATIONS (WEB FCM + ANDROID APK + SERVER API)
// =========================================================================
window.updateRiderPushStatusUI = function(isActive) {
    const badge = document.getElementById("riderPushStatusBadge");
    const btn = document.getElementById("btnEnableRiderPush");
    const hudBell = document.getElementById("hudRiderPushBellIcon");
    if (badge) {
        badge.innerText = isActive ? t("push_active") : t("push_off");
        badge.className = isActive
            ? "text-[9px] font-black px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40"
            : "text-[9px] font-black px-2 py-0.5 rounded-full bg-slate-800 text-slate-400 border border-slate-700";
    }
    if (btn) {
        btn.innerText = isActive ? "✓ " + t("push_active") : t("btn_enable_push");
        btn.className = isActive
            ? "shrink-0 bg-emerald-500/15 text-emerald-300 border border-emerald-500/40 px-3 py-1.5 rounded-xl text-[10px] font-black cursor-pointer transition"
            : "shrink-0 bg-purple-600 hover:bg-purple-700 text-white px-3 py-1.5 rounded-xl text-[10px] font-black cursor-pointer transition shadow";
    }
    if (hudBell) {
        hudBell.className = isActive ? "fa-solid fa-bell text-emerald-400 text-xs" : "fa-regular fa-bell-slash text-slate-500 text-xs";
    }
};

async function saveRiderFcmTokenToServer(tokenStr, platformName = "web") {
    const clean = String(tokenStr || "").trim();
    if (!clean || !S.riderId) return { ok: false, error: "Missing riderId or token" };

    let okServer = false;
    let okRtdb = false;
    let lastErr = "";

    try {
        const res = await fetch(RIDER_API_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action: "registerRiderToken",
                riderId: S.riderId,
                token: clean,
                riderName: S.profile?.name || S.riderId,
                platform: platformName,
                device: navigator.userAgent
            })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) okServer = true;
        else lastErr = data.error || data.message || `HTTP ${res.status}`;
    } catch (e) {
        lastErr = e && e.message ? e.message : "Network error";
    }

    if (auth.currentUser) {
        const subKey = platformName.includes("android") ? "android" : "web";
        try {
            await set(ref(db, `rider_fcm_tokens/${S.riderId}/${subKey}`), {
                token: clean,
                riderId: S.riderId,
                riderName: S.profile?.name || S.riderId,
                platform: platformName,
                device: navigator.userAgent,
                lastUpdated: Date.now()
            });
            okRtdb = true;
        } catch (e) {
            if (!lastErr) lastErr = e && e.message ? e.message : "RTDB write denied";
        }
    }

    const ok = okServer || okRtdb;
    if (ok) {
        try { localStorage.setItem(`bazaar_rider_fcm_${S.riderId}`, clean); } catch (e) {}
        window.updateRiderPushStatusUI(true);
    } else {
        window.updateRiderPushStatusUI(false);
    }
    return { ok, error: ok ? "" : lastErr };
}

window.onNativeFcmToken = function(rawToken) {
    const clean = String(rawToken || "").trim();
    if (!clean) return;
    window.__earlyRiderNativeFcm = clean;
    saveRiderFcmTokenToServer(clean, "android_apk");
};

window.initRiderPushNotifications = async function(interactive = false) {
    if (!S.riderId) return;

    if (window.BazaarNativeFcm && typeof window.BazaarNativeFcm.postMessage === "function") {
        try {
            if (window.__earlyRiderNativeFcm) {
                const r = await saveRiderFcmTokenToServer(window.__earlyRiderNativeFcm, "android_apk");
                if (interactive) {
                    alert(r.ok
                        ? `🟢 ব্যাকগ্রাউন্ড জব পুশ অ্যালার্ট চালু ও সেভ হয়েছে! (ID: ${S.riderId})`
                        : `⚠️ টোকেন সেভ ব্যর্থ: ${r.error}`);
                }
            }
            window.BazaarNativeFcm.postMessage("GET_TOKEN");
            return;
        } catch (e) {}
    }

    if (!("Notification" in window)) {
        window.updateRiderPushStatusUI(false);
        if (interactive) alert("⚠️ এই ব্রাউজারে পুশ নোটিফিকেশন সাপোর্ট নেই।");
        return;
    }

    if (Notification.permission !== "granted") {
        window.updateRiderPushStatusUI(false);
        if (!interactive) return;
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
            alert("⚠️ নোটিফিকেশন পারমিশন দেওয়া হয়নি। Chrome Settings থেকে Notifications Allow করুন।");
            return;
        }
    }

    if (!messaging || !navigator.serviceWorker) {
        window.updateRiderPushStatusUI(false);
        if (interactive) alert("⚠️ Firebase Messaging / Service Worker সাপোর্ট নেই।");
        return;
    }

    try {
        const reg = await navigator.serviceWorker.register("./firebase-messaging-sw.js");
        await navigator.serviceWorker.ready;
        const token = await getToken(messaging, {
            serviceWorkerRegistration: reg,
            vapidKey: FCM_VAPID_KEY
        });
        if (!token) {
            window.updateRiderPushStatusUI(false);
            if (interactive) alert("❌ FCM টোকেন তৈরি হয়নি। রাইডার রিপোর রুটে firebase-messaging-sw.js আপলোড করা আছে কি না চেক করুন।");
            return;
        }

        const saveRes = await saveRiderFcmTokenToServer(token, "web");
        if (saveRes.ok) {
            if (interactive) {
                alert(`🟢 ব্যাকগ্রাউন্ড জব পুশ অ্যালার্ট চালু হয়েছে!\nরাইডার আইডি: ${S.riderId}\nফোন বন্ধ থাকলেও নতুন ডেলিভারি ও তৎকাল অ্যালার্ট পাবেন।`);
            }
        } else {
            if (interactive) alert(`❌ টোকেন সেভ হয়নি: ${saveRes.error}`);
        }
    } catch (e) {
        window.updateRiderPushStatusUI(false);
        if (interactive) {
            alert(`❌ পুশ অ্যালার্ট এরর:\n${e && e.message ? e.message : e}\n\nনিশ্চিত করুন রাইডার রিপোর রুটে firebase-messaging-sw.js রয়েছে।`);
        }
    }
};

// =========================================================================
// 5. SERVER-VERIFIED FIREBASE AUTH LOGIN + 4-DIGIT mPIN + LIFECYCLE
// =========================================================================
function initializeLiveDatabaseSyncPipelines() {
    if (!S.riderId) return;
    S.isLoggedIn = true;

    let savedLang = "en";
    try { savedLang = localStorage.getItem(`bazaar_rider_lang_${S.riderId}`) || S.profile.lang || "en"; } catch (e) {}
    window.applyRiderLanguageToUI(savedLang);

    if (typeof S.profile.onDuty === "boolean") S.isOnDuty = S.profile.onDuty;
    else if (typeof S.profile.isAvailable === "boolean") S.isOnDuty = S.profile.isAvailable;
    else S.isOnDuty = true;

    syncAgentProfileMetadata();
    window.syncRiderDutyButtonUI();
    window.initRiderPushNotifications(false);

    // 1. Live Rider profile + withdrawalHistory listener
    if (typeof S.unsubs.riderProfile === "function") {
        try { S.unsubs.riderProfile(); } catch (e) {}
    }
    S.unsubs.riderProfile = onValue(ref(db, `riders/${S.riderId}`), (snap) => {
        if (!snap.exists()) return;
        S.profile = snap.val() || {};

        // অ্যাডমিন লাইভ সেশন চলাকালীন রাইডার ব্লক/সাসপেন্ড করলে তাৎক্ষণিক লগআউট
        const liveStatus = String(S.profile.status || "").trim().toLowerCase();
        if (liveStatus === "blocked" || liveStatus === "suspended") {
            alert("⛔ আপনার রাইডার অ্যাকাউন্টটি অ্যাডমিন থেকে ব্লক/সাসপেন্ড করা হয়েছে।");
            window.executeRiderSessionTermination(true);
            return;
        }

        // অ্যাডমিন থেকে আপডেট হওয়া উইথড্রয়ালগুলো লোকাল পেন্ডিং ক্যাশ থেকে পরিষ্কার করা
        pruneSyncedLocalWithdrawals(S.profile.withdrawalHistory);

        if (typeof S.profile.onDuty === "boolean") S.isOnDuty = S.profile.onDuty;
        else if (typeof S.profile.isAvailable === "boolean") S.isOnDuty = S.profile.isAvailable;
        if (S.profile.lang && S.profile.lang !== S.lang) {
            try { localStorage.setItem(`bazaar_rider_lang_${S.riderId}`, S.profile.lang); } catch (e) {}
            window.applyRiderLanguageToUI(S.profile.lang);
        }
        syncAgentProfileMetadata();
        window.syncRiderDutyButtonUI();
        renderWalletLedgerHistory();
        if (typeof window.processAndRenderRiderEngine === "function") {
            window.processAndRenderRiderEngine();
        }
    });

    // 2. Filtered Rider Orders & Public Sellers pipelines
    bindFilteredRiderOrderPipelines();
}

function mountAuthenticatedApplicationPanel() {
    document.getElementById("authGatekeeperOverlay").className = "hidden";
    document.getElementById("riderCorePanelApp")?.classList.remove("hidden");
    initializeLiveDatabaseSyncPipelines();
}

function switchToStandardLogin() {
    const titleEl = document.getElementById("authPortalTitle");
    const descEl = document.getElementById("authPortalDesc");
    if (titleEl) titleEl.innerText = t("auth_title");
    if (descEl) descEl.innerText = t("auth_desc");

    document.getElementById("standardLoginFormFields")?.classList.remove("hidden");
    document.getElementById("mpinSetupFormFields")?.classList.add("hidden");
    document.getElementById("mpinLoginFormFields")?.classList.add("hidden");

    const btn = document.getElementById("authGatewaySubmitBtn");
    if (btn) {
        btn.innerText = t("btn_verify_mount");
        btn.setAttribute("onclick", "executeRiderSessionAuthentication()");
    }
}
window.switchToStandardLogin = switchToStandardLogin;

function switchToMpinSetup() {
    document.getElementById("authPortalTitle").innerText = "Setup Quick mPIN";
    document.getElementById("authPortalDesc").innerText = "পরবর্তী সময়ে দ্রুত অ্যাপ খোলার জন্য ৪-ডিজিটের পিন কোড সেট করুন";
    document.getElementById("standardLoginFormFields")?.classList.add("hidden");
    document.getElementById("mpinSetupFormFields")?.classList.remove("hidden");
    document.getElementById("mpinLoginFormFields")?.classList.add("hidden");

    const btn = document.getElementById("authGatewaySubmitBtn");
    if (btn) {
        btn.innerText = t("btn_save_mpin");
        btn.setAttribute("onclick", "executeRegisterNewMpinPipeline()");
    }
}

function switchToMpinLogin() {
    document.getElementById("authPortalTitle").innerText = "Quick Access Unlock";
    document.getElementById("authPortalDesc").innerText = "আপনার ৪-ডিজিটের গোপন mPIN দিয়ে সিকিউর সেশন আনলক করুন";
    document.getElementById("standardLoginFormFields")?.classList.add("hidden");
    document.getElementById("mpinSetupFormFields")?.classList.add("hidden");
    document.getElementById("mpinLoginFormFields")?.classList.remove("hidden");

    const btn = document.getElementById("authGatewaySubmitBtn");
    if (btn) {
        btn.innerText = t("btn_unlock_session");
        btn.setAttribute("onclick", "executeMpinVerificationPipeline()");
    }
}

window.executeRiderSessionAuthentication = async function() {
    const phoneOrId = document.getElementById("authGatewayPhone")?.value.trim() || "";
    const passInput = document.getElementById("authGatewayPassword")?.value.trim() || "";
    if (!phoneOrId || !passInput) return alert("❌ মোবাইল নম্বর/আইডি এবং পাসওয়ার্ড দুটিই দিন!");

    const btn = document.getElementById("authGatewaySubmitBtn");
    if (btn) { btn.disabled = true; btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-1"></i> Verifying...`; }

    try {
        // 1. Server-side Admin SDK credential verification + Firebase Auth provisioning
        const res = await fetch(RIDER_API_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                action: "verifyRiderLogin",
                phoneOrId,
                password: passInput
            })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success || !data.riderId || !data.authEmail) {
            throw new Error(data.error || data.message || "ভুল মোবাইল নম্বর অথবা পাসওয়ার্ড!");
        }

        // 2. Sign into Firebase Auth natively (unlocks all RTDB rules cleanly!)
        const fbPass = passInput.length >= 6 ? passInput : (passInput + "_bzr_rider_auth");
        await signInWithEmailAndPassword(auth, data.authEmail, fbPass);

        S.riderId = data.riderId;
        S.profile = data.riderProfile || {};

        localStorage.setItem("bazaarRiderSessionId", S.riderId);
        localStorage.setItem("bazaarRiderLastVerifyTime", Date.now().toString());

        let switchedToMpin = false;
        const persistentMpinCheck = localStorage.getItem("bazaarRiderMpinCode");
        if (!persistentMpinCheck) {
            switchedToMpin = true;
            switchToMpinSetup();
        } else {
            mountAuthenticatedApplicationPanel();
        }
        if (btn) {
            btn.disabled = false;
            if (!switchedToMpin) btn.innerText = t("btn_verify_mount");
        }
    } catch (err) {
        alert("❌ লগইন ব্যর্থ: " + (err && err.message ? err.message : err));
        if (btn) {
            btn.disabled = false;
            btn.innerText = t("btn_verify_mount");
        }
    }
};

window.executeRegisterNewMpinPipeline = function() {
    const pinVal = document.getElementById("setupMpinInput")?.value.trim() || "";
    if (pinVal.length !== 4 || isNaN(pinVal)) {
        return alert("❌ দয়া করে ৪-ডিজিটের সঠিক সংখ্যা দিন!");
    }
    localStorage.setItem("bazaarRiderMpinCode", pinVal);
    localStorage.setItem("bazaarRiderMpinTimestamp", Date.now().toString());
    localStorage.setItem("bazaarRiderLastVerifyTime", Date.now().toString());
    alert("🟢 আপনার দ্রুত লগইন mPIN সফলভাবে সেট করা হয়েছে!");
    mountAuthenticatedApplicationPanel();
};

window.executeMpinVerificationPipeline = function() {
    const inputPin = document.getElementById("loginMpinInput")?.value.trim() || "";
    const referencePin = localStorage.getItem("bazaarRiderMpinCode");
    if (inputPin !== referencePin) {
        return alert("❌ ভুল mPIN কোড! সঠিক কোড দিন বা পাসওয়ার্ড ব্যবহার করুন।");
    }

    const proceedMpin = (fbUser) => {
        if (!fbUser) {
            alert("⚠️ সেশন রিনিউ করার জন্য একবার পাসওয়ার্ড দিয়ে লগইন করুন।");
            switchToStandardLogin();
            return;
        }
        localStorage.setItem("bazaarRiderLastVerifyTime", Date.now().toString());
        mountAuthenticatedApplicationPanel();
    };

    if (auth.currentUser) proceedMpin(auth.currentUser);
    else {
        const unsub = onAuthStateChanged(auth, (fbUser) => {
            unsub();
            proceedMpin(fbUser);
        });
    }
};

window.executeRiderSessionTermination = function(isForcedSilent = false) {
    Object.keys(S.unsubs).forEach(k => {
        const entry = S.unsubs[k];
        if (typeof entry === "function") {
            try { entry(); } catch (e) {}
            S.unsubs[k] = null;
        } else if (Array.isArray(entry)) {
            entry.forEach((fn) => {
                if (typeof fn === "function") {
                    try { fn(); } catch (e) {}
                }
            });
            S.unsubs[k] = [];
        }
    });
    if (S.qrPollTimer) { clearInterval(S.qrPollTimer); S.qrPollTimer = null; }
    stopAndCleanupCameraEngineOnly();

    S.riderId = "";
    S.isLoggedIn = false;
    S.profile = {};
    S.ordersByDeliveryId = {};
    S.ordersByRiderId = {};
    S.ordersCache = {};
    S.localPendingWithdrawals = {};
    S.isCashHandoverSubmitting = false;
    S.isPayoutSubmitting = false;
    S.isDutyToggling = false;

    localStorage.removeItem("bazaarRiderSessionId");
    localStorage.removeItem("bazaarRiderLastVerifyTime");
    signOut(auth).catch(() => {});

    ["authGatewayPhone", "authGatewayPassword", "setupMpinInput", "loginMpinInput"].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = "";
    });

    document.getElementById("riderCorePanelApp")?.classList.add("hidden");
    const gate = document.getElementById("authGatekeeperOverlay");
    if (gate) gate.className = "fixed inset-0 bg-[#090D16] z-50 flex items-center justify-center p-4";

    window.applyRiderLanguageToUI("en");
    switchToStandardLogin();
    if (!isForcedSilent) {
        alert("🔒 আপনার শিফট সেশন নিরাপদে বন্ধ করা হয়েছে।");
    }
};

function evaluatePersistedSecuritySessionState() {
    S.isLoggedIn = false;
    window.applyRiderLanguageToUI("en");

    const persistedId = localStorage.getItem("bazaarRiderSessionId");
    const savedMpin = localStorage.getItem("bazaarRiderMpinCode");
    const mpinTs = localStorage.getItem("bazaarRiderMpinTimestamp");
    const lastVerifyTs = localStorage.getItem("bazaarRiderLastVerifyTime");
    const now = Date.now();

    if (!persistedId) {
        switchToStandardLogin();
        return;
    }

    if (mpinTs && (now - parseInt(mpinTs, 10) > 30 * 24 * 60 * 60 * 1000)) {
        localStorage.removeItem("bazaarRiderMpinCode");
        localStorage.removeItem("bazaarRiderMpinTimestamp");
        localStorage.removeItem("bazaarRiderSessionId");
        alert("🔒 আপনার ৩০ দিনের mPIN-এর মেয়াদ শেষ হয়েছে! পাসওয়ার্ড দিয়ে আবার লগইন করুন।");
        switchToStandardLogin();
        return;
    }

    S.riderId = persistedId;
    if (lastVerifyTs && (now - parseInt(lastVerifyTs, 10) > 24 * 60 * 60 * 1000)) {
        if (savedMpin) switchToMpinLogin();
        else switchToStandardLogin();
        return;
    }

    const unsub = onAuthStateChanged(auth, (fbUser) => {
        unsub();
        if (!fbUser) {
            switchToStandardLogin();
            return;
        }
        get(ref(db, `riders/${S.riderId}`)).then((snap) => {
            if (snap.exists()) {
                S.profile = snap.val() || {};
                mountAuthenticatedApplicationPanel();
            } else {
                switchToStandardLogin();
            }
        }).catch(() => switchToStandardLogin());
    });
}

// =========================================================================
// 6. HARDWARE BACK BUTTON (POPSTATE) MODAL & SCREEN STACK
// =========================================================================
window.addEventListener("popstate", (event) => {
    const modals = [
        "dynamicUpiQrModalOverlay",
        "barcodeScannerModalOverlay",
        "scannedOrderDetailsModalOverlay",
        "otpValidationOverlay",
        "failedDeliveryReasonOverlay"
    ];
    for (const id of modals) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains("hidden")) {
            if (id === "dynamicUpiQrModalOverlay") window.closeDynamicUpiQrModal();
            else if (id === "barcodeScannerModalOverlay") window.closeBarcodeScannerModal();
            else if (id === "scannedOrderDetailsModalOverlay") window.closeScannedOrderCardModal();
            else el.classList.add("hidden");
            return;
        }
    }

    if (S.riderId && S.currentScreen !== "tasks") {
        if (S.currentScreen === "withdrawHistory") {
            window.switchRiderPanelScreen("wallet", null, true);
        } else {
            window.switchRiderPanelScreen("tasks", null, true);
        }
    }
});

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", evaluatePersistedSecuritySessionState);
} else {
    evaluatePersistedSecuritySessionState();
}
