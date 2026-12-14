const db = require('../config/db');
const authController = require('./authController');

let _tableInitialized = false;

/**
 * Pastikan tabel notifikasi tersedia di database dengan skema yang tepat
 */
async function ensureTable() {
    if (_tableInitialized) return;
    try {
        // 1. Cek apakah tabel notifikasi ada
        const [tables] = await db.query("SHOW TABLES LIKE 'notifikasi'");
        if (tables.length === 0) {
            await db.query(`
                CREATE TABLE notifikasi (
                    id VARCHAR(64) PRIMARY KEY,
                    tanggal DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    pengirim VARCHAR(100) NOT NULL,
                    nama_pengirim VARCHAR(100) DEFAULT NULL,
                    target_type VARCHAR(50) NOT NULL DEFAULT 'semua',
                    target VARCHAR(100) DEFAULT NULL,
                    judul VARCHAR(255) NOT NULL,
                    pesan TEXT NOT NULL,
                    dibaca_oleh LONGTEXT DEFAULT NULL,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    INDEX idx_notif_target (target_type, target),
                    INDEX idx_notif_tgl (tanggal),
                    INDEX idx_notif_pengirim (pengirim)
                ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
            `);
            _tableInitialized = true;
            return;
        }

        // 2. Cek kolom di tabel notifikasi
        const [columns] = await db.query('SHOW COLUMNS FROM notifikasi');
        const colNames = columns.map(c => c.Field.toLowerCase());

        // Jika skema lama (misal belum ada pengirim, tanggal, atau dibaca_oleh)
        const isOldSchema = !colNames.includes('pengirim') || !colNames.includes('tanggal') || !colNames.includes('dibaca_oleh');
        
        if (isOldSchema) {
            // Cek apakah tabel kosong
            let isZeroRows = false;
            try {
                const [cntRows] = await db.query('SELECT COUNT(*) as cnt FROM notifikasi');
                if (cntRows && cntRows[0] && Number(cntRows[0].cnt) === 0) {
                    isZeroRows = true;
                }
            } catch (_) {}

            if (isZeroRows) {
                // Drop dan buat ulang dengan struktur bersih
                await db.query('DROP TABLE IF EXISTS notifikasi');
                await db.query(`
                    CREATE TABLE notifikasi (
                        id VARCHAR(64) PRIMARY KEY,
                        tanggal DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        pengirim VARCHAR(100) NOT NULL,
                        nama_pengirim VARCHAR(100) DEFAULT NULL,
                        target_type VARCHAR(50) NOT NULL DEFAULT 'semua',
                        target VARCHAR(100) DEFAULT NULL,
                        judul VARCHAR(255) NOT NULL,
                        pesan TEXT NOT NULL,
                        dibaca_oleh LONGTEXT DEFAULT NULL,
                        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                        INDEX idx_notif_target (target_type, target),
                        INDEX idx_notif_tgl (tanggal),
                        INDEX idx_notif_pengirim (pengirim)
                    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
                `);
                _tableInitialized = true;
                return;
            }

            // Jika ada data lama, migrasikan satu per satu dengan aman tanpa klausa AFTER yang rentan gagal
            if (colNames.includes('sender') && !colNames.includes('pengirim')) {
                try {
                    await db.query('ALTER TABLE notifikasi CHANGE COLUMN sender pengirim VARCHAR(100) NOT NULL');
                } catch (_) {}
            } else if (!colNames.includes('pengirim')) {
                try {
                    await db.query('ALTER TABLE notifikasi ADD COLUMN pengirim VARCHAR(100) NOT NULL DEFAULT "admin"');
                } catch (_) {}
            }

            if (!colNames.includes('nama_pengirim')) {
                try {
                    await db.query('ALTER TABLE notifikasi ADD COLUMN nama_pengirim VARCHAR(100) DEFAULT NULL');
                } catch (_) {}
            }

            if (!colNames.includes('tanggal')) {
                try {
                    await db.query('ALTER TABLE notifikasi ADD COLUMN tanggal DATETIME DEFAULT CURRENT_TIMESTAMP');
                } catch (_) {}
            }

            if (!colNames.includes('dibaca_oleh')) {
                try {
                    await db.query('ALTER TABLE notifikasi ADD COLUMN dibaca_oleh LONGTEXT DEFAULT NULL');
                } catch (_) {}
            }

            try {
                await db.query('ALTER TABLE notifikasi MODIFY COLUMN target_type VARCHAR(50) NOT NULL DEFAULT "semua"');
            } catch (_) {}

            try {
                const idCol = columns.find(c => c.Field.toLowerCase() === 'id');
                if (idCol && idCol.Extra && idCol.Extra.toLowerCase().includes('auto_increment')) {
                    await db.query('ALTER TABLE notifikasi MODIFY COLUMN id INT NOT NULL');
                }
                if (idCol && !idCol.Type.toLowerCase().includes('char')) {
                    await db.query('ALTER TABLE notifikasi MODIFY COLUMN id VARCHAR(64) NOT NULL');
                }
            } catch (_) {}
        }

        _tableInitialized = true;
    } catch (err) {
        console.warn('[notifikasiController] ensureTable warning:', err.message);
    }
}

