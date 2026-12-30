// js/admin.js
let liveMap = null;
let gpxMap = null;
let routePolylineLive = null;
let routePolylinePreview = null;
let riderMarkers = {};
let cpMarkersLive = [];
let cpMarkersPreview = [];
let eventSettings = {};
let participantsMap = {};

// Koordinat default Pangkalan Bun, Kotawaringin Barat
const KOBAR_CENTER = [-2.6833, 111.6258];

document.addEventListener('DOMContentLoaded', async () => {
    initMaps();
    await loadSettings();
    await loadAdminParticipants();
    await loadCheckpoints();
    await refreshLiveTracking();
    subscribeRealtimeLogs();
});

// 1. Inisialisasi Peta Leaflet (CARTO Basemaps - 100% Gratis Tanpa API Key)
function initMaps() {
    liveMap = L.map('race-map').setView(KOBAR_CENTER, 11);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
        subdomains: 'abcd',
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap &copy; CARTO'
    }).addTo(liveMap);

    gpxMap = L.map('gpx-preview-map').setView(KOBAR_CENTER, 11);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
        subdomains: 'abcd',
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap &copy; CARTO'
    }).addTo(gpxMap);

    // Klik peta di Tab GPX untuk otomatis mengisi koordinat Checkpoint
    gpxMap.on('click', (e) => {
        document.getElementById('cp_lat').value = e.latlng.lat.toFixed(6);
        document.getElementById('cp_lng').value = e.latlng.lng.toFixed(6);
    });
}

// 2. Navigasi Antar Tab Panitia
function switchTab(tabName) {
    ['live', 'gpx', 'payments'].forEach(t => {
        document.getElementById(`tab-${t}`).classList.add('hidden');
        const btn = document.getElementById(`tab-btn-${t}`);
        btn.classList.remove('bg-emerald-500', 'text-slate-950');
        btn.classList.add('bg-slate-900', 'text-slate-300');
    });

    document.getElementById(`tab-${tabName}`).classList.remove('hidden');
    const activeBtn = document.getElementById(`tab-btn-${tabName}`);
    activeBtn.classList.remove('bg-slate-900', 'text-slate-300');
    activeBtn.classList.add('bg-emerald-500', 'text-slate-950');

    if (tabName === 'live' && liveMap) setTimeout(() => liveMap.invalidateSize(), 150);
    if (tabName === 'gpx' && gpxMap) setTimeout(() => gpxMap.invalidateSize(), 150);
}

// 3. Muat Pengaturan Event & Gambar Rute GPX jika sudah ada
async function loadSettings() {
    const { data } = await supabaseClient.from('event_settings').select('*').eq('id', 1).single();
    if (!data) return;

    eventSettings = data;
    document.getElementById('set-event-name').value = data.event_name || '';
    document.getElementById('set-ticket-price').value = data.ticket_price || 150000;
    document.getElementById('set-cot-hours').value = data.cot_hours || 12;
    document.getElementById('lbl-cot-hours').innerText = data.cot_hours || 12;

    if (data.start_time) {
        const startDate = new Date(data.start_time);
        const cotEnd = new Date(startDate.getTime() + (data.cot_hours || 12) * 3600 * 1000);
        document.getElementById('lbl-start-status').innerHTML =
            `Flag Off: <span class="text-emerald-400">${startDate.toLocaleTimeString('id-ID')}</span> • Batas COT: <span class="text-amber-400">${cotEnd.toLocaleTimeString('id-ID')}</span>`;
    }

    if (data.gpx_data) {
        renderGpxOnMaps(data.gpx_data);
        document.getElementById('gpx-status-msg').innerText = '✓ File GPX aktif dan terpasang di peta.';
    }
}

