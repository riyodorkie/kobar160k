// js/tracker.js
let riderProfile = null;
let eventMeta = { cot_hours: 12, start_time: null, gpx_data: null };
let riderMap = null;
let userMarker = null;
let peerMarkers = {};
let participantsNameMap = {};
let gpxRouteCoords = [];
let watchId = null;
let isTracking = false;
let wakeLock = null;
let syncIntervalId = null;
let isSyncing = false;

let totalDistanceKm = 0;
let lastPosition = null;
let startTrackingTime = null;
let lastSavedTimestamp = 0;

const OFFLINE_STORAGE_KEY = 'kobar_160k_offline_logs';
const PROGRESS_STATE_KEY = 'kobar_160k_rider_progress';

document.addEventListener('DOMContentLoaded', async () => {
    const savedRider = localStorage.getItem('kobar_rider_session');
    if (savedRider) {
        riderProfile = JSON.parse(savedRider);
        await enterTrackerMode();
    }

    // Pemicu otomatis saat sinyal internet kembali tersambung
    window.addEventListener('online', () => {
        syncOfflineQueue();
    });

    // Pemicu otomatis saat layar HP dibuka kembali / tab aktif
    document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'visible') {
            if (isTracking && 'wakeLock' in navigator) {
                try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
            }
            syncOfflineQueue();
        }
    });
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

// 2. Masuk ke Layar Tracker, Muat GPX Panitia & Pulihkan Progres Lokal
async function enterTrackerMode() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('tracker-view').classList.remove('hidden');

    document.getElementById('hud-bib').innerText = riderProfile.bib_number;
    document.getElementById('hud-name').innerText = riderProfile.full_name;

    // Pulihkan jarak tempuh terakhir jika browser sempat tertutup/refresh
    restoreProgressState();

    const { data: settings } = await supabaseClient.from('event_settings').select('*').eq('id', 1).single();
    if (settings) {
        eventMeta = settings;
    }

    await loadParticipantsDirectory();
    initRiderMap();
    updateOfflineBadge();

    // Jalankan mesin sinkronisasi otomatis setiap 10 detik (untuk menyapu antrean blank spot)
    if (!syncIntervalId) {
        syncIntervalId = setInterval(syncOfflineQueue, 10000);
    }

    await syncOfflineQueue();
    await refreshPeerRiders();
    subscribePeerUpdates();
}

function restoreProgressState() {
    try {
        const raw = localStorage.getItem(PROGRESS_STATE_KEY);
        if (!raw) return;
        const state = JSON.parse(raw);
        if (state && state.bib_number === riderProfile.bib_number) {
            totalDistanceKm = Number(state.totalDistanceKm || 0);
            lastPosition = state.lastPosition || null;
            startTrackingTime = state.startTrackingTime || null;
            document.getElementById('hud-dist').innerText = totalDistanceKm.toFixed(1);
        }
    } catch (e) {}
}

function saveProgressState() {
    if (!riderProfile) return;
    localStorage.setItem(PROGRESS_STATE_KEY, JSON.stringify({
        bib_number: riderProfile.bib_number,
        totalDistanceKm,
        lastPosition,
        startTrackingTime
    }));
}

