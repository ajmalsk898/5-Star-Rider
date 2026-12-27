import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import {
    getDatabase, ref, onValue, update, push, set, get,
    query, orderByChild, equalTo
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-database.js";
import {
    getAuth, signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";
import { getMessaging, getToken } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging.js";

// =========================================================================
// 1. FIREBASE SINGLETON & SHARED CONSTANTS
// =========================================================================
export const firebaseConfig = {
    apiKey: "AIzaSyAtnQgcpMVySqEQcdZOu5guqFUYqkAb3H8",
    authDomain: "bazaar-d7325.firebaseapp.com",
    databaseURL: "https://bazaar-d7325-default-rtdb.firebaseio.com",
    projectId: "bazaar-d7325",
    storageBucket: "bazaar-d7325.firebasestorage.app",
    messagingSenderId: "995589376727",
    appId: "1:995589376727:web:343b1d4bfdf7b436817e92"
};

export const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);
export let messaging = null;
try { messaging = getMessaging(app); } catch (e) { messaging = null; }

export const FCM_VAPID_KEY = "BE98RoM6sNBq8z8ytY2e_7m5vC-Y6wwSvQ5N9aZUdrnLO1VOAF3ayW_3B7wCw-MpzQw_EkXjtY6xWLDReMflKa0";
export const RIDER_API_URL = "https://bazaar-studio.vercel.app/api/sendRiderPush";
export const PHONEPE_API_PRIMARY = "https://5starbazaar.in";
export const PHONEPE_API_BACKUP = "https://fashion-bazaar-two.vercel.app";

export {
    ref, onValue, update, push, set, get,
    query, orderByChild, equalTo,
    signInWithEmailAndPassword, signOut, onAuthStateChanged,
    getToken
};

// =========================================================================
// 2. SHARED REACTIVE RIDER STATE
// =========================================================================
export const S = {
    riderId: "",
    profile: {},
    ordersByDeliveryId: {},
    ordersByRiderId: {},
    ordersCache: {},
    publicSellersCache: {},
    localPendingWithdrawals: {},
    netEarnedBalance: 0,
    currentScreen: "tasks",
    isOnDuty: true,
    isLoggedIn: false,
    lang: "en",
    processingOrderKey: "",
    activeQrOrderKey: "",
    activeQrOrderId: "",
    activeQrMerchantOrderId: "",
    activeQrAmount: 0,
    activeQrPaymentUrl: "",
    activeQrPhone: "",
    activeQrVerified: false,
    qrSessionToken: 0,
    previousTaskCount: 0,
    scannerMode: "PICKUP",
    html5QrInstance: null,
    appControlCache: {
        maintenanceMode: false,
        maintenanceMessage: "We are upgrading 5 Star Bazaar servers. Please check back shortly."
    },
    unsubs: {
        riderProfile: null,
        ordersDelivery: null,
        ordersRider: null,
        publicSellers: null,
        qrOrder: null,
        qrPayment: null,
        qrPaymentAttempt: null
    },
    qrPollTimer: null
};
window.__riderState = S;

// =========================================================================
// 3. 3-LANGUAGE i18n ENGINE (ENGLISH / বাংলা / हिंदी)
// =========================================================================
export const RIDER_I18N = {
    en: {
        auth_title: "Rider Verification Portal",
        auth_desc: "Login with your registered Mobile Number or Rider ID & password",
        lbl_phone_id: "Mobile Number / Rider ID",
        ph_phone_id: "Enter Registered Phone or Rider ID",
        lbl_password: "Access Password",
        lbl_setup_mpin: "Set 4-Digit Quick mPIN",
        lbl_enter_mpin: "Enter Quick Access mPIN",
        btn_login_pass_instead: "Login with Password Instead",
        btn_verify_mount: "Verify & Mount Panel",
        btn_save_mpin: "Save mPIN & Mount",
        btn_unlock_session: "Unlock App Session",
        duty_on: "ON DUTY (Active)",
        duty_off: "OFF DUTY (Paused)",
        perf_board_title: "Today's Performance Board",
        daily_target_lbl: "Daily Target Progress",
        stat_assigned: "Assigned",
        stat_in_transit: "In Transit",
        stat_successful: "Successful",
        hdr_task_queue: "Assigned Task Queue",
        btn_scan_pickup: "Scan Pickup",
        btn_scan_delivery: "Scan Delivery",
        hdr_active_jobs: "Active Shipments In Transit",
        hdr_sellers_load: "Store Inventory Load Charts",
        hdr_wallet: "Secure Finance Wallet",
        lbl_net_earnings: "Rider Net Earnings",
        lbl_cod_hand: "Cash Collected (COD)",
        btn_admin_handover: "Admin Handover",
        lbl_payout_router: "Local Payout Router",
        btn_dispatch_payout: "Dispatch Settlement Req",
        btn_withdraw_ledger: "Withdrawal History Logs Ledger",
        hdr_profile: "Agent Profile Console",
        lbl_contact: "Contact",
        lbl_vehicle: "Vehicle",
        lbl_address: "Base Address",
        push_title: "Background Job Push Alerts",
        push_sub: "Get instant New & Tatkal delivery alerts even when phone is locked",
        btn_enable_push: "Enable Alerts",
        push_active: "ACTIVE",
        push_off: "OFF",
        lbl_language_card: "App Language / ভাষা পরিবর্তন",
        btn_logout: "Log Out Shift",
        hdr_history: "Lifetime History Ledger",
        hdr_payout_history: "Payout & Handover History Logs",
        btn_back_hub: "Back to Hub",
        btn_back_wallet: "Back to Wallet",
        nav_tasks: "Task List",
        nav_active: "Active Job",
        nav_sellers: "Sellers",
        nav_wallet: "Wallet",
        nav_profile: "Profile",
        btn_accept_job: "Accept Job",
        btn_pass_drop: "Pass / Drop",
        btn_call: "Call",
        btn_chat: "Chat",
        btn_map: "Map",
        btn_failed: "Failed",
        btn_phonepe_qr: "PhonePe QR",
        btn_deliver_otp: "Deliver OTP",
        btn_pickup_otp: "Pickup OTP",
        qr_modal_title: "PhonePe Verified On-Spot Pay",
        qr_scan_hint: "Customer scans QR or taps WhatsApp link to pay via PhonePe / UPI",
        qr_waiting_webhook: "Waiting for PhonePe Webhook Verification...",
        qr_recheck_btn: "Check PhonePe Status",
        qr_share_wa: "Share Link",
        qr_close: "Close",
        qr_success_title: "PAYMENT SUCCESSFUL!",
        qr_success_sub: "Verified directly by PhonePe Webhook / Gateway",
        qr_proceed_otp: "Proceed to Deliver OTP",
        otp_title: "Secure Handover Verification",
        otp_sub: "Enter Customer's 4-Digit Security OTP",
        btn_cancel: "Cancel",
        btn_verify_dispatch: "Verify & Complete",
        fail_title: "Delivery Failure Breakup",
        fail_sub: "Select the exact reason for delivery failure",
        btn_submit_issue: "Submit Issue",
        maint_title: "Server Maintenance",
        maint_retry: "Retry Connection",
        empty_tasks: "No new assigned tasks right now.",
        empty_active: "No active deliveries in transit.",
        empty_sellers: "No active store pickup loads.",
        empty_history: "No delivery history found yet.",
        empty_withdraw: "No withdrawal or handover records found."
    },
    bn: {
        auth_title: "রাইডার ভেরিফিকেশন পোর্টাল",
        auth_desc: "আপনার রেজিস্টার্ড মোবাইল নম্বর বা রাইডার আইডি ও পাসওয়ার্ড দিয়ে লগইন করুন",
        lbl_phone_id: "মোবাইল নম্বর / রাইডার আইডি",
        ph_phone_id: "মোবাইল নম্বর বা রাইডার আইডি লিখুন",
        lbl_password: "পাসওয়ার্ড",
        lbl_setup_mpin: "৪-ডিজিট mPIN সেট করুন",
        lbl_enter_mpin: "৪-ডিজিট mPIN দিন",
        btn_login_pass_instead: "পাসওয়ার্ড দিয়ে লগইন করুন",
        btn_verify_mount: "লগইন করুন",
        btn_save_mpin: "mPIN সেভ করুন",
        btn_unlock_session: "অ্যাপ আনলক করুন",
        duty_on: "অন ডিউটি (চালু)",
        duty_off: "অফ ডিউটি (বন্ধ)",
        perf_board_title: "আজকের পারফরম্যান্স বোর্ড",
        daily_target_lbl: "দৈনিক টার্গেট প্রগ্রেস",
        stat_assigned: "অ্যাসাইনড",
        stat_in_transit: "রানিং",
        stat_successful: "সফল",
        hdr_task_queue: "অ্যাসাইন করা টাস্ক তালিকা",
        btn_scan_pickup: "পিকআপ স্ক্যান",
        btn_scan_delivery: "ডেলিভারি স্ক্যান",
        hdr_active_jobs: "রানিং ডেলিভারি ও পিকআপ",
        hdr_sellers_load: "সেলার স্টোর পিকআপ তালিকা",
        hdr_wallet: "রাইডার ফিন্যান্স ওয়ালেট",
        lbl_net_earnings: "রাইডার নিট ইনকাম",
        lbl_cod_hand: "হাতে থাকা ক্যাশ (COD)",
        btn_admin_handover: "অ্যাডমিন হ্যান্ডওভার",
        lbl_payout_router: "টাকা তোলার আবেদন (Payout)",
        btn_dispatch_payout: "উইথড্র রিকোয়েস্ট পাঠান",
        btn_withdraw_ledger: "উইথড্র ও হ্যান্ডওভার হিস্ট্রি",
        hdr_profile: "রাইডার প্রোফাইল কনসোল",
        lbl_contact: "ফোন",
        lbl_vehicle: "গাড়ি",
        lbl_address: "ঠিকানা",
        push_title: "ব্যাকগ্রাউন্ড জব পুশ অ্যালার্ট (FCM)",
        push_sub: "ফোন বন্ধ থাকলেও নতুন ও তৎকাল ডেলিভারি অ্যালার্ট সাথে সাথে পান",
        btn_enable_push: "চালু করুন",
        push_active: "চালু আছে",
        push_off: "বন্ধ",
        lbl_language_card: "অ্যাপের ভাষা পরিবর্তন (Language)",
        btn_logout: "শিফট লগআউট করুন",
        hdr_history: "সকল ডেলিভারি হিস্ট্রি",
        hdr_payout_history: "পেআউট ও ক্যাশ হ্যান্ডওভার হিস্ট্রি",
        btn_back_hub: "টাস্কে ফিরুন",
        btn_back_wallet: "ওয়ালেটে ফিরুন",
        nav_tasks: "টাস্ক লিস্ট",
        nav_active: "রানিং জব",
        nav_sellers: "সেলারস",
        nav_wallet: "ওয়ালেট",
        nav_profile: "প্রোফাইল",
        btn_accept_job: "জব অ্যাকসেপ্ট",
        btn_pass_drop: "পাস / ড্রপ",
        btn_call: "কল",
        btn_chat: "চ্যাট",
        btn_map: "ম্যাপ",
        btn_failed: "ফেইল্ড",
        btn_phonepe_qr: "PhonePe QR",
        btn_deliver_otp: "ডেলিভারি OTP",
        btn_pickup_otp: "পিকআপ OTP",
        qr_modal_title: "PhonePe ভেরিফায়েড অন-স্পট পে",
        qr_scan_hint: "কাস্টমার QR স্ক্যান করে বা WhatsApp লিংকে পেমেন্ট করলে অটো ভেরিফাই হবে",
        qr_waiting_webhook: "PhonePe ওয়েবহুক ভেরিফিকেশনের জন্য অপেক্ষা করা হচ্ছে...",
        qr_recheck_btn: "PhonePe স্ট্যাটাস চেক",
        qr_share_wa: "লিংক শেয়ার",
        qr_close: "বন্ধ করুন",
        qr_success_title: "পেমেন্ট সফল হয়েছে!",
        qr_success_sub: "PhonePe ওয়েবহুক / সার্ভার থেকে শতভাগ ভেরিফায়েড",
        qr_proceed_otp: "ডেলিভারি OTP দিন",
        otp_title: "সিকিউর হ্যান্ডওভার ভেরিফিকেশন",
        otp_sub: "কাস্টমারের ৪-ডিজিটের সিকিউরিটি OTP দিন",
        btn_cancel: "বাতিল",
        btn_verify_dispatch: "ভেরিফাই ও সম্পন্ন করুন",
        fail_title: "ডেলিভারি ব্যর্থ হওয়ার কারণ",
        fail_sub: "সঠিক কারণ নির্বাচন করুন",
        btn_submit_issue: "সাবমিট করুন",
        maint_title: "সার্ভার মেইনটেন্যান্স চলছে",
        maint_retry: "আবার চেষ্টা করুন",
        empty_tasks: "নতুন কোনো অ্যাসাইন করা টাস্ক নেই।",
        empty_active: "কোনো রানিং ডেলিভারি অর্ডার নেই।",
        empty_sellers: "কোনো সেলারের পিকআপ লোড নেই।",
        empty_history: "এখনো কোনো ডেলিভারি হিস্ট্রি পাওয়া যায়নি।",
        empty_withdraw: "কোনো উইথড্রয়াল বা হ্যান্ডওভার রেকর্ড পাওয়া যায়নি।"
    },
    hi: {
        auth_title: "राइडर वेरिफिकेशन पोर्टल",
        auth_desc: "अपने रजिस्टर्ड मोबाइल नंबर या राइडर आईडी और पासवर्ड से लॉगिन करें",
        lbl_phone_id: "मोबाइल नंबर / राइडर आईडी",
        ph_phone_id: "मोबाइल नंबर या राइडर आईडी लिखें",
        lbl_password: "पासवर्ड",
        lbl_setup_mpin: "4-डिजिट mPIN सेट करें",
        lbl_enter_mpin: "4-डिजिट mPIN दर्ज करें",
        btn_login_pass_instead: "पासवर्ड से लॉगिन करें",
        btn_verify_mount: "लॉगिन करें",
        btn_save_mpin: "mPIN सेव करें",
        btn_unlock_session: "ऐप अनलॉक करें",
        duty_on: "ऑन ड्यूटी (सक्रिय)",
        duty_off: "ऑफ ड्यूटी (बंद)",
        perf_board_title: "आज का परफॉर्मेंस बोर्ड",
        daily_target_lbl: "दैनिक टारगेट प्रोग्रेस",
        stat_assigned: "असाइन",
        stat_in_transit: "रनिंग",
        stat_successful: "सफल",
        hdr_task_queue: "असाइन टास्क सूची",
        btn_scan_pickup: "पिकअप स्कैन",
        btn_scan_delivery: "डिलीवरी स्कैन",
        hdr_active_jobs: "रनिंग डिलीवरी और पिकअप",
        hdr_sellers_load: "सेलर स्टोर पिकअप सूची",
        hdr_wallet: "राइडर फाइनेंस वॉलेट",
        lbl_net_earnings: "राइडर नेट कमाई",
        lbl_cod_hand: "कैश कलेक्शन (COD)",
        btn_admin_handover: "एडमिन हैंडओवर",
        lbl_payout_router: "पेआउट निकासी अनुरोध",
        btn_dispatch_payout: "विड्रॉल रिक्वेस्ट भेजें",
        btn_withdraw_ledger: "विड्रॉल और हैंडओवर हिस्ट्री",
        hdr_profile: "राइडर प्रोफ़ाइल कंसोल",
        lbl_contact: "फोन",
        lbl_vehicle: "वाहन",
        lbl_address: "पता",
        push_title: "बैकग्राउंड जॉब पुश अलर्ट (FCM)",
        push_sub: "फोन बंद होने पर भी नए और तत्काल ऑर्डर का तुरंत अलर्ट पाएं",
        btn_enable_push: "अलर्ट चालू करें",
        push_active: "चालू है",
        push_off: "बंद",
        lbl_language_card: "ऐप भाषा बदलें (Language)",
        btn_logout: "शिफ्ट लॉगआउट करें",
        hdr_history: "सभी डिलीवरी हिस्ट्री",
        hdr_payout_history: "पेआउट और कैश हैंडओवर हिस्ट्री",
        btn_back_hub: "टास्क पर लौटें",
        btn_back_wallet: "वॉलेट पर लौटें",
        nav_tasks: "टास्क लिस्ट",
        nav_active: "रनिंग जॉब",
        nav_sellers: "सेलर्स",
        nav_wallet: "वॉलेट",
        nav_profile: "प्रोफ़ाइल",
        btn_accept_job: "जॉब एक्सेप्ट",
        btn_pass_drop: "पास / ड्रॉप",
        btn_call: "कॉल",
        btn_chat: "चैट",
        btn_map: "मैप",
        btn_failed: "फेल्ड",
        btn_phonepe_qr: "PhonePe QR",
        btn_deliver_otp: "डिलीवरी OTP",
        btn_pickup_otp: "पिकअप OTP",
        qr_modal_title: "PhonePe वेरिफाइड ऑन-स्पॉट पे",
        qr_scan_hint: "ग्राहक QR स्कैन करके या WhatsApp लिंक से भुगतान करेगा, ऑटो वेरिफाई होगा",
        qr_waiting_webhook: "PhonePe वेबहुक वेरिफिकेशन की प्रतीक्षा है...",
        qr_recheck_btn: "PhonePe स्टेटस जांचें",
        qr_share_wa: "लिंक शेयर",
        qr_close: "बंद करें",
        qr_success_title: "भुगतान सफल हुआ!",
        qr_success_sub: "PhonePe वेबहुक / सर्वर द्वारा सत्यापित",
        qr_proceed_otp: "डिलीवरी OTP दर्ज करें",
        otp_title: "सिक्योर हैंडओवर वेरिफिकेशन",
        otp_sub: "ग्राहक का 4-अंकों का सिक्योरिटी OTP दर्ज करें",
        btn_cancel: "रद्द करें",
        btn_verify_dispatch: "वेरिफाई और पूर्ण करें",
        fail_title: "डिलीवरी विफल होने का कारण",
        fail_sub: "सही कारण चुनें",
        btn_submit_issue: "सबमिट करें",
        maint_title: "सर्वर मेंटेनेंस चल रहा है",
        maint_retry: "पुनः प्रयास करें",
        empty_tasks: "अभी कोई नया असाइन टास्क नहीं है।",
        empty_active: "कोई रनिंग डिलीवरी नहीं है।",
        empty_sellers: "कोई सेलर पिकअप लोड नहीं है।",
        empty_history: "अभी तक कोई डिलीवरी रिकॉर्ड नहीं है।",
        empty_withdraw: "कोई विड्रॉल या हैंडओवर रिकॉर्ड नहीं मिला।"
    }
};

export function getRiderLang() {
    if (!S.isLoggedIn) return "en";
    const l = String(S.lang || "en").toLowerCase().trim();
    return (l === "bn" || l === "hi") ? l : "en";
}

export function t(key) {
    const l = getRiderLang();
    const pack = RIDER_I18N[l] || RIDER_I18N.en;
    return pack[key] !== undefined ? pack[key] : (RIDER_I18N.en[key] !== undefined ? RIDER_I18N.en[key] : key);
}
window.t = t;

window.applyRiderLanguageToUI = function(requestedLang) {
    const lang = S.isLoggedIn
        ? ((requestedLang === "bn" || requestedLang === "hi") ? requestedLang : "en")
        : "en";
    S.lang = lang;

    const activeCls = "flex-1 py-2 rounded-lg text-xs font-black border border-purple-500/60 bg-purple-500/20 text-purple-300 cursor-pointer text-center transition";
    const inactiveCls = "flex-1 py-2 rounded-lg text-xs font-bold border border-slate-700 bg-slate-900 text-slate-300 hover:text-white cursor-pointer text-center transition";
    const bEn = document.getElementById("btnRiderLangEn");
    const bBn = document.getElementById("btnRiderLangBn");
    const bHi = document.getElementById("btnRiderLangHi");
    if (bEn) bEn.className = lang === "en" ? activeCls : inactiveCls;
    if (bBn) bBn.className = lang === "bn" ? activeCls : inactiveCls;
    if (bHi) bHi.className = lang === "hi" ? activeCls : inactiveCls;

    document.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.getAttribute("data-i18n");
        if (key) el.innerText = t(key);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
        const key = el.getAttribute("data-i18n-placeholder");
        if (key) el.setAttribute("placeholder", t(key));
    });

    if (typeof window.syncRiderDutyButtonUI === "function") window.syncRiderDutyButtonUI();
    if (typeof window.processAndRenderRiderEngine === "function" && S.isLoggedIn) {
        window.processAndRenderRiderEngine();
    }
};

