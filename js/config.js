// js/config.js
const SUPABASE_URL = 'https://pgyphdathyujpiuzmpbx.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_uBxdCwDjn_N1eYmCYWjeYw_k5j-t8q7';

// Inisialisasi client Supabase (library akan dipanggil lewat CDN di HTML)
const supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);