const db = require('../config/db');
const { hashPassword } = require('../utils/cryptoHelper');

const guruController = {
    /**
     * Ambil Daftar Guru & Petugas
     */
    async getGuruList(token) {
        try {
            const [rows] = await db.query(
                `SELECT id, username, nama_lengkap, nip, role, kelas_binaan, kelas_binaan AS kelas 
                 FROM users 
                 ORDER BY FIELD(role, 'admin', 'wakel', 'guru', 'piket', 'osis'), nama_lengkap ASC`
            );
            return { success: true, data: rows };
        } catch (err) {
            console.error('getGuruList error:', err);
            return { success: false, message: 'Gagal memuat data pengguna: ' + err.message };
        }
    },

    /**
     * Tambah Guru / Petugas / Admin / Wakel Baru
     */
    async addGuru(token, username, password, kelas, explicitRole, nip) {
        try {
            if (!username) return { success: false, message: 'Username wajib diisi.' };

            const cleanUser = String(username).replace(/^'+/, '').trim();
            const passHash = password ? hashPassword(password) : '';
            const role = explicitRole || 'guru';

            await db.query(
                `INSERT INTO users (username, password, nama_lengkap, nip, role, kelas_binaan)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [cleanUser, passHash, cleanUser, nip || null, role, kelas || null]
            );

            return { success: true, message: 'Akun pengguna berhasil dibuat!' };
        } catch (err) {
            console.error('addGuru error:', err);
            return { success: false, message: 'Gagal membuat akun: ' + err.message };
        }
    },

    /**
     * Update Guru / Petugas / Admin / Wakel
     */
    async updateGuru(token, oldUsername, newUsername, password, kelas, explicitRole, nip, userId) {
        try {
            // Pastikan kolom role pada tabel users bertipe VARCHAR agar mendukung wakel, admin, guru, piket, osis
            try {
                await db.query("ALTER TABLE users MODIFY COLUMN role VARCHAR(30) NOT NULL DEFAULT 'guru'");
            } catch (_) {}

            const cleanOld = String(oldUsername || '').replace(/^'+/, '').trim();
            const cleanNew = String(newUsername || oldUsername || '').replace(/^'+/, '').trim();
            const targetId = userId ? Number(userId) : null;

            if (!targetId && !cleanOld) {
                return { success: false, message: 'Identitas akun lama tidak ditemukan.' };
            }

            let sql = 'UPDATE users SET username = ?, nama_lengkap = ?, nip = ?, role = ?, kelas_binaan = ?';
            const params = [cleanNew, cleanNew, nip || null, explicitRole || 'guru', kelas || null];

            if (password && String(password).trim() !== '') {
                sql += ', password = ?';
                params.push(hashPassword(password));
            }

            if (targetId) {
                sql += ' WHERE id = ?';
                params.push(targetId);
            } else {
                sql += ' WHERE username = ? OR username = ? OR TRIM(LEADING "\'" FROM username) = ?';
                params.push(cleanOld, oldUsername, cleanOld);
            }

            const [res] = await db.query(sql, params);

            if (res.affectedRows === 0) {
                // Fallback kedua: coba cari dengan username atau nama
                const [retry] = await db.query(
                    `UPDATE users SET username = ?, nama_lengkap = ?, nip = ?, role = ?, kelas_binaan = ? 
                     WHERE username = ? OR username = ? OR TRIM(LEADING "\'" FROM username) = ?`,
                    [cleanNew, cleanNew, nip || null, explicitRole || 'guru', kelas || null, cleanOld, oldUsername, cleanOld]
                );
                if (retry.affectedRows === 0) {
                    return { success: false, message: `Akun tidak ditemukan di database (ID: ${targetId}, Username: ${cleanOld}).` };
                }
            }

            // Hapus sesi login lama jika password diganti
            if (password && String(password).trim() !== '') {
                await db.query('DELETE FROM sessions WHERE user_id = ? OR user_id = ?', [cleanOld, cleanNew]);
            }

            return { success: true, message: 'Data akun berhasil diperbarui!' };
        } catch (err) {
            console.error('updateGuru error:', err);
            return { success: false, message: 'Gagal update akun: ' + err.message };
        }
    },

    /**
     * Hapus Guru / Petugas / Admin / Wakel
     */
    async deleteGuru(token, username) {
        try {
            const cleanUser = String(username || '').replace(/^'+/, '').trim();
            await db.query('DELETE FROM users WHERE username = ?', [cleanUser]);
            return { success: true, message: 'Akun berhasil dihapus.' };
        } catch (err) {
            console.error('deleteGuru error:', err);
            return { success: false, message: 'Gagal menghapus akun: ' + err.message };
        }
    },

    /**
     * Reset / Kosongkan Password Guru / Petugas Tunggal
     */
    async resetGuruPassword(token, username) {
        try {
            const cleanUser = String(username || '').replace(/^'+/, '').trim();
            if (!cleanUser) return { success: false, message: 'Username tidak valid.' };
            await db.query('UPDATE users SET password = NULL WHERE username = ?', [cleanUser]);
            // Otomatis hapus sesi aktif agar unblock jika sebelumnya terkunci di perangkat lain
            await db.query('DELETE FROM sessions WHERE user_id = ?', [cleanUser]);
            return { success: true, message: `Password akun ${cleanUser} berhasil dikosongkan dan sesi perangkat direset.` };
        } catch (err) {
            console.error('resetGuruPassword error:', err);
            return { success: false, message: 'Gagal reset password: ' + err.message };
        }
    },

    /**
     * Hapus Sesi Login Guru / Petugas (Unblock Device OSIS tanpa ubah password)
     */
    async clearGuruSession(token, username) {
        try {
            const cleanUser = String(username || '').replace(/^'+/, '').trim();
            if (!cleanUser) return { success: false, message: 'Username tidak valid.' };
            const [res] = await db.query(
                'DELETE FROM sessions WHERE user_id = ? OR user_id = (SELECT nip FROM users WHERE username = ? LIMIT 1)',
                [cleanUser, cleanUser]
            );
            return {
                success: true,
                message: `Sesi login perangkat untuk akun ${cleanUser} berhasil dihapus (${res.affectedRows} sesi dibersihkan). Akun dapat langsung login ulang.`
            };
        } catch (err) {
            console.error('clearGuruSession error:', err);
            return { success: false, message: 'Gagal menghapus sesi akun: ' + err.message };
        }
    },

    /**
     * Reset / Kosongkan Password Guru & Petugas Massal (Semua Akun Kecuali Admin)
     */
    async resetGuruPasswordBulk(token, roleFilter) {
        try {
            let sql = "UPDATE users SET password = NULL WHERE role != 'admin'";
            const params = [];
            if (roleFilter && roleFilter !== 'Semua' && roleFilter !== 'ALL' && roleFilter !== '') {
                sql += ' AND role = ?';
                params.push(roleFilter);
            }
            const [res] = await db.query(sql, params);

            // Bersihkan sesi aktif dari akun yang direset
            if (roleFilter && roleFilter !== 'Semua' && roleFilter !== 'ALL' && roleFilter !== '') {
                await db.query('DELETE FROM sessions WHERE role = ?', [roleFilter]);
            } else {
                await db.query("DELETE FROM sessions WHERE role != 'admin' AND role != 'siswa'");
            }

            return { success: true, message: `Password ${res.affectedRows} akun guru/petugas berhasil dikosongkan/direset.` };
        } catch (err) {
            return { success: false, message: 'Gagal reset password massal: ' + err.message };
        }
    }
};

module.exports = guruController;
