import {
    db, auth, ref, onValue, update, get,
    query, orderByChild, equalTo,
    S, t, getOrderTatkalMeta, ensureAdminGstinFallbackLoaded,
    saveSellerFastDashboardCache
} from "./core.js";

// =========================================================================
// 1. 7-CATEGORY GST RATE RESOLVER (SYNCED WITH ADMIN & USER APPS)
// =========================================================================
export function resolveSellerItemGstRate(title, category, unitPrice) {
    const titleL = String(title || "").toLowerCase();
    const catL = String(category || "").toLowerCase();
    const p = parseFloat(unitPrice || 0);

    if (catL.includes("toy") || titleL.includes("toy") || titleL.includes("teddy") || titleL.includes("doll")) {
        return (titleL.includes("rc") || titleL.includes("remote") || titleL.includes("battery") || titleL.includes("electronic")) ? 18 : 12;
    }
    if (catL.includes("fashion") || catL.includes("cloth") || titleL.includes("t-shirt") || titleL.includes("shirt") || titleL.includes("pant") || titleL.includes("saree") || titleL.includes("kurti") || titleL.includes("shoe")) {
        return p <= 1000 ? 5 : 12;
    }
    if (catL.includes("mobile") || catL.includes("electronic") || catL.includes("beauty") || catL.includes("cosmetic")) {
        return 18;
    }
    if (catL.includes("food") || catL.includes("grocery")) {
        return 5;
    }
    if (catL.includes("home")) {
        return 12;
    }
    return p <= 1000 ? 5 : 18;
}

function resolveOrderPolicyDays(o) {
    let policyTxt = String(o?.customPolicy || o?.returnPolicy || o?.policy || "").trim();
    if (!policyTxt && o?.items) {
        const arr = Array.isArray(o.items) ? o.items : Object.values(o.items);
        const firstPid = arr[0]?.productId || arr[0]?.id;
        const p = firstPid ? S.productsCache[firstPid] : null;
        if (p) policyTxt = String(p.customPolicy || p.returnPolicy || p.logisticsHub?.[0]?.policy || "").trim();
    }
    if (!policyTxt) return 7;
    if (policyTxt.toLowerCase().includes("no return")) return 0;
    const m = policyTxt.match(/(\d{1,2})\s*(?:days?|দিন)/i);
    if (m) {
        const d = parseInt(m[1], 10);
        if (!isNaN(d) && d >= 0 && d <= 30) return d;
    }
    return 7;
}

// =========================================================================
// 2. ON-DEMAND ORDERS & RIDERS LISTENERS
// =========================================================================
window.ensureSellerRidersLoaded = function() {
    if (S.listenerState.ridersBound) return;
    S.listenerState.ridersBound = true;
    S.unsubs.riders = onValue(ref(db, "riders"), (snapshot) => {
        S.ridersCache = snapshot.val() || {};
        window.localRidersCache = S.ridersCache;
        const ordersView = document.getElementById("ordersView");
        if (ordersView && !ordersView.classList.contains("hidden")) {
            window.processAndCalculateMerchantEngine(true, false);
        }
    });
};

window.ensureSellerOrdersLoaded = function(forceRender = true, onReadyCallback = null) {
    if (forceRender) {
        S.unreadNewOrderAlertCount = 0;
        const badge = document.getElementById("orderNotifyBadge");
        if (badge) badge.classList.add("hidden");
    }

    if (S.listenerState.ordersBound) {
        if (forceRender) window.processAndCalculateMerchantEngine(true, false);
        if (typeof onReadyCallback === "function") onReadyCallback();
        return;
    }

    if (typeof onReadyCallback === "function") {
        S.ordersReadyCallbacks.push(onReadyCallback);
    }
    S.listenerState.ordersBound = true;

    const newBox = document.getElementById("container_newOrders");
    if (forceRender && newBox && Object.keys(S.ordersCache || {}).length === 0) {
        newBox.innerHTML = `<p class="text-xs text-amber-400 text-center py-6 animate-pulse">অর্ডার লোড হচ্ছে...</p>`;
    }

    S.unsubs.orders = onValue(query(ref(db, "orders"), orderByChild("sellerId"), equalTo(S.sellerId)), (snapshot) => {
        S.ordersCache = snapshot.val() || {};
        const ordersView = document.getElementById("ordersView");
        const isOrdersOpen = ordersView && !ordersView.classList.contains("hidden");
        if (isOrdersOpen) {
            S.unreadNewOrderAlertCount = 0;
            const badgeEl = document.getElementById("orderNotifyBadge");
            if (badgeEl) badgeEl.classList.add("hidden");
        }
        window.processAndCalculateMerchantEngine(isOrdersOpen, false);

        if (S.ordersReadyCallbacks.length > 0) {
            const cbs = S.ordersReadyCallbacks.splice(0);
            cbs.forEach(fn => { try { fn(); } catch (e) {} });
        }
    });
};

// =========================================================================
// 3. TAB SWITCHER & LIVE SEARCH
// =========================================================================
window.switchHorizontalOrderTab = function(panelId, btnElement) {
    document.querySelectorAll(".order-panel").forEach(p => p.classList.add("hidden"));
    document.getElementById("tabContent_" + panelId)?.classList.remove("hidden");
    document.querySelectorAll(".order-tab-btn").forEach(b => {
        b.className = "order-tab-btn py-2.5 rounded-lg text-slate-400 hover:text-white cursor-pointer transition-all";
    });
    if (btnElement) {
        btnElement.className = "order-tab-btn py-2.5 rounded-lg text-amber-400 bg-amber-500/10 border border-amber-500/20 cursor-pointer transition-all";
    }
};

window.filterSellerOrdersLive = function() {
    const q = (document.getElementById("orderSearchBox")?.value || "").replace(/\s+/g, "").toLowerCase();
    document.querySelectorAll(".seller-order-card").forEach(card => {
        const hay = (card.getAttribute("data-order-search") || "").replace(/\s+/g, "").toLowerCase();
        const phone = (hay.match(/\d{6,}/g) || []).join("");
        const last4 = phone.slice(-4);
        const last6 = phone.slice(-6);
        const ok = !q || hay.includes(q) || last4.includes(q) || last6.includes(q) || phone.endsWith(q);
        card.style.display = ok ? "" : "none";
    });
};

// =========================================================================
// 4. TOP SELLING & SETTLEMENT MODALS
// =========================================================================
window.renderTopSellingProductsOnDemand = function() {
    const productSalesMap = {};
    Object.values(S.ordersCache || {}).forEach(o => {
        if (!o) return;
        const st = String(o.status || "Pending");
        if (st === "Cancelled" || st === "Failed" || st === "Unsuccessful" || st === "Awaiting Payment") return;

        if (o.items) {
            const itemsArray = Array.isArray(o.items) ? o.items : Object.values(o.items);
            itemsArray.forEach(item => {
                if (item.sellerId === S.sellerId || o.sellerId === S.sellerId || o.sellerID === S.sellerId) {
                    const title = item.title || item.name || item.productTitle || "Product Item";
                    const qty = parseInt(item.qty || item.quantity || 1, 10) || 1;
                    const price = parseFloat(item.price || item.productPrice || 0) || 0;
                    const img = item.image || item.thumb || item.productImage || (item.images && item.images[0]) || "https://placehold.co/100x100/1e293b/ffffff?text=Item";
                    if (!productSalesMap[title]) productSalesMap[title] = { name: title, sales: 0, revenue: 0, img };
                    productSalesMap[title].sales += qty;
                    productSalesMap[title].revenue += (price * qty);
                }
            });
        } else if (o.sellerId === S.sellerId || o.sellerID === S.sellerId) {
            const title = o.productTitle || o.title || "Product Item";
            const qty = parseInt(o.qty || o.quantity || 1, 10) || 1;
            const price = parseFloat(o.price || o.grandTotal || o.totalPrice || 0) || 0;
            const img = o.image || o.productImage || o.thumb || (o.images && o.images[0]) || "https://placehold.co/100x100/1e293b/ffffff?text=Item";
            if (!productSalesMap[title]) productSalesMap[title] = { name: title, sales: 0, revenue: 0, img };
            productSalesMap[title].sales += qty;
            productSalesMap[title].revenue += (price * qty);
        }
    });

    const sortedProducts = Object.values(productSalesMap).sort((a, b) => b.sales - a.sales);
    const topProductsHtml = sortedProducts.map((p, idx) => {
        const rank = idx + 1;
        const rankBadgeColor = rank === 1 ? "bg-amber-500 text-slate-950"
            : (rank === 2 ? "bg-slate-300 text-slate-950"
            : (rank === 3 ? "bg-amber-700 text-white" : "bg-slate-800 text-slate-300 border border-slate-700"));
        return `
            <div class="flex justify-between items-center bg-slate-950 p-3 rounded-xl border border-slate-800 gap-3 shadow-md">
                <div class="flex items-center gap-3 min-w-0 flex-1">
                    <span class="w-7 h-7 rounded-full ${rankBadgeColor} font-mono font-black text-xs flex items-center justify-center shrink-0">#${rank}</span>
                    <img src="${p.img}" loading="lazy" class="w-11 h-11 rounded-lg object-cover bg-slate-900 border border-slate-800 shrink-0" onerror="this.src='https://placehold.co/100x100/1e293b/ffffff?text=Item'">
                    <div class="min-w-0 flex-1 text-left">
                        <p class="text-xs font-bold text-white truncate">${p.name}</p>
                        <p class="text-[10px] text-emerald-400 font-mono font-bold mt-0.5">Total Sales: ₹${p.revenue.toLocaleString("en-IN")}</p>
                    </div>
                </div>
                <span class="bg-amber-500/10 border border-amber-500/30 text-amber-400 font-mono text-xs font-black px-2.5 py-1 rounded-lg shrink-0">${p.sales} Sold</span>
            </div>`;
    }).join("");

    const modalTopBox = document.getElementById("modalTopSellingProductsContainer");
    if (modalTopBox) modalTopBox.innerHTML = topProductsHtml || `<p class="text-xs text-slate-500 text-center py-8">এখনো কোনো প্রোডাক্ট সেল হয়নি।</p>`;
};

window.openFullScreenTopSellingModal = function(e) {
    if (e) e.preventDefault();
    const modal = document.getElementById("fullScreenTopSellingModal");
    const modalTopBox = document.getElementById("modalTopSellingProductsContainer");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "fullScreenTopSellingModal" }, "");
    }
    if (!S.listenerState.ordersBound) {
        if (modalTopBox) modalTopBox.innerHTML = `<p class="text-xs text-amber-400 text-center py-8 animate-pulse">টপ সেলিং ডাটা লোড হচ্ছে...</p>`;
        window.ensureSellerOrdersLoaded(false, () => window.renderTopSellingProductsOnDemand());
    } else {
        window.renderTopSellingProductsOnDemand();
    }
};

window.openFullScreenSettlementModal = function(e) {
    if (e) e.preventDefault();
    const modal = document.getElementById("fullScreenSettlementHistoryModal");
    const modalBox = document.getElementById("modalSettlementHistoryContainer");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "fullScreenSettlementHistoryModal" }, "");
    }
    const renderIntoModal = () => {
        window.processAndCalculateMerchantEngine(false, true);
        const mainDashboardData = document.getElementById("merchantDeliveryHistoryDropdownContainer")?.innerHTML;
        if (modalBox) {
            modalBox.innerHTML = mainDashboardData || `<p class="text-xs text-slate-500 text-center py-8">No settled deliveries or charges recorded.</p>`;
        }
    };
    if (!S.listenerState.ordersBound) {
        if (modalBox) modalBox.innerHTML = `<p class="text-xs text-emerald-400 text-center py-8 animate-pulse">সেটেলমেন্ট হিস্ট্রি লোড হচ্ছে...</p>`;
        window.ensureSellerOrdersLoaded(false, renderIntoModal);
    } else {
        renderIntoModal();
    }
};

