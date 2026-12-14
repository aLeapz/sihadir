const db = require('../config/db');
const { hashPassword, verifyPasswordMatch, generateSessionToken } = require('../utils/cryptoHelper');
const { normalizeDateStr } = require('../utils/dateHelper');

let _ticketTablesInitialized = false;

async function ensureTicketTables() {
    if (_ticketTablesInitialized) return;
    try {
        // 1. Pastikan kolom status dan role pada tickets_feedback bertipe VARCHAR agar menampung 'read', 'unread', 'replied'
        try {
            const [fbCols] = await db.query("SHOW COLUMNS FROM tickets_feedback");
            const fbStatusCol = fbCols.find(c => c.Field.toLowerCase() === 'status');
            if (fbStatusCol && (!fbStatusCol.Type.toLowerCase().startsWith('varchar') || fbStatusCol.Type.toLowerCase().includes('enum'))) {
                await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'unread'");
            }
            const fbRoleCol = fbCols.find(c => c.Field.toLowerCase() === 'role');
            if (fbRoleCol && (!fbRoleCol.Type.toLowerCase().startsWith('varchar') || fbRoleCol.Type.toLowerCase().includes('enum'))) {
                await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN role VARCHAR(30) NOT NULL DEFAULT 'siswa'");
            }
            // Normalisasi data lama yang berstatus string kosong '' atau 'open' menjadi 'unread'
            await db.query("UPDATE tickets_feedback SET status = 'unread' WHERE status = '' OR status = 'open' OR status IS NULL");
        } catch (e1) {
            console.warn('[authController] Alter tickets_feedback warning:', e1.message);
        }

        // 2. Pastikan kolom status dan role pada tickets_password bertipe VARCHAR
        try {
            const [pwCols] = await db.query("SHOW COLUMNS FROM tickets_password");
            const pwStatusCol = pwCols.find(c => c.Field.toLowerCase() === 'status');
            if (pwStatusCol && (!pwStatusCol.Type.toLowerCase().startsWith('varchar') || pwStatusCol.Type.toLowerCase().includes('enum'))) {
                await db.query("ALTER TABLE tickets_password MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'pending'");
            }
            const pwRoleCol = pwCols.find(c => c.Field.toLowerCase() === 'role');
            if (pwRoleCol && (!pwRoleCol.Type.toLowerCase().startsWith('varchar') || pwRoleCol.Type.toLowerCase().includes('enum'))) {
                await db.query("ALTER TABLE tickets_password MODIFY COLUMN role VARCHAR(30) NOT NULL DEFAULT 'siswa'");
            }
        } catch (e2) {
            console.warn('[authController] Alter tickets_password warning:', e2.message);
        }

        // 3. Pastikan kolom role pada tabel users bertipe VARCHAR agar mendukung wakel, admin, guru, piket, osis
        try {
            const [uCols] = await db.query("SHOW COLUMNS FROM users");
            const uRoleCol = uCols.find(c => c.Field.toLowerCase() === 'role');
            if (uRoleCol && (!uRoleCol.Type.toLowerCase().startsWith('varchar') || uRoleCol.Type.toLowerCase().includes('enum'))) {
                await db.query("ALTER TABLE users MODIFY COLUMN role VARCHAR(30) NOT NULL DEFAULT 'guru'");
                console.log('✅ [Database] Kolom users.role berhasil di-upgrade ke VARCHAR(30).');
            }
        } catch (e3) {
            console.warn('[authController] Alter users.role warning:', e3.message);
        }

        // 4. Pastikan kolom face_descriptor ada pada tabel siswa untuk Biometric Face Recognition
        try {
            const [sCols] = await db.query("SHOW COLUMNS FROM siswa");
            const hasFaceCol = sCols.find(c => c.Field.toLowerCase() === 'face_descriptor');
            if (!hasFaceCol) {
                await db.query("ALTER TABLE siswa ADD COLUMN face_descriptor LONGTEXT DEFAULT NULL AFTER foto_url");
                console.log('✅ [Database] Kolom siswa.face_descriptor berhasil diverifikasi/ditambahkan.');
            }
        } catch (e4) {
            console.warn('[authController] Alter siswa.face_descriptor warning:', e4.message);
        }

        _ticketTablesInitialized = true;
    } catch (err) {
        console.warn('[authController] ensureTicketTables warning:', err.message);
    }
}