/**
 * Helper format tanggal dan waktu lokal (YYYY-MM-DD HH:mm:ss)
 */
function formatDateTime(dateVal) {
    if (!dateVal) {
        dateVal = new Date();
    }
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const notifikasiController = {
    /**
     * Kirim notifikasi baru (Admin & Guru)
     * @param {string} token
     * @param {string} targetType - 'semua' | 'kelas' | 'personal'
     * @param {string} target - nama kelas / nisn / ''
     * @param {string} judul
     * @param {string} pesan
     * @param {string|number} [sourceTicketId]
     */
    async sendNotifikasi(token, targetType, target, judul, pesan, sourceTicketId) {
        try {
            await ensureTable();

            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi Anda tidak valid atau telah berakhir. Silakan login kembali.' };
            }

            const allowedRoles = ['admin', 'guru', 'wakel', 'piket'];
            if (!allowedRoles.includes(session.user.role)) {
                return { success: false, message: 'Anda tidak memiliki hak akses untuk mengirim pesan.' };
            }

            if (!judul || !String(judul).trim()) {
                return { success: false, message: 'Judul pesan tidak boleh kosong.' };
            }
            if (!pesan || !String(pesan).trim()) {
                return { success: false, message: 'Isi pesan tidak boleh kosong.' };
            }

            const cleanTargetType = String(targetType || 'semua').trim().toLowerCase();
            let cleanTarget = String(target || '').replace(/^'/, '').trim();

            if (cleanTargetType === 'personal' && !cleanTarget) {
                return { success: false, message: 'Pilih siswa penerima terlebih dahulu.' };
            }
            if (cleanTargetType === 'kelas' && !cleanTarget) {
                return { success: false, message: 'Pilih kelas penerima terlebih dahulu.' };
            }

            // Jika guru, batasi hanya kelas binaan/ajar jika bukan personal
            if (session.user.role === 'guru' && cleanTargetType === 'semua') {
                return { success: false, message: 'Guru hanya dapat mengirim pesan ke kelas binaan atau personal.' };
            }

            const id = 'notif_' + Date.now() + '_' + Math.random().toString(36).substring(2, 9);
            const pengirim = session.user.userId || session.user.username || 'admin';
            const namaPengirim = session.user.nama || pengirim;
            const now = new Date();

            await db.query(
                `INSERT INTO notifikasi (id, tanggal, pengirim, nama_pengirim, target_type, target, judul, pesan, dibaca_oleh)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]')`,
                [id, now, pengirim, namaPengirim, cleanTargetType, cleanTarget, String(judul).trim(), String(pesan).trim()]
            );

            // Jika pesan ini merupakan balasan langsung dari tiket feedback, tandai status tiket menjadi 'replied'
            if (sourceTicketId) {
                try {
                    await db.query('UPDATE tickets_feedback SET status = "replied" WHERE id = ?', [sourceTicketId]);
                    const [chk] = await db.query('SELECT status FROM tickets_feedback WHERE id = ?', [sourceTicketId]);
                    if (chk.length > 0 && chk[0].status !== 'replied') {
                        await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'unread'");
                        await db.query('UPDATE tickets_feedback SET status = "replied" WHERE id = ?', [sourceTicketId]);
                    }
                } catch (errFeed) {
                    try {
                        await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'unread'");
                        await db.query('UPDATE tickets_feedback SET status = "replied" WHERE id = ?', [sourceTicketId]);
                    } catch (eRep) {
                        console.warn('[notifikasiController] Gagal update status tiket replied:', eRep.message);
                    }
                }
            }

            return { success: true, message: 'Pesan notifikasi berhasil dikirim.' };
        } catch (err) {
            console.error('[notifikasiController] sendNotifikasi error:', err);
            return { success: false, message: 'Gagal mengirim pesan: ' + err.message };
        }
    },

    /**
     * Ambil riwayat notifikasi yang telah dikirim oleh Admin / Guru
     * @param {string} token
     */
    async getNotifikasiTerkirim(token) {
        try {
            await ensureTable();

            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi tidak valid.' };
            }

            const isAdmin = ['admin', 'wakel'].includes(session.user.role);
            let sql = `SELECT id, tanggal, pengirim, nama_pengirim, target_type, target, judul, pesan, dibaca_oleh
                       FROM notifikasi`;
            const params = [];

            if (!isAdmin) {
                sql += ' WHERE pengirim = ?';
                params.push(session.user.userId);
            }
            sql += ' ORDER BY tanggal DESC';

            const [rows] = await db.query(sql, params);

            // Ambil mapping NISN -> Nama Siswa untuk target 'personal'
            const [siswaRows] = await db.query('SELECT nisn, nama FROM siswa');
            const nisnToNama = {};
            for (const s of siswaRows) {
                const k = String(s.nisn).trim();
                nisnToNama[k] = s.nama;
                const noZero = k.replace(/^0+/, '');
                if (noZero) nisnToNama[noZero] = s.nama;
            }

            const result = rows.map(r => {
                let dibacaArr = [];
                try {
                    dibacaArr = typeof r.dibaca_oleh === 'string' ? JSON.parse(r.dibaca_oleh) : (r.dibaca_oleh || []);
                } catch (_) { dibacaArr = []; }
                if (!Array.isArray(dibacaArr)) dibacaArr = [];

                const ttype = String(r.target_type || '').trim().toLowerCase();
                const targetRaw = String(r.target || '').replace(/^'/, '').trim();
                const targetDisplay = (ttype === 'personal' && (nisnToNama[targetRaw] || nisnToNama[targetRaw.replace(/^0+/, '')]))
                    ? (nisnToNama[targetRaw] || nisnToNama[targetRaw.replace(/^0+/, '')])
                    : targetRaw;

                return {
                    id: r.id,
                    tanggal: formatDateTime(r.tanggal),
                    pengirim: r.nama_pengirim || r.pengirim,
                    targetType: ttype,
                    target: targetDisplay,
                    judul: r.judul,
                    pesan: r.pesan,
                    jumlahDibaca: dibacaArr.length
                };
            });

            return { success: true, data: result };
        } catch (err) {
            console.error('[notifikasiController] getNotifikasiTerkirim error:', err);
            return { success: false, message: 'Gagal memuat riwayat pesan: ' + err.message };
        }
    },

    /**
     * Ambil notifikasi untuk siswa (Personal, Kelasnya, & Semua)
     * @param {string} nisn
     */
    async getNotifikasiSiswa(nisn) {
        try {
            await ensureTable();

            if (!nisn) return { success: true, data: [] };
            const cleanNisn = String(nisn).replace(/^'/, '').trim();
            const cleanNisnNoZero = cleanNisn.replace(/^0+/, '');

            // Cari kelas siswa (dari tabel siswa, fallback ke alumni)
            let [sRows] = await db.query(
                `SELECT kelas FROM siswa 
                 WHERE nisn = ? OR TRIM(LEADING '0' FROM nisn) = TRIM(LEADING '0' FROM ?) 
                 LIMIT 1`,
                [cleanNisn, cleanNisn]
            );
            if (sRows.length === 0) {
                [sRows] = await db.query(
                    `SELECT kelas FROM alumni 
                     WHERE nisn = ? OR TRIM(LEADING '0' FROM nisn) = TRIM(LEADING '0' FROM ?) 
                     LIMIT 1`,
                    [cleanNisn, cleanNisn]
                );
            }
            const kelasSiswa = sRows.length > 0 && sRows[0].kelas ? String(sRows[0].kelas).trim() : '';

            // Query notifikasi yang relevan:
            // 1. target_type = 'semua'   -> seluruh siswa dapat membaca
            // 2. target_type = 'kelas'   -> hanya siswa di kelas tersebut yang dapat membaca
            // 3. target_type = 'personal'-> hanya siswa dengan NISN tersebut yang dapat membaca
            const [rows] = await db.query(
                `SELECT id, tanggal, pengirim, nama_pengirim, target_type, target, judul, pesan, dibaca_oleh
                 FROM notifikasi
                 WHERE target_type = 'semua'
                    OR (target_type = 'kelas' AND ? != '' AND TRIM(target) = TRIM(?))
                    OR (target_type = 'personal' AND (target = ? OR TRIM(LEADING '0' FROM target) = TRIM(LEADING '0' FROM ?)))
                 ORDER BY tanggal DESC`,
                [kelasSiswa, kelasSiswa, cleanNisn, cleanNisn]
            );

            const result = rows.map(r => {
                let dibacaArr = [];
                try {
                    dibacaArr = typeof r.dibaca_oleh === 'string' ? JSON.parse(r.dibaca_oleh) : (r.dibaca_oleh || []);
                } catch (_) { dibacaArr = []; }
                if (!Array.isArray(dibacaArr)) dibacaArr = [];

                const sudahDibaca = dibacaArr.some(d => {
                    const cleanD = String(d).trim();
                    return cleanD === cleanNisn || cleanD.replace(/^0+/, '') === cleanNisnNoZero;
                });

                return {
                    id: r.id,
                    tanggal: formatDateTime(r.tanggal),
                    pengirim: r.nama_pengirim || r.pengirim,
                    targetType: r.target_type,
                    target: r.target,
                    judul: r.judul,
                    pesan: r.pesan,
                    dibaca: sudahDibaca
                };
            });

            return { success: true, data: result };
        } catch (err) {
            console.error('[notifikasiController] getNotifikasiSiswa error:', err);
            return { success: false, message: 'Gagal memuat notifikasi siswa: ' + err.message };
        }
    },

    /**
     * Tandai notifikasi telah dibaca oleh siswa
     * @param {string} nisn
     * @param {string} notifId
     */
    async markNotifikasiDibaca(nisn, notifId) {
        try {
            await ensureTable();

            if (!nisn || !notifId) return { success: false };
            const cleanNisn = String(nisn).replace(/^'/, '').trim();
            const cleanNisnNoZero = cleanNisn.replace(/^0+/, '');

            const [rows] = await db.query('SELECT id, dibaca_oleh FROM notifikasi WHERE id = ? LIMIT 1', [notifId]);
            if (rows.length === 0) return { success: false };

            let dibacaArr = [];
            try {
                dibacaArr = typeof rows[0].dibaca_oleh === 'string' ? JSON.parse(rows[0].dibaca_oleh) : (rows[0].dibaca_oleh || []);
            } catch (_) { dibacaArr = []; }
            if (!Array.isArray(dibacaArr)) dibacaArr = [];

            const sudahAda = dibacaArr.some(d => {
                const cleanD = String(d).trim();
                return cleanD === cleanNisn || cleanD.replace(/^0+/, '') === cleanNisnNoZero;
            });

            if (!sudahAda) {
                dibacaArr.push(cleanNisn);
                await db.query('UPDATE notifikasi SET dibaca_oleh = ? WHERE id = ?', [JSON.stringify(dibacaArr), notifId]);
            }

            return { success: true };
        } catch (err) {
            console.error('[notifikasiController] markNotifikasiDibaca error:', err);
            return { success: false };
        }
    },

    /**
     * Hapus satu pesan notifikasi (Admin bisa hapus semua, Guru hanya miliknya)
     * @param {string} token
     * @param {string} notifId
     */
    async deleteNotifikasi(token, notifId) {
        try {
            await ensureTable();

            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi tidak valid.' };
            }

            const [rows] = await db.query('SELECT id, pengirim FROM notifikasi WHERE id = ? LIMIT 1', [notifId]);
            if (rows.length === 0) {
                return { success: false, message: 'Pesan notifikasi tidak ditemukan.' };
            }

            const notif = rows[0];
            const isAdmin = ['admin', 'wakel'].includes(session.user.role);
            if (!isAdmin && String(notif.pengirim).trim() !== String(session.user.userId).trim()) {
                return { success: false, message: 'Anda tidak memiliki izin untuk menghapus pesan ini.' };
            }

            await db.query('DELETE FROM notifikasi WHERE id = ?', [notifId]);
            return { success: true, message: 'Notifikasi berhasil dihapus.' };
        } catch (err) {
            console.error('[notifikasiController] deleteNotifikasi error:', err);
            return { success: false, message: 'Gagal menghapus pesan: ' + err.message };
        }
    },

    /**
     * Ambil daftar siswa yang telah membaca notifikasi tertentu
     * @param {string} token
     * @param {string} notifId
     */
    async getPembacaNotif(token, notifId) {
        try {
            await ensureTable();

            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi tidak valid.' };
            }

            const [rows] = await db.query('SELECT dibaca_oleh FROM notifikasi WHERE id = ? LIMIT 1', [notifId]);
            if (rows.length === 0) {
                return { success: false, message: 'Notifikasi tidak ditemukan.' };
            }

            let dibacaArr = [];
            try {
                dibacaArr = typeof rows[0].dibaca_oleh === 'string' ? JSON.parse(rows[0].dibaca_oleh) : (rows[0].dibaca_oleh || []);
            } catch (_) { dibacaArr = []; }
            if (!Array.isArray(dibacaArr) || dibacaArr.length === 0) {
                return { success: true, data: [] };
            }

            const [siswaRows] = await db.query('SELECT nisn, nama, kelas FROM siswa');
            const siswaMap = {};
            for (const s of siswaRows) {
                const k = String(s.nisn).trim();
                siswaMap[k] = s;
                const noZero = k.replace(/^0+/, '');
                if (noZero) siswaMap[noZero] = s;
            }

            const result = dibacaArr.map(rawNisn => {
                const cleanNisn = String(rawNisn).replace(/^'/, '').trim();
                const found = siswaMap[cleanNisn] || siswaMap[cleanNisn.replace(/^0+/, '')];
                return {
                    nisn: cleanNisn,
                    nama: found ? found.nama : cleanNisn,
                    kelas: found ? found.kelas : '-'
                };
            });

            result.sort((a, b) => (a.nama || '').localeCompare(b.nama || ''));
            return { success: true, data: result };
        } catch (err) {
            console.error('[notifikasiController] getPembacaNotif error:', err);
            return { success: false, message: 'Gagal memuat pembaca notifikasi: ' + err.message };
        }
    }
};

module.exports = notifikasiController;