// =========================================================================
// 5. MAIN ORDERS & REVENUE ENGINE
//    - Includes Packed step + packedAt display
//    - Anti-Cheating: NO Out For Delivery & NO Delivered/Picked Up in Seller dropdown!
//    - Awaiting Payment lock badge
// =========================================================================
window.processAndCalculateMerchantEngine = function(forceRenderOrders = false, forceRenderSettlement = false) {
    const ordersView = document.getElementById("ordersView");
    const shouldRenderOrdersDOM = forceRenderOrders || (ordersView && !ordersView.classList.contains("hidden"));
    const settlementModal = document.getElementById("fullScreenSettlementHistoryModal");
    const shouldRenderSettlementDOM = forceRenderSettlement || (settlementModal && !settlementModal.classList.contains("hidden"));

    const newBox = document.getElementById("container_newOrders");
    const tatkalBox = document.getElementById("container_tatkalOrders");
    const deliveredBox = document.getElementById("container_deliveredOrders");
    const returnsBox = document.getElementById("container_returnOrders");
    const failedBox = document.getElementById("container_failedOrders");
    const historyDropdown = document.getElementById("merchantDeliveryHistoryDropdownContainer");

    let newOrdersHtml = "";
    let tatkalOrdersHtml = "";
    let tatkalOrdersCount = 0;
    let deliveredOrdersHtml = "";
    let returnOrdersHtml = "";
    let failedOrdersHtml = "";

    let grossSalesAccumulator = 0;
    let totalAdminCutRevenue = 0;
    const settlementHistoryArray = [];
    let todayNetEarningsAccumulator = 0;
    const todayDateString = new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" });

    const sortedOrderKeys = Object.keys(S.ordersCache || {}).sort((a, b) =>
        (S.ordersCache[b].timestamp || 0) - (S.ordersCache[a].timestamp || 0)
    );

    sortedOrderKeys.forEach(key => {
        const o = S.ordersCache[key];
        if (!o) return;
        let belongsToThisMerchant = (o.sellerId === S.sellerId || o.sellerID === S.sellerId);
        let itemsListHtml = "";
        let calculationSum = 0;

        if (o.items) {
            const itemsArray = Array.isArray(o.items) ? o.items : Object.values(o.items);
            itemsArray.forEach(item => {
                if (item.sellerId === S.sellerId || belongsToThisMerchant) {
                    belongsToThisMerchant = true;
                    const pVal = parseFloat(item.price || item.productPrice || 0);
                    const qty = item.qty || item.quantity || 1;
                    calculationSum += (pVal * qty);

                    if (shouldRenderOrdersDOM) {
                        const itemTitle = item.title || item.productTitle || item.name || "Product Item";
                        const imgUrl = item.image || item.thumb || item.productImage || (item.images && item.images[0]) || "https://placehold.co/200x200/1e293b/ffffff?text=Product";
                        const size = item.selectedSize || item.size || "N/A";
                        const color = item.selectedColor || item.color || "N/A";
                        itemsListHtml += `
                            <div class="flex items-start gap-3 bg-slate-950/60 p-2.5 rounded-lg border border-slate-900/60 font-sans mt-1.5 text-left">
                                <img src="${imgUrl}" loading="lazy" class="w-12 h-12 object-cover bg-slate-900 rounded-md border border-slate-800 shrink-0" onerror="this.src='https://placehold.co/200x200/1e293b/ffffff?text=Product'">
                                <div class="flex-1 min-w-0 space-y-0.5">
                                    <p class="text-[11px] text-white font-bold truncate">📦 ${itemTitle}</p>
                                    <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400 font-mono">
                                        <span>Qty: <strong class="text-amber-400">${qty}</strong></span>
                                        <span>Size: <strong class="text-indigo-400">${size}</strong></span>
                                        <span>Color: <strong class="text-pink-400">${color}</strong></span>
                                    </div>
                                </div>
                                <span class="text-[11px] text-amber-400 font-mono font-bold shrink-0">₹${pVal * qty}</span>
                            </div>`;
                    }
                }
            });
        }

        if (belongsToThisMerchant && !o.items) {
            const singlePrice = parseFloat(o.price || o.grandTotal || o.totalPrice || 0);
            const qty = o.qty || o.quantity || 1;
            calculationSum = singlePrice * qty;

            if (shouldRenderOrdersDOM) {
                const singleTitle = o.productTitle || o.title || "Product Item";
                const imgUrl = o.image || o.productImage || o.thumb || (o.images && o.images[0]) || "https://placehold.co/200x200/1e293b/ffffff?text=Product";
                const size = o.selectedSize || o.size || "N/A";
                const color = o.selectedColor || o.color || "N/A";
                itemsListHtml = `
                    <div class="flex items-start gap-3 bg-slate-950/60 p-2.5 rounded-lg border border-slate-900/60 font-sans mt-1.5 text-left">
                        <img src="${imgUrl}" loading="lazy" class="w-12 h-12 object-cover bg-slate-900 rounded-md border border-slate-800 shrink-0" onerror="this.src='https://placehold.co/200x200/1e293b/ffffff?text=Product'">
                        <div class="flex-1 min-w-0 space-y-0.5">
                            <p class="text-[11px] text-white font-bold truncate">📦 ${singleTitle}</p>
                            <div class="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-slate-400 font-mono">
                                <span>Qty: <strong class="text-amber-500">${qty}</strong></span>
                                <span>Size: <strong class="text-indigo-400">${size}</strong></span>
                                <span>Color: <strong class="text-pink-400">${color}</strong></span>
                            </div>
                        </div>
                        <span class="text-[11px] text-amber-400 font-mono font-bold shrink-0">₹${singlePrice * qty}</span>
                    </div>`;
            }
        }

        if (!belongsToThisMerchant) return;

        const finalGrandTotal = o.grandTotal ? parseFloat(o.grandTotal) : calculationSum;
        const orderStatus = o.status || "Pending";
        const sLower = orderStatus.toLowerCase().trim();
        const sDeliveryFee = S.profile.deliveryFee || 10;

        let returnPickupCharge = 40;
        if (S.profile.logisticRoutes && Array.isArray(S.profile.logisticRoutes)) {
            const orderPincode = o.shippingAddress && o.shippingAddress.pincode ? o.shippingAddress.pincode.trim() : "";
            let matchedRoute = S.profile.logisticRoutes.find(r => r.pincode && r.pincode.trim() === orderPincode);
            if (!matchedRoute) matchedRoute = S.profile.logisticRoutes.find(r => r.pincode && r.pincode.trim().toLowerCase() === "all");
            if (matchedRoute) {
                const pWeight = parseFloat(o.weight || 0.5);
                returnPickupCharge = pWeight <= 3 ? parseFloat(matchedRoute.returnFee_0_3kg || 0) : parseFloat(matchedRoute.returnFee_above_3kg || 0);
            }
        }

        const tatkalMeta = getOrderTatkalMeta(o);
        let baseNetPrice = finalGrandTotal - sDeliveryFee - tatkalMeta.fee;
        if (baseNetPrice < 0) baseNetPrice = 0;

        const orderAdminCut = baseNetPrice * S.dynamicCommissionRate;
        let orderSellerNetPayout = baseNetPrice - orderAdminCut;

        if (orderStatus === "Replacement Delivered") {
            orderSellerNetPayout = Math.max(0, orderSellerNetPayout - sDeliveryFee);
        } else if (orderStatus.includes("Return") || orderStatus === "Picked Up Successfully") {
            orderSellerNetPayout = -(sDeliveryFee + returnPickupCharge);
        } else if (orderStatus === "Replacement Requested" || orderStatus === "Replace Packed" || orderStatus === "Replace Out for Delivery") {
            orderSellerNetPayout = -sDeliveryFee;
        } else if (orderSellerNetPayout < 0) {
            orderSellerNetPayout = 0;
        }

        const currentOrderFormattedDate = o.timestamp
            ? new Date(o.timestamp).toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric" })
            : "N/A";

        if (orderStatus === "Delivered" || orderStatus === "Replacement Delivered") {
            grossSalesAccumulator += finalGrandTotal;
            totalAdminCutRevenue += (orderAdminCut + tatkalMeta.fee);

            // 🔒 Escrow auto-release synced with Admin's BOTH flags + dynamic policy days
            const isAlreadySettled = o.escrowSettled === true || o.escrowSettledToWithdrawable === true;
            const policyDays = resolveOrderPolicyDays(o);
            const fallbackReleaseAt = (o.deliveredAt || o.lastUpdated || o.timestamp || Date.now()) + (policyDays * 24 * 60 * 60 * 1000);
            const targetReleaseAt = o.escrowReleaseAt ? Number(o.escrowReleaseAt) : fallbackReleaseAt;

            if (!isAlreadySettled && Number(o.escrowHeldAmount || 0) > 0 && Date.now() >= targetReleaseAt) {
                window.releaseMaturedEscrowOrder(key, o);
            }

            if (currentOrderFormattedDate === todayDateString) {
                todayNetEarningsAccumulator += orderSellerNetPayout;
            }

            if (shouldRenderSettlementDOM) {
                const textLabel = orderStatus === "Replacement Delivered" ? "Replacement Delivered" : "Delivered";
                const feeText = orderStatus === "Replacement Delivered"
                    ? `1st+2nd Fee: -₹${(sDeliveryFee * 2).toFixed(0)}`
                    : `Fee: -₹${sDeliveryFee}`;
                settlementHistoryArray.push(`
                    <div class="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1 my-1.5 text-left shadow">
                        <div class="flex justify-between items-center text-[11px] font-mono">
                            <span class="text-emerald-400 font-bold">📦 Order ID: ${o.orderId || key.substring(0, 8)}</span>
                            <span class="text-emerald-400 font-black text-xs">+₹${orderSellerNetPayout.toFixed(2)} (${textLabel})</span>
                        </div>
                        <div class="flex justify-between text-[9px] text-slate-400 font-mono pt-1 border-t border-slate-900">
                            <span>Gross Total: ₹${finalGrandTotal.toFixed(2)}</span>
                            <span>(${feeText}${tatkalMeta.fee > 0 ? " | Tatkal: -₹" + tatkalMeta.fee : ""} | Comm: -₹${orderAdminCut.toFixed(2)})</span>
                        </div>
                    </div>`);
            }
        } else if (orderStatus.includes("Return") || orderStatus === "Picked Up Successfully") {
            if (currentOrderFormattedDate === todayDateString) todayNetEarningsAccumulator += orderSellerNetPayout;
            if (shouldRenderSettlementDOM) {
                settlementHistoryArray.push(`
                    <div class="bg-rose-950/30 p-3 rounded-xl border border-rose-900/50 space-y-1 my-1.5 text-left shadow">
                        <div class="flex justify-between items-center text-[11px] font-mono">
                            <span class="text-rose-400 font-bold">❌ Order ID: ${o.orderId || key.substring(0, 8)}</span>
                            <span class="text-rose-400 font-black text-xs">-₹${(sDeliveryFee + returnPickupCharge).toFixed(2)}</span>
                        </div>
                        <div class="flex justify-between text-[9px] text-rose-300 font-mono pt-1 border-t border-rose-900/30">
                            <span>1st Delivery Charge: -₹${sDeliveryFee}</span>
                            <span>Return Pickup Charge: -₹${returnPickupCharge}</span>
                        </div>
                    </div>`);
            }
        } else if (orderStatus === "Replacement Requested" || orderStatus === "Replace Packed") {
            if (currentOrderFormattedDate === todayDateString) todayNetEarningsAccumulator += orderSellerNetPayout;
            if (shouldRenderSettlementDOM) {
                settlementHistoryArray.push(`
                    <div class="bg-purple-950/30 p-3 rounded-xl border border-purple-900/50 space-y-1 my-1.5 text-left shadow">
                        <div class="flex justify-between items-center text-[11px] font-mono">
                            <span class="text-purple-400 font-bold">⚠️ Order ID: ${o.orderId || key.substring(0, 8)}</span>
                            <span class="text-purple-400 font-black text-xs">-₹${sDeliveryFee.toFixed(2)} (Replace Fee)</span>
                        </div>
                        <p class="text-[9px] text-purple-300 font-sans">প্রোডাক্ট রিপ্লেসমেন্ট-এর জন্য অতিরিক্ত লজিস্টিকস ডেলিভারি চার্জ কাটা হয়েছে।</p>
                    </div>`);
            }
        }

        if (!shouldRenderOrdersDOM) return;

        let statusStyle = "bg-amber-500/10 text-amber-400 border border-amber-500/20";
        if (orderStatus === "Awaiting Payment") statusStyle = "bg-orange-500/20 text-orange-300 border border-orange-500/40";
        if (orderStatus === "Packed" || orderStatus === "Shipped" || orderStatus === "Replace Packed") statusStyle = "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30";
        if (orderStatus === "Delivered" || orderStatus === "Replacement Delivered" || orderStatus === "Picked Up Successfully") statusStyle = "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20";
        if (sLower.includes("out for delivery") || sLower.includes("out for pickup")) statusStyle = "bg-sky-500/15 text-sky-300 border border-sky-500/30";
        if (orderStatus === "Unsuccessful" || orderStatus === "Failed" || orderStatus === "Cancelled") statusStyle = "bg-rose-600/20 text-red-400 font-bold border border-red-500/30";

        let penaltyDisplayHtml = "";
        if (orderStatus.includes("Replacement") || orderStatus.includes("Replace")) {
            penaltyDisplayHtml = `<div class="bg-purple-950/40 border border-purple-900/40 p-2 rounded text-[10px] font-mono text-purple-400 mt-1 text-left">⚠️ Replacement Action: Logistics Fee Deducted: <strong class="text-white">-₹${sDeliveryFee.toFixed(2)}</strong></div>`;
        } else if (orderStatus.includes("Return") || orderStatus === "Picked Up Successfully") {
            penaltyDisplayHtml = `<div class="bg-rose-950/40 border border-rose-900/40 p-2 rounded text-[10px] font-mono text-rose-400 mt-1 text-left">❌ Return Penalty Pickup Fee: <strong class="text-white">-₹${returnPickupCharge.toFixed(2)}</strong></div>`;
        }

        const formattedDateTime = o.timestamp
            ? new Date(o.timestamp).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) + " | " + new Date(o.timestamp).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
            : "N/A";

        const packedBadgeHtml = o.packedAt
            ? `<div class="text-[9px] text-indigo-300 font-mono bg-indigo-950/50 border border-indigo-500/30 px-2 py-0.5 rounded w-fit">📦 Packed: ${new Date(o.packedAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</div>`
            : "";

        const paymentMethod = o.paymentMethod || o.paymentMode || "COD";
        const isPrepaid = paymentMethod.toUpperCase().includes("ONLINE") || paymentMethod.toUpperCase().includes("UPI") || paymentMethod.toUpperCase().includes("PREPAID");
        const paymentBadgeHtml = isPrepaid
            ? `<span class="bg-sky-500/10 text-sky-400 border border-sky-500/20 text-[9px] px-1.5 py-0.5 rounded font-bold font-mono"><i class="fa-solid fa-credit-card mr-1 text-[8px]"></i>ONLINE PREPAID</span>`
            : `<span class="bg-amber-500/10 text-amber-400 border border-amber-500/20 text-[9px] px-1.5 py-0.5 rounded font-bold font-mono"><i class="fa-solid fa-money-bill-1 mr-1 text-[8px]"></i>CASH ON DELIVERY</span>`;

        const landmarkText = (o.shippingAddress && typeof o.shippingAddress === "object" && o.shippingAddress.landmark)
            ? ` [Landmark: ${o.shippingAddress.landmark}]`
            : "";

        let courierDropdownOptions = `<option value="">Choose Rider Agent...</option>`;
        Object.keys(S.ridersCache || {}).forEach(riderKey => {
            const rObj = S.ridersCache[riderKey];
            if (rObj) {
                const isSelected = (o.deliveryId === riderKey || o.riderId === riderKey) ? "selected" : "";
                courierDropdownOptions += `<option value="${riderKey}" ${isSelected}>${rObj.name || riderKey} (${riderKey})</option>`;
            }
        });

        // 🔒 ANTI-CHEATING STATUS CONTROL:
        //    - NO "Out For Delivery", NO "Delivered", NO "Replacement Delivered", NO "Picked Up Successfully"
        //    - Seller can ONLY update: Pending -> Packed -> Shipped (or Replace Packed / Return Accepted & Packed)
        const isAwaitingPay = orderStatus === "Awaiting Payment";
        const isWithRider = sLower.includes("out for delivery") || sLower.includes("out for pickup");
        const isFinalLocked = (
            orderStatus === "Delivered" ||
            orderStatus === "Replacement Delivered" ||
            orderStatus === "Picked Up Successfully" ||
            orderStatus === "Returned" ||
            orderStatus === "Cancelled" ||
            orderStatus === "Failed" ||
            orderStatus === "Unsuccessful"
        );

        let statusActionControlHtml = "";
        if (isAwaitingPay) {
            statusActionControlHtml = `
                <div class="bg-orange-950/40 border border-orange-500/40 text-orange-300 p-2.5 rounded-xl text-[10px] font-bold flex items-center gap-2">
                    <i class="fa-solid fa-hourglass-half animate-pulse"></i>
                    <span>${t("lbl_awaiting_pay_lock")}</span>
                </div>`;
        } else if (isWithRider) {
            statusActionControlHtml = `
                <div class="bg-sky-950/40 border border-sky-500/40 text-sky-300 p-2.5 rounded-xl text-[10px] font-bold flex items-center gap-2">
                    <i class="fa-solid fa-motorcycle"></i>
                    <span>${t("lbl_with_rider_lock")}</span>
                </div>`;
        } else if (isFinalLocked) {
            statusActionControlHtml = `
                <div class="bg-emerald-950/30 border border-emerald-500/30 text-emerald-300 p-2.5 rounded-xl text-[10px] font-bold flex items-center gap-2">
                    <i class="fa-solid fa-lock"></i>
                    <span>${t("lbl_final_verified_lock")}</span>
                </div>`;
        } else {
            let statusSelectOptionsHtml = "";
            if (orderStatus.includes("Replacement") || orderStatus.includes("Replace")) {
                statusSelectOptionsHtml = `
                    <option value="Replacement Requested" ${orderStatus === "Replacement Requested" ? "selected" : ""}>⏳ Replacement Requested</option>
                    <option value="Replace Packed" ${orderStatus === "Replace Packed" ? "selected" : ""}>📦 Replace Packed</option>
                    <option value="Unsuccessful">❌ Reject / Cancel</option>`;
            } else if (orderStatus.includes("Return")) {
                statusSelectOptionsHtml = `
                    <option value="Return Requested" ${orderStatus === "Return Requested" ? "selected" : ""}>⏳ Return Requested</option>
                    <option value="Return Accepted & Packed" ${orderStatus === "Return Accepted & Packed" ? "selected" : ""}>📦 Return Accepted & Packed</option>
                    <option value="Unsuccessful">❌ Reject / Cancel</option>`;
            } else {
                statusSelectOptionsHtml = `
                    <option value="Pending" ${orderStatus === "Pending" || orderStatus === "New" ? "selected" : ""}>⏳ Pending</option>
                    <option value="Packed" ${orderStatus === "Packed" ? "selected" : ""}>📦 Packed</option>
                    <option value="Shipped" ${sLower === "shipped" ? "selected" : ""}>🚚 Shipped (Ready for Pickup)</option>
                    <option value="Unsuccessful">❌ Unsuccessful / Cancel</option>`;
            }

            statusActionControlHtml = `
                <div class="flex justify-between items-center bg-slate-900/40 p-1.5 rounded-lg border border-slate-800/60 w-full text-[10px] font-bold text-slate-300">
                    <span>${t("lbl_courier")}</span>
                    <select onchange="executeDirectOrderFieldUpdate('${key}', 'deliveryId', this.value);" class="bg-[#1E293B] border border-slate-700 text-[10px] text-amber-400 font-bold p-1 rounded outline-none max-w-[145px] cursor-pointer">
                        ${courierDropdownOptions}
                    </select>
                </div>
                <div class="flex justify-between items-center bg-slate-900/40 p-1.5 rounded-lg border border-slate-800/60 w-full text-[10px] font-bold text-slate-300">
                    <span>${t("lbl_order_action")}</span>
                    <select onchange="updateOrderStatusWithWalletSettlement('${key}', this.value);" class="bg-[#1E293B] border border-slate-700 text-[10px] text-slate-200 font-bold p-1 rounded outline-none max-w-[145px] cursor-pointer">
                        ${statusSelectOptionsHtml}
                    </select>
                </div>
                <p class="text-[9px] text-slate-500 text-left px-1"><i class="fa-solid fa-shield-halved text-amber-500/70 mr-1"></i> ${t("lbl_seller_only_note")}</p>`;
        }

        let tatkalOrderBannerHtml = "";
        if (tatkalMeta.isTatkal) {
            const deadlineStr = o.promisedDeadlineAt ? new Date(o.promisedDeadlineAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }) : "";
            tatkalOrderBannerHtml = tatkalMeta.isPremium
                ? `<div class="bg-gradient-to-r from-amber-500/20 to-rose-500/20 border border-amber-400/50 px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[10px] font-black text-amber-300"><span class="flex items-center gap-1"><i class="fa-solid fa-bolt text-amber-400 animate-pulse"></i> ⚡ PREMIUM TATKAL (${tatkalMeta.label})</span><span class="font-mono text-white">URGENT${deadlineStr ? " • By " + deadlineStr : ""}</span></div>`
                : `<div class="bg-gradient-to-r from-sky-500/20 to-indigo-500/20 border border-sky-400/50 px-2.5 py-1.5 rounded-lg flex items-center justify-between text-[10px] font-black text-sky-300"><span class="flex items-center gap-1"><i class="fa-solid fa-rocket text-sky-400 animate-pulse"></i> 🚀 TATKAL (${tatkalMeta.label})</span><span class="font-mono text-white">EXPRESS${deadlineStr ? " • By " + deadlineStr : ""}</span></div>`;
        }

        const borderAccent = (orderStatus === "Delivered" || orderStatus === "Replacement Delivered" || orderStatus === "Picked Up Successfully")
            ? "border-l-emerald-500"
            : ((orderStatus === "Packed" || sLower === "shipped" || isWithRider || orderStatus === "Replace Packed")
                ? "border-l-indigo-500"
                : (orderStatus.includes("Return") || orderStatus.includes("Replace") ? "border-l-rose-500" : "border-l-amber-500"));

        const markupCardNode = `
            <div data-order-search="${(o.orderId || key || "").toString().toLowerCase()} ${(o.customerPhone || (o.shippingAddress && o.shippingAddress.phone) || "").toString()}" class="seller-order-card bg-[#111827] border border-slate-800 p-4 rounded-xl space-y-3 shadow-md border-l-4 ${borderAccent}">
                ${tatkalOrderBannerHtml}
                <div class="flex justify-between items-center">
                    <div class="flex items-center gap-1 text-[10px] text-amber-400 font-mono font-bold bg-[#0F172A] px-2 py-1 rounded w-fit border border-slate-800">
                        <i class="fa-regular fa-clock text-[9px]"></i> ${formattedDateTime}
                    </div>
                    ${paymentBadgeHtml}
                </div>
                <div class="flex justify-between items-start border-b border-slate-800/60 pb-2 text-left">
                    <div class="space-y-1">
                        <h4 class="font-black text-xs text-slate-200 font-mono tracking-wide">ID: ${o.orderId || key}</h4>
                        <p class="text-[10px] text-emerald-400 font-bold"><i class="fa-solid fa-user text-[9px] mr-1"></i>${o.customerName || o.shippingAddress?.fullname || "Client Shopper"}</p>
                        ${packedBadgeHtml}
                    </div>
                    <span class="text-[9px] px-2 py-0.5 rounded font-black uppercase ${statusStyle}">${orderStatus}</span>
                </div>
                <div class="space-y-1.5">${itemsListHtml}</div>
                <div class="bg-slate-950/60 p-2.5 rounded-lg border border-slate-900 text-[10px] text-slate-400 font-mono space-y-0.5 text-left">
                    <p><strong class="text-slate-300"><i class="fa-solid fa-location-dot mr-1 text-[9px]"></i> Address:</strong> ${o.shippingAddress && typeof o.shippingAddress === "object" ? `${o.shippingAddress.address_line || ""}, ${o.shippingAddress.city || ""}, ${o.shippingAddress.state || ""} - ${o.shippingAddress.pincode || ""}${landmarkText}` : (o.address || o.deliveryAddress || "N/A")}</p>
                    <p><strong class="text-slate-300"><i class="fa-solid fa-phone mr-1 text-[9px]"></i> Contact:</strong> ${o.shippingAddress && typeof o.shippingAddress === "object" && o.shippingAddress.phone ? o.shippingAddress.phone : (o.customerPhone || "N/A")}</p>
                </div>
                ${penaltyDisplayHtml}
                <div class="flex justify-between items-center pt-1 border-t border-slate-800/60 text-xs">
                    <span class="text-slate-400 font-bold">${(orderStatus === "Delivered" || orderStatus === "Replacement Delivered") ? t("lbl_settled_share") : t("lbl_est_gross")}</span>
                    <span class="font-mono font-black text-emerald-400">₹${(orderStatus === "Delivered" || orderStatus === "Replacement Delivered") ? orderSellerNetPayout.toFixed(2) : finalGrandTotal.toLocaleString("en-IN")}</span>
                </div>
                <div class="space-y-2.5 pt-2 border-t border-slate-800/40">
                    <div class="flex items-center flex-wrap gap-2">
                        ${(orderStatus === "Pending" || orderStatus === "New") ? `<button type="button" onclick="packAndPrintOrder('${key}')" class="bg-indigo-600 hover:bg-indigo-700 text-white border border-indigo-400/40 px-2.5 py-1 rounded-lg text-[10px] font-black transition flex items-center gap-1 cursor-pointer shadow-sm"><i class="fa-solid fa-box-open"></i> ${t("btn_pack_and_print")}</button>` : ""}
                        <button onclick="printOrderShippingLabelInvoice('${key}')" class="bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 border border-amber-500/30 px-2.5 py-1 rounded-lg text-[10px] font-bold transition flex items-center gap-1 cursor-pointer"><i class="fa-solid fa-print"></i> ${t("lbl_print_label")}</button>
                        <button type="button" onclick="sendOrderStatusWhatsApp('${key}')" class="bg-emerald-600/20 hover:bg-emerald-600/30 text-emerald-400 border border-emerald-500/30 px-2.5 py-1 rounded-lg text-[10px] font-bold transition flex items-center gap-1 cursor-pointer"><i class="fa-brands fa-whatsapp"></i> ${t("lbl_whatsapp")}</button>
                    </div>
                    ${statusActionControlHtml}
                </div>
            </div>`;

        // Proper 5-tab bucketing including Packed & Awaiting Payment
        const isActiveNewBucket = (
            orderStatus === "Pending" || orderStatus === "New" || orderStatus === "Awaiting Payment" ||
            orderStatus === "Packed" || sLower === "shipped" || isWithRider ||
            orderStatus === "Replace Packed" || orderStatus === "Return Accepted & Packed"
        );
        if (isActiveNewBucket) {
            if (tatkalMeta.isTatkal) {
                tatkalOrdersCount++;
                tatkalOrdersHtml += markupCardNode;
            } else {
                newOrdersHtml += markupCardNode;
            }
        } else if (orderStatus === "Delivered" || orderStatus === "Replacement Delivered") {
            deliveredOrdersHtml += markupCardNode;
        } else if (orderStatus === "Return Requested" || orderStatus === "Replacement Requested" || orderStatus === "Returned" || orderStatus === "Picked Up Successfully" || orderStatus.includes("Initiated")) {
            returnOrdersHtml += markupCardNode;
        } else {
            failedOrdersHtml += markupCardNode;
        }
    });

    if (shouldRenderOrdersDOM && newBox && deliveredBox && returnsBox && failedBox) {
        newBox.innerHTML = newOrdersHtml || `<p class="text-[10px] text-slate-600 text-center py-4">${t("empty_new_orders")}</p>`;
        if (tatkalBox) tatkalBox.innerHTML = tatkalOrdersHtml || `<p class="text-[10px] text-slate-600 text-center py-4">${t("empty_tatkal_orders")}</p>`;
        const tatkalBadgeEl = document.getElementById("sellerBadgeTatkal");
        if (tatkalBadgeEl) tatkalBadgeEl.innerText = tatkalOrdersCount;
        deliveredBox.innerHTML = deliveredOrdersHtml || `<p class="text-[10px] text-slate-600 text-center py-4">${t("empty_delivered_orders")}</p>`;
        returnsBox.innerHTML = returnOrdersHtml || `<p class="text-[10px] text-slate-600 text-center py-4">${t("empty_return_orders")}</p>`;
        failedBox.innerHTML = failedOrdersHtml || `<p class="text-[10px] text-slate-600 text-center py-4">${t("empty_failed_orders")}</p>`;
    }

    if (shouldRenderSettlementDOM && historyDropdown) {
        historyDropdown.innerHTML = settlementHistoryArray.length > 0
            ? settlementHistoryArray.join("")
            : `<p class="text-[9px] text-slate-600 text-center py-2">No settled deliveries or charges recorded.</p>`;
    }

    const topSellingModal = document.getElementById("fullScreenTopSellingModal");
    if (topSellingModal && !topSellingModal.classList.contains("hidden")) {
        window.renderTopSellingProductsOnDemand();
    }
    const analyticsModal = document.getElementById("fullScreenAnalyticsReportModal");
    if (analyticsModal && !analyticsModal.classList.contains("hidden") && typeof window.renderSellerAnalyticsReport === "function") {
        window.renderSellerAnalyticsReport();
    }
    const escrowListBox = document.getElementById("walletEscrowCountdownBody");
    if (escrowListBox && !escrowListBox.classList.contains("hidden") && typeof window.renderEscrowCountdownList === "function") {
        window.renderEscrowCountdownList();
    }

    const grossEl = document.getElementById("merchantStatGrossSales");
    if (grossEl) grossEl.innerText = "₹" + grossSalesAccumulator.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    if (todayNetEarningsAccumulator < 0) todayNetEarningsAccumulator = 0;
    const revEl2 = document.getElementById("merchantStatRevenue");
    if (revEl2) revEl2.innerText = "₹" + todayNetEarningsAccumulator.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const topAdminShareBadge = document.getElementById("hudMerchantAdminShareDisplay");
    if (topAdminShareBadge) {
        topAdminShareBadge.innerText = `Admin Share: ₹${totalAdminCutRevenue.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    saveSellerFastDashboardCache({
        dailyEarnings: todayNetEarningsAccumulator,
        dailyEarningsDate: todayDateString,
        grossSales: grossSalesAccumulator,
        adminShare: totalAdminCutRevenue
    });
};

// =========================================================================
// 6. ORDER UPDATES, ANTI-CHEATING GUARD & ESCROW RELEASE
// =========================================================================
window.executeDirectOrderFieldUpdate = function(orderId, fieldName, fieldValue) {
    const payload = { [fieldName]: fieldValue, lastUpdated: Date.now() };
    if (fieldName === "deliveryId") payload.riderId = fieldValue;
    update(ref(db, "orders/" + orderId), payload).then(() => {
        if ((fieldName === "deliveryId" || fieldName === "riderId") && fieldValue) {
            const ord = S.ordersCache[orderId] || {};
            const tm = getOrderTatkalMeta(ord);
            fetch("https://bazaar-studio.vercel.app/api/sendRiderPush", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    riderId: fieldValue,
                    orderId: ord.orderId || orderId,
                    deliveryTier: tm.tier,
                    isTatkal: tm.isTatkal,
                    promisedTimeLabel: tm.label
                })
            }).catch(() => {});
        }
    }).catch(err => console.error("Order field update error:", err));
};

window.releaseMaturedEscrowOrder = async function(orderKey, orderObj) {
    if (!orderKey || !orderObj || !S.sellerId || !auth.currentUser) return;
    if (S.settlingEscrowOrders.has(orderKey)) return;
    const heldAmt = parseFloat(orderObj.escrowHeldAmount || 0);
    if (heldAmt <= 0 || orderObj.escrowSettled === true || orderObj.escrowSettledToWithdrawable === true) return;

    S.settlingEscrowOrders.add(orderKey);
    try {
        const sellerRef = ref(db, `merchants/${S.sellerId}`);
        const sSnap = await get(sellerRef);
        if (!sSnap.exists()) return;
        const sData = sSnap.val();
        const freshPending = Math.max(0, parseFloat(sData.pendingWallet || 0) - heldAmt);
        const freshWithdrawable = parseFloat(sData.withdrawableWallet || 0) + heldAmt;

        await update(ref(db, `orders/${orderKey}`), {
            escrowSettled: true,
            escrowSettledToWithdrawable: true,
            escrowHeldAmount: 0,
            escrowSettledAt: Date.now()
        });
        await update(sellerRef, {
            pendingWallet: parseFloat(freshPending.toFixed(2)),
            withdrawableWallet: parseFloat(freshWithdrawable.toFixed(2))
        });
    } catch (err) {
        console.warn("Escrow release skipped:", err && err.message);
    } finally {
        S.settlingEscrowOrders.delete(orderKey);
    }
};

// 🔒 HARD ANTI-CHEATING GUARD ON STATUS TRANSITIONS
const SELLER_FORBIDDEN_STATUSES = new Set([
    "delivered", "replacement delivered", "out for delivery",
    "replace out for delivery", "out for pickup", "picked up successfully", "returned"
]);

window.updateOrderStatusWithWalletSettlement = async function(orderKey, statusValue) {
    try {
        const targetLower = String(statusValue || "").toLowerCase().trim();
        if (SELLER_FORBIDDEN_STATUSES.has(targetLower)) {
            alert("🚫 Out For Delivery ও Delivered শুধুমাত্র রাইডার বা অ্যাডমিন কনফার্ম করতে পারবেন।");
            window.processAndCalculateMerchantEngine(true, false);
            return;
        }

        const orderRef = ref(db, `orders/${orderKey}`);
        const snap = await get(orderRef);
        if (!snap.exists()) return;

        const orderData = snap.val();
        const oldStatus = orderData.status || "Pending";
        const oldLower = oldStatus.toLowerCase().trim();
        if (oldStatus === statusValue) return;

        if (targetLower === "unsuccessful" || targetLower === "cancelled") {
            window.openSellerCancelOrderModal(orderKey);
            window.processAndCalculateMerchantEngine(true, false);
            return;
        }

        if (oldStatus === "Awaiting Payment") {
            alert("⏳ কাস্টমারের পেমেন্ট এখনো কনফার্ম হয়নি! পেমেন্ট সফল হওয়ার আগে স্ট্যাটাস বদলানো যাবে না।");
            window.processAndCalculateMerchantEngine(true, false);
            return;
        }
        if (SELLER_FORBIDDEN_STATUSES.has(oldLower) || oldLower === "cancelled" || oldLower === "failed" || oldLower === "unsuccessful") {
            alert("🔒 এই অর্ডারটি ইতিমধ্যে রাইডার/অ্যাডমিন পর্যায়ে লক করা আছে।");
            window.processAndCalculateMerchantEngine(true, false);
            return;
        }

        let targetSellerId = orderData.sellerId || S.sellerId || "Global";
        if (orderData.items && targetSellerId === "Global") {
            const itemsArray = Array.isArray(orderData.items) ? orderData.items : Object.values(orderData.items);
            if (itemsArray[0] && itemsArray[0].sellerId) targetSellerId = itemsArray[0].sellerId;
        }

        const orderPatch = {
            status: statusValue,
            lastUpdated: Date.now(),
            sellerId: targetSellerId
        };
        if (statusValue === "Packed") {
            orderPatch.packedAt = Date.now();
        }

        await update(orderRef, orderPatch);
    } catch (err) {
        alert("❌ অর্ডার স্ট্যাটাস আপডেট এরর: " + (err && err.message ? err.message : err));
    }
};

// =========================================================================
// 7. WHATSAPP NOTIFIER, B2C TAX INVOICE (ADMIN GSTIN FALLBACK + TATKAL FEE) & SHIPPING LABEL
// =========================================================================
window.sendOrderStatusWhatsApp = function(orderKey) {
    const o = S.ordersCache[orderKey];
    if (!o) return alert("অর্ডার পাওয়া যায়নি");
    let phone = String(o.customerPhone || (o.shippingAddress && o.shippingAddress.phone) || "").replace(/\D/g, "");
    if (phone.length === 10) phone = "91" + phone;
    if (phone.length < 10) return alert("কাস্টমারের মোবাইল নম্বর নেই");
    const status = o.status || "Pending";
    const shop = (S.profile && (S.profile.shopName || S.profile.name)) || "5 Star Bazaar";
    const id = o.orderId || orderKey;
    let msg = `Hello, your order #${id} from ${shop} is updated. Status: ${status}.`;
    if (status === "Packed") msg = `Hello, your order #${id} from ${shop} has been packed and is ready for dispatch.`;
    if (status === "Shipped") msg = `Hello, your order #${id} from ${shop} has been shipped. It will reach you soon.`;
    if (status === "Out For Delivery") msg = `Hello, your order #${id} from ${shop} is out for delivery today.`;
    if (status === "Delivered") msg = `Hello, your order #${id} from ${shop} has been delivered. Thank you.`;
    window.open("https://wa.me/" + phone + "?text=" + encodeURIComponent(msg), "_blank");
};