const authController = {
    /**
     * Login User (Admin, Guru, Wakel, Piket, OSIS)
     */
    async login(username, password, nisn, rememberMe) {
        try {
            if (nisn && !username) {
                return { success: false, message: 'Login siswa wajib melalui verifikasi password di menu Siswa.' };
            }

            if (!username || !password) {
                return { success: false, message: 'Username dan password wajib diisi.' };
            }

            const cleanUser = String(username).trim();
            const [rows] = await db.query('SELECT * FROM users WHERE LOWER(username) = LOWER(?) LIMIT 1', [cleanUser]);

            if (rows.length === 0) {
                return {
                    success: false,
                    code: 'USERNAME_NOT_FOUND',
                    message: 'Username tidak terdaftar di sistem. Silakan periksa kembali atau hubungi Admin Sekolah.'
                };
            }

            const user = rows[0];

            if (!user.password) {
                if (user.role === 'admin') {
                    return { success: false, code: 'ADMIN_NO_PASSWORD', message: 'Password admin belum diset.' };
                }
                let roleLabel = user.role === 'guru'
                    ? (user.kelas_binaan ? 'Wali Kelas ' + user.kelas_binaan : 'Guru')
                    : (user.role === 'osis' ? 'Petugas OSIS' : (user.role === 'piket' ? 'Guru Piket' : (user.role === 'wakel' ? 'Wakil Kesiswaan' : user.role)));
                return {
                    success: false,
                    code: 'NEED_CREATE_PASSWORD',
                    message: 'Akun Anda belum memiliki password. Silakan buat password terlebih dahulu.',
                    data: {
                        username: user.username,
                        nip: user.nip,
                        role: user.role,
                        roleLabel: roleLabel,
                        kelas: user.kelas_binaan
                    }
                };
            }

            if (!verifyPasswordMatch(password, user.password)) {
                return {
                    success: false,
                    code: user.role === 'admin' ? 'WRONG_PASSWORD_ADMIN' : 'WRONG_PASSWORD',
                    role: user.role,
                    message: user.role === 'admin' ? 'Password Akun Salah, Bang jangan dibobol bang' : 'Password akun salah.'
                };
            }

            // Jika password masih plaintext, auto-upgrade ke hash SHA-256
            if (!/^[a-f0-9]{64}$/i.test(user.password)) {
                await db.query('UPDATE users SET password = ? WHERE id = ?', [hashPassword(password), user.id]);
            }

            // Proteksi Khusus Akun Petugas OSIS: Hanya Diizinkan 1 Device Aktif
            if (user.role === 'osis') {
                // Bersihkan sesi yang sudah kadaluwarsa terlebih dahulu
                await db.query('DELETE FROM sessions WHERE user_id = ? AND expired_at < NOW()', [user.username]);

                // Cek apakah ada sesi aktif di perangkat lain
                const [activeSess] = await db.query(
                    'SELECT token, expired_at FROM sessions WHERE user_id = ? AND role = "osis" AND expired_at > NOW() LIMIT 1',
                    [user.username]
                );

                if (activeSess.length > 0) {
                    return {
                        success: false,
                        code: 'OSIS_DEVICE_LOCKED',
                        message: 'Akun OSIS ini sedang aktif di perangkat lain! Untuk keamanan dan integritas absensi, akun petugas scanner OSIS hanya dapat digunakan di 1 perangkat. Silakan logout terlebih dahulu dari HP/perangkat sebelumnya.'
                    };
                }
            }

            // Generate token sesi (Bisa bertahan 30 hari di 1 HP tersebut agar petugas OSIS tidak repot login tiap pagi)
            const token = generateSessionToken();
            const durationDays = rememberMe ? 30 : 1;
            const expDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);

            await db.query(
                'INSERT INTO sessions (token, user_id, role, nama, kelas, expired_at) VALUES (?, ?, ?, ?, ?, ?)',
                [token, user.username, user.role, user.nama_lengkap, user.kelas_binaan || '', expDate]
            );

            return {
                success: true,
                message: 'Login berhasil',
                token,
                role: user.role,
                nama: user.nama_lengkap,
                username: user.username,
                kelas: user.kelas_binaan || '',
                nip: user.nip || ''
            };
        } catch (err) {
            console.error('Login error:', err);
            return { success: false, message: 'Terjadi kesalahan sistem saat login: ' + err.message };
        }
    },

    /**
     * Verifikasi Login Siswa (NISN & Password)
     */
    async verifySiswaLogin(nisn, password, rememberMe) {
        try {
            if (!nisn) return { success: false, message: 'NISN tidak boleh kosong.' };
            const cleanNisn = String(nisn).trim();

            const [rows] = await db.query('SELECT * FROM siswa WHERE nisn = ? LIMIT 1', [cleanNisn]);
            if (rows.length === 0) {
                return { success: false, code: 'NISN_NOT_FOUND', message: 'NISN tidak terdaftar di sistem.' };
            }

            const s = rows[0];

            if (!s.password) {
                return {
                    success: false,
                    code: 'NEED_CREATE_PASSWORD',
                    message: 'Akun Anda belum memiliki password.',
                    data: { nisn: s.nisn, nama: s.nama, kelas: s.kelas }
                };
            }

            if (!verifyPasswordMatch(password, s.password)) {
                return { success: false, code: 'WRONG_PASSWORD', message: 'Password salah. Silakan coba lagi.' };
            }

            if (!/^[a-f0-9]{64}$/i.test(s.password)) {
                await db.query('UPDATE siswa SET password = ? WHERE nisn = ?', [hashPassword(password), s.nisn]);
            }

            // Proteksi Khusus Akun Siswa (Single Device Lock - Opsi 1)
            // Mencegah titip absen mandiri GPS & multi-device login antar siswa
            // 1. Bersihkan sesi yang sudah kadaluwarsa terlebih dahulu
            await db.query(
                'DELETE FROM sessions WHERE (user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)) AND expired_at < NOW()',
                [s.nisn, s.nisn]
            );

            // 2. Cek apakah ada sesi aktif di perangkat lain
            const [activeSess] = await db.query(
                'SELECT token, expired_at FROM sessions WHERE (user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)) AND role = "siswa" AND expired_at > NOW() LIMIT 1',
                [s.nisn, s.nisn]
            );

            if (activeSess.length > 0) {
                return {
                    success: false,
                    code: 'SISWA_DEVICE_LOCKED',
                    message: 'Akun Anda sedang aktif di perangkat lain! Untuk mencegah titip absen & kecurangan absensi mandiri, akun siswa hanya dapat digunakan di 1 HP/perangkat. Silakan logout terlebih dahulu dari HP sebelumnya atau hubungi Wali Kelas / Admin jika HP Anda rusak/ganti perangkat.'
                };
            }

            const token = generateSessionToken();
            const durationDays = rememberMe ? 30 : 1;
            const expDate = new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000);

            await db.query(
                'INSERT INTO sessions (token, user_id, role, nama, kelas, expired_at) VALUES (?, ?, ?, ?, ?, ?)',
                [token, s.nisn, 'siswa', s.nama, s.kelas, expDate]
            );

            let parsedDescriptor = null;
            if (s.face_descriptor) {
                try { parsedDescriptor = JSON.parse(s.face_descriptor); } catch (e) { }
            }

            return {
                success: true,
                token,
                role: 'siswa',
                nisn: s.nisn,
                nama: s.nama,
                kelas: s.kelas,
                fotoUrl: s.foto_url || '',
                faceDescriptor: parsedDescriptor
            };
        } catch (err) {
            console.error('verifySiswaLogin error:', err);
            return { success: false, message: 'Terjadi kesalahan sistem: ' + err.message };
        }
    },

    /**
     * Cek NISN Siswa untuk Registrasi / Bikin Password
     */
    async checkSiswaNisn(nisn) {
        try {
            if (!nisn) return { success: false, message: 'NISN tidak boleh kosong.' };
            const cleanNisn = String(nisn).trim();

            const [rows] = await db.query('SELECT * FROM siswa WHERE nisn = ? LIMIT 1', [cleanNisn]);
            if (rows.length === 0) {
                return { success: false, message: 'NISN tidak terdaftar di database siswa.' };
            }

            const s = rows[0];
            const hasPass = Boolean(s.password && String(s.password).trim() !== '');

            return {
                success: true,
                data: {
                    nisn: s.nisn,
                    nama: s.nama,
                    kelas: s.kelas,
                    hasPassword: hasPass
                }
            };
        } catch (err) {
            return { success: false, message: 'Gagal cek NISN: ' + err.message };
        }
    },

    /**
     * Set password baru siswa pertama kali
     */
    async setSiswaPassword(nisn, newPassword) {
        try {
            if (!nisn || !newPassword) {
                return { success: false, message: 'NISN dan password baru wajib diisi.' };
            }
            if (String(newPassword).length < 6) {
                return { success: false, message: 'Password minimal 6 karakter.' };
            }

            const cleanNisn = String(nisn).trim();
            const hashed = hashPassword(newPassword);

            const [res] = await db.query('UPDATE siswa SET password = ? WHERE nisn = ?', [hashed, cleanNisn]);
            if (res.affectedRows === 0) {
                return { success: false, message: 'Data siswa tidak ditemukan.' };
            }

            // Hapus sesi lama agar siswa login bersih di perangkat baru
            await db.query(
                'DELETE FROM sessions WHERE user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)',
                [cleanNisn, cleanNisn]
            );

            return { success: true, message: 'Password berhasil dibuat! Silakan login.' };
        } catch (err) {
            return { success: false, message: 'Gagal membuat password: ' + err.message };
        }
    },

    /**
     * Cek NIP Guru / NIS OSIS
     */
    async checkGuruNip(nip) {
        try {
            if (!nip) return { success: false, message: 'NIP / NIS wajib diisi.' };
            const cleanNip = String(nip).trim();

            const [rows] = await db.query(
                'SELECT * FROM users WHERE (nip = ? OR username = ? OR nama_lengkap = ?) LIMIT 1',
                [cleanNip, cleanNip, cleanNip]
            );
            if (rows.length === 0) {
                return { success: false, message: 'NIP / NIS / Akun tidak terdaftar di sistem.' };
            }

            const u = rows[0];
            const hasPass = Boolean(u.password && String(u.password).trim() !== '');
            let roleLabel = 'Guru';
            if (u.role === 'osis') roleLabel = 'Petugas OSIS';
            else if (u.role === 'piket') roleLabel = 'Guru Piket';
            else if (u.role === 'wakel') roleLabel = 'Wakil Kesiswaan';
            else if (u.role === 'guru') roleLabel = u.kelas_binaan ? ('Wali Kelas ' + u.kelas_binaan) : 'Guru';
            else roleLabel = u.role;

            return {
                success: true,
                data: {
                    username: u.username,
                    nama: u.nama_lengkap,
                    nip: u.nip || u.username,
                    role: u.role,
                    roleLabel: roleLabel,
                    kelas: u.kelas_binaan,
                    hasPassword: hasPass
                }
            };
        } catch (err) {
            return { success: false, message: 'Gagal cek NIP: ' + err.message };
        }
    },

    /**
     * Validasi Token Sesi di Server
     */
    async validateServerSession(token) {
        try {
            if (!token) return { valid: false };
            const [rows] = await db.query('SELECT * FROM sessions WHERE token = ? LIMIT 1', [String(token).trim()]);
            if (rows.length === 0) return { valid: false };

            const sess = rows[0];
            if (new Date() > new Date(sess.expired_at)) {
                await db.query('DELETE FROM sessions WHERE token = ?', [sess.token]);
                return { valid: false, expired: true };
            }

            let fotoUrl = '';
            let faceDescriptor = null;
            if (sess.role === 'siswa') {
                try {
                    const [sRows] = await db.query(
                        'SELECT foto_url, face_descriptor FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                        [sess.user_id, sess.user_id]
                    );
                    if (sRows.length > 0) {
                        fotoUrl = sRows[0].foto_url || '';
                        if (sRows[0].face_descriptor) {
                            try { faceDescriptor = JSON.parse(sRows[0].face_descriptor); } catch (e) { }
                        }
                    }
                } catch (e) { }
            }

            return {
                valid: true,
                user: {
                    userId: sess.user_id,
                    role: sess.role,
                    nama: sess.nama,
                    kelas: sess.kelas,
                    fotoUrl,
                    faceDescriptor
                }
            };
        } catch (err) {
            return { valid: false, error: err.message };
        }
    },

    /**
     * Logout Sesi
     */
    async logoutSession(token) {
        try {
            if (token) {
                await db.query('DELETE FROM sessions WHERE token = ?', [String(token).trim()]);
            }
            return { success: true };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Bersihkan Sesi Expired
     */
    async cleanupExpiredSessions() {
        try {
            const [res] = await db.query('DELETE FROM sessions WHERE expired_at < NOW()');
            return { success: true, deleted: res.affectedRows };
        } catch (err) {
            return { success: false, message: err.message };
        }
    },

    /**
     * Jumlah Tiket Belum Diselesaikan (Reset Password & Feedback)
     */
    async getTicketCounts() {
        try {
            await ensureTicketTables();
            const [pRows] = await db.query(
                "SELECT role, COUNT(id) as cnt FROM tickets_password WHERE status = 'pending' GROUP BY role"
            );
            const [fRows] = await db.query(
                "SELECT role, COUNT(id) as cnt FROM tickets_feedback WHERE status = 'unread' OR status = 'open' OR status = '' OR status IS NULL GROUP BY role"
            );

            let passSiswa = 0, passGuru = 0;
            pRows.forEach(r => {
                if (r.role === 'guru' || r.role === 'piket' || r.role === 'osis' || r.role === 'wakel') passGuru += Number(r.cnt);
                else passSiswa += Number(r.cnt);
            });

            let feedSiswa = 0, feedGuru = 0;
            fRows.forEach(r => {
                if (r.role === 'guru' || r.role === 'piket' || r.role === 'osis' || r.role === 'wakel') feedGuru += Number(r.cnt);
                else feedSiswa += Number(r.cnt);
            });

            return {
                success: true,
                siswa: { passwordCount: passSiswa, feedbackCount: feedSiswa, totalCount: passSiswa + feedSiswa },
                guru: { passwordCount: passGuru, feedbackCount: feedGuru, totalCount: passGuru + feedGuru },
                totalCount: passSiswa + passGuru + feedSiswa + feedGuru
            };
        } catch (err) {
            return {
                success: true,
                siswa: { passwordCount: 0, feedbackCount: 0, totalCount: 0 },
                guru: { passwordCount: 0, feedbackCount: 0, totalCount: 0 },
                totalCount: 0
            };
        }
    },

    /**
     * Ambil Tiket Reset Password
     */
    async getPasswordResetTickets(roleFilter) {
        try {
            let sql = "SELECT * FROM tickets_password WHERE status = 'pending'";
            const params = [];
            if (roleFilter && roleFilter !== 'all') {
                if (roleFilter === 'guru') {
                    sql += " AND (LOWER(role) = 'guru' OR LOWER(role) = 'piket' OR LOWER(role) = 'osis' OR LOWER(role) = 'wakel')";
                } else if (roleFilter === 'siswa') {
                    sql += " AND (LOWER(role) = 'siswa' OR role IS NULL OR role = '')";
                } else {
                    sql += " AND role = ?";
                    params.push(roleFilter);
                }
            }
            sql += ' ORDER BY created_at DESC';
            const [rows] = await db.query(sql, params);

            const mapped = rows.map(r => ({
                id: r.id,
                identifier: r.identifier,
                nisn: r.identifier,
                role: r.role,
                nama: r.nama,
                info: r.detail_verifikasi || '-',
                kelas: r.detail_verifikasi || '-',
                detail_verifikasi: r.detail_verifikasi,
                newPassword: r.password_baru,
                password_baru: r.password_baru,
                status: r.status,
                timestamp: formatDateTime(r.created_at),
                waktu: formatDateTime(r.created_at),
                created_at: r.created_at
            }));

            return { success: true, data: mapped };
        } catch (err) {
            console.error('getPasswordResetTickets error:', err);
            return { success: true, data: [] };
        }
    },

    /**
     * Setujui Tiket Reset Password (Admin)
     */
    async approvePasswordResetTicket(ticketId) {
        try {
            if (!ticketId) return { success: false, message: 'ID Tiket tidak valid.' };
            const [rows] = await db.query('SELECT * FROM tickets_password WHERE id = ?', [ticketId]);
            if (rows.length === 0) return { success: false, message: 'Tiket tidak ditemukan.' };
            const t = rows[0];
            const cleanId = String(t.identifier).trim();
            const hashed = hashPassword(t.password_baru);

            if (t.role === 'guru' || t.role === 'piket' || t.role === 'osis' || t.role === 'wakel') {
                await db.query('UPDATE users SET password = ? WHERE nip = ? OR username = ?', [hashed, cleanId, cleanId]);
                await db.query('DELETE FROM sessions WHERE user_id = ? OR user_id = (SELECT username FROM users WHERE nip = ? LIMIT 1)', [cleanId, cleanId]);
            } else {
                await db.query(
                    'UPDATE siswa SET password = ? WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?)',
                    [hashed, cleanId, cleanId]
                );
                await db.query(
                    'DELETE FROM sessions WHERE user_id = ? OR TRIM(LEADING "0" FROM user_id) = TRIM(LEADING "0" FROM ?)',
                    [cleanId, cleanId]
                );
            }
            await db.query("UPDATE tickets_password SET status = 'approved' WHERE id = ?", [ticketId]);
            return { success: true, message: `Password ${t.nama} berhasil disetujui dan diperbarui.` };
        } catch (err) {
            console.error('approvePasswordResetTicket error:', err);
            return { success: false, message: 'Gagal menyetujui tiket: ' + err.message };
        }
    },

    /**
     * Hapus Tiket Reset Password (Admin)
     */
    async deletePasswordResetTickets(ids) {
        try {
            if (!ids || !Array.isArray(ids) || ids.length === 0) {
                return { success: true, message: 'Tidak ada tiket yang dipilih.' };
            }
            await db.query('DELETE FROM tickets_password WHERE id IN (?)', [ids]);
            return { success: true, message: `${ids.length} tiket password berhasil dihapus.` };
        } catch (err) {
            console.error('deletePasswordResetTickets error:', err);
            return { success: false, message: 'Gagal menghapus tiket: ' + err.message };
        }
    },

    /**
     * Ambil Tiket Feedback Pengguna
     */
    async getFeedbackTickets(roleFilter) {
        try {
            await ensureTicketTables();
            let sql = `
                SELECT 
                    tf.id,
                    tf.user_id,
                    COALESCE(
                        NULLIF(CASE WHEN tf.nama REGEXP '^[0-9]+$' THEN NULL ELSE tf.nama END, ''),
                        s.nama,
                        al.nama,
                        u.nama_lengkap,
                        tf.nama,
                        tf.user_id
                    ) AS nama,
                    tf.role,
                    tf.kategori,
                    tf.pesan,
                    tf.status,
                    tf.created_at,
                    COALESCE(s.kelas, u.kelas_binaan, '-') AS kelas,
                    tf.user_id AS identifier
                FROM tickets_feedback tf
                LEFT JOIN siswa s ON 
                    tf.user_id = s.nisn OR 
                    TRIM(LEADING '0' FROM tf.user_id) = TRIM(LEADING '0' FROM s.nisn) OR
                    tf.nama = s.nisn OR
                    TRIM(LEADING '0' FROM tf.nama) = TRIM(LEADING '0' FROM s.nisn)
                LEFT JOIN alumni al ON
                    tf.user_id = al.nisn OR
                    TRIM(LEADING '0' FROM tf.user_id) = TRIM(LEADING '0' FROM al.nisn)
                LEFT JOIN users u ON 
                    tf.user_id = u.username OR 
                    tf.user_id = u.nip
            `;
            const params = [];
            if (roleFilter && roleFilter !== 'all') {
                if (roleFilter === 'guru') {
                    sql += " WHERE (LOWER(tf.role) = 'guru' OR LOWER(tf.role) = 'piket' OR LOWER(tf.role) = 'osis' OR LOWER(tf.role) = 'wakel')";
                } else if (roleFilter === 'siswa') {
                    sql += " WHERE (LOWER(tf.role) = 'siswa' OR tf.role IS NULL OR tf.role = '')";
                } else {
                    sql += " WHERE tf.role = ?";
                    params.push(roleFilter);
                }
            }
            sql += ' ORDER BY tf.created_at DESC';
            const [rows] = await db.query(sql, params);

            const mapped = rows.map(r => ({
                ...r,
                timestamp: formatDateTime(r.created_at),
                waktu: formatDateTime(r.created_at)
            }));

            return { success: true, data: mapped };
        } catch (err) {
            console.error('getFeedbackTickets error:', err);
            return { success: true, data: [] };
        }
    },

    /**
     * Hapus Feedback Pengguna (Admin)
     */
    async deleteFeedbackTickets(ids) {
        try {
            if (!ids || !Array.isArray(ids) || ids.length === 0) {
                return { success: true, message: 'Tidak ada feedback yang dipilih.' };
            }
            await db.query('DELETE FROM tickets_feedback WHERE id IN (?)', [ids]);
            return { success: true, message: `${ids.length} feedback berhasil dihapus.` };
        } catch (err) {
            console.error('deleteFeedbackTickets error:', err);
            return { success: false, message: 'Gagal menghapus feedback: ' + err.message };
        }
    },

    /**
     * Update Status Feedback (Tandai Dibaca / Selesai)
     */
    async updateFeedbackStatus(token, ticketId, status) {
        try {
            if (!ticketId) return { success: false, message: 'ID Tiket tidak valid.' };
            await ensureTicketTables();
            const newStatus = String(status || 'read').trim().toLowerCase();

            // Jalankan update status
            await db.query('UPDATE tickets_feedback SET status = ? WHERE id = ?', [newStatus, ticketId]);

            // Verifikasi apakah nilai tersimpan dengan benar (menghindari silently truncated pada enum)
            const [check] = await db.query('SELECT status FROM tickets_feedback WHERE id = ?', [ticketId]);
            if (check.length > 0 && check[0].status !== newStatus) {
                await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'unread'");
                await db.query('UPDATE tickets_feedback SET status = ? WHERE id = ?', [newStatus, ticketId]);
            }

            return { success: true, message: 'Status feedback berhasil diperbarui.' };
        } catch (err) {
            console.error('updateFeedbackStatus error:', err);
            try {
                await db.query("ALTER TABLE tickets_feedback MODIFY COLUMN status VARCHAR(30) NOT NULL DEFAULT 'unread'");
                const newStatus = String(status || 'read').trim().toLowerCase();
                await db.query('UPDATE tickets_feedback SET status = ? WHERE id = ?', [newStatus, ticketId]);
                return { success: true, message: 'Status feedback berhasil diperbarui.' };
            } catch (err2) {
                return { success: false, message: 'Gagal update status: ' + err2.message };
            }
        }
    },

    /**
     * Pengajuan Reset Password Siswa (Verifikasi Tanggal Lahir)
     */
    async requestResetPasswordTicket(nisn, tglLahir, newPassword) {
        try {
            if (!nisn || !tglLahir || !newPassword) {
                return { success: false, message: 'Semua kolom wajib diisi.' };
            }
            const cleanNisn = String(nisn).trim();
            const [rows] = await db.query(
                'SELECT * FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                [cleanNisn, cleanNisn]
            );
            if (rows.length === 0) {
                return { success: false, message: 'NISN tidak terdaftar di database siswa.' };
            }
            const s = rows[0];
            const inputDateStr = normalizeDateStr(tglLahir);
            const dbDateStr = normalizeDateStr(s.tanggal_lahir);
            if (!inputDateStr || inputDateStr !== dbDateStr) {
                return { success: false, message: 'Tanggal lahir yang dimasukkan tidak cocok dengan data resmi sekolah.' };
            }

            await db.query(
                `INSERT INTO tickets_password (identifier, role, nama, detail_verifikasi, password_baru, status)
                 VALUES (?, 'siswa', ?, ?, ?, 'pending')`,
                [s.nisn, s.nama, s.kelas || '-', String(newPassword).trim()]
            );
            return { success: true, message: 'Permintaan reset password berhasil diajukan.' };
        } catch (err) {
            console.error('requestResetPasswordTicket error:', err);
            return { success: false, message: 'Gagal mengajukan reset: ' + err.message };
        }
    },

    /**
     * Pengajuan Buat / Lupa Password Guru
     */
    async requestGuruPasswordTicket(nip, newPassword) {
        try {
            if (!nip || !newPassword) {
                return { success: false, message: 'NIP dan password baru wajib diisi.' };
            }
            const cleanNip = String(nip).trim();
            const [rows] = await db.query(
                'SELECT * FROM users WHERE nip = ? OR username = ? OR nama_lengkap = ? LIMIT 1',
                [cleanNip, cleanNip, cleanNip]
            );
            if (rows.length === 0) {
                return { success: false, message: 'NIP / NIS / Akun tidak terdaftar di sistem.' };
            }
            const u = rows[0];
            let roleLabel = u.role === 'osis' ? 'Petugas OSIS' : (u.role === 'guru' ? (u.kelas_binaan ? 'Wali Kelas ' + u.kelas_binaan : 'Guru') : (u.role === 'piket' ? 'Guru Piket' : (u.role === 'wakel' ? 'Wakil Kesiswaan' : u.role)));
            await db.query(
                `INSERT INTO tickets_password (identifier, role, nama, detail_verifikasi, password_baru, status)
                 VALUES (?, ?, ?, ?, ?, 'pending')`,
                [u.nip || u.username, u.role || 'guru', u.nama_lengkap || u.username, roleLabel, String(newPassword).trim()]
            );
            return { success: true, message: `Permintaan password ${u.role === 'osis' ? 'petugas OSIS' : 'guru'} berhasil diajukan.` };
        } catch (err) {
            console.error('requestGuruPasswordTicket error:', err);
            return { success: false, message: 'Gagal mengajukan permohonan password: ' + err.message };
        }
    },

    /**
     * Riwayat Feedback yang Dikirim Pengguna
     */
    async getMyFeedbackHistory(token) {
        try {
            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi tidak valid.' };
            }
            const cleanId = String(session.user.userId || '').trim();
            const [rows] = await db.query(
                `SELECT * FROM tickets_feedback 
                 WHERE user_id = ? OR TRIM(LEADING '0' FROM user_id) = TRIM(LEADING '0' FROM ?)
                 ORDER BY created_at DESC`,
                [cleanId, cleanId]
            );
            const mapped = rows.map(r => ({
                ...r,
                timestamp: formatDateTime(r.created_at),
                waktu: formatDateTime(r.created_at)
            }));
            return { success: true, data: mapped };
        } catch (err) {
            console.error('getMyFeedbackHistory error:', err);
            return { success: true, data: [] };
        }
    },

    /**
     * Submit Feedback / Saran Pengguna
     */
    async submitFeedback(token, kategori, pesan) {
        try {
            await ensureTicketTables();
            if (!pesan || !String(pesan).trim()) {
                return { success: false, message: 'Isi feedback / saran tidak boleh kosong.' };
            }
            const session = await authController.validateServerSession(token);
            if (!session || !session.valid) {
                return { success: false, message: 'Sesi Anda tidak valid. Silakan login kembali.' };
            }

            const cleanId = String(session.user ? session.user.userId : session.identifier || '').trim();
            const role = String(session.user ? session.user.role : session.role || 'siswa').toLowerCase();
            let senderName = cleanId;

            if (role === 'siswa') {
                const [sRows] = await db.query(
                    'SELECT nama FROM siswa WHERE nisn = ? OR TRIM(LEADING "0" FROM nisn) = TRIM(LEADING "0" FROM ?) LIMIT 1',
                    [cleanId, cleanId]
                );
                if (sRows.length > 0) senderName = sRows[0].nama;
            } else {
                const [uRows] = await db.query('SELECT nama_lengkap FROM users WHERE username = ? OR nip = ? LIMIT 1', [cleanId, cleanId]);
                if (uRows.length > 0) senderName = uRows[0].nama_lengkap;
            }

            await db.query(
                `INSERT INTO tickets_feedback (user_id, nama, role, kategori, pesan, status)
                 VALUES (?, ?, ?, ?, ?, 'unread')`,
                [cleanId, senderName, role, kategori || 'Saran Fitur', pesan]
            );

            return { success: true, message: 'Feedback berhasil dikirim. Terima kasih atas masukannya!' };
        } catch (err) {
            console.error('submitFeedback error:', err);
            return { success: false, message: 'Gagal mengirim feedback: ' + err.message };
        }
    }
};

function formatDateTime(dateVal) {
    if (!dateVal) return '-';
    const d = new Date(dateVal);
    if (isNaN(d.getTime())) return String(dateVal);
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    return `${day}/${month}/${year} ${hours}:${minutes}`;
}

authController.ensureTicketTables = ensureTicketTables;

module.exports = authController;