async function loadParticipantsDirectory() {
    try {
        const { data } = await supabaseClient.from('participants').select('bib_number, full_name');
        if (data) {
            participantsNameMap = {};
            data.forEach(p => {
                participantsNameMap[p.bib_number] = p.full_name;
            });
        }
    } catch (e) {}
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

        try {
            if ('wakeLock' in navigator) {
                wakeLock = await navigator.wakeLock.request('screen');
            }
        } catch (err) {
            console.warn('WakeLock tidak aktif:', err);
        }

        if (!startTrackingTime) {
            startTrackingTime = eventMeta.start_time ? new Date(eventMeta.start_time).getTime() : Date.now();
        }
        saveProgressState();

        isTracking = true;
        btn.innerText = '⏹ HENTIKAN PELACAKAN';
        btn.classList.remove('bg-emerald-500', 'text-black');
        btn.classList.add('bg-rose-600', 'text-white');

        watchId = navigator.geolocation.watchPosition(onGpsUpdate, onGpsError, {
            enableHighAccuracy: true,
            maximumAge: 3000,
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

// 4. Proses Setiap Pembaruan Koordinat GPS (Offline-First)
async function onGpsUpdate(pos) {
    const lat = pos.coords.latitude;
    const lng = pos.coords.longitude;
    const now = Date.now();

    if (!userMarker) {
        userMarker = L.circleMarker([lat, lng], {
            radius: 8,
            color: '#ffffff',
            fillColor: '#38bdf8',
            fillOpacity: 1
        }).bindPopup(`<b>Saya (${riderProfile.bib_number})</b>`).addTo(riderMap);
    } else {
        userMarker.setLatLng([lat, lng]);
    }
    riderMap.panTo([lat, lng]);

    // Hitung jarak dari satelit GPS (bekerja penuh meski tanpa sinyal seluler)
    if (lastPosition) {
        const deltaKm = haversineKm(lastPosition.lat, lastPosition.lng, lat, lng);
        if (deltaKm >= 0.005 && deltaKm < 2.0) {
            totalDistanceKm += deltaKm;
        }
    }
    lastPosition = { lat, lng };
    saveProgressState();

    checkOffRoute(lat, lng);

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

    document.getElementById('hud-dist').innerText = totalDistanceKm.toFixed(1);
    document.getElementById('hud-speed').innerText = avgSpeed.toFixed(1);
    document.getElementById('hud-eta').innerText = etaText;

    // Rekam titik setiap 15 detik ke antrean lokal terlebih dahulu (dijamin tidak hilang)
    if (now - lastSavedTimestamp >= 15000) {
        lastSavedTimestamp = now;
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
        saveToOfflineQueue(logPayload);
        await syncOfflineQueue();
    }
}

function onGpsError(err) {
    console.warn('GPS Error:', err.message);
}

// 5. Sistem Antrean Offline & Auto-Sync Tahan Blank Spot (Batching + Timeout Cepat)
function getOfflineQueue() {
    try {
        return JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || '[]');
    } catch (e) {
        return [];
    }
}

function saveToOfflineQueue(payload) {
    const queue = getOfflineQueue();
    queue.push(payload);
    // Batasi maksimal 2.500 titik (~10 jam offline) agar memori HP tetap ringan
    if (queue.length > 2500) {
        queue.shift();
    }
    localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(queue));
    updateOfflineBadge();
}

async function syncOfflineQueue() {
    const syncEl = document.getElementById('sync-status');
    const queue = getOfflineQueue();

    if (isSyncing) return;

    // Jika HP tidak punya sinyal internet sama sekali
    if (!navigator.onLine) {
        if (syncEl) {
            syncEl.className = 'text-[11px] font-bold text-amber-400';
            syncEl.innerText = '● Blank Spot (Rekam Lokal Aktif)';
        }
        updateOfflineBadge();
        return;
    }

    if (queue.length === 0) {
        if (syncEl) {
            syncEl.className = 'text-[11px] font-bold text-emerald-400';
            syncEl.innerText = '● Online Terhubung';
        }
        return;
    }

    isSyncing = true;
    try {
        // Kirim bertahap per 50 titik (batch) agar sinyal lemah/E/3G tidak timeout
        const batch = queue.slice(0, 50);

        const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Sinyal lemah / Timeout')), 8000)
        );

        const insertPromise = supabaseClient.from('tracking_logs').insert(batch);
        const { error } = await Promise.race([insertPromise, timeoutPromise]);

        if (error) throw error;

        // Hapus titik yang sudah berhasil terkirim dari antrean lokal
        const remaining = getOfflineQueue().slice(batch.length);
        localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(remaining));
        updateOfflineBadge();

        if (syncEl) {
            syncEl.className = 'text-[11px] font-bold text-emerald-400';
            syncEl.innerText = remaining.length > 0
                ? `● Mengirim sisa (${remaining.length})...`
                : '● Online Terhubung';
        }

        // Jika masih ada sisa antrean panjang, langsung lanjut kirim batch berikutnya
        if (remaining.length > 0) {
            isSyncing = false;
            return syncOfflineQueue();
        } else {
            await refreshPeerRiders();
        }
    } catch (e) {
        // Sinyal putus-putus atau server belum merespons: simpan aman & coba lagi 10 detik kemudian
        if (syncEl) {
            syncEl.className = 'text-[11px] font-bold text-amber-400';
            syncEl.innerText = '● Sinyal Lemah (Antre Kirim)';
        }
    } finally {
        isSyncing = false;
    }
}

function updateOfflineBadge() {
    const queue = getOfflineQueue();
    const badgeEl = document.getElementById('offline-queue-badge');
    if (badgeEl) {
        badgeEl.innerText = queue.length > 0
            ? `Antrean tersimpan: ${queue.length} titik (menunggu sinyal)`
            : `Semua titik terkirim ke panitia`;
    }
}

