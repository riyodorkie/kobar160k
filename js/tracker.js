// js/tracker.js
let riderProfile = null;
let eventMeta = { cot_hours: 12, start_time: null, gpx_data: null };
let riderMap = null;
let userMarker = null;
let gpxRouteCoords = [];
let watchId = null;
let isTracking = false;
let wakeLock = null;

let totalDistanceKm = 0;
let lastPosition = null;
let startTrackingTime = null;
let lastSentTimestamp = 0;

const OFFLINE_STORAGE_KEY = 'kobar_160k_offline_logs';

document.addEventListener('DOMContentLoaded', async () => {
    const savedRider = localStorage.getItem('kobar_rider_session');
    if (savedRider) {
        riderProfile = JSON.parse(savedRider);
        await enterTrackerMode();
    }
    window.addEventListener('online', syncOfflineQueue);
});

// 1. Login Rider memakai Nomor BIB & WA
document.getElementById('rider-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bib = document.getElementById('login-bib').value.trim().toUpperCase();
    const phone = document.getElementById('login-phone').value.trim();

    const btn = document.getElementById('btn-rider-login');
    btn.disabled = true;
    btn.innerText = 'Memeriksa data...';

    try {
        const { data, error } = await supabaseClient
            .from('participants')
            .select('*')
            .eq('bib_number', bib)
            .eq('phone', phone)
            .single();

        if (error || !data) {
            alert('Kombinasi Nomor BIB dan WhatsApp tidak ditemukan.');
            return;
        }

        if (data.payment_status !== 'verified') {
            alert('Status pembayaran Anda masih PENDING. Hubungi panitia untuk verifikasi sebelum memulai.');
            return;
        }

        riderProfile = data;
        localStorage.setItem('kobar_rider_session', JSON.stringify(data));
        await enterTrackerMode();
    } finally {
        btn.disabled = false;
        btn.innerText = 'Masuk & Siapkan GPS';
    }
});

// 2. Masuk ke Layar Tracker & Muat GPX Panitia
async function enterTrackerMode() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('tracker-view').classList.remove('hidden');

    document.getElementById('hud-bib').innerText = riderProfile.bib_number;
    document.getElementById('hud-name').innerText = riderProfile.full_name;

    const { data: settings } = await supabaseClient.from('event_settings').select('*').eq('id', 1).single();
    if (settings) {
        eventMeta = settings;
    }

    initRiderMap();
    updateOfflineBadge();
}

function initRiderMap() {
    riderMap = L.map('rider-map', { zoomControl: false }).setView([-2.6833, 111.6258], 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
    }).addTo(riderMap);

    if (eventMeta.gpx_data) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(eventMeta.gpx_data, 'text/xml');
        const trkpts = xmlDoc.getElementsByTagName('trkpt');
        for (let i = 0; i < trkpts.length; i++) {
            const lat = parseFloat(trkpts[i].getAttribute('lat'));
            const lon = parseFloat(trkpts[i].getAttribute('lon'));
            if (!isNaN(lat) && !isNaN(lon)) {
                gpxRouteCoords.push([lat, lon]);
            }
        }
        if (gpxRouteCoords.length > 0) {
            const poly = L.polyline(gpxRouteCoords, { color: '#10b981', weight: 4 }).addTo(riderMap);
            riderMap.fitBounds(poly.getBounds());
        }
    }
}

// 3. Mulai / Hentikan Pelacakan GPS + Screen Wake Lock
async function toggleTracking() {
    const btn = document.getElementById('btn-toggle-gps');

    if (!isTracking) {
        if (!('geolocation' in navigator)) {
            alert('Browser HP Anda tidak mendukung GPS.');
            return;
        }

        // Aktifkan Screen Wake Lock agar layar HP tidak otomatis mati
        try {
            if ('wakeLock' in navigator) {
                wakeLock = await navigator.wakeLock.request('screen');
            }
        } catch (err) {
            console.warn('WakeLock tidak aktif:', err);
        }

        startTrackingTime = eventMeta.start_time ? new Date(eventMeta.start_time).getTime() : Date.now();
        isTracking = true;
        btn.innerText = '⏹ HENTIKAN PELACAKAN';
        btn.classList.remove('bg-emerald-500', 'text-black');
        btn.classList.add('bg-rose-600', 'text-white');

        watchId = navigator.geolocation.watchPosition(onGpsUpdate, onGpsError, {
            enableHighAccuracy: true,
            maximumAge: 5000,
            timeout: 15000
        });
    } else {
        if (!confirm('Hentikan perekaman GPS?')) return;
        isTracking = false;
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        if (wakeLock) wakeLock.release();

        btn.innerText = '▶ LANJUTKAN REKAM GPS';
        btn.classList.remove('bg-rose-600', 'text-white');
        btn.classList.add('bg-emerald-500', 'text-black');
    }
}