// 4. Parse & Gambar Rute GPX ke Peta
function renderGpxOnMaps(gpxText) {
    const parser = new DOMParser();
    const xmlDoc = parser.parseFromString(gpxText, 'text/xml');
    const trkpts = xmlDoc.getElementsByTagName('trkpt');
    const latlngs = [];

    for (let i = 0; i < trkpts.length; i++) {
        const lat = parseFloat(trkpts[i].getAttribute('lat'));
        const lon = parseFloat(trkpts[i].getAttribute('lon'));
        if (!isNaN(lat) && !isNaN(lon)) {
            latlngs.push([lat, lon]);
        }
    }

    if (latlngs.length === 0) return;

    if (routePolylineLive) liveMap.removeLayer(routePolylineLive);
    if (routePolylinePreview) gpxMap.removeLayer(routePolylinePreview);

    routePolylineLive = L.polyline(latlngs, { color: '#10b981', weight: 4, opacity: 0.8 }).addTo(liveMap);
    routePolylinePreview = L.polyline(latlngs, { color: '#059669', weight: 4 }).addTo(gpxMap);

    liveMap.fitBounds(routePolylineLive.getBounds(), { padding: [20, 20] });
    gpxMap.fitBounds(routePolylinePreview.getBounds(), { padding: [20, 20] });
}

// 5. Upload File GPX ke Database
async function uploadGpxFile() {
    const fileInput = document.getElementById('gpx-file-input');
    const file = fileInput.files[0];
    if (!file) {
        alert('Pilih file .gpx terlebih dahulu.');
        return;
    }

    const btn = document.getElementById('btn-save-gpx');
    btn.disabled = true;
    btn.innerText = 'Memproses GPX...';

    try {
        const gpxText = await file.text();
        if (!gpxText.includes('<trkpt')) {
            throw new Error('Format file GPX tidak valid atau tidak memiliki titik koordinat (<trkpt>).');
        }

        const { error } = await supabaseClient
            .from('event_settings')
            .update({ gpx_data: gpxText })
            .eq('id', 1);

        if (error) throw error;

        renderGpxOnMaps(gpxText);
        document.getElementById('gpx-status-msg').innerText = `✓ Rute "${file.name}" berhasil disimpan!`;
        alert('Rute GPX berhasil diunggah dan ditampilkan di peta.');
    } catch (err) {
        alert('Gagal mengunggah GPX: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Simpan & Terapkan Rute GPX';
    }
}

// 6. Kelola Titik Checkpoint (CP)
document.getElementById('cp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
        cp_name: document.getElementById('cp_name').value.trim(),
        km_mark: parseFloat(document.getElementById('km_mark').value),
        cot_minutes: parseInt(document.getElementById('cot_minutes').value) || null,
        lat: parseFloat(document.getElementById('cp_lat').value),
        lng: parseFloat(document.getElementById('cp_lng').value)
    };

    const { error } = await supabaseClient.from('checkpoints').insert([payload]);
    if (error) {
        alert('Gagal menyimpan checkpoint: ' + error.message);
        return;
    }

    document.getElementById('cp-form').reset();
    await loadCheckpoints();
});

async function loadCheckpoints() {
    const { data } = await supabaseClient.from('checkpoints').select('*').order('km_mark', { ascending: true });
    cpMarkersLive.forEach(m => liveMap.removeLayer(m));
    cpMarkersPreview.forEach(m => gpxMap.removeLayer(m));
    cpMarkersLive = [];
    cpMarkersPreview = [];

    const listEl = document.getElementById('cp-list');
    if (!data || data.length === 0) {
        listEl.innerHTML = '<p class="text-slate-500">Belum ada checkpoint ditambahkan.</p>';
        return;
    }

    listEl.innerHTML = data.map(cp => {
        const m1 = L.circleMarker([cp.lat, cp.lng], { radius: 7, color: '#38bdf8', fillOpacity: 0.9 })
            .bindPopup(`<b>${cp.cp_name}</b><br>KM ${cp.km_mark}`).addTo(liveMap);
        const m2 = L.marker([cp.lat, cp.lng])
            .bindPopup(`<b>${cp.cp_name}</b><br>KM ${cp.km_mark}`).addTo(gpxMap);
        cpMarkersLive.push(m1);
        cpMarkersPreview.push(m2);

        return `
            <div class="flex justify-between items-center bg-slate-950 border border-slate-800 p-2.5 rounded-lg">
                <div>
                    <span class="font-bold text-sky-400">KM ${cp.km_mark}</span> — <span class="text-white font-semibold">${cp.cp_name}</span>
                </div>
                <button onclick="deleteCheckpoint('${cp.id}')" class="text-rose-400 hover:underline text-[11px]">Hapus</button>
            </div>
        `;
    }).join('');
}