window.openSellerInvoiceHub = async function() {
    await ensureAdminGstinFallbackLoaded();
    const modal = document.getElementById("sellerInvoiceHubModal");
    if (modal && modal.classList.contains("hidden")) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "sellerInvoiceHubModal" }, "");
    }
};

window.buildSellerDateRangeInvoice = async function() {
    await ensureAdminGstinFallbackLoaded();
    const from = document.getElementById("invoiceFromDate")?.value;
    const to = document.getElementById("invoiceToDate")?.value;
    const fromTs = from ? new Date(from + "T00:00:00").getTime() : 0;
    const toTs = to ? new Date(to + "T23:59:59").getTime() : Date.now();
    const shop = S.profile.shopName || S.profile.name || "Seller Store";
    const addr = S.profile.address || "Address not set";

    const rawSellerGst = String(S.profile.gstNumber || S.profile.gstin || S.profile.gst || "").trim();
    const hasSellerGst = rawSellerGst !== "" && rawSellerGst.toUpperCase() !== "N/A" && rawSellerGst.toLowerCase() !== "not set";
    const resolvedGstin = hasSellerGst ? rawSellerGst.toUpperCase() : (S.adminProfileGstin || "");
    const gstinLabel = hasSellerGst ? "Seller" : "Admin";

    let sheets = "";
    Object.keys(S.ordersCache || {}).forEach(key => {
        const o = S.ordersCache[key];
        if (!o) return;
        const ts = o.timestamp || o.createdAt || 0;
        if (ts && (ts < fromTs || ts > toTs)) return;

        const rawItems = Array.isArray(o.items) ? o.items : Object.values(o.items || {});
        const total = parseFloat(o.grandTotal || o.total || o.price || 0);
        const listItems = rawItems.length ? rawItems : [{ title: o.productTitle || "Item", qty: o.qty || 1, price: total, category: o.category || "Fashion" }];

        let totalItemsTaxable = 0;
        let totalItemsGst = 0;
        let dominantGst = 5;

        const rows = listItems.map((it, idx) => {
            const qty = parseInt(it.qty || it.quantity || 1, 10) || 1;
            const unitIncl = parseFloat(it.price || it.productPrice || (listItems.length === 1 ? total : 0)) || 0;
            const lineIncl = unitIncl * qty;
            const itemCat = it.category || (Array.isArray(it.categories) && it.categories[0]) || "Fashion";
            const itemGstRate = resolveSellerItemGstRate(it.title || it.name, itemCat, unitIncl);
            dominantGst = Math.max(dominantGst, itemGstRate);

            const baseUnit = unitIncl / (1 + itemGstRate / 100);
            const baseLine = baseUnit * qty;
            const itemTax = lineIncl - baseLine;

            totalItemsTaxable += baseLine;
            totalItemsGst += itemTax;

            const variantTxt = [it.selectedSize || it.size || it.variant, it.selectedColor || it.color]
                .filter(v => v && v !== "N/A" && v !== "-")
                .join(", ") || "-";

            return `
                <tr class="border-b border-slate-100">
                    <td class="py-2">${idx + 1}</td>
                    <td><b>${it.title || it.name || "Item"}</b><div class="text-[10px] text-slate-500">Variant: ${variantTxt}</div></td>
                    <td>${qty}</td>
                    <td>₹${baseUnit.toFixed(2)}</td>
                    <td><span class="bg-indigo-100 text-indigo-700 text-[10px] px-1 rounded">${itemGstRate}%</span></td>
                    <td>₹${baseLine.toFixed(2)}</td>
                </tr>`;
        }).join("");

        const rawDeliveryTotal = Math.max(0, total - (totalItemsTaxable + totalItemsGst));
        const rawTatkalFee = Math.min(rawDeliveryTotal, getOrderTatkalMeta(o).fee);
        const rawStandardDelivery = Math.max(0, rawDeliveryTotal - rawTatkalFee);

        const deliveryBase = rawStandardDelivery > 0 ? (rawStandardDelivery / (1 + dominantGst / 100)) : 0;
        const tatkalBase = rawTatkalFee > 0 ? (rawTatkalFee / (1 + dominantGst / 100)) : 0;
        const deliveryGst = Math.max(0, (rawStandardDelivery - deliveryBase) + (rawTatkalFee - tatkalBase));
        const totalCombinedGst = totalItemsGst + deliveryGst;
        const half = totalCombinedGst / 2;

        const shipObj = o.shippingAddress && typeof o.shippingAddress === "object" ? o.shippingAddress : null;
        const formattedShipAddr = shipObj
            ? [shipObj.address_line || shipObj.address || shipObj.fullAddress, shipObj.city, shipObj.state, shipObj.pincode].filter(Boolean).join(", ")
            : (o.address || "");

        sheets += `
        <div class="invoice-sheet border-b border-slate-200 pb-4 mb-4">
            <div class="flex justify-between items-start">
                <div>
                    <div class="text-blue-700 font-black text-lg">5 ★ ${shop}</div>
                    <div class="text-[11px]">Dispatch Hub: ${shop}<br>${addr}</div>
                    ${resolvedGstin ? `<div class="text-emerald-600 text-xs font-bold mt-1">GSTIN (${gstinLabel}): ${resolvedGstin}</div>` : ""}
                </div>
                <div class="text-right">
                    <div class="font-black">TAX INVOICE</div>
                    <div class="text-xs">Invoice: #INV-${new Date(ts || Date.now()).getFullYear()}-${(o.orderId || key).toString().slice(-4)}</div>
                    <div class="text-xs">Date: ${ts ? new Date(ts).toLocaleDateString("en-GB") : "-"}</div>
                    <div class="mt-1 w-12 h-12 rounded-full bg-slate-900 text-amber-400 flex items-center justify-center text-[10px] font-black ml-auto">5★</div>
                </div>
            </div>
            <div class="grid grid-cols-2 gap-2 bg-slate-50 rounded-xl p-2 my-2 text-xs">
                <div><div class="text-blue-600 font-bold">BILLED TO:</div><b>${o.customerName || (shipObj && shipObj.fullname) || o.name || "Customer"}</b><div>${formattedShipAddr}</div><div>Phone: ${o.customerPhone || (shipObj && shipObj.phone) || ""}</div></div>
                <div class="text-right"><div class="text-blue-600 font-bold">ORDER DETAILS:</div><div>#${o.orderId || key}</div><div class="text-emerald-600 font-bold">${o.paymentMethod || "ONLINE"}</div></div>
            </div>
            <table class="w-full text-[11px]"><thead><tr class="text-slate-500"><th>#</th><th class="text-left">ITEM</th><th>QTY</th><th>TAXABLE</th><th>GST</th><th>AMOUNT</th></tr></thead><tbody>${rows}</tbody></table>
            <div class="text-xs mt-2 space-y-1">
                <div class="flex justify-between"><span>Taxable Value:</span><b>₹${totalItemsTaxable.toFixed(2)}</b></div>
                <div class="flex justify-between"><span>Delivery Base Fee:</span><b>₹${deliveryBase.toFixed(2)}</b></div>
                ${rawTatkalFee > 0 ? `<div class="flex justify-between text-sky-700"><span>Express / Tatkal Fee:</span><b>₹${tatkalBase.toFixed(2)}</b></div>` : ""}
                <div class="flex justify-between"><span>CGST (${(dominantGst / 2).toFixed(1)}%):</span><b>₹${half.toFixed(2)}</b></div>
                <div class="flex justify-between"><span>SGST (${(dominantGst / 2).toFixed(1)}%):</span><b>₹${half.toFixed(2)}</b></div>
                <div class="flex justify-between text-emerald-600 font-black text-sm"><span>Grand Total (Incl. Taxes):</span><span>₹${total.toFixed(2)}</span></div>
            </div>
        </div>`;
    });
    const renderSheet = document.getElementById("sellerInvoiceRenderSheet");
    if (renderSheet) renderSheet.innerHTML = sheets || `<p class="text-center text-slate-500 text-xs py-6">এই তারিখে কোনো অর্ডার নেই</p>`;
};

