// js/app.js
let currentParticipant = null;
let eventConfig = {
    ticket_price: 150000,
    qris_image_url: null,
    cot_hours: 12,
    event_name: 'KOBAR ENDURANCE'
};

// Jalankan saat halaman dibuka
document.addEventListener('DOMContentLoaded', async () => {
    await loadEventSettings();
    await loadParticipantsList();
});

// 1. Ambil pengaturan event (Harga tiket, QRIS dari admin, COT)
async function loadEventSettings() {
    const { data, error } = await supabaseClient
        .from('event_settings')
        .select('*')
        .eq('id', 1)
        .single();

    if (data) {
        eventConfig = data;
        document.getElementById('nav-event-name').innerText = data.event_name || 'KOBAR 160K';
        document.getElementById('hero-cot').innerText = `${data.cot_hours || 12} Jam`;
        document.getElementById('stat-cot').innerText = data.cot_hours || 12;

        if (data.qris_image_url) {
            document.getElementById('qris-img').src = data.qris_image_url;
        }
    }
}

// 2. Muat daftar peserta & hitung kuota
async function loadParticipantsList() {
    const { data, error } = await supabaseClient
        .from('participants')
        .select('*')
        .order('created_at', { ascending: false });

    const listEl = document.getElementById('participants-list');
    if (error || !data) {
        listEl.innerHTML = '<p class="text-xs text-rose-400">Gagal memuat daftar peserta.</p>';
        return;
    }

    document.getElementById('stat-count').innerText = data.length;

    if (data.length === 0) {
        listEl.innerHTML = '<p class="text-xs text-slate-500 text-center py-4">Belum ada peserta terdaftar.</p>';
        return;
    }

    listEl.innerHTML = data.map(p => {
        const badge = p.payment_status === 'verified'
            ? '<span class="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-400 text-[10px] font-bold">LUNAS</span>'
            : '<span class="px-2 py-0.5 rounded bg-amber-500/20 text-amber-400 text-[10px] font-bold">PENDING</span>';

        return `
            <div class="flex items-center justify-between bg-slate-950 border border-slate-800/80 p-3 rounded-xl">
                <div>
                    <div class="flex items-center gap-2">
                        <span class="text-xs font-black text-emerald-400">${p.bib_number}</span>
                        <span class="text-sm font-semibold text-white">${p.full_name}</span>
                    </div>
                    <div class="text-[11px] text-slate-400">${p.category}</div>
                </div>
                ${badge}
            </div>
        `;
    }).join('');
}

// 3. Proses Submit Pendaftaran Baru
document.getElementById('register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('btn-submit-reg');
    btn.disabled = true;
    btn.innerText = 'Memproses pendaftaran...';

    try {
        const { count } = await supabaseClient
            .from('participants')
            .select('*', { count: 'exact', head: true });

        const nextNumber = (count || 0) + 1;
        if (nextNumber > 50) {
            alert('Mohon maaf, kuota 50 peserta sudah penuh.');
            return;
        }

        const bibNumber = `KOB-${String(nextNumber).padStart(3, '0')}`;
        const basePrice = Number(eventConfig.ticket_price) || 150000;
        const uniqueAmount = basePrice + nextNumber;

        const newParticipant = {
            bib_number: bibNumber,
            full_name: document.getElementById('full_name').value.trim(),
            phone: document.getElementById('phone').value.trim(),
            emergency_contact: document.getElementById('emergency_contact').value.trim(),
            category: document.getElementById('category').value,
            unique_amount: uniqueAmount,
            payment_status: 'pending'
        };

        const { data, error } = await supabaseClient
            .from('participants')
            .insert([newParticipant])
            .select()
            .single();

        if (error) throw error;

        showPaymentPanel(data);
        await loadParticipantsList();
    } catch (err) {
        alert('Terjadi kesalahan saat mendaftar: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Daftar & Dapatkan Kode QRIS';
    }
});