window.changeRiderLanguage = function(langCode) {
    if (!S.isLoggedIn || !S.riderId) {
        window.applyRiderLanguageToUI("en");
        return;
    }
    const clean = (langCode === "bn" || langCode === "hi") ? langCode : "en";
    S.lang = clean;
    if (S.profile) S.profile.lang = clean;
    try { localStorage.setItem(`bazaar_rider_lang_${S.riderId}`, clean); } catch (e) {}
    window.applyRiderLanguageToUI(clean);
    if (auth.currentUser) {
        update(ref(db, `riders/${S.riderId}`), { lang: clean }).catch(() => {});
    }
};

// =========================================================================
// 4. SHARED HELPERS (TATKAL, PREPAID CHECK, QR PARSER, AUDIO, MAINTENANCE)
// =========================================================================
export function getOrderTatkalMeta(o) {
    if (!o) return { isTatkal: false, isPremium: false, tier: "NORMAL", fee: 0, label: "" };
    const rawTier = String(o.deliveryTier || o.deliverySpeed || o.tatkalType || "NORMAL").toUpperCase().trim();
    const isPremium = rawTier === "PREMIUM_TATKAL" || rawTier === "PREMIUM" || rawTier.includes("PREMIUM");
    const isTatkal = isPremium || rawTier === "TATKAL" || o.isTatkal === true;
    const fee = isTatkal ? Math.max(0, parseFloat(o.tatkalFee || o.expressFee || 0) || 0) : 0;
    const label = isPremium
        ? (o.promisedTimeLabel || "2-3 Hours")
        : (isTatkal ? (o.promisedTimeLabel || "4-5 Hours") : "");
    return { isTatkal, isPremium, tier: isPremium ? "PREMIUM_TATKAL" : (isTatkal ? "TATKAL" : "NORMAL"), fee, label };
}