window.printSellerInvoiceSheet = function() { window.print(); };
window.saveSellerInvoicePhoto = function() {
    const node = document.getElementById("sellerInvoiceRenderSheet");
    if (!node || typeof html2canvas === "undefined") return alert("Invoice খালি বা সেভ টুল লোড হয়নি");
    html2canvas(node).then(canvas => {
        const a = document.createElement("a");
        a.href = canvas.toDataURL("image/png");
        a.download = "seller-invoice.png";
        a.click();
    });
};

window.printOrderShippingLabelInvoice = function(orderKey) {
    try {
        const o = S.ordersCache[orderKey];
        if (!o) return alert("❌ Order details not found!");
        S.activePrintingOrderData = o;

        const orderIdStr = o.orderId || orderKey;
        const customerName = o.customerName || o.shippingAddress?.fullname || "Client Shopper";
        const sellerAddress = S.profile.address || "Seller Store Address Not Provided";
        let fullAddress = "N/A";
        if (o.shippingAddress && typeof o.shippingAddress === "object") {
            const landmarkText = o.shippingAddress.landmark ? ` [Landmark: ${o.shippingAddress.landmark}]` : "";
            fullAddress = `${o.shippingAddress.address_line || ""}, ${o.shippingAddress.city || ""}, ${o.shippingAddress.state || ""} - ${o.shippingAddress.pincode || ""}${landmarkText}`;
        } else if (o.address || o.deliveryAddress) {
            fullAddress = o.address || o.deliveryAddress;
        }

        let itemsTableRows = "";
        let grandTotalAmt = 0;
        if (o.items) {
            const itemsArray = Array.isArray(o.items) ? o.items : Object.values(o.items);
            itemsArray.forEach((item) => {
                const pVal = parseFloat(item.price || item.productPrice || 0);
                const qty = parseFloat(item.qty || item.quantity || 1);
                const subTot = pVal * qty;
                grandTotalAmt += subTot;
                const prodTitle = item.title || item.productTitle || item.name || "Product Item";
                itemsTableRows += `
                    <tr style="border-bottom: 1px solid #e2e8f0;">
                        <td style="padding: 4px;">
                            <div style="color:#0f172a; font-weight:800; font-size:10px; line-height:1.25;">${prodTitle}</div>
                            <small style="color: #475569; font-weight: 600;">Sz: ${item.selectedSize || item.size || "N/A"} | Clr: ${item.selectedColor || item.color || "N/A"}</small>
                        </td>
                        <td style="padding: 4px; text-align: center; font-weight:700;">${qty}</td>
                        <td style="padding: 4px; text-align: right; font-weight: bold;">₹${subTot.toFixed(2)}</td>
                    </tr>`;
            });
        } else {
            const singlePrice = parseFloat(o.price || o.grandTotal || 0);
            const qty = parseFloat(o.qty || 1);
            grandTotalAmt = singlePrice * qty;
            const prodTitle = o.productTitle || o.title || "Product Item";
            itemsTableRows = `
                <tr style="border-bottom: 1px solid #e2e8f0;">
                    <td style="padding: 4px;">
                        <div style="color:#0f172a; font-weight:800; font-size:10px; line-height:1.25;">${prodTitle}</div>
                        <small style="color: #475569; font-weight: 600;">Sz: ${o.selectedSize || o.size || "N/A"} | Clr: ${o.selectedColor || o.color || "N/A"}</small>
                    </td>
                    <td style="padding: 4px; text-align: center; font-weight:700;">${qty}</td>
                    <td style="padding: 4px; text-align: right; font-weight: bold;">₹${grandTotalAmt.toFixed(2)}</td>
                </tr>`;
        }

        const finalOrderTotal = parseFloat(o.grandTotal || grandTotalAmt || 0);
        const rawPayMethod = (o.paymentMethod || o.paymentMode || "COD").toUpperCase();
        const shortPaymentTag = (rawPayMethod.includes("ONLINE") || rawPayMethod.includes("UPI") || rawPayMethod.includes("PREPAID") || rawPayMethod.includes("CARD")) ? "PREPAID" : "COD";
        const qrPayloadData = encodeURIComponent(`ORDER:${orderIdStr}|AMT:${finalOrderTotal}|CLIENT:${customerName}`);
        const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=100x100&data=${qrPayloadData}`;
        const tm = getOrderTatkalMeta(o);

        const labelRenderBox = document.getElementById("printableLabelRenderCard");
        const modalBox = document.getElementById("inAppShippingLabelModal");
        if (!labelRenderBox || !modalBox) return;

        labelRenderBox.innerHTML = `
            <div style="display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 6px;">
                <div style="padding-right: 8px;">
                    <h3 style="margin:0; font-size: 14px; font-weight: 900; color: #0284c7; text-transform: uppercase;">${S.profile.shopName || "Bazaar Merchant"}</h3>
                    <p style="margin: 2px 0 0 0; font-size: 9px; color: #475569; font-weight: 600; line-height: 1.2;"><strong style="color: #0284c7;">Return Addr:</strong> ${sellerAddress}</p>
                </div>
                <img src="${qrImageUrl}" style="width: 55px; height: 55px; border: 1px solid #cbd5e1; padding: 2px; border-radius: 4px;" alt="QR">
            </div>
            <div style="display: flex; justify-content: space-between; font-family: monospace; font-size: 11px; font-weight: bold; background: #f1f5f9; padding: 4px 6px; border-radius: 4px; margin-top: 6px;">
                <span>ID: #${orderIdStr}</span>
                <span style="color: ${shortPaymentTag === "COD" ? "#d97706" : "#16a34a"}; font-weight: 900;">${shortPaymentTag}</span>
            </div>
            ${tm.isTatkal ? `<div style="background:${tm.isPremium ? "#fef3c7" : "#e0f2fe"}; color:${tm.isPremium ? "#b45309" : "#0369a1"}; border:1px solid ${tm.isPremium ? "#f59e0b" : "#0284c7"}; font-weight:900; font-size:10px; text-align:center; padding:3px 6px; border-radius:6px; margin-top:6px;">${tm.isPremium ? "⚡ PREMIUM TATKAL" : "🚀 TATKAL EXPRESS"} (${tm.label})</div>` : ""}
            <div style="background: #f8fafc; border: 1px solid #e2e8f0; padding: 6px; border-radius: 6px; font-size: 10px; color: #1e293b; margin-top: 6px;">
                <strong style="color: #0284c7;">SHIP TO:</strong><br>
                <span style="font-weight: bold; font-size: 11px;">${customerName}</span><br>
                <span>Addr: ${fullAddress}</span>
            </div>
            <table style="width: 100%; border-collapse: collapse; font-size: 10px; margin-top: 6px;">
                <thead><tr style="background: #f1f5f9; text-align: left; border-bottom: 1px solid #cbd5e1;"><th style="padding: 4px;">Product &amp; Variant</th><th style="padding: 4px; text-align: center;">Qty</th><th style="padding: 4px; text-align: right;">Total</th></tr></thead>
                <tbody>${itemsTableRows}</tbody>
            </table>
            <div style="border-top: 2px solid #0f172a; padding-top: 6px; margin-top: 6px;">
                <span style="color: #16a34a; font-size: 13px; font-weight: 900;">Grand Total: ₹${finalOrderTotal.toFixed(2)}</span>
            </div>`;

        if (modalBox.classList.contains("hidden")) {
            modalBox.classList.remove("hidden");
            history.pushState({ modal: "inAppShippingLabelModal" }, "");
        }
    } catch (e) {
        alert("❌ Print Label Error: " + e.message);
    }
};

window.executeLabelDownloadEngine = function() {
    if (!S.activePrintingOrderData) return alert("❌ প্রথমে Print Label-এ ক্লিক করুন।");
    const o = S.activePrintingOrderData;
    const orderIdStr = o.orderId || "LABEL";
    const sellerAddress = S.profile.address || "Seller Store Address Not Provided";
    const sellerStoreName = S.profile.shopName || "Bazaar Merchant";
    const customerName = o.customerName || o.shippingAddress?.fullname || "Client Shopper";
    let fullAddress = "N/A";
    if (o.shippingAddress && typeof o.shippingAddress === "object") {
        const landmarkText = o.shippingAddress.landmark ? ` [Landmark: ${o.shippingAddress.landmark}]` : "";
        fullAddress = `${o.shippingAddress.address_line || ""}, ${o.shippingAddress.city || ""}, ${o.shippingAddress.state || ""} - ${o.shippingAddress.pincode || ""}${landmarkText}`;
    } else if (o.address || o.deliveryAddress) {
        fullAddress = o.address || o.deliveryAddress;
    }
    const rawPayMethod = String(o.paymentMethod || o.paymentMode || "COD").toUpperCase();
    const shortPaymentTag = (rawPayMethod.includes("ONLINE") || rawPayMethod.includes("UPI") || rawPayMethod.includes("PREPAID") || rawPayMethod.includes("CARD")) ? "PREPAID" : "COD";
    const finalOrderTotal = Number(o.grandTotal || o.price || 0);
    const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x250&data=${encodeURIComponent(orderIdStr)}`;
    const tm = getOrderTatkalMeta(o);

    const existingPopup = document.getElementById("customGallerySaveModal");
    if (existingPopup) existingPopup.remove();

    const popupModalHtml = `
        <div id="customGallerySaveModal" class="fixed inset-0 bg-black/90 z-50 flex items-center justify-center p-4">
            <div class="bg-[#111827] border border-slate-700 w-full max-w-xs rounded-2xl p-5 text-center space-y-4 shadow-2xl">
                <div class="w-12 h-12 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto text-xl"><i class="fa-solid fa-cloud-arrow-down"></i></div>
                <h3 class="text-white text-sm font-bold uppercase tracking-wide">SAVE TO GALLERY</h3>
                <p id="saveHintText" class="text-[10px] text-amber-400 font-bold">💡 "Save Photo" বাটনে চাপ দিয়ে ১ সেকেন্ড অপেক্ষা করুন</p>
                <div id="captureLabelArea" style="background:#ffffff; padding:12px; border-radius:12px; border:2px dashed #0284c7; text-align:left; color:#0f172a; font-family:sans-serif;">
                    <div style="border-bottom: 1px solid #cbd5e1; padding-bottom: 4px; margin-bottom: 8px;">
                        <div style="display:flex; justify-content:space-between; align-items:center;">
                            <span style="font-weight:900; font-size:12px; color:#0284c7;">${sellerStoreName}</span>
                            <span style="font-weight:700; font-size:10px; color:${shortPaymentTag === "COD" ? "#d97706" : "#16a34a"}">${shortPaymentTag}</span>
                        </div>
                        <p style="font-size:9px; color:#475569; margin-top:2px;"><strong style="color:#0284c7;">Return Addr:</strong> ${sellerAddress}</p>
                    </div>
                    ${tm.isTatkal ? `<div style="background:${tm.isPremium ? "#fef3c7" : "#e0f2fe"}; color:${tm.isPremium ? "#b45309" : "#0369a1"}; border:1px solid ${tm.isPremium ? "#f59e0b" : "#0284c7"}; font-weight:900; font-size:10px; text-align:center; padding:3px 6px; border-radius:6px; margin-bottom:6px;">${tm.isPremium ? "⚡ PREMIUM TATKAL" : "🚀 TATKAL EXPRESS"} (${tm.label})</div>` : ""}
                    <div style="font-size:10px; line-height:1.4;">
                        <p style="margin:2px 0;"><strong>ID:</strong> #${orderIdStr}</p>
                        <p style="margin:2px 0;"><strong>ITEM:</strong> ${(() => {
                            if (o.items) {
                                const arr = Array.isArray(o.items) ? o.items : Object.values(o.items);
                                return arr.map(it => `${it.title || it.productTitle || "Item"} (${it.selectedSize || it.size || "Std"}, x${it.qty || it.quantity || 1})`).join(", ");
                            }
                            return `${o.productTitle || o.title || "Item"} (x${o.qty || o.quantity || 1})`;
                        })()}</p>
                        <p style="margin:2px 0;"><strong>SHIP TO:</strong> ${customerName}</p>
                        <p style="font-size:9px; color:#475569; margin:2px 0;"><strong>ADDR:</strong> ${fullAddress}</p>
                        <p style="color:#16a34a; font-weight:700; font-size:12px; padding-top:4px; border-top:1px solid #e2e8f0; margin-top:4px;">Total: ₹${finalOrderTotal.toFixed(2)}</p>
                    </div>
                    <div style="text-align:center; padding-top:4px;">
                        <img src="${qrImageUrl}" style="width:100px; height:100px; margin:auto; border:1px solid #e2e8f0; padding:2px; border-radius:4px; background:#ffffff;" alt="Label QR" crossorigin="anonymous">
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-2 pt-1 text-xs font-bold">
                    <button type="button" id="savePhotoActionBtn" onclick="downloadLabelAsImage('${orderIdStr}')" class="bg-emerald-600 hover:bg-emerald-700 text-white py-2.5 rounded-xl cursor-pointer shadow transition flex items-center justify-center gap-1"><i class="fa-solid fa-download"></i> Save Photo</button>
                    <button type="button" onclick="document.getElementById('customGallerySaveModal').remove()" class="bg-slate-800 hover:bg-slate-700 text-slate-300 py-2.5 rounded-xl cursor-pointer transition">Close</button>
                </div>
            </div>
        </div>`;

    document.body.insertAdjacentHTML("beforeend", popupModalHtml);
    history.pushState({ modal: "customGallerySaveModal" }, "");
};

window.downloadLabelAsImage = function(orderId) {
    const btn = document.getElementById("savePhotoActionBtn");
    const captureArea = document.getElementById("captureLabelArea");
    if (!captureArea || typeof html2canvas === "undefined") return alert("❌ লেবেল এরিয়া পাওয়া যায়নি!");

    if (btn) { btn.innerHTML = '<i class="fa-solid fa-spinner animate-spin"></i> Processing...'; btn.disabled = true; }
    html2canvas(captureArea, { scale: 2, useCORS: true, allowTaint: true, logging: false, backgroundColor: "#ffffff" }).then(canvas => {
        const imgData = canvas.toDataURL("image/png");
        try {
            const link = document.createElement("a");
            link.href = imgData;
            link.download = `Shipping_Label_${orderId}.png`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
        } catch (e) {}
        captureArea.innerHTML = `<img src="${imgData}" style="width:100%; border-radius:6px; display:block; margin:auto;" alt="Final Label">`;
        const hintText = document.getElementById("saveHintText");
        if (hintText) {
            hintText.innerHTML = "✅ ছবি প্রস্তুত! ছবির ওপর চেপে ধরে (Long-press) গ্যালারিতে সেভ করুন।";
            hintText.className = "text-[10px] text-emerald-400 font-bold";
        }
        if (btn) {
            btn.innerHTML = '<i class="fa-solid fa-check"></i> Saved!';
            btn.className = "bg-sky-600 text-white py-2.5 rounded-xl cursor-pointer shadow transition flex items-center justify-center gap-1";
            btn.disabled = false;
        }
    }).catch(() => {
        alert("⚠️ ছবি প্রসেস হতে সমস্যা হয়েছে।");
        if (btn) { btn.innerHTML = '<i class="fa-solid fa-download"></i> Retry'; btn.disabled = false; }
    });
};

window.executeNativePdfPrintEngine = function() { window.print(); };


// =========================================================================
// 8. 1-CLICK "PACK & PRINT" ENGINE (MARKS PACKED + packedAt + OPENS LABEL)
// =========================================================================
window.packAndPrintOrder = async function(orderKey) {
    const o = S.ordersCache[orderKey];
    if (!o) return alert("❌ অর্ডার খুঁজে পাওয়া যায়নি!");
    if (o.status === "Awaiting Payment") {
        return alert("⏳ কাস্টমারের পেমেন্ট এখনো কনফার্ম হয়নি!");
    }

    const nowTs = Date.now();
    try {
        await update(ref(db, `orders/${orderKey}`), {
            status: "Packed",
            packedAt: nowTs,
            lastUpdated: nowTs
        });
        o.status = "Packed";
        o.packedAt = nowTs;
        window.processAndCalculateMerchantEngine(true, false);
        window.printOrderShippingLabelInvoice(orderKey);
    } catch (err) {
        alert("❌ প্যাক ও প্রিন্ট এরর: " + (err && err.message ? err.message : err));
    }
};

// =========================================================================
// 9. MANDATORY CANCEL REASON MODAL + AUTOMATIC STOCK RESTORE ENGINE
// =========================================================================
window.openSellerCancelOrderModal = function(orderKey) {
    const o = S.ordersCache[orderKey];
    if (!o) return;
    const modal = document.getElementById("sellerCancelOrderModal");
    if (!modal) return;
    const keyInp = document.getElementById("cancelOrderTargetKey");
    const idLbl = document.getElementById("cancelOrderIdPreview");
    const reasonSel = document.getElementById("sellerCancelReasonSelect");
    const noteInp = document.getElementById("sellerCancelNoteInput");
    if (keyInp) keyInp.value = orderKey;
    if (idLbl) idLbl.innerText = `#${o.orderId || orderKey}`;
    if (reasonSel) reasonSel.value = "";
    if (noteInp) noteInp.value = "";
    modal.classList.remove("hidden");
    history.pushState({ modal: "sellerCancelOrderModal" }, "");
};

async function restoreStockForCancelledOrder(orderData) {
    if (!orderData || orderData.stockRestored === true) return 0;
    const itemsArr = orderData.items
        ? (Array.isArray(orderData.items) ? orderData.items : Object.values(orderData.items))
        : (orderData.productId ? [{
            productId: orderData.productId,
            quantity: orderData.qty || orderData.quantity || 1,
            size: orderData.selectedSize || orderData.size || "N/A",
            color: orderData.selectedColor || orderData.color || "N/A"
        }] : []);

    let restoredItemsCount = 0;
    for (const it of itemsArr) {
        const pid = it.productId || it.id;
        if (!pid) continue;
        const restoreQty = Math.min(20, Math.max(1, parseInt(it.quantity || it.qty || 1, 10) || 1));
        const itemColor = String(it.color || it.selectedColor || "N/A").trim();
        const itemSize = String(it.size || it.selectedSize || "N/A").trim();

        try {
            const pRef = ref(db, `products/${pid}`);
            const pSnap = await get(pRef);
            if (!pSnap.exists()) continue;
            const prod = pSnap.val() || {};
            if (prod.sellerId && prod.sellerId !== S.sellerId) continue;

            const patch = {};
            if (prod.colorsHub && typeof prod.colorsHub === "object") {
                Object.keys(prod.colorsHub).forEach(cIdx => {
                    const cObj = prod.colorsHub[cIdx];
                    if (!cObj || typeof cObj !== "object") return;
                    const colorMatch = (itemColor === "N/A" || itemColor === "Default" || String(cObj.colorName || cObj.name || "").trim() === itemColor);
                    if (!colorMatch) return;

                    if (cObj.sizesMatrix && typeof cObj.sizesMatrix === "object") {
                        Object.keys(cObj.sizesMatrix).forEach(sIdx => {
                            const sObj = cObj.sizesMatrix[sIdx];
                            if (!sObj || typeof sObj !== "object") return;
                            const sizeMatch = (itemSize === "N/A" || itemSize === "Standard" || String(sObj.size || "").trim() === itemSize);
                            if (sizeMatch && sObj.stock !== undefined) {
                                const cur = parseInt(sObj.stock, 10) || 0;
                                patch[`colorsHub/${cIdx}/sizesMatrix/${sIdx}/stock`] = cur + restoreQty;
                                if (Number(sIdx) === 0) {
                                    if (cObj.colorStock !== undefined) patch[`colorsHub/${cIdx}/colorStock`] = cur + restoreQty;
                                    if (cObj.stock !== undefined) patch[`colorsHub/${cIdx}/stock`] = cur + restoreQty;
                                }
                            }
                        });
                    } else {
                        const curClr = parseInt(cObj.colorStock !== undefined ? cObj.colorStock : cObj.stock, 10) || 0;
                        if (cObj.colorStock !== undefined) patch[`colorsHub/${cIdx}/colorStock`] = curClr + restoreQty;
                        if (cObj.stock !== undefined) patch[`colorsHub/${cIdx}/stock`] = curClr + restoreQty;
                    }
                });
            }

            if (prod.stockQty !== undefined) {
                patch.stockQty = (parseInt(prod.stockQty, 10) || 0) + restoreQty;
            }
            if (prod.stock !== undefined) {
                patch.stock = (parseInt(prod.stock, 10) || 0) + restoreQty;
            }

            if (Object.keys(patch).length > 0) {
                patch.lastUpdated = Date.now();
                await update(pRef, patch);
                restoredItemsCount++;
                if (S.productsCache[pid]) {
                    if (patch.stockQty !== undefined) S.productsCache[pid].stockQty = patch.stockQty;
                    if (patch.stock !== undefined) S.productsCache[pid].stock = patch.stock;
                }
            }
        } catch (e) {
            console.warn("Stock restore error for product", pid, e && e.message);
        }
    }
    return restoredItemsCount;
}

window.confirmSellerOrderCancellation = async function() {
    const orderKey = document.getElementById("cancelOrderTargetKey")?.value;
    const reason = document.getElementById("sellerCancelReasonSelect")?.value.trim() || "";
    const note = document.getElementById("sellerCancelNoteInput")?.value.trim() || "";
    if (!orderKey) return;
    if (!reason) return alert("❌ অর্ডার বাতিলের কারণ নির্বাচন করা বাধ্যতামূলক!");

    const btn = document.getElementById("btnConfirmSellerCancel");
    if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i> Processing...'; }

    try {
        const orderRef = ref(db, `orders/${orderKey}`);
        const snap = await get(orderRef);
        if (!snap.exists()) return alert("❌ অর্ডার পাওয়া যায়নি!");
        const orderData = snap.val();

        const oldLower = String(orderData.status || "").toLowerCase().trim();
        if (SELLER_FORBIDDEN_STATUSES.has(oldLower) || oldLower === "awaiting payment") {
            return alert("🔒 এই অর্ডারটি এখন বাতিল করা যাবে না।");
        }

        const restoredCount = await restoreStockForCancelledOrder(orderData);
        await update(orderRef, {
            status: "Unsuccessful",
            cancellationReason: reason,
            cancellationNotes: note,
            cancelledBy: "Seller",
            cancelledAt: Date.now(),
            stockRestored: true,
            lastUpdated: Date.now()
        });

        document.getElementById("sellerCancelOrderModal")?.classList.add("hidden");
        if (typeof window.buildSellerCategoryChips === "function") window.buildSellerCategoryChips();
        alert(`🟢 অর্ডার বাতিল করা হয়েছে (কারণ: ${reason})${restoredCount > 0 ? " এবং প্রোডাক্টের স্টক অটোমেটিক রিস্টোর করা হয়েছে!" : "।"}`);
    } catch (err) {
        alert("❌ বাতিল করতে সমস্যা হয়েছে: " + (err && err.message ? err.message : err));
    } finally {
        if (btn) { btn.disabled = false; btn.innerText = t("btn_confirm_cancel"); }
    }
};

// =========================================================================
// 10. HOLD WALLET (ESCROW) RELEASE COUNTDOWN LIST (ON-DEMAND)
// =========================================================================
window.toggleEscrowCountdownBox = function() {
    const body = document.getElementById("walletEscrowCountdownBody");
    const arrow = document.getElementById("escrowCountdownArrow");
    if (!body) return;
    const willOpen = body.classList.contains("hidden");
    body.classList.toggle("hidden");
    if (arrow) arrow.classList.toggle("rotate-180");

    if (willOpen) {
        if (!S.listenerState.ordersBound) {
            body.innerHTML = `<p class="text-[11px] text-blue-400 text-center py-4 animate-pulse">এসক্রো ডাটা লোড হচ্ছে...</p>`;
            window.ensureSellerOrdersLoaded(false, () => window.renderEscrowCountdownList());
        } else {
            window.renderEscrowCountdownList();
        }
    }
};

window.renderEscrowCountdownList = function() {
    const body = document.getElementById("walletEscrowCountdownBody");
    if (!body) return;
    const now = Date.now();
    const heldRows = [];

    Object.keys(S.ordersCache || {}).forEach(key => {
        const o = S.ordersCache[key];
        if (!o) return;
        const st = String(o.status || "");
        if (st !== "Delivered" && st !== "Replacement Delivered") return;
        if (o.escrowSettled === true || o.escrowSettledToWithdrawable === true) return;

        const sDeliveryFee = S.profile.deliveryFee || 10;
        const tatkalFee = getOrderTatkalMeta(o).fee;
        const gross = parseFloat(o.grandTotal || o.price || 0);
        const baseNet = Math.max(0, gross - sDeliveryFee - tatkalFee);
        let fallbackHeld = Math.max(0, baseNet - (baseNet * S.dynamicCommissionRate));
        if (st === "Replacement Delivered") fallbackHeld = Math.max(0, fallbackHeld - sDeliveryFee);

        const heldAmt = o.escrowHeldAmount !== undefined ? parseFloat(o.escrowHeldAmount || 0) : fallbackHeld;
        if (heldAmt <= 0) return;

        const policyDays = resolveOrderPolicyDays(o);
        const releaseAt = o.escrowReleaseAt
            ? Number(o.escrowReleaseAt)
            : ((o.deliveredAt || o.lastUpdated || o.timestamp || now) + (policyDays * 24 * 60 * 60 * 1000));
        heldRows.push({ key, o, heldAmt, releaseAt, remainingMs: releaseAt - now });
    });

    heldRows.sort((a, b) => a.releaseAt - b.releaseAt);

    if (heldRows.length === 0) {
        body.innerHTML = `<p class="text-[11px] text-slate-500 text-center py-4">${t("escrow_empty")}</p>`;
        return;
    }

    body.innerHTML = heldRows.map(row => {
        const relDateStr = new Date(row.releaseAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
        const title = row.o.productTitle || (Array.isArray(row.o.items) && row.o.items[0]?.title) || "Order Item";
        let rightBadge = "";
        if (row.remainingMs <= 0) {
            rightBadge = `<button type="button" onclick="window.releaseMaturedEscrowOrder('${row.key}', window.__sellerState.ordersCache['${row.key}'])" class="bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-black text-[10px] px-2.5 py-1 rounded-lg cursor-pointer shadow">${t("escrow_ready_btn")}</button>`;
        } else {
            const hrsTotal = Math.ceil(row.remainingMs / (1000 * 60 * 60));
            const days = Math.floor(hrsTotal / 24);
            const hrs = hrsTotal % 24;
            const cdTxt = days > 0 ? `${days}d ${hrs}h left` : `${hrs}h left`;
            rightBadge = `<span class="bg-blue-500/15 border border-blue-500/30 text-blue-300 font-mono font-black text-[10px] px-2 py-0.5 rounded-lg">${cdTxt}</span>`;
        }
        return `
            <div class="bg-slate-950 p-3 rounded-xl border border-slate-800 space-y-1.5 text-left">
                <div class="flex justify-between items-center gap-2">
                    <span class="text-[11px] font-mono font-bold text-amber-400">#${row.o.orderId || row.key.slice(-6)}</span>
                    ${rightBadge}
                </div>
                <p class="text-[11px] text-white font-bold truncate">${title}</p>
                <div class="flex justify-between items-center pt-1 border-t border-slate-900 text-[10px] font-mono">
                    <span class="text-slate-400">Release: <strong class="text-slate-200">${relDateStr}</strong></span>
                    <span class="text-emerald-400 font-black text-xs">₹${row.heldAmt.toFixed(2)}</span>
                </div>
            </div>`;
    }).join("");
};

// =========================================================================
// 11. DATE-WISE SALES, COMMISSION & NET PROFIT REPORT (ON-DEMAND)
// =========================================================================
window.__activeReportRange = "7d";

window.openFullScreenAnalyticsReportModal = function(e) {
    if (e) e.preventDefault();
    const modal = document.getElementById("fullScreenAnalyticsReportModal");
    if (modal) {
        modal.classList.remove("hidden");
        history.pushState({ modal: "fullScreenAnalyticsReportModal" }, "");
    }
    if (!S.listenerState.ordersBound) {
        const listEl = document.getElementById("analyticsDailyBreakdownList");
        if (listEl) listEl.innerHTML = `<p class="text-xs text-amber-400 text-center py-8 animate-pulse">রিপোর্ট লোড হচ্ছে...</p>`;
        window.ensureSellerOrdersLoaded(false, () => window.renderSellerAnalyticsReport());
    } else {
        window.renderSellerAnalyticsReport();
    }
};

window.switchSellerReportRange = function(rangeKey) {
    window.__activeReportRange = rangeKey || "7d";
    const customBox = document.getElementById("reportCustomDateBox");
    if (customBox) customBox.classList.toggle("hidden", rangeKey !== "custom");

    document.querySelectorAll(".report-range-pill").forEach(btn => {
        const active = btn.getAttribute("data-range") === window.__activeReportRange;
        btn.className = active
            ? "report-range-pill flex-1 py-2 rounded-lg text-[10px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 cursor-pointer transition"
            : "report-range-pill flex-1 py-2 rounded-lg text-[10px] font-bold bg-slate-900 text-slate-400 border border-slate-800 hover:text-white cursor-pointer transition";
    });
    window.renderSellerAnalyticsReport();
};

window.renderSellerAnalyticsReport = function() {
    const range = window.__activeReportRange || "7d";
    const now = new Date();
    let startTs = 0;
    let endTs = Date.now() + 86400000;

    if (range === "7d") {
        startTs = Date.now() - (7 * 24 * 60 * 60 * 1000);
    } else if (range === "month") {
        startTs = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    } else if (range === "custom") {
        const fVal = document.getElementById("reportFromDate")?.value;
        const tVal = document.getElementById("reportToDate")?.value;
        if (fVal) startTs = new Date(fVal + "T00:00:00").getTime();
        if (tVal) endTs = new Date(tVal + "T23:59:59").getTime();
    }

    let grossSales = 0;
    let totalDeliveryTatkal = 0;
    let totalCommission = 0;
    let totalPenalties = 0;
    let totalNetProfit = 0;
    let deliveredCnt = 0;
    let cancelRetCnt = 0;
    const dailyMap = {};

    const sDeliveryFee = S.profile.deliveryFee || 10;

    Object.values(S.ordersCache || {}).forEach(o => {
        if (!o) return;
        const ts = Number(o.timestamp || o.createdAt || 0);
        if (ts && (ts < startTs || ts > endTs)) return;

        const st = String(o.status || "Pending");
        if (st === "Awaiting Payment") return;

        const gross = parseFloat(o.grandTotal || o.price || 0);
        const tatkalFee = getOrderTatkalMeta(o).fee;
        const dateKey = ts ? new Date(ts).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "Unknown";
        const sortTs = ts ? new Date(new Date(ts).toDateString()).getTime() : 0;

        if (!dailyMap[dateKey]) {
            dailyMap[dateKey] = { dateKey, sortTs, count: 0, gross: 0, net: 0 };
        }

        if (st === "Delivered" || st === "Replacement Delivered") {
            deliveredCnt++;
            const baseNet = Math.max(0, gross - sDeliveryFee - tatkalFee);
            const comm = baseNet * S.dynamicCommissionRate;
            const extraRepFee = st === "Replacement Delivered" ? sDeliveryFee : 0;
            const netPayout = Math.max(0, baseNet - comm - extraRepFee);

            grossSales += gross;
            totalDeliveryTatkal += (sDeliveryFee + tatkalFee);
            totalCommission += comm;
            totalPenalties += extraRepFee;
            totalNetProfit += netPayout;

            dailyMap[dateKey].count++;
            dailyMap[dateKey].gross += gross;
            dailyMap[dateKey].net += netPayout;
        } else if (st.includes("Return") || st === "Picked Up Successfully") {
            cancelRetCnt++;
            let returnPickupCharge = 40;
            if (S.profile.logisticRoutes && Array.isArray(S.profile.logisticRoutes)) {
                const orderPincode = o.shippingAddress?.pincode?.trim() || "";
                let matchedRoute = S.profile.logisticRoutes.find(r => r.pincode && r.pincode.trim() === orderPincode)
                    || S.profile.logisticRoutes.find(r => r.pincode && r.pincode.trim().toLowerCase() === "all");
                if (matchedRoute) {
                    const pWeight = parseFloat(o.weight || 0.5);
                    returnPickupCharge = pWeight <= 3 ? parseFloat(matchedRoute.returnFee_0_3kg || 0) : parseFloat(matchedRoute.returnFee_above_3kg || 0);
                }
            }
            const pen = sDeliveryFee + returnPickupCharge;
            totalPenalties += pen;
            totalNetProfit -= pen;
            dailyMap[dateKey].net -= pen;
        } else if (st === "Cancelled" || st === "Failed" || st === "Unsuccessful") {
            cancelRetCnt++;
        }
    });

    const fmt = (v) => "₹" + Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
    setTxt("repGrossSales", fmt(grossSales));
    setTxt("repAdminComm", "-" + fmt(totalCommission));
    setTxt("repDelTatkal", "-" + fmt(totalDeliveryTatkal));
    setTxt("repPenalties", "-" + fmt(totalPenalties));
    setTxt("repNetProfit", (totalNetProfit < 0 ? "-" : "") + fmt(Math.abs(totalNetProfit)));
    setTxt("repDeliveredCnt", String(deliveredCnt));
    setTxt("repCancelRetCnt", String(cancelRetCnt));

    const netEl = document.getElementById("repNetProfit");
    if (netEl) netEl.className = totalNetProfit >= 0 ? "text-lg font-mono font-black text-emerald-400 mt-0.5" : "text-lg font-mono font-black text-rose-400 mt-0.5";

    const listEl = document.getElementById("analyticsDailyBreakdownList");
    if (!listEl) return;
    const rows = Object.values(dailyMap).filter(r => r.count > 0 || r.net !== 0).sort((a, b) => b.sortTs - a.sortTs);
    if (rows.length === 0) {
        listEl.innerHTML = `<p class="text-xs text-slate-500 text-center py-6">এই সময়সীমায় কোনো সেটেলড অর্ডার পাওয়া যায়নি।</p>`;
        return;
    }
    listEl.innerHTML = rows.map(r => `
        <div class="bg-slate-950 p-3 rounded-xl border border-slate-800 flex items-center justify-between text-xs font-mono">
            <div>
                <p class="text-white font-bold">${r.dateKey}</p>
                <p class="text-[10px] text-slate-400">${r.count} Delivered • Gross: ₹${r.gross.toFixed(0)}</p>
            </div>
            <span class="font-black text-sm ${r.net >= 0 ? "text-emerald-400" : "text-rose-400"}">${r.net >= 0 ? "+" : "-"}₹${Math.abs(r.net).toFixed(2)}</span>
        </div>`).join("");
};