// 4. Tampilkan Kartu Pembayaran QRIS
function showPaymentPanel(participant) {
    currentParticipant = participant;
    document.getElementById('register-card').classList.add('hidden');
    document.getElementById('payment-card').classList.remove('hidden');

    document.getElementById('pay-name').innerText = participant.full_name;
    document.getElementById('pay-bib').innerText = participant.bib_number;
    document.getElementById('pay-amount').innerText = `Rp ${Number(participant.unique_amount).toLocaleString('id-ID')}`;

    const badgeEl = document.getElementById('pay-badge');
    if (participant.payment_status === 'verified') {
        badgeEl.className = 'px-3 py-1 rounded-full text-xs font-bold bg-emerald-500/20 text-emerald-400';
        badgeEl.innerText = 'TERVERIFIKASI / LUNAS';
        document.getElementById('upload-section').classList.add('hidden');
    } else {
        badgeEl.className = 'px-3 py-1 rounded-full text-xs font-bold bg-amber-500/20 text-amber-400';
        badgeEl.innerText = 'MENUNGGU VERIFIKASI';
        document.getElementById('upload-section').classList.remove('hidden');
    }

    if (participant.payment_proof_url) {
        document.getElementById('proof-preview-box').classList.remove('hidden');
        document.getElementById('proof-link').href = participant.payment_proof_url;
    } else {
        document.getElementById('proof-preview-box').classList.add('hidden');
    }
}

// 5. Unggah Bukti Pembayaran ke Supabase Storage
async function uploadProof() {
    if (!currentParticipant) return;
    const fileInput = document.getElementById('proof-file');
    const file = fileInput.files[0];

    if (!file) {
        alert('Silakan pilih foto bukti transfer terlebih dahulu.');
        return;
    }

    const btn = document.getElementById('btn-upload-proof');
    btn.disabled = true;
    btn.innerText = 'Mengunggah foto...';

    try {
        const fileExt = file.name.split('.').pop();
        const filePath = `proofs/${currentParticipant.bib_number}-${Date.now()}.${fileExt}`;

        const { error: uploadError } = await supabaseClient.storage
            .from('event-assets')
            .upload(filePath, file);

        if (uploadError) throw uploadError;

        const { data: publicUrlData } = supabaseClient.storage
            .from('event-assets')
            .getPublicUrl(filePath);

        const proofUrl = publicUrlData.publicUrl;

        const { data: updatedUser, error: updateError } = await supabaseClient
            .from('participants')
            .update({ payment_proof_url: proofUrl })
            .eq('id', currentParticipant.id)
            .select()
            .single();

        if (updateError) throw updateError;

        showPaymentPanel(updatedUser);
        alert('Bukti transfer berhasil dikirim! Panitia akan segera memverifikasi.');
    } catch (err) {
        alert('Gagal mengunggah bukti: ' + err.message);
    } finally {
        btn.disabled = false;
        btn.innerText = 'Kirim Bukti Pembayaran';
    }
}

// 6. Cek Status Peserta berdasarkan BIB atau Nomor WA
async function checkParticipant() {
    const query = document.getElementById('search-query').value.trim();
    if (!query) return;

    const { data, error } = await supabaseClient
        .from('participants')
        .select('*')
        .or(`bib_number.ilike.%${query}%,phone.ilike.%${query}%`)
        .limit(1)
        .single();

    if (error || !data) {
        alert('Data peserta tidak ditemukan. Pastikan Nomor BIB (misal: KOB-001) atau Nomor WA benar.');
        return;
    }

    showPaymentPanel(data);
}

function copyAmount() {
    if (!currentParticipant) return;
    navigator.clipboard.writeText(currentParticipant.unique_amount);
    alert(`Nominal ${currentParticipant.unique_amount} berhasil disalin!`);
}

function resetFormView() {
    currentParticipant = null;
    document.getElementById('register-form').reset();
    document.getElementById('payment-card').classList.add('hidden');
    document.getElementById('register-card').classList.remove('hidden');
}