export function isOrderVerifiedPrepaid(o) {
    if (!o) return false;
    const ps = String(o.paymentStatus || "").toUpperCase().trim();
    if (ps === "SUCCESS" || ps === "PAID" || ps === "COMPLETED" || o.onSpotUpiPaid === true) {
        return true;
    }
    if (ps === "PENDING" || ps === "FAILED" || ps === "COD") {
        return false;
    }
    const pm = String(o.paymentMethod || o.paymentMode || "COD").toUpperCase();
    const hasTxn = Boolean(o.transactionId || o.txnId || o.paymentTxnId || o.transactionNo || o.utrNo);
    return (pm.includes("ONLINE") || pm.includes("UPI") || pm.includes("PREPAID") || pm.includes("PHONEPE")) && hasTxn;
}

export function extractOrderIdFromQrText(rawDecoded) {
    const clean = String(rawDecoded || "").trim().toUpperCase();
    if (!clean) return "";
    // Supports Seller Label format: ORDER:BZR-123456|AMT:669|CLIENT:...
    const orderPrefixMatch = clean.match(/ORDER\s*:\s*([A-Z0-9_-]+)/i);
    if (orderPrefixMatch && orderPrefixMatch[1]) {
        return orderPrefixMatch[1].trim().toUpperCase();
    }
    const bzrMatch = clean.match(/BZR-[A-Z0-9]+/i);
    if (bzrMatch && bzrMatch[0]) {
        return bzrMatch[0].trim().toUpperCase();
    }
    return clean.replace(/^#/, "").split("|")[0].trim();
}

let audioCtx = null;
function getAudioCtx() {
    if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
    }
    return audioCtx;
}

