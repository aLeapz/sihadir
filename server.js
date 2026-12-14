// Optimasi NPROC CloudLinux / cPanel: Batasi threadpool libuv agar hemat proses/thread (default 4 -> 2)
process.env.UV_THREADPOOL_SIZE = process.env.UV_THREADPOOL_SIZE || '2';

const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { testConnection } = require('./src/config/db');
const gasRoutes = require('./src/routes/gasRoutes');

const app = express();
const PORT = process.env.PORT || 3000;

// Penanganan error proses tingkat global agar server tidak crash mendadak
process.on('uncaughtException', (err) => {
    console.error('💥 [Global Uncaught Exception]:', err);
});
process.on('unhandledRejection', (reason, promise) => {
    console.error('💥 [Global Unhandled Rejection]:', reason);
});

// Otomatis pastikan folder uploads, temp chunks, dan exports tersedia dengan hak akses standar Linux 0755
const uploadsDir = path.join(__dirname, 'public', 'uploads');
const fotoDir = path.join(uploadsDir, 'foto_siswa');
const exportsDir = path.join(__dirname, 'public', 'exports');
const tempChunksDir = path.join(__dirname, 'temp', 'chunks');

try {
    [uploadsDir, fotoDir, exportsDir, tempChunksDir].forEach(dir => {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
        try { fs.chmodSync(dir, 0o755); } catch (_) {}
    });
} catch (e) {
    console.warn('Init directories warning:', e.message);
}

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Static files (Frontend HTML, JS, CSS, Assets & Uploads)
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), {
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-cache, must-revalidate');
    }
}));

// Routes API GAS Bridge
app.use('/api/gas', gasRoutes);

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({
        status: 'UP',
        app: 'SIHADIR — Smart Integrated Hybrid Attendance',
        time: new Date().toISOString()
    });
});

// Fungsi Pembersihan Otomatis (Auto Cleanup Berkas Exports, Temp Chunks & Sesi Database)
async function runSystemMaintenance() {
    try {
        const now = Date.now();
        // 1. Bersihkan file exports yang usianya lebih dari 3 hari (agar disk hosting tidak penuh)
        const expDir = path.join(__dirname, 'public', 'exports');
        if (fs.existsSync(expDir)) {
            const files = fs.readdirSync(expDir);
            for (const f of files) {
                const fp = path.join(expDir, f);
                try {
                    const stat = fs.statSync(fp);
                    if (now - stat.mtimeMs > 3 * 24 * 60 * 60 * 1000) {
                        fs.unlinkSync(fp);
                    }
                } catch (_) {}
            }
        }

        // 2. Bersihkan folder temp chunks yang usianya lebih dari 1 jam
        const chkDir = path.join(__dirname, 'temp', 'chunks');
        if (fs.existsSync(chkDir)) {
            const dirs = fs.readdirSync(chkDir);
            for (const d of dirs) {
                const dp = path.join(chkDir, d);
                try {
                    const stat = fs.statSync(dp);
                    if (now - stat.mtimeMs > 60 * 60 * 1000) {
                        fs.rmSync(dp, { recursive: true, force: true });
                    }
                } catch (_) {}
            }
        }

        // 3. Bersihkan sesi login kadaluwarsa dari database
        const { pool } = require('./src/config/db');
        await pool.query('DELETE FROM sessions WHERE expired_at < NOW()');
        console.log('🧹 [Auto Cleanup] Berkas exports usang, temp chunks & sesi expired berhasil dibersihkan.');
    } catch (err) {
        console.warn('⚠️ [Auto Cleanup Warning]:', err.message);
    }
}

// Endpoint Cron Maintenance (Bisa dipanggil oleh cron job cPanel atau curl)
app.get('/api/cron/cleanup', async (req, res) => {
    await runSystemMaintenance();
    res.json({ success: true, message: 'Maintenance cleanup berhasil dijalankan.', timestamp: new Date().toISOString() });
});

// Jalankan otomatis setiap 12 jam sekali
setInterval(runSystemMaintenance, 12 * 60 * 60 * 1000);

// Penanganan API 404 agar tidak keliru mengembalikan index.html
app.all('/api/*', (req, res) => {
    res.status(404).json({ success: false, message: `Endpoint API '${req.originalUrl}' tidak ditemukan.` });
});

// Fallback untuk SPA (hanya untuk route non-API)
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Express Global Error Middleware
app.use((err, req, res, next) => {
    console.error('🔥 [Express Error]:', err);
    res.status(500).json({ success: false, message: 'Internal Server Error: ' + (err.message || 'Unknown') });
});

// Start Server
app.listen(PORT, async () => {
    console.log(`===================================================`);
    console.log(`🚀 Server SIHADIR Berjalan`);
    console.log(`📡 URL Lokal: http://localhost:${PORT}`);
    console.log(`📂 Folder Publik: ${path.join(__dirname, 'public')}`);
    console.log(`===================================================`);
    await testConnection();
    runSystemMaintenance();
    try {
        const authController = require('./src/controllers/authController');
        if (typeof authController.ensureTicketTables === 'function') {
            await authController.ensureTicketTables();
            console.log('✅ [Database] Struktur tabel tiket (feedback & password) diverifikasi.');
        }
    } catch (eInit) {
        console.warn('⚠️ [Database] Inisialisasi tabel tiket warning:', eInit.message);
    }
});