// 4. Proses Setiap Pembaruan Koordinat GPS
async function onGpsUpdate(pos) {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const now = Date.now();

    // Update marker di peta HP peserta
    if (!userMarker) {
        userMarker = L.circleMarker([lat, lng], {
            radius: 8,
            color: '#ffffff',
            fillColor: '#38bdf8',
            fillOpacity: 1
        }).addTo(riderMap);
    } else {
        userMarker.setLatLng([lat, lng]);
    }
    riderMap.panTo([lat, lng]);

    // Hitung penambahan jarak (filter noise GPS < 5 meter)
    if (lastPosition) {
        const deltaKm = haversineKm(lastPosition.lat, lastPosition.lng, lat, lng);
        if (deltaKm >= 0.005 && deltaKm < 2.0) {
            totalDistanceKm += deltaKm;
        }
    }
    lastPosition = { lat, lng };

    // Cek apakah keluar jalur GPX (> 200 meter)
    checkOffRoute(lat, lng);

    // Hitung Kecepatan Rata-rata & ETA
    const elapsedHours = Math.max((now - startTrackingTime) / 3600000, 0.01);
    const avgSpeed = totalDistanceKm / elapsedHours;
    const remainingKm = Math.max(160 - totalDistanceKm, 0);

    let etaIso = null;
    let etaText = '--:-- WIB';
    if (avgSpeed > 1) {
        const remainingHours = remainingKm / avgSpeed;
        const etaDate = new Date(now + remainingHours * 3600000);
        etaIso = etaDate.toISOString();
        etaText = etaDate.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB';
    }

    // Tentukan status COT (Target 160km / 12 jam = 13.33 km/j)
    let statusCot = 'safe';
    const cotPill = document.getElementById('hud-cot-pill');
    if (totalDistanceKm > 1 && avgSpeed < 13.3) {
        statusCot = 'critical';
        cotPill.className = 'px-3 py-1.5 rounded-xl bg-rose-500/20 text-rose-400 text-xs font-black';
        cotPill.innerText = 'RAWAN COT';
    } else if (totalDistanceKm > 1 && avgSpeed < 15.0) {
        statusCot = 'warning';
        cotPill.className = 'px-3 py-1.5 rounded-xl bg-amber-500/20 text-amber-400 text-xs font-black';
        cotPill.innerText = 'WASPADA COT';
    } else {
        cotPill.className = 'px-3 py-1.5 rounded-xl bg-emerald-500/20 text-emerald-400 text-xs font-black';
        cotPill.innerText = 'PACE AMAN';
    }

    // Perbarui layar HP peserta
    document.getElementById('hud-dist').innerText = totalDistanceKm.toFixed(1);
    document.getElementById('hud-speed').innerText = avgSpeed.toFixed(1);
    document.getElementById('hud-eta').innerText = etaText;

    // Kirim data ke server setiap 20 detik (hemat baterai & kuota)
    if (now - lastSentTimestamp >= 20000) {
        lastSentTimestamp = now;
        const logPayload = {
            bib_number: riderProfile.bib_number,
            lat: lat,
            lng: lng,
            distance_km: Number(totalDistanceKm.toFixed(2)),
            avg_speed_kmh: Number(avgSpeed.toFixed(2)),
            eta_timestamp: etaIso,
            status_cot: statusCot,
            recorded_at: new Date(now).toISOString()
        };
        await sendOrQueueLog(logPayload);
    }
}

function onGpsError(err) {
    console.warn('GPS Error:', err.message);
}

// 5. Kirim ke Supabase atau Simpan ke Memori Offline jika Blank Spot
async function sendOrQueueLog(payload) {
    const syncEl = document.getElementById('sync-status');
    try {
        if (!navigator.onLine) throw new Error('Offline');
        const { error } = await supabaseClient.from('tracking_logs').insert([payload]);
        if (error) throw error;

        syncEl.className = 'text-[11px] font-bold text-emerald-400';
        syncEl.innerText = '● Online Terhubung';
        await syncOfflineQueue();
    } catch (e) {
        syncEl.className = 'text-[11px] font-bold text-amber-400';
        syncEl.innerText = '● Mode Offline (Disimpan)';
        saveToOfflineQueue(payload);
    }
}

function saveToOfflineQueue(payload) {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || '[]');
    queue.push(payload);
    localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(queue));
    updateOfflineBadge();
}

async function syncOfflineQueue() {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || '[]');
    if (queue.length === 0) return;

    const { error } = await supabaseClient.from('tracking_logs').insert(queue);
    if (!error) {
        localStorage.removeItem(OFFLINE_STORAGE_KEY);
        updateOfflineBadge();
    }
}

function updateOfflineBadge() {
    const queue = JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || '[]');
    document.getElementById('offline-queue-badge').innerText = `Antrean offline: ${queue.length} titik`;
}

// 6. Rumus Jarak Haversine & Deteksi Keluar Jalur GPX
function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function checkOffRoute(lat, lng) {
    if (gpxRouteCoords.length === 0) return;
    let minDistKm = Infinity;
    for (let i = 0; i < gpxRouteCoords.length; i += 3) {
        const d = haversineKm(lat, lng, gpxRouteCoords[i][0], gpxRouteCoords[i][1]);
        if (d < minDistKm) minDistKm = d;
    }
    const alertEl = document.getElementById('offroute-alert');
    if (minDistKm > 0.25) {
        alertEl.classList.remove('hidden');
    } else {
        alertEl.classList.add('hidden');
    }
}