// 6. Muat Posisi, Jarak & ETA Rider Lain (Live Radar Peserta)
async function refreshPeerRiders() {
    if (!navigator.onLine) return;
    try {
        const { data } = await supabaseClient
            .from('tracking_logs')
            .select('*')
            .order('recorded_at', { ascending: false })
            .limit(300);

        if (!data) return;

        const latestByBib = {};
        data.forEach(log => {
            if (!latestByBib[log.bib_number]) {
                latestByBib[log.bib_number] = log;
            }
        });

        const logs = Object.values(latestByBib);
        logs.sort((a, b) => Number(b.distance_km) - Number(a.distance_km));

        document.getElementById('rider-active-count').innerText = `${logs.length} Aktif`;
        const tbody = document.getElementById('rider-leaderboard-body');

        if (logs.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" class="py-6 text-center text-slate-500 text-[11px]">Belum ada sinyal GPS dari peserta lain.</td></tr>';
            return;
        }

        tbody.innerHTML = logs.map((log, index) => {
            const isMe = riderProfile && log.bib_number === riderProfile.bib_number;
            const name = participantsNameMap[log.bib_number] || 'Peserta';
            const dist = Number(log.distance_km || 0).toFixed(1);
            const speed = Number(log.avg_speed_kmh || 0).toFixed(1);
            const etaStr = log.eta_timestamp
                ? new Date(log.eta_timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
                : '--:--';

            let gapBadge = '';
            if (isMe) {
                gapBadge = '<span class="text-[10px] text-sky-400 font-bold">Posisi Anda</span>';
            } else if (lastPosition) {
                const directDistKm = haversineKm(lastPosition.lat, lastPosition.lng, log.lat, log.lng);
                const gapText = directDistKm < 1
                    ? `${Math.round(directDistKm * 1000)} m dari Anda`
                    : `${directDistKm.toFixed(1)} km dari Anda`;
                const isNearby = directDistKm <= 2.0;
                gapBadge = `<span class="text-[10px] ${isNearby ? 'text-amber-400 font-bold' : 'text-slate-400'}">${gapText}</span>`;
            }

            if (!isMe && riderMap) {
                const peerIcon = L.divIcon({
                    className: '',
                    html: `<div class="peer-marker">${log.bib_number}</div>`
                });
                if (peerMarkers[log.bib_number]) {
                    peerMarkers[log.bib_number].setLatLng([log.lat, log.lng]);
                } else {
                    peerMarkers[log.bib_number] = L.marker([log.lat, log.lng], { icon: peerIcon })
                        .bindPopup(`<b>${log.bib_number} - ${name}</b><br>Jarak tempuh: ${dist} km<br>Speed: ${speed} km/j`)
                        .addTo(riderMap);
                }
            }

            let speedColor = 'text-emerald-400';
            if (log.status_cot === 'warning') speedColor = 'text-amber-400';
            if (log.status_cot === 'critical') speedColor = 'text-rose-400';

            return `
                <tr class="${isMe ? 'bg-emerald-500/10' : 'hover:bg-zinc-900/60'} cursor-pointer" onclick="focusPeerRider('${log.bib_number}', ${log.lat}, ${log.lng})">
                    <td class="py-2.5 px-1.5">
                        <div class="font-black ${isMe ? 'text-sky-400' : 'text-emerald-400'}">#${index + 1} ${log.bib_number}</div>
                        <div class="text-[11px] text-white truncate max-w-[95px]">${name}</div>
                    </td>
                    <td class="py-2.5 px-1.5">
                        <div class="font-bold text-white">${dist} km</div>
                        <div>${gapBadge}</div>
                    </td>
                    <td class="py-2.5 px-1.5 font-semibold ${speedColor}">${speed} <span class="text-[10px]">km/j</span></td>
                    <td class="py-2.5 px-1.5 font-bold text-slate-200">${etaStr}</td>
                </tr>
            `;
        }).join('');
    } catch (e) {}
}

function subscribePeerUpdates() {
    supabaseClient
        .channel('rider-peer-channel')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tracking_logs' }, () => {
            refreshPeerRiders();
        })
        .subscribe();
}

function focusPeerRider(bib, lat, lng) {
    if (riderMap) {
        riderMap.setView([lat, lng], 15);
        if (peerMarkers[bib]) peerMarkers[bib].openPopup();
    }
}

// 7. Rumus Jarak Haversine & Deteksi Keluar Jalur GPX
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