async function deleteCheckpoint(id) {
    await supabaseClient.from('checkpoints').delete().eq('id', id);
    await loadCheckpoints();
}

// 7. Flag Off (Mulai Lomba)
async function triggerFlagOff() {
    if (!confirm('Mulai waktu lomba (Flag Off) sekarang untuk seluruh peserta?')) return;
    const nowIso = new Date().toISOString();
    await supabaseClient.from('event_settings').update({ start_time: nowIso }).eq('id', 1);
    await loadSettings();
    alert('Waktu Start Lomba telah tercatat!');
}

// 8. Pengaturan Event & Upload QRIS Statis
async function saveEventSettings() {
    const btn = document.getElementById('btn-save-settings');
    btn.disabled = true;
    btn.innerText = 'Menyimpan...';

    try {
        let qrisUrl = eventSettings.qris_image_url;
        const qrisFile = document.getElementById('set-qris-file').files[0];

        if (qrisFile) {
            const ext = qrisFile.name.split('.').pop();
            const path = `qris/qris-panitia-${Date.now()}.${ext}`;
            const { error: upErr } = await supabaseClient.storage.from('event-assets').upload(path, qrisFile);
            if (upErr) throw upErr;
            qrisUrl = supabaseClient.storage.from('event-assets').getPublicUrl(path).data.publicUrl;
        }

        const updates = {
            event_name: document.getElementById('set-event-name').value.trim(),
            ticket_price: parseInt(document.getElementById('set-ticket-price').value) || 150000,
            cot_hours: parseFloat(document.getElementById('set-cot-hours').value) || 12,
            qris_image_url: qrisUrl
        };

        const { error } = await supabaseClient.from('event_settings').update(updates).eq('id', 1);
        if (error) throw error;

        await loadSettings();
        alert('Pengaturan event & QRIS berhasil diperbarui!');
    } catch (err) {
        alert('Gagal menyimpan: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Simpan Pengaturan';
    }
}

// 9. Verifikasi Peserta & Pembayaran
async function loadAdminParticipants() {
    const { data } = await supabaseClient.from('participants').select('*').order('created_at', { ascending: true });
    const tbody = document.getElementById('admin-participants-body');
    if (!data || data.length === 0) {
        tbody.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-slate-500">Belum ada peserta mendaftar.</td></tr>';
        return;
    }

    participantsMap = {};
    tbody.innerHTML = data.map(p => {
        participantsMap[p.bib_number] = p;
        const proofHtml = p.payment_proof_url
            ? `<a href="${p.payment_proof_url}" target="_blank" class="text-sky-400 underline">Lihat Foto</a>`
            : `<span class="text-slate-500">Belum upload</span>`;

        const actionHtml = p.payment_status === 'verified'
            ? `<span class="px-2 py-1 rounded bg-emerald-500/20 text-emerald-400 font-bold">LUNAS</span>`
            : `<button onclick="verifyPayment('${p.id}')" class="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold px-2.5 py-1 rounded">Verifikasi</button>`;

        return `
            <tr>
                <td class="py-3 px-2 font-black text-emerald-400">${p.bib_number}</td>
                <td class="py-3 px-2">
                    <div class="font-bold text-white">${p.full_name}</div>
                    <div class="text-[11px] text-slate-400">${p.phone} • ${p.category}</div>
                </td>
                <td class="py-3 px-2 font-semibold text-white">Rp ${Number(p.unique_amount).toLocaleString('id-ID')}</td>
                <td class="py-3 px-2">${proofHtml}</td>
                <td class="py-3 px-2">${actionHtml}</td>
            </tr>
        `;
    }).join('');
}

async function verifyPayment(id) {
    if (!confirm('Konfirmasi bahwa pembayaran peserta ini sudah masuk mutasi?')) return;
    await supabaseClient.from('participants').update({ payment_status: 'verified' }).eq('id', id);
    await loadAdminParticipants();
}

// 10. Live Tracking Posisi, Speed & ETA Peserta
async function refreshLiveTracking() {
    const { data } = await supabaseClient
        .from('tracking_logs')
        .select('*')
        .order('recorded_at', { ascending: false })
        .limit(500);

    if (!data) return;

    // Ambil posisi terbaru per BIB
    const latestByBib = {};
    data.forEach(log => {
        if (!latestByBib[log.bib_number]) {
            latestByBib[log.bib_number] = log;
        }
    });

    updateLiveBoardAndMap(Object.values(latestByBib));
}

function subscribeRealtimeLogs() {
    supabaseClient
        .channel('live-tracking-channel')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tracking_logs' }, () => {
            refreshLiveTracking();
        })
        .subscribe();
}