export function playNewTaskAlertSound() {
    try {
        const ctx = getAudioCtx();
        if (!ctx) return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(587.33, ctx.currentTime);
        gain.gain.setValueAtTime(0.12, ctx.currentTime);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.3);
    } catch (e) {}
}

export function playPaymentSuccessChime() {
    try {
        const ctx = getAudioCtx();
        if (!ctx) return;
        const freqs = [523.25, 659.25, 783.99, 1046.5];
        freqs.forEach((f, idx) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = "triangle";
            const start = ctx.currentTime + (idx * 0.09);
            osc.frequency.setValueAtTime(f, start);
            gain.gain.setValueAtTime(0.14, start);
            gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start(start);
            osc.stop(start + 0.3);
        });
    } catch (e) {}
}

export async function refreshRiderAppControlOnDemand() {
    try {
        const snap = await get(ref(db, "settings/app_control"));
        if (snap.exists() && snap.val() && typeof snap.val() === "object") {
            S.appControlCache = { ...S.appControlCache, ...snap.val() };
        } else {
            S.appControlCache.maintenanceMode = false;
        }
        const overlay = document.getElementById("riderMaintenanceOverlay");
        const msgEl = document.getElementById("riderMaintenanceMsg");
        if (overlay) {
            if (S.appControlCache.maintenanceMode === true) {
                if (msgEl) {
                    msgEl.innerText = (S.appControlCache.maintenanceMessage && S.appControlCache.maintenanceMessage.trim())
                        ? S.appControlCache.maintenanceMessage.trim()
                        : "We are upgrading 5 Star Bazaar servers. Please check back shortly.";
                }
                overlay.classList.remove("hidden");
            } else {
                overlay.classList.add("hidden");
            }
        }
    } catch (e) {}
}
window.refreshRiderAppControlOnDemand = refreshRiderAppControlOnDemand;

refreshRiderAppControlOnDemand();
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshRiderAppControlOnDemand();
});
