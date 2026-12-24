importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.8.0/firebase-messaging-compat.js");

firebase.initializeApp({
    apiKey: "AIzaSyAtnQgcpMVySqEQcdZOu5guqFUYqkAb3H8",
    authDomain: "bazaar-d7325.firebaseapp.com",
    databaseURL: "https://bazaar-d7325-default-rtdb.firebaseio.com",
    projectId: "bazaar-d7325",
    storageBucket: "bazaar-d7325.firebasestorage.app",
    messagingSenderId: "995589376727",
    appId: "1:995589376727:web:343b1d4bfdf7b436817e92"
});

const messaging = firebase.messaging();

// Immediate PWA Service Worker activation
self.addEventListener("install", () => {
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil(self.clients.claim());
});

// 🔔 Rider Background Delivery & Tatkal Job Push Handler
messaging.onBackgroundMessage((payload) => {
    const data = payload?.data || {};
    const notif = payload?.notification || {};
    if (notif.title || notif.body) return;

    const isTatkal = String(data.isTatkal || data.deliveryTier || "").toUpperCase().includes("TATKAL");
    const orderId = data.orderId || "";
    const title = data.title || (isTatkal ? "⚡ Urgent Tatkal Delivery Assigned!" : "🛵 New Delivery Task Assigned!");
    const body = data.body || (orderId
        ? `Order #${orderId} আপনার অ্যাকাউন্টে অ্যাসাইন করা হয়েছে।`
        : "আপনার রাইডার অ্যাপে একটি নতুন ডেলিভারি টাস্ক এসেছে।");

    return self.registration.showNotification(title, {
        body,
        icon: data.icon || "https://res.cloudinary.com/uqeytcj8/image/upload/v1798092720/icon-192.png",
        badge: data.badge || "https://res.cloudinary.com/uqeytcj8/image/upload/v1798092720/icon-192.png",
        tag: orderId ? `rider_job_${orderId}` : "rider_new_job",
        renotify: true,
        requireInteraction: isTatkal,
        vibrate: isTatkal ? [300, 100, 300, 100, 400] : [200, 100, 200],
        data: { url: data.url || "./", orderId }
    });
});

self.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const targetUrl = (event.notification.data && event.notification.data.url) || "./";
    event.waitUntil(
        clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
            for (const client of list) {
                if ("focus" in client) return client.focus();
            }
            if (clients.openWindow) return clients.openWindow(targetUrl);
        })
    );
});