function updateLiveBoardAndMap(logs) {
    // Urutkan berdasarkan jarak terjauh
    logs.sort((a, b) => Number(b.distance_km) - Number(a.distance_km));
    document.getElementById('active-riders-count').innerText = `${logs.length} Aktif`;

    const tbody = document.getElementById('leaderboard-body');
    if (logs.length === 0) {
        tbody.innerHTML = '<tr><td colspan="4" class="py-8 text-center text-slate-500">Belum ada sinyal GPS dari peserta.</td></tr>';
        return;
    }

    tbody.innerHTML = logs.map(log => {
        const rider = participantsMap[log.bib_number] || { full_name: 'Peserta' };
        const speed = Number(log.avg_speed_kmh || 0).toFixed(1);
        const dist = Number(log.distance_km || 0).toFixed(1);
        const etaStr = log.eta_timestamp
            ? new Date(log.eta_timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
            : '--:--';

        let colorClass = 'text-emerald-400';
        let markerExtra = '';
        if (log.status_cot === 'warning') {
            colorClass = 'text-amber-400';
            markerExtra = 'bib-warning';
        } else if (log.status_cot === 'critical') {
            colorClass = 'text-rose-400';
            markerExtra = 'bib-critical';
        }

        // Update Marker di Peta
        const icon = L.divIcon({
            className: '',
            html: `<div class="bib-marker ${markerExtra}">${log.bib_number}</div>`
        });

        if (riderMarkers[log.bib_number]) {
            riderMarkers[log.bib_number].setLatLng([log.lat, log.lng]).setIcon(icon);
        } else {
            riderMarkers[log.bib_number] = L.marker([log.lat, log.lng], { icon })
                .bindPopup(`<b>${log.bib_number} - ${rider.full_name}</b><br>Jarak: ${dist} km<br>Speed: ${speed} km/j<br>ETA: ${etaStr}`)
                .addTo(liveMap);
        }

        return `
            <tr class="hover:bg-slate-800/40 cursor-pointer" onclick="focusRider('${log.bib_number}')">
                <td class="py-2.5 px-2">
                    <div class="font-black ${colorClass}">${log.bib_number}</div>
                    <div class="text-[11px] text-slate-300 truncate max-w-[110px]">${rider.full_name}</div>
                </td>
                <td class="py-2.5 px-2 font-bold text-white">${dist} <span class="text-[10px] text-slate-400">km</span></td>
                <td class="py-2.5 px-2 font-semibold ${colorClass}">${speed} <span class="text-[10px]">km/j</span></td>
                <td class="py-2.5 px-2 font-bold text-slate-200">${etaStr}</td>
            </tr>
        `;
    }).join('');
}

function focusRider(bib) {
    const marker = riderMarkers[bib];
    if (marker && liveMap) {
        liveMap.setView(marker.getLatLng(), 14);
        marker.openPopup();
    }
}
